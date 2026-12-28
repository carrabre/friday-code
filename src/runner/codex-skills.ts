import { spawn } from "node:child_process";
import type { ToolCommand } from "../types.js";

/**
 * The skills Codex itself would use in a folder, asked of its app-server (`skills/list`): those in nested and linked folders,
 * `.agents/skills`, the repository above the folder and its plugins, without the ones switched off in its config. Reading two
 * folders ourselves found 19 of one person's 139 (issue 75). In a process of its own, started, asked once and stopped, so a turn
 * under way on the lane's kept one is never spoken over.
 *
 * Null when Codex couldn't say: too old for the question, or not there. The caller reads the folders instead (toolCommandsIn).
 */
export function codexSkills(launch: { command: string; prefix: string[] }, o: { cwd: string; env: NodeJS.ProcessEnv }, timeoutMs = 25_000): Promise<ToolCommand[] | null> {
  return new Promise((resolve) => {
    const child = spawn(launch.command, [...launch.prefix, "-c", "approval_policy=never", "-s", "read-only", "-a", "never", "app-server"], { cwd: o.cwd, env: o.env, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
    let settled = false;
    const done = (v: ToolCommand[] | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill();
      resolve(v);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    const send = (m: unknown) => child.stdin.write(`${JSON.stringify(m)}\n`);
    child.on("error", () => done(null));
    child.on("exit", () => done(null));
    child.stdin.on("error", () => done(null));
    child.stdout.setEncoding("utf8");
    let buf = "";
    child.stdout.on("data", (d: string) => {
      buf += d;
      for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        let m: { id?: number; method?: string; result?: unknown };
        try {
          m = JSON.parse(line);
        } catch {
          continue;
        }
        if (m.method) continue;
        if (m.id === 0) {
          if (!m.result) return done(null);
          send({ method: "initialized" });
          send({ method: "skills/list", id: 1, params: { cwds: [o.cwd] } });
        } else if (m.id === 1) done(skillsFrom(m.result));
      }
    });
    send({ method: "initialize", id: 0, params: { clientInfo: { name: "friday", version: "1" } } });
  });
}

type Listed = { name?: unknown; description?: unknown; enabled?: unknown; scope?: unknown; interface?: { shortDescription?: unknown } | null };

/**
 * Codex's answer, as the menu's rows: the skills that are on and aren't Codex's own, one row a name (each would write the same
 * `$name`), the first it lists. Null for an answer that isn't a list, or one with only errors in it.
 */
export function skillsFrom(result: unknown): ToolCommand[] | null {
  const data = (result as { data?: { skills?: Listed[]; errors?: unknown[] }[] } | null)?.data;
  if (!Array.isArray(data)) return null;
  const listed = data.flatMap((d) => (Array.isArray(d.skills) ? d.skills : []));
  if (!listed.length && data.some((d) => d.errors?.length)) return null;
  const seen = new Set<string>();
  return listed.flatMap((s) => {
    if (typeof s.name !== "string" || !s.name || s.enabled === false || s.scope === "system" || seen.has(s.name)) return [];
    seen.add(s.name);
    const short = s.interface?.shortDescription;
    return [{ name: s.name, description: typeof short === "string" && short ? short : typeof s.description === "string" ? s.description : "", insert: `$${s.name} ` }];
  });
}
