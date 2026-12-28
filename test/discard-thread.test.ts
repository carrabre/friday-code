// Arun, 2026-12-24: told "close all of them and delete all of their work", a thread's agent was refused, and went at the linked
// threads' files itself. Now it closes one with its work thrown away, when the person said so in this turn and no other time: the copy
// leaves the disk, its branch stays, and what was never committed is in Friday's trash and on a ref of its own. All in its own home.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { MAIN_LANE, type SessionEvent } from "../src/types.js";

const home = mkdtempSync(path.join(tmpdir(), "friday-discard-"));
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.FRIDAY_HOME = path.join(home, ".friday");
process.env.FRIDAY_WORKTREES = path.join(home, ".friday", "worktrees");
process.env.CLAUDE_CONFIG_DIR = path.join(home, ".claude");
process.env.FRIDAY_MINE = "1";
process.env.FRIDAY_TEAMMATES_DRY = "1";
const { createApp } = await import("../src/app.js");
const { localKV } = await import("../src/local/kv.js");
const { NO_MODELS } = await import("../src/local/no-models.js");
const { saidThisTurn } = await import("../src/said-this-turn.js");
const { addWorktree } = await import("../src/runner/git.js");

const g = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd, encoding: "utf8" }).trim();

test("the person's words count in the turn they began, not in one something else woke", () => {
  const ev = (seq: number, body: unknown, kind = "human", lane?: string) => ({ seq, ts: seq, actor: { id: "a", name: "A", kind }, body, ...(lane ? { lane } : {}) }) as unknown as SessionEvent;
  const say = (seq: number, more: object = {}, kind = "human", lane?: string) => ev(seq, { type: "instruction", text: "x", interrupt: false, ...more }, kind, lane);
  const run = (seq: number, causedBy: number) => ev(seq, { type: "run.started", causedBy }, "agent");
  const at = (events: SessionEvent[]) => saidThisTurn(events, MAIN_LANE)?.seq ?? null;
  assert.equal(at([say(1), run(2, 1)]), 1);
  assert.equal(at([say(1), run(2, 1), say(3, {}, "system"), run(4, 3)]), null, "Friday woke this turn");
  assert.equal(at([say(1), run(2, 1), say(3), run(4, 3)]), 3, "said while the last turn ran, taken up in this one");
  assert.equal(at([say(1, {}, "agent"), run(2, 1)]), null, "an agent's");
  assert.equal(at([say(1, { peer: {} }), run(2, 1)]), null, "another thread's, in the person's name");
  assert.equal(at([say(1, { via: "api" }), run(2, 1)]), null, "an app's");
  assert.equal(at([say(1, { approval: { id: "a", approve: true } }), run(2, 1)]), null, "a yes to something else");
  assert.equal(at([say(1, {}, "human", "other"), run(2, 1)]), null, "said to another agent");
});

test("a linked thread closes with its work thrown away on the person's word only, and what wasn't committed can be got back", async (t) => {
  const kv = await localKV(home);
  const app = await createApp({ port: 0, redisUrl: "", prefix: "friday:", secret: "s", driverGraceMs: 15_000, llm: NO_MODELS, dataDir: path.join(home, "uploads"), local: { redis: kv.redis, sub: kv.sub, user: { id: "local", name: "Me" } }, teammatesHome: home } as never);
  t.after(async () => (await app.close(), await kv.close(), rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })));
  const post = <T>(url: string, body: unknown) => fetch(`${app.url}${url}`, { method: "POST", headers: { "Content-Type": "application/json", "x-friday-local": "1" }, body: JSON.stringify(body) }).then((r) => r.json() as Promise<T>);
  const friday = { id: "friday", name: "Friday", kind: "system" } as const;
  const me = { id: "local", name: "Me", kind: "human" } as const;

  const repo = path.join(home, "code", "edge");
  mkdirSync(repo, { recursive: true });
  writeFileSync(path.join(repo, "a.js"), "export const a = 1;\n");
  g(repo, "init", "-q", "-b", "main");
  g(repo, "add", "-A");
  g(repo, "commit", "-qm", "base");
  const make = async (title: string) => (await post<{ sessionId: string }>("/api/sessions", { title })).sessionId;
  const attach = (sid: string, cwd: string) => app.store.append(sid, friday, { type: "engine.attached", engine: { tool: "claude", cwd, hostId: "local" } } as never);
  const parent = await make("Capture research");
  await attach(parent, repo);
  const link = async (title: string, cwd: string) => {
    const sid = await make(title);
    await attach(sid, cwd);
    await app.store.append(sid, friday, { type: "session.updated", options: { parent } });
    await app.store.append(parent, friday, { type: "thread.started", sid, title, tool: "claude", invite: "x", fromName: "Claude Code" });
    return sid;
  };
  const one = (await addWorktree(repo, "windows capture")).path;
  const two = (await addWorktree(repo, "linux capture")).path;
  const kid = await link("Windows capture", one);
  const busy = await link("Linux capture", two);
  const same = await link("Notes", repo);
  writeFileSync(path.join(one, "notes.md"), "never committed\n");
  writeFileSync(path.join(two, "b.js"), "export const b = 2;\n");
  g(two, "add", "-A");
  g(two, "commit", "-qm", "b");
  const branches = [one, two].map((d) => g(d, "rev-parse", "--abbrev-ref", "HEAD"));
  const call = (args: Record<string, unknown>) => app.mesh.call(parent, MAIN_LANE, "manage_threads", args);
  const there = async (sid: string) => /"/.test((await call({ action: "list" })).output) && (await call({ action: "list" })).output.includes(sid);

  // Closed the usual way: refused, and told the way to do it when the person said so, so it doesn't go at the files.
  const plain = await call({ action: "close", thread: kid });
  assert.ok(plain.isError);
  assert.match(plain.output, /isn't in your branch yet .*close it with discard: true; never delete its files yourself/);

  // Not on the agent's own idea.
  const own = await call({ action: "close", thread: kid, discard: true });
  assert.ok(own.isError);
  assert.match(own.output, /Only the person throws a thread's work away/);
  assert.ok((await there(kid)) && existsSync(path.join(one, "notes.md")));

  await app.store.append(parent, me, { type: "instruction", text: "close all of them and delete all of their work", interrupt: false });
  // Written in since: it stays, whatever was said before.
  await new Promise((r) => setTimeout(r, 5));
  await app.store.append(busy, me, { type: "instruction", text: "wait, one more thing", interrupt: false });
  const wrote = await call({ action: "close", thread: busy, discard: true });
  assert.ok(wrote.isError);
  assert.match(wrote.output, /wrote in "Linux capture" after they asked you/);
  await new Promise((r) => setTimeout(r, 5));
  await app.store.append(parent, me, { type: "instruction", text: "yes, that one too", interrupt: false });

  // Working or not.
  await app.store.append(busy, friday, { type: "run.started", causedBy: 1 } as never);
  assert.equal((await app.store.state(busy)).run.status, "running");
  for (const [sid, branch] of [[kid, branches[0]!], [busy, branches[1]!]] as const) {
    const r = await call({ action: "close", thread: sid, discard: true });
    assert.ok(!r.isError, r.output);
    assert.match(r.output, /threw its work away\. Friday takes its copy away in a few seconds; what it hadn't committed is in Friday's trash for a week/);
    assert.ok(r.output.includes(`Its branch ${branch} stays`), r.output);
    assert.ok(!(await there(sid)));
  }
  // One that worked in this thread's own folder: nothing is claimed gone.
  const shared = await call({ action: "close", thread: same, discard: true });
  assert.ok(!shared.isError, shared.output);
  assert.match(shared.output, /^Closed "Notes"\. It worked in this thread's own folder, so its changes are still here/);

  const evs = (await app.store.events(parent)).flatMap((e) => (e.body.type === "thread.managed" && e.body.action === "closed" ? [[e.body.title, !!e.body.discarded]] : []));
  assert.deepEqual(evs, [["Windows capture", true], ["Linux capture", true], ["Notes", false]]);

  // The copies leave the disk by themselves; the project's own folder and both branches don't.
  for (let i = 0; i < 200 && (existsSync(one) || existsSync(two)); i++) await new Promise((r) => setTimeout(r, 100));
  assert.ok(!existsSync(one) && !existsSync(two), "both copies gone");
  assert.equal(readFileSync(path.join(repo, "a.js"), "utf8"), "export const a = 1;\n");
  for (const b of branches) assert.ok(g(repo, "branch", "--list", b).includes(b));
  // And the file nobody committed is in the trash, and on a ref of its own.
  const find = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? find(path.join(dir, d.name)) : [path.join(dir, d.name)])) : []);
  const kept = find(path.join(home, ".friday")).filter((f) => path.basename(f) === "notes.md");
  assert.equal(kept.length, 1, kept.join());
  assert.equal(readFileSync(kept[0]!, "utf8"), "never committed\n");
  const refs = g(repo, "for-each-ref", "--format=%(refname)", "refs/friday/saved").split("\n").filter(Boolean);
  assert.ok(refs.some((r) => g(repo, "ls-tree", "-r", "--name-only", r).includes("notes.md")), refs.join());
});
