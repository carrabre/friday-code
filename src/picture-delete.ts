import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readdir, realpath, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { words } from "./shell-words.js";
import { shotsDir } from "./work-files.js";

/**
 * One picture in a session, deleted by its person from this computer (asked for 2026-12-24: a screenshot that caught something private
 * stayed in the transcript). The session's log only ever held its path (runner/tool-pictures.ts), so with the file gone the chat has
 * nothing to show. What a coding tool keeps in its own history is that tool's, and is said so where it is asked (client/picture-gone.tsx).
 */
export async function fileHash(file: string): Promise<string> {
  const h = createHash("sha256");
  for await (const part of createReadStream(file)) h.update(part as Buffer);
  return h.digest("hex");
}

const ENDS = /\.(?:png|jpe?g|gif|webp|svg|avif|mp4|mov|webm|m4v)(?![\w-]|\.\w)/gi;
/** Where a full path starts in a line: after nothing a path would go on from. A Windows one in a link may have its \ as %5C. */
const STARTS = /(?<![\w./\\~:-])(?:~?\/|[A-Za-z]:(?:[\\/]|%5[Cc]))/g;
/** Every picture or video a log names, latest first: whole strings, a command's words, and in a line of text each path that could end there (spaces and all). */
function namedFiles(bodies: readonly string[], roots: readonly string[], most: number): Set<string> {
  const out = new Set<string>();
  const add = (p: string) => {
    if (out.size >= most || p.length > 1000 || p.includes("\0")) return;
    const full = p.startsWith("~/") ? path.join(homedir(), p.slice(2)) : p;
    // Never a network folder: asking after it would sign in to it.
    if (/^[\\/]{2}/.test(full)) return;
    if (path.isAbsolute(full)) out.add(path.normalize(full));
    else for (const r of roots) out.add(path.resolve(r, full));
    if (/%[0-9a-f]{2}/i.test(p))
      try {
        const plain = decodeURIComponent(p);
        if (plain !== p) add(plain);
      } catch {}
  };
  const text = (s: string) => {
    if (s.search(ENDS) < 0) return;
    for (const line of s.split("\n")) {
      const ends = [...line.matchAll(ENDS)].slice(-200).map((m) => m.index + m[0].length);
      if (!ends.length) continue;
      if (ends.at(-1) === line.length) add(line);
      for (const w of line.length < 20_000 ? words(line) : []) if (w.length < 1000 && w.search(ENDS) >= 0) add(w);
      const starts = [...line.matchAll(STARTS)].map((m) => m.index);
      let n = 0;
      for (const end of ends) {
        while (n < starts.length && starts[n]! < end) n++;
        for (const at of starts.slice(Math.max(0, n - 6), n)) if (end - at < 1000) add(line.slice(at, end));
      }
    }
  };
  const walk = (v: unknown): void => {
    if (typeof v === "string") text(v);
    else if (v && typeof v === "object") for (const x of Object.values(v)) walk(x);
  };
  for (let i = bodies.length - 1; i >= 0 && out.size < most; i--) {
    if (bodies[i]!.search(ENDS) < 0) continue;
    try {
      walk(JSON.parse(bodies[i]!));
    } catch {}
  }
  return out;
}

/**
 * Deletes `file`, only while it holds the bytes the person was shown (`shown`, their hash; else null and nothing goes), and Friday's own
 * copy of the same picture. `left`: files the session's log names that hold the same picture and are still there (the one a command
 * saved before the agent read it): told to the person, never deleted unasked. `gone`: what was deleted, by full path.
 */
export async function deletePicture(file: string, shown: string, bodies: readonly string[], roots: readonly string[]): Promise<{ left: string[]; gone: string[] } | null> {
  const { size } = await stat(file);
  if ((await fileHash(file)) !== shown) return null;
  await rm(file);
  const gone = [file];
  const shots = await realpath(shotsDir()).catch(() => shotsDir());
  for (const name of await readdir(shots).catch(() => [] as string[]))
    if (name.startsWith(`tool-${shown.slice(0, 20)}.`)) {
      await rm(path.join(shots, name), { force: true });
      gone.push(path.join(shots, name));
    }
  const left = new Set<string>();
  for (const p of namedFiles(bodies, roots, 5000)) {
    const s = await stat(p).catch(() => null);
    if (!s?.isFile() || s.size !== size) continue;
    if ((await fileHash(p).catch(() => "")) === shown) left.add(await realpath(p).catch(() => p));
  }
  return { left: [...left], gone };
}

/** The copy of an attached file the runner on this computer made for the coding tool to open (runner.ts download). */
export async function dropHandedFile(sid: string, id: string): Promise<void> {
  const dir = path.join(tmpdir(), `friday-${sid}`);
  for (const name of await readdir(dir).catch(() => [] as string[])) if (name.startsWith(`${id}-`)) await rm(path.join(dir, name), { force: true });
}
