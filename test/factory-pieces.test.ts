// Something made in pieces: how they and the whole stand to each other (factory-pieces.ts). On a real Friday: factory-big.test.ts.
import assert from "node:assert/strict";
import test from "node:test";
import { newStep } from "../src/factory-model.js";
import { ready, settle, split } from "../src/factory-pieces.js";
import { commitWords, mayAct, newWalk, next, runsFor, type Did, type WorkItem } from "../src/factory-run.js";

const steps = [newStep("plan", "p"), newStep("code", "c"), newStep("merge", "m")];
const go = (it: WorkItem, ...ev: Did[]) => ev.reduce((x, e) => next(x, e, 9), it);
const PASS: Did = { did: "pass" };
const yes: Did = { did: "act", act: "ok" };
const big = (): WorkItem => ({ id: "w", lineId: "l", title: "Lists", ask: "Lists", source: { kind: "issue", label: "#4", url: "https://github.com/o/r/issues/4" }, state: "queued", at: 0, steps, runs: runsFor(steps), backs: [], proof: [], plan: ["It keeps things"], pieces: [{ title: "A", ask: "a", after: [] }, { title: "B", ask: "b", after: [0] }], w: newWalk() });
let n = 0;
const family = (): WorkItem[] => {
  const whole = go(big(), { did: "begin" }, PASS, yes);
  return settle([whole, ...split(whole, () => `k${++n}`, 9)], 9);
};
const change = (all: WorkItem[], i: number, over: Partial<WorkItem>, w: Partial<WorkItem["w"]> = {}) => settle(all.map((x, k) => (k === i ? { ...x, ...over, w: { ...x.w, ...w } } : x)), 9);

test("a plan always waits for a yes, whatever its step is set to; back plans it again", () => {
  const asked = go(big(), { did: "begin" }, PASS);
  assert.deepEqual([asked.state, asked.needs?.kind, asked.needs?.acts], ["needs", "plan", ["ok", "back", "stop"]]);
  const again = go(asked, { did: "act", act: "back", say: "Smaller" });
  assert.deepEqual([again.state, again.w.at, again.plan, again.pieces, again.w.say.p], ["working", "p", undefined, undefined, "Smaller"]);
  const { pieces: _p, ...small } = asked;
  assert.deepEqual([go(small, yes).w.at, go(small, yes).w.split], ["c", undefined]);
  // A past fix has nobody to ask.
  assert.equal(go({ ...big(), w: { ...newWalk(), fix: {} as never } }, { did: "begin" }, PASS).w.at, "c");
});

test("yes makes the pieces once: past the plan, each after the ones it needs", () => {
  const all = family();
  const [whole, a, b] = all;
  assert.deepEqual([whole!.state, whole!.w.split, all.length], ["working", true, 3]);
  assert.deepEqual([a!.of, b!.after, a!.runs[0]!.state, ready(a!, all), ready(b!, all)], ["w", [a!.id], "skipped", true, false]);
  assert.equal(go(a!, { did: "begin" }).w.at, "c");
  assert.equal(next(whole!, yes, 9), whole, "pressed again it is nothing");
  assert.equal(commitWords(a!), "A\n\nPart of #4");
  for (const act of ["again", "takeover", "back", "merge"] as const) assert.ok(mayAct({ ...whole!, sid: "s" }, act), act);
  const inMain = change(all, 1, { state: "done", started: 1, merged: { by: "you", at: 1 } });
  assert.equal(ready(inMain[2]!, inMain), true);
  assert.equal(ready(inMain[2]!, change(inMain, 1, {}, { undone: true })), false);
});

test("the whole stands as its pieces do", () => {
  let all = family();
  all = change(all, 1, { state: "needs", needs: { kind: "merge", text: "It touches payments", acts: ["merge", "stop"] }, started: 1 });
  assert.deepEqual([all[0]!.state, all[0]!.needs], ["needs", { kind: "merge", text: "A: It touches payments", acts: ["stop"] }]);
  const { needs: _n, ...a } = all[1]!;
  all = settle([all[0]!, { ...a, state: "done", merged: { by: "you", at: 1 } }, all[2]!], 9);
  assert.deepEqual([all[0]!.state, all[0]!.needs], ["working", undefined]);
  all = change(all, 2, { state: "done", merged: { by: "friday", at: 2 }, started: 1 });
  assert.deepEqual([all[0]!.state, all[0]!.ended], ["done", 9]);
  assert.equal(settle(all, 50)[0]!.ended, 9, "it ended when it ended");
  // A piece put away later leaves it as it ended; one taken back out of main doesn't.
  assert.equal(settle(all.slice(0, 2), 50)[0], all[0]);
  assert.deepEqual([change(all, 1, {}, { undone: true })[0]!.state, change(all, 1, {}, { undone: true })[0]!.note], ["stopped", "1 of 2 pieces are done."]);
});

test("one that won't go in is asked about by those waiting for it, until it does or they go on without it", () => {
  let all = change(family(), 1, { state: "stopped", started: 1 });
  assert.deepEqual([all[2]!.state, all[2]!.needs?.acts, all[0]!.state], ["needs", ["ok", "stop"], "needs"]);
  assert.match(all[2]!.needs!.text, /waits for "A"/);
  // Tried again: nothing to ask any more.
  const back = change(all, 1, { state: "working" });
  assert.deepEqual([back[2]!.state, back[2]!.needs, back[2]!.w.blocked], ["queued", undefined, undefined]);
  all = settle(all.map((x, k) => (k === 2 ? next(x, yes, 9) : x)), 9);
  assert.deepEqual([all[2]!.state, all[2]!.after, ready(all[2]!, all)], ["queued", [], true]);
  // Ended with no merge isn't in main either.
  assert.equal(change(family(), 1, { state: "done", started: 1 })[2]!.state, "needs");
  // One stopped before it began waits its turn again, not past what it needs.
  const stopped = next(family()[2]!, { did: "act", act: "stop" }, 9);
  assert.equal(next(stopped, { did: "act", act: "again" }, 9).state, "queued");
  // Stopped while it asked, and tried again: it asks again, rather than wait without a word.
  let held = change(family(), 1, { state: "stopped", started: 1 });
  held = settle(held.map((x, k) => (k === 2 ? next(next(x, { did: "act", act: "stop" }, 9), { did: "act", act: "again" }, 9) : x)), 9);
  assert.deepEqual([held[2]!.state, held[2]!.needs?.kind], ["needs", "ok"]);
});
