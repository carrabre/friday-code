// An account past its week: the page is told whose and who has room, and the person's one press goes on (Arun, 2026-12-26: "not even
// starting....", with 99% used, a stop at 80% and "Nothing for you to do" on the page).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { factory, type FactoryDeps } from "../src/factory.js";
import { newStep, type FactoryItem, type FactoryView } from "../src/factory-model.js";

const dir = mkdtempSync(path.join(tmpdir(), "friday-factory-week-"));
test.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
const repo = path.join(dir, "shop");
mkdirSync(repo);
const git = (...a: string[]) => execFileSync("git", a, { cwd: repo, stdio: "pipe" });
git("init", "-q", "-b", "main");
writeFileSync(path.join(repo, "a.js"), "1\n");
git("add", ".");
git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "first");
const nap = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function open(name: string, weeks: Record<string, number>) {
  const started: (string | undefined)[] = [];
  const windows = (used: number) => [{ kind: "seven_day", usedPercent: used, windowMinutes: 10_080, resetsAt: null }];
  const f = await factory({
    dir: path.join(dir, name), prefix: "t:", workspaceId: "w", me: () => ({ id: "u", name: "Ada" }),
    tools: async () => ["claude", "codex"], projects: async () => [], usingIt: () => false, linear: () => null, changed: () => {}, efforts: () => [], invite: () => "", clip: async () => ({}), forget: async () => {}, ask: async () => "", redis: {}, core: { handle: async () => ({ ok: true, seq: 1 }) }, openFolder: async () => ({ output: "" }), stopTool: async () => {}, host: async () => ({}),
    usage: async () => ({ accounts: { claude: Object.entries(weeks).map(([id, used], n) => ({ id, label: id === "default" ? "Main" : `Team ${id.slice(1)}`, plan: null, windows: windows(used), ...(n ? {} : { preferred: true }), ...(id === "t9" ? { out: true } : {}) })) } }),
    store: { state: async () => ({ engines: {}, resumes: {}, laneRuns: {}, run: { status: "idle" }, lastSeq: 1, diffs: {}, ship: null }), events: async () => [{ seq: 1, body: { type: "note" } }], create: async () => {}, append: async () => ({ seq: 1 }) },
    startTool: async (_: string, __: unknown, o: { account?: string }) => (started.push(o.account), Promise.reject(new Error("no tool here"))),
  } as unknown as FactoryDeps);
  const q = new URLSearchParams();
  const post = (p: string, body: object, m = "POST") => f.route(m, p, q, { folder: repo, ...body }) as Promise<{ item: FactoryItem }>;
  const view = () => f.route("GET", "/", new URLSearchParams({ folder: repo }), {}) as Promise<FactoryView>;
  await post("/limits", { limits: { stopAt: 80 } }, "PUT");
  await post("/line", { line: { id: "own", name: "own", icon: "line", takes: [], steps: [newStep("code", "fix", { tool: "claude", account: "t3" })] } }, "PUT");
  await post("/line", { line: { id: "l", name: "l", icon: "line", takes: [], steps: [newStep("code", "fix", { tool: "claude" }), newStep("walk", "see", { tool: "codex", back: "fix" })] } }, "PUT");
  const add = async (title: string) => (await post("/item", { lineId: "l", title, ask: title })).item.id;
  f.begin();
  const until = async (what: string, ok: () => boolean) => {
    for (const end = Date.now() + 8_000; !ok() && Date.now() < end; ) await nap(20);
    assert.ok(ok(), what);
  };
  return { f, post, view, add, started, until };
}

test("it says whose week is full and who has room, and the account pressed is the one it and the next run on", { timeout: 30_000 }, async () => {
  const x = await open("other", { default: 99, t2: 40, t1: 12, t3: 85, t9: 1 });
  try {
    const id = await x.add("one");
    await x.post("/run", { on: true });
    await nap(400);
    const v = await x.view();
    assert.equal(v.held, "Past 80% of the week");
    assert.deepEqual(v.items[0]!.week, { tool: "claude", account: "Main", used: 99, others: [{ id: "t1", label: "Team 1", used: 12 }, { id: "t2", label: "Team 2", used: 40 }] });
    assert.deepEqual([v.items[0]!.state, x.started.length], ["queued", 0], "nothing moves account by itself");
    await assert.rejects(x.post("/item/week", { id, account: "t3" }), /no room/);
    const own = v.lines.find((l) => l.id === "own")!;
    await x.post("/item/week", { id, account: "t1" });
    await x.until("it starts", () => x.started.length > 0);
    assert.equal(x.started[0], "t1");
    const now = await x.view();
    assert.deepEqual(now.lines.find((l) => l.id === "l")!.steps.map((s) => s.account), ["t1", undefined], "only the full one's steps");
    assert.deepEqual(now.lines.find((l) => l.id === "own"), own, "another account's steps, full too, are as they were");
    assert.equal(now.items[0]!.week, undefined);
  } finally {
    await x.f.close();
  }
});

test("let go on all the same, that one starts and the next still waits", { timeout: 30_000 }, async () => {
  const x = await open("same", { default: 99 });
  try {
    const one = await x.add("one"), two = await x.add("two");
    await x.post("/run", { on: true });
    await nap(300);
    await x.post("/item/week", { id: two });
    await x.until("it starts", () => x.started.length > 0);
    await nap(300);
    const v = await x.view();
    const at = (id: string) => v.items.find((i) => i.id === id)!;
    assert.deepEqual([at(one).state, at(one).week?.used, at(one).week?.others], ["queued", 99, []]);
    assert.notEqual(at(two).state, "queued");
    assert.equal(at(two).week, undefined);
  } finally {
    await x.f.close();
  }
});
