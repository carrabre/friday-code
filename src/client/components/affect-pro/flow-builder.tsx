// Flow Builder (affectUI Pro, rebuilt by hand from its public docs and demo, clean style; no Pro source fetched): a flow drawn from left to right on the board it stands on, built in place, with a + on every line and If / else paths one over the other
"use client";

import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { useDrag } from "../../factory/board.js";
import { across, curve, type Box, type Moved, type Point } from "../../factory/map-layout.js";
import { Badge } from "../affect/badge.js";
import { DropdownMenu, type DropdownMenuItem } from "../affect/dropdown-menu.js";
import { Spinner } from "../affect/spinner.js";

/*
 * A step is a card: its tile, title and detail, where it stands at the end, and one quiet line under them. Between two cards runs a
 * line with a dot where it leaves and a + in its middle; an If / else is the last card of its list and forks into two named paths,
 * the second dashed. In a test the card at work has a blue floor of light at its top, its line shimmers, a bar sweeps along its foot
 * and its time counts; a light runs along the line into it. Friday's additions: the send-back arrow (`back`), dashed, from a step that
 * judges to the one it returns the work to; and cards that stay where they are put (`moved`), which changes nothing about their order.
 *
 * Keys: Tab through steps and +, the arrows, Home and End between steps, ⌥ and an arrow moves a step to the next place there is (in and
 * out of a path), ⌫ removes it, ⌘Z and ⇧⌘Z undo and redo, Esc clears the selection. Dropped on a +, a step goes there.
 */

export type FlowStatus = "idle" | "running" | "done" | "failed" | "skipped";
export type FlowKind = "trigger" | "action" | "agent" | "branch" | "wait";
export type FlowPath = { id: string; label: string; steps: FlowStep[] };
export type FlowStep = {
  id: string;
  kind: FlowKind;
  title: string;
  detail?: string;
  /** One line under them; it shimmers while the step runs */
  note?: string;
  icon?: ReactNode;
  /** The tile's colour: "need" for a step that waits for the person */
  tone?: "need";
  /** Where real work stands in it, outside a test: a quiet tick or a turning ring at the card's end, and what it means */
  mark?: { state: "done" | "running"; says: string };
  /** What stops it from running: takes the note's place */
  problem?: string;
  /** The earlier step it sends the work back to, and the arrow's label */
  back?: { to: string; label: string };
  /** Nothing comes after it: no + under it */
  last?: boolean;
  /** An If / else's, side by side */
  paths?: FlowPath[];
};
/** `says`: a few words beside its name. `group`: the heading it stands under, with its neighbours of the same group. */
export type FlowTemplate = { key: string; title: string; says?: string; icon?: ReactNode; group?: string };
/** A place a step can go: in the main list (path null) or a path's, before the step now at `at`. */
export type FlowSlot = { path: string | null; at: number };

export type FlowBuilderProps = {
  /** Names the flow for screen readers */
  name?: string;
  /** The first step is the trigger: it stays where it is */
  steps: FlowStep[];
  /** After a move or a removal */
  onStepsChange: (steps: FlowStep[]) => void;
  /** What the + menus offer */
  templates: FlowTemplate[];
  /** One was picked for a place */
  onAdd: (key: string, slot: FlowSlot) => void;
  onUndo?: () => void;
  onRedo?: () => void;
  /** The test run, by step id; a path's id set to skipped fades the whole path */
  status?: Record<string, FlowStatus>;
  selected?: string | null;
  onSelect?: (id: string | null) => void;
  /** A right-click on a step */
  onMenu?: (id: string, at: { x: number; y: number }) => void;
  /** Most steps, the trigger not counted: at it, nothing more is added */
  maxSteps?: number;
  /** How many If / else may sit inside each other */
  maxDepth?: number;
  /** Where it is all drawn (drawFlow), on the board's own numbers */
  at: Drawn;
  /** Where on the board its own 0,0 is */
  origin: Point;
  /** A card is being dragged, this far from where it was picked up */
  onPlace: (id: string, by: Point) => void;
  /** It was let go: it stays there, or (moved to another place in the order) goes where that place is */
  onPlaced: (id: string, stays: boolean) => void;
  className?: string;
};

// ── The tree ─────────────────────────────────────────────────────────────────

const inside = (s: FlowStep, f: (list: FlowStep[], path: string) => FlowStep[]): FlowStep => (s.paths ? { ...s, paths: s.paths.map((p) => ({ ...p, steps: f(p.steps, p.id) })) } : s);
/** Every step in reading order, a branch's paths after it. */
export const flatFlow = (steps: readonly FlowStep[]): FlowStep[] => steps.flatMap((s) => [s, ...(s.paths ?? []).flatMap((p) => flatFlow(p.steps))]);
const depthOf = (steps: readonly FlowStep[]): number => Math.max(0, ...steps.map((s) => (s.paths ? 1 + Math.max(0, ...s.paths.map((p) => depthOf(p.steps))) : 0)));
/** A branch is the last of its list: what came after it goes to the start of its first path. */
export const settleFlow = (list: FlowStep[]): FlowStep[] => {
  const i = list.findIndex((s) => s.paths);
  if (i < 0) return list;
  const tail = list.slice(i + 1);
  const b = list[i]!;
  return [...list.slice(0, i), inside({ ...b, paths: b.paths!.map((p, n) => (n ? p : { ...p, steps: [...tail, ...p.steps] })) }, settleFlow)];
};
const onList = (steps: FlowStep[], path: string | null, f: (list: FlowStep[]) => FlowStep[]): FlowStep[] => {
  const walk = (list: FlowStep[], at: string | null): FlowStep[] => (at === path ? f(list) : list.map((s) => inside(s, walk)));
  return walk(steps, null);
};
export const insertStep = (steps: FlowStep[], slot: FlowSlot, step: FlowStep): FlowStep[] => settleFlow(onList(steps, slot.path, (l) => [...l.slice(0, slot.at), step, ...l.slice(slot.at)]));
/** Where a step is. */
export function slotOf(steps: readonly FlowStep[], id: string, path: string | null = null): FlowSlot | null {
  for (const [at, s] of steps.entries()) {
    if (s.id === id) return { path, at };
    for (const p of s.paths ?? []) {
      const found = slotOf(p.steps, id, p.id);
      if (found) return found;
    }
  }
  return null;
}
const lift = (steps: FlowStep[], at: FlowSlot): FlowStep[] => onList(steps, at.path, (l) => l.filter((_, i) => i !== at.at));
/** Takes a step out; an If / else hands its first path's steps back up. */
export function removeStep(steps: FlowStep[], id: string): FlowStep[] {
  const at = slotOf(steps, id);
  return at ? onList(steps, at.path, (l) => l.flatMap((s) => (s.id === id ? (s.paths?.[0]?.steps ?? []) : [s]))) : steps;
}
/** Every place a step can go, in reading order. The trigger stays first. */
function slotsOf(steps: readonly FlowStep[], path: string | null = null): FlowSlot[] {
  const out: FlowSlot[] = [];
  steps.forEach((s, at) => {
    if (s.kind !== "trigger") out.push({ path, at });
    for (const p of s.paths ?? []) out.push(...slotsOf(p.steps, p.id));
  });
  if (!steps.at(-1)?.paths) out.push({ path, at: steps.length });
  return out;
}
/** One place up or down: a step walks through every place there is, a branch trades places with the step beside it. */
export function moveStep(steps: FlowStep[], id: string, by: 1 | -1): FlowStep[] {
  const at = slotOf(steps, id);
  const step = flatFlow(steps).find((s) => s.id === id);
  if (!at || !step || step.kind === "trigger") return steps;
  if (step.paths) {
    // The trigger is only ever first in the main list.
    const top = at.path === null && steps[0]?.kind === "trigger" ? 1 : 0;
    if (by < 0) return at.at > top ? onList(steps, at.path, (l) => settleFlow([...l.slice(0, at.at - 1), step, l[at.at - 1]!])) : steps;
    const [first, ...rest] = step.paths[0]!.steps;
    return first && !first.paths ? onList(steps, at.path, (l) => [...l.slice(0, at.at), first, { ...step, paths: step.paths!.map((p, i) => (i ? p : { ...p, steps: rest })) }]) : steps;
  }
  const without = lift(steps, at);
  const slots = slotsOf(without);
  const to = slots[slots.findIndex((s) => s.path === at.path && s.at === at.at) + by];
  return to ? insertStep(without, to, step) : steps;
}
/** Moves a step, with all in it, to a place; into itself changes nothing. */
export function putStep(steps: FlowStep[], id: string, to: FlowSlot): FlowStep[] {
  const at = slotOf(steps, id);
  const step = flatFlow(steps).find((s) => s.id === id);
  if (!at || !step || step.kind === "trigger" || flatFlow([step]).some((s) => s.paths?.some((p) => p.id === to.path))) return steps;
  if (at.path === to.path && (to.at === at.at || to.at === at.at + 1)) return steps;
  return insertStep(lift(steps, at), at.path === to.path && to.at > at.at ? { ...to, at: to.at - 1 } : to, step);
}
export const flowFits = (steps: readonly FlowStep[], o: { maxSteps?: number; maxDepth?: number }): boolean => flatFlow(steps).filter((s) => s.kind !== "trigger").length <= (o.maxSteps ?? Infinity) && depthOf(steps) <= (o.maxDepth ?? Infinity);

// ── Where everything is drawn ────────────────────────────────────────────────

const CARD = 224, GAP = 56, FORK = 168, ROWS = 40, LOOP = 40, LANE = 24;
const tall = (s: FlowStep) => (s.note || s.problem ? 77 : 52);
type Node = Box & { step: FlowStep; path: string | null };
type Line = { id: string; d: string; into: string; dashed?: boolean; path: string | null };
type Plus = { slot: FlowSlot; x: number; y: number; name: string; look: "line" | "quiet" | "empty" };
type Loop = { id: string; to: string; d: string; head: string; label: string; x: number; y: number };
export type Drawn = { /** Cards and +, in reading order */ seq: (Node | Plus)[]; nodes: Node[]; lines: Line[]; dots: { id: string; x: number; y: number }[]; plus: Plus[]; names: { id: string; label: string; x: number; y: number }[]; loops: Loop[]; /** Around all of it */ box: Box };

const mid = (n: Box) => n.y + n.h / 2;
/** A point of a curve from `across`, `t` of the way along. */
const along = (a: Point, b: Point, t: number): Point => {
  const d = Math.max(28, Math.abs(b.x - a.x) / 2), u = 1 - t, k = [u ** 3, 3 * u * u * t, 3 * u * t * t, t ** 3] as const;
  return { x: k[0] * a.x + k[1] * (a.x + d) + k[2] * (b.x - d) + k[3] * b.x, y: (k[0] + k[1]) * a.y + (k[2] + k[3]) * b.y };
};

/** The first card stands with its middle at 0. `moved` is how far each card was dragged from its own place, by its id. */
export function drawFlow(steps: FlowStep[], moved: Moved = {}): Drawn {
  const loops = (list: readonly FlowStep[]) => list.filter((s) => s.back).length;
  type Span = { u: number; d: number; v: number };
  /** How far a list reaches over and under its middle. Send-back arrows run over it, in a second path under it. */
  const span = (list: readonly FlowStep[], path: 0 | 1 | null = null): Span => {
    const half = list.length ? Math.max(...list.map(tall)) / 2 : 20, n = loops(list), way = n && path !== null ? LOOP + 12 + LANE * (n - 1) : 0;
    const u = half + (path === 1 ? 0 : way), d = half + (path === 1 ? way : 0), b = list.at(-1)?.paths;
    if (!b) return { u, d, v: 0 };
    const yes = span(b[0]!.steps, 0), no = span(b[1]?.steps ?? [], 1), v = yes.d + ROWS + no.u;
    return { u: Math.max(u, v / 2 + yes.u), d: Math.max(d, v / 2 + no.d), v };
  };
  const out: Drawn = { seq: [], nodes: [], lines: [], dots: [], plus: [], names: [], loops: [], box: { x: 0, y: 0, w: 0, h: 0 } };
  /** In a second path, whose arrows run under it. */
  const under = new Set<string>();
  const plus = (p: Plus) => (out.plus.push(p), out.seq.push(p));
  const end = (n: Box): Point => ({ x: n.x + n.w, y: mid(n) }), start = (n: Box): Point => ({ x: n.x, y: mid(n) });
  const place = (list: readonly FlowStep[], path: { id: string; label: string } | null, x0: number, y: number, low: boolean): Node[] => {
    const id = path?.id ?? null;
    let x = x0;
    // Where every card stands comes first: a line and its + are drawn between two of them, wherever each was dragged.
    const row = list.map((s) => {
      const m = moved[s.id], h = tall(s), n: Node = { step: s, path: id, x: x + (m?.x ?? 0), y: y - h / 2 + (m?.y ?? 0), w: CARD, h };
      x += CARD + GAP;
      if (low) under.add(s.id);
      return n;
    });
    row.forEach((n, i) => {
      const s = n.step, next = row[i + 1], from = end(n);
      out.nodes.push(n), out.seq.push(n);
      if (s.paths) {
        out.dots.push({ id: s.id, ...from });
        const v = span(list).v;
        s.paths.forEach((p, k) => {
          const cy = y + (k ? v / 2 : -v / 2), px = x0 + i * (CARD + GAP) + CARD + FORK, below = low || k > 0;
          // The + of the way in stands between the If / else and the path's first card, before that card in reading order.
          const spot = out.seq.length, held = out.plus.length, first = place(p.steps, p, px, cy, below)[0], to = first ? start(first) : { x: px + (moved[s.id]?.x ?? 0), y: cy + (moved[s.id]?.y ?? 0) };
          out.lines.push({ id: p.id, into: first?.step.id ?? p.id, path: p.id, dashed: k > 0, d: across(from, to).d });
          out.dots.push({ id: p.id, ...to });
          out.names.push({ id: p.id, label: p.label, ...along(from, to, 0.4) });
          const way: Plus = first ? { slot: { path: p.id, at: 0 }, ...along(from, to, 0.9), name: `Add a step at the start of ${p.label}`, look: "quiet" } : { slot: { path: p.id, at: 0 }, x: to.x + 58, y: to.y, name: `Add a step to ${p.label}`, look: "empty" };
          out.seq.splice(spot, 0, way), out.plus.splice(held, 0, way);
        });
      } else if (next) {
        const to = start(next);
        out.lines.push({ id: next.step.id, into: next.step.id, path: id, d: across(from, to).d });
        out.dots.push({ id: s.id, ...from });
        plus({ slot: { path: id, at: i + 1 }, ...along(from, to, 0.5), name: `Add a step after ${s.title}`, look: "line" });
      } else if (s.kind === "trigger") {
        const to = { x: from.x + 40, y: from.y };
        out.lines.push({ id: "first", into: "", path: id, d: across(from, to).d });
        out.dots.push({ id: s.id, ...from });
        plus({ slot: { path: id, at: i + 1 }, x: to.x + 58, y: to.y, name: "Add the first step", look: "empty" });
      } else if (!s.last) plus({ slot: { path: id, at: i + 1 }, x: from.x + 24, y: from.y, name: `Add a step after ${s.title}`, look: "quiet" });
    });
    return row;
  };
  place(steps, null, 0, 0, false);

  // The send-back arrows, over the cards between their two ends (under them out of a second path), a longer one outside a shorter.
  const at = new Map(out.nodes.map((n) => [n.step.id, n]));
  const back = out.nodes.flatMap((from) => ((to) => (to && to !== from ? [{ from, to }] : []))(from.step.back && at.get(from.step.back.to))).sort((p, q) => Math.abs(p.from.x - p.to.x) - Math.abs(q.from.x - q.to.x));
  const taken: { low: boolean; a: number; b: number; y: number }[] = [], ins = new Map<string, number>();
  for (const { from, to } of back) {
    const low = under.has(from.step.id), way = low ? 1 : -1, nth = ins.get(`${to.step.id}${low}`) ?? 0;
    ins.set(`${to.step.id}${low}`, nth + 1);
    const x1 = from.x + from.w / 2 - 14, x2 = to.x + to.w / 2 + 14 + 14 * nth, a = Math.min(x1, x2), b = Math.max(x1, x2);
    const between = out.nodes.filter((n) => n.x < b + 8 && n.x + n.w > a - 8 && (low ? n.y + n.h >= Math.min(from.y, to.y) : n.y <= Math.max(from.y, to.y) + 77)).map((n) => (low ? n.y + n.h : n.y));
    let y = (low ? Math.max(...between) : Math.min(...between)) + way * LOOP;
    while (taken.some((t) => t.low === low && t.a < b + 10 && t.b > a - 10 && Math.abs(t.y - y) < LANE)) y += way * LANE;
    taken.push({ low, a, b, y });
    const s = low ? from.y + from.h : from.y, tip = (low ? to.y + to.h : to.y) + way * 2, h = x2 < x1 ? -1 : 1, r = Math.min(8, Math.abs(x2 - x1) / 2);
    out.loops.push({ id: from.step.id, to: to.step.id, label: from.step.back!.label, x: (x1 + x2) / 2, y, d: `M${x1} ${s}V${y - way * 8}q0 ${way * 8} ${h * r} ${way * 8}H${x2 - h * r}q${h * r} 0 ${h * r} ${-way * 8}V${tip}`, head: `M${x2 - 4} ${tip + way * 6}l4 ${-way * 5} 4 ${way * 5}` });
  }
  const xs = [...out.nodes.flatMap((n) => [n.x, n.x + n.w]), ...out.plus.map((p) => p.x + (p.look === "empty" ? 60 : 12))], ys = [...out.nodes.flatMap((n) => [n.y, n.y + n.h]), ...out.loops.flatMap((l) => [l.y - 12, l.y + 12]), ...out.plus.flatMap((p) => [p.y - 18, p.y + 18])];
  const x = Math.min(...xs), y = Math.min(...ys);
  out.box = { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
  return out;
}

// ── The canvas ───────────────────────────────────────────────────────────────

const PlusMark = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
    <path d="M12 5v14M5 12h14" />
  </svg>
);
const TickMark = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="m5 13 4.5 4.5L19 7" />
  </svg>
);
const SAID: Record<FlowStatus, string> = { idle: "", running: "Running", done: "Passed", failed: "Failed", skipped: "Skipped" };

/** How long a step has been at it, counted from when its status turned. */
function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(t);
  }, []);
  const s = Math.max(0, now - since) / 1000;
  return <>{s < 60 ? `${s.toFixed(1)}s` : `${Math.floor(s / 60)}m ${Math.floor(s % 60)}s`}</>;
}

/** Where a card was let go counts as on a + from this near, in the board's numbers. */
const NEAR = 20;

export function FlowBuilder({ name = "Untitled workflow", steps, at, origin, onPlace, onPlaced, onStepsChange, templates, onAdd, onUndo, onRedo, status = {}, selected = null, onSelect, onMenu, maxSteps, maxDepth, className }: FlowBuilderProps) {
  const root = useRef<HTMLDivElement>(null);
  const [said, setSaid] = useState("");
  /** What is being dragged, and the + it would land on. */
  const [drag, setDrag] = useState<{ id: string; over: string | null } | null>(null);
  const focusNext = useRef<string | null>(null);
  const known = useRef<Set<string> | null>(null);
  const began = useRef(new Map<string, number>());
  const full = flatFlow(steps).filter((s) => s.kind !== "trigger").length >= (maxSteps ?? Infinity);
  const running = at.nodes.find((n) => status[n.step.id] === "running")?.step;
  for (const n of at.nodes) {
    if (status[n.step.id] !== "running") began.current.delete(n.step.id);
    else if (!began.current.has(n.step.id)) began.current.set(n.step.id, Date.now());
  }

  const card = (id: string) => root.current?.querySelector<HTMLElement>(`[data-step="${CSS.escape(id)}"]`) ?? null;
  const show = (el: HTMLElement | null, focus = false) => {
    if (focus) el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: "nearest", inline: "nearest" });
  };
  // A step just added and picked gets the focus, and so does the one a move or a removal leaves off at. After a menu or a dialog has given the focus back.
  useEffect(() => {
    const was = known.current;
    const ids = new Set(at.nodes.map((n) => n.step.id));
    known.current = ids;
    const to = focusNext.current ?? (was && selected && ids.has(selected) && !was.has(selected) ? selected : null);
    focusNext.current = null;
    if (!to) return;
    const t = setTimeout(() => show(card(to), true), 40);
    return () => clearTimeout(t);
  }, [steps]); // eslint-disable-line react-hooks/exhaustive-deps
  // The step at work stays in sight.
  useEffect(() => {
    if (running) show(card(running.id));
  }, [running?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const change = (next: FlowStep[], focus: string, say: string): boolean => {
    if (next === steps) return false;
    if (!flowFits(next, { maxDepth })) return setSaid("No more questions fit inside each other"), false;
    focusNext.current = focus;
    setSaid(say);
    onStepsChange(next);
    return true;
  };
  const remove = (id: string) => {
    const list = at.nodes.map((n) => n.step), i = list.findIndex((s) => s.id === id), s = list[i];
    if (!s || s.kind === "trigger") return;
    if (selected === id) onSelect?.(null);
    change(removeStep(steps, id), list[i - 1]!.id, `Removed ${s.title}`);
  };

  // React hands on what happens in an open + menu too, though it is drawn elsewhere on the page: its keys and presses are its own.
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.target as Element)) return;
    if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "z") {
      const go = e.shiftKey ? onRedo : onUndo;
      if (!go) return;
      e.preventDefault();
      go();
      return setSaid(e.shiftKey ? "Redone" : "Undone");
    }
    if (e.key === "Escape" && !e.defaultPrevented && selected && !(e.target as HTMLElement).closest('[aria-expanded="true"]')) return e.preventDefault(), onSelect?.(null);
    const id = (e.target as HTMLElement).dataset.step;
    if (!id || e.metaKey || e.ctrlKey) return;
    const list = at.nodes.map((n) => n.step.id), i = list.indexOf(id);
    const go = (n: number) => (e.preventDefault(), show(card(list[Math.min(list.length - 1, Math.max(0, n))]!), true));
    const by = e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : 0;
    if (e.altKey && by) {
      e.preventDefault();
      if (change(moveStep(steps, id, by), id, `Moved ${at.nodes[i]!.step.title} ${by < 0 ? "earlier" : "later"}`)) onPlaced(id, false);
      return;
    }
    if (e.altKey) return;
    if (by) go(i + by);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(list.length - 1);
    else if (e.key === "Backspace" || e.key === "Delete") (e.preventDefault(), remove(id));
    else if (e.key === "Enter" || e.key === " ") (e.preventDefault(), onSelect?.(selected === id ? null : id));
  };

  const keyOf = (s: FlowSlot) => `${s.path ?? ""}:${s.at}`;
  /** The + under the pointer that would take this step somewhere else: the two beside it move along with it. */
  const under = (id: string, p: Point): Plus | undefined => at.plus.filter((q) => Math.hypot(q.x + origin.x - p.x, q.y + origin.y - p.y) < (q.look === "empty" ? 50 : NEAR) && putStep(steps, id, q.slot) !== steps)[0];
  const dropped = (s: FlowStep, p: Point) => {
    setDrag(null);
    const to = Number.isFinite(p.x) ? under(s.id, p) : undefined;
    if (to && change(putStep(steps, s.id, to.slot), s.id, `Moved ${s.title}`)) return onPlaced(s.id, false);
    onPlaced(s.id, true);
  };

  // A group's heading is a row nothing can be done with: the menu's own keys and pointer pass it by.
  const menuFor = (slot: FlowSlot): DropdownMenuItem[] =>
    templates.flatMap((t, i) => [
      ...(t.group && t.group !== templates[i - 1]?.group ? [{ label: t.group, disabled: true, divider: i > 0 }] : []),
      { label: t.title, description: t.says, icon: t.icon, onSelect: () => onAdd(t.key, slot) },
    ]);

  const skipped = new Set<string>();
  const skip = (list: readonly FlowStep[], off: boolean): void => {
    for (const s of list) {
      if (off || status[s.id] === "skipped") skipped.add(s.id);
      for (const p of s.paths ?? []) {
        const gone = off || status[p.id] === "skipped";
        if (gone) skipped.add(p.id);
        skip(p.steps, gone);
      }
    }
  };
  skip(steps, false);
  const stateOf = (s: FlowStep): FlowStatus => (skipped.has(s.id) ? "skipped" : (status[s.id] ?? "idle"));
  const lineState = (l: Line) => (skipped.has(l.path ?? "") || skipped.has(l.into) ? "skipped" : (status[l.into] ?? "idle"));

  return (
    <div ref={root} className={["ui-flow", className].filter(Boolean).join(" ")} role="group" aria-label={name} data-dragging={drag ? "" : undefined} onKeyDown={onKey}>
      <style href="ui-flow-builder" precedence="default">{css}</style>
          <svg className="ui-flow__lines" width="1" height="1" aria-hidden="true">
            {at.lines.map((l) => (
              <path key={l.id} className="ui-flow__line" data-dashed={l.dashed || undefined} data-state={lineState(l)} d={l.d} style={{ d: `path("${l.d}")` } as CSSProperties} pathLength={l.dashed ? undefined : 1} />
            ))}
            {at.loops.map((l) => (
              <g key={l.id} className="ui-flow__loop" data-skipped={skipped.has(l.id) || undefined}>
                <path className="ui-flow__line" data-dashed d={l.d} />
                <path className="ui-flow__head" d={l.head} />
              </g>
            ))}
            {at.dots.map((d) => (
              <circle key={d.id} className="ui-flow__dot" data-state={skipped.has(d.id) ? "skipped" : undefined} cx={d.x} cy={d.y} r="3" />
            ))}
            {at.lines.filter((l) => status[l.into] === "running").map((l) => (
              <path key={`light-${l.id}`} className="ui-flow__light" d={l.d} pathLength={1} />
            ))}
          </svg>
          {at.seq.map((n, i) => {
            if ("slot" in n)
              return (
                <span key={`+${keyOf(n.slot)}`} className="ui-flow__plus" data-look={n.look} data-over={drag?.over === keyOf(n.slot) || undefined} style={{ left: n.x, top: n.y, "--i": i } as CSSProperties}>
                  <DropdownMenu
                    aria-label={n.name}
                    width={320}
                    menuClassName="ui-flow__menu"
                    items={menuFor(n.slot)}
                    trigger={({ triggerProps }) => (
                      <button type="button" {...triggerProps} aria-label={n.name} title={full ? `${maxSteps} steps is the most` : undefined} disabled={full}>
                        <PlusMark />
                        {n.look === "empty" && <span>Add a step</span>}
                      </button>
                    )}
                  />
                </span>
              );
            const s = n.step;
            return (
              <Card
                key={s.id}
                n={n}
                i={i}
                state={stateOf(s)}
                since={began.current.get(s.id)}
                on={selected === s.id}
                onPick={() => onSelect?.(selected === s.id ? null : s.id)}
                onMenu={onMenu && ((p) => onMenu(s.id, p))}
                onMove={(by, p) => {
                  const over = under(s.id, p);
                  setDrag((d) => ((k) => (d?.id === s.id && d.over === k ? d : { id: s.id, over: k }))(over ? keyOf(over.slot) : null));
                  onPlace(s.id, by);
                }}
                onDrop={(p) => dropped(s, p)}
              />
            );
          })}
          {at.names.map((p) => (
            <span key={p.id} className="ui-flow__name" data-skipped={skipped.has(p.id) || undefined} style={{ left: p.x, top: p.y }} title={p.label}>{p.label}</span>
          ))}
          {at.loops.map((l) => (
            <span key={l.id} className="ui-flow__name" data-skipped={skipped.has(l.id) || undefined} style={{ left: l.x, top: l.y }}>{l.label}</span>
          ))}
      <span className="ui-flow__sr" role="status" aria-live="polite">{running ? `Running ${running.title}` : said}</span>
    </div>
  );
}

function Card({ n, i, state, since, on, onPick, onMenu, onMove, onDrop }: { n: Node; i: number; state: FlowStatus; since?: number; on: boolean; onPick: () => void; onMenu?: (at: Point) => void; onMove: (by: Point, p: Point) => void; onDrop: (p: Point) => void }) {
  const s = n.step;
  const { props } = useDrag({ onMove, onDrop });
  return (
    <div
      {...props}
      className="ui-flow__card"
      role="button"
      tabIndex={0}
      data-card=""
      data-step={s.id}
      data-state={state}
      data-problem={s.problem ? "" : undefined}
      aria-pressed={on}
      aria-label={[s.title, s.detail, SAID[state] || s.mark?.says, s.problem].filter(Boolean).join(", ")}
      style={{ left: n.x, top: n.y, width: n.w, height: n.h, "--i": i } as CSSProperties}
      onClick={onPick}
      onContextMenu={(e) => {
        if (!onMenu) return;
        e.preventDefault();
        const r = e.currentTarget.getBoundingClientRect();
        onMenu(e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : { x: r.left + 24, y: r.top + 24 });
      }}
    >
      <span className="ui-flow__row">
        <span className="ui-flow__tile" data-tone={s.tone}>{s.icon}</span>
        <span className="ui-flow__words">
          <span className="ui-flow__title" title={s.title}>{s.title}</span>
          {s.detail && <span className="ui-flow__detail" title={s.detail}>{s.detail}</span>}
        </span>
        <span className="ui-flow__tag" key={state}>
          {state === "running" ? (
            <Badge size="md" tone="info" icon={<Spinner size={11} />}>{since ? <Elapsed since={since} /> : SAID.running}</Badge>
          ) : state !== "idle" ? (
            <Badge size="md" tone={state === "done" ? "success" : state === "failed" ? "danger" : "neutral"}>{SAID[state]}</Badge>
          ) : (
            s.mark && <span className="ui-flow__mark" data-state={s.mark.state} title={s.mark.says}>{s.mark.state === "running" ? <Spinner size={13} /> : <TickMark />}</span>
          )}
        </span>
      </span>
      {(s.problem || s.note) && <span className="ui-flow__note" title={s.problem ?? s.note}>{s.problem ?? s.note}</span>}
      {state === "running" && <span className="ui-flow__bar" />}
    </div>
  );
}

const css = /* css */ `
.ui-flow { position: absolute; left: 0; top: 0; width: 0; height: 0; color: var(--ink); font: 400 13px/20px var(--font); --ui-flow-line: color-mix(in srgb, var(--acc) 50%, var(--card)); }
.ui-flow__lines { position: absolute; left: 0; top: 0; overflow: visible; pointer-events: none; }
/* What is dragged is under the pointer, not on its way there. */
.ui-flow[data-dragging] :is(.ui-flow__card, .ui-flow__line, .ui-flow__dot, .ui-flow__plus, .ui-flow__name) { transition: none; }
.ui-flow[data-dragging] .ui-flow__plus { z-index: 4; }
.ui-flow__card[data-moving] { z-index: 3; cursor: grabbing; box-shadow: 0 0 0 1px var(--border-strong), 0 12px 28px rgb(0 0 0 / .14); }
.ui-flow__line { fill: none; stroke: var(--ui-flow-line); stroke-width: 1.5; transition: d 320ms var(--ease-out), stroke 200ms, opacity 200ms; animation: ui-flow-draw 420ms var(--ease-out) 120ms backwards; }
.ui-flow__line[data-dashed] { stroke-dasharray: 4 4; animation-name: ui-flow-fade; }
.ui-flow__line:is([data-state="running"], [data-state="done"]) { stroke: var(--acc); }
.ui-flow__line[data-state="skipped"], .ui-flow__loop[data-skipped], .ui-flow__dot[data-state="skipped"] { opacity: .35; }
.ui-flow__head { fill: none; stroke: var(--acc); stroke-width: 1.5; animation: ui-flow-fade 300ms 300ms backwards; }
.ui-flow__dot { fill: var(--card); stroke: var(--acc); stroke-width: 1.5; transition: cx 320ms var(--ease-out), cy 320ms var(--ease-out); animation: ui-flow-fade 240ms 260ms backwards; }
.ui-flow__light { fill: none; stroke: var(--acc-text); stroke-width: 3; stroke-linecap: round; stroke-dasharray: .22 2; stroke-dashoffset: .24; filter: drop-shadow(0 0 4px var(--acc)); animation: ui-flow-light 900ms var(--ease-in-out) forwards; }

.ui-flow__card { position: absolute; box-sizing: border-box; padding: 10px; border-radius: var(--r-lg); background: var(--card); box-shadow: 0 0 0 1px var(--border), 0 1px 2px rgb(0 0 0 / .05); cursor: pointer; user-select: none; outline: none; overflow: hidden; container-type: inline-size; transition: left 320ms var(--ease-out), top 320ms var(--ease-out), box-shadow 140ms, opacity 200ms; animation: ui-flow-rise 360ms var(--ease-out) calc(min(var(--i), 10) * 22ms) backwards; }
.ui-flow__card:hover { box-shadow: 0 0 0 1px var(--border-strong), 0 1px 2px rgb(0 0 0 / .05); }
.ui-flow__card[aria-pressed="true"] { box-shadow: 0 0 0 1.5px var(--acc), 0 0 0 5px var(--acc-soft); }
.ui-flow__card:focus-visible { box-shadow: 0 0 0 2px var(--card), 0 0 0 4px var(--acc); }
.ui-flow__card[data-state="skipped"] { opacity: .45; }
.ui-flow__card[data-state="skipped"] .ui-flow__title { text-decoration: line-through; }
.ui-flow__card[data-state="failed"] { box-shadow: 0 0 0 1px color-mix(in srgb, var(--red) 45%, transparent); }
.ui-flow__card[data-state="running"] { box-shadow: 0 0 0 1px color-mix(in srgb, var(--acc) 45%, transparent); }
.ui-flow__card[data-state="running"]::before { content: ""; position: absolute; inset: 0; pointer-events: none; background: radial-gradient(62% 78% at 50% 0, color-mix(in srgb, var(--acc) 34%, transparent), transparent); animation: ui-flow-floor 700ms var(--ease-out) backwards, ui-flow-breathe 2.4s ease-in-out 700ms infinite; }
.ui-flow__row { position: relative; display: flex; align-items: center; gap: 9px; min-width: 0; height: 32px; }
.ui-flow__tile { flex: none; display: grid; place-items: center; width: 26px; height: 26px; border-radius: 7px; background: var(--card); box-shadow: 0 0 0 1px var(--border); color: var(--text-muted); }
.ui-flow__tile[data-tone="need"] { background: color-mix(in srgb, var(--amber) 15%, transparent); box-shadow: none; color: var(--amber); }
.ui-flow__words { flex: 1; min-width: 0; }
.ui-flow__title, .ui-flow__detail { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ui-flow__title { font-weight: 500; line-height: 17px; }
.ui-flow__detail { color: var(--text-muted); font-size: 12px; line-height: 15px; }
.ui-flow__tag { flex: none; display: inline-flex; font-variant-numeric: tabular-nums; animation: ui-flow-pop 220ms var(--ease-out); }
.ui-flow__mark { display: inline-flex; color: var(--acc); }
.ui-flow__mark[data-state="done"] { color: var(--green); }
/* The + menu, drawn under <body>: a step's name and its few words on one line, and its groups' headings. */
.ui-flow__menu .ui-dmc__item[data-rich] { min-height: 28px; padding-block: 0; }
.ui-flow__menu .ui-dmc__label { display: flex; align-items: baseline; gap: 8px; }
.ui-flow__menu .ui-dmc__text { flex: none; min-width: 104px; }
.ui-flow__menu .ui-dmc__item[aria-disabled="true"] { min-height: 22px; opacity: 1; color: var(--text-muted); font-size: 12px; font-weight: 500; }
.ui-flow__note { position: relative; display: block; margin-top: 8px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-muted); font-size: 12.5px; line-height: 17px; }
.ui-flow__card[data-problem] .ui-flow__note { color: var(--amber); }
.ui-flow__card[data-state="running"] .ui-flow__note { background: linear-gradient(90deg, var(--text-muted) 40%, var(--ink) 50%, var(--text-muted) 60%) 100% 0 / 250% 100%; -webkit-background-clip: text; background-clip: text; color: transparent; animation: ui-flow-shimmer 1.8s linear infinite; }
.ui-flow__bar { position: absolute; left: 10px; right: 10px; bottom: 3px; height: 2px; border-radius: 1px; overflow: hidden; background: var(--hover-strong); }
.ui-flow__bar::after { content: ""; position: absolute; inset: 0 65% 0 0; border-radius: 1px; background: var(--acc); animation: ui-flow-sweep 1.4s ease-in-out infinite; }

.ui-flow__plus { position: absolute; transform: translate(-50%, -50%); transition: left 320ms var(--ease-out), top 320ms var(--ease-out), opacity 140ms; animation: ui-flow-fade 240ms calc(min(var(--i), 10) * 22ms + 120ms) backwards; }
.ui-flow__plus button { position: relative; display: grid; place-items: center; width: 20px; height: 20px; padding: 0; border: 0; border-radius: 50%; background: var(--card); box-shadow: 0 0 0 1px var(--border-strong); color: var(--text-muted); font: 500 12px/16px var(--font); cursor: pointer; transition: box-shadow 140ms, color 140ms, transform 140ms; }
.ui-flow__plus button::before { content: ""; position: absolute; inset: -5px; border-radius: 50%; }
.ui-flow__plus button:is(:hover, [aria-expanded="true"]), .ui-flow__plus[data-over] button { box-shadow: 0 0 0 1px var(--acc); color: var(--acc-text); }
.ui-flow__plus[data-over] button { transform: scale(1.25); background: var(--acc-soft); }
.ui-flow__plus button:focus-visible { outline: 2px solid var(--acc); outline-offset: 2px; }
.ui-flow__plus button:disabled { opacity: .5; cursor: default; }
/* The + where nothing has to come next shows as the pointer nears the flow, at the keyboard's focus and while something is dragged. */
.ui-flow__plus[data-look="quiet"] { opacity: 0; }
.ui-flow:is(:hover, [data-dragging]) .ui-flow__plus[data-look="quiet"], .ui-flow__plus[data-look="quiet"]:is(:focus-within, :has([aria-expanded="true"])) { opacity: 1; }
.ui-flow__plus[data-look="empty"] button { display: inline-flex; align-items: center; gap: 6px; width: auto; height: 36px; padding: 0 14px; border: 1px dashed var(--border-strong); border-radius: var(--r-md); box-shadow: none; white-space: nowrap; }
.ui-flow__plus[data-look="empty"] button:is(:hover, [aria-expanded="true"]), .ui-flow__plus[data-look="empty"][data-over] button { border-color: var(--acc); box-shadow: none; }
.ui-flow__name { position: absolute; transform: translate(-50%, -50%); max-width: 96px; height: 20px; padding: 2px 7px; box-sizing: border-box; border-radius: 6px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; background: var(--card); box-shadow: 0 0 0 1px var(--border); color: var(--text-muted); font: 500 12px/16px var(--font); pointer-events: none; transition: left 320ms var(--ease-out), top 320ms var(--ease-out), opacity 200ms; animation: ui-flow-fade 240ms 260ms backwards; }
.ui-flow__name[data-skipped] { opacity: .45; text-decoration: line-through; }
.ui-flow__sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }

@media (hover: none) {
  .ui-flow__plus[data-look="quiet"] { opacity: 1; }
  .ui-flow__plus button::before { inset: -12px; }
}
@keyframes ui-flow-rise { from { opacity: 0; transform: translateY(8px); } }
@keyframes ui-flow-fade { from { opacity: 0; } }
@keyframes ui-flow-pop { from { opacity: 0; transform: scale(.85); } }
@keyframes ui-flow-draw { from { stroke-dasharray: 1 1; stroke-dashoffset: 1; } to { stroke-dasharray: 1 1; stroke-dashoffset: 0; } }
@keyframes ui-flow-light { from { stroke-dashoffset: .24; } to { stroke-dashoffset: -1.02; } }
@keyframes ui-flow-floor { from { opacity: 0; transform: translateY(-40%); } }
@keyframes ui-flow-breathe { 50% { opacity: .6; } }
@keyframes ui-flow-shimmer { to { background-position: -50% 0; } }
@keyframes ui-flow-sweep { from { transform: translateX(-110%); } to { transform: translateX(300%); } }
@media (prefers-reduced-motion: reduce) {
  .ui-flow *, .ui-flow *::before, .ui-flow *::after { animation: none !important; transition: none !important; }
  .ui-flow__light { display: none; }
  .ui-flow__card[data-state="running"] .ui-flow__note { background: none; color: var(--text-muted); }
  .ui-flow__bar::after { inset: 0; opacity: .6; }
}
`;
