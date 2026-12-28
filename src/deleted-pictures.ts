import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type { Redis } from "ioredis";
import { inside, networkPath, shotsDir } from "./work-files.js";

/**
 * The pictures the person deleted from this computer (picture-delete.ts), by their full paths, so a chat, viewer or panel that names
 * one says it was deleted, for good, rather than that it may still be on its way ("Not on this computer… Try again"). Kept with
 * Friday's own data, so a reload or a restart doesn't forget it. A file made again at that path is shown, and comes off.
 */

/** Past this many, the oldest are let go. */
const MOST = 2000;

/** One spelling a file: "/" between folders, and Windows' names whatever their case. */
const spelled = (p: string) => (process.platform === "win32" ? p.replace(/\\/g, "/").toLowerCase() : p);
/** Where a file that is gone was: its nearest folder still there with links followed, and the rest as written. */
async function realOf(p: string): Promise<string> {
  const up = path.dirname(p);
  return (await realpath(p).catch(() => null)) ?? (up === p ? p : path.join(await realOf(up), path.basename(p)));
}

export class DeletedPictures {
  constructor(
    private kv: Pick<Redis, "zadd" | "zrem" | "zrange">,
    private key: string,
  ) {}

  async add(files: readonly string[], now = Date.now()): Promise<void> {
    for (const f of files) await this.kv.zadd(this.key, now, spelled(f));
    const all = await this.kv.zrange(this.key, 0, "-1");
    if (all.length > MOST) await this.kv.zrem(this.key, ...all.slice(0, all.length - MOST));
  }

  /** `file` is there again. */
  async back(file: string): Promise<void> {
    await this.kv.zrem(this.key, spelled(file));
  }

  /**
   * Whether the picture an address names, which nothing is found at now, was deleted: `abs` in full, or else `rel` in one of the session's
   * folders, by its name alone further in as well, as it was found (work-files.ts findWork). Only what the session could show.
   */
  async had(said: { abs?: string; rel?: string }, roots: readonly string[], named: (p: string) => boolean | Promise<boolean>): Promise<boolean> {
    const gone = new Set(await this.kv.zrange(this.key, 0, "-1"));
    if (!gone.size) return false;
    const bases = await Promise.all([...roots, shotsDir()].filter((r) => !networkPath(r)).map(realOf));
    if (said.abs) {
      const abs = /^~(?:[\\/]|$)/.test(said.abs) ? path.join(homedir(), said.abs.slice(1)) : said.abs;
      const at = path.isAbsolute(abs) && !networkPath(abs) && !abs.includes("\0") ? await realOf(path.normalize(abs)) : "";
      if (at && gone.has(spelled(at)) && (bases.some((b) => inside(b, at)) || (await named(said.abs)))) return true;
    }
    if (!said.rel || said.rel.includes("\0")) return false;
    const end = `/${spelled(path.normalize(said.rel)).replace(/^\.?\//, "")}`;
    return [...gone].some((g) => g.endsWith(end) && bases.slice(0, -1).some((b) => g.startsWith(`${spelled(b).replace(/\/$/, "")}/`)));
  }
}
