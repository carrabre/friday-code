/**
 * A coding tool that asks nobody before a command (Claude Code at Full access; Codex on Windows and Linux) asks this runner through its
 * own PreToolUse hook whether the command sees this computer's screen or uses its mouse and keyboard past Friday's tool
 * (screen-commands.ts). Nearly every answer is empty, in a few milliseconds, and the command runs as it would have.
 *
 * Asked as the Stop hook asks (stop-hook.ts): on 127.0.0.1, with a key of the lane's own that is on no command line. While the person
 * is being asked the command waits, up to a little under the hook's own limit: past that the tool would run it.
 */
import { randomBytes } from "node:crypto";
import type http from "node:http";

export const SCREEN_HOOK_PATH = "/hook/screen";
/** How long the tool waits for an answer, in seconds, and how long this runner takes at most. */
export const SCREEN_HOOK_S = 600;
export const SCREEN_ASK_MS = 570_000;
const HEADER = "x-friday-hook";
const MAX_BODY = 8 * 1024 * 1024;
/** Claude Code's and Codex's names for a command, and any connector but Friday's own and the browser's. */
export const SCREEN_MATCHER = "Bash|PowerShell|Monitor|mcp__(?!friday__|claude-in-chrome__).*";

/** Why a tool's call may not run, for the tool to read; null when it may. `cwd`: the folder the tool says it is in now. */
export type ScreenAsk = (name: string, input: Record<string, unknown>, signal: AbortSignal, cwd?: string) => Promise<string | null>;
const lanes = new Map<string, ScreenAsk>();

export interface ScreenHook {
  /** Claude Code's `hooks`. */
  hooks: Record<string, unknown>;
  /** Where the script asks for a tool that runs a command (hook-script.ts). */
  at: { url: string; headers: Record<string, string>; wait: number };
  close(): void;
}

export function openScreenHook(origin: string, ask: ScreenAsk): ScreenHook {
  const key = randomBytes(24).toString("base64url");
  lanes.set(key, ask);
  const at = { url: `${origin}${SCREEN_HOOK_PATH}`, headers: { [HEADER]: key } };
  return {
    hooks: { PreToolUse: [{ matcher: SCREEN_MATCHER, hooks: [{ type: "http", ...at, timeout: SCREEN_HOOK_S }] }] },
    at: { ...at, wait: (SCREEN_HOOK_S - 10) * 1000 },
    close: () => void lanes.delete(key),
  };
}

/** One PreToolUse event answered: a refusal with its reason, or nothing. Never an error the tool could trip over. */
export async function answerScreen(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const key = req.headers[HEADER];
  const ask = typeof key === "string" ? lanes.get(key) : undefined;
  if (!ask || req.method !== "POST") return void res.writeHead(404).end();
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) return void res.writeHead(413).end();
    parts.push(chunk as Buffer);
  }
  const over = new AbortController();
  // The tool stopped waiting (the person's Stop ended it).
  res.on("close", () => over.abort());
  let why: string | null = null;
  let cursor = false;
  try {
    const e = JSON.parse(Buffer.concat(parts).toString("utf8")) as Record<string, unknown>;
    const input = e.tool_input && typeof e.tool_input === "object" ? (e.tool_input as Record<string, unknown>) : {};
    // Cursor's own hook, which has its own words for the answer too.
    if (e.hook_event_name === "beforeShellExecution") {
      cursor = true;
      why = await ask("Bash", { command: e.command }, over.signal, typeof e.cwd === "string" && e.cwd ? e.cwd : undefined);
      // An older Crush says only `event`.
    } else if ((e.hook_event_name ?? e.event) === "PreToolUse" && typeof e.tool_name === "string") why = await ask(e.tool_name, input, over.signal, typeof e.cwd === "string" && e.cwd ? e.cwd : undefined);
  } catch {
    // Not an event this can read: the tool goes on as it would without the hook.
  }
  if (res.destroyed) return;
  const no = cursor ? { permission: "deny", user_message: why, agent_message: why } : { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: why } };
  res.writeHead(200, { "content-type": "application/json" }).end(why ? JSON.stringify(no) : "");
}
