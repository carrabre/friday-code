/**
 * The Factory's experiments, their maths (spec 36): whether one line did better than another on the same past fixes, or whether luck
 * alone would give a difference that size. Both lines take each fix, so only the fixes they differ on say anything: with no real
 * difference each of those is a coin toss, and the exact two-sided sign test (McNemar's, exact) asks how often tosses fall this
 * unevenly. Looked at once, when the last fix is in: looking after each and ending on a good moment finds a winner where none is.
 */

/** A difference counts only when luck gives one this uneven less often than this. */
export const LUCK = 0.05;

/** One past fix taken through both lines: whether each got it right. */
export interface Pair { a: boolean; b: boolean }

/** How often `n` coin tosses fall at least as unevenly as `less` to `n - less`, either way round. 1 when nothing differs. */
export function signTest(x: number, y: number): number {
  const n = x + y;
  if (!n) return 1;
  let log = -n * Math.LN2;
  let sum = 0;
  for (let i = 0; i <= Math.min(x, y); i++) {
    sum += Math.exp(log);
    log += Math.log(n - i) - Math.log(i + 1);
  }
  return Math.min(1, 2 * sum);
}

export interface Verdict {
  verdict: "better" | "worse" | "same";
  /** Fixes only B got right, and only A did. */
  onlyB: number;
  onlyA: number;
  p: number;
}
/** What the pairs say of B beside A. */
export function verdictOf(pairs: readonly Pair[]): Verdict {
  const onlyB = pairs.filter((x) => x.b && !x.a).length;
  const onlyA = pairs.filter((x) => x.a && !x.b).length;
  const p = signTest(onlyB, onlyA);
  return { verdict: p < LUCK ? (onlyB > onlyA ? "better" : "worse") : "same", onlyB, onlyA, p };
}

/** The fewest pairs that could ever show a difference: every one of them won by the same side. */
export const FEWEST = ((): number => {
  let n = 1;
  while (signTest(n, 0) >= LUCK) n++;
  return n;
})();

/** Which side goes first on each fix: half and half, in an order nobody chose, so the hour or a busy computer favours neither. */
export function mixedOrder(n: number, random: () => number = Math.random): ("AB" | "BA")[] {
  const out = Array.from({ length: n }, (_, i): "AB" | "BA" => (i % 2 ? "BA" : "AB"));
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  // With an odd number one side leads once more: which one is chance's too.
  return n % 2 && random() < 0.5 ? out.map((o) => (o === "AB" ? "BA" : "AB")) : out;
}
