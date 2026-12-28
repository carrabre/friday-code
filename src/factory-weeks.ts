/**
 * How many of a factory's finished pieces of work the person took as they came, by week (spec 36). Whether it gets better is read off
 * these and nothing else, so each finished piece is a small record of its own, kept after its item is gone, and is only ever made worse.
 */
import type { WeekRight } from "./factory-model.js";

export interface Finished {
  id: string;
  at: number;
  /** The person sent it back at least once. A judge doing so is the line working. */
  back: boolean;
  /** Undone, or named by a later fix. */
  wrong: boolean;
  sha?: string;
  pr?: number;
}
const WEEKS = 12;

/** Monday 00:00 of that moment's week, as this computer has the time; by the calendar, so a week with a clock change in it is one week. */
export function weekStart(at: number): number {
  const d = new Date(at);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.getTime();
}
/** Oldest first, the last 12 weeks something finished in. */
export function weeksOf(done: readonly Finished[]): WeekRight[] {
  const by = new Map<number, WeekRight>();
  for (const f of done) {
    const at = weekStart(f.at);
    const w = by.get(at) ?? { at, done: 0, first: 0 };
    w.done++;
    if (!f.back && !f.wrong) w.first++;
    by.set(at, w);
  }
  return [...by.values()].sort((a, b) => a.at - b.at).slice(-WEEKS);
}
/** Those the weeks are still made of. */
export function keepFinished(done: readonly Finished[]): Finished[] {
  const from = weeksOf(done)[0]?.at ?? 0;
  return done.filter((f) => weekStart(f.at) >= from);
}
export const isFinished = (v: unknown): v is Finished => {
  const f = v as Finished | null;
  return !!f && typeof f === "object" && typeof f.id === "string" && Number.isFinite(f.at) && typeof f.back === "boolean" && typeof f.wrong === "boolean";
};
