import { ChatError, backoff, chatBase, readCapped, sleep, type Button, type ChatHost, type ChatTransport, type FileRef, type Incoming } from "./chat-transport.js";
import { telegramHtml } from "./chat-words.js";

/**
 * Telegram's Bot API, read by long polling: no webhook, so nothing on the internet needs to reach this computer. The token is part
 * of every address there, so an address, or an error that holds one, never leaves this file.
 */

type User = { id: number; is_bot?: boolean; first_name?: string; last_name?: string; username?: string };
type Entity = { type: string; offset: number; length: number };
type TgFile = { file_id: string; file_size?: number; file_name?: string; mime_type?: string };
type Message = {
  message_id: number;
  from?: User;
  chat: { id: number; type: string; title?: string };
  text?: string;
  caption?: string;
  entities?: Entity[];
  caption_entities?: Entity[];
  media_group_id?: string;
  forward_origin?: { type: string };
  via_bot?: User;
  reply_to_message?: Message;
  quote?: { text: string };
  photo?: TgFile[];
  document?: TgFile;
  voice?: TgFile;
  audio?: TgFile;
  video?: TgFile;
  video_note?: TgFile;
};
type Update = { update_id: number; message?: Message; callback_query?: { id: string; from: User; data?: string; message?: { message_id: number; chat: { id: number } } } };

const nameOf = (u: User) => [u.first_name, u.last_name].filter(Boolean).join(" ").trim() || u.username || "Someone";
const POLL_S = 25;

/** A message as chat.ts reads it: the person's own words apart from what they forwarded, quoted or replied to. */
export function readTelegram(update: Update, bot: { id: string; username?: string }): Incoming | null {
  const m = update.message;
  if (!m?.from || m.from.is_bot) return null;
  let text = m.text ?? m.caption ?? "";
  const entities = m.entities ?? m.caption_entities ?? [];
  const data: Incoming["data"] = [];
  const me = bot.username?.toLowerCase();
  const mine = m.reply_to_message?.from && String(m.reply_to_message.from.id) === bot.id;
  const at = (e: Entity) => text.slice(e.offset, e.offset + e.length);
  const mentioned = entities.some((e) => (e.type === "mention" && !!me && at(e).toLowerCase() === `@${me}`) || (e.type === "bot_command" && (!at(e).includes("@") || at(e).toLowerCase().endsWith(`@${me}`))));
  // Forwarded, or written by another bot through this person: none of it is them speaking.
  if (m.forward_origin || m.via_bot) {
    // A file with no words is still said to be somebody else's.
    if (text || m.photo || m.document || m.voice || m.audio || m.video || m.video_note) data.push({ from: m.forward_origin ? "Forwarded in Telegram" : "Written by a bot in Telegram", text: text || "(a file)" });
    text = "";
  } else {
    // What they quoted inside their own message, last first so the places stay right.
    for (const e of entities.filter((x) => x.type === "blockquote" || x.type === "expandable_blockquote").sort((a, b) => b.offset - a.offset)) {
      data.unshift({ from: "Quoted in Telegram", text: at(e) });
      text = text.slice(0, e.offset) + text.slice(e.offset + e.length);
    }
    const replied = m.quote?.text ?? m.reply_to_message?.text ?? m.reply_to_message?.caption;
    if (replied) data.push({ from: "The message replied to in Telegram", text: replied });
  }
  if (me) text = text.replace(new RegExp(`@${me}\\b`, "gi"), "");
  const files: FileRef[] = [];
  const add = (f: TgFile | undefined, name: string, type: string) => f && files.push({ at: f.file_id, name: f.file_name ?? name, type: f.mime_type ?? type, ...(f.file_size ? { size: f.file_size } : {}) });
  add(m.photo?.at(-1), `photo-${m.message_id}.jpg`, "image/jpeg");
  add(m.document, `file-${m.message_id}`, "application/octet-stream");
  add(m.voice, `voice-${m.message_id}.ogg`, "audio/ogg");
  add(m.audio, `audio-${m.message_id}.mp3`, "audio/mpeg");
  add(m.video, `video-${m.message_id}.mp4`, "video/mp4");
  add(m.video_note, `video-${m.message_id}.mp4`, "video/mp4");
  return {
    id: String(update.update_id),
    chat: String(m.chat.id),
    msg: String(m.message_id),
    direct: m.chat.type === "private",
    chatName: m.chat.title ?? nameOf(m.from),
    from: { id: String(m.from.id), name: nameOf(m.from), ...(m.from.username ? { username: m.from.username } : {}) },
    toBot: mentioned || !!mine,
    text: text.trim(),
    data,
    ...(mine ? { replyTo: m.reply_to_message!.text ?? "" } : {}),
    files,
  };
}

export class Telegram implements ChatTransport {
  readonly limit = 4096;
  readonly typingFor = 5000;
  private token = "";
  private bot: { id: string; username?: string } = { id: "" };
  private live: AbortController | null = null;
  /** Telegram said to slow down: nothing is asked of it before then. */
  private calm = 0;
  private base: string;

  constructor(env: NodeJS.ProcessEnv = process.env) {
    this.base = chatBase("https://api.telegram.org", env.FRIDAY_TELEGRAM_URL);
  }

  private async call<T>(method: string, body: Record<string, unknown> = {}, o: { token?: string; signal?: AbortSignal; ms?: number } = {}): Promise<T> {
    const wait = this.calm - Date.now();
    if (wait > 0) await sleep(wait, o.signal);
    const signal = AbortSignal.any([AbortSignal.timeout(o.ms ?? 20_000), ...(o.signal ? [o.signal] : [])]);
    let status = 0;
    type Answer = { ok?: boolean; result?: T; parameters?: { retry_after?: number } };
    let j = null as Answer | null;
    try {
      const r = await fetch(`${this.base}/bot${o.token ?? this.token}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal, redirect: "error" });
      status = r.status;
      j = (await r.json()) as Answer;
    } catch {
      // Never the error itself: it can hold the address, and the address holds the token.
      if (!status || status < 400) throw new ChatError("Telegram can't be reached.", "retry");
    }
    if (j?.ok) return j.result as T;
    if (status === 429) {
      const after = Math.max(1, Number(j?.parameters?.retry_after) || 1);
      this.calm = Date.now() + after * 1000;
      throw new ChatError("Telegram asked Friday to slow down.", "retry", after * 1000);
    }
    if (status === 401 || status === 404) throw new ChatError("Telegram doesn't accept this bot's token any more. Paste a new one from BotFather.", "auth");
    if (status === 409) throw new ChatError("Something else is reading this bot's messages. Close it there, or make a bot for Friday alone.", "busy");
    if (status >= 500) throw new ChatError("Telegram isn't answering.", "retry");
    throw new ChatError(`Telegram refused it (${status}).`, "gone");
  }

  async check(token: string): Promise<{ id: string; name: string; username?: string }> {
    if (!/^\d{5,}:[\w-]{20,}$/.test(token)) throw new ChatError("That isn't a bot token. BotFather's looks like 123456789:AAF…", "auth");
    const me = await this.call<User>("getMe", {}, { token }).catch((e: ChatError) => {
      throw e.kind === "auth" ? new ChatError("Telegram doesn't know that token. Copy it from BotFather again.", "auth") : e;
    });
    const hook = await this.call<{ url?: string }>("getWebhookInfo", {}, { token });
    if (hook.url) throw new ChatError("Another app already uses this bot. Make a new one for Friday with /newbot.", "busy");
    return { id: String(me.id), name: nameOf(me), ...(me.username ? { username: me.username } : {}) };
  }

  start(token: string, bot: { id: string; username?: string }, host: ChatHost): void {
    this.stop();
    this.token = token;
    this.bot = bot;
    const live = (this.live = new AbortController());
    host.state("connecting");
    void this.poll(host, live.signal);
  }

  stop(): void {
    this.live?.abort();
    this.live = null;
  }

  private async poll(host: ChatHost, signal: AbortSignal): Promise<void> {
    let fails = 0;
    // The first read answers at once, so Settings says Connected without waiting out a quiet poll.
    let timeout = 0;
    while (!signal.aborted) {
      try {
        const offset = Number(host.position().offset) || undefined;
        const updates = await this.call<Update[]>("getUpdates", { timeout, allowed_updates: ["message", "callback_query"], ...(offset ? { offset } : {}) }, { signal, ms: (timeout + 10) * 1000 });
        if (signal.aborted) return;
        fails = 0;
        timeout = POLL_S;
        host.state("on");
        for (let i = 0; i < updates.length; i++) {
          let last = updates[i]!;
          if (last.callback_query) await this.pressed(host, last.callback_query);
          else {
            const m = readTelegram(last, this.bot);
            // An album is a message a picture: one message with all of them, its caption wherever it is.
            const album = last.message?.media_group_id;
            while (m && album && updates[i + 1]?.message?.media_group_id === album) {
              last = updates[++i]!;
              const more = readTelegram(last, this.bot);
              if (more) (m.files.push(...more.files), m.data.push(...more.data), (m.text ||= more.text), (m.toBot ||= more.toBot));
            }
            if (m) await host.message(m);
          }
          // Closed in the middle: not marked read, so it is read again.
          if (signal.aborted) return;
          await host.moved({ offset: String(last.update_id + 1) });
        }
      } catch (e) {
        if (signal.aborted) return;
        const err = e instanceof ChatError ? e : new ChatError("Friday couldn't read Telegram just now.", "retry");
        if (err.kind === "auth") return (this.stop(), host.state("off", err.message));
        host.state("connecting", err.message);
        await sleep(err.after || backoff(fails), signal);
        fails++;
        timeout = 0;
      }
    }
  }

  private async pressed(host: ChatHost, q: NonNullable<Update["callback_query"]>): Promise<void> {
    if (q.data && q.message) await host.press({ from: String(q.from.id), chat: String(q.message.chat.id), msg: String(q.message.message_id), data: q.data });
    // Telegram's button spins until it is answered. A stranger's too, with nothing said.
    await this.call("answerCallbackQuery", { callback_query_id: q.id }).catch(() => {});
  }

  /** As HTML, and plain when Telegram can't read what that came to. */
  private async write<T>(method: string, text: string, more: Record<string, unknown>): Promise<T> {
    const all = { ...more, link_preview_options: { is_disabled: true } };
    try {
      return await this.call<T>(method, { ...all, text: telegramHtml(text), parse_mode: "HTML" });
    } catch (e) {
      if (e instanceof ChatError && e.kind === "gone") return this.call<T>(method, { ...all, text });
      throw e;
    }
  }

  async send(chat: string, text: string, o: { buttons?: Button[]; replyTo?: string }): Promise<string> {
    const m = await this.write<{ message_id: number }>("sendMessage", text, {
      chat_id: chat,
      ...(o.replyTo ? { reply_parameters: { message_id: Number(o.replyTo), allow_sending_without_reply: true } } : {}),
      ...(o.buttons?.length ? { reply_markup: { inline_keyboard: o.buttons.map((b) => [{ text: b.label.slice(0, 64), callback_data: b.data }]) } } : {}),
    });
    return String(m.message_id);
  }

  async edit(chat: string, msg: string, text: string): Promise<void> {
    await this.write("editMessageText", text, { chat_id: chat, message_id: Number(msg) });
  }

  async typing(chat: string): Promise<void> {
    if (Date.now() < this.calm) return;
    await this.call("sendChatAction", { chat_id: chat, action: "typing" });
  }

  async file(f: FileRef): Promise<Buffer> {
    const { file_path: at } = await this.call<{ file_path?: string }>("getFile", { file_id: f.at });
    if (!at || !/^[\w./-]+$/.test(at) || at.includes("..")) throw new ChatError("Telegram didn't hand it over.", "gone");
    try {
      const r = await fetch(`${this.base}/file/bot${this.token}/${at}`, { signal: AbortSignal.timeout(60_000), redirect: "error" });
      if (!r.ok) throw new ChatError("Telegram didn't hand it over.", r.status >= 500 ? "retry" : "gone");
      return await readCapped(r);
    } catch (e) {
      throw e instanceof ChatError ? e : new ChatError("Telegram can't be reached.", "retry");
    }
  }
}
