import { WebSocket } from "ws";
import { ChatError, backoff, chatBase, readCapped, sleep, type Button, type ChatHost, type ChatTransport, type FileRef, type Incoming } from "./chat-transport.js";

/**
 * Discord over its Gateway: a websocket this computer opens, so nothing on the internet needs to reach it. Only direct messages and
 * messages that mention the bot are asked for, which carry their words without Discord's message content permission.
 */

type User = { id: string; username: string; global_name?: string | null; bot?: boolean };
type Attachment = { url: string; filename: string; content_type?: string; size?: number };
type Message = {
  id: string;
  channel_id: string;
  guild_id?: string;
  author: User;
  content: string;
  type?: number;
  webhook_id?: string;
  mentions?: User[];
  attachments?: Attachment[];
  message_reference?: { type?: number };
  message_snapshots?: { message: { content?: string; attachments?: Attachment[] } }[];
  referenced_message?: { author?: User; content?: string } | null;
};
type Interaction = { id: string; token: string; type: number; channel_id?: string; user?: User; member?: { user?: User }; message?: { id: string }; data?: { custom_id?: string } };
type Payload = { op: number; d?: unknown; s?: number | null; t?: string | null };

/** GUILD_MESSAGES and DIRECT_MESSAGES. Not MESSAGE_CONTENT, which Discord has to grant. */
const INTENTS = (1 << 9) | (1 << 12);
/** Closed for good: the token, or what Friday asked for, is wrong, and asking again won't change it. */
const FATAL = new Set([4004, 4010, 4011, 4012, 4013, 4014]);
const newer = (a: string, b: string) => BigInt(a) > BigInt(b);
const isId = (s: unknown): s is string => typeof s === "string" && /^\d{1,24}$/.test(s);

/** A message as chat.ts reads it: the person's own words apart from what they forwarded, quoted or replied to. */
export function readDiscord(m: Message, bot: { id: string }, direct: boolean): Incoming | null {
  if (!m.author || m.author.bot || m.webhook_id || (m.type !== undefined && m.type !== 0 && m.type !== 19)) return null;
  const mine = m.referenced_message?.author?.id === bot.id;
  const data: Incoming["data"] = [];
  // Quoted lines: "> one", and everything after ">>> ".
  const all = /(?:^|\n)>>> ([\s\S]*)$/.exec(m.content);
  let text = all ? m.content.slice(0, all.index) : m.content;
  const quoted = [...text.split("\n").filter((l) => /^> ?/.test(l) && l.startsWith("> ")).map((l) => l.slice(2)), ...(all ? [all[1]!] : [])].join("\n");
  text = text.split("\n").filter((l) => !l.startsWith("> ")).join("\n");
  if (quoted.trim()) data.push({ from: "Quoted in Discord", text: quoted });
  for (const s of m.message_snapshots ?? []) if (s.message.content || s.message.attachments?.length) data.push({ from: "Forwarded in Discord", text: s.message.content || "(a file)" });
  if (m.referenced_message?.content && m.message_reference?.type !== 1) data.push({ from: "The message replied to in Discord", text: m.referenced_message.content });
  const files = [...(m.attachments ?? []), ...(m.message_snapshots ?? []).flatMap((s) => s.message.attachments ?? [])];
  return {
    id: m.id,
    chat: m.channel_id,
    msg: m.id,
    direct,
    chatName: "",
    from: { id: m.author.id, name: m.author.global_name || m.author.username, username: m.author.username },
    toBot: mine || !!m.mentions?.some((u) => u.id === bot.id),
    text: text.replace(new RegExp(`<@!?${bot.id}>`, "g"), "").trim(),
    data,
    ...(mine ? { replyTo: m.referenced_message!.content ?? "" } : {}),
    files: files.map((f): FileRef => ({ at: f.url, name: f.filename, type: (f.content_type ?? "application/octet-stream").split(";")[0]!, ...(f.size ? { size: f.size } : {}) })),
  };
}

export class Discord implements ChatTransport {
  readonly limit = 2000;
  readonly typingFor = 10_000;
  private token = "";
  private bot = { id: "" };
  private live: AbortController | null = null;
  private ws: WebSocket | null = null;
  /** The session to carry on after a drop, so nothing said meanwhile is lost. */
  private session: { id: string; url: string } | null = null;
  private seq: number | null = null;
  private fails = 0;
  /** What was missed isn't read yet. */
  private behind = true;
  private calm = 0;
  /** Messages and presses are taken one at a time, in the order they came. */
  private line: Promise<void> = Promise.resolve();
  private base: string;
  private stand: boolean;

  constructor(env: NodeJS.ProcessEnv = process.env) {
    const real = "https://discord.com/api/v10";
    this.base = chatBase(real, env.FRIDAY_DISCORD_URL);
    this.stand = this.base !== real;
  }

  private async call<T>(method: string, path: string, body?: unknown, o: { token?: string } = {}): Promise<T> {
    const wait = this.calm - Date.now();
    if (wait > 0) await sleep(wait, this.live?.signal);
    let status = 0;
    let text = "";
    try {
      const r = await fetch(`${this.base}${path}`, {
        method,
        headers: { authorization: `Bot ${o.token ?? this.token}`, "user-agent": "DiscordBot (https://tryfridaywork.com, 1)", ...(body === undefined ? {} : { "content-type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(20_000),
        redirect: "error",
      });
      status = r.status;
      text = await r.text();
    } catch {
      throw new ChatError("Discord can't be reached.", "retry");
    }
    const j = ((): Record<string, unknown> | null => {
      try {
        return JSON.parse(text) as Record<string, unknown>;
      } catch {
        return null;
      }
    })();
    if (status >= 200 && status < 300) return j as T;
    if (status === 429) {
      const after = Math.max(250, Math.ceil((Number(j?.retry_after) || 1) * 1000));
      this.calm = Date.now() + after;
      throw new ChatError("Discord asked Friday to slow down.", "retry", after);
    }
    if (status === 401) throw new ChatError("Discord doesn't accept this bot's token any more. Paste a new one from its Bot page.", "auth");
    if (status >= 500) throw new ChatError("Discord isn't answering.", "retry");
    throw new ChatError(`Discord refused it (${status}).`, "gone");
  }

  async check(token: string): Promise<{ id: string; name: string; username?: string }> {
    if (!/^[\w-]{20,}\.[\w-]{4,}\.[\w-]{20,}$/.test(token)) throw new ChatError("That isn't a bot token. Copy it from the Bot page of your Discord app.", "auth");
    const me = await this.call<User>("GET", "/users/@me", undefined, { token }).catch((e: ChatError) => {
      throw e.kind === "auth" ? new ChatError("Discord doesn't know that token. Press Reset Token on the Bot page and copy the new one.", "auth") : e;
    });
    if (!me.bot) throw new ChatError("That token isn't a bot's.", "auth");
    return { id: me.id, name: me.global_name || me.username, username: me.username };
  }

  start(token: string, bot: { id: string }, host: ChatHost): void {
    this.stop();
    this.token = token;
    this.bot = bot;
    this.fails = 0;
    const live = (this.live = new AbortController());
    host.state("connecting");
    void this.keep(host, live.signal);
  }

  stop(): void {
    this.live?.abort();
    this.live = null;
    this.ws?.terminate();
    this.ws = null;
    this.session = null;
    this.seq = null;
  }

  /** Connected, and connected again whenever it drops: a network gone, a sleep, Discord moving the bot to another of its machines. */
  private async keep(host: ChatHost, signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      let why = "Discord can't be reached.";
      try {
        const url = this.session?.url ?? (await this.call<{ url: string }>("GET", "/gateway/bot")).url;
        if (signal.aborted) return;
        const code = await this.connect(url, host, signal);
        if (signal.aborted) return;
        if (FATAL.has(code)) return (this.stop(), host.state("off", code === 4004 ? "Discord doesn't accept this bot's token any more. Paste a new one from its Bot page." : `Discord turned the bot away (${code}).`));
        // The session is over: a new one, and what was missed is read from the chats.
        if (code === 4007 || code === 4009) this.session = null;
        why = "Connecting to Discord again.";
      } catch (e) {
        if (signal.aborted) return;
        if (e instanceof ChatError) {
          if (e.kind === "auth") return (this.stop(), host.state("off", e.message));
          why = e.message;
        }
      }
      host.state("connecting", why);
      await sleep(Math.max(this.calm - Date.now(), backoff(this.fails++)), signal);
    }
  }

  /** One connection, from open to closed: the code it closed with. */
  private connect(raw: string, host: ChatHost, signal: AbortSignal): Promise<number> {
    const u = new URL(raw);
    // The token goes down this line: only ever Discord's own, or the test's stand-in on this computer.
    const fine = this.stand ? u.protocol === "ws:" && u.hostname === "127.0.0.1" : u.protocol === "wss:" && (u.hostname === "discord.gg" || u.hostname.endsWith(".discord.gg"));
    if (!fine) return Promise.reject(new ChatError("Discord gave an address that isn't its own.", "retry"));
    u.search = "?v=10&encoding=json";
    return new Promise((done) => {
      const ws = (this.ws = new WebSocket(u, { handshakeTimeout: 15_000 }));
      let beat: NodeJS.Timeout | undefined;
      let heard = true;
      let ended = false;
      const send = (op: number, d: unknown) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ op, d }));
      const pulse = () => {
        // The last one was never answered: the line is dead, whatever the socket says (a sleep, a changed network).
        if (!heard) return ws.terminate();
        heard = false;
        send(1, this.seq);
      };
      const over = (code: number) => {
        if (ended) return;
        ended = true;
        clearTimeout(beat);
        clearInterval(beat);
        if (this.ws === ws) this.ws = null;
        done(code);
      };
      ws.on("error", () => ws.terminate());
      ws.on("close", over);
      signal.addEventListener("abort", () => (ws.terminate(), over(0)), { once: true });
      ws.on("message", (data) => {
        let p: Payload;
        try {
          p = JSON.parse(String(data)) as Payload;
        } catch {
          return;
        }
        if (typeof p.s === "number") this.seq = p.s;
        if (p.op === 10) {
          const every = Math.max(1000, Number((p.d as { heartbeat_interval?: number }).heartbeat_interval) || 41_250);
          beat = setTimeout(() => (pulse(), (beat = setInterval(pulse, every))), every * Math.random());
          if (this.session) send(6, { token: this.token, session_id: this.session.id, seq: this.seq });
          else send(2, { token: this.token, intents: INTENTS, properties: { os: process.platform, browser: "friday", device: "friday" } });
        } else if (p.op === 11) heard = true;
        else if (p.op === 1) send(1, this.seq);
        // Not 1000 or 1001, which would end the session.
        else if (p.op === 7) ws.close(4000);
        else if (p.op === 9) {
          if (p.d !== true) ((this.session = null), (this.seq = null));
          ws.close(4000);
        } else if (p.op === 0) this.event(p, host, signal);
      });
    });
  }

  private event(p: Payload, host: ChatHost, signal: AbortSignal): void {
    if (p.t === "READY") {
      const r = p.d as { session_id: string; resume_gateway_url: string };
      this.session = { id: r.session_id, url: r.resume_gateway_url };
      this.fails = 0;
      this.behind = true;
      this.queue(signal, () => this.missed(host, signal));
      return host.state("on");
    }
    if (p.t === "RESUMED") return ((this.fails = 0), host.state("on"));
    if (p.t === "MESSAGE_CREATE") this.queue(signal, async () => void (this.behind || (await this.take(p.d as Message, !(p.d as Message).guild_id, host, signal))));
    if (p.t === "INTERACTION_CREATE") this.queue(signal, () => this.pressed(p.d as Interaction, host));
  }

  private queue(signal: AbortSignal, fn: () => Promise<void>): void {
    this.line = this.line.then(() => (signal.aborted ? undefined : fn())).catch(() => console.error("[discord] something it sent couldn't be read"));
  }

  private async take(m: Message, direct: boolean, host: ChatHost, signal: AbortSignal): Promise<void> {
    if (!isId(m.id) || !isId(m.channel_id)) return;
    const at = host.position()[m.channel_id];
    if (at && !newer(m.id, at)) return;
    const read = readDiscord(m, this.bot, direct);
    if (read) await host.message(read);
    // Only the linked chats' places are kept: a stranger's leaves nothing behind.
    if (!signal.aborted && host.chats().some((c) => c.id === m.channel_id)) await host.moved({ [m.channel_id]: m.id });
  }

  /**
   * What was said in the linked chats while Friday was closed or away, read where each was left. When that can't be read, nothing
   * newer is taken either (it would move the place past what was missed): the line is opened again and it is tried once more.
   */
  private async missed(host: ChatHost, signal: AbortSignal): Promise<void> {
    for (const chat of host.chats()) {
      for (;;) {
        const after = host.position()[chat.id];
        if (!after || signal.aborted) break;
        let got: Message[];
        try {
          got = await this.again(() => this.call<Message[]>("GET", `/channels/${chat.id}/messages?after=${after}&limit=100`), signal);
        } catch (e) {
          // A chat the bot is no longer in has nothing to catch up on.
          if (e instanceof ChatError && e.kind === "gone") break;
          this.session = null;
          this.ws?.close(4000);
          return;
        }
        for (const m of got.sort((a, b) => (newer(a.id, b.id) ? 1 : -1))) await this.take(m, chat.direct, host, signal);
        if (got.length < 100) break;
      }
    }
    this.behind = false;
  }

  private async again<T>(fn: () => Promise<T>, signal: AbortSignal): Promise<T> {
    for (let i = 0; ; i++) {
      try {
        return await fn();
      } catch (e) {
        if (signal.aborted || i >= 4 || !(e instanceof ChatError) || e.kind !== "retry") throw e;
        await sleep(e.after || backoff(i), signal);
      }
    }
  }

  private async pressed(i: Interaction, host: ChatHost): Promise<void> {
    const from = i.user?.id ?? i.member?.user?.id;
    if (i.type !== 3 || !from || !i.message || !i.channel_id || !i.data?.custom_id) return;
    // Discord gives three seconds: answered first, the message changed once it is done.
    void this.call("POST", `/interactions/${encodeURIComponent(i.id)}/${encodeURIComponent(i.token)}/callback`, { type: 6 }).catch(() => {});
    await host.press({ from, chat: i.channel_id, msg: i.message.id, data: i.data.custom_id });
  }

  async send(chat: string, text: string, o: { buttons?: Button[]; replyTo?: string; once?: string }): Promise<string> {
    const m = await this.call<{ id: string }>("POST", `/channels/${chat}/messages`, {
      content: text,
      // Nobody is pinged by what a mate writes.
      allowed_mentions: { parse: [] },
      flags: 4,
      ...(o.once ? { nonce: o.once.slice(0, 25), enforce_nonce: true } : {}),
      ...(o.replyTo ? { message_reference: { message_id: o.replyTo, fail_if_not_exists: false } } : {}),
      ...(o.buttons?.length ? { components: [{ type: 1, components: o.buttons.slice(0, 5).map((b) => ({ type: 2, style: b.tone === "yes" ? 3 : 2, label: b.label.slice(0, 80), custom_id: b.data })) }] } : {}),
    });
    return m.id;
  }

  async edit(chat: string, msg: string, text: string): Promise<void> {
    await this.call("PATCH", `/channels/${chat}/messages/${msg}`, { content: text, components: [], allowed_mentions: { parse: [] } });
  }

  async typing(chat: string): Promise<void> {
    if (Date.now() < this.calm) return;
    await this.call("POST", `/channels/${chat}/typing`);
  }

  async title(chat: string): Promise<string> {
    return `#${(await this.call<{ name?: string }>("GET", `/channels/${chat}`)).name ?? "channel"}`;
  }

  async file(f: FileRef): Promise<Buffer> {
    let u: URL;
    try {
      u = new URL(f.at);
    } catch {
      throw new ChatError("Discord didn't hand it over.", "gone");
    }
    const fine = this.stand ? u.hostname === "127.0.0.1" : u.protocol === "https:" && ["cdn.discordapp.com", "media.discordapp.net"].includes(u.hostname);
    if (!fine) throw new ChatError("Discord didn't hand it over.", "gone");
    try {
      const r = await fetch(u, { signal: AbortSignal.timeout(60_000), redirect: "error" });
      if (!r.ok) throw new ChatError("Discord didn't hand it over.", r.status >= 500 ? "retry" : "gone");
      return await readCapped(r);
    } catch (e) {
      throw e instanceof ChatError ? e : new ChatError("Discord can't be reached.", "retry");
    }
  }
}
