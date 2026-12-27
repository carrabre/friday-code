/**
 * Something big made in pieces (spec 36): the person's yes to its plan makes an item of each, which goes through the rest of the same
 * line by itself, from main as it is once the ones it needs are in. What they are a piece of has no work of its own: how it stands is
 * read off them, here, in the same write as every change to one, so the two never disagree.
 */
import { before, type FactoryItem } from "./factory-model.js";
import { newWalk, next, runsFor, stepAfter, type WorkItem } from "./factory-run.js";

const over = (i: FactoryItem): boolean => i.state === "done" || i.state === "stopped" || i.state === "failed";
/** In main, and still there. */
const isInMain = (i: WorkItem | undefined): boolean => !!i?.merged && !i.w.undone;

/** The pieces of a plan the person said yes to. */
export function split(whole: WorkItem, newId: () => string, now: number): WorkItem[] {
  const steps = whole.steps ?? [];
  const start = whole.w.at && stepAfter(steps, whole.w.at);
  if (!start || !whole.pieces) return [];
  const past = new Set((before(steps, start.id) ?? []).map((s) => s.id));
  const ids = whole.pieces.map(() => newId());
  return whole.pieces.map((p, n) => ({
    id: ids[n]!,
    lineId: whole.lineId,
    of: whole.id,
    after: p.after.map((x) => ids[x]!),
    title: p.title,
    ask: p.ask,
    source: whole.source,
    state: "queued",
    at: now,
    steps: structuredClone(steps),
    runs: runsFor(steps).map((r) => (past.has(r.id) ? { ...r, state: "skipped" } : r)),
    backs: [],
    proof: [],
    w: { ...newWalk(), at: start.id, part: { n: n + 1, of: whole.pieces!.length, title: whole.title, plan: whole.plan ?? [] }, ...(whole.w.letIn ? { letIn: true } : {}), ...(whole.w.anyWeek ? { anyWeek: true } : {}) },
  }));
}

/** Whether everything it waits for is in main. */
export const ready = (it: WorkItem, all: readonly WorkItem[]): boolean => (it.after ?? []).every((id) => isInMain(all.find((x) => x.id === id)));

/** The pieces still going stopped; one in the middle of its merge finishes it. */
export function stopPieces(items: readonly WorkItem[], whole: string, now: number): { items: WorkItem[]; stopped: string[] } {
  const stopped: string[] = [];
  const out = items.map((i) => {
    if (i.of !== whole || over(i)) return i;
    const x = next(i, { did: "act", act: "stop" }, now);
    if (x !== i) stopped.push(i.id);
    return x;
  });
  return { items: out, stopped };
}

/** Pieces that wait for one that won't go in ask about it, and each whole stands as its pieces do. */
export function settle(items: readonly WorkItem[], now: number): WorkItem[] {
  if (!items.some((i) => i.of || i.w.split)) return items as WorkItem[];
  const byId = new Map(items.map((i) => [i.id, i]));
  const out = items.map((i): WorkItem => {
    if (!i.of || i.started || !(i.state === "queued" || (i.state === "needs" && i.w.blocked))) return i;
    const lost = (i.after ?? []).filter((id) => { const x = byId.get(id); return !x || (over(x) && !isInMain(x)); });
    if (lost.join() === (i.w.blocked ?? []).join()) return i;
    const { blocked: _b, needAt: _n, ...w } = i.w;
    const { needs: _x, ...rest } = i;
    if (!lost.length) return { ...rest, state: "queued", w: { ...w, gen: w.gen + 1 } };
    const names = lost.map((id) => `"${byId.get(id)?.title ?? "A piece that is gone"}"`).join(" and ");
    return { ...rest, state: "needs", needs: { kind: "ok", text: `This waits for ${names}, which didn't go in. Make it without ${lost.length === 1 ? "that" : "those"}?`, acts: ["ok", "stop"] }, w: { ...w, gen: w.gen + 1, blocked: lost, needAt: now } };
  });
  return out.map((i): WorkItem => {
    if (!i.w.split) return i;
    const mine = out.filter((x) => x.of === i.id);
    const { needs: _n, ended, note: _o, ...rest } = i;
    const { needAt, ...w } = i.w;
    const asks = mine.find((x) => x.state === "needs");
    if (asks?.needs) return { ...rest, state: "needs", needs: { kind: asks.needs.kind, text: `${asks.title}: ${asks.needs.text}`, acts: ["stop"] }, w: { ...w, needAt: asks.w.needAt ?? needAt ?? now } };
    if (mine.some((x) => !over(x))) return { ...rest, state: "working", w };
    // One put away since, or gone with the oldest, changes nothing of how it ended.
    if (over(i) && mine.length !== i.pieces?.length) return i;
    const made = mine.filter((x) => (x.state === "done" || isInMain(x)) && !x.w.undone).length;
    const all = mine.length > 0 && made === mine.length;
    return { ...rest, state: all ? "done" : "stopped", ended: over(i) && ended ? ended : now, note: all ? `All ${made} pieces are done.` : `${made} of ${mine.length} pieces are done.`, w };
  });
}
