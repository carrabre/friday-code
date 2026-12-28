// "Keep working when this computer sleeps" (Arun, 2026-12-26): the guided setup of a computer that's always on
// (src/local/always-on-setup.ts), each failure's words and what to do next, carrying on after a restart; and a crew that never runs in
// two places, however a move or a bring-back is cut off (src/crew-home.ts).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import RedisMock from "ioredis-mock";
import type { Redis } from "ioredis";
import { stayWords, wantsPluggedAwake } from "../src/crew-always-on.js";
import { CrewHomeKeeper, type CrewHomeDeps, type MoveJob } from "../src/crew-home.js";
import type { CarriedApp, MovePlan } from "../src/crew-move.js";
import { AlwaysOnSetup, olderVersion, type SetupHosts, type SetupView } from "../src/local/always-on-setup.js";
import { probeResult, probeScript, type AddJob, type HostView, type Probe } from "../src/local/hosts.js";
import { TeammateStore, type Teammate } from "../src/teammates.js";

const P = "friday:";
const tmp = (n: string) => mkdtempSync(path.join(tmpdir(), `fb-${n}-`));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: () => T | Promise<T>, why: string, ms = 10_000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; Date.now() < end; await wait(15)) {
    const v = await what();
    if (v) return v as NonNullable<T>;
  }
  throw new Error(`never: ${why}`);
}

// ── this computer kept awake ───────────────────────────────────────────────────────────────────────────────────────────────

test("staying awake: the whole time it's plugged in when chosen, never on battery, and only for a crew that runs here", () => {
  const idle = { mates: 2, working: 0, needs: 0, nextAt: null, active: false, paused: false };
  assert.equal(wantsPluggedAwake({ setting: true, onBattery: false, crew: idle }), false, "nothing due: as before");
  assert.equal(wantsPluggedAwake({ setting: true, stay: true, onBattery: false, crew: idle }), true);
  assert.equal(wantsPluggedAwake({ setting: true, stay: true, onBattery: true, crew: idle }), false);
  assert.equal(wantsPluggedAwake({ setting: true, stay: true, onBattery: false, crew: { ...idle, elsewhere: true } as never }), false);
  assert.equal(wantsPluggedAwake({ setting: true, stay: true, onBattery: false, crew: { ...idle, paused: true } }), false);
  for (const p of ["darwin", "win32", "linux"]) assert.match(stayWords(p), /On battery with the lid closed it still sleeps/);
});

// ── the machine looked over ────────────────────────────────────────────────────────────────────────────────────────────────

test("looking a machine over changes nothing there, and really runs", { skip: process.platform === "win32" && "sh" }, () => {
  const s = probeScript();
  assert.doesNotMatch(s, /npm install|systemctl|launchctl|rm -|mkdir|pmset -[abcu]/);
  const dir = tmp("probe");
  writeFileSync(path.join(dir, "p.sh"), s);
  const out = execFileSync("sh", [path.join(dir, "p.sh")], { encoding: "utf8" });
  assert.match(out, /^FRIDAY_OS (Darwin|Linux)/m);
  assert.match(out, /^FRIDAY_FREE \d+$/m);
  assert.match(out, /^FRIDAY_PROBED$/m);
});

test("what stands in a machine's way, in words with what to do", () => {
  const out = (o: { os?: string; free?: number; git?: boolean; node?: number; fetch?: boolean; sleeps?: number }) =>
    [`FRIDAY_OS ${o.os ?? "Linux 6.8 x86_64"}`, `FRIDAY_FREE ${o.free ?? 50 * 1048576}`, o.git === false ? "" : "FRIDAY_GIT", `FRIDAY_NODE_MAJOR ${o.node ?? 22}`, o.fetch === false ? "" : "FRIDAY_CAN_FETCH", o.sleeps === undefined ? "" : `FRIDAY_SLEEPS ${o.sleeps}`, "FRIDAY_PROBED"].join("\n");
  const good = probeResult(out({}), "mini");
  assert.ok(good.ok && good.said === "50 GB free, Node 22" && !good.warn);
  const bare = probeResult(out({ node: 0 }), "mini");
  assert.ok(bare.ok && /Friday brings Node with it/.test(bare.said));
  const sleepy = probeResult(out({ os: "Darwin 25.0 arm64", sleeps: 10 }), "mini");
  assert.ok(sleepy.ok && /goes to sleep after 10 minutes\. Turn that off/.test(sleepy.warn ?? ""));
  assert.ok((probeResult(out({ os: "Darwin 25.0 arm64", sleeps: 0 }), "mini") as { warn?: string }).warn === undefined);
  const cases: [string, "reach" | "room", RegExp][] = [
    ["ssh: Could not resolve hostname mini", "reach", /Couldn't find mini/],
    ["maya@mini: Permission denied (publickey).", "reach", /didn't accept your key/],
    ["ssh: connect to host mini port 22: Connection refused", "reach", /Couldn't reach mini/],
    [out({ os: "MINGW64_NT-10.0 3.4 x86_64" }), "reach", /Windows machine\. Your crew can live on a Mac or a Linux computer/],
    [out({ free: 700_000 }), "room", /has 0\.7 GB free, and Friday needs 2 GB\. Make some room there, then try again/],
    [out({ git: false }), "room", /doesn't have git.*Install it there, then try again/],
    [out({ git: false, os: "Darwin 25.0 arm64" }), "room", /xcode-select --install/],
    [out({ node: 18, fetch: false }), "room", /needs Node 22 or newer/],
  ];
  for (const [text, at, want] of cases) {
    const r = probeResult(text, "mini");
    assert.ok(!r.ok, text);
    assert.equal((r as { at: string }).at, at, text);
    assert.match((r as { error: string }).error, want);
  }
});

// ── the guided setup ───────────────────────────────────────────────────────────────────────────────────────────────────────

const PLAN: MovePlan = { tools: [], unsure: [], folders: [], replaces: 0, summary: { mates: [], rooms: 0, routines: 0, goals: 0, roomFolders: [] } };
const OK: Probe = { ok: true, os: "Linux 6.8", said: "50 GB free, Node 22" };

/** Its hosts stood in: what probing says, what installing says, and which are there. */
function stand(o: { probe?: Probe | (() => Promise<Probe>); install?: string; there?: Partial<HostView>[] } = {}) {
  const list = (o.there ?? []).map((h) => ({ id: "h1", label: "mini", ssh: "maya@mini", port: 1, url: "", link: "up", addedAt: 1, version: "0.4.24", ...h }) as HostView);
  const jobs = new Map<string, AddJob>();
  const said = { probes: 0, adds: [] as (string | undefined)[], ...o, list };
  const hosts: SetupHosts = {
    list: async () => list,
    probe: async () => (said.probes++, typeof said.probe === "function" ? said.probe() : (said.probe ?? OK)),
    add: (ssh, label, update) => {
      said.adds.push(update);
      const job = { id: `j${jobs.size}`, ssh, label: label ?? ssh, steps: [{ id: "connect", state: "done", text: "Connected" }, { id: "install", state: "doing", text: "Installing Friday" }], done: false } as unknown as AddJob;
      jobs.set(job.id, job);
      setTimeout(() => {
        job.done = true;
        if (said.install) return void (job.error = said.install);
        if (!list.length) list.push({ id: "h1", label: label ?? ssh, ssh, port: 1, url: "", link: "up", addedAt: 1, version: "0.4.25" } as HostView);
        else Object.assign(list[0]!, { link: "up", version: "0.4.25" });
        job.host = list[0]!;
      }, 20);
      return job;
    },
    job: (id) => jobs.get(id) ?? null,
    sshHosts: async () => ["mini"],
    kick: () => {},
  };
  return { hosts, said };
}
const setupOf = (dir: string, hosts: SetupHosts, plan: () => MovePlan | { error: string } = () => PLAN, ready: () => string | null = () => null) => new AlwaysOnSetup({ dir, hosts, plan: async () => plan(), ready: async () => ready(), version: async () => "0.4.25", wait: 5 });
const settled = (s: AlwaysOnSetup) => until(async () => ((await s.view())?.stage !== "running" ? s.view() : null), "the setup settling") as Promise<SetupView>;
const states = (v: SetupView) => v.steps.map((s) => s.state).join(" ");

test("a new machine: reached, looked over, Friday put there, its tools asked about, and then the person is asked", async () => {
  const { hosts, said } = stand();
  const s = setupOf(tmp("setup"), hosts);
  const first = await s.start(" ssh maya@mini ", "Mac mini");
  assert.ok("stage" in first && first.stage === "running" && first.label === "Mac mini" && first.ssh === "maya@mini");
  const v = await settled(s);
  assert.equal(v.stage, "ask");
  assert.equal(states(v), "done done done done");
  assert.deepEqual(v.steps.map((x) => x.text), ["Reached Mac mini", "50 GB free, Node 22", "Friday 0.4.25 is running there", "Your coding tools are signed in there"]);
  assert.equal(v.host, "h1");
  assert.ok(v.plan);
  assert.deepEqual(said.adds, [undefined]);
});

test("each failure stops at its own step with its words, and trying again picks up from what is done", async () => {
  const { hosts, said } = stand({ probe: { ok: false, at: "reach", error: "Couldn't reach mini." } });
  let plan: MovePlan | { error: string } = { ...PLAN, tools: [{ tool: "claude", name: "Claude Code", mates: ["Nova"], problem: "signed-out", text: "Claude Code isn't signed in on mini.", command: "ssh -t maya@mini claude /login" }] };
  const s = setupOf(tmp("setup"), hosts, () => plan);
  await s.start("maya@mini");
  let v = await settled(s);
  assert.deepEqual([v.stage, states(v), v.error, v.next], ["failed", "failed waiting waiting waiting", "Couldn't reach mini.", "Try again"]);

  said.probe = { ok: false, at: "room", error: "mini has 0.7 GB free." };
  await s.again();
  v = await settled(s);
  assert.deepEqual([v.stage, states(v), v.error], ["failed", "done failed waiting waiting", "mini has 0.7 GB free."]);

  said.probe = OK;
  said.install = "Friday couldn't be installed on mini: npm ERR! network";
  await s.again();
  v = await settled(s);
  assert.deepEqual([v.stage, states(v)], ["failed", "done done failed waiting"]);
  assert.match(v.error!, /couldn't be installed on mini/);

  said.install = undefined as never;
  await s.again();
  v = await settled(s);
  assert.deepEqual([v.stage, states(v), v.next], ["needs", "done done done needs", "Check again"]);
  assert.match(v.error!, /isn't signed in on mini\. Friday never copies these sign-ins\./);
  assert.deepEqual(v.commands, ["ssh -t maya@mini claude /login"]);

  // Signed in there: checked again, nothing installed twice; that computer's own answer of a moment ago isn't taken for the new one.
  const before = said.adds.length;
  setTimeout(() => (plan = PLAN), 45);
  await s.again();
  v = await settled(s);
  assert.equal(v.stage, "ask");
  assert.equal(said.adds.length, before);
  assert.equal(v.error, undefined);
  assert.equal(v.commands, undefined);
});

test("a machine Friday is on already is used as it is; an older one is brought up to date first unless it has something running", async () => {
  assert.deepEqual([olderVersion("0.4.9", "0.4.24"), olderVersion("0.4.25", "0.4.25"), olderVersion("0.5.0", "0.4.25"), olderVersion(undefined, "0.4.25")], [true, false, false, false]);
  for (const [there, adds] of [[{ version: "0.4.25" }, 0], [{ version: "0.4.9" }, 1], [{ version: "0.4.9", running: 2 }, 0]] as const) {
    const { hosts, said } = stand({ there: [there] });
    const s = setupOf(tmp("setup"), hosts);
    await s.start("maya@mini");
    assert.equal((await settled(s)).stage, "ask");
    assert.equal(said.adds.length, adds, JSON.stringify(there));
    if (adds) assert.equal(said.adds[0], "h1", "updated, not added again");
  }
});

test("Friday closed on the way: it says so, and carries on from there without starting by itself", async () => {
  const dir = tmp("setup");
  let hold = true;
  const a = stand({ probe: async () => (hold ? new Promise<Probe>(() => {}) : OK) });
  const s1 = setupOf(dir, a.hosts);
  await s1.start("maya@mini", "Mac mini");
  await until(() => existsSync(path.join(dir, "always-on-setup.json")) && a.said.probes === 1, "the first look");

  hold = false;
  const s2 = setupOf(dir, a.hosts);
  const v = (await s2.view())!;
  assert.deepEqual([v.stage, v.label, v.ssh, v.next], ["stopped", "Mac mini", "maya@mini", "Carry on"]);
  await wait(40);
  assert.equal(a.said.probes, 1, "not started by itself");
  await s2.again();
  assert.equal((await settled(s2)).stage, "ask");
  await until(() => readFileSync(path.join(dir, "always-on-setup.json"), "utf8").includes('"ask"'), "that kept");

  // Ready but not moved yet: a restart still says so.
  const s3 = setupOf(dir, a.hosts);
  assert.match((await s3.view())!.error!, /Mac mini is set up\. Your crew hasn't moved yet\./);
  // A failure is kept with its words.
  a.said.probe = { ok: false, at: "reach", error: "Couldn't reach mini." };
  await s3.again();
  await settled(s3);
  await until(() => readFileSync(path.join(dir, "always-on-setup.json"), "utf8").includes("Couldn't reach"), "that kept");
  const s4 = (await setupOf(dir, a.hosts).view())!;
  assert.deepEqual([s4.stage, s4.error, states(s4)], ["failed", "Couldn't reach mini.", "failed waiting waiting waiting"]);
  // Put away: nothing left to carry on.
  const s5 = setupOf(dir, a.hosts);
  await s5.drop();
  assert.equal(await setupOf(dir, a.hosts).view(), null);
});

test("cancelled while it runs, it stays cancelled; and it doesn't start with no crew to move", async () => {
  let go: (p: Probe) => void = () => {};
  const { hosts, said } = stand({ probe: () => new Promise<Probe>((r) => (go = r)) });
  const s = setupOf(tmp("setup"), hosts);
  await s.start("maya@mini");
  await until(() => said.probes === 1, "the look");
  assert.match(((await s.start("other")) as { error: string }).error, /is being set up/);
  await s.drop();
  go(OK);
  await wait(60);
  assert.equal(await s.view(), null);
  assert.equal(said.adds.length, 0);
  const none = setupOf(tmp("setup"), hosts, undefined, () => "There's no crew here to move yet.");
  assert.deepEqual(await none.start("maya@mini"), { error: "There's no crew here to move yet." });
});

// ── the crew in one place ──────────────────────────────────────────────────────────────────────────────────────────────────

let n = 0;
interface Side {
  keeper: CrewHomeKeeper;
  store: TeammateStore;
  home: string;
  /** The last thing kept is on the disk, or it fails. */
  full: boolean;
  apps: CarriedApp[];
  /** Friday closed and opened again here: what it kept is all it has. */
  restart(): void;
  runs(): Promise<boolean>;
}

function side(name: string, home: string, call?: (route: string, c: { method?: string; body?: Buffer | string; type?: string }) => Promise<Response>): Side {
  const redis = new (RedisMock as unknown as new (o: object) => Redis)({ port: 34_000 + ++n });
  const data = path.join(home, ".friday");
  const s = { home, full: false, apps: [] as CarriedApp[] } as Side;
  const build = () => {
    const store = new TeammateStore(redis, P);
    const own = store.paused.bind(store);
    const hosts = call ? { call: async (_i: string, route: string, c = {}) => call(route, c), ...stand().hosts, ...{ list: async () => [{ id: "h1", label: "mini", ssh: "mini", port: 1, url: "", link: "up", addedAt: 1 } as HostView] } } : null;
    const deps: CrewHomeDeps = {
      redis, prefix: P, dataDir: data, userHome: home, platform: "linux", machine: () => name, teammates: store,
      pause: async (on) => void (await store.setPaused(on)), stopAll: async () => {}, reap: async () => {},
      crewNow: async () => ({ mates: 0, working: 0, needs: 0, nextAt: null, active: false, paused: false }),
      toolsHere: async () => [{ tool: "claude", name: "Claude Code", path: "/x", loggedIn: true }], signIn: () => "claude /login", exists: async (p) => existsSync(p),
      hosts,
      kept: async () => {
        if (s.full) throw new Error("Friday can't save on this computer: the disk is full");
      },
      apps: {
        used: async () => s.apps.map((a) => ({ id: (a as { id: string }).id, name: (a as { name: string }).name })),
        out: async (ids) => s.apps.filter((a) => ids.includes((a as { id: string }).id)),
        take: async (list) => (s.apps.push(...list.filter((a) => !s.apps.some((b) => (b as { id: string }).id === (a as { id: string }).id))), list.map((a) => (a as { id: string }).id)),
        drop: async (ids) => void (s.apps = s.apps.filter((a) => !ids.includes((a as { id: string }).id))),
      },
    };
    s.store = store;
    s.keeper = new CrewHomeKeeper(deps);
    store.paused = async () => ((await s.keeper.runsHere()) ? own() : true);
  };
  s.restart = build;
  s.runs = async () => (await s.keeper.runsHere()) && !(await s.store.paused()) && (await s.store.list()).length > 0;
  build();
  return s;
}

const readJson = async (req: http.IncomingMessage) => {
  let b = "";
  for await (const c of req) b += c;
  return JSON.parse(b || "{}") as Record<string, unknown>;
};

/** A laptop with a crew and an always-on computer, joined by a line a test can cut: before a request, or after it was acted on. */
async function pair() {
  const root = tmp("pair");
  const box = side("mini", path.join(root, "box"));
  const server = http.createServer((req, res) => void box.keeper.http(req, res, new URL(req.url ?? "/", "http://x"), readJson).then((ok) => ok || (res.writeHead(404), res.end("{}"))));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const cut: { before?: RegExp; after?: RegExp } = {};
  const sent: { route: string; body?: Uint8Array }[] = [];
  const lap = side("laptop", path.join(root, "lap"), async (route, c) => {
    if (cut.before?.test(route)) throw new Error("the connection closed");
    const body = c.body === undefined ? undefined : typeof c.body === "string" ? new Uint8Array(Buffer.from(c.body)) : new Uint8Array(c.body);
    sent.push({ route, ...(body ? { body } : {}) });
    const r = await fetch(url + route, { method: body ? "POST" : "GET", headers: c.type ? { "content-type": c.type } : {}, ...(body ? { body: body as BodyInit } : {}) });
    if (cut.after?.test(route)) {
      await r.arrayBuffer();
      throw new Error("the connection closed");
    }
    return r;
  });
  await mkdir(path.join(lap.home, "crew", "Nova"), { recursive: true });
  await writeFile(path.join(lap.home, "crew", "Nova", "MEMORY.md"), "Short answers.\n");
  await lap.store.put({ id: "t1", name: "Nova", role: "", tool: "claude", folder: path.join(lap.home, "crew", "Nova"), projects: [], lane: "nova", created: 1 } as unknown as Teammate);
  await lap.store.setTeam("team1");
  const never = { both: false };
  const watch = setInterval(() => void Promise.all([lap.runs(), box.runs()]).then(([a, b]) => a && b && (never.both = true), () => {}), 2);
  const job = async () => until(() => (lap.keeper.job()?.done ? (lap.keeper.job() as MoveJob) : null), "the move's end");
  return { lap, box, cut, sent, url, job, never, end: async () => (clearInterval(watch), server.close(), assert.equal(never.both, false, "it ran in two places")) };
}

test("the answer to a move lost: the other computer has it, so it runs there and not here", async () => {
  const x = await pair();
  try {
    x.cut.after = /\/move\/in$/;
    x.lap.keeper.move("h1", {});
    const j = await x.job();
    assert.equal(j.error, undefined);
    assert.deepEqual([await x.lap.runs(), await x.box.runs()], [false, true]);
  } finally {
    await x.end();
  }
});

test("a move cut off with the other computer out of reach is held, survives a restart here, and is settled once it answers", async () => {
  const x = await pair();
  try {
    x.cut.after = /\/move\/in$/;
    x.cut.before = /\/move\/(cancel|state)$/;
    x.lap.keeper.move("h1", {});
    assert.match((await x.job()).error!, /Couldn't tell whether mini took the crew.*stays held here/);
    assert.deepEqual([await x.lap.runs(), await x.box.runs()], [false, true]);
    x.lap.restart();
    await x.lap.keeper.tick();
    assert.equal((await x.lap.keeper.home()).where, "moving", "never guessed");
    x.cut.before = undefined;
    x.cut.after = undefined;
    await x.lap.keeper.tick();
    assert.equal((await x.lap.keeper.home()).where, "host");
  } finally {
    await x.end();
  }
});

test("a move that arrives after it was given up starts nothing there", async () => {
  const x = await pair();
  try {
    // Never got there: given up, and it runs here.
    x.cut.before = /\/move\/in$/;
    x.lap.keeper.move("h1", {});
    const j = await x.job();
    assert.match(j.error!, /It stayed on this computer/);
    assert.deepEqual([await x.lap.runs(), await x.box.runs()], [true, false]);
    // The same move, late: a restart there hasn't made it forget.
    x.cut.before = undefined;
    const snap = await x.lap.keeper.snapshot(j.id, { plan: { map: {} }, replace: true } as never);
    const { packSnapshot } = await import("../src/crew-move.js");
    x.box.restart();
    const r = await fetch(`${x.url}/api/crew/move/in`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: new Uint8Array(packSnapshot(snap)) as BodyInit });
    assert.equal(r.status, 400);
    assert.match(((await r.json()) as { error: string }).error, /given up/);
    assert.deepEqual([await x.lap.runs(), await x.box.runs()], [true, false]);
  } finally {
    await x.end();
  }
});

test("the other computer cut off half way through taking it in runs nothing after its restart, and the crew stays here", async () => {
  const x = await pair();
  try {
    // Its writing fails part of the way in, as a power cut there would leave it.
    const real = x.box.store.sessions.bind(x.box.store);
    let calls = 0;
    x.box.store.sessions = async () => {
      if (++calls > 1) throw new Error("the power went");
      return real();
    };
    const taking = x.lap.keeper.move("h1", {}, { apps: false });
    assert.ok(!("error" in taking));
    await x.job();
    x.box.restart();
    // Either way it came down, exactly one has it.
    await x.lap.keeper.tick();
    const [a, b] = [await x.lap.runs(), await x.box.runs()];
    assert.equal(Number(a) + Number(b), 1, `laptop ${a}, mini ${b}`);
  } finally {
    await x.end();
  }
  // A half-taken-in crew by its kept record alone.
  const box = side("mini", path.join(tmp("half"), "box"));
  await box.store.put({ id: "t1", name: "Nova", tool: "claude", folder: "", lane: "nova", created: 1 } as unknown as Teammate);
  await (box.keeper as unknown as { set(h: unknown): Promise<void> }).set({ where: "taking", from: "laptop", id: "m1", at: 1 });
  box.restart();
  assert.equal(await box.runs(), false);
  assert.match((await box.keeper.view()).words, /Moving here from laptop/);
});

test("a full disk here: the move doesn't start, and nothing is sent", async () => {
  const x = await pair();
  try {
    x.lap.full = true;
    x.lap.keeper.move("h1", {});
    assert.match((await x.job()).error!, /can't save on this computer/);
    assert.ok(!x.sent.some((s) => s.route.endsWith("/move/in")));
    assert.deepEqual([await x.lap.runs(), await x.box.runs()], [true, false]);
  } finally {
    await x.end();
  }
});

test("bringing it back: there it stops first; cut off half way, it is finished after a restart; its apps come off there", async () => {
  const x = await pair();
  try {
    x.lap.apps = [{ id: "a1", name: "Demo Mail" } as unknown as CarriedApp];
    const plan = await x.lap.keeper.plan("h1");
    assert.ok(!("error" in plan));
    assert.deepEqual((plan as MovePlan).apps, ["Demo Mail"], "said before it moves");
    x.lap.keeper.move("h1", {}, { apps: true });
    assert.equal((await x.job()).error, undefined);
    assert.equal(x.box.apps.length, 1);
    // The computer it lives on can't be taken off the list.
    const hosts = (x.lap.keeper as unknown as { d: { hosts: SetupHosts } }).d.hosts;
    assert.match((await hosts.holds!("h1"))!, /Your crew runs on mini\. Bring it back/);
    assert.equal(await hosts.holds!("h2"), null);

    // Handed over, and the line dropped before it got here.
    x.cut.after = /\/move\/out$/;
    x.lap.keeper.back();
    assert.match((await x.job()).error!, /It stopped on mini but didn't come over.*try again/);
    assert.deepEqual([await x.lap.runs(), await x.box.runs()], [false, false]);
    x.box.restart();
    assert.equal(await x.box.runs(), false, "a restart there doesn't start it again");

    // This computer closed in the middle of coming back: finished by itself once it is open again.
    x.cut.after = undefined;
    const h = await x.lap.keeper.home();
    await (x.lap.keeper as unknown as { set(h: unknown): Promise<void> }).set({ ...h, where: "back" });
    x.lap.restart();
    await x.lap.keeper.home();
    await until(() => x.lap.runs(), "running here again");
    assert.equal(await x.box.runs(), false);
    await until(() => x.box.apps.length === 0, "the app's sign-in off the other computer");
    assert.equal(x.lap.apps.length, 1);
    // And out again.
    await until(() => x.lap.keeper.job()?.done, "the way back's end");
    x.lap.keeper.move("h1", {});
    assert.equal((await x.job()).error, undefined);
    assert.deepEqual([await x.lap.runs(), await x.box.runs()], [false, true]);
  } finally {
    await x.end();
  }
});

test("bringing it back with the other computer out of reach is refused: it would run in two places", async () => {
  const x = await pair();
  try {
    x.lap.keeper.move("h1", {});
    await x.job();
    x.cut.before = /./;
    x.lap.keeper.back();
    assert.ok((await x.job()).error);
    assert.equal(await x.lap.runs(), false);
    assert.equal(await x.box.runs(), true);
    assert.equal((await x.lap.keeper.home()).where, "host");
  } finally {
    await x.end();
  }
});
