// Voice with a crew mate (Arun, 2026-12-26): what of an answer is read aloud (no code, links or tables), in whose voice (this
// computer's own, never an online one), which answers, and that a stop is silence at once; and the setting, off unless turned on.
import assert from "node:assert/strict";
import type http from "node:http";
import { Readable } from "node:stream";
import { test } from "node:test";
import RedisMock from "ioredis-mock";
import type { Redis } from "ioredis";
import { finishedAnswer, ownVoice, pieces, reader, spokenText } from "../src/client/read-aloud.js";
import { mateVoiceRoutes } from "../src/routes/mate-voice.js";
import { TeammateStore, type Teammate } from "../src/teammates.js";
import type { SessionEvent } from "../src/types.js";

test("an answer as it is said: its words, never its code, links' addresses, pictures or tables", () => {
  const md = [
    "## What changed",
    "",
    "I updated **the pricing page** and _checked_ it. See [the plan](https://demo.test/a_(b)) or https://demo.test/raw. ✅",
    "",
    "```ts",
    "const secret = 1;",
    "```",
    "",
    "| Page | Visits |",
    "| --- | ---: |",
    "| Home | 1200 |",
    "",
    "- Open the `Settings` page",
    "- Run `npm run build --all`, then wait",
    "1. [x] nothing",
    "![chart](chart.png)",
    "",
    "    indented code()",
    "Preview: http://localhost:3000",
    "Is that right?",
  ].join("\n");
  const said = spokenText(md);
  assert.equal(said, "What changed. I updated the pricing page and checked it. See the plan or. Open the Settings page. Run, then wait. nothing. Is that right?");
  for (const no of ["secret", "http", "demo.test", "1200", "Visits", "npm", "chart", "indented", "localhost", "**", "`", "|"]) assert.ok(!said.includes(no), no);
  assert.equal(spokenText("Done.\n\n```sh\nrm x"), "Done.", "code the answer never closed");
  assert.equal(spokenText("~~~\ncode\n~~~\nAfter"), "After.");
  assert.equal(spokenText("```\nonly code\n```"), "");
  assert.equal(spokenText("Fichier prêt: 日本語です。"), "Fichier prêt: 日本語です。");
  assert.equal(spokenText("a | b is a choice"), "a | b is a choice.", "a bar in a sentence isn't a table");
});

test("said in short pieces, with nothing lost", () => {
  const text = "One. Two is longer! Version 1.2 is out? " + "word ".repeat(120).trim() + ".";
  const got = pieces(text, 80);
  assert.ok(got.every((p) => p.length <= 80), JSON.stringify(got));
  assert.equal(got.join(" "), text);
  assert.deepEqual(pieces(""), []);
});

const v = (name: string, lang: string, localService: boolean, d = false) => ({ name, lang, localService, default: d });
test("only this computer's own voice, in your language", () => {
  assert.equal(ownVoice([v("Online", "en-US", false, true), v("Alex", "en_US", true), v("Thomas", "fr-FR", true)], "en")?.name, "Alex");
  assert.equal(ownVoice([v("Online", "en-US", false, true)], "en"), null);
  assert.equal(ownVoice([v("Alex", "en-US", true)], "de"), null);
  assert.equal(ownVoice([v("A", "en-GB", true), v("B", "en-US", true, true)], "en")?.name, "B");
});

let seq = 0;
const ev = (body: object, ts: number, lane = "nova") => ({ seq: ++seq, ts, actor: { kind: "agent", id: "a", name: "Nova" }, body, lane }) as unknown as SessionEvent;
const say = (text: string, ts: number, tools = 0, lane?: string) => ev({ type: "agent.message", text, toolCalls: Array.from({ length: tools }, () => ({ name: "x" })) }, ts, lane);
const start = (ts: number) => ev({ type: "run.started" }, ts);
const end = (ts: number, outcome = "done") => ev({ type: "run.ended", outcome }, ts);

test("only a finished answer that ended since the page opened: not history, not steps, not a failed or running turn", () => {
  const turn = [start(1), say("Looking…", 2, 1), say("All done.", 3), end(4)];
  assert.equal(finishedAnswer(turn, "nova", 0)?.text, "All done.");
  assert.equal(finishedAnswer(turn, "nova", 4)?.text, "All done.", "begun before the page opened, ended after");
  assert.equal(finishedAnswer(turn, "nova", 5), null, "history");
  assert.equal(finishedAnswer(turn, "ivy", 0), null, "another mate's");
  assert.equal(finishedAnswer(turn.slice(0, 3), "nova", 0), null, "not finished yet");
  assert.equal(finishedAnswer([start(1), say("Half", 2), end(3, "error")], "nova", 0), null);
  assert.equal(finishedAnswer([start(1), say("A step", 2, 1), end(3)], "nova", 0), null);
  assert.equal(finishedAnswer([...turn, ev({ type: "instruction", text: "and now?" }, 5)], "nova", 0), null, "written to again");
  assert.equal(finishedAnswer([...turn, start(6)], "nova", 0), null);
});

test("a stop is silence at once, and nothing more of that answer; a new one takes its place", () => {
  const said: { text: string; onend: () => void }[] = [];
  let cancels = 0;
  const voices = [v("Alex", "en-US", true)];
  const synth = { speak: (u: unknown) => void said.push(u as never), cancel: () => void cancels++, getVoices: () => voices } as unknown as SpeechSynthesis;
  const r = reader(synth, () => "en", (text) => ({ text }) as unknown as SpeechSynthesisUtterance);
  const long = `${"First part here. ".repeat(20)}`;
  assert.equal(r.say(long), true);
  assert.equal(said.length, 1);
  said[0]!.onend();
  assert.equal(said.length, 2, "one piece after another");
  r.stop();
  assert.equal(cancels, 1);
  assert.equal(r.speaking, false);
  said[1]!.onend();
  assert.equal(said.length, 2, "nothing after the stop");
  r.say("Second.");
  assert.equal(said.at(-1)!.text, "Second.");
  said.at(-1)!.onend();
  assert.equal(r.speaking, false);
  assert.equal(r.say("```\ncode\n```"), false, "nothing to say");
  voices.length = 0;
  assert.equal(r.say("Hello."), false, "no voice of its own: quiet");
});

test("the setting: off unless turned on, kept on the mate", async () => {
  const store = new TeammateStore(new (RedisMock as unknown as new (o: object) => Redis)({ port: 35_001 }), "friday:");
  await store.put({ id: "mate1", name: "Nova", role: "", tool: "claude", folder: "", lane: "nova", created: 1 } as unknown as Teammate);
  assert.equal((await store.get("mate1"))?.readAloud, undefined);
  const call = async (path: string, body: unknown, method = "POST") => {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method, headers: {} }) as unknown as http.IncomingMessage;
    let status = 0;
    const res = { writeHead: (s: number) => ((status = s), res), setHeader: () => {}, end: () => {}, set statusCode(s: number) { status = s; } } as unknown as http.ServerResponse;
    return { took: await mateVoiceRoutes(store, req, res, new URL(path, "http://x")), status };
  };
  assert.deepEqual(await call("/api/teammates/mate1/read-aloud", { on: true }), { took: true, status: 200 });
  assert.equal((await store.get("mate1"))?.readAloud, true);
  assert.equal((await call("/api/teammates/mate1/read-aloud", { on: "yes" })).status, 400);
  await call("/api/teammates/mate1/read-aloud", { on: false });
  assert.equal((await store.get("mate1"))?.readAloud, undefined);
  assert.equal((await call("/api/teammates/gone1/read-aloud", { on: true })).status, 404);
  assert.equal((await call("/api/teammates/mate1/other", {})).took, false);
});
