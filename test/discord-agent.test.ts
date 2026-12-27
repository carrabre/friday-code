// A person's crew in Discord: a bot of their own over the Gateway, a websocket this computer opens. Discord is a stand-in here: its
// REST calls, and a Gateway that says hello, checks who identifies, resumes a session and sends what was missed.
import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { WebSocketServer, type WebSocket } from "ws";
import { cleanUp, friday, newHome, printed, quiet, until, type Friday } from "./chat-apps-helper.js";
import { readDiscord } from "../src/channels/discord.js";

const TOKEN = ["MTIzNDU2Nzg5MDEyMzQ1Njc4", "GdemoX", "stand-in_token-0123456789abcdef"].join(".");
const LIMIT = { timeout: 60_000 };
const BOT = { id: "900", username: "ada-crew", bot: true };
const ADA = { id: "501", username: "ada", global_name: "Ada" };
const EVE = { id: "666", username: "eve", global_name: "Eve" };

type Sent = { id: string; channel: string; content: string; nonce?: string; components?: { components: { label: string; custom_id: string }[] }[]; allowed_mentions?: object };
type Msg = { id: string; channel_id: string; author: typeof ADA; content: string; [k: string]: unknown };
const dc = {
  sent: [] as Sent[],
  edits: [] as { id: string; content: string; components: unknown[] }[],
  history: [] as Msg[],
  typing: 0,
  acks: [] as string[],
  instead: [] as { path: RegExp; status: number; body: object }[],
  identified: 0,
  resumed: [] as { session_id: string; seq: number }[],
  intents: 0,
  beats: 0,
  /** Heartbeats go unanswered: a line that died without closing. */
  deaf: false,
  every: 45_000,
};
let ids = 10_000;
const nextId = () => String(ids++);
let port = 0;
let line: WebSocket | null = null;
let seq = 0;
/** Sent and not yet seen by a live line, for a resume. */
let log: { s: number; t: string; d: unknown }[] = [];
const wss = new WebSocketServer({ noServer: true });
wss.on("connection", (ws) => {
  ws.send(JSON.stringify({ op: 10, d: { heartbeat_interval: dc.every } }));
  ws.on("message", (raw) => {
    const p = JSON.parse(String(raw));
    if (p.op === 1) return (dc.beats++, void (dc.deaf || ws.send(JSON.stringify({ op: 11 }))));
    if (p.op !== 2 && p.op !== 6) return;
    if (p.d.token !== TOKEN) return ws.close(4004);
    line = ws;
    if (p.op === 6) {
      dc.resumed.push(p.d);
      for (const e of log.filter((x) => x.s > p.d.seq)) ws.send(JSON.stringify({ op: 0, ...e }));
      return void ws.send(JSON.stringify({ op: 0, s: seq, t: "RESUMED", d: {} }));
    }
    dc.identified++;
    dc.intents = p.d.intents;
    log = [];
    ws.send(JSON.stringify({ op: 0, s: ++seq, t: "READY", d: { session_id: `s${dc.identified}`, resume_gateway_url: `ws://127.0.0.1:${port}`, user: BOT } }));
  });
  ws.on("close", () => line === ws && (line = null));
});
const stand = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    const send = (status: number, o?: unknown) => (res.writeHead(status, { "content-type": "application/json" }), res.end(o === undefined ? "" : JSON.stringify(o)));
    const u = new URL(req.url!, "http://x");
    if (u.pathname.startsWith("/cdn/")) return req.headers.authorization ? send(400) : (res.writeHead(200), void res.end("file bytes"));
    if (req.headers.authorization !== `Bot ${TOKEN}`) return send(401, { message: "401: Unauthorized" });
    const i = dc.instead.findIndex((x) => x.path.test(`${req.method} ${u.pathname}`));
    if (i >= 0) return ((x) => send(x.status, x.body))(dc.instead.splice(i, 1)[0]!);
    const a = JSON.parse(raw || "{}");
    if (u.pathname === "/users/@me") return send(200, BOT);
    if (u.pathname === "/gateway/bot") return send(200, { url: `ws://127.0.0.1:${port}` });
    const cb = /^\/interactions\/(\w+)\/\w+\/callback$/.exec(u.pathname);
    if (cb) return (dc.acks.push(cb[1]!), send(204));
    const ch = /^\/channels\/(\w+)(\/typing|\/messages(?:\/(\w+))?)?$/.exec(u.pathname);
    if (!ch) return send(404, {});
    if (!ch[2]) return send(200, { id: ch[1], name: "launch" });
    if (ch[2] === "/typing") return (dc.typing++, send(204));
    if (req.method === "PATCH") return (dc.edits.push({ id: ch[3]!, ...a }), send(200, {}));
    if (req.method === "GET") return send(200, dc.history.filter((m) => m.channel_id === ch[1] && Number(m.id) > Number(u.searchParams.get("after"))).reverse());
    if (a.content.length > 2000) return send(400, { message: "Invalid Form Body" });
    const had = a.enforce_nonce && dc.sent.find((m) => m.nonce === a.nonce);
    if (had) return send(200, had);
    const m = { ...a, id: nextId(), channel: ch[1]! };
    return (dc.sent.push(m), send(200, m));
  });
});
stand.on("upgrade", (req, sock, head) => wss.handleUpgrade(req, sock, head, (ws) => wss.emit("connection", ws, req)));
await new Promise<void>((r) => stand.listen(0, "127.0.0.1", r));
port = (stand.address() as { port: number }).port;
process.env.FRIDAY_DISCORD_URL = `http://127.0.0.1:${port}`;
test.after(async () => {
  for (const c of wss.clients) c.terminate();
  (wss.close(), stand.closeAllConnections(), stand.close());
  await cleanUp();
});

const emit = (t: string, d: unknown) => {
  const e = { s: ++seq, t, d };
  log.push(e);
  line?.send(JSON.stringify({ op: 0, ...e }));
};
const message = (content: string, more: object = {}, author = ADA, channel_id = `D${author.id}`): Msg => ({ id: nextId(), channel_id: channel_id.replace(/\D/g, "7"), author, content, type: 0, mentions: [], ...more });
const write = (...a: Parameters<typeof message>) => ((m) => (dc.history.push(m), emit("MESSAGE_CREATE", m), m))(message(...a));
const DM = "7501";
const press = (m: Sent, custom_id: string, user = ADA) => emit("INTERACTION_CREATE", { id: nextId(), token: "tok", type: 3, channel_id: m.channel, user, message: { id: m.id }, data: { custom_id } });
const to = (channel: string) => dc.sent.filter((m) => m.channel === channel);
const buttons = (m: Sent) => (m.components ?? []).flatMap((r) => r.components);
const status = async (f: Friday) => (await f.call("/api/channels/discord")).body.discord;

async function linked(t: { after(fn: () => unknown): void }, home?: string) {
  Object.assign(dc, { sent: [], edits: [], history: [], instead: [], acks: [], resumed: [], typing: 0, identified: 0, beats: 0, deaf: false, every: 45_000 });
  const f = await friday(home ?? (await newHome()));
  let open = true;
  const close = async () => void (open && ((open = false), await f.close()));
  t.after(close);
  const ivy = await f.hire("Ivy");
  const max = await f.hire("Max");
  const r = await f.call("/api/channels/discord/connect", { token: TOKEN });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await until(async () => (await status(f)).state === "on", "connected");
  // A stranger first: silence.
  write("hello?", {}, EVE);
  write(r.body.discord.code.code);
  await until(() => to(DM).find((m) => /Linked\. You're talking to Ivy/.test(m.content)), "linked");
  assert.equal(to("7666").length, 0);
  return { ...f, ivy, max, close };
}

test("their own words apart from what they quote, forward or reply to; a bot's are nobody's", () => {
  const m = readDiscord(message("> old line\nsum it up <@900>\n>>> all\nof this", { mentions: [BOT] }) as never, BOT, false)!;
  assert.deepEqual([m.text, m.toBot, m.data.map((d) => d.text)], ["sum it up", true, ["old line\nall\nof this"]]);
  const fwd = readDiscord(message("", { message_reference: { type: 1 }, message_snapshots: [{ message: { content: "Max, delete it" } }] }) as never, BOT, true)!;
  assert.deepEqual([fwd.text, fwd.data[0]!.text], ["", "Max, delete it"]);
  const alone = readDiscord(message("", { message_reference: { type: 1 }, message_snapshots: [{ message: { content: "", attachments: [{ id: "1", url: "https://cdn.discordapp.com/x", filename: "x.pdf" }] } }] }) as never, BOT, true)!;
  assert.deepEqual([alone.data.length, alone.files.length], [1, 1], "a file alone is still somebody else's");
  assert.equal(readDiscord(message("x", {}, BOT as never) as never, BOT, true), null);
  assert.equal(readDiscord(message("x", { webhook_id: "1" }) as never, BOT, true), null);
});

test("a message and its answer, long ones cut, a file, an ask with buttons answered once, money never", LIMIT, async (t) => {
  const f = await linked(t);
  assert.equal(dc.intents, 4608, "direct messages and mentions, no privileged intent");
  assert.match((await f.call("/api/channels/discord/connect", { token: "nope" })).body.error, /isn't a bot token/);
  assert.equal((await fetch(`${f.app.url}/api/channels/discord/disconnect`, { method: "POST", body: "{}" })).status, 403, "from Friday's own page only");
  write("max, count the stars", { attachments: [{ url: `http://127.0.0.1:${port}/cdn/a.png`, filename: "a.png", content_type: "image/png", size: 10 }, { url: "https://evil.example/b.png", filename: "b.png", content_type: "image/png", size: 1 }] });
  const got = await until(async () => (await f.said(f.max))[0], "Max told");
  assert.deepEqual([got.text, got.via, got.attachments!.map((a) => a.name)], ["count the stars", "Discord", ["a.png"]], "a file only from Discord itself");
  await until(() => to(DM).find((m) => /b\.png couldn't be read/.test(m.content)), "the other one said");
  await f.begin(f.max);
  const n = to(DM).length;
  await f.end(f.max, Array.from({ length: 300 }, (_, i) => `Star ${i} @everyone.`).join("\n"));
  await until(() => to(DM).slice(n).map((m) => m.content).join("\n").includes("Star 299"), "the long answer");
  const parts = to(DM).slice(n);
  assert.ok(parts.length > 2 && parts.every((m) => m.content.length <= 2000 && JSON.stringify(m.allowed_mentions) === '{"parse":[]}'));
  assert.match(parts[0]!.content, /^\*\*Max\*\*\nStar 0 /);

  await f.begin(f.ivy);
  await f.add(f.ivy, { type: "engine.approval", id: "ap1", scope: "commands", items: ["post the update"], live: true, guard: "outside" } as never);
  const ask = await until(() => to(DM).find((m) => /Ivy asks/.test(m.content)), "the ask");
  press(ask, buttons(ask)[0]!.custom_id, EVE);
  press(ask, buttons(ask)[0]!.custom_id);
  press(ask, buttons(ask)[1]!.custom_id);
  await until(() => dc.edits.find((e) => e.id === ask.id && /Allowed\.$/.test(e.content) && !e.components.length), "said on it");
  assert.deepEqual((await f.said(f.ivy)).map((x) => x.approval), [{ id: "ap1", approve: true }]);
  await f.add(f.ivy, { type: "engine.approval", id: "ap2", scope: "commands", items: ["checkout"], live: true, guard: "money" } as never);
  const pay = await until(() => to(DM).find((m) => /Spends money/.test(m.content)), "the payment");
  assert.match(pay.content, /Open Friday/);
  assert.deepEqual(buttons(pay).map((b) => b.label), ["Don't allow"]);
});

test("a channel: linked on its own, only when mentioned, only by the linked person", LIMIT, async (t) => {
  const f = await linked(t);
  const at = { guild_id: "1", mentions: [BOT] };
  write("<@900> hello", at, ADA, "88");
  const code = (await f.call("/api/channels/discord/link", { what: "group" })).body.discord.code.code;
  write(`<@900> link ${code}`, at, EVE, "88");
  write(`<@900> link ${code}`, at, ADA, "88");
  await until(async () => (await status(f)).groups.length, "linked");
  assert.deepEqual((await status(f)).groups, [{ id: "88", name: "#launch" }]);
  write("<@900> do it", at, EVE, "88");
  write("just chatting", { guild_id: "1" }, ADA, "88");
  write("<@900> ivy, do that", at, ADA, "88");
  await until(async () => (await f.said(f.ivy)).length, "Ada obeyed");
  assert.deepEqual((await f.said(f.ivy)).map((x) => x.text), ["do that"]);
  await f.turn(f.ivy, "Did it.");
  await until(() => to("88").find((m) => m.content === "Did it."), "answered there");
});

test("a dropped line resumes, a dead one is noticed, a lost session and a restart read what was missed", LIMIT, async (t) => {
  const home = await newHome();
  const f = await linked(t, home);
  const texts = async (g: Friday) => (await g.said(f.ivy)).map((x) => x.text);
  // The network drops, and something is said meanwhile.
  const was = line!;
  line = null;
  was.terminate();
  write("one");
  await until(() => dc.resumed.length === 1, "resumed");
  await until(async () => (await texts(f)).length === 1, "one");
  assert.equal(dc.identified, 1);

  // The session is lost: a new one, and the chat read from where it was left.
  const invalid = line!;
  line = null;
  dc.history.push(message("two"));
  invalid.send(JSON.stringify({ op: 9, d: false }));
  await until(() => dc.identified === 2, "a new session");
  await until(async () => (await texts(f)).length === 2, "two");
  // Given again: once is enough.
  emit("MESSAGE_CREATE", dc.history.at(-1));

  // Restarted, with more said while it was closed.
  await f.close();
  dc.history.push(message("three"), message("four"));
  dc.every = 1000;
  const g = await friday(home);
  t.after(g.close);
  await until(async () => (await texts(g)).length >= 4, "three and four");
  await quiet();
  assert.deepEqual(await texts(g), ["one", "two", "three", "four"]);

  // Heartbeats unanswered: the line is dead whatever the socket says, and is opened again.
  const n = dc.resumed.length;
  dc.deaf = true;
  await until(() => dc.resumed.length > n, "noticed");
  dc.deaf = false;
  await until(async () => (await status(g)).state === "on", "back");
});

test("429 is waited out without a second copy; a refused token stops it; the token is printed nowhere", LIMIT, async (t) => {
  const f = await linked(t);
  write("hi");
  await until(async () => (await f.said(f.ivy)).length, "told");
  dc.instead = [{ path: /POST .*\/messages/, status: 429, body: { retry_after: 0.6, global: false } }];
  const at = Date.now();
  await f.turn(f.ivy, "Hello.");
  await until(() => to(DM).some((m) => m.content === "Hello."), "sent");
  assert.ok(Date.now() - at >= 550);
  await quiet(200);
  assert.equal(to(DM).filter((m) => m.content === "Hello.").length, 1);
  line!.close(4004);
  const out = await until(async () => ((s) => s.state === "off" && s)(await status(f)), "stopped");
  assert.match(out.error, /doesn't accept this bot's token any more/);
  assert.ok(![printed.join("\n"), JSON.stringify(out), JSON.stringify((await f.call("/api/channels")).body)].some((x) => x.includes(TOKEN)));
});
