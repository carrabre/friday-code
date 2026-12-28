import assert from "node:assert/strict";
import test from "node:test";
import { AskSweep, landedAt } from "../src/ask-sweep.js";
import { attentionIn } from "../src/attention.js";
import { NOT_WAITING, outdatedAsks } from "../src/outdated-asks.js";
import { SessionCore } from "../src/session/core.js";
import { SessionStore } from "../src/session/store.js";
import type { ActorRef, EventBody, SessionEvent } from "../src/types.js";
import { Redis } from "ioredis";

/**
 * Asks that outlived their reason (Joseph, 2026-12-25: "Asks arrive for work already done, reviewed and integrated"), both ways
 * round: what is over is cleared by itself, dismissed in one press or refused when answered late, with nothing ever sent to the
 * agent; and what an agent really waits on stays.
 */

const ada = { id: "u-ada", name: "Ada" };
const human: ActorRef = { ...ada, kind: "human" };
const friday: ActorRef = { id: "friday", name: "Friday", kind: "system" };
const kit: ActorRef = { id: "agent:kit", name: "Kit", kind: "agent" };

async function room(t: { after: (f: () => Promise<void>) => void }, options = {}) {
  const redis = new Redis(process.env.REDIS_URL ?? "redis://127.0.0.1:6379");
  const prefix = `mpatest:${Math.random().toString(36).slice(2, 10)}:`;
  t.after(async () => {
    const keys = await redis.keys(`${prefix}*`);
    if (keys.length) await redis.del(...keys);
    redis.disconnect();
  });
  const store = new SessionStore(redis, prefix);
  const woke: string[] = [];
  const core = new SessionCore(store, (sid, lane) => void woke.push(`${sid}:${lane}`));
  await store.create("s1", "Checkout", { ...ada, role: "owner" }, options, "w");
  for (const [id, name] of [["kit", "Kit"], ["ivy", "Ivy"]] as const) await store.append("s1", friday, { type: "lane.added", lane: { id, name, control: { kind: "open" } } } as unknown as EventBody);
  const say = (lane: string, body: EventBody, by: ActorRef = kit) => store.append("s1", by, body, { lane });
  const sweep = new AskSweep({ state: (s) => store.state(s), events: (s) => store.events(s), clear: (s, a, by) => core.clearAsk(s, a, by) });
  /** Everything after `since` that could start a turn or be read by an agent. */
  const sent = async (since: number) => (await store.events("s1")).filter((e) => e.seq > since && e.body.type === "instruction").length;
  return { store, core, say, sweep, woke, sent, state: () => store.state("s1"), last: async () => (await store.events("s1")).at(-1)!.seq };
}

const claimed = (id: string, lane: string, name: string): EventBody => ({ type: "board.claimed", id, lane, name });
const finished = (id: string, lane: string, name: string, status: "done" | "blocked" = "done"): EventBody => ({ type: "board.finished", id, lane, name, status, report: "Done." });
const passed = (id: string): EventBody => ({ type: "board.reviewed", id, lane: "ivy", name: "Ivy", ok: true, note: "Good." });
const board = (...ids: string[]): EventBody => ({ type: "board.posted", fromLane: "main", fromName: "Lead", tasks: ids.map((id) => ({ id, title: `Task ${id}`, detail: "", after: [] })) }) as unknown as EventBody;
const ask = (id: string, items = ["npm publish"], live = false): EventBody => ({ type: "engine.approval", id, scope: "commands", items, ...(live ? { live: true as const } : {}) });
const waiting: EventBody = { type: "run.ended", outcome: "waiting" };
const question = (text: string, callId = "q1"): EventBody => ({ type: "agent.question", callId, question: text, to: ada.id, toName: ada.name });

test("an ask for a board task goes once the task is done and checked, with a line saying why and nothing sent to the agent", async (t) => {
  const r = await room(t);
  await r.say("main", board("t1"));
  await r.say("main", claimed("t1", "kit", "Kit"));
  await r.say("kit", ask("a1"));
  await r.say("kit", waiting);
  await r.say("main", finished("t1", "kit", "Kit"));
  assert.equal(await r.sweep.look("s1"), 0, "finished and not checked yet: it still stands");
  await r.say("main", passed("t1"));
  const since = await r.last();
  assert.equal(attentionIn(await r.state(), ada.id).length, 1);
  await r.sweep.hear("s1", (await r.store.events("s1")).at(-1)!);
  assert.deepEqual(attentionIn(await r.state(), ada.id), []);
  assert.equal((await r.state()).laneRuns.kit?.status, "idle", "free again, not waiting on anyone");
  const said = (await r.store.events("s1")).at(-1)!;
  assert.equal(said.body.type === "ask.cleared" && said.body.why, "the work was done and checked");
  assert.equal(await r.sent(since), 0);
  assert.deepEqual(r.woke, []);
  assert.equal(await r.sweep.look("s1"), 0, "once");
  const late = await r.core.handle("s1", ada, { type: "approval.answer", id: "a1", approve: true, lane: "kit" });
  assert.deepEqual(late, { ok: false, error: "That isn't needed any more, so nothing was sent to the agent." });
});

test("cancelled, done by a person, or taken over by another agent: gone too", async (t) => {
  for (const [body, why] of [
    [{ type: "board.cancelled", id: "t1" }, "the task was dropped"],
    [{ type: "board.done", id: "t1", by: "Ada" }, "the work was done"],
    [claimed("t1", "ivy", "Ivy"), "Ivy took it over"],
  ] as [EventBody, string][]) {
    const r = await room(t);
    await r.say("main", board("t1"));
    await r.say("main", claimed("t1", "kit", "Kit"));
    await r.say("kit", question("Which bucket?"));
    await r.say("main", body);
    assert.deepEqual(outdatedAsks(await r.state(), await r.store.events("s1")).map((x) => x.why), [why]);
  }
});

test("what an agent really waits on never goes: its tool standing still, other work, work the person gave it, or one asked after", async (t) => {
  const r = await room(t);
  await r.say("main", board("t1", "t2"));
  await r.say("main", claimed("t1", "kit", "Kit"));
  await r.say("kit", ask("live", ["npm publish"], true));
  await r.say("main", { type: "board.cancelled", id: "t1" });
  assert.equal(await r.sweep.look("s1"), 0, "its tool waits on this one right now");
  assert.ok((await r.state()).approvals.kit);
  assert.equal(await r.core.clearAsk("s1", { lane: "kit", of: (await r.state()).approvals.kit!.seq, why: "x" }, friday), false);
  assert.match((await r.core.handle("s1", ada, { type: "ask.dismiss", lane: "kit", seq: (await r.state()).approvals.kit!.seq })).ok ? "" : "refused", /refused/);

  // Another agent's task settling is nothing to do with Ivy's ask.
  await r.say("main", claimed("t2", "ivy", "Ivy"));
  await r.say("ivy", question("Which region?"));
  await r.say("main", { type: "board.done", id: "t1", by: "Ada" });
  assert.equal(await r.sweep.look("s1"), 0);

  // Asked after its task was finished: about what comes next.
  const s = await room(t);
  await s.say("main", board("t1"));
  await s.say("main", claimed("t1", "kit", "Kit"));
  await s.say("main", finished("t1", "kit", "Kit"));
  await s.say("kit", question("Deploy it now?"));
  await s.say("main", passed("t1"));
  assert.equal(await s.sweep.look("s1"), 0);

  // The person gave it other work after the task: the ask may be about that.
  const u = await room(t);
  await u.say("main", board("t1"));
  await u.say("main", claimed("t1", "kit", "Kit"));
  await u.say("kit", { type: "instruction", text: "Also look at the logo", interrupt: false }, human);
  await u.say("kit", question("Which logo?"));
  await u.say("main", { type: "board.done", id: "t1", by: "Ada" });
  assert.equal(await u.sweep.look("s1"), 0);
});

test("asked mid-turn, it goes with its turn; Stop and a removed agent take what they asked along", async (t) => {
  const r = await room(t);
  await r.say("kit", ask("a1", ["ls"], true));
  await r.say("kit", { type: "run.ended", outcome: "done" });
  assert.equal((await r.state()).approvals.kit, undefined);

  await r.say("kit", ask("a2"));
  await r.say("kit", waiting);
  assert.ok((await r.state()).approvals.kit, "asked at the end of a turn, it outlives that turn");
  await r.say("kit", { type: "run.pause" }, human);
  assert.equal((await r.state()).approvals.kit, undefined);

  await r.say("ivy", { type: "peer.held", id: "h1", text: "Hi", from: { fromSid: "s9", fromTitle: "Other", fromName: "Bo", by: { id: "u-bo", name: "Bo" } } } as unknown as EventBody);
  await r.say("main", { type: "lane.removed", laneId: "ivy" }, human);
  assert.deepEqual((await r.state()).peersHeld, []);
});

test("Dismiss takes one off in one press: nothing to the agent, no turn, and not a no", async (t) => {
  const r = await room(t);
  await r.say("kit", ask("a1"));
  await r.say("kit", waiting);
  const seq = (await r.state()).approvals.kit!.seq;
  const since = await r.last();
  const d = await r.core.handle("s1", ada, { type: "ask.dismiss", lane: "kit", seq });
  assert.equal(d.ok, true);
  const events = (await r.store.events("s1")).filter((e) => e.seq > since);
  assert.deepEqual(events.map((e) => e.body.type), ["ask.cleared"]);
  assert.equal(events[0]!.body.type === "ask.cleared" && events[0]!.body.dismissed, true);
  assert.deepEqual(r.woke, []);
  assert.equal((await r.state()).laneRuns.kit?.status, "idle");
  assert.equal((await r.core.handle("s1", ada, { type: "ask.dismiss", lane: "kit", seq })).ok, false, "once");
});

test("an answer to an old question never lands on newer work", async (t) => {
  const r = await room(t);
  await r.say("kit", question("Card or credit?"));
  const old = (await r.state()).openQuestions.kit!.seq;
  await r.say("kit", question("Which region?", "q2"));
  const since = await r.last();
  const late = await r.core.handle("s1", ada, { type: "instruct", lane: "kit", text: "Card", answers: old });
  assert.deepEqual(late, { ok: false, error: NOT_WAITING });
  assert.equal(await r.sent(since), 0);
  const now = await r.core.handle("s1", ada, { type: "instruct", lane: "kit", text: "Ohio", answers: (await r.state()).openQuestions.kit!.seq });
  assert.equal(now.ok, true);
  assert.equal((await r.core.handle("s1", ada, { type: "instruct", lane: "kit", text: "A plain message" })).ok, true, "a message is still a message");
});

test("the same question asked again while it is open is one ask; asked differently, or after its answer, it is a new one", async (t) => {
  const r = await room(t);
  await r.say("kit", question("Which region?"));
  const first = (await r.state()).openQuestions.kit!.seq;
  await r.say("kit", question("Which **region**?", "q2"));
  assert.equal((await r.state()).openQuestions.kit!.seq, first);
  assert.equal(attentionIn(await r.state(), ada.id).length, 1);
  assert.equal((await r.core.handle("s1", ada, { type: "instruct", lane: "kit", text: "Ohio", answers: first })).ok, true);
  await r.say("kit", question("Which region?", "q3"));
  assert.ok((await r.state()).openQuestions.kit!.seq > first, "asked after the answer: it is asking again");
  await r.say("kit", question("Which bucket?", "q4"));
  assert.equal((await r.state()).openQuestions.kit!.question, "Which bucket?");
});

test("an old plan's Approve never starts a newer plan", async (t) => {
  const r = await room(t, { planFirst: true });
  const plan = (s: string): EventBody => ({ type: "agent.message", text: s, toolCalls: [{ id: s, name: "update_plan", arguments: JSON.stringify({ steps: [s] }) }] });
  await r.say("main", plan("Delete it"));
  const old = await r.last();
  await r.say("main", plan("Rename it"));
  const no = await r.core.handle("s1", ada, { type: "plan.approve", plan: old });
  assert.match(no.ok ? "" : no.error, /newer one/);
  assert.equal((await r.core.handle("s1", ada, { type: "plan.approve", plan: old + 1 })).ok, true);
});

test("an ask to merge goes when that pull request merged, and one about another, or a push, stays", async (t) => {
  const url = "https://github.com/a/b/pull/12";
  for (const [item, gone] of [["gh pr merge 12 --squash", true], ["gh pr merge 13", false], ["git push origin next", false]] as const) {
    const r = await room(t);
    await r.say("kit", { type: "pr.shepherd", on: true, prUrl: url });
    await r.say("kit", ask("a1", [item]));
    await r.say("kit", waiting);
    await r.say("kit", { type: "pr.shepherd.ended", outcome: "merged", text: "Merged." }, friday);
    assert.equal(await r.sweep.look("s1"), gone ? 1 : 0, item);
  }
});

const url = "https://github.com/a/b/pull/12";
const shepherd: EventBody = { type: "pr.shepherd", on: true, prUrl: url };
const merged: EventBody = { type: "pr.shepherd.ended", outcome: "merged", text: "Merged." };

test("the pull request merged: only an ask whether to merge it goes; one about anything else waits for the person", async (t) => {
  for (const [q, gone] of [
    ["Should I merge the PR?", true],
    ["Shall I merge PR #12 now?", true],
    ["The PR is ready. Should I merge it?", true],
    ["Should I merge PR #13?", false],
    ["After you merge the PR, should I delete the staging database?", false],
    ["The PR is ready to merge. Which database should I use for the next step?", false],
    ["Should I merge the PR and deploy it?", false],
    ["Can you review the PR?", false],
    ["Which region?", false],
  ] as const) {
    const r = await room(t);
    await r.say("kit", shepherd);
    await r.say("kit", question(q));
    await r.say("kit", merged, friday);
    assert.equal(await r.sweep.look("s1"), gone ? 1 : 0, q);
    assert.equal(!!(await r.state()).openQuestions.kit, !gone, q);
  }
  for (const item of ["gh pr merge 12 && npm publish", "gh pr edit 12 --title x", "npm publish"]) {
    const r = await room(t);
    await r.say("kit", shepherd);
    await r.say("kit", ask("a1", [item]));
    await r.say("kit", merged, friday);
    assert.equal(await r.sweep.look("s1"), 0, item);
  }
  // "The PR", with two of them: which one is a guess.
  const two = await room(t);
  await two.say("kit", { type: "pr.shepherd", on: true, prUrl: "https://github.com/a/b/pull/11" });
  await two.say("kit", shepherd);
  await two.say("kit", question("Should I merge the PR?"));
  await two.say("kit", merged, friday);
  assert.equal(await two.sweep.look("s1"), 0);
});

const view = (state: string, id = "c1") => ({ type: "split.combine", view: { id, state, steps: [{ kind: "merge", mark: "done", thread: { sid: "kid", title: "Kid", branch: "b" } }], conflicts: [], message: "", branch: "main" } }) as unknown as EventBody;
const ev = (seq: number, body: EventBody): SessionEvent => ({ seq, ts: seq * 1000, lane: "main", actor: friday, body }) as unknown as SessionEvent;

test("when a linked thread's work was brought into the thread that opened it, and not taken back out", () => {
  assert.equal(landedAt([ev(1, view("merging")), ev(2, view("done"))], "kid"), 2000);
  assert.equal(landedAt([ev(2, view("done")), ev(3, view("undone"))], "kid"), undefined);
  assert.equal(landedAt([ev(2, view("done"))], "other"), undefined);
});

test("a linked thread's work landed: only an ask whether to merge it goes, and never one asked since", () => {
  const look = (body: EventBody, landed = 6000) => {
    const b = body as { type: string; question?: string; items?: string[] };
    const state = { approvals: b.type === "engine.approval" ? { main: { id: "a", seq: 5, scope: "commands", items: b.items } } : {}, openQuestions: b.type === "agent.question" ? { main: { seq: 5, lane: "main", question: b.question, to: "u", toName: "U" } } : {}, asks: {}, board: null } as never;
    return outdatedAsks(state, [ev(5, body)], { landed }).map((x) => x.why);
  };
  assert.deepEqual(look(question("Should I merge the PR?")), ["the work landed"]);
  assert.deepEqual(look(ask("a", ["gh pr merge"])), ["the work landed"]);
  assert.deepEqual(look(question("Should I merge the PR?"), 4000), []);
  for (const q of ["Should I also migrate the old rows?", "Go on?", "Which region?", "Should I merge the PR and deploy it?"]) assert.deepEqual(look(question(q)), [], q);
  for (const item of ["npm publish", "git push origin next", "gh pr merge && npm publish"]) assert.deepEqual(look(ask("a", [item])), [], item);
});

test("Friday never takes an ask off an agent that would be left stuck: whatever settles it, one with work left keeps its ask", async (t) => {
  const start = { type: "run.started", causedBy: 0 } as unknown as EventBody;
  type R = Awaited<ReturnType<typeof room>>;
  const told = async (r: R, text: string, by: ActorRef, more: Record<string, unknown> = {}) => {
    await r.say("kit", { type: "instruction", text, interrupt: false, ...more } as EventBody, by);
    await r.say("kit", { type: "instructions.delivered", seqs: [await r.last()] } as EventBody);
    await r.say("kit", start);
  };
  const mesh = (kind: string, id: string) => ({ mesh: { id, kind, fromLane: "ivy", fromName: "Ivy", toName: "Kit", hop: 1, by: null } });
  const ivy: ActorRef = { id: "agent:ivy", name: "Ivy", kind: "agent" };
  const plan: EventBody = { type: "agent.message", text: "", toolCalls: [{ id: "p", name: "update_plan", arguments: JSON.stringify({ plan: [{ step: "Merge", status: "completed" }, { step: "Tell the client", status: "pending" }] }) }] };
  /** What the agent had on besides: nothing, or something the ask's own work being over doesn't finish. */
  const loads: [string, boolean, (r: R) => Promise<unknown>][] = [
    ["nothing", false, async () => {}],
    ["another agent's question", true, (r) => told(r, "What is the limit?", ivy, mesh("ask", "m1"))],
    ["a task another agent gave it", true, (r) => told(r, "Write the notes", ivy, mesh("task", "m2"))],
    ["a message that wants word back", true, (r) => told(r, "Write the notes and let me know when done.", ivy, mesh("tell", "m3"))],
    ["what the person asked for after the task", true, (r) => told(r, "Merge it, then deploy to staging", human)],
  ];
  const board1 = async (r: R) => (await r.say("main", board("t1", "t2")), await r.say("main", claimed("t1", "kit", "Kit")));
  const causes: [string, (r: R) => Promise<unknown>, (r: R) => Promise<unknown>][] = [
    ["done by the person", board1, (r) => r.say("main", { type: "board.done", id: "t1", by: "Ada" })],
    ["dropped", board1, (r) => r.say("main", { type: "board.cancelled", id: "t1" })],
    ["taken over", board1, (r) => r.say("main", claimed("t1", "ivy", "Ivy"))],
    ["merged", (r) => r.say("kit", shepherd), (r) => r.say("kit", merged, friday)],
  ];
  for (const [cause, before, settle] of causes)
    for (const [load, stuck, give] of loads)
      for (const early of cause === "merged" ? [true, false] : [false]) {
        const r = await room(t);
        if (early) await give(r);
        await before(r);
        if (!early) await give(r);
        await r.say("kit", ask("a1", ["gh pr merge 12"]));
        await r.say("kit", waiting);
        await settle(r);
        assert.equal(await r.sweep.look("s1"), stuck ? 0 : 1, `${cause}, with ${load}`);
        const st = await r.state();
        assert.equal(!!st.approvals.kit, stuck, `${cause}, with ${load}: ${stuck ? "still asked" : "gone"}`);
        assert.equal(st.laneRuns.kit?.status, stuck ? "waiting_for_human" : "idle");
      }

  // Its plan, or its own words, say there is more to do once it is merged.
  for (const said of [plan, { type: "agent.message", text: "It's ready. Once it's merged I'll deploy it.", toolCalls: [] } as EventBody]) {
    const r = await room(t);
    await r.say("kit", shepherd);
    await r.say("kit", said);
    await r.say("kit", ask("a1", ["gh pr merge 12"]));
    await r.say("kit", waiting);
    await r.say("kit", merged, friday);
    assert.equal(await r.sweep.look("s1"), 0);
  }

  // The task taken in a turn the person started: what else they asked for in it isn't over with the task.
  const own = await room(t);
  await own.say("main", board("t1"));
  await told(own, "Take the store page, and look at the logo", human);
  await own.say("main", claimed("t1", "kit", "Kit"));
  await own.say("kit", ask("a1", ["npm install logo-kit"]));
  await own.say("kit", waiting);
  await own.say("main", claimed("t1", "ivy", "Ivy"));
  assert.equal(await own.sweep.look("s1"), 0);

  // A new board says nothing about the work left on the old one.
  const next = await room(t);
  await board1(next);
  await next.say("kit", ask("a1"));
  await next.say("kit", waiting);
  await next.say("main", board("t1", "t9"));
  assert.equal(await next.sweep.look("s1"), 0);
});

test("starting reads only the sessions an ask was open in; an older one is looked at once, as a page first reads it", async (t) => {
  const r = await room(t);
  await r.store.create("s2", "Quiet", { ...ada, role: "owner" }, {}, "w");
  const kept = new Set<string>();
  const list = { add: async (s: string) => kept.add(s), remove: async (s: string) => kept.delete(s), all: async () => [...kept] };
  const read: string[] = [];
  const sweep = () => new AskSweep({ state: (s) => (read.push(s), r.store.state(s)), events: (s) => r.store.events(s), clear: (s, a, by) => r.core.clearAsk(s, a, by), list });
  const heard = sweep();
  const tell = async (lane: string, body: EventBody, by?: ActorRef) => (await r.say(lane, body, by), heard.hear("s1", (await r.store.events("s1")).at(-1)!));
  await tell("main", board("t1"));
  await tell("main", claimed("t1", "kit", "Kit"));
  assert.deepEqual([...kept], [], "nothing asked");
  await tell("kit", ask("a1"));
  assert.deepEqual([...kept], ["s1"]);
  await tell("kit", { type: "instruction", text: "Yes.", interrupt: false, approval: { id: "a1", approve: true } } as unknown as EventBody, human);
  assert.deepEqual([...kept], [], "answered: off the list");
  await tell("kit", ask("a2"));
  await tell("kit", waiting);
  // Settled as Friday closed: written, and never heard.
  await r.say("main", finished("t1", "kit", "Kit"));
  await r.say("main", passed("t1"));
  read.length = 0;
  await sweep().start();
  assert.deepEqual([...new Set(read)], ["s1"], "the other session isn't read");
  assert.equal(attentionIn(await r.state(), ada.id).length, 0);
  assert.deepEqual([...kept], []);

  // From before the list was kept: on no list, so not read by a start, and cleared as a page reads it.
  await r.say("main", board("t2"));
  await r.say("main", claimed("t2", "kit", "Kit"));
  await r.say("kit", ask("a3"));
  await r.say("kit", waiting);
  await r.say("main", finished("t2", "kit", "Kit"));
  await r.say("main", passed("t2"));
  read.length = 0;
  const later = sweep();
  await later.start();
  assert.deepEqual(read, []);
  await later.met(await r.store.state("s2"));
  assert.deepEqual(read, [], "nothing asked there: nothing to look at");
  await later.met(await r.state());
  assert.equal(attentionIn(await r.state(), ada.id).length, 0);
  read.length = 0;
  await later.met(await r.state());
  assert.deepEqual(read, []);
});
