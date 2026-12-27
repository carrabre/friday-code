import assert from "node:assert/strict";
import test from "node:test";
import { phoneCommand } from "../src/app.js";

/** What the session's socket takes from a phone (app.ts phoneCommand): its token is on a device that can be lost. */
test("a held split is started as proposed or done here, with nothing of the phone's own added", () => {
  assert.deepEqual(phoneCommand({ type: "split.act", action: "start", id: "s1", threads: [{ title: "Mine" }], budget: 9000, shared: true, team: true, auto: true }), { type: "split.act", action: "start", id: "s1" });
  assert.deepEqual(phoneCommand({ type: "split.act", action: "here", id: "s1" }), { type: "split.act", action: "here", id: "s1" });
  for (const action of ["dismiss", "stopall", "bring", "commit", "pr", "recheck", "stop", "undo", "unrename", "settle"]) assert.equal(phoneCommand({ type: "split.act", action, id: "s1" }), null, action);
  assert.equal(phoneCommand({ type: "split.act", action: "start" }), null, "no split named");
});

test("a linked thread's ask is answered with a choice, and nothing else of the group is the phone's", () => {
  assert.deepEqual(phoneCommand({ type: "group.act", action: "answer", id: "e1", choice: "tool", usd: 500, tool: "codex", on: true }), { type: "group.act", action: "answer", id: "e1", choice: "tool" });
  for (const action of ["budget", "auto", "ship", "link", "move", "adopt", "unlink", "commit", "note", "retool", "close"]) assert.equal(phoneCommand({ type: "group.act", action, id: "e1", choice: "tool" }), null, action);
  assert.equal(phoneCommand({ type: "group.act", action: "answer", id: "e1" }), null, "no choice");
});

test("a model for the next message, and never what the agent may do", () => {
  assert.deepEqual(phoneCommand({ type: "lane.model", lane: "l1", model: "opus", mode: "full" }), { type: "lane.model", lane: "l1", model: "opus" });
  assert.deepEqual(phoneCommand({ type: "lane.model", model: null }), { type: "lane.model", model: null });
  assert.equal(phoneCommand({ type: "lane.model", model: 5 }), null);
  for (const type of ["lane.effort", "lane.othersFull", "session.options", "lane.add", "lane.remove", "member.role", "lead.set", "goal.set", "shell", ""]) assert.equal(phoneCommand({ type }), null, type);
});

test("what it took before it still takes, as it was sent", () => {
  const said = { type: "instruct", text: "hi", cid: "p1" };
  assert.equal(phoneCommand(said), said);
  assert.ok(phoneCommand({ type: "approval.answer", id: "a", approve: true }));
});
