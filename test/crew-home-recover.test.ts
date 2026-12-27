import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import RedisMock from "ioredis-mock";
import type { Redis } from "ioredis";
import { CrewHomeKeeper, type CrewHomeDeps } from "../src/crew-home.js";
import { packSnapshot, MOVE_KIND, MOVE_VERSION } from "../src/crew-move.js";
import { TeammateStore } from "../src/teammates.js";

const P = "friday:";
let n = 0;
const HOST = { id: "h1", label: "mini", ssh: "mini" };
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });

function keeper(hostCall: (route: string) => Response | Promise<Response>, more: Partial<CrewHomeDeps> = {}) {
  const redis = new (RedisMock as unknown as new (o: object) => Redis)({ port: 32_000 + ++n });
  const store = new TeammateStore(redis, P);
  const paused: boolean[] = [];
  const k = new CrewHomeKeeper({
    redis, prefix: P, dataDir: "/tmp/x-data", userHome: "/tmp/x-home", platform: "darwin", machine: () => "laptop", teammates: store,
    pause: async (on) => void paused.push(on), stopAll: async () => {}, reap: async () => {}, crewNow: async () => ({ mates: 0, working: 0, needs: 0, nextAt: null, active: false, paused: false }),
    toolsHere: async () => [], signIn: () => undefined, exists: async () => true,
    hosts: { list: async () => [{ id: "h1", label: "mini", ssh: "mini", port: 1, url: "", link: "up", addedAt: 1 } as never], call: async (_i, route) => hostCall(route), kick() {} },
    ...more,
  });
  return { redis, store, k, paused };
}
const settle = () => new Promise((r) => setTimeout(r, 60));
const moving = (wasPaused = false) => JSON.stringify({ where: "moving", host: HOST, id: "m1", wasPaused, since: 1 });

test("a restart in the middle of a move: the host has the crew, so it is running there (C-001)", async () => {
  const { redis, k } = keeper((r) => (r.endsWith("/move/state") ? json({ where: "here", id: "m1", from: "laptop" }) : json({}, 404)));
  await redis.set(`${P}crew:home`, moving());
  await k.home();
  await settle();
  assert.equal((await k.home()).where, "host");
  assert.equal(await k.runsHere(), false);
});

test("a restart in the middle of a move: the host never took it, so it stays here and is let go on (C-001)", async () => {
  const { redis, k, paused } = keeper((r) => (r.endsWith("/move/state") ? json({ where: "here" }) : json({}, 404)));
  await redis.set(`${P}crew:home`, moving(false));
  await k.home();
  await settle();
  assert.equal((await k.home()).where, "here");
  assert.equal(await k.runsHere(), true);
  assert.deepEqual(paused, [false]);
});

test("a host that cannot be asked, or is still taking the crew in, leaves it held and asks again on the tick (C-001, C-008)", async () => {
  let mode: "down" | "busy" | "ok" = "down";
  const { redis, k } = keeper((r) => {
    if (mode === "down") throw new Error("ssh down");
    return json(mode === "busy" ? { where: "gone", busy: true } : { where: "here", id: "m1" });
  });
  await redis.set(`${P}crew:home`, moving());
  await k.home();
  await settle();
  assert.equal((await k.home()).where, "moving");
  mode = "busy";
  await k.tick();
  assert.equal((await k.home()).where, "moving");
  mode = "ok";
  await k.tick();
  assert.equal((await k.home()).where, "host");
});

const snapWithBadKeys = () =>
  packSnapshot({
    friday: MOVE_KIND, version: MOVE_VERSION, id: "m1", from: { name: "mini", platform: "linux", home: "/h" }, made: 1,
    keys: [{ k: `${P}teammates:team`, t: "string", v: "s1" }, { k: `${P}teammates`, t: "list", v: "not-an-array" }], files: [], skipped: [],
    summary: { mates: [], rooms: 0, routines: 0, goals: 0, roomFolders: [] },
  } as never);

test("a failed take-in on the way back is recorded and can be tried again (C-002)", async () => {
  const { redis, k } = keeper((r) => (r.endsWith("/move/out") ? new Response(new Uint8Array(snapWithBadKeys()), { status: 200 }) : json({}, 404)));
  await redis.hset(`${P}teammates`, "t1", JSON.stringify({ id: "t1", name: "Nova" }));
  await redis.set(`${P}crew:home`, JSON.stringify({ where: "host", host: HOST, id: "m1", wasPaused: false, since: 1 }));
  await k.home();
  const job = k.back() as { done: boolean; error?: string };
  for (let i = 0; i < 100 && !job.done; i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(job.error, "the failure is said");
  assert.equal((await k.home()).where, "host", "back-failed puts it on the host again");
  assert.ok(!("error" in (k.back() as object)), "and a retry is allowed");
});

test("a lost answer with a failed state check never rolls the crew back here (C-008)", async () => {
  const { redis, store, k, paused } = keeper((r) => {
    if (r.endsWith("/move/check")) return json({ name: "mini", platform: "linux", home: "/h", tools: [{ tool: "claude", name: "Claude Code", installed: true, loggedIn: true }], exists: {}, crew: { mates: 0, where: "here" } });
    throw new Error("connection lost");
  });
  await redis.hset(`${P}teammates`, "t1", JSON.stringify({ id: "t1", name: "Nova", tool: "claude", folder: "" }));
  const job = k.move("h1", {}) as { done: boolean; error?: string };
  for (let i = 0; i < 100 && !job.done; i++) await new Promise((r) => setTimeout(r, 20));
  const w = (await k.home()).where;
  assert.notEqual(w, "here", "the crew must not be put back here while the host may run it");
  assert.equal(w, "moving");
  assert.ok(!paused.includes(false), "and not let go on here");
});

const done = async (job: object) => {
  for (let i = 0; i < 100 && !(job as { done: boolean }).done; i++) await new Promise((r) => setTimeout(r, 20));
  return job as { done: boolean; error?: string };
};

test("where the crew lives can't be read: it runs nowhere rather than twice, and is asked again", async () => {
  const { redis, k } = keeper(() => json({}, 404));
  await redis.set(`${P}crew:home`, JSON.stringify({ where: "gone", to: "laptop", at: 1 }));
  const get = redis.get.bind(redis);
  redis.get = (async () => Promise.reject(new Error("LOADING"))) as never;
  assert.equal(await k.runsHere(), false);
  redis.get = get;
  assert.equal((await k.home()).where, "gone", "not remembered as here");
});

test("a computer set up afresh never hands over the empty crew it has: the copy here is started instead", async () => {
  const box = keeper(() => json({}, 404));
  await assert.rejects(box.k.giveBack({ id: "m1", to: "laptop" }), /doesn't have that crew any more/);
  assert.equal((await box.k.home()).where, "here");

  const asked: string[] = [];
  const { redis, store, k, paused } = keeper((r) => {
    asked.push(r);
    return r.endsWith("/move/out") ? json({ error: "This computer doesn't have that crew any more." }, 400) : json({ where: "here" });
  });
  await redis.hset(`${P}teammates`, "t1", JSON.stringify({ id: "t1", name: "Nova" }));
  await redis.set(`${P}crew:home`, JSON.stringify({ where: "host", host: HOST, id: "m1", wasPaused: false, since: 1 }));
  await k.home();
  const job = await done(k.back());
  assert.equal(job.error, undefined);
  assert.equal(await k.runsHere(), true);
  assert.deepEqual((await store.list()).map((t) => t.name), ["Nova"], "nobody lost");
  assert.ok(asked.some((r) => r.endsWith("/move/cancel")), "the other one refuses this crew from then on");
  assert.deepEqual(paused, [false]);
});

test("a crew another computer sent isn't replaced by a third one's without the person's yes", async () => {
  const { redis, k } = keeper(() => json({}, 404));
  await redis.hset(`${P}teammates`, "t1", JSON.stringify({ id: "t1", name: "Nova" }));
  await redis.set(`${P}crew:home`, JSON.stringify({ where: "here", came: { from: "laptop", id: "m1", at: 1 } }));
  const s = http.createServer((q, r) => void k.http(q, r, new URL(q.url!, "http://x"), async () => ({})));
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const send = async (id: string) =>
    (await fetch(`http://127.0.0.1:${(s.address() as { port: number }).port}/api/crew/move/in`, { method: "POST", body: new Uint8Array(packSnapshot({ friday: MOVE_KIND, version: MOVE_VERSION, id, from: { name: "desk", platform: "linux", home: "/h" }, made: 1, keys: [], files: [], skipped: [], summary: { mates: [], rooms: 0, routines: 0, goals: 0, roomFolders: [] } } as never)) })).status;
  try {
    assert.equal(await send("m9"), 409);
    assert.equal(await send("m1"), 200, "the same one sent again is taken as had");
    assert.equal(await redis.hlen(`${P}teammates`), 1, "and changes nothing");
  } finally {
    s.close();
  }
});

test("a crew that can't be stopped doesn't leave, and nothing is taken in that isn't on the disk", async () => {
  const check = { name: "mini", platform: "linux", home: "/h", tools: [{ tool: "claude", name: "Claude Code", installed: true, loggedIn: true }], exists: {}, crew: { mates: 0, where: "here" } };
  const sent: string[] = [];
  const a = keeper((r) => (sent.push(r), json(check)), { stopAll: async () => Promise.reject(new Error("Nova is still running")) });
  await a.redis.hset(`${P}teammates`, "t1", JSON.stringify({ id: "t1", name: "Nova", tool: "claude", folder: "" }));
  assert.match((await done(a.k.move("h1", {}))).error ?? "", /It stayed on this .*Nova is still running/);
  assert.equal(await a.k.runsHere(), true);
  assert.ok(!sent.some((r) => r.endsWith("/move/in")));

  let writes = 0;
  const b = keeper(() => json({}, 404), { kept: async () => void (++writes === 2 && (await Promise.reject(new Error("disk full")))) });
  const snap = { friday: MOVE_KIND, version: MOVE_VERSION, id: "m1", from: { name: "mini", platform: "linux", home: "/h" }, made: 1, keys: [], files: [], skipped: [], summary: { mates: [], rooms: 0, routines: 0, goals: 0, roomFolders: [] } };
  await assert.rejects(b.k.takeIn(snap as never), /disk full/);
  assert.equal(await b.k.runsHere(), false, "the sender is told no, and this one doesn't run it either");
});

test("a step that couldn't be written is never told to the other computer as done, and moves given up are never forgotten", async () => {
  const { redis, k } = keeper(() => json({}, 404));
  const snap = (id: string) => ({ friday: MOVE_KIND, version: MOVE_VERSION, id, from: { name: "mini", platform: "linux", home: "/h" }, made: 1, keys: [], files: [], skipped: [], summary: { mates: [], rooms: 0, routines: 0, goals: 0, roomFolders: [] } }) as never;
  const set = redis.set.bind(redis);
  redis.set = (async (key: string, v: string) => (key.endsWith("crew:home") && v.includes("came") ? Promise.reject(new Error("READONLY")) : set(key, v))) as never;
  await assert.rejects(k.takeIn(snap("m1")), /READONLY/);
  assert.equal((await k.home()).where, "taking");
  redis.set = set;

  const again = keeper(() => json({}, 404));
  await again.redis.set(`${P}crewhome:refused`, JSON.stringify(["m2"]));
  const get = again.redis.get.bind(again.redis);
  again.redis.get = (async (key: string) => (key.endsWith("refused") ? Promise.reject(new Error("LOADING")) : get(key))) as never;
  await assert.rejects(again.k.takeIn(snap("m2")), /LOADING/);
  again.redis.get = get;
  await assert.rejects(again.k.takeIn(snap("m2")), /given up/);
});
