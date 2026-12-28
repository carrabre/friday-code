// What an agent says of one piece of work is that work's report, and it goes back while the rest is still being worked on
// (dropped-work census 2026-12-25, 5, 6, 9, 21).
import assert from "node:assert/strict";
import test from "node:test";
import { initialState, type SessionState } from "../src/session/projection.js";
import { comesBack, inParts, taskReport, untoldReports } from "../src/task-report.js";
import type { ActorRef, EventBody, SessionEvent } from "../src/types.js";

const bo: ActorRef = { id: "agent", name: "Bo", kind: "agent" };
const friday: ActorRef = { id: "friday", name: "Friday", kind: "system" };
const me: ActorRef = { id: "local", name: "Me", kind: "human" };

function log() {
  const events: SessionEvent[] = [];
  let turns = 0;
  const add = (body: object, actor = bo, lane = "b") => (events.push({ seq: events.length + 1, ts: events.length * 1000, lane, actor, body: body as EventBody }), events.at(-1)!);
  const give = (text: string, actor: ActorRef, more: object = {}) => add({ type: "instruction", text, interrupt: false, ...more }, actor);
  const turn = (...given: SessionEvent[]) => add({ type: "instructions.delivered", seqs: given.map((e) => e.seq), turn: `t${++turns}` });
  const say = (text: string) => add({ type: "agent.message", text, toolCalls: [] });
  const work = () => add({ type: "agent.message", text: "", toolCalls: [{ id: `c${events.length}`, name: "Edit", arguments: "{}" }] });
  const task = (text: string) => give(text, bo, { mesh: { id: text, kind: "task", fromLane: "a", fromName: "Cora", toName: "Bo", hop: 1, by: null } });
  const word = (text: string) => give(text, bo, { mesh: { id: text, kind: "tell", fromLane: "c", fromName: "Rae", toName: "Bo", hop: 1, by: null } });
  return { events, add, give, turn, say, work, task, word };
}
const report = (l: ReturnType<typeof log>, got: SessionEvent) => taskReport(l.events, "b", got, Infinity);

test("a task's report is its own turn's words, whatever the agent read after it in the same run", () => {
  const l = log();
  const got = l.turn(l.task("Build the cart"));
  l.work();
  l.say("The cart is built.");
  l.turn(l.word("FYI, the API moved."));
  l.say("Nothing new for me.");
  assert.deepEqual(report(l, got), { text: "The cart is built." });
  l.turn(l.give("What time is it?", me));
  l.work();
  l.say("Three.");
  assert.equal(report(l, got).text, "The cart is built.");
});

test("the next task's turn ends it: its report is ready while that one is still going", () => {
  const l = log();
  const got = l.turn(l.task("Build the cart"));
  l.say("The cart is built.");
  const next = l.turn(l.task("Build the search"));
  l.say("Looking at the index.");
  assert.deepEqual(report(l, got), { text: "The cart is built.", next });
  assert.equal(report(l, next).text, "Looking at the index.");
});

test("going on with it adds to it, and what it only waited for gives way to what came of it", () => {
  const l = log();
  const got = l.turn(l.task("Build the cart"));
  l.say("The cart is built.");
  l.turn(l.give("[Friday] Your plan has a step left.", friday, { keepGoing: true }));
  l.work();
  l.say("The tests pass too.");
  assert.equal(report(l, got).text, "The cart is built.\n\nThe tests pass too.");
  const w = log();
  const g = w.turn(w.task("Build the cart"));
  w.say("Waiting on Rae.");
  w.turn(w.give("The API is done", bo, { mesh: { id: "x", kind: "reply", re: "q", fromLane: "c", fromName: "Rae", toName: "Bo", hop: 1, by: null } }));
  w.say("The cart is built on it.");
  assert.equal(taskReport(w.events, "b", g, Infinity, (s) => /^Waiting/.test(s)).text, "The cart is built on it.");
});

test("cut off and given back, then told by the person to go on when it was done: still its report", () => {
  const l = log();
  const t = l.task("Check it");
  const got = l.turn(t);
  l.add({ type: "instructions.requeued", seqs: [t.seq] }, friday);
  l.add({ type: "run.ended", outcome: "error", error: "gone", cut: true });
  l.turn(t);
  l.work();
  l.say("Checked.");
  l.turn(l.give("You have work left: carry on.", me));
  l.say("Nothing new for me.");
  assert.equal(report(l, got).text, "Checked.");
  // Stopped partway, and the person had it go on: what came of that is the report.
  const s = log();
  const g = s.turn(s.task("Check it"));
  s.say("Half of it.");
  s.add({ type: "run.ended", outcome: "error", error: "boom" });
  s.turn(s.give("Go on", me));
  s.work();
  s.say("All of it.");
  assert.equal(report(s, g).text, "Half of it.\n\nAll of it.");
});

test("which reports the lead hasn't been handed: by name, so one landing as a batch goes out isn't taken as in it", () => {
  const l = log();
  const mine = [
    { id: "one", reply: { seq: 1 } },
    { id: "two", reply: { seq: 3 } },
    { id: "three" },
  ];
  l.say("");
  const batch = (told?: string[], fromName = "Bo") => l.add({ type: "instruction", text: "", interrupt: false, mesh: { id: "m", kind: "reply", batch: "early", ...(told ? { told } : {}), fromLane: "b", fromName, toName: "Cora", hop: 1, by: null } }, bo, "a");
  batch(["one"]);
  l.say("");
  batch(["one"], "The board");
  assert.deepEqual(untoldReports(l.events, "a", mine, "The board").map((a) => a.id), ["two"]);
  // A log from before batches named theirs: that batch speaks for all before it.
  batch();
  assert.deepEqual(untoldReports(l.events, "a", mine, "The board"), []);
});

test("more reports than fit in a message go in the next, none cut", () => {
  const parts = inParts([{ text: "a".repeat(60) }, { text: "b".repeat(60) }, { text: "c".repeat(300) }, { text: "d" }], 130);
  assert.deepEqual(parts.map((p) => p.map((x) => x.text[0])), [["a", "b"], ["c"], ["d"]]);
});

test("stopped short and going on with it by itself: a resume set, a switch asked, a try again on its way; not when that is over", () => {
  const l = log();
  l.turn(l.task("Build the cart"));
  const end = l.add({ type: "run.ended", outcome: "error", error: "socket hang up" });
  const state = (over: Partial<SessionState> = {}) => ({ ...initialState("s"), ...over }) as SessionState;
  const at = (ms: number) => ({ b: { at: end.ts + ms, by: "friday", byName: "Friday", seq: end.seq + 1 } });
  const o = { now: end.ts };
  assert.equal(comesBack(state(), l.events, "b", end, o), false);
  assert.equal(comesBack(state({ resumes: at(3_600_000) }), l.events, "b", end, o), true);
  assert.equal(comesBack(state({ resumes: at(3_600_000) }), l.events, "b", end, { ...o, within: 60_000 }), false, "too long for a question");
  assert.equal(comesBack(state({ resumes: at(0) }), l.events, "b", end, { now: end.ts + 3_600_000 }), false, "a resume long past");
  const crew = { options: { ...initialState("s").options, team: true } } as Partial<SessionState>;
  assert.equal(comesBack(state(crew), l.events, "b", end, o), true, "a crew's error is tried again");
  assert.equal(comesBack(state(crew), l.events, "b", end, { now: end.ts + 120_000 }), false, "and wasn't");
  for (let i = 0; i < 3; i++) l.add({ type: "resume.scheduled", at: 0 }, friday);
  const spent = l.add({ type: "run.ended", outcome: "error", error: "socket hang up" });
  assert.equal(comesBack(state(crew), l.events, "b", spent, { now: spent.ts }), false, "the tries are spent");
  const out = { ...end, seq: 900, body: { type: "run.ended", outcome: "error", error: "Not logged in · Please run /login" } } as SessionEvent;
  assert.equal(comesBack(state(crew), [...l.events, out], "b", out, { now: out.ts + 3_600_000 }), true, "signed out: it goes on once that is signed in");
  assert.equal(comesBack(state(crew), [...l.events, out], "b", out, { now: out.ts + 3_600_000, within: 60_000 }), false, "too long for a question");
  assert.equal(comesBack(state(), l.events, "b", { ...end, body: { type: "run.ended", outcome: "done" } } as SessionEvent, o), false);
});
