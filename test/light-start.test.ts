import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { asideNote, claudeSetup, fitting, helperFiles, lightSettings, namedIn, setAside, settingsTag, toolsIn, usedIn, type Kit } from "../src/runner/light-start.js";

const DAY = 86_400_000;
const NOW = 1_800_000_000_000;
/** `n` conversations in other folders, then the ones given. */
const kit = (files: Record<string, { servers?: string[]; agents?: string[] }>, n = 30): Kit => ({
  v: 1,
  scanned: NOW,
  seen: [],
  tools: {},
  begun: {},
  sets: {},
  files: Object.fromEntries([
    ...Array.from({ length: n }, (_, i) => [`/p/-other/t${i}.jsonl`, { size: 1, at: 1, servers: [], agents: [] }] as const),
    ...Object.entries(files).map(([f, u]) => [f, { size: 1, at: 1, servers: u.servers ?? [], agents: u.agents ?? [] }] as const),
  ]),
});

test("a server is there from the start only where a third of the conversations use it; an agent that three used, or one here, stays", () => {
  const files = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`/p/-w${i}/t.jsonl`, { servers: ["claude_ai_Gmail"] }]));
  const k = kit({
    ...files,
    "/p/-a/1.jsonl": { servers: ["rea"], agents: ["Reviewer", "Tester"] },
    "/p/-a/2.jsonl": {},
    "/p/-b/2.jsonl": { servers: ["kiln"], agents: ["Reviewer"] },
    "/p/-b/3.jsonl": {},
    "/p/-b/4.jsonl": {},
    "/p/-b/5.jsonl": {},
    "/p/-c/3/subagents/x.jsonl": { agents: ["Reviewer"] },
  });
  const helpers = [{ name: "Reviewer", at: 0 }, { name: "Poet", at: 0 }, { name: "Tester", at: 0 }];
  const all = ["claude.ai Gmail", "rea", "kiln"];
  assert.deepEqual(setAside(k, helpers, all, new Set(), "/z", NOW), { servers: ["kiln", "rea"], agents: ["Poet", "Tester"] });
  assert.deepEqual(setAside(k, helpers, all, new Set(), "/a", NOW), { servers: ["kiln"], agents: ["Poet"] }, "half of the conversations here");
  assert.deepEqual(setAside(k, helpers, all, new Set(), "/b", NOW).servers, ["kiln", "rea"], "one in four here");
});

test("one conversation's subagents are one conversation", () => {
  const k = kit(Object.fromEntries([1, 2, 3, 4].map((i) => [`/p/-a/1/subagents/${i}.jsonl`, { servers: ["rea"] }])));
  assert.deepEqual(setAside(k, [], ["rea"], new Set(), "/z", NOW).servers, ["rea"]);
});

test("nothing is set aside with little history, or when the project brings it; an agent just added stays", () => {
  assert.deepEqual(setAside(kit({}, 5), [{ name: "Poet", at: 0 }], ["rea"], new Set(), "/z", NOW), { servers: [], agents: [] });
  assert.deepEqual(setAside(kit({}), [{ name: "Poet", at: NOW - DAY }], ["old", "mine"], new Set(["mine"]), "/z", NOW), { servers: ["old"], agents: [] });
});

test("only real calls are read from a transcript, not talk of them", () => {
  const got: string[] = [];
  const on = { server: (n: string) => got.push(`s ${n}`), agent: (n: string) => got.push(`a ${n}`) };
  usedIn(Buffer.from('{"message":{"content":[{"type":"tool_use","id":"t1","name":"mcp__claude_ai_Gmail__search","input":{}}]}}\n{"message":{"content":[{"type":"tool_use","id":"t2","name":"Agent","input":{"prompt":"é","subagent_type":"Code Reviewer"}}]}}\n'), on);
  usedIn(Buffer.from(JSON.stringify({ text: '{"type":"tool_use","name":"mcp__rea__x"} "subagent_type":"Poet"' })), on);
  assert.deepEqual(got, ["s claude_ai_Gmail", "a Code Reviewer"]);
});

test("a server is found by what it is wanted for, from the tools it last had", () => {
  const tools: Kit["tools"] = {};
  toolsIn(Buffer.from('{"attachment":{"addedNames":["Bash","mcp__claude_ai_Gmail__create_draft","mcp__claude_ai_Gmail__send_message","mcp__paper__create_artboard","mcp__paper__get_screenshot"],"x":1}}\n'), tools);
  toolsIn(Buffer.from(JSON.stringify({ text: '"addedNames":["mcp__fake__x"]' })), tools);
  assert.deepEqual(tools, { claude_ai_Gmail: ["create_draft", "send_message"], paper: ["create_artboard", "get_screenshot"] });
  const all = ["claude.ai Gmail", "paper", "rea"];
  assert.deepEqual(fitting("save a draft of the message", all, tools).map((f) => f.server), ["claude.ai Gmail"]);
  assert.deepEqual(fitting("draw it on artboards", all, tools), [{ server: "paper", score: 1 }]);
  assert.deepEqual(fitting("create one", all, tools).map((f) => f.score), [0.5, 0.5], "a word two of them have picks neither");
  assert.deepEqual(fitting("get the list of tools", all, tools), []);
});

test("a message that names one brings it back, by the name a person says", () => {
  const names = ["claude.ai Clinical Trials", "plugin:acme:acme", "rea", "SRE (Site Reliability Engineer)"];
  assert.deepEqual(namedIn("Look it up in clinical trials, please", names), ["claude.ai Clinical Trials"]);
  // A word any task may have is a server's name only when it is said as one.
  const plain = ["claude.ai Render", "edge", "claude.ai Figma"];
  assert.deepEqual(namedIn("Then render the list once. An edge case: render() again", plain), []);
  assert.deepEqual(namedIn("look at the logs on Render, and check figma", plain), ["claude.ai Render", "claude.ai Figma"]);
  assert.deepEqual(namedIn("use the edge server", plain), ["edge"]);
  assert.deepEqual(namedIn("render", plain, true), ["claude.ai Render"]);
  assert.deepEqual(namedIn("open Acme", names), ["plugin:acme:acme"]);
  assert.deepEqual(namedIn("the area is really ready", names), []);
  assert.deepEqual(namedIn("ask the SRE (Site Reliability Engineer).", names), ["SRE (Site Reliability Engineer)"]);
});

test("the hooks stay beside what is set aside, and nothing aside leaves them as they were", () => {
  const base = { hooks: { Stop: [] } };
  assert.equal(lightSettings(base, [], false), base);
  assert.deepEqual(lightSettings(base, ["Poet"], true), {
    ...base,
    permissions: { deny: ["ReportFindings", "ShareOnboardingGuide", "Agent(Poet)"] },
    env: { SLASH_COMMAND_TOOL_CHAR_BUDGET: "8000" },
  });
  assert.equal(settingsTag(base), settingsTag({ hooks: { Stop: [] } }));
  assert.equal(asideNote({ servers: [], agents: [] }, "/x"), "");
  assert.match(asideNote({ servers: ["claude.ai Gmail"], agents: ["Poet"] }, "/x"), /servers Gmail .*use_server.*1 custom agents in \/x/);
});

test("the person's own helpers and setup are read, a broken file as none", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "light-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, "agents", "more"), { recursive: true });
  await writeFile(path.join(dir, "agents", "a.md"), '---\r\nname: "Poet"\r\ndescription: x\r\n---\r\n');
  await writeFile(path.join(dir, "agents", "more", "b.md"), "---\nname: Code Reviewer\n---\n");
  await writeFile(path.join(dir, "agents", "README.md"), "no front matter");
  assert.deepEqual((await helperFiles(dir)).map((h) => h.name).sort(), ["Code Reviewer", "Poet"]);
  await writeFile(path.join(dir, ".claude.json"), "{");
  await writeFile(path.join(dir, "settings.json"), '{"skillListingBudgetFraction":0.02}');
  assert.deepEqual(await claudeSetup(dir, path.join(dir, ".claude.json")), { connectors: [], skillRoom: true });
});

test("a transcript is read on from where it was, and one gone quiet for a month is forgotten", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "light-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const was = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, FRIDAY_STATE_DIR: process.env.FRIDAY_STATE_DIR };
  t.after(() => void Object.entries(was).forEach(([k, v]) => (v === undefined ? delete process.env[k] : (process.env[k] = v))));
  Object.assign(process.env, { HOME: dir, USERPROFILE: dir, FRIDAY_STATE_DIR: path.join(dir, "state") });
  const p = path.join(dir, ".claude", "projects", "-a");
  await mkdir(p, { recursive: true });
  const call = (s: string) => `{"content":[{"type":"tool_use","id":"t","name":"mcp__${s}__x","input":{}}]}\n`;
  await writeFile(path.join(p, "1.jsonl"), call("rea") + call("half").slice(0, 40));
  await writeFile(path.join(p, "2.jsonl"), call("ancient"));
  await utimes(path.join(p, "2.jsonl"), new Date(Date.now() - 40 * DAY), new Date(Date.now() - 40 * DAY));
  const { begins, begunAs, kitNow, lookAgain } = await import("../src/runner/light-start.js");
  await lookAgain();
  const [only] = Object.values((await kitNow()).files);
  assert.equal(Object.keys((await kitNow()).files).length, 1);
  assert.deepEqual(only!.servers, ["rea"]);
  await appendFile(path.join(p, "1.jsonl"), call("half").slice(40));
  await lookAgain();
  assert.deepEqual(Object.values((await kitNow()).files)[0]!.servers, ["rea", "half"]);
  // A conversation is found again as it began, with what was turned on since; what began alike is written down once.
  const a = { servers: ["kiln"], agents: ["Poet"] };
  await begins("one", a, []);
  await begins("two", a, ["kiln"]);
  assert.deepEqual(await begunAs("two"), { ...a, on: ["kiln"] });
  assert.equal(await begunAs("three"), null);
  assert.equal(Object.keys((await kitNow()).sets).length, 1);
  await begins("one", a, [], Date.now() + 100 * DAY);
  assert.equal(await begunAs("two"), null, "one not gone back to in three months is let go");
});
