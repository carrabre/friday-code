// The only proof a factory gets better: how much of a week's work was taken as it came. Edges, late undoing, and what is kept.
process.env.TZ = "America/New_York";
import assert from "node:assert/strict";
import test from "node:test";
import { keepFinished, weeksOf, weekStart, type Finished } from "../src/factory-weeks.js";

const at = (y: number, m: number, d: number, h = 0, min = 0, s = 0, ms = 0) => new Date(y, m - 1, d, h, min, s, ms).getTime();
const f = (t: number, over: Partial<Finished> = {}): Finished => ({ id: String(t) + JSON.stringify(over), at: t, back: false, wrong: false, ...over });

test("a week is Monday 00:00 to the last moment of Sunday, by this computer's clock", () => {
  const monday = at(2026, 12, 21);
  assert.equal(weekStart(monday), monday);
  assert.equal(weekStart(at(2026, 12, 27, 23, 59, 59, 999)), monday);
  assert.equal(weekStart(at(2026, 12, 28)), at(2026, 12, 28));
  assert.equal(weekStart(monday - 1), at(2026, 12, 14));
  // A year that turns in the middle of one.
  assert.equal(weekStart(at(2027, 1, 1, 12)), at(2026, 12, 28));
});

test("a week the clocks change in is one week, not 167 or 169 hours of one", () => {
  assert.equal(weekStart(at(2026, 11, 1, 23, 30)), at(2026, 10, 26));
  assert.equal(weekStart(at(2026, 11, 2)), at(2026, 11, 2));
  assert.equal(weekStart(at(2026, 3, 8, 23, 30)), at(2026, 3, 2));
  assert.equal(weekStart(at(2026, 3, 9)), at(2026, 3, 9));
});

test("first is only what was never sent back, undone or fixed later", () => {
  const w = at(2026, 12, 21);
  assert.deepEqual(weeksOf([f(w), f(w + 1, { back: true }), f(w + 2, { wrong: true }), f(w + 3, { back: true, wrong: true }), f(w + 4)]), [{ at: w, done: 5, first: 2 }]);
  assert.deepEqual(weeksOf([]), []);
});

test("only weeks with something in them, oldest first, twelve at most; what they aren't made of any more isn't kept", () => {
  const week = (n: number) => at(2026, 1, 5 + n * 7, 12);
  const all = Array.from({ length: 20 }, (_, n) => n).filter((n) => n % 3).map((n) => f(week(n)));
  const w = weeksOf([...all].reverse());
  assert.equal(w.length, 12);
  assert.deepEqual(w.map((x) => x.at), [...w.map((x) => x.at)].sort((a, b) => a - b));
  assert.equal(w.at(-1)!.at, weekStart(week(19)));
  assert.deepEqual(weeksOf(keepFinished(all)), w);
  assert.equal(keepFinished(all).length, 12);
});
