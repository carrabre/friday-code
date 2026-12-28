import { limitHit, signedOut } from "./limit-reset.js";
import type { ToolWindow } from "./routing.js";
import { fallbacksOf, type Fallback } from "./teammate-backups.js";
import { ENGINE_NAMES, MAIN_LANE, type EngineTool, type SessionEvent } from "./types.js";
import type { Teammate } from "./teammates.js";

/**
 * What a crew mate does when its coding tool has no more to give: the plan's allowance is spent, the plan is at the percent the
 * person said to stop at (team-budget.ts planPct), or the tool isn't signed in.
 *
 * "Stop at 90%" is about that tool alone. The work carries on with a fallback, waits for the person's yes, or waits for the reset,
 * whichever the person picked (Teammate.onLimit); holding all of its work is Pause, a choice of its own.
 *
 * Pure, and no Node in here: the page and the phone read the same rules.
 */

/** What it does then: go to its fallback, ask the person first, or wait for the reset. */
export type AtLimit = "move" | "ask" | "wait";
/** Why it can't go on where it is. */
export type LimitWhy = "limit" | "mark" | "signedOut";

type Mate = Pick<Teammate, "tool" | "backup" | "backups" | "switched" | "onLimit">;

export const AT_LIMITS: readonly AtLimit[] = ["move", "ask", "wait"];
/** The choice as the page sent it; anything else is no choice. */
export const cleanAtLimit = (v: unknown): AtLimit | undefined => (AT_LIMITS.includes(v as AtLimit) ? (v as AtLimit) : undefined);

/** Whether the person picked a fallback for it, rather than it having the usual other tool. */
export const pickedFallback = (t: Pick<Teammate, "backup" | "backups">): boolean => !!t.backups?.length || !!t.backup;

/**
 * What it does at a limit. Never said: out of usage it moves, as it always has; at the person's own mark it moves when they picked
 * a fallback for it, and else waits, since a stop they set themselves shouldn't start spending on a tool they never named.
 */
export function atLimit(t: Mate, why: LimitWhy): AtLimit {
  if (t.onLimit) return t.onLimit;
  return why === "mark" && !pickedFallback(t) ? "wait" : "move";
}

/** How a tool stands on the computer now: signed in, how full its plan is, and whether it is paid for by use. */
export interface ToolLook {
  /** Null when the computer couldn't say, which is tried as before. */
  ready: boolean | null;
  windows: readonly ToolWindow[];
  /** On an API key, paid for by use, rather than a plan. Absent when nobody could say. */
  metered?: boolean;
}

/** One model's own week, or extra usage: full, the rest of the plan still runs. */
export const PART = /overage|credits|^seven_day_.+/;
/** Extra usage is money, not the plan: the percent a person stops the plan at says nothing about it. */
const MONEY = /overage|credits/;

/** The window that stops a tool: at the person's mark when there is one, or spent. The one that starts over last. Null: it has room. */
export function fullOf(windows: readonly ToolWindow[], mark: number | undefined, now = Date.now()): { used: number; resetsAt: number | null } | null {
  const over = windows
    .filter((w) => w.usedPercent !== null && (!w.resetsAt || w.resetsAt * 1000 > now) && ((mark !== undefined && w.usedPercent >= mark && !MONEY.test(w.kind)) || (w.usedPercent >= 100 && !PART.test(w.kind))))
    .sort((a, b) => (b.resetsAt ?? Infinity) - (a.resetsAt ?? Infinity))[0];
  return over ? { used: Math.round(over.usedPercent!), resetsAt: over.resetsAt ? over.resetsAt * 1000 : null } : null;
}

/**
 * The fallbacks it may go to now, best first: those after the one it is on, then the earlier ones known to have room again. Never
 * one that isn't signed in, one at the mark or spent itself, or, unless the person picked it, one paid for by use or that nobody
 * can say is on a plan (a computer slow to answer, 2026-12-25).
 */
export function openFallbacks(t: Mate, look: (tool: EngineTool) => ToolLook | undefined, mark: number | undefined, now = Date.now()): Fallback[] {
  const all = fallbacksOf(t);
  const at = t.switched ? all.findIndex((f) => f.tool === t.tool) : -1;
  const open = (f: Fallback) => {
    const l = look(f.tool);
    if (l?.ready === false || (l?.metered !== false && !pickedFallback(t))) return false;
    return !l || !fullOf(l.windows, mark, now);
  };
  const seen = (f: Fallback) => !!look(f.tool)?.windows.some((w) => w.usedPercent !== null);
  return [...all.slice(at + 1).filter(open), ...all.slice(0, Math.max(at, 0)).filter((f) => seen(f) && open(f))];
}

const on = (e: SessionEvent, lane: string) => (e.lane ?? MAIN_LANE) === lane;

/** The tool the turn that ended at `endSeq` ran on: another lane may have moved the mate, and this lane with it, since. */
export function ranOn(events: readonly SessionEvent[], lane: string, endSeq: number): EngineTool | undefined {
  const e = events.findLast((x) => x.seq < endSeq && on(x, lane) && x.body.type === "engine.attached");
  return e?.body.type === "engine.attached" ? (e.body.engine.tool ?? undefined) : undefined;
}

/** Whether the lane went on after `seq` already: moved to another tool and told so, or a turn started. */
export const carriedSince = (events: readonly SessionEvent[], lane: string, seq: number): boolean =>
  events.some((e) => e.seq > seq && ((e.body.type === "teammate.switched" && e.body.lane === lane) || (e.body.type === "run.started" && on(e, lane))));

/**
 * The line that says a lane moved, with nothing said to its agent since: Friday closed, or failed, between the two. Its chat says it
 * is on the new tool, and the agent never heard.
 */
export function untold(events: readonly SessionEvent[], lane: string, seq: number): Extract<SessionEvent["body"], { type: "teammate.switched" }> | null {
  const line = events.findLast((e) => e.seq > seq && e.body.type === "teammate.switched" && e.body.lane === lane && !e.body.quiet);
  if (line?.body.type !== "teammate.switched" || events.some((e) => e.seq > line.seq && on(e, lane) && (e.body.type === "run.started" || e.body.type === "instruction"))) return null;
  return line.body;
}

/** Whether a person called off what would carry the lane on after `seq`: it stays off. */
export const calledOff = (events: readonly SessionEvent[], lane: string, seq: number): boolean =>
  events.some((e) => e.seq > seq && on(e, lane) && e.body.type === "resume.cancelled" && e.actor.kind === "human");

/** What Friday tells an agent whose tool takes its sign-in again. */
export const signedInText = (tool: EngineTool) => `[Friday] ${ENGINE_NAMES[tool]} is signed in again. Carry on where you left off; don't start over.`;

/**
 * What the lane tried since a turn of its last went through or the person last wrote: the tools that turned it away as not signed
 * in, and whether `tool` was tried again for that. A tool can say it is signed in while its provider takes no turn of it, and each
 * minute's look started one more (2026-12-25: 12 in 24 minutes).
 */
export function turnedAway(events: readonly SessionEvent[], lane: string, tool: EngineTool): { by: Set<EngineTool>; retried: boolean } {
  const by = new Set<EngineTool>();
  let retried = false;
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (!on(e, lane)) continue;
    const b = e.body;
    if (b.type === "instruction") {
      if (e.actor.kind === "human") break;
      if (e.actor.id === "friday" && b.text.startsWith(signedInText(tool))) retried = true;
    } else if (b.type === "run.ended") {
      if (b.outcome === "done") break;
      const ran = b.outcome === "error" && signedOut(b.error) ? ranOn(events, lane, e.seq) : undefined;
      if (ran) by.add(ran);
    }
  }
  return { by, retried };
}

/** The model it was asked for isn't one this tool has (any more): the tool's own default is tried instead. */
export const badModel = (error: string | undefined): boolean =>
  !!error && /\bmodel\b[^\n]{0,120}\b(?:not (?:found|supported|available|exist)|does(?:n'?t| not) exist|is(?:n'?t| not) (?:supported|available|valid)|unknown|invalid|no access)|(?:unknown|invalid|unsupported) model|model_not_found|(?:do(?:es)?(?:n'?t| not)) have access to (?:the |this )?model|issue with the selected model/i.test(error);

/** How long after a stop the minute's sweep leaves it to what follows a run's end, and how old a stop it still picks up. */
export const STRANDED_AFTER_MS = 60_000;
export const STRANDED_UNTIL_MS = 24 * 3_600_000;

/**
 * A lane that stopped on a limit or a missing sign-in with nothing set to carry it on: no turn, message, resume, move or hand-on
 * since. It is what a restart between a move and its start leaves behind, or a move that didn't take. `end` is that stop. `moved`: its
 * mate is on another tool now, so a resume set for the old one's reset isn't waited for. `soon`: without the minute's grace.
 */
export function strandedAt(events: readonly SessionEvent[], lane: string, now = Date.now(), o: { moved?: boolean; soon?: boolean } = {}): { end: SessionEvent; why: "limit" | "signedOut" } | null {
  const end = events.findLast((e) => on(e, lane) && (e.body.type === "run.ended" || e.body.type === "run.started"));
  if (end?.body.type !== "run.ended" || end.body.outcome !== "error" || end.body.cut) return null;
  if ((!o.soon && now - end.ts < STRANDED_AFTER_MS) || now - end.ts > STRANDED_UNTIL_MS) return null;
  const why = signedOut(end.body.error) ? "signedOut" : limitHit(end.body.error, end.ts) ? "limit" : null;
  if (!why) return null;
  // The person called it off: it stays off. An ask about it waits for the answer; answered or taken away, it doesn't.
  if (calledOff(events, lane, end.seq)) return null;
  let asked = false;
  for (const e of events) {
    if (e.seq <= end.seq) continue;
    const b = e.body;
    if (b.type === "instruction" && (on(e, lane) || b.mesh?.carriedFrom === lane || b.handoff?.fromLane === lane)) return null;
    if (on(e, lane) && b.type === "instructions.requeued") return null;
    if (!o.moved && on(e, lane) && (b.type === "resume.scheduled" || b.type === "resume.cancelled")) return null;
    if (b.type === "teammate.switchask" && b.lane === lane) asked = true;
    if (b.type === "teammate.switchanswered" && b.lane === lane) asked = false;
  }
  if (asked && !o.moved) return null;
  // The board hands its own task on.
  const start = events.findLast((e) => e.seq < end.seq && on(e, lane) && e.body.type === "run.started");
  if (start && events.some((e) => e.seq > start.seq && e.seq < end.seq && on(e, lane) && e.body.type === "board.claimed")) return null;
  return { end, why };
}

/** The ask in a line: "Claude Code is at 91% of its plan. Carry on with Codex?" */
export function askLine(a: { from: EngineTool; to: EngineTool; why: LimitWhy; used?: number }): string {
  const from = ENGINE_NAMES[a.from];
  const what = a.why === "mark" ? `is at ${a.used ?? 0}% of its plan` : a.why === "signedOut" ? "isn't signed in" : "is out of usage";
  return `${from} ${what}. Carry on with ${ENGINE_NAMES[a.to]}?`;
}
