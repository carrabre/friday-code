import { PART } from "./crew-limits.js";
import { limitHit, planLimitHit } from "./limit-reset.js";
import type { ToolWindow } from "./routing.js";
import type { SessionStore } from "./session/store.js";
import type { EngineTool } from "./types.js";

/**
 * What each sign-in's plan stood at when a coding tool last said, whichever of its lanes said it.
 *
 * Six mates in six rooms spend one plan. Read from each mate's own lanes only (2026-12-25), one that had said nothing for an hour
 * started a turn on a plan another had just been told was spent, and one held at its mark went on reading its own old figure for good.
 * Kept in memory: a tool says its limits as it attaches, so a restart knows them again at once.
 */

/** How long a figure with no reset time counts, unread again: then the tool is tried rather than waited on for good. */
export const READING_GOOD_MS = 60 * 60_000;
/** How often a held mate's plan is read again, at most: as often as a lane says it by itself. */
export const LOOK_AGAIN_MS = 5 * 60_000;

/** Whose plan: the tool, whose it is, on which computer, as which of its accounts. Never two of them as one. */
export interface SignIn {
  tool?: EngineTool | null;
  hostId: string;
  machine?: string;
  account?: { id: string } | null;
}
const keyOf = (s: SignIn): string => {
  const account = s.account?.id;
  return `${s.tool ?? ""}|${s.hostId}|${s.machine ?? ""}|${account && account !== "default" ? account : ""}`;
};

/** A limit on one model alone: the plan's others still run. */
const ONE_MODEL = /\b(?:opus|sonnet|haiku|fable|spark)\b/i;

export class PlanReadings {
  private said = new Map<string, { at: number; /** When these figures were first said. */ new: number; windows: ToolWindow[] }>();
  private spent = new Map<string, { at: number; until: number }>();
  private asked = new Map<string, number>();

  /**
   * What its tool says now. Newer from the provider than a turn it stopped, with room in every window: the plan has room again before
   * the reset that turn named (the person bought more). The same figures said again are not newer.
   */
  read(s: SignIn, windows: readonly ToolWindow[], now = Date.now()): void {
    const key = keyOf(s);
    const last = this.said.get(key);
    const spent = this.spent.get(key);
    const bare = (ws: readonly ToolWindow[]) => JSON.stringify(ws.map((w) => [w.kind, w.usedPercent, w.resetsAt ?? null]));
    // A runner from before it said when: figures that changed are new, the same ones as old as they were.
    const since = last && bare(last.windows) === bare(windows) ? last.new : now;
    const plan = windows.filter((w) => w.usedPercent !== null && !PART.test(w.kind) && (!w.resetsAt || w.resetsAt * 1000 > now));
    if (spent && plan.length && plan.every((w) => w.usedPercent! < 100 && (w.at ?? since) > spent.at)) this.spent.delete(key);
    this.said.set(key, { at: now, new: since, windows: [...windows] });
  }

  /** A turn on it, started at `since`, ended: on the plan's limit it is spent until that lifts; done, it has room again. */
  ended(s: SignIn, end: { outcome: string; error?: string }, since: number, now = Date.now()): void {
    const key = keyOf(s);
    if (end.outcome === "done") {
      if ((this.spent.get(key)?.at ?? Infinity) <= since) this.spent.delete(key);
      return;
    }
    const hit = end.outcome === "error" && !ONE_MODEL.test(end.error ?? "") ? planLimitHit(end.error, now) : null;
    if (hit) this.spent.set(key, { at: now, until: hit.resetsAt ?? limitHit(end.error, now)?.resetsAt ?? now + READING_GOOD_MS });
  }

  /** How it stands now: windows past their reset, and figures too old to go by, left out. */
  of(s: SignIn, now = Date.now()): ToolWindow[] {
    const key = keyOf(s);
    const last = this.said.get(key);
    const spent = this.spent.get(key);
    const open = (last?.windows ?? []).filter((w) => (w.resetsAt ? w.resetsAt * 1000 > now : now - last!.at < READING_GOOD_MS));
    return spent && spent.until > now ? [...open, { kind: "limit", usedPercent: 100, resetsAt: Math.ceil(spent.until / 1000) }] : open;
  }

  /** Whether to ask its tool again now: nothing said, and nobody asked, for LOOK_AGAIN_MS. True once per ask. */
  due(s: SignIn, now = Date.now()): boolean {
    const key = keyOf(s);
    if (now - Math.max(this.said.get(key)?.at ?? 0, this.asked.get(key) ?? 0) < LOOK_AGAIN_MS) return false;
    this.asked.set(key, now);
    return true;
  }
}

/** What `tool`'s plan last stood at on the computer one of these lanes runs on, as that tool's own sign-in there: what a fallback starts as. */
export async function lastRead(plans: Pick<PlanReadings, "of"> | undefined, store: Pick<SessionStore, "state">, places: readonly { sid: string; lane: string }[], tool: EngineTool): Promise<ToolWindow[]> {
  if (!plans) return [];
  for (const p of places) {
    const e = (await store.state(p.sid).catch(() => null))?.engines[p.lane];
    if (e) return plans.of({ tool, hostId: e.hostId, ...(e.machine ? { machine: e.machine } : {}) });
  }
  return [];
}
