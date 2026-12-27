/** Which version of a coding tool is installed: what decides whether it takes Friday's Stop hook, and how OpenCode is held to a mode. */
import { execFile } from "node:child_process";
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { childEnv, launcher } from "./adapters.js";
import { openCodeHeard } from "./opencode-mode.js";
import { versionIn } from "./tool-updates.js";

/** Where a tool says its version in the path it is installed at (its folder, its npm package), and what to ask it with otherwise. */
export interface VersionAt {
  folder: RegExp;
  pkg: RegExp;
  env?: Record<string, string>;
}

/** What each program answered, for as long as its file is the same one (its path and when it changed). */
const versions = new Map<string, { file: string; said: Promise<string | null> }>();
/**
 * Which version this is: read from where it is installed when that says it, else asked of the program itself, once for as long as it is
 * the same file. One that didn't say may a minute later. `cwd`: the folder it is asked in, the session's: a version manager answers by folder.
 */
export async function toolVersion(bin: string, at: VersionAt, cwd?: string): Promise<string | null> {
  const real = await realpath(bin).catch(() => bin);
  const named = at.folder.exec(real)?.[1];
  if (named) return named;
  const pkg = at.pkg.exec(real)?.[1];
  if (pkg) {
    const v = await readFile(path.join(pkg, "package.json"), "utf8").then((t) => versionIn(String((JSON.parse(t) as { version?: unknown }).version ?? "")), () => null);
    if (v) return v;
  }
  const file = `${real}|${await stat(real).then((s) => s.mtimeMs, () => 0)}`;
  const kept = versions.get(bin);
  if (kept?.file === file) return kept.said;
  const said = askVersion(bin, at, cwd).catch(() => null);
  versions.set(bin, { file, said });
  void said.then((v) => v ?? setTimeout(() => versions.get(bin)?.said === said && versions.delete(bin), 60_000).unref());
  return said;
}

async function askVersion(bin: string, at: VersionAt, cwd?: string): Promise<string | null> {
  const how = await launcher(bin);
  return new Promise((resolve) => {
    const p = execFile(how.command, [...how.prefix, "--version"], { timeout: 4000, ...(cwd ? { cwd } : {}), env: { ...childEnv(), ...how.env, ...at.env }, windowsHide: true, shell: process.platform === "win32" && /\.(cmd|bat)$/i.test(how.command) }, (err, out) => resolve(err ? null : versionIn(String(out))));
    p.stdin?.on("error", () => {}).end();
  });
}

const OPENCODE: VersionAt = { folder: /[\\/]opencode[\\/](\d+\.\d+\.\d+)(?:[\\/]|$)/, pkg: /^(.*[\\/](?:opencode-ai|@opencode[\\/]cli))[\\/]/ };
/**
 * OpenCode's version, which says how it is held to Manual and Plan (opencode-mode.ts). One that has since said it is another (updated
 * a moment ago) is looked up again. With no `bin` (in a sandbox, where the program is the image's) it is what the last one said.
 */
export async function openCodeVersion(bin: string | undefined): Promise<string | null> {
  const heard = openCodeHeard();
  if (!bin) return heard;
  const v = await toolVersion(bin, OPENCODE);
  if (!heard || heard === v) return v ?? heard;
  versions.delete(bin);
  return (await toolVersion(bin, OPENCODE)) ?? heard;
}
