import { MAIN_LANE, type SessionEvent } from "./types.js";

/**
 * What the minute's look over agents' talk asks of the log for every question and task between them (agent-mesh.ts settleAsks), read in
 * one pass: a scan of the whole log for each took 44 to 185 ms at 600 of them and 14,000 events (2026-12-24 review).
 */
export interface TalkIndex {
  /** When the event `seq` was written. */
  at(seq: number): number | undefined;
  /** Where the turn that was going at `seq` on `lane` was over: its end, a Stop, or the next one's start. */
  over(lane: string, seq: number): number | undefined;
  /** Whether the answer to `ask` was sent to whoever asked, or is kept for it. */
  told(ask: string): boolean;
}

const OVER = new Set(["run.ended", "run.pause", "run.cancel", "run.started"]);

/** The first of `list`, which is in order, past `seq`. */
function after(list: readonly number[], seq: number): number | undefined {
  let [lo, hi] = [0, list.length];
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid]! > seq) hi = mid;
    else lo = mid + 1;
  }
  return list[lo];
}

export function talkIndex(events: readonly SessionEvent[]): TalkIndex {
  const at = new Map<number, number>();
  const overs = new Map<string, number[]>();
  const told = new Set<string>();
  for (const e of events) {
    at.set(e.seq, e.ts);
    if (OVER.has(e.body.type)) {
      const lane = e.lane ?? MAIN_LANE;
      const list = overs.get(lane);
      if (list) list.push(e.seq);
      else overs.set(lane, [e.seq]);
    } else if ((e.body.type === "instruction" || e.body.type === "mesh.held") && e.body.mesh?.re) told.add(e.body.mesh.re);
  }
  return { at: (seq) => at.get(seq), over: (lane, seq) => after(overs.get(lane) ?? [], seq), told: (ask) => told.has(ask) };
}
