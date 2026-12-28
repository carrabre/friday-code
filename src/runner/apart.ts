import { execFile, execFileSync, spawn, type ChildProcess, type ChildProcessByStdio, type SpawnOptions } from "node:child_process";
import type { Readable } from "node:stream";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WINDOWS_HELPER, windowsApart } from "./apart-windows.js";
import { screenLockedNow } from "./screen-setting.js";

/**
 * "Lock the screen" (Settings › Agents › Permissions): what agents run is started by a small program of Friday's that leaves it no way
 * to the person's screen, mouse and keyboard (asked for 2026-12-24: "Let agents use the screen" off, and agents still drove the Mac with
 * AppleScript, CoreGraphics and screencapture; 2026-12-25: "fix sandbox stuff for windows and Linux too"). Each system has its own:
 *   Mac      apart/apart.c          macOS doesn't count the tool as Friday (below)
 *   Linux    apart/apart-linux.c    every connection it makes is made for it, and none to the display or what speaks for it
 *   Windows  apart/apart-windows.cs a desktop of its own, without the person's sign-in id (apart-windows.ts writes its command line)
 *
 * On a Mac: macOS asks who is responsible for a program, not which program it is: what Friday starts has the Screen Recording and
 * Accessibility the person gave Friday. apart/apart.c gives that up before it starts the tool (responsibility_spawnattrs_setdisclaim,
 * which debuggers, browsers and terminals use for what they start; Apple doesn't document it). The tool then answers for itself:
 * macOS has given it neither, whatever it runs and however it hides it. The check on commands (screen-commands.ts) is one on words.
 *
 * The helper has to be OUTSIDE the app. Inside it macOS takes it for the app, and it kept Friday's Screen Recording while losing its
 * Accessibility (measured 2026-12-25, macOS 27.3); a copy in Friday's own folder has neither. The copy keeps its signature, so what
 * the person allows it stays allowed after Friday updates.
 *
 * Its own switch, off until turned on, because every other permission of Friday's goes too: macOS asks once for each of Desktop,
 * Documents and the like. It asks as the switch is turned on (askFolders), with the person there, not at an agent's first file at night.
 *
 * On and not possible, nothing is started: a lock that quietly wasn't one would be worse than none.
 */
const OS = { darwin: { dir: "mac", file: "friday-apart", name: "Friday agents" }, linux: { dir: "linux", file: "friday-apart", name: "friday-apart" }, win32: { dir: "win", file: WINDOWS_HELPER, name: WINDOWS_HELPER } };
const here = () => OS[process.platform as keyof typeof OS] as (typeof OS)["darwin"] | undefined;
const TURN_OFF = 'Turn off "Lock the screen" in Settings › Agents';
export const LOCK_FAILED = `The screen lock is on, but macOS couldn't apply it, so nothing was started. ${TURN_OFF}, or reinstall Friday.`;
/** What the Linux and Windows helpers' --check says, in a word, when it can't be done here (docs/screen-access.md has them too). */
const WHY: Record<string, string> = {
  wsl: "in WSL, Windows' own programs can be started past it",
  device: "your account may open the keyboard and mouse devices themselves",
  ydotool: "ydotool's daemon is running, and types for any program",
  remote: "the display takes connections over the network",
  proxy: "it needs xdg-dbus-proxy, which isn't installed",
  bus: "saved sign-ins couldn't be reached from inside it",
  memory: "this system lets programs read each other's memory",
  kernel: "this version of Linux is too old for it",
  admin: "Friday was started as administrator",
  session: "Friday isn't running on your desktop",
};
export const lockFailed = (why = "", platform: string = process.platform): string => {
  if (platform === "darwin") return LOCK_FAILED;
  const word = why.trim().split(/\s/)[0]!;
  return `The screen lock is on, but it can't be applied on this computer (${WHY[word] ?? (why.trim() || "its program is missing")}), so nothing was started. ${TURN_OFF}.`;
};

/** Resources/hear in the app (scripts/hear-bundle.mts builds it there), else a build beside the source. */
function findHelper(): string | null {
  if (process.env.FRIDAY_APART_HELPER) return process.env.FRIDAY_APART_HELPER;
  const os = here();
  if (!os) return null;
  const src = path.dirname(fileURLToPath(import.meta.url));
  const res = (process as { resourcesPath?: string }).resourcesPath;
  const built = path.join("build", "hear", `${os.dir}-${process.arch}`, os.file);
  return [res && path.join(res, "hear", os.file), path.join(src, "..", "..", built), path.join(src, "..", built)].find((f): f is string => !!f && existsSync(f)) ?? null;
}

/**
 * The helper copied out of the app, under the name macOS shows when it asks for a folder; made again when Friday's own changed. On Linux
 * an app image is gone once Friday quits, and what an agent left running needs the helper still; on Windows an update couldn't replace
 * one in use.
 */
function outside(from: string): string {
  const dir = path.join(process.env.FRIDAY_STATE_DIR || path.join(homedir(), ".friday"), "bin");
  const to = path.join(dir, here()!.name);
  if (existsSync(to) && readFileSync(to).equals(readFileSync(from))) return to;
  mkdirSync(dir, { recursive: true });
  // Beside it, then over it: a tool being started meanwhile has the old one or the new one, never half of one.
  const next = `${to}.${process.pid}`;
  copyFileSync(from, next);
  chmodSync(next, 0o755);
  renameSync(next, to);
  return to;
}

let checked: { helper: string | null; why: string; at: number } | null = null;
let looking: Promise<void> | null = null;

/** The copy to check, or why there is none. */
function mine(): { helper: string | null; why: string } {
  try {
    const own = findHelper();
    const helper = own && outside(own);
    return helper && !/\.app\//.test(helper) ? { helper, why: "" } : { helper: null, why: "" };
  } catch (e) {
    return { helper: null, why: (e as Error).message };
  }
}

/**
 * Whether the lock is offered here. On a Mac, where the helper is in the app: nothing is copied or started to know. Elsewhere, where the
 * helper has just seen it work on this computer (--check), which it does beside everything else Friday is doing; no is looked at again
 * after a minute, since what stood in the way may be gone. A Linux without a display has nothing to lock.
 */
export async function lockHere(): Promise<boolean> {
  if (process.platform === "darwin") return findHelper() !== null;
  if (process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return false;
  if (checked && (checked.helper ? existsSync(checked.helper) : Date.now() - checked.at < 60_000)) return !!checked.helper;
  looking ??= (async () => {
    const { helper, why } = mine();
    const said = helper && (await new Promise<string>((done) => execFile(helper, ["--check"], { timeout: 15_000, windowsHide: true }, (e, out) => done(e ? out.trim() || e.message : "ok"))));
    checked = { helper: said === "ok" ? helper : null, why: said || why, at: Date.now() };
  })().finally(() => (looking = null));
  await looking;
  return !!checked?.helper;
}

/** The helper, when it is here, outside any app, and says the system lets it do this. Looked at once while it works. */
export function apartHelper(): string | null {
  if (checked?.helper && existsSync(checked.helper)) return checked.helper;
  let { helper, why } = mine();
  try {
    if (helper) execFileSync(helper, ["--check"], { stdio: ["ignore", "pipe", "ignore"], timeout: 10_000, windowsHide: true });
  } catch (e) {
    helper = null;
    why = String((e as { stdout?: Buffer }).stdout ?? "").trim() || (e as Error).message;
  }
  checked = { helper, why, at: Date.now() };
  return helper;
}
/** Tests: look again. */
export const forgetApart = (): void => void (checked = null);

/**
 * How to start what an agent runs: apart from Friday while the lock is on, else exactly as asked. Throws when it is on and can't be
 * applied. A program named by a path that isn't there is left as it is, so it fails as it always did.
 */
export function apart(command: string, args: string[], locked: () => boolean = screenLockedNow): { command: string; args: string[] } {
  if (!here() || !locked() || (path.isAbsolute(command) && !existsSync(command))) return { command, args };
  const helper = apartHelper();
  if (!helper) throw new Error(lockFailed(checked?.why));
  return { command: helper, args: [command, ...args] };
}
/** The same for a `spawn`, whose options say on Windows how the line is written. */
export function apartSpawn<T extends SpawnOptions>(command: string, args: string[], opts: T): { command: string; args: string[]; opts: T } {
  const how = apart(command, args);
  return process.platform === "win32" && how.args !== args ? windowsApart(how.command, command, args, opts) : { ...how, opts };
}

/** `spawn` for a project's own commands (its checks, scripts and dev servers): an agent can have written them. */
export function spawnApart(command: string, args: string[], opts: SpawnOptions & { stdio?: "ignore" }): ChildProcess;
export function spawnApart(command: string, args: string[], opts: SpawnOptions): ChildProcessByStdio<null, Readable, Readable>;
export function spawnApart(command: string, args: string[], opts: SpawnOptions): ChildProcess {
  const how = apartSpawn(command, args, opts);
  return spawn(how.command, how.args, how.opts);
}

/** The folders macOS guards that projects are usually in. */
const ASKED = ["Desktop", "Documents", "Downloads"];
/** Has macOS ask for them now, one after the other. `ls` answers once the person has; an answer already given is given again without asking. */
export async function askFolders(home = homedir()): Promise<void> {
  if (process.platform !== "darwin") return;
  const helper = apartHelper();
  if (!helper) return;
  for (const f of ASKED) await new Promise<void>((done) => execFile(helper, ["/bin/ls", path.join(home, f)], { timeout: 10 * 60_000, maxBuffer: 32 << 20 }, () => done()));
}
