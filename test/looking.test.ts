// Agents that only read and write to each other come to an end by themselves (2026-12-24 review: two mates that each read one file a
// turn sent each other 60 messages of 60, on the person's usage).
import assert from "node:assert/strict";
import test from "node:test";
import { callChanges, looked, onlyLooks, READ_HOPS, READ_PAIR, readsOnly } from "../src/looking.js";
import type { EventBody, SessionEvent } from "../src/types.js";

test("a command that only looks, and one that may change something", () => {
  for (const c of ["ls", "ls -la src", "cat a.ts | head -20", "git status", "git log --oneline -5 && git diff", "git -C ../x status", "git fetch origin", "grep -rn foo src 2>/dev/null", "cat \"$FILE\"", "# look\nls\ncat a.ts", "sed -n 1,20p a.ts", "gh pr view 12", "gh api repos/a/b/pulls", "sleep 5", "awk '{print $1}' a.txt", "Get-Content a.txt"])
    assert.equal(onlyLooks(c), true, c);
  for (const c of ["", "npm test", "npm run build", "rm a", "ls > out.txt", "cat a && rm a", "git commit -m x", "git checkout main", "sed -i s/a/b/ x", "cat \"$(rm a)\"", "python3 fix.py", "gh pr merge 12", "gh api -X POST repos/a/b/pulls", "tee a.txt", "ls | xargs rm"])
    assert.equal(onlyLooks(c), false, c);
});

test("a tool call that changes something, by any coding tool's name for it", () => {
  const sh = (command: string) => JSON.stringify({ command });
  for (const [n, a] of [["Read", "{}"], ["read", "{}"], ["search", "{}"], ["web_fetch", "{}"], ["shell", sh("git status")], ["Bash", sh("ls")], ["run_command", sh("cat x")], ["mcp__github__list_issues", "{}"], ["mcp__friday__read_notes", "{}"], ["mcp__friday__manage_threads", "{\"action\":\"check\"}"], ["message_agent", "{}"], ["todo", "{}"]] as const)
    assert.equal(callChanges(n, a), false, `${n} ${a}`);
  for (const [n, a] of [["Edit", "{}"], ["edit", "{}"], ["write", "{}"], ["shell", sh("npm test")], ["Bash", "not json"], ["mcp__github__create_issue", "{}"], ["mcp__friday__finish_task", "{}"], ["mcp__friday__manage_threads", "{\"action\":\"close\"}"]] as const)
    assert.equal(callChanges(n, a), true, `${n} ${a}`);
});

/** A log written by hand: turns of `lane`, each started by the message before it. */
function log() {
  const events: SessionEvent[] = [];
  const add = (lane: string, kind: "human" | "agent", body: object) => {
    events.push({ seq: events.length + 1, ts: events.length + 1, lane, actor: { id: kind, name: kind, kind }, body: body as EventBody } as SessionEvent);
    return events.length;
  };
  const tell = (from: string, to: string) => add(to, "agent", { type: "instruction", text: "x", interrupt: false, mesh: { id: `${events.length}`, kind: "tell", fromLane: from, fromName: from, toName: to, hop: 1, by: null } });
  const person = (to: string) => add(to, "human", { type: "instruction", text: "x", interrupt: false });
  const turn = (lane: string, given: number, tool = "Read") => {
    add(lane, "agent", { type: "run.started", causedBy: given });
    add(lane, "agent", { type: "instructions.delivered", seqs: [given] });
    add(lane, "agent", { type: "agent.message", text: "", toolCalls: [{ id: "c", name: tool, arguments: "{}" }] });
  };
  return { events, add, tell, person, turn };
}

test("the chain grows by a message at a time while its agents only read, and starts afresh at a change or a person's word", () => {
  const l = log();
  l.turn("a", l.person("a"));
  let [from, to] = ["a", "b"];
  for (let i = 1; i <= READ_HOPS; i++) {
    assert.equal(readsOnly(l.events, from, to), false, `message ${i}`);
    l.turn(to, l.tell(from, to));
    assert.equal(looked(l.events).depth(to), i);
    [from, to] = [to, from];
  }
  assert.equal(readsOnly(l.events, from, to), true, "one more waits");
  const at = l.events.length;
  l.add(from, "agent", { type: "agent.message", text: "", toolCalls: [{ id: "c", name: "edit", arguments: "{}" }] });
  assert.equal(readsOnly(l.events, from, to), false, "it changed a file");
  l.events.length = at;
  l.turn(from, l.person(from));
  assert.equal(readsOnly(l.events, from, to), false, "a person wrote to it");
});

test("the same diff said again is no change, and a new one is", () => {
  const l = log();
  l.add("a", "agent", { type: "agent.diff", base: "x", files: [{ path: "a.ts" }] });
  l.turn("a", l.tell("b", "a"));
  assert.equal(looked(l.events).depth("a"), 1);
  l.add("a", "agent", { type: "agent.diff", base: "x", files: [{ path: "a.ts" }] });
  assert.equal(looked(l.events).depth("a"), 1);
  l.add("a", "agent", { type: "agent.diff", base: "x", files: [{ path: "a.ts" }, { path: "b.ts" }] });
  assert.equal(looked(l.events).depth("a"), 0);
});

test("several messages at once between two that only read come to an end too", () => {
  const l = log();
  l.turn("a", l.person("a"));
  for (let i = 0; i < READ_PAIR; i++) {
    assert.equal(readsOnly(l.events, "a", "b"), false);
    l.tell("a", "b");
  }
  assert.equal(readsOnly(l.events, "a", "b"), true);
  assert.equal(readsOnly(l.events, "a", "c"), false);
});
