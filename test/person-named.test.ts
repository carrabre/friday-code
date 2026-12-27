// Joseph, 2026-12-25: "wants a hand-given room name to stay put". A name a person gave is never changed by Friday or an agent.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createApp } from "../src/app.js";
import { localKV } from "../src/local/kv.js";
import { NO_MODELS } from "../src/local/no-models.js";
import { MAIN_LANE } from "../src/types.js";

process.env.FRIDAY_MINE = "1";
process.env.FRIDAY_TEAMMATES_DRY = "1";

const until = async (f: () => Promise<boolean>) => {
  for (let i = 0; i < 100; i++) if (await f()) return true; else await new Promise((r) => setTimeout(r, 20));
  return false;
};

test("a name given by hand stays: agents are told why, and Friday's own naming leaves it", async (t) => {
  const home = await mkdtemp(path.join(tmpdir(), "friday-named-"));
  const kv = await localKV(home);
  const app = await createApp({ port: 0, redisUrl: "", prefix: "friday:", secret: "s", driverGraceMs: 15_000, llm: NO_MODELS, dataDir: path.join(home, "uploads"), local: { redis: kv.redis, sub: kv.sub, user: { id: "local", name: "Arun", email: "" } }, teammatesHome: home } as never);
  const repo = path.join(home, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "base"], { cwd: repo });
  t.after(async () => (await app.close(), await kv.close(), await rm(home, { recursive: true, force: true })));
  const post = <T>(url: string, body: unknown) => fetch(`${app.url}${url}`, { method: "POST", headers: { "Content-Type": "application/json", "x-friday-local": "1" }, body: JSON.stringify(body) }).then((r) => r.json() as Promise<T>);
  const friday = { id: "friday", name: "Friday", kind: "system" } as const;
  const me = { id: "local", name: "Arun" };
  const make = async (title: string) => {
    const sid = (await post<{ sessionId: string }>("/api/sessions", { title })).sessionId;
    await app.store.append(sid, friday, { type: "engine.attached", engine: { tool: "claude", cwd: repo, hostId: "local" } } as never);
    return sid;
  };
  const parent = await make("Ship it");
  const kid = await make("Audit the menus");
  await app.store.append(kid, friday, { type: "session.updated", options: { parent } });
  await app.store.append(parent, friday, { type: "thread.started", sid: kid, title: "Audit the menus", tool: "claude", invite: "x", fromName: "Claude Code" });
  const rename = (title: string) => app.mesh.call(parent, MAIN_LANE, "manage_threads", { action: "rename", thread: kid, title });
  const title = async (sid = kid) => (await app.store.state(sid)).title;

  // Nobody named it: the agent may, twice over.
  assert.match((await rename("Menu audit")).output, /^Renamed/);
  assert.ok(!(await rename("Menu audit, part 2")).isError, "its own name isn't one the person gave");
  assert.equal(await title(), "Menu audit, part 2");

  assert.ok((await app.core.handle(kid, me, { type: "settings.update", title: "Arun's menus" })).ok);
  const no = await rename("Better name");
  assert.ok(no.isError);
  assert.match(no.output, /The person named "Arun's menus" themselves/);
  await app.core.nameFromWork(kid, "What the work was", "local");
  assert.equal(await title(), "Arun's menus");
  // And the person may always change it again.
  assert.ok((await app.core.handle(kid, me, { type: "settings.update", title: "Menus" })).ok);
  assert.equal(await title(), "Menus");

  // Opened with no task, named by hand before its first message: that message doesn't name it.
  const blank = await make("Claude Code beside Ship it");
  await app.store.append(blank, friday, { type: "session.updated", options: { nameFromFirst: true } });
  await app.core.handle(blank, me, { type: "settings.update", title: "Scratch" });
  assert.ok((await app.core.handle(blank, me, { type: "instruct", text: "Look at the login page and fix the button" })).ok);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(await title(blank), "Scratch");
  // Left alone, it still names itself.
  const plain = await make("Claude Code beside Ship it");
  await app.store.append(plain, friday, { type: "session.updated", options: { nameFromFirst: true } });
  await app.core.handle(plain, me, { type: "instruct", text: "Fix the login button" });
  assert.ok(await until(async () => (await title(plain)) !== "Claude Code beside Ship it"));

  // A room is named as it is made: never an agent's to change, renamed since or not.
  const room = await make("Launch room");
  await app.store.append(room, friday, { type: "session.updated", options: { team: true, parent } } as never);
  await app.store.append(parent, friday, { type: "thread.started", sid: room, title: "Launch room", tool: "claude", invite: "x", fromName: "Claude Code" });
  const r = await app.mesh.call(parent, MAIN_LANE, "manage_threads", { action: "rename", thread: room, title: "Other" });
  assert.ok(r.isError);
  assert.equal(await title(room), "Launch room");
});
