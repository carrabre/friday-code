// "Lock the screen" (src/runner/apart.ts). On a Mac, a coding tool macOS doesn't count as Friday (apart/apart.c). The helper is compiled here and starts harmless
// programs only: what is looked at is who macOS says is responsible for them, never the screen, and nothing asks for a permission.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { apart, apartSpawn, forgetApart, LOCK_FAILED, lockFailed, lockHere, spawnApart } from "../src/runner/apart.js";
import { computerStatus, setComputerUse } from "../src/runner/computer.js";
import { keyOf, keyOfAcp, spawnCli } from "../src/runner/spawn-cli.js";

const mac = process.platform === "darwin";
const clang = mac && existsSync("/usr/bin/clang");

test("off unless turned on: every tool is started just as it was", () => {
  assert.deepEqual(apart("/bin/echo", ["a"], () => false), { command: "/bin/echo", args: ["a"] });
});

test("on: a copy of the helper outside the app starts the tool; with no helper nothing is started, and it says why", { skip: !mac }, async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "friday-apart-"));
  const state = process.env.FRIDAY_STATE_DIR;
  process.env.FRIDAY_STATE_DIR = dir;
  t.after(async () => {
    delete process.env.FRIDAY_APART_HELPER;
    if (state === undefined) delete process.env.FRIDAY_STATE_DIR;
    else process.env.FRIDAY_STATE_DIR = state;
    forgetApart();
    await rm(dir, { recursive: true, force: true });
  });
  process.env.FRIDAY_APART_HELPER = "/nowhere/friday-apart";
  forgetApart();
  assert.throws(() => apart("/bin/echo", ["a"], () => true), { message: LOCK_FAILED });
  // Not a script: a program that says yes to --check, as the helper does.
  process.env.FRIDAY_APART_HELPER = "/usr/bin/true";
  forgetApart();
  const copy = path.join(dir, "bin", "Friday agents");
  assert.deepEqual(apart("/bin/echo", ["a"], () => true), { command: copy, args: ["/bin/echo", "a"] });
  assert.ok(existsSync(copy));
  assert.deepEqual(apart("/nowhere/tool", [], () => true), { command: "/nowhere/tool", args: [] }, "a tool that isn't there fails as it did");
  await rm(copy);
  assert.equal(apart("/bin/echo", [], () => true).command, copy, "gone from the folder: made again");
  await writeFile(path.join(dir, "computer-use.json"), JSON.stringify({ on: true, locked: true }));
  assert.equal(apart("/bin/echo", []).command, "/bin/echo", "agents may use the screen: no lock");
  await setComputerUse(false);
  assert.equal(apart("/bin/echo", []).command, copy, "turned off again: locked as it was");
  await setComputerUse(false, undefined, false);
  assert.equal(apart("/bin/echo", []).command, "/bin/echo");
});

test("the helper: macOS says the tool isn't this program's, and its pipes, folder, exit and signals are the tool's own", { skip: !clang }, async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "friday-apart-"));
  const state = process.env.FRIDAY_STATE_DIR;
  t.after(async () => {
    delete process.env.FRIDAY_APART_HELPER;
    if (state === undefined) delete process.env.FRIDAY_STATE_DIR;
    else process.env.FRIDAY_STATE_DIR = state;
    forgetApart();
    await rm(dir, { recursive: true, force: true });
  });
  const helper = path.join(dir, "friday-apart");
  const who = path.join(dir, "who");
  execFileSync("clang", ["-Wall", "-Werror", "-o", helper, path.resolve("apart/apart.c")]);
  await writeFile(`${who}.c`, `#include <stdio.h>\n#include <unistd.h>\nextern pid_t responsibility_get_pid_responsible_for_pid(pid_t);\nint main(void) { printf("%d %d\\n", getppid(), responsibility_get_pid_responsible_for_pid(getpid())); return 7; }\n`);
  execFileSync("clang", ["-o", who, `${who}.c`]);
  process.env.FRIDAY_STATE_DIR = dir;
  const run = (cmd: string, args: string[], input = "") =>
    new Promise<{ out: string; code: number | null; signal: string | null; pid?: number }>((resolve) => {
      const c = spawnCli(cmd, args, { cwd: dir, env: process.env });
      let out = "";
      c.stdout!.on("data", (d) => (out += d));
      c.stdin!.end(input);
      c.on("close", (code: number | null, signal: string | null) => resolve({ out: out.trim(), code, signal, pid: c.pid }));
    });
  const usual = await run(who, []);
  assert.notEqual(usual.out.split(" ")[1], String(usual.pid), "started the usual way it is somebody else's");

  await setComputerUse(false, undefined, true);
  process.env.FRIDAY_APART_HELPER = helper;
  forgetApart();
  const own = await run(who, []);
  assert.deepEqual([own.out, own.code], [`${own.pid} ${own.pid}`, 7], "the helper answers for it, and its exit comes back");
  assert.equal((await run("/bin/cat", [], "a b")).out, "a b");
  assert.equal((await run("/bin/sh", ["-c", 'pwd -P; echo "[$FRIDAY_APART_PID]"'])).out.split("\n").at(-1), "[]", "nothing of its own left in the environment");
  // A project's own command, which an agent can have written.
  const c2 = spawnApart(who, [], { stdio: ["ignore", "pipe", "pipe"] });
  let two = "";
  c2.stdout.on("data", (d) => (two += d));
  await new Promise((r) => c2.on("close", r));
  assert.equal(two.trim(), `${c2.pid} ${c2.pid}`);
  // Ctrl-C to the CLI alone reaches the tool, which may answer it; SIGTERM ends the tool and what it started.
  const c = spawnCli("/bin/sh", ["-c", "trap 'echo stopped; exit 3' INT; echo up; while :; do sleep 0.1; done"], { env: process.env });
  let said = "";
  await new Promise<void>((r) => c.stdout!.on("data", (d) => ((said += d), /up/.test(said) && r())));
  const over = new Promise<number | null>((r) => c.on("close", r));
  c.kill("SIGINT");
  assert.equal(await over, 3);
  assert.match(said, /stopped/);
  const s = spawnCli("/bin/sleep", ["60"], { env: process.env });
  const ended = new Promise<string | null>((r) => s.on("exit", (_: number | null, sig: string | null) => r(sig)));
  await new Promise((r) => setTimeout(r, 200));
  s.kill("SIGTERM");
  assert.equal(await ended, "SIGTERM");
});

/** As another system, for what only asks which one it is: nothing of that system is run. */
async function as(platform: NodeJS.Platform, env: Record<string, string | undefined>, f: () => Promise<void> | void) {
  const was = Object.getOwnPropertyDescriptor(process, "platform")!;
  const kept = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  const put = (e: Record<string, string | undefined>) => { for (const [k, v] of Object.entries(e)) v === undefined ? delete process.env[k] : (process.env[k] = v); };
  Object.defineProperty(process, "platform", { ...was, value: platform });
  put(env);
  forgetApart();
  try {
    await f();
  } finally {
    Object.defineProperty(process, "platform", was);
    put(kept);
    forgetApart();
  }
}
const script = async (dir: string, name: string, code: string) => {
  const f = path.join(dir, name);
  await writeFile(f, `#!/bin/sh\n${code}\n`, { mode: 0o755 });
  return f;
};

test("Linux: offered only where the helper has just seen it work, with a display; the reason it can't be is said, and nothing starts", { skip: process.platform === "win32" }, async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "friday-apart-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const yes = await script(dir, "yes", "exit 0");
  const no = await script(dir, "no", "echo ydotool; exit 125");
  const env = { FRIDAY_STATE_DIR: dir, DISPLAY: ":7", WAYLAND_DISPLAY: undefined, FRIDAY_APART_HELPER: yes };
  await as("linux", env, async () => assert.equal(await lockHere(), true));
  await as("linux", { ...env, DISPLAY: undefined }, async () => assert.equal(await lockHere(), false, "no display, nothing to lock"));
  await as("linux", { ...env, FRIDAY_APART_HELPER: "/nowhere/friday-apart" }, async () => assert.equal(await lockHere(), false));
  await as("linux", { ...env, FRIDAY_APART_HELPER: no }, async () => {
    assert.equal(await lockHere(), false);
    assert.throws(() => apart("/bin/echo", ["a"], () => true), /can't be applied on this computer \(ydotool's daemon is running.*nothing was started/);
    await writeFile(path.join(dir, "computer-use.json"), JSON.stringify({ on: false, locked: true }));
    const c = spawnCli("/bin/echo", ["a"], {});
    c.on("error", () => {});
    const code = await new Promise((r) => c.on("exit", r));
    assert.notEqual(code, 0, "a tool isn't started without it");
    // Still shown, or it couldn't be turned off.
    assert.equal((await computerStatus()).locked, true);
    await rm(path.join(dir, "computer-use.json"));
    assert.equal((await computerStatus()).locked, null);
  });
});

test("Windows: offered where the helper has just seen it work; as administrator it says so, and nothing starts", { skip: process.platform === "win32" }, async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "friday-apart-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const env = { FRIDAY_STATE_DIR: dir, FRIDAY_APART_HELPER: await script(dir, "yes", "exit 0") };
  await as("win32", env, async () => {
    assert.equal(await lockHere(), true);
    const how = apart("/bin/echo", ["a b"], () => true);
    assert.deepEqual(how, { command: path.join(dir, "bin", "friday-apart.exe"), args: ["/bin/echo", "a b"] });
    // A line for cmd.exe is written as Node writes it.
    await writeFile(path.join(dir, "computer-use.json"), JSON.stringify({ on: false, locked: true }));
    const line = apartSpawn("npm", ["run", "dev"], { shell: true });
    assert.deepEqual([line.args.slice(1), line.opts.shell], [["/d", "/s", "/c", '"npm run dev"'], false]);
    await rm(path.join(dir, "computer-use.json"));
    assert.deepEqual(apartSpawn("npm", ["run", "dev"], { shell: true }), { command: "npm", args: ["run", "dev"], opts: { shell: true } });
  });
  await as("win32", { ...env, FRIDAY_APART_HELPER: await script(dir, "no", "echo admin; exit 125") }, async () => {
    assert.equal(await lockHere(), false);
    assert.throws(() => apart("/bin/echo", [], () => true), /started as administrator.*nothing was started/);
    assert.deepEqual(apart("/bin/echo", ["a"], () => false), { command: "/bin/echo", args: ["a"] });
  });
});

test("every reason a helper gives has its words", async () => {
  for (const f of ["apart/apart-linux.c", "apart/apart-windows.cs"]) {
    const src = await readFile(path.resolve(f), "utf8");
    for (const word of ["wsl", "device", "ydotool", "remote", "proxy", "memory", "kernel", "bus", "admin", "session"])
      if (src.includes(`"${word}"`)) assert.ok(!lockFailed(word, "linux").includes(`(${word})`), `${f}: ${word}`);
  }
  assert.match(lockFailed("probe 12", "win32"), /\(probe 12\)/);
  assert.equal(lockFailed("anything", "darwin"), LOCK_FAILED);
});

test("turned on or off, a kept tool is started anew at its next turn", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "friday-apart-"));
  const state = process.env.FRIDAY_STATE_DIR;
  process.env.FRIDAY_STATE_DIR = dir;
  t.after(async () => {
    if (state === undefined) delete process.env.FRIDAY_STATE_DIR;
    else process.env.FRIDAY_STATE_DIR = state;
    await rm(dir, { recursive: true, force: true });
  });
  const keys = () => [keyOf("claude", ["-p"]), keyOfAcp({ command: "codex", args: ["app-server"], opts: {} } as unknown as Parameters<typeof keyOfAcp>[0])];
  const off = keys();
  await writeFile(path.join(dir, "computer-use.json"), JSON.stringify({ on: false, locked: true }));
  const on = keys();
  assert.ok(on.every((k, i) => k !== off[i]));
  await writeFile(path.join(dir, "computer-use.json"), JSON.stringify({ on: false, locked: false }));
  assert.deepEqual(keys(), off);
});
