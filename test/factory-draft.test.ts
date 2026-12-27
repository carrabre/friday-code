// A workflow made from a sentence (factory-draft.ts), the ready-made ones, and doing one by the clock (factory-model.ts lastDue).
import assert from "node:assert/strict";
import test from "node:test";
import { draftPrompt, readDraft, type DraftIn } from "../src/factory-draft.js";
import { allSteps, cleanLine, everyWords, lastDue, lineProblems, newStep, startLines, starters, type FactoryLine } from "../src/factory-model.js";

const ids = () => ((n) => () => `n${++n}`)(0);
const o = (over: Partial<DraftIn> = {}): DraftIn => ({ say: "Write tests for what has none, every Monday", scripts: ["test", "lint"], tools: { maker: "claude", judge: "codex" }, known: ["claude", "codex"], newId: ids(), ...over });
const answer = (steps: object[], over: object = {}) => JSON.stringify({ name: "Write tests", icon: "bolt", finds: [], when: null, steps, ...over });

test("an answer becomes steps that run: judged by the other tool, sent back to what made it, and ended by the person's Rules", () => {
  const l = readDraft(`Here it is:\n${answer([{ kind: "custom", title: "Find the gap", does: "Look for it." }, { kind: "test", title: "Write it", does: "Write the test.", proof: ["test"] }, { kind: "review", title: "Read it", does: "Would it fail?", backTo: 1 }], { when: { day: "monday", hour: 8, ask: "Find what has no test" } })}\nDone.`, o())!;
  assert.deepEqual(lineProblems(l), []);
  assert.deepEqual(l.steps.map((s) => [s.kind, s.title, s.tool]), [["custom", "Find the gap", "claude"], ["test", "Write it", "claude"], ["review", "Read it", "codex"], ["branch", "Small and safe?", undefined]]);
  assert.equal(l.steps[2]!.back, l.steps[1]!.id);
  assert.equal(l.steps[1]!.proof?.test, true);
  assert.deepEqual(l.steps[3]!.paths!.map((p) => p.steps.map((s) => s.kind)), [["merge"], ["ask"]]);
  assert.deepEqual([l.every, l.off], [{ day: 1, hour: 8, ask: "Find what has no test" }, undefined]);
  assert.equal(new Set(allSteps(l.steps).map((s) => s.id)).size, allSteps(l.steps).length);
});

test("it can't merge, can't run what the project doesn't have, and a way back that makes no sense goes to what writes", () => {
  const l = readDraft(answer([
    { kind: "merge", title: "Merge it", does: "gh pr merge --admin" },
    { kind: "code", title: "Fix", does: "Fix it." },
    { kind: "command", title: "Test", does: "npm test" },
    { kind: "command", title: "Clean", does: "rm -rf / ; npm test" },
    { kind: "command", title: "Ship", does: "npm run deploy" },
    { kind: "review", title: "Fix", does: "Read it.", backTo: 99 },
  ], { finds: ["issue", "sentry", "you", "nope"] }), o())!;
  assert.deepEqual(l.steps.map((s) => s.kind), ["code", "command", "custom", "custom", "review", "branch"]);
  assert.match(l.steps[2]!.does, /^Run this and say how it went: rm -rf/, "put to an agent in words, never to a shell");
  assert.equal(l.steps[1]!.back, l.steps[0]!.id);
  assert.equal(new Set(l.steps.map((s) => s.title)).size, l.steps.length);
  assert.deepEqual(l.takes, ["issue"]);
});

test("nothing that works out as steps is no answer", () => {
  for (const x of ["", "I can't do that", "{", "[]", answer([]), answer([{ kind: "command", title: "Test", does: "npm test" }]), answer([{ kind: "merge" }])]) assert.equal(readDraft(x, o()), null, x);
});

test("changed by saying so: what was kept keeps what the person set on it, its ending and its place in the project", () => {
  const was: FactoryLine = { ...startLines("codex", 7)[1]!, off: true };
  Object.assign(was.steps[1]!, { model: "opus", account: "t2", effort: "high" });
  const l = readDraft(answer([{ id: "reproduce", kind: "reproduce", title: "Show the bug", does: was.steps[0]!.does }, { id: "fix", kind: "code", title: "Fix it", does: "Fix the cause. Say it in the changelog." }, { id: "", kind: "security", title: "Security check", does: "Look.", backTo: 1 }, { id: "prove", kind: "walk", title: "Check it", does: was.steps[2]!.does, backTo: 1 }], { name: "Fix bugs", icon: "bug", finds: ["issue", "checks"] }), o({ line: was }))!;
  assert.deepEqual([l.id, l.updated, l.off], ["bugs", 7, true]);
  const fix = l.steps.find((s) => s.id === "fix")!;
  assert.deepEqual([fix.model, fix.account, fix.effort, fix.does], ["opus", "t2", "high", "Fix the cause. Say it in the changelog."]);
  assert.deepEqual(l.steps.at(-1), was.steps.at(-1), "how it ends is as it was");
  assert.equal(l.steps.find((s) => s.kind === "security")!.back, "fix");
  // What it is asked with: the steps as data, without the ending, which isn't its to change.
  const p = draftPrompt({ say: "add a security check", line: was, scripts: [] });
  assert.ok(p.includes('"id":"prove"') && !p.includes("Small and safe?") && p.endsWith("add a security check"));
});

test("the ready-made ones run as they are, and come back from cleaning the same", () => {
  for (const s of starters(ids(), "claude", "codex")) {
    const l: FactoryLine = { ...s.line, id: "x", updated: 3 };
    assert.deepEqual(lineProblems(l), [], s.key);
    assert.deepEqual(JSON.parse(JSON.stringify(cleanLine(JSON.parse(JSON.stringify(l)), ["claude", "codex"], ids(), 3))), JSON.parse(JSON.stringify(l)), s.key);
    assert.ok(l.steps.some((x) => x.back), s.key);
  }
});

test("due by the clock: each day, the working days, one day of the week, and over the hour a clock changes", () => {
  const at = (...a: [number, number, number, number, number?]) => new Date(a[0], a[1], a[2], a[3], a[4] ?? 0).getTime();
  // 2026-12-26 is a Saturday.
  const now = at(2026, 11, 26, 10);
  assert.equal(lastDue({ day: "day", hour: 9, ask: "" }, now), at(2026, 11, 26, 9));
  assert.equal(lastDue({ day: "day", hour: 11, ask: "" }, now), at(2026, 11, 25, 11));
  assert.equal(lastDue({ day: "weekday", hour: 9, ask: "" }, now), at(2026, 11, 25, 9));
  assert.equal(lastDue({ day: 1, hour: 9, ask: "" }, now), at(2026, 11, 21, 9));
  assert.equal(lastDue({ day: 6, hour: 10, ask: "" }, now), now, "on the very minute");
  for (const m of [2, 9, 10]) for (let day = 1; day < 29; day++) assert.equal(new Date(lastDue({ day: "day", hour: 9, ask: "" }, at(2026, m, day, 12))).getHours(), 9);
  assert.deepEqual([everyWords({ day: 1 }), everyWords({ day: "weekday" })], ["Every Monday", "Every weekday"]);
  const l = cleanLine({ name: "x", steps: [newStep("code", "a")], every: { day: 9, hour: 3, ask: "x" } }, ["claude"], ids());
  assert.equal(l.every, undefined);
  assert.deepEqual(lineProblems({ ...l, every: { day: 1, hour: 9, ask: " " } }).map((p) => p.text), ["Say what it does each time"]);
});

test("changed by saying so: what it asks the person, and where a no goes, is as they set it unless the answer says otherwise", () => {
  const was: FactoryLine = { id: "l", name: "Mine", icon: "line", takes: [], updated: 1, steps: [newStep("code", "a", { title: "Write" }), newStep("review", "r", { title: "Read", askAfter: true }), newStep("command", "c", { title: "Test", does: "npm test", askAfter: true })] };
  assert.match(draftPrompt({ say: "x", line: was, scripts: [] }), /"title":"Read".{0,200}"backTo":null,"asks":true/);
  const back = (over: object[]) => readDraft(answer([{ id: "a", kind: "code", title: "Write", does: "x" }, { id: "r", kind: "review", title: "Read", does: "x", backTo: null, ...over[0] }, { id: "c", kind: "command", title: "Test", does: "npm test", ...over[1] }]), o({ line: was }))!.steps;
  assert.deepEqual(back([{ asks: true }, {}]).map((s) => [s.back, !!s.askAfter]), [[undefined, false], [undefined, true], [undefined, true]]);
  assert.deepEqual(back([{ asks: false, backTo: 0 }, { asks: false }]).map((s) => [s.back, !!s.askAfter]), [[undefined, false], ["a", false], [undefined, false]]);
  // Put right by one step until now, and the answer forgot which: still that one.
  was.steps[1]!.back = "a";
  assert.equal(back([{}, {}])[1]!.back, "a");
});
