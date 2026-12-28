/**
 * Where everything on the Factory's map stands, in the board's own numbers (board.tsx): where work comes from on the left, what is done
 * with it in the middle, and where it ends on the right. Pure, so it is tested without a page (test/factory-map.test.ts). Something the
 * person moved is that far from where it would stand, so what is added later still finds its place around it.
 */
export interface Box { x: number; y: number; w: number; h: number }
export interface Point { x: number; y: number }
export type Moved = Record<string, Point>;

export const SOURCE = { w: 208, h: 52 }, LINE_W = 330;
const GAP_X = 128, GAP_LINES = 40, GAP_SOURCES = 28, PAD = 20;

export interface MapIn {
  sources: { id: string; /** The lines it feeds. */ to: string[]; w?: number; h?: number }[];
  lines: { id: string; w?: number; h: number }[];
  /** Under the lines, in their column: the way to a new one. */
  extra?: { id: string; h: number };
  rules: boolean;
  ends: { id: string; w: number; h: number }[];
  learned?: { id: string; w: number; h: number };
}
export interface MapOut { boxes: Record<string, Box>; /** Around the lines. */ group: Box; all: Box }

export const around = (list: readonly Box[], pad = 0): Box => {
  if (!list.length) return { x: 0, y: 0, w: 1, h: 1 };
  const x = Math.min(...list.map((b) => b.x)) - pad, y = Math.min(...list.map((b) => b.y)) - pad;
  return { x, y, w: Math.max(...list.map((b) => b.x + b.w)) + pad - x, h: Math.max(...list.map((b) => b.y + b.h)) + pad - y };
};

export function layoutMap(m: MapIn, moved: Moved = {}): MapOut {
  const boxes: Record<string, Box> = {};
  const wideS = Math.max(SOURCE.w, ...m.sources.map((s) => s.w ?? 0)), lx = wideS + GAP_X;
  let y = 0;
  for (const l of m.lines) (boxes[l.id] = { x: lx, y, w: l.w ?? LINE_W, h: l.h }), (y += l.h + GAP_LINES);
  if (m.extra) (boxes[m.extra.id] = { x: lx, y, w: LINE_W, h: m.extra.h }), (y += m.extra.h + GAP_LINES);
  const tall = Math.max(1, y - GAP_LINES), wideL = Math.max(LINE_W, ...m.lines.map((l) => l.w ?? 0));
  const mid = (b: Box) => b.y + b.h / 2;

  // Each source beside what it feeds, then pushed apart: the wires cross as little as they can.
  const want = m.sources.map((s, i) => {
    const to = s.to.map((id) => boxes[id]).filter((b) => !!b);
    return { s, i, h: s.h ?? SOURCE.h, at: to.length ? to.reduce((n, b) => n + mid(b), 0) / to.length : i / 100 };
  }).sort((a, b) => a.at - b.at || a.i - b.i);
  const need = want.reduce((n, s) => n + s.h + GAP_SOURCES, -GAP_SOURCES);
  let low = -Infinity;
  const tops = want.map((s) => {
    const top = Math.max(low, s.at - s.h / 2);
    low = top + s.h + GAP_SOURCES;
    return top;
  });
  // Pushed only down they would hang under the lines: the whole column goes back up to stand beside their middle.
  const sag = want.length ? (tops[0]! + tops.at(-1)! + want.at(-1)!.h) / 2 - tall / 2 : 0;
  want.forEach((s, i) => (boxes[s.s.id] = { x: wideS - (s.s.w ?? SOURCE.w), y: Math.round(tops[i]! - (need > tall * 0.6 ? sag : 0)), w: s.s.w ?? SOURCE.w, h: s.h }));

  let rx = lx + wideL + GAP_X;
  if (m.rules) {
    boxes.rules = { x: rx, y: Math.round(tall / 2 - 26) - (m.learned ? 40 : 0), w: 214, h: 52 };
    rx += 214 + GAP_X;
  }
  const c = m.rules ? mid(boxes.rules!) : tall / 2 - (m.learned ? 60 : 0);
  let ey = c - (m.ends.reduce((n, e) => n + e.h + 84, -84)) / 2;
  for (const e of m.ends) (boxes[e.id] = { x: rx, y: Math.round(ey), w: e.w, h: e.h }), (ey += e.h + 84);
  if (m.learned) {
    const x = m.rules ? boxes.rules!.x : rx;
    boxes[m.learned.id] = { x, y: Math.round(Math.max(tall - m.learned.h, ey - 40)), w: m.learned.w, h: m.learned.h };
  }
  for (const [id, b] of Object.entries(boxes)) if (moved[id]) boxes[id] = { ...b, x: b.x + moved[id]!.x, y: b.y + moved[id]!.y };
  const group = around([...m.lines.map((l) => boxes[l.id]!), ...(m.extra ? [boxes[m.extra.id]!] : [])], PAD);
  return { boxes, group, all: around([group, ...Object.values(boxes)]) };
}

/** One grown to `to`: what stands beside, over and under it makes room, so nothing ends up beneath it. Which side each is on is read
 *  off where things stand untouched (`plain`), so one dragged across an edge doesn't jump. */
export function grow(boxes: Record<string, Box>, plain: Record<string, Box>, id: string, to: Box): Record<string, Box> {
  const was = boxes[id]!, p = plain[id]!;
  const by = { left: was.x - to.x, right: to.x + to.w - was.x - was.w, up: was.y - to.y, down: to.y + to.h - was.y - was.h };
  return Object.fromEntries(Object.entries(boxes).map(([k, b]) => {
    if (k === id) return [k, to];
    const o = plain[k]!;
    if (o.x >= p.x + p.w) return [k, { ...b, x: b.x + by.right }];
    if (o.x + o.w <= p.x) return [k, { ...b, x: b.x - by.left }];
    return [k, { ...b, y: b.y + (o.y >= p.y + p.h ? by.down : -by.up) }];
  }));
}

const f = (n: number) => Math.round(n * 10) / 10;
/** A curve between two points that leaves and lands along `a` and `b`: the way each side faces. Its middle is where a word stands. */
export function curve(from: Point, a: Point, to: Point, b: Point): { d: string; mid: Point } {
  const c1 = { x: from.x + a.x, y: from.y + a.y }, c2 = { x: to.x + b.x, y: to.y + b.y };
  return { d: `M${f(from.x)} ${f(from.y)}C${f(c1.x)} ${f(c1.y)} ${f(c2.x)} ${f(c2.y)} ${f(to.x)} ${f(to.y)}`, mid: { x: (from.x + 3 * c1.x + 3 * c2.x + to.x) / 8, y: (from.y + 3 * c1.y + 3 * c2.y + to.y) / 8 } };
}
export const rightOf = (b: Box): Point => ({ x: b.x + b.w, y: b.y + b.h / 2 });
export const leftOf = (b: Box): Point => ({ x: b.x, y: b.y + b.h / 2 });
export const topOf = (b: Box): Point => ({ x: b.x + b.w / 2, y: b.y });
export const footOf = (b: Box): Point => ({ x: b.x + b.w / 2, y: b.y + b.h });
/** From one thing's right side to the next one's left. */
export const across = (from: Point, to: Point) => ((d) => curve(from, { x: d, y: 0 }, to, { x: -d, y: 0 }))(Math.max(28, Math.abs(to.x - from.x) / 2));

/** What the person moved, kept on this computer for the project. Storage that is full or shut only means it isn't remembered. */
const KEY = (folder: string) => `friday.factory.map:${folder}`;
export function readMoved(folder: string): Moved {
  try {
    const v = JSON.parse(localStorage.getItem(KEY(folder)) ?? "{}") as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    return Object.fromEntries(Object.entries(v as Record<string, Point>).filter(([, p]) => Number.isFinite(p?.x) && Number.isFinite(p?.y)));
  } catch {
    return {};
  }
}
export function keepMoved(folder: string, m: Moved): void {
  try {
    if (Object.keys(m).length) localStorage.setItem(KEY(folder), JSON.stringify(m));
    else localStorage.removeItem(KEY(folder));
  } catch { /* not remembered */ }
}
