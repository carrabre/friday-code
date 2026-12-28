// What a recording can be of (src/proof-work.ts): a thread's newest work on a page, committed or not.
import assert from "node:assert/strict";
import { test } from "node:test";
import { broughtIn, shownWork } from "../src/proof-work.js";
import type { SessionEvent } from "../src/types.js";

const log = (...bodies: ([string, Record<string, unknown>] | Record<string, unknown>)[]) => bodies.map((x, i) => ({ seq: i + 1, ts: i, actor: { id: "a", name: "A", kind: "agent" }, ...(Array.isArray(x) ? { lane: x[0], body: x[1] } : { body: x }) })) as unknown as SessionEvent[];
const diff = (paths: string[], more?: string[]) => ({ type: "agent.diff", base: "b", files: paths.map((path) => ({ path, status: "modified", additions: 1, deletions: 0, patch: "" })), ...(more ? { more } : {}) });
const commit = { type: "folder.committed", sha: "1", branch: "x", message: "m", files: 1 };
const seq = (e: SessionEvent[], lane?: string) => shownWork(e, lane)?.seq ?? null;

test("work still uncommitted, and work committed since, is there to record", () => {
  assert.equal(seq(log(diff(["src/App.tsx"]))), 1);
  assert.equal(seq(log(diff(["src/App.tsx"]), commit, diff([]))), 1, "committed: the change set is empty, the work is not gone");
  assert.equal(seq(log(diff(["src/App.tsx"]), { type: "ship", ship: { prUrl: "https://github.com/a/b/pull/1" } }, diff([]))), 1);
  assert.equal(seq(log(diff(["src/App.tsx"]), commit, diff(["src/Page.tsx"]))), 3, "the newest first");
});

test("nothing to record: taken back, not on a page, another agent's", () => {
  assert.equal(seq(log(diff(["src/App.tsx"]), diff([]))), null, "taken back without a commit");
  assert.equal(seq(log(diff(["server.go"]), commit, diff([]))), null);
  assert.equal(seq(log(["l2", diff(["src/App.tsx"])])), null);
  assert.equal(seq(log(["l2", diff(["src/App.tsx"])]), "l2"), 1);
  assert.equal(seq(log(["l2", commit], diff(["src/App.tsx"]), diff([]))), null, "a commit on another lane says nothing of this one");
});

test("a page named only past the files a large change lists counts", () => {
  assert.deepEqual(shownWork(log(diff(["a.go"], ["web/Page.tsx"])))?.files.map((f) => f.path), ["a.go", "web/Page.tsx"]);
});

test("what was brought in: the split's threads, once it was done", () => {
  const start = (sid: string) => ({ type: "thread.started", sid, title: sid, split: "s" });
  assert.equal(broughtIn(log(start("a"), start("b"))), null);
  assert.deepEqual(broughtIn(log(start("a"), start("b"), { type: "split.combine", view: { state: "merging" } }, { type: "split.combine", view: { state: "done" } })), { sids: ["a", "b"], seq: 4 });
});
