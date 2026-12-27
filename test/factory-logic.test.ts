// What goes in, what comes back and what gives up its place (factory.ts), against real git with the look for work stood in for.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { factory, type FactoryDeps } from "../src/factory.js";
import { newStep, type FactoryItem, type FactoryView, type FoundWork } from "../src/factory-model.js";
import type { FoundItem } from "../src/found-work.js";

process.env.FRIDAY_FACTORY_LOOK_MS = "150";
const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), "friday-factory-logic-")));
test.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
const nap = (n: number) => new Promise((r) => setTimeout(r, n));

async function open(name: string, o: { find?: () => Promise<FoundItem[]>; ask?: (prompt: string) => Promise<string>; at?: string } = {}) {
  const repo = path.join(dir, name);
  mkdirSync(repo);
  const git = (...a: string[]) => execFileSync("git", a, { cwd: repo, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  writeFileSync(path.join(repo, "a.js"), "1\n");
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "first");
  const started: string[] = [];
  const f = await factory({
    dir: path.join(dir, `${o.at ?? name}-kept`), prefix: "t:", workspaceId: "w", me: () => ({ id: "u", name: "Ada" }),
    tools: async () => ["claude"], projects: async () => [], usingIt: () => false, linear: () => null, changed: () => {}, efforts: () => [], invite: () => "", clip: async () => ({}), forget: async () => {}, ask: async (q: string) => (await o.ask?.(q)) ?? "", redis: {}, core: { handle: async () => ({ ok: true, seq: 1 }) }, openFolder: async () => ({ output: "" }), stopTool: async () => {},
    host: async (method: string) => (method === "today.find" ? { items: (await o.find?.()) ?? [] } : {}),
    usage: async () => null,
    store: { state: async () => ({ engines: {}, resumes: {}, laneRuns: {}, run: { status: "idle" }, lastSeq: 1, diffs: {}, ship: null }), events: async () => [], create: async () => {}, append: async () => ({ seq: 1 }) },
    startTool: async (sid: string) => (started.push(sid), Promise.reject(new Error("no tool here"))),
  } as unknown as FactoryDeps);
  const post = (p: string, body: object, m = "POST") => f.route(m, p, new URLSearchParams(), { folder: repo, ...body }) as Promise<{ item: FactoryItem }>;
  const get = <T,>(p: string) => f.route("GET", p, new URLSearchParams({ folder: repo }), {}) as Promise<T>;
  const view = () => get<FactoryView>("/");
  await post("/line", { line: { id: "todo", name: "todo", icon: "line", takes: ["code"], steps: [newStep("code", "fix")] } }, "PUT");
  await post("/limits", { limits: { sources: { issue: { on: false }, checks: false, code: true } } }, "PUT");
  const clock = setInterval(() => void f.tick(), 40);
  const until = async (what: string, ok: () => Promise<boolean>) => {
    for (const end = Date.now() + 8_000; Date.now() < end; await nap(30)) if (await ok()) return;
    assert.fail(what);
  };
  return { f, post, get, view, until, started, repo, close: async () => (clearInterval(clock), f.close()) };
}
const todo = (repo: string, n: number): FoundItem => ({ id: `todo-${n}`, kind: "todo", title: `TODO: thing ${n}`, why: `a.js:${n} · old`, folder: repo } as FoundItem);

test("found work the person turned down isn't begun by itself again, and is still there to choose", { timeout: 30_000 }, async () => {
  const x = await open("no", { find: async () => [todo(path.join(dir, "no"), 1)] });
  try {
    await x.post("/run", { on: true });
    await x.until("it came in by itself", async () => (await x.view()).items.length === 1);
    const id = (await x.view()).items[0]!.id;
    await x.post("/item/act", { id, act: "stop" });
    await x.post("/item/act", { id, act: "remove" });
    await nap(600);
    assert.deepEqual((await x.view()).items, []);
    assert.deepEqual((await x.get<{ found: FoundWork[] }>("/found")).found.map((f) => f.title), ["TODO: thing 1"]);
  } finally {
    await x.close();
  }
});

test("a look begun before the limits changed brings nothing in", { timeout: 30_000 }, async () => {
  let let_go = () => {};
  const slow = new Promise<void>((r) => (let_go = r));
  let looks = 0;
  const x = await open("epoch", { find: async () => (looks++, await slow, [todo(path.join(dir, "epoch"), 1)]) });
  try {
    await x.post("/run", { on: true });
    await x.until("it is looking", async () => looks > 0);
    await x.post("/limits", { limits: { sources: { code: false } } }, "PUT");
    let_go();
    await nap(600);
    assert.deepEqual((await x.view()).items, []);
  } finally {
    await x.close();
  }
});

test("somebody looking at what there is doesn't put off the Factory's own look", { timeout: 30_000 }, async () => {
  const x = await open("byhand", { find: async () => [todo(path.join(dir, "byhand"), 1)] });
  try {
    await x.get("/found");
    await x.post("/run", { on: true });
    await x.until("it came in", async () => (await x.view()).items.length === 1);
  } finally {
    await x.close();
  }
});

test("a workflow with a time does its own work once each time, and says so when pressed for", { timeout: 40_000 }, async () => {
  const x = await open("clock");
  const real = Date.now;
  try {
    const every = { day: "day" as const, hour: 0, ask: "Write a test for the page people use most" };
    await x.post("/line", { line: { id: "tests", name: "Tests", icon: "line", takes: [], every, steps: [newStep("code", "w")] } }, "PUT");
    await x.post("/run", { on: true });
    await nap(500);
    assert.deepEqual((await x.view()).items, [], "not for a time before it was saved");
    Date.now = () => real() + 86_400_000;
    await x.until("it came in when it was due", async () => (await x.view()).items.length === 1);
    const [it] = (await x.view()).items;
    assert.equal(it!.title, every.ask);
    assert.equal(it!.source.label, "Every day");
    await nap(500);
    assert.equal((await x.view()).items.length, 1, "once for that time");
    // The stand-in tool can't start, so it stops and asks: still unfinished, and the next time doesn't put a second beside it.
    Date.now = () => real() + 2 * 86_400_000;
    await nap(500);
    assert.equal((await x.view()).items.length, 1);
    assert.equal((await x.post("/item", { lineId: "tests", now: true })).item.id, it!.id, "pressed for while it is being done: the one there is");
    await x.post("/item/act", { id: it!.id, act: "stop" });
    await nap(500);
    assert.equal((await x.view()).items.length, 1, "stopping it is the answer for that time too");
    const more = (await x.post("/item", { lineId: "tests", now: true })).item;
    assert.notEqual(more.id, it!.id);
    assert.equal(more.title, every.ask);
    await assert.rejects(x.post("/item", { lineId: "todo", now: true }), /by the clock/);
  } finally {
    Date.now = real;
    await x.close();
  }
});

test("a workflow is made from a sentence and kept by nobody but the person", { timeout: 30_000 }, async () => {
  const said: string[] = [];
  const good = JSON.stringify({ name: "Docs", icon: "line", takes: [], steps: [{ kind: "code", title: "Write it", does: "Write what is missing" }] });
  const x = await open("said", { ask: async (q) => (said.push(q), said.length === 1 ? "Sure!" : good) });
  try {
    const { line } = (await x.post("/line/draft", { say: "Keep the docs right" })) as unknown as { line: { name: string } };
    assert.equal(line.name, "Docs");
    assert.equal(said.length, 2, "an answer that isn't steps is asked for once more");
    assert.deepEqual((await x.view()).lines.filter((l) => l.name === "Docs"), []);
    await assert.rejects(x.post("/line/draft", { say: " " }), /Say what it should do/);
  } finally {
    await x.close();
  }
});

test("the list of projects says how each stands, and an answered one doesn't count as waiting", { timeout: 30_000 }, async () => {
  const x = await open("row", { find: async () => [todo(path.join(dir, "row"), 1)] });
  type Row = { name: string; setUp: boolean; on: boolean; needs: number; working: number; queued: number; items: FactoryItem[] };
  const row = async () => (await x.get<{ projects: Row[] }>("/projects")).projects[0]!;
  try {
    assert.deepEqual(((r) => [r.name, r.setUp, r.on, r.needs])(await row()), ["row", true, false, 0]);
    await x.post("/run", { on: true });
    // The stand-in tool can't start, so it asks.
    await x.until("it asks", async () => (await row()).needs === 1);
    const r = await row();
    assert.deepEqual([r.on, r.items.map((i) => [i.title, i.state, "steps" in JSON.parse(JSON.stringify(i))])], [true, [["TODO: thing 1", "needs", false]]]);
    await x.post("/item/act", { id: r.items[0]!.id, act: "stop" });
    assert.deepEqual(((n) => [n.needs, n.items.length])(await row()), [0, 0]);
  } finally {
    await x.close();
  }
});
