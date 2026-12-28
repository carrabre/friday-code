import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { screenTool, type ScreenUse } from "../screen-commands.js";

/** A script longer than this isn't read before it runs: no one writes one by hand, and the command waits for the read. */
const SCRIPT_MAX = 256 * 1024;

/** What a tool's call does with this computer's screen, script files read from the folder it runs in: `cwd`, or one the call names. Any doubt is null. */
export function screenUseIn(cwd: string, name: string, input: Record<string, unknown>): ScreenUse | null {
  const own = [input.workdir, input.cwd, input.working_dir].find((x) => typeof x === "string" && x) as string | undefined;
  const folder = own ? path.resolve(cwd, own) : cwd;
  const read = (file: string): string | null => {
    try {
      const f = path.resolve(folder, file.replace(/^~(?=[\\/])/, homedir()));
      const s = statSync(f);
      if (!s.isFile() || s.size > SCRIPT_MAX) return null;
      const text = readFileSync(f, "utf8");
      return text.includes("\0") ? null : text;
    } catch {
      return null;
    }
  };
  try {
    // Crush names a connector's tool with one line where others have two.
    return screenTool(name.replace(/^mcp_(?!_)([^_]+)_/, "mcp__$1__"), input, { read, ...(process.env.DISPLAY ? { display: process.env.DISPLAY } : {}) });
  } catch {
    return null;
  }
}
