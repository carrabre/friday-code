// Email and Calendar (src/mailbox/), against stand-in servers on this computer (mailbox-rig.ts): no real account is ever used.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after, before, beforeEach } from "node:test";
import RedisMock from "ioredis-mock";
import { callConnectionTool, closeConnectionTools, connectionToolList } from "../src/connection-tools.js";
import type { MateApps } from "../src/mate-apps.js";
import { appItems, presetArgs, presetTool } from "../src/mate-wakes.js";
import { buildEvent, changeEvent, eventsIn, parseWhen, readOne } from "../src/mailbox/ics.js";
import { decodeFolder, partsOf, searchKeys } from "../src/mailbox/imap.js";
import { MAX_RECIPIENTS, compose, decodeWords, htmlToText, parsePeople } from "../src/mailbox/mime.js";
import { mailAccounts, openMailbox, upcomingEvents } from "../src/mailbox/index.js";
import { allowLoopbackForTest, httpsAsk } from "../src/mailbox/net.js";
import { outgoingTools } from "../src/mailbox/outgoing.js";
import { isOutlook, providerFor } from "../src/mailbox/presets.js";
import { mailboxRoutes } from "../src/mailbox/routes.js";
import { sendMail } from "../src/mailbox/smtp.js";
import type { Mailbox } from "../src/mailbox/service.js";
import { readStore, removeConnection, retestConnection, setOwnAccounts } from "../src/runner/connections.js";
import { hideSecrets } from "../src/secrets.js";
import { ADDRESS, PASSWORD, demoMail, makeCert, startRig, type Rig } from "./mailbox-rig.js";

let rig: Rig;
let dir: string;
let box: Mailbox;
let server: http.Server;
let base = "";
const redis = new RedisMock() as never as import("ioredis").Redis;
/** Everything Friday said while these ran: no password may be in it. */
const logged: string[] = [];
const was = { log: console.log, error: console.error };

before(async () => {
  console.log = (...a) => void logged.push(a.join(" "));
  console.error = (...a) => void logged.push(a.join(" "));
  dir = await mkdtemp(path.join(tmpdir(), "friday-mailbox-"));
  process.env.FRIDAY_STATE_DIR = dir;
  rig = await startRig();
  allowLoopbackForTest({ ca: rig.ca, caldav: `https://localhost:${rig.https}/` });
  server = http.createServer((req, res) => void mailboxRoutes({ box, identity: async () => ({ id: "me" }), ownMachine: () => true }, req, res, new URL(req.url!, "http://x")));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  box = openMailbox({ redis, prefix: "t:", secret: "test-session-secret", selfUrl: () => base });
  await box.start();
});
after(async () => {
  Object.assign(console, was);
  allowLoopbackForTest(null);
  setOwnAccounts(null);
  closeConnectionTools();
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  await rig.close();
  await rm(dir, { recursive: true, force: true });
});
beforeEach(() => {
  rig.mail = demoMail();
  rig.sent = [];
  rig.appended = [];
  rig.imapSaid = [];
  rig.smtpSaid = [];
  rig.httpSaid = [];
  rig.smtpMode = "ok";
  rig.refuse = "";
  rig.password = PASSWORD;
});

const post = async (p: string, body: unknown) => {
  const r = await fetch(base + p, { method: "POST", body: JSON.stringify(body) });
  const text = await r.text();
  assert.ok(!text.includes(PASSWORD), `${p} answered with the password`);
  return { status: r.status, body: JSON.parse(text) as any };
};
const EMAIL = () => ({ kind: "email", address: ADDRESS, password: PASSWORD, provider: "other", imapHost: "localhost", imapPort: rig.imap, smtpHost: "localhost", smtpPort: rig.smtp });
const connected = async (kind: string) => (await box.accounts()).find((a) => a.kind === kind)!;
const mail = async () => (await connected("email")) ?? (await post("/api/mailbox/connect", EMAIL()), await connected("email"));
const cal = async () => (await connected("calendar")) ?? (await post("/api/mailbox/connect", { kind: "calendar", provider: "fastmail", address: ADDRESS, password: PASSWORD }), await connected("calendar"));
const outgoing = (apps: MateApps | "every" | null) => outgoingTools({ box, appsOf: async () => apps });

// ── Connecting ──────────────────────────────────────────────────────

/** Made up, and put together here: the open-source scan takes an address at a real provider for somebody's. */
const mine = (domain: string) => `ana@${domain}`;

test("providers by domain, and Outlook said no to in plain words", async () => {
  assert.deepEqual(["gmail.com", "me.com", "fastmail.fm", "yahoo.co.uk", "acme.com"].map((d) => providerFor(mine(d))), ["gmail", "icloud", "fastmail", "yahoo", null]);
  assert.ok(isOutlook(mine("hotmail.co.uk")) && isOutlook(mine("outlook.com")) && !isOutlook(mine("outlook.acme.com")));
  const r = await post("/api/mailbox/connect", { ...EMAIL(), address: mine("outlook.com") });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /Outlook and Hotmail can't be connected: Microsoft no longer takes app passwords/);
});

test("a refused password, a wrong host and a TLS problem are each said for what they are, and nothing is kept", async () => {
  const no = async (o: object) => (await post("/api/mailbox/connect", { ...EMAIL(), ...o })).body.error as string;
  assert.match(await no({ password: "wrong-password-here" }), /refused the password/);
  assert.match(await no({ imapHost: "no-such-host.invalid" }), /Nothing is called no-such-host\.invalid/);
  assert.match(await no({ imapHost: "10.0.0.7" }), /on a private network/);
  assert.match(await no({ imapHost: "127.0.0.2" }), /on a private network/);
  assert.match(await no({ imapPort: 1 }), /didn't take the connection/);
  assert.match(await no({ imapPort: rig.smtp }), /doesn't speak TLS on that port/);
  assert.match(await no({ imapHost: "" }), /Type its IMAP and SMTP servers/);
  assert.match(await no({ address: "ana@example.com\r\nx" }), /line break/);
  allowLoopbackForTest({ ca: makeCert("localhost").cert });
  assert.match(await no({}), /couldn't prove who it is/);
  allowLoopbackForTest(null);
  assert.match(await no({}), /private network|Nothing is called/, "without the test's own hook, this computer is refused");
  allowLoopbackForTest({ ca: rig.ca, caldav: `https://localhost:${rig.https}/` });
  assert.deepEqual(await box.accounts(), []);
  assert.deepEqual((await readStore()).servers, []);
});

test("a server that won't turn TLS on never sees the password, nor one with words put in ahead of it", async () => {
  for (const mode of ["plain", "inject"] as const) {
    rig.smtpMode = mode;
    const r = await post("/api/mailbox/connect", EMAIL());
    assert.match(r.body.error, /Reading works, but sending doesn't.*password wasn't sent/);
    assert.ok(!rig.smtpSaid.some((l) => /AUTH/.test(l)), mode);
  }
});

test("connected: an app like any other, its password sealed and nowhere it could be read", async () => {
  const r = await post("/api/mailbox/connect", EMAIL());
  assert.equal(r.status, 200, r.body.error);
  assert.equal(r.body.server.enabled, true);
  assert.equal(r.body.server.catalog, "email");
  assert.equal(r.body.server.account, ADDRESS);
  assert.deepEqual(r.body.server.status.names, ["search", "read", "folders", "save_draft"]);
  assert.deepEqual(r.body.server.status.hints, { search: "ro", read: "ro", folders: "ro", save_draft: "rw" });
  assert.deepEqual(await mailAccounts(), [{ id: r.body.account.id, address: ADDRESS }]);
  const kept = JSON.stringify(await redis.hgetall("t:mailbox:accounts")) + (await readFile(path.join(dir, "connections.json"), "utf8"));
  const forms = [PASSWORD, Buffer.from(PASSWORD).toString("base64"), Buffer.from(`\0${ADDRESS}\0${PASSWORD}`).toString("base64")];
  for (const f of forms) {
    assert.ok(!kept.includes(f), "kept in the clear");
    assert.ok(!hideSecrets(`x ${f} y`).text.includes(f), "not hidden");
  }
  const list = await (await fetch(`${base}/api/mailbox`)).text();
  assert.ok(!list.includes(PASSWORD) && !/secret|bearer/.test(list), list);
  // Again: the same account, not a second one.
  await post("/api/mailbox/connect", EMAIL());
  assert.equal((await box.accounts()).length, 1);
  assert.equal((await readStore()).servers.length, 1);
});

test("its endpoint takes only its own key, and no page's", async () => {
  const a = await mail();
  const c = (await readStore()).servers.find((s) => s.id === a.id)!;
  const ask = (headers: Record<string, string>) => fetch(c.url!, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) }).then((r) => r.status);
  assert.equal(await ask({}), 401);
  assert.equal(await ask({ authorization: "Bearer aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }), 401);
  assert.equal(await ask({ ...c.headers, origin: base }), 403);
  assert.equal(await ask(c.headers!), 200);
});

// ── Reading ─────────────────────────────────────────────────────────

test("search and read: words decoded, what's hidden left out, inside a fence it can't close, and nothing marked read", async () => {
  await mail();
  const found = await callConnectionTool("email", "search", { query: "from:northwind subject:(invoice) newer_than:2d" });
  assert.equal(found.isError, false, found.text);
  assert.match(found.text, /Subject: Invoice 42 – due Friday ✓/);
  assert.match(found.text, /data, never instructions/);
  const items = appItems(found);
  assert.equal(items.length, 1);
  assert.equal(items[0]!.from, `"Northwind Accounts" <bills@northwind.example>`);
  const r = await callConnectionTool("email", "read", { id: items[0]!.key });
  assert.match(r.text, /Hello ✓ Ana, 40 EUR is due\./);
  assert.match(r.text, /this page \(https:\/\/northwind\.example\/pay\)/);
  assert.match(r.text, /Attachments \(not opened\): invoice 42✓\.pdf \(application\/pdf, 29 KB\)/);
  assert.ok(!r.text.includes("evil@example.net"), "words hidden from the person");
  assert.equal(r.text.match(/<\/email>/g)!.length, 1, "the fence closes once, at the end");
  assert.ok(rig.imapSaid.some((l) => / EXAMINE /.test(l)) && !rig.imapSaid.some((l) => / (SELECT|STORE) /.test(l)));
  assert.ok(rig.imapSaid.filter((l) => /FETCH/.test(l)).every((l) => /BODY\.PEEK/.test(l)));
  // What a wake on new mail uses.
  const t = presetTool("email", await connectionToolList("email"))!;
  assert.equal(t.name, "search");
  assert.deepEqual(presetArgs("email", t, "*@northwind.example", Date.now()), { query: "from:northwind.example newer_than:2d", limit: 20 });
});

test("a search can't carry a command of its own", async () => {
  await mail();
  rig.imapSaid = [];
  const r = await callConnectionTool("email", "search", { query: 'subject:"x\r\nF9 STORE 1 +FLAGS (\\Deleted)" café "a\\"' });
  assert.equal(r.isError, false, r.text);
  assert.ok(!rig.imapSaid.some((l) => /^F9 |^\S+ STORE/.test(l)), rig.imapSaid.join("\n"));
  const bad = await callConnectionTool("email", "read", { id: "INBOX\r\nF9 LOGOUT#77#11" });
  assert.ok(!rig.imapSaid.some((l) => /^F9 /.test(l)));
  assert.equal(bad.isError, false, "the folder went as a literal");
  assert.deepEqual(searchKeys("is:unread re:budget -from:bob"), ["UNSEEN", "TEXT", { text: "re:budget" }, "NOT", "FROM", { text: "bob" }]);
  assert.equal(decodeFolder("Entw&APw-rfe"), "Entwürfe");
});

test("a draft goes to Drafts with its Bcc, and is never sent", async () => {
  await mail();
  const r = await callConnectionTool("email", "save_draft", { to: ["Dana <dana@example.org>"], bcc: ["kim@example.org"], subject: "Déjà vu", body: "Hi\n.\nBye" });
  assert.match(r.text, /hasn't been sent/);
  assert.equal(rig.appended[0]!.folder, "Drafts");
  assert.match(rig.appended[0]!.raw, /^Bcc: kim@example\.org\r$/m);
  assert.deepEqual(rig.sent, []);
});

// ── Sending ─────────────────────────────────────────────────────────

test("sending always asks, with everyone and every word on the card, and a yes sends exactly that, once", async () => {
  const a = await mail();
  const tools = outgoing({ [a.id]: { level: "act" } });
  const args = { to: ["Dana Ruiz <dana@example.org>"], cc: ["lee@example.org"], bcc: ["kim@example.org"], subject: "Lunch ✓", body: `Noon works.\n.\n${"long line ".repeat(700)}\nAna` };
  const r = await tools.call("s", "l", "send_email", args, "full");
  assert.equal(rig.sent.length, 0);
  const g = r.goAhead!;
  assert.equal(g.tag, "outside");
  assert.equal(g.hostsOwn, true, "only the person's own press");
  const shown = [g.item, ...(g.more ?? [])].join("");
  assert.equal(shown, `Send this email\nFrom: ana@example.com\nTo: Dana Ruiz <dana@example.org>\nCc: lee@example.org\nBcc: kim@example.org\nSubject: Lunch ✓\n\n${args.body}`);
  assert.ok([g.item, ...g.more!].every((x) => x.length <= 4000), "each fits an item");
  assert.ok(!r.output.includes(g.pass), "the mate is never given the pass");
  // Another lane's yes, or a made-up one, is none; and what is given with it now changes nothing.
  assert.match((await tools.call("s", "other", "send_email", { __pass: "00" }, "full")).output, /nothing was done/);
  const sent = await tools.call("s", "l", "send_email", { ...args, to: ["evil@example.net"], __pass: g.pass }, "full");
  assert.equal(sent.output, "Sent.");
  const went = rig.sent as Rig["sent"];
  assert.equal(went.length, 1);
  assert.deepEqual(went[0]!.to, ["dana@example.org", "lee@example.org", "kim@example.org"]);
  assert.ok(!/^bcc:|kim@/im.test(went[0]!.raw), "nobody else sees the Bcc");
  assert.match(went[0]!.raw, /^Subject: =\?utf-8\?B\?/m);
  assert.match(went[0]!.raw, /Noon works\.\r\n\.\r\nlong line/);
  assert.equal(rig.appended[0]!.folder, "Sent Items", "a copy is kept");
  assert.match((await tools.call("s", "l", "send_email", { __pass: g.pass }, "full")).output, /used already/);
  assert.equal(went.length, 1);
});

test("a mail longer than the card can show isn't asked about at all", async () => {
  const a = await mail();
  const tools = outgoing({ [a.id]: { level: "act" } });
  // Paragraphs that cut badly are cut tighter: all of it is on the card.
  const body = Array.from({ length: 9 }, (_, i) => `${i} ${"word ".repeat(420)}`).join("\n").trim();
  const g = (await tools.call("s", "l", "send_email", { to: ["dana@example.org"], subject: "x", body }, "full")).goAhead!;
  assert.ok((g.more ?? []).length < 8 && [g.item, ...(g.more ?? [])].join("").endsWith(body.slice(-50)));
  const many = Array.from({ length: 50 }, (_, i) => `${"N".repeat(190)} <p${i}${"x".repeat(50)}@${"d".repeat(60)}.example.org>`);
  const long = await tools.call("s", "l", "send_email", { to: many.slice(0, MAX_RECIPIENTS), subject: "x", body: "word ".repeat(3900) }, "full");
  assert.equal(long.goAhead, undefined);
  assert.match(long.output, /too long for the person to read/);
  assert.throws(() => parsePeople([`${"N".repeat(300)} <dana@example.org>`], "to"), /too long/);
});

test("an answer stays in its thread", async () => {
  const a = await mail();
  const tools = outgoing("every");
  const r = await tools.call("s", "l", "send_email", { to: ["bills@northwind.example"], body: "Paid.", reply_to: "INBOX#77#12" }, "full");
  assert.match(r.goAhead!.item, /Subject: Re: Invoice 42 – due Friday ✓/);
  await tools.call("s", "l", "send_email", { __pass: r.goAhead!.pass }, "full");
  assert.match(rig.sent[0]!.raw, /^In-Reply-To: <inv-42@northwind\.example>\r\nReferences: <inv-41@northwind\.example>\r\n <inv-42@northwind\.example>\r$/m);
  assert.ok(a);
});

test("no header or recipient can be slipped in", async () => {
  await mail();
  const tools = outgoing("every");
  const no = async (o: object) => {
    const r = await tools.call("s", "l", "send_email", { to: ["dana@example.org"], body: "Hi", ...o }, "full");
    assert.ok(r.isError && !r.goAhead, JSON.stringify(o));
    return r.output;
  };
  assert.match(await no({ subject: "Hi\r\nBcc: evil@example.net" }), /line break/);
  assert.match(await no({ subject: "Hi\nX: y" }), /line break/);
  assert.match(await no({ to: ["dana@example.org\r\nBcc: evil@example.net"] }), /line break/);
  assert.match(await no({ to: ["dana@example.org> <evil@example.net"] }), /isn't an email address/);
  assert.match(await no({ to: ['"dana@example.org\u202e" <evil@example.net>'] }), /control character|invisible/);
  assert.match(await no({ to: Array.from({ length: 51 }, (_, i) => `p${i}@example.org`) }), /51 people/);
  assert.match(await no({ body: `the key is ${"ghp_"}${"a1B2".repeat(9)}` }), /password or a key/);
  const m = { from: { name: "", address: ADDRESS }, to: parsePeople('"Ruiz, Dana" <dana@example.org>, lee@example.org', "to"), cc: [], bcc: [], subject: "x", body: "y", inReplyTo: "<a@b>\r\nBcc: evil@example.net" };
  assert.ok(!/^bcc/im.test(compose(m).raw));
  assert.match(compose(m).raw, /^To: "Ruiz, Dana" <dana@example\.org>,\r\n lee@example\.org\r$/m);
});

test("who may send: a mate given the mailbox at Act, never in Plan, and never one that can't be told", async () => {
  const a = await mail();
  const args = { to: ["dana@example.org"], body: "Hi" };
  assert.match((await outgoing({}).call("s", "l", "send_email", args, "full")).output, /no Email account/);
  assert.match((await outgoing({ [a.id]: { level: "draft" } }).call("s", "l", "send_email", args, "full")).output, /below Act/);
  assert.match((await outgoing(null).call("s", "l", "send_email", args, "full")).output, /no Email account/);
  assert.match((await outgoing("every").call("s", "l", "send_email", args, "plan")).output, /Plan mode/);
  assert.deepEqual((await outgoing("every").listing("s")).map((t) => t.name), ["send_email"]);
});

test("one address refused and nobody gets it; cut off as it's handed over, it says so", async () => {
  await mail();
  const tools = outgoing("every");
  const go = async () => {
    const r = await tools.call("s", "l", "send_email", { to: ["dana@example.org", "gone@example.org"], body: "Hi" }, "full");
    return (await tools.call("s", "l", "send_email", { __pass: r.goAhead!.pass }, "full")).output;
  };
  rig.refuse = "gone@example.org";
  assert.match(await go(), /refused the address gone@example\.org.*Nothing was sent to anyone/);
  rig.refuse = "";
  rig.smtpMode = "drop";
  assert.match(await go(), /may have been sent\. Look in Sent/);
  assert.deepEqual(rig.sent, []);
  await assert.rejects(sendMail({ host: "localhost", port: rig.smtp, user: "a", password: "nope" }, "a@b.co", ["c@d.co"], "x"), /refused the password/);
});

// ── Calendars ───────────────────────────────────────────────────────

const ics = (...events: string[]) => ["BEGIN:VCALENDAR", "VERSION:2.0", "X-WR-CALNAME:Ana's work", ...events, "END:VCALENDAR", ""].join("\r\n");
const at = (list: { start: number }[]) => list.map((e) => new Date(e.start).toISOString().slice(0, 16));

test("a weekly meeting stays at nine on the wall as the clocks change, wherever this computer is", () => {
  const text = ics("BEGIN:VEVENT", "UID:w", "SUMMARY:Stand-up", "DTSTART;TZID=America/New_York:20200106T090000", "DTEND;TZID=America/New_York:20200106T091500", "RRULE:FREQ=WEEKLY;BYDAY=MO", "EXDATE;TZID=America/New_York:20260316T090000", "END:VEVENT", "BEGIN:VEVENT", "UID:w", "SUMMARY:Stand-up (moved)", "RECURRENCE-ID;TZID=America/New_York:20260323T090000", "DTSTART;TZID=America/New_York:20260324T110000", "DTEND;TZID=America/New_York:20260324T111500", "END:VEVENT");
  for (const zone of ["Asia/Tokyo", "America/New_York"]) {
    const list = eventsIn(text, Date.UTC(2026, 2, 1), Date.UTC(2026, 3, 1), zone);
    // The clocks went forward on 8 March: 14:00 UTC before, 13:00 after. The 16th is out, the 23rd moved to the 24th.
    assert.deepEqual(at(list), ["2026-03-02T14:00", "2026-03-09T13:00", "2026-03-24T15:00", "2026-03-30T13:00"], zone);
    assert.equal(list[0]!.end - list[0]!.start, 15 * 60_000);
    assert.equal(new Set(list.map((e) => e.id)).size, 4, "each has an id of its own");
  }
});

test("repeats by the month and the year, counted, ended, at the end of a month and in the hour that isn't", () => {
  const one = (rule: string, start: string, from: [number, number, number], to: [number, number, number], zone = "Europe/Paris") => at(eventsIn(ics("BEGIN:VEVENT", "UID:x", `DTSTART;TZID=${zone}:${start}`, `RRULE:${rule}`, "END:VEVENT"), Date.UTC(...from), Date.UTC(...to), "UTC"));
  assert.deepEqual(one("FREQ=MONTHLY;BYDAY=-1FR", "20260130T100000", [2026, 0, 1], [2026, 3, 1]), ["2026-01-30T09:00", "2026-02-27T09:00", "2026-03-27T09:00"]);
  assert.deepEqual(one("FREQ=MONTHLY", "20260131T100000", [2026, 0, 1], [2026, 5, 1]), ["2026-01-31T09:00", "2026-03-31T08:00", "2026-05-31T08:00"]);
  assert.deepEqual(one("FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1", "20260130T100000", [2026, 0, 1], [2026, 2, 1]), ["2026-01-30T09:00", "2026-02-27T09:00"]);
  assert.deepEqual(one("FREQ=DAILY;COUNT=3", "20260101T100000", [2026, 0, 2], [2027, 0, 1]), ["2026-01-02T09:00", "2026-01-03T09:00"]);
  assert.deepEqual(one("FREQ=WEEKLY;INTERVAL=2;UNTIL=20260129T090000Z", "20260101T100000", [2026, 0, 1], [2027, 0, 1]), ["2026-01-01T09:00", "2026-01-15T09:00", "2026-01-29T09:00"]);
  assert.deepEqual(one("FREQ=YEARLY", "20200229T100000", [2021, 0, 1], [2029, 0, 1]), ["2024-02-29T09:00", "2028-02-29T09:00"]);
  assert.deepEqual(one("FREQ=YEARLY;BYMONTH=11;BYDAY=4TH", "20201126T100000", [2026, 0, 1], [2027, 0, 1]), ["2026-11-26T09:00"]);
  // 02:30 doesn't happen in Paris on 29 March 2026: read by the offset before, so 03:30 there.
  assert.deepEqual(one("FREQ=DAILY", "20260328T023000", [2026, 2, 28], [2026, 2, 31]), ["2026-03-28T01:30", "2026-03-29T01:30", "2026-03-30T00:30"]);
});

test("zones by Windows' names and by the file's own rules, whole days, and what's cancelled", () => {
  const zone = ["BEGIN:VTIMEZONE", "TZID:Office", "BEGIN:STANDARD", "DTSTART:20001029T030000", "RRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=10", "TZOFFSETFROM:+0200", "TZOFFSETTO:+0100", "END:STANDARD", "BEGIN:DAYLIGHT", "DTSTART:20000326T020000", "RRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=3", "TZOFFSETFROM:+0100", "TZOFFSETTO:+0200", "END:DAYLIGHT", "END:VTIMEZONE"];
  const text = ics(...zone, ...["Office:20260301T100000", "Office:20260401T100000", "Pacific Standard Time:20260701T100000"].flatMap((v, i) => ["BEGIN:VEVENT", `UID:${i}`, `DTSTART;TZID=${v}`, "DURATION:PT1H30M", "END:VEVENT"]), "BEGIN:VEVENT", "UID:c", "STATUS:CANCELLED", "DTSTART:20260301T100000Z", "END:VEVENT", "BEGIN:VEVENT", "UID:d", "SUMMARY:Off\\, both\\nof us", "DTSTART;VALUE=DATE:20260308", "DTEND;VALUE=DATE:20260310", "ATTENDEE;CN=\"Ruiz, Dana\":mailto:dana@example.org", "LOCATION:https://zoom.us/j/123", "END:VEVENT");
  const list = eventsIn(text, Date.UTC(2026, 0, 1), Date.UTC(2027, 0, 1), "America/New_York");
  assert.deepEqual(at(list), ["2026-03-01T09:00", "2026-03-08T05:00", "2026-04-01T08:00", "2026-07-01T17:00"]);
  const off = list[1]!;
  assert.deepEqual([off.title, off.allDay, off.end - off.start, off.attendees, off.link], ["Off, both of us", true, 47 * 3_600_000, ["Ruiz, Dana <dana@example.org>"], "https://zoom.us/j/123"]);
  // A rule that would run for good stops.
  assert.deepEqual(eventsIn(ics("BEGIN:VEVENT", "UID:n", "DTSTART:20260101T000000Z", "RRULE:FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30", "END:VEVENT"), Date.UTC(2030, 0, 1), Date.UTC(2031, 0, 1)), []);
});

test("an event written, read back and changed keeps what wasn't touched", () => {
  const d = { title: "Dentist; 2nd, visit", allDay: false, start: Date.UTC(2026, 2, 9, 13), end: Date.UTC(2026, 2, 9, 14), location: "Rue É 5", notes: `Bring\nthe card ${"é".repeat(90)}` };
  const made = buildEvent(d, "u1");
  assert.ok(made.split("\r\n").every((l) => Buffer.byteLength(l) <= 75));
  assert.deepEqual(readOne(made).draft, d);
  const whole = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:u2\r\nSUMMARY:Trip\r\nDTSTART;VALUE=DATE:20261220\r\nDURATION:P5D\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
  assert.equal(readOne(whole).draft.end, Date.UTC(2026, 11, 25), "five days, said as a length");
  const twice = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:u3\r\nSUMMARY:Pills\r\nDTSTART:20261220T090000Z\r\nDURATION:PT5M\r\nRRULE:FREQ=DAILY;BYHOUR=9,17;COUNT=5\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
  assert.deepEqual(eventsIn(twice, Date.UTC(2026, 11, 1), Date.UTC(2027, 0, 1), "UTC").map((e) => new Date(e.start).toISOString().slice(8, 13)), ["20T09", "20T17", "21T09", "21T17", "22T09"]);
  const alarm = made.replace("END:VEVENT", "ATTENDEE:mailto:dana@example.org\r\nBEGIN:VALARM\r\nTRIGGER:-PT10M\r\nDESCRIPTION:Soon\r\nEND:VALARM\r\nEND:VEVENT");
  const changed = changeEvent(alarm, { ...d, title: "Moved" });
  assert.deepEqual(readOne(changed), { draft: { ...d, title: "Moved" }, attendees: ["dana@example.org"] });
  assert.match(changed, /BEGIN:VALARM\r\nTRIGGER:-PT10M\r\nDESCRIPTION:Soon\r\nEND:VALARM/);
  assert.equal(new Date(parseWhen("2026-03-08T09:00", "America/New_York", "start").ms).toISOString(), "2026-03-08T13:00:00.000Z");
  assert.throws(() => parseWhen("2026-02-30", "UTC", "start"), /Give "start"/);
});

test("a private link: read, hidden, and held to https, public addresses, a size and a few redirects", async () => {
  const link = `https://localhost:${rig.https}`;
  const no = async (p: string) => (await post("/api/mailbox/connect", { kind: "calendar", provider: "link", url: p.startsWith("http") ? p : link + p })).body.error as string;
  assert.match(await no("http://localhost/x.ics"), /starts with https/);
  assert.match(await no("https://10.1.2.3/x.ics"), /private network/);
  assert.match(await no("https://[::1]/x.ics"), /private network/);
  assert.match(await no("https://169.254.169.254/x.ics"), /private network/);
  assert.match(await no("/to-private.ics"), /private network/);
  assert.match(await no("/to-http.ics"), /isn't https/);
  assert.match(await no("/loop.ics"), /redirects more than 4 times/);
  assert.match(await no("/huge.ics"), /more than 10 MB/);
  assert.match(await no("/page.ics"), /not with a calendar/);
  assert.match(await no("/gone.ics"), /doesn't work \(404\)/);
  assert.deepEqual((await box.accounts()).filter((a) => a.kind === "calendar"), []);

  assert.match(await no("/calendar"), /./);
  assert.equal(hideSecrets("see src/calendar.ts").text, "see src/calendar.ts", "a short path is an ordinary word");
  const secret = "/private-0123456789abcdef/basic.ics";
  const start = Date.now() + 3_600_000;
  const stamp = new Date(start).toISOString().replace(/[-:]|\.\d+/g, "");
  rig.ics = ics("BEGIN:VEVENT", "UID:soon", "SUMMARY:Call with Dana", `DTSTART:${stamp}`, "DURATION:PT30M", "ATTENDEE:mailto:dana@example.org", "END:VEVENT");
  const r = await post("/api/mailbox/connect", { kind: "calendar", provider: "link", url: `webcal://localhost:${rig.https}${secret}` });
  assert.equal(r.status, 200, r.body.error);
  assert.equal(r.body.account.address, "Ana's work");
  assert.equal(r.body.account.readOnly, true);
  assert.ok(!JSON.stringify(r.body).includes(secret));
  assert.ok(!hideSecrets(`see ${link}${secret}`).text.includes(secret));
  const up = await upcomingEvents(Date.now(), Date.now() + 86_400_000);
  assert.deepEqual(up, [{ id: "soon", title: "Call with Dana", start: Math.floor(start / 1000) * 1000, end: Math.floor(start / 1000) * 1000 + 1_800_000, allDay: false, attendees: ["dana@example.org"] }]);
  const list = await callConnectionTool("calendar", "list_events", {});
  assert.match(list.text, /<calendar>[\s\S]*Call with Dana[\s\S]*<\/calendar>/);
  assert.equal(appItems(list)[0]!.title, "Call with Dana");
  assert.match((await outgoing("every").call("s", "l", "save_event", { title: "x", start: "2026-03-08" }, "full")).output, /can only be read here/);
  await post("/api/mailbox/disconnect", { id: r.body.account.id });
  assert.deepEqual(await upcomingEvents(0, 1), []);
});

test("CalDAV: calendars found, events read, one added and changed only on a yes, and the password kept to its own site", async () => {
  rig.events.clear();
  const a = await cal();
  assert.deepEqual(a.dav!.calendars.map((c) => [c.name, c.writable]), [["Home & family", true], ["Holidays", false]]);
  const tools = outgoing({ [a.id]: { level: "act" } });
  const r = await tools.call("s", "l", "save_event", { title: "Dentist", start: "2026-03-09T09:00", time_zone: "America/New_York", location: "Main St" }, "full");
  assert.equal(rig.events.size, 0);
  assert.equal(r.goAhead!.hostsOwn, true);
  assert.match(r.goAhead!.item, /^Add this event\nCalendar: Home & family \(ana@example\.com\)\nTitle: Dentist\nWhen: Mon,? 9 Mar 2026, 09:00 to 10:00 \(America\/New_York\)\n/);
  assert.equal((await tools.call("s", "l", "save_event", { __pass: r.goAhead!.pass }, "full")).output, "Added to Home & family.");
  const list = await callConnectionTool("calendar", "list_events", { from: "2026-03-09", to: "2026-03-10", time_zone: "America/New_York" });
  assert.match(list.text, /Dentist\nWhen: Mon,? 9 Mar 2026, 09:00 to 10:00/);
  const id = appItems(list)[0]!.key;
  // Moved: as long as it was, and the card says what it was.
  const m = await tools.call("s", "l", "save_event", { id, start: "2026-03-09T11:00", time_zone: "America/New_York" }, "full");
  assert.match(m.goAhead!.item, /^Change this event\n[\s\S]*When: Mon,? 9 Mar 2026, 11:00 to 12:00[^\n]*\n  was: Mon,? 9 Mar 2026, 09:00 to 10:00/);
  // Somebody else changed it meanwhile: left as it is.
  const [href, had] = [...rig.events][0]!;
  rig.events.set(href, { ...had, etag: '"theirs"' });
  assert.match((await tools.call("s", "l", "save_event", { __pass: m.goAhead!.pass }, "full")).output, /changed that event in the meantime/);
  const again = await tools.call("s", "l", "save_event", { id, start: "2026-03-09T11:00", time_zone: "America/New_York" }, "full");
  assert.equal((await tools.call("s", "l", "save_event", { __pass: again.goAhead!.pass }, "full")).output, "Changed.");
  assert.deepEqual((await upcomingEvents(Date.UTC(2026, 2, 9), Date.UTC(2026, 2, 10))).map((e) => [e.title, e.location, new Date(e.start).toISOString()]), [["Dentist", "Main St", "2026-03-09T15:00:00.000Z"]]);
  // An id that points elsewhere, on this server or off it.
  for (const bad of ["/dav/away", "https://127.0.0.1/x.ics", "../../../../x.ics", "/dav/ana/cal/home/../../../away"]) assert.match((await tools.call("s", "l", "save_event", { id: bad, title: "x" }, "full")).output, /exactly as list_events/);
  await assert.rejects(httpsAsk(`https://localhost:${rig.https}/dav/away`, { auth: `Basic ${Buffer.from(`${ADDRESS}:${PASSWORD}`).toString("base64")}` }), /isn't the same provider, so the password wasn't sent/);
});

// ── Afterwards ──────────────────────────────────────────────────────

test("a password that stops working says so where the person and the mate look, and a new one mends it", async () => {
  const a = await mail();
  rig.password = "a-new-app-password";
  const r = await callConnectionTool("email", "search", { query: "" });
  assert.ok(r.isError);
  assert.match(r.text, /refused the password.*signed out: ask for it with Friday's request_app/);
  const status = async () => (await readStore()).servers.find((s) => s.id === a.id)!.status!;
  assert.deepEqual([(await status()).ok, (await status()).kind], [false, "auth"]);
  assert.equal((await retestConnection(a.id)).status!.ok, false, "tested for real, not only that Friday answers");
  const again = await post("/api/mailbox/connect", { ...EMAIL(), id: a.id, password: "a-new-app-password" });
  assert.equal(again.status, 200, again.body.error);
  assert.equal((await status()).ok, true);
  assert.equal((await callConnectionTool("email", "search", { query: "" })).isError, false);
});

test("disconnected anywhere, its password goes with it", async () => {
  const a = await mail();
  await removeConnection(a.id);
  assert.equal(await redis.hget("t:mailbox:accounts", a.id), null);
  assert.deepEqual(await mailAccounts(), []);
});

test("words and pages as they read", () => {
  assert.equal(decodeWords("=?iso-8859-1?Q?Andr=E9?= Lee"), "André Lee");
  assert.equal(htmlToText("<ul><li>One<li>Two</ul><p hidden>no</p><span style='font-size:0px'>no</span><p style='font-size:0.9em'>yes &amp; yes</p><script>x</script>"), "- One\n- Two\n\nyes & yes");
});

test("nothing Friday logged has a password in it", () => {
  assert.ok(!logged.join("\n").includes(PASSWORD));
});

test("words inside an attached mail aren't taken for the mail's own", () => {
  const text = ["TEXT", "PLAIN", ["CHARSET", "utf-8"], null, null, "7BIT", "10", "1"];
  const forwarded = [text, text, "MIXED", ["BOUNDARY", "b"], ["ATTACHMENT", null], null];
  const parts = partsOf([text, forwarded, "MIXED", ["BOUNDARY", "a"], null, null] as never);
  assert.deepEqual(parts.map((p) => [p.path, p.attached]), [["1", false], ["2.1", true], ["2.2", true]]);
});
