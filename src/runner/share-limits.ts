import type { ToolWindow } from "../routing.js";
import { DEFAULT_ACCOUNT } from "./accounts.js";
import type { Limits } from "./limits.js";

/**
 * What a lane's runner tells the server of its tool's limits (runner.ts shareLimits): the windows of the account it runs as, each
 * with how much is used and when it starts over. Without that time (until 2026-12-25) an agent held at the percent its person set
 * had nothing to wait for, and stayed held.
 *
 * `age`: how long ago the tool's provider said it, in ms, a length and not a time, as the server's clock isn't this computer's. A
 * lane says its last figures again after each turn, which is no word on a limit it has just run into (plan-readings.ts).
 */
export function limitsToSay(l: Pick<Limits, "claudeWindows" | "codexWindows" | "accounts">, tool: "claude" | "codex", account?: string, now = Date.now()): (ToolWindow & { age?: number })[] {
  const say = (kind: string | null, label: string | undefined, usedPercent: number | null, resetsAt: number | null, at?: number) => ({ kind: kind ?? "", ...(label ? { label } : {}), usedPercent, ...(resetsAt ? { resetsAt } : {}), ...(at ? { age: Math.max(0, now - at) } : {}) });
  // The account it runs as, when it isn't the tool's own sign-in: its windows are the ones its turns spend.
  const acct = account && account !== DEFAULT_ACCOUNT ? l.accounts?.[tool]?.find((a) => a.id === account) : undefined;
  if (acct) return acct.windows.map((w) => say(w.kind, w.label, w.usedPercent, w.resetsAt, w.at));
  if (tool === "claude") return l.claudeWindows.map((w) => say(w.kind, w.label, w.utilization === null ? null : w.utilization * 100, w.resetsAt, w.at));
  return (l.codexWindows ?? []).map((w) => say(w.kind, w.label, w.usedPercent, w.resetsAt, w.at));
}
