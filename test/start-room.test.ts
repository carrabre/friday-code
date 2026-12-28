// How many agents one look of Friday's clocks starts (2026-12-24 review: after the computer slept, everything due started at once),
// and what that look costs in a long session.
import assert from "node:assert/strict";
import test from "node:test";
import { StartRoom } from "../src/start-room.js";
import { talkIndex } from "../src/talk-index.js";
import type { SessionEvent } from "../src/types.js";

test("room for new starts: what the computer runs at once less what runs now, one while it is overloaded, never none", () => {
  const starts = (r: StartRoom) => Array.from({ length: 40 }, (_, i) => r.may("s", `l${i}`, false)).filter(Boolean).length;
  assert.equal(starts(StartRoom.now(2, () => false, 6)), 4);
  assert.equal(starts(StartRoom.now(9, () => false, 6)), 1);
  assert.equal(starts(StartRoom.now(0, () => true, 6)), 1);
  const r = new StartRoom(1);
  assert.equal(r.may("s", "a", false), true);
  assert.equal(r.may("s", "a", false), true, "woken in this look already");
  assert.equal(r.may("s", "b", true), true, "at work already");
  assert.equal(r.may("s", "b", false), false);
  assert.equal(r.may("t", "a", false), false, "the same lane of another session is another agent");
});

test("the talk's index says what a scan of the log does, for 600 questions over 14,000 events, in one pass", () => {
  const kinds = ["agent.message", "run.started", "run.ended", "instruction", "run.pause", "mesh.held"];
  const events = Array.from({ length: 14_000 }, (_, i) => {
    const type = kinds[(i * 7) % 11] ?? "agent.message";
    return { seq: i + 1 + Math.floor(i / 9), ts: 1000 + i, lane: `l${i % 5}`, actor: { id: "agent", name: "A", kind: "agent" }, body: { type, text: "", ...(type === "instruction" || type === "mesh.held" ? { mesh: { re: `q${i % 900}` } } : {}) } } as unknown as SessionEvent;
  });
  let read = 0;
  const counted = new Proxy(events, { get: (t, k, r) => (typeof k === "string" && /^\d+$/.test(k) && read++, Reflect.get(t, k, r)) });
  const log = talkIndex(counted);
  const over = ["run.ended", "run.pause", "run.cancel", "run.started"];
  for (let i = 0; i < 600; i++) {
    const seq = events[i * 23]!.seq;
    const lane = `l${i % 5}`;
    assert.equal(log.at(seq), events.find((e) => e.seq === seq)?.ts);
    assert.equal(log.over(lane, seq), events.find((e) => e.seq > seq && e.lane === lane && over.includes(e.body.type))?.seq);
    assert.equal(log.told(`q${i}`), events.some((e) => (e.body.type === "instruction" || e.body.type === "mesh.held") && e.body.mesh?.re === `q${i}`));
  }
  assert.equal(log.at(-1), undefined);
  assert.equal(read, events.length, "the log read once, however many questions there are");
});
