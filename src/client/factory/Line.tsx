import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Badge, Button, Dialog, DropdownMenu, IconButton, NumberInput, SegmentedControl, Select, Spinner, Switch, TagInput, TextArea, TextField, ToggleGroup, type SelectOption } from "@/components/affect";
import { allSteps, before, buildLine, cleanPaths, everyWords, isAgentStep, isJudge, letsIn, lineProblems, newStep, SOURCE_KINDS, SOURCES_READ, STEPS_MAX, STEP_KINDS, STEP_START, TRIES_MAX, startLines, stepEfforts, type BranchOn, type Every, type FactoryItem, type FactoryLimits, type FactoryLine, type FactoryPath, type FactoryStep, type FactoryStepKind, type FactoryView, type LearnView, type SourceKind, type StepProof } from "../../factory-model.js";
import { EFFORT_LEVELS, ENGINE_EFFORT_INFO, ENGINE_NAMES, type EngineEffort, type EngineTool } from "../../types.js";
import { api } from "../api.js";
import { EngineMark } from "../BrandMarks.js";
import { drawFlow, FlowBuilder, flowFits, insertStep, moveStep, removeStep, settleFlow, slotOf, type FlowSlot, type FlowStatus, type FlowStep, type FlowTemplate } from "../components/affect-pro/flow-builder.js";
import { effortLevelsNow, ModelNameInput, useEffortLevels, useEngineModelLists } from "../EngineModelPill.js";
import { useMachine } from "../local.js";
import type { Identity } from "../storage.js";
import { ContextMenu, useConfirm, type MenuItem } from "../ui.js";
import { Board, type MiniBox } from "./board.js";
import { across, around, curve, footOf, grow, keepMoved, layoutMap, leftOf, readMoved, rightOf, topOf, type MapIn, type Moved } from "./map-layout.js";
import { Head, isWork, lineHigh, Mini, Placed, thisWeek, Waiting, waiting, Wires, type Wire } from "./MapParts.js";
import { ChangeIt, NewWorkflow } from "./NewWorkflow.js";
import type { TabProps } from "./parts.js";
import "./line.css";

/**
 * The Steps tab (spec 36; Arun, 2026-12-25: "make it very customizable", then "so simple for anyone to use and fully understand"):
 * the whole factory as one map to drag and zoom (Arun, 2026-12-26: "almost an interconnect web", "a canvas where you can drag and zoom
 * in"): where work comes from, what is done with it (each a FactoryLine), your Rules, and where it ends, with the work moving on the
 * wires. One pressed opens into its steps in place, and the picked step stands on the right: who does it, what to do, what comes back.
 * A card stays where it is dragged, on this computer (map-layout.ts); where a step stands is never part of the line. The rest waits under More options. The words here are for somebody who has never built one: never
 * line, agent, branch, judge or risk score. A change is a draft until Save, each line with its own undo; a
 * line's drafts live here only, so the page asks before leaving them. What the line looks like is flow-builder.tsx's; what a line is,
 * factory-model.ts's.
 */

const GLYPHS = {
  bug: "M8 2l1.9 1.9M14.1 3.9 16 2M9 7.1V6a3 3 0 0 1 6 0v1.1M12 20a6 6 0 0 1-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3a6 6 0 0 1-6 6zM12 20v-9M6 13H2M22 13h-4M3 21c0-2 1.6-3.9 3.8-4M17.2 17c2.2.1 3.8 2 3.8 4",
  bolt: "M13 2 3 14h9l-1 8 10-12h-9z",
  reload: "M21 12a9 9 0 1 1-2.6-6.4M21 3v6h-6",
  line: "M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9a9 9 0 0 1-9 9",
  inbox: "M22 12h-6l-2 3h-4l-2-3H2M5.5 5.1 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.5-6.9A2 2 0 0 0 16.8 4H7.2a2 2 0 0 0-1.7 1.1z",
  plan: "M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01",
  reproduce: "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  code: "M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z",
  test: "M9 3h6M10 3v6L4.5 18a2 2 0 0 0 1.7 3h11.6a2 2 0 0 0 1.7-3L14 9V3M7 15h10",
  walk: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM2 12h20M12 2a15 15 0 0 1 0 20 15 15 0 0 1 0-20z",
  review: "M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z",
  security: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z",
  command: "m4 17 6-6-6-6M12 19h8",
  merge: "M18 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21V9a9 9 0 0 0 9 9",
  plus: "M12 5v14M5 12h14",
  play: "M7 4v16l13-8z",
  stop: "M7 7h10v10H7z",
  pause: "M8 5v14M16 5v14",
  tag: "M12 2H2v10l9.3 9.3a1 1 0 0 0 1.4 0l8.6-8.6a1 1 0 0 0 0-1.4zM7 7h.01",
  film: "M4 4h16v16H4zM8 4v16M16 4v16M4 12h16M4 8h4M4 16h4M16 8h4M16 16h4",
  themes: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 3v18M12 8h7.5M12 13h8.5M12 18h5",
  clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2",
  close: "m7 7 10 10M17 7 7 17",
  chevron: "m9 6 6 6-6 6",
  dots: "M5 12h.01M12 12h.01M19 12h.01",
  back: "M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3",
  forth: "m15 14 5-5-5-5M20 9H10a6 6 0 0 0 0 12h3",
} as const;
type GlyphName = keyof typeof GLYPHS;
const Glyph = ({ name, size = 14, weight = 1.8 }: { name: GlyphName; size?: number; weight?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={weight} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={GLYPHS[name]} />
  </svg>
);

/** The steps there are to add, as every + offers them. */
const PICK: Record<FactoryStepKind, { group: "Make" | "Check" | "Decide"; title: string; says: string; icon: GlyphName }> = {
  plan: { group: "Make", title: "Plan it", says: "Say what will change first", icon: "plan" },
  code: { group: "Make", title: "Build it", says: "Write or change the code", icon: "code" },
  reproduce: { group: "Make", title: "Show the bug", says: "Make it happen in the app", icon: "reproduce" },
  test: { group: "Make", title: "Write a test", says: "So it keeps working", icon: "test" },
  custom: { group: "Make", title: "Make your own", says: "Say it in your words", icon: "plus" },
  walk: { group: "Check", title: "Check it", says: "Try it, then try to break it", icon: "walk" },
  review: { group: "Check", title: "Second opinion", says: "Fresh eyes on the change", icon: "review" },
  security: { group: "Check", title: "Security check", says: "Look for ways in", icon: "security" },
  command: { group: "Check", title: "Run a command", says: "Such as your tests", icon: "command" },
  branch: { group: "Decide", title: "Yes or no", says: "Small and safe, or not?", icon: "line" },
  ask: { group: "Decide", title: "Ask me", says: "Wait for your OK", icon: "inbox" },
  merge: { group: "Decide", title: "Merge it", says: "Put it in your project", icon: "merge" },
};
/** A card's one line for the instructions a step comes with, which say more than fits; the person's own are said by their first sentence. */
const SHORT = new Map<string, string>([
  [STEP_START.plan.does, "Splits up what is big"],
  [STEP_START.code.does, "In a separate copy of the code"],
  [STEP_START.reproduce.does, "Make it happen in the running app"],
  [STEP_START.test.does, "One that fails without the change"],
  [STEP_START.walk.does, "Try it out, then try to break it"],
  [STEP_START.review.does, "Read the change with fresh eyes"],
  [STEP_START.security.does, "Look for what the change opens up"],
  ...startLines().flatMap((l) => allSteps(l.steps)).flatMap((s): [string, string][] => (s.id === "fix" ? [[s.does, "In a separate copy of the code"]] : s.id === "prove" ? [[s.does, "Try it again and try to break it"]] : s.id === "bump" ? [[s.does, "And fix what the update breaks"]] : [])),
]);
const SOURCES: Record<SourceKind, string> = { issue: "GitHub issues", checks: "Failing checks", sentry: "Sentry", linear: "Linear", packages: "Package updates", code: "Notes left in the code", you: "Added by you" };
/** What a look for work calls them where it says one couldn't be read (factory-sources.ts lookFor). */
const READ_AS: Partial<Record<SourceKind, string>> = { checks: "Checks", packages: "The code", code: "The code" };
const TEMPLATES: FlowTemplate[] = (Object.keys(PICK) as FactoryStepKind[]).map((k) => ({ key: k, title: PICK[k].title, says: PICK[k].says, group: PICK[k].group, icon: <Glyph name={PICK[k].icon} /> }));
const BUMP = allSteps(startLines().flatMap((l) => l.steps)).find((s) => s.id === "bump")?.does;
/** What a line is for, read off its own steps and what it takes, never its icon; null where that isn't clear. */
function isFor(l: FactoryLine): "build" | "fix" | "update" | null {
  const steps = allSteps(l.steps);
  if (BUMP && steps.some((s) => s.does === BUMP)) return "update";
  const shows = steps.some((s) => s.kind === "reproduce"), plans = steps.some((s) => s.kind === "plan");
  // Showing the bug first says so; with a plan as well, only where nothing but trouble comes to it by itself.
  if (shows) return !plans || (l.takes.length > 0 && l.takes.every((k) => ["issue", "checks", "sentry"].includes(k))) ? "fix" : null;
  return plans ? "build" : null;
}
const SOURCE_ICONS: Record<SourceKind, GlyphName> = { issue: "inbox", checks: "test", sentry: "bug", linear: "plan", packages: "tag", code: "code", you: "review" };
/** What it does, under its name on the map: its steps' own names. */
const hourWords = (h: number): string => new Date(2026, 0, 1, h).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const onTime = (e: Every): string => `${everyWords(e)}, ${hourWords(e.hour)}`;
const says = (l: FactoryLine): string => (l.off ? "Off" : l.every ? onTime(l.every) : l.steps.length ? l.steps.filter((s) => !["branch", "merge", "ask"].includes(s.kind)).slice(0, 3).map((s, i) => ((t) => (i ? lower(t) : t))((s.title || STEP_START[s.kind].title).replace(/ (it|the bug)$/, ""))).join(", ") || "Asks you" : "No steps yet");
const ICONS = [["bug", "Bug"], ["bolt", "Bolt"], ["reload", "Reload"], ["line", "Path"]] as const;
/** The canvas's own first card; no step has this id (they are cleanLine's word characters). */
const START = "~start";
const PATHS_DEEP = 3;
const lower = (s: string) => (/^(GitHub|Sentry|Linear)/.test(s) ? s : s.toLowerCase());
const listed = (kinds: readonly SourceKind[]) => kinds.map((k, i) => (i ? lower(SOURCES[k]) : SOURCES[k])).join(", ");
/** The first sentence of what a step does: its card's one line. */
const gist = (s: string) => s.trim().split(/(?<=[.!?:])\s|\n/)[0]!.replace(/[.:]$/, "");
const fresh = () => `s${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;

const IN_RULES = "You decide what that means in Rules";
function asks(on: BranchOn | undefined): string {
  if (on?.by === "files") return on.globs.length ? `Touches ${on.globs.join(", ")}` : "Pick the files it asks about";
  if (on?.by === "source") return on.kinds.length ? `Came from ${on.kinds.map((k) => lower(SOURCES[k])).join(", ")}` : "Pick where the work comes from";
  return IN_RULES;
}
/** Where a failed check goes back to unless the person says otherwise: the nearest step before it that writes. */
const writer = (earlier: readonly FactoryStep[]) => [...earlier].reverse().find((s) => s.kind === "code" || s.kind === "custom");

/** The same line, whatever its time and the order its fields were set in. */
const plain = (v: unknown): unknown => (Array.isArray(v) ? v.map(plain) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, plain(x)])) : v);
const print = (l: FactoryLine | undefined) => (l ? JSON.stringify(plain({ ...l, updated: 0 })) : "");

const mapSteps = (steps: readonly FactoryStep[], f: (s: FactoryStep) => FactoryStep): FactoryStep[] => steps.map((s) => ((x) => (x.paths ? { ...x, paths: x.paths.map((p) => ({ ...p, steps: mapSteps(p.steps, f) })) as [FactoryPath, FactoryPath] } : x))(f(s)));

/** One line's changes since it was saved. `last` joins the letters of one field into one undo. */
interface Draft { saved: string; past: FactoryLine[]; now: FactoryLine; next: FactoryLine[]; last?: { key: string; at: number } }

export function LineTab({ identity, view, reload, patch, actions, onDirty, go }: TabProps) {
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [at, setAt] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState<"" | "save" | "test" | "remove" | "newest">("");
  const [err, setErr] = useState("");
  /** Why the last Save didn't take one, and whether that is because it was saved from somewhere else since. */
  const [refused, setRefused] = useState<{ id: string; text: string; stale: boolean } | null>(null);
  const [menu, setMenu] = useState<{ at: { x: number; y: number }; items: MenuItem[] } | null>(null);
  /** A step of the person's own being named, and where it will go. */
  const [own, setOwn] = useState<FlowSlot | null>(null);
  /** A new one being said, and what was typed so far. */
  const [making, setMaking] = useState(false);
  const [wish, setWish] = useState("");
  const [test, setTest] = useState<{ line: string; item: FactoryItem } | null>(null);
  const [confirm, confirmBox] = useConfirm();
  const nameField = useRef<HTMLInputElement>(null);
  const { state: machine } = useMachine(identity);

  // ── The lines and their drafts ──
  /** As they are now, for what waits on an answer; and whether this page is still here to use it. */
  const latest = useRef(drafts);
  latest.current = drafts;
  const onPage = useRef(true);
  useEffect(() => ((onPage.current = true), () => void (onPage.current = false)), []);
  const saved = new Map(view.lines.map((l) => [l.id, l]));
  const isDirty = (id: string) => ((d) => !!d && print(d.now) !== d.saved)(drafts[id]);
  /** As it stands here: its draft, or as saved, which another window may have changed since. */
  const nowOf = (id: string): FactoryLine | undefined => (isDirty(id) ? drafts[id]!.now : (saved.get(id) ?? undefined));
  const ids = [...view.lines.map((l) => l.id), ...Object.keys(drafts).filter((id) => !saved.has(id) && isDirty(id))];
  const lines = ids.map((id) => nowOf(id)!);
  /** The one that is open; none is the whole map. */
  const line = nowOf(at);
  const dirty = ids.filter(isDirty);
  const anyDirty = dirty.length > 0;
  useEffect(() => onDirty(anyDirty), [anyDirty, onDirty]);
  useEffect(() => () => onDirty(false), [onDirty]);

  const edit = (f: (l: FactoryLine) => FactoryLine, key = "", of = line) => {
    if (!of) return;
    const id = of.id;
    setErr("");
    if (!isDirty(id)) setRefused((r) => (r?.id === id ? null : r)); // It starts again from how it is saved now.
    if (!running) setTest(null); // What a finished test found was about the line as it was.
    setDrafts((all) => {
      const server = saved.get(id), d0 = all[id];
      const changed = !!d0 && print(d0.now) !== d0.saved;
      const d: Draft = d0 && (changed || !server || print(server) === d0.saved) ? d0 : { saved: print(server), past: [], now: server ?? of, next: [] };
      const now = f(d.now);
      if (now === d.now || print(now) === print(d.now)) return all;
      const joins = !!key && d.last?.key === key && Date.now() - d.last.at < 1200;
      return { ...all, [id]: { ...d, past: joins ? d.past : [...d.past.slice(-99), d.now], now, next: [], ...(key ? { last: { key, at: Date.now() } } : { last: undefined }) } };
    });
  };
  const draft = line && drafts[line.id];
  const step = (by: "undo" | "redo") => {
    if (!line || !(by === "undo" ? canUndo : canRedo)) return;
    if (!running) setTest(null);
    setDrafts((all) => {
      const d = all[line.id];
      const to = by === "undo" ? d?.past.at(-1) : d?.next[0];
      if (!d || !to) return all;
      return { ...all, [line.id]: by === "undo" ? { ...d, past: d.past.slice(0, -1), now: to, next: [d.now, ...d.next], last: undefined } : { ...d, past: [...d.past, d.now], now: to, next: d.next.slice(1), last: undefined } };
    });
  };
  // A new line's first state isn't undone: that would be a line that isn't there.
  // Nor is one saved from another window since: undoing past it would bring back what that one replaced.
  const mine = !!line && !!draft && (isDirty(line.id) || print(saved.get(line.id)) === draft.saved);
  const canUndo = mine && !!draft?.past.length, canRedo = mine && !!draft?.next.length;
  const keys = useRef(step);
  keys.current = step;
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !(e.metaKey || e.ctrlKey) || e.altKey || e.key.toLowerCase() !== "z") return;
      if ((e.target as Element | null)?.closest?.("input, textarea, [contenteditable], dialog, [role=dialog]")) return;
      e.preventDefault();
      keys.current(e.shiftKey ? "redo" : "undo");
    };
    addEventListener("keydown", on);
    return () => removeEventListener("keydown", on);
  }, []);

  const open = (id: string, step: string | null = null) => (setAt(id), setPicked(step), setErr(""));
  const add = (l: FactoryLine) => {
    setDrafts((all) => ({ ...all, [l.id]: { saved: "", past: [], now: l, next: [] } }));
    open(l.id);
    setTimeout(() => nameField.current?.select(), 60);
  };
  const free = (name: string) => {
    let n = name;
    for (let i = 2; lines.some((l) => l.name === n); i++) n = `${name} ${i}`;
    return n;
  };
  /** What stops a save, opened with the keyboard in it: the button that did it is gone. */
  const show = (id: string, step?: string) => (open(id, step ?? null), setTimeout(() => document.querySelector<HTMLElement>(".fc-line-panel :is([aria-invalid=true], textarea, input)")?.focus(), 60));
  const rename = (id: string) => (open(id), setTimeout(() => nameField.current?.select(), 60));
  const drop = (id: string) => setDrafts(({ [id]: _, ...rest }) => rest);
  const removeLine = (l: FactoryLine) => {
    const gone = () => {
      drop(l.id);
      if (line?.id === l.id) open("");
    };
    confirm({
      title: `Remove ${l.name || "this"}?`,
      body: saved.has(l.id) ? "What it already did stays under Work." : "It was never saved.",
      action: "Remove",
      danger: true,
      onConfirm: () => {
        if (!saved.has(l.id)) return gone();
        // Nothing is saved while it goes: that would make it again.
        setBusy("remove");
        void api(identity, `/api/factory/line?folder=${encodeURIComponent(view.folder)}&id=${encodeURIComponent(l.id)}`, { method: "DELETE" }).then(
          () => onPage.current && (patch((v) => ({ ...v, lines: v.lines.filter((x) => x.id !== l.id) })), gone(), setBusy("")),
          (e: Error) => onPage.current && (setErr(e.message), setBusy("")),
        );
      },
    });
  };
  /** On and off are a change like any other: Save keeps it. It opens, so what changed and the Save are in sight. */
  const turn = (l: FactoryLine) => (l.id !== line?.id && open(l.id), edit(({ off, ...x }) => (off ? x : { ...x, off: true }), "", l));
  /** What it does by the clock, once now: as it was saved. */
  const doNow = (l: FactoryLine) =>
    void api<{ item: FactoryItem }>(identity, "/api/factory/item", { method: "POST", body: JSON.stringify({ folder: view.folder, lineId: l.id, now: true }) }).then(
      ({ item }) => onPage.current && (void reload(), go("work", { item: item.id })),
      (e: Error) => onPage.current && setErr(e.message),
    );
  const mayNow = (l: FactoryLine) => !!l.every && saved.has(l.id) && !isDirty(l.id);
  const lineItems = (l: FactoryLine): MenuItem[] => [
    mayNow(l) && { label: "Do it now", icon: "zap", onSelect: () => doNow(l) },
    { label: l.off ? "Turn on" : "Turn off", icon: l.off ? "play" : "pause", onSelect: () => turn(l) },
    { label: "Rename", icon: "pencil", onSelect: () => rename(l.id) },
    { label: "Copy", icon: "copy", onSelect: () => add({ ...l, id: fresh(), name: free(`${l.name} copy`), updated: 0 }) },
    { label: "Remove", icon: "trash", danger: true, disabled: !!busy, onSelect: () => removeLine(l) },
  ];

  /** Every changed line, one after the other, as it is when its turn comes; what is typed after that stays a draft. False when it
   *  didn't all go, and when the page was left meanwhile: the rest was left unsaved with it. One saved from somewhere else since
   *  doesn't keep the others from being saved. */
  const save = async (): Promise<boolean> => {
    setBusy("save");
    setErr("");
    setRefused(null);
    let going = "", ok = true;
    const no = (e: unknown, stale: boolean) => {
      const [id, text] = [going, (e as Error).message];
      ok = false;
      setRefused((r) => r ?? { id, text, stale });
    };
    try {
      for (const id of dirty) {
        going = id;
        const d = latest.current[id];
        if (!d || print(d.now) === d.saved) continue; // Removed, or put back as it was, since.
        if (lineProblems(d.now).length) {
          ok = false; // Typed while the ones before it were saved; the page says what is wrong.
          continue;
        }
        const sent = d.now;
        // An undo or our own last save leaves an older time on it: what counts is whether it was changed from what is saved now.
        const was = saved.get(id);
        const line = was && print(was) === d.saved ? { ...sent, updated: was.updated } : sent;
        let kept: FactoryLine;
        try {
          ({ line: kept } = await api<{ line: FactoryLine }>(identity, "/api/factory/line", { method: "PUT", body: JSON.stringify({ folder: view.folder, line }) }));
        } catch (e) {
          if (!onPage.current) return false;
          if ((e as { status?: number }).status !== 409) throw e;
          no(e, true);
          continue;
        }
        if (!onPage.current) return false;
        patch((v) => ({ ...v, lines: v.lines.some((l) => l.id === id) ? v.lines.map((l) => (l.id === id ? kept : l)) : [...v.lines, kept] }));
        setDrafts((all) => ((d) => (d ? { ...all, [id]: { ...d, saved: print(kept), now: print(d.now) === print(sent) ? kept : d.now } } : all))(all[id]));
      }
    } catch (e) {
      if (onPage.current) no(e, false);
      ok = false;
    } finally {
      if (onPage.current) setBusy("");
    }
    return ok;
  };
  /** How one saved from somewhere else is now, in place of the changes here. Those stay until it has been read. */
  const newest = async (id: string) => {
    setBusy("newest");
    const had = latest.current[id]?.now;
    try {
      const v = await api<FactoryView>(identity, `/api/factory?folder=${encodeURIComponent(view.folder)}`);
      if (!onPage.current) return;
      patch(() => v);
      // Typed on while it was read: that isn't what they said may go.
      if (latest.current[id]?.now !== had) return;
      drop(id);
      setRefused(null);
      open(id);
    } catch (e) {
      if (onPage.current) setRefused({ id, text: (e as Error).message, stale: true });
    } finally {
      if (onPage.current) setBusy("");
    }
  };

  // ── Testing it on a past fix ──
  const seen = test && view.items.find((i) => i.id === test.item.id);
  // Kept as last seen: a finished one may leave the page's list, and would read as still going.
  useEffect(() => {
    if (seen) setTest((t) => (t && t.item.id === seen.id && t.item !== seen ? { ...t, item: seen } : t));
  }, [seen]);
  // One still going is found again after another tab was looked at.
  const under = view.items.find((i) => i.test && ["queued", "working"].includes(i.state));
  useEffect(() => {
    if (under) setTest((t) => (t?.item.id === under.id ? t : { line: under.lineId, item: under }));
  }, [under]);
  const going = test && test.line === line?.id ? (seen ?? test.item) : null;
  const running = !!going && ["queued", "working"].includes(going.state);
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => void reload(), 1500);
    return () => clearInterval(t);
  }, [running, reload]);
  const startTest = async () => {
    if (!line || (dirty.length && !(await save()))) return;
    setBusy("test");
    setPicked(null);
    try {
      const { item } = await api<{ item: FactoryItem }>(identity, "/api/factory/line/test", { method: "POST", body: JSON.stringify({ folder: view.folder, lineId: line.id }) });
      if (!onPage.current) return;
      setTest({ line: line.id, item });
      void reload();
    } catch (e) {
      if (onPage.current) setErr((e as Error).message);
    } finally {
      if (onPage.current) setBusy("");
    }
  };
  const stopTest = () =>
    going &&
    void api<{ item: FactoryItem }>(identity, "/api/factory/item/act", { method: "POST", body: JSON.stringify({ folder: view.folder, id: going.id, act: "stop" }) }).then(
      () => void (onPage.current && reload()),
      (e: Error) => onPage.current && setErr(e.message),
    );
  const status = useMemo(() => {
    const out: Record<string, FlowStatus> = {};
    if (!going || !line) return out;
    for (const r of going.runs) out[r.id] = r.state === "waiting" ? "idle" : r.state;
    for (const s of allSteps(line.steps)) for (const p of s.paths ?? []) if (p.steps.length && p.steps.every((x) => out[x.id] === "skipped")) out[p.id] = "skipped";
    return out;
  }, [going, line]);

  // ── The tools here ──
  const here = machine.tools.filter((t) => t.path && !t.unavailable && t.loggedIn !== false).map((t) => t.tool);
  const all = line ? allSteps(line.steps) : [];
  const chosen = all.find((s) => s.id === picked);
  const modelsOf = useEngineModelLists(chosen?.tool ? [chosen.tool] : [], identity);
  const problems = line ? lineProblems(line) : [];

  // The work furthest along on each now: its steps carry a quiet tick or a turning ring. A piece's plan is the one it was split from.
  const lives = useMemo(() => {
    const far = (i: FactoryItem) => i.runs.filter((r) => r.state === "done").length;
    const by = new Map<string, { title: string; runs: FactoryItem["runs"] }>();
    for (const i of view.items.filter((x) => !x.test && x.state === "working" && !x.waits && x.runs.some((r) => r.state === "running")).sort((a, b) => far(b) - far(a)))
      if (!by.has(i.lineId)) by.set(i.lineId, { title: i.title, runs: [...(view.items.find((x) => x.id === i.of)?.runs ?? []), ...i.runs] });
    return by;
  }, [view.items]);
  const live = line && lives.get(line.id);

  // ── The steps as the canvas draws them ──
  const flow = useMemo((): FlowStep[] => {
    if (!line) return [];
    const known = new Set(all.map((s) => s.id));
    const clip = all.some((s) => s.proof?.clip);
    const card = (s: FactoryStep): FlowStep => {
      const wrong = problems.find((p) => p.step === s.id)?.text;
      const run = live?.runs.findLast((r) => r.id === s.id)?.state;
      const own = isAgentStep(s.kind) && s.tool;
      const short = SHORT.get(s.does.trim());
      const does = s.kind === "plan" && short && s.askAfter ? "Asks you first, splits up what is big" : (short ?? gist(s.does));
      return {
        id: s.id,
        kind: s.kind === "branch" ? "branch" : s.kind === "ask" ? "wait" : own ? "agent" : "action",
        title: s.title || STEP_START[s.kind].title,
        icon: own ? <EngineMark tool={s.tool!} size={14} /> : <Glyph name={s.kind === "ask" ? "review" : PICK[s.kind].icon} />,
        ...(own
          ? { detail: ENGINE_NAMES[s.tool!], note: does }
          : s.kind === "branch"
            ? { detail: asks(s.on) }
            : s.kind === "merge"
              ? { detail: view.limits.mergeOn ? "Once your checks pass" : "When you say so", last: true }
              : s.kind === "ask"
                ? { detail: s.does.trim() === STEP_START.ask.does ? (clip ? "With before and after" : "Before it goes on") : does, tone: "need" as const }
                : { detail: does }),
        ...(wrong ? { problem: wrong } : {}),
        ...(run === "done" || run === "running" ? { mark: { state: run, says: run === "done" ? `Done for ${live!.title}` : `Working on ${live!.title}` } } : {}),
        ...(isJudge(s.kind) && s.back && known.has(s.back) ? { back: { to: s.back, label: "Tries again" } } : {}),
        ...(s.paths ? { paths: s.paths.map((p) => ({ id: p.id, label: p.label, steps: p.steps.map(card) })) } : {}),
      };
    };
    const from = line.off ? [] : line.takes.filter((k) => letsIn(view.limits, k));
    const to = isFor(line), timed = line.off ? undefined : line.every;
    const comes = to === "fix" ? "A bug comes in" : to === "update" ? "An old package" : to === "build" && !from.length ? "You say what to build" : "Work comes in";
    // A line kept with steps after an If / else is drawn as the first change will put it: with them in its first path.
    return settleFlow([{ id: START, kind: "trigger", title: timed ? everyWords(timed) : comes, icon: <Glyph name={timed ? "clock" : "inbox"} />, detail: timed ? [`At ${hourWords(timed.hour)}`, ...(from.length ? [lower(listed(from))] : [])].join(", ") : from.length ? listed(from) : to === "build" ? "In your own words" : "Only what you give it" }, ...line.steps.map(card)]);
  }, [line, live, view.limits]); // eslint-disable-line react-hooks/exhaustive-deps
  /** The canvas's order put back on the line's own steps. */
  const rebuilt = (steps: readonly FactoryStep[], next: FlowStep[], extra?: FactoryStep): FactoryStep[] => {
    const mine = new Map(allSteps(steps).map((s) => [s.id, s]));
    if (extra) mine.set(extra.id, extra);
    const back = (list: FlowStep[]): FactoryStep[] =>
      list.flatMap((f) => {
        const s = mine.get(f.id);
        return s ? [s.paths && f.paths ? { ...s, paths: s.paths.map((p, i) => ({ ...p, steps: back(f.paths![i]!.steps) })) as [FactoryPath, FactoryPath] } : s] : [];
      });
    return back(next);
  };
  const take = (next: FlowStep[], extra?: FactoryStep) => edit((l) => ({ ...l, steps: rebuilt(l.steps, next, extra) }));

  const place = (kind: FactoryStepKind, slot: FlowSlot, over: Partial<FactoryStep> = {}) => {
    if (!line) return;
    const id = fresh();
    let title = over.title || STEP_START[kind].title;
    for (let i = 2; all.some((s) => s.title === title); i++) title = `${over.title || STEP_START[kind].title} ${i}`;
    const made = newStep(kind, id, { ...over, title });
    const node: FlowStep = { id, kind: kind === "branch" ? "branch" : "action", title, ...(made.paths ? { paths: made.paths.map((p) => ({ ...p, steps: [] })) } : {}) };
    const next = insertStep(flow, slot, node);
    if (!flowFits(next, { maxSteps: STEPS_MAX, maxDepth: PATHS_DEEP })) return setErr(all.length >= STEPS_MAX ? `${STEPS_MAX} steps is the most` : "No more questions fit inside each other");
    // A judge starts out sending back to the nearest step that writes, and on another tool than that step's where there is one:
    // work isn't judged by the tool that did it (factory-model.ts startLines).
    const ahead = (before(rebuilt(line.steps, next, made), id) ?? []).reverse();
    const wrote = writer([...ahead].reverse());
    if (isJudge(kind) && wrote && !over.kind) made.back = wrote.id;
    if (kind === "plan" && !over.kind) made.askAfter = true;
    if (isAgentStep(kind) && !over.tool) {
      const usual = ahead.find((s) => s.tool)?.tool ?? all.find((s) => s.tool)?.tool ?? here[0] ?? "claude";
      made.tool = isJudge(kind) && wrote ? (here.find((t) => t !== wrote.tool) ?? usual) : isJudge(kind) ? usual : (all.find((s) => s.kind === "code" && s.tool)?.tool ?? usual);
    }
    take(next, made);
    setPicked(id);
  };
  const onAdd = (key: string, slot: FlowSlot) => (key === "custom" ? setOwn(slot) : place(key as FactoryStepKind, slot));

  const set = (id: string, over: Partial<FactoryStep>, key?: string) => edit((l) => ({ ...l, steps: mapSteps(l.steps, (s) => (s.id === id ? { ...s, ...over } : s)) }), key && `${id} ${key}`);
  const move = (id: string, by: 1 | -1) => {
    const next = moveStep(flow, id, by);
    if (next !== flow && flowFits(next, { maxDepth: PATHS_DEEP })) take(next);
  };
  const twin = (s: FactoryStep) => {
    const p = slotOf(flow, s.id)!;
    const { id: _, paths: _p, ...rest } = s;
    place(s.kind, s.kind === "merge" ? p : { path: p.path, at: p.at + 1 }, rest);
  };
  const stepItems = (s: FactoryStep) => {
    const can = (by: 1 | -1) => ((n) => n !== flow && flowFits(n, { maxDepth: PATHS_DEEP }))(moveStep(flow, s.id, by));
    return [
      { label: "Move earlier", icon: "arrowUp" as const, disabled: !can(-1), onSelect: () => move(s.id, -1) },
      { label: "Move later", icon: "arrowDown" as const, disabled: !can(1), onSelect: () => move(s.id, 1) },
      // An If / else ends its list, so a second one has no place beside it.
      ...(s.kind === "branch" ? [] : [{ label: "Copy", icon: "copy" as const, disabled: all.length >= STEPS_MAX, onSelect: () => twin(s) }]),
      { label: "Remove", icon: "trash" as const, danger: true, onSelect: () => (setPicked(null), take(removeStep(flow, s.id))) },
    ];
  };
  /** The first thing in the way of saving: every changed one is saved at once, so it may be in one that isn't open. */
  const wrong = lines.flatMap((l) => (isDirty(l.id) ? lineProblems(l).slice(0, 1).map((p) => ({ l, ...p })) : []));
  const block = wrong.find((w) => w.l.id === line?.id) ?? wrong[0];
  const named = (id: string, text: string) => (id === line?.id ? text : `${lines.find((l) => l.id === id)?.name || "No name yet"}: ${text}`);
  const cant = block && `Can't save yet. ${named(block.l.id, block.text)}`;
  const noStep = problems.filter((p) => !p.step && p.text !== (block?.l.id === line?.id ? block?.text : undefined));
  const no = refused && isDirty(refused.id) ? refused : null;

  // ── The map ──
  const [moved, put] = useState<Moved>(() => readMoved(view.folder));
  /** Something is being dragged: nothing glides after it. */
  const [still, setStill] = useState(false);
  const setMoved = (f: (m: Moved) => Moved, done: boolean) => {
    setStill(!done);
    put((was) => {
      if (!done) return f(was);
      // Put back where it stood, by hand or with Esc, is not moved.
      const now = Object.fromEntries(Object.entries(f(was)).filter(([, p]) => Math.hypot(p.x, p.y) >= 1));
      keepMoved(view.folder, now);
      return now;
    });
  };
  const without = (m: Moved, gone: (id: string) => boolean) => Object.fromEntries(Object.entries(m).filter(([id]) => !gone(id)));
  /** Where the step being dragged was picked up. */
  const picks = useRef<{ id: string; at: { x: number; y: number } } | null>(null);
  /** Work waiting for the person that is looked at on the map. */
  const [looked, setLooked] = useState<string | null>(null);
  // Something in pieces waits as the piece that does: that one is what there is to look at.
  const needs = view.items.filter((i) => i.state === "needs" && !i.test && !view.items.some((x) => x.of === i.id && x.state === "needs"));
  const look = !line ? needs.find((i) => i.id === looked) : undefined;
  const [learn, setLearn] = useState<LearnView | null>(null);
  useEffect(() => {
    let here = true;
    api<LearnView>(identity, `/api/factory/learn?folder=${encodeURIComponent(view.folder)}`).then((l) => here && setLearn(l), () => {});
    return () => void (here = false);
  }, [identity, view.folder]);
  const kept = learn?.checks.filter((c) => c.state === "kept") ?? [], caught = kept.reduce((n, c) => n + c.caught, 0);

  const own1 = (id: string) => `step:${line?.id}:${id}`;
  const stepsMoved = Object.fromEntries(Object.entries(moved).flatMap(([k, p]) => (line && k.startsWith(own1("")) ? [[k.slice(own1("").length), p]] : [])));
  const plainFlow = line ? drawFlow(flow) : null, drawn = line ? drawFlow(flow, stepsMoved) : null;
  const jobsOf = (l: FactoryLine) => view.items.filter((i) => i.lineId === l.id && i.state === "working" && isWork(i));
  const taken = SOURCES_READ.filter((k) => k !== "you" && lines.some((l) => l.takes.includes(k)));
  const asked = buildLine(lines);
  const drawing: MapIn = {
    sources: [...(asked ? [{ id: "src:you", to: [`line:${asked.id}`] }] : []), ...taken.map((k) => ({ id: `src:${k}`, to: lines.filter((l) => l.takes.includes(k)).map((l) => `line:${l.id}`) }))],
    lines: lines.map((l) => {
      const jobs = jobsOf(l).length;
      return l.id === line?.id ? { id: `line:${l.id}`, w: plainFlow!.box.w + 56, h: plainFlow!.box.h + 84 } : { id: `line:${l.id}`, h: lineHigh(l.steps.length, Math.min(2, jobs), jobs > 2) };
    }),
    extra: { id: "new", h: 52 },
    rules: true,
    ends: [{ id: "done", w: 224, h: 52 }, { id: "turn", w: 224, h: 52 + (needs.length ? 5 + Math.min(3, needs.length) * 34 : 0) }],
    learned: { id: "learned", w: 244, h: 52 },
  };
  const at0 = layoutMap(drawing, moved);
  /** The opened one grows around its steps, wherever they were dragged. */
  const home = line && at0.boxes[`line:${line.id}`], sheet = home && { x: home.x + 28 - plainFlow!.box.x, y: home.y + 60 - plainFlow!.box.y };
  const boxes = !home ? at0.boxes : grow(at0.boxes, layoutMap(drawing).boxes, `line:${line.id}`, around([home, { ...drawn!.box, x: drawn!.box.x + sheet!.x - 28, y: drawn!.box.y + sheet!.y - 60, w: drawn!.box.w + 56, h: drawn!.box.h + 84 }]));
  const all1 = around([at0.all, ...Object.values(boxes)]);
  /** What the looked at work went through; the rest steps back. */
  const lit = look && new Set([`src:${look.source.kind}`, `line:${look.lineId}`, "rules", "turn"]);
  const dim = (...of: string[]) => !!lit && !of.every((id) => lit.has(id));
  const wires: Wire[] = [];
  const wire = (from: string, to: string, w: { d: string; mid: { x: number; y: number } }, o: Partial<Wire> = {}) => wires.push({ id: `${from}>${to}`, ...w, dim: dim(from, to), live: !!lit && !dim(from, to), ...o });
  for (const l of lines) {
    const id = `line:${l.id}`, box = boxes[id]!, first = l.id === line?.id ? drawn!.nodes[0]! : null;
    const into = first ? { x: first.x + sheet!.x, y: first.y + first.h / 2 + sheet!.y } : leftOf(box);
    for (const k of [...(l === asked ? (["you"] as const) : []), ...taken.filter((k) => l.takes.includes(k))]) {
      const off = k !== "you" && (l.off || !letsIn(view.limits, k)), going = jobsOf(l).some((i) => i.source.kind === k && !i.waits);
      wire(`src:${k}`, id, across(rightOf(boxes[`src:${k}`]!), into), { dash: off || undefined, dim: off || dim(`src:${k}`, id), ...(lit ? {} : { live: going && !off }) });
    }
    if (l.steps.length) wire(id, "rules", across(rightOf(box), leftOf(boxes.rules!)), { dim: dim(id, "rules") || (!!line && l !== line) });
  }
  if (lines.length) {
    const { mergeOn } = view.limits;
    if (mergeOn) wire("rules", "done", across(rightOf(boxes.rules!), leftOf(boxes.done!)), { label: "Small and safe" });
    wire("rules", "turn", across(rightOf(boxes.rules!), leftOf(boxes.turn!)), { label: mergeOn ? "The rest" : "Everything" });
    wire("turn", "done", curve(topOf(boxes.turn!), { x: 0, y: -30 }, footOf(boxes.done!), { x: 0, y: 30 }), { label: "You merge" });
    wire("turn", "learned", curve(footOf(boxes.turn!), { x: 0, y: 80 }, rightOf(boxes.learned!), { x: 70, y: 0 }), { label: "You correct it", dash: true });
    const { group } = at0, col = around(lines.map((l) => boxes[`line:${l.id}`]!)), side = Math.max(group.x + group.w, col.x + col.w), low = leftOf(boxes.learned!);
    wire("learned", "lines", curve(low, { x: -56, y: 0 }, { x: line ? col.x + col.w : side, y: Math.max(group.y + 24, Math.min(low.y, Math.max(group.y + group.h, col.y + col.h) - 28)) }, { x: 56, y: 0 }), { label: "Gets better", dash: true });
  }
  const mini: MiniBox[] = Object.entries(boxes).map(([id, b]) => ({ id, ...b, tone: id === "turn" && needs.length ? "need" : id === `line:${line?.id}` || lines.some((l) => id === `line:${l.id}` && jobsOf(l).length) ? "on" : undefined }));
  const [going1, setGoing] = useState<boolean | null>(null);
  const on = going1 ?? view.on;
  const run = async () => {
    if (going1 !== null) return;
    setGoing(!on);
    setErr("");
    try {
      await api(identity, "/api/factory/run", { method: "POST", body: JSON.stringify({ folder: view.folder, on: !on }) });
      if (onPage.current) await reload();
    } catch (e) {
      if (onPage.current) setErr((e as Error).message);
    }
    if (onPage.current) setGoing(null);
  };
  const node = (id: string) => ({ id, box: boxes[id]!, moved, setMoved, "data-dim": (lit && !lit.has(id)) || undefined });
  const close = () => {
    const id = line?.id;
    open("");
    setTimeout(() => id && document.querySelector<HTMLElement>(`[data-line="${CSS.escape(id)}"] .fc-map-press`)?.focus({ preventScroll: true }), 40);
  };

  return (
    <div className="fc-line-page">
    {no && (
      <div className="fc-line-refused">
        <p role="alert">{named(no.id, no.text)}</p>
        {no.stale && <Button size="sm" variant="secondary" loading={busy === "newest"} disabled={!!busy} onClick={() => void newest(no.id)}>Replace mine with the newest</Button>}
      </div>
    )}
    <div className="fc-line">
      {actions &&
        createPortal(
          <>
            {!line ? (
              <>
                {lines.length > 0 && <Button variant="secondary" icon={<Glyph name={on ? "pause" : "play"} />} onClick={() => void run()}>{on ? "Pause" : "Start"}</Button>}
                {lines.length > 0 && !anyDirty && <Button variant="primary" icon={<Glyph name="plus" />} onClick={() => go("work", { add: true })}>Add work</Button>}
              </>
            ) : running ? (
              <Button variant="secondary" icon={<Glyph name="stop" />} onClick={stopTest}>Stop</Button>
            ) : (
              <Button variant="secondary" icon={<Glyph name="play" />} loading={busy === "test"} disabled={!line || problems.length > 0 || !!block || !!busy} title={cant ?? (problems.length ? problems[0]!.text : anyDirty ? "Saves your changes first" : undefined)} onClick={() => void startTest()}>
                Try it on past work
              </Button>
            )}
            {anyDirty && <Button variant="primary" loading={busy === "save"} disabled={!!block || !!busy} title={cant} onClick={() => void save()}>Save</Button>}
          </>,
          actions,
        )}
      {lines.length ? (
        <div className={`fc-line-canvas ${still ? "fc-map-still" : ""}`} onKeyDown={(e) => e.key === "Escape" && !e.defaultPrevented && e.currentTarget.contains(e.target as Node) && !(e.target as HTMLElement).closest('[aria-expanded="true"]') && (line ? close() : setLooked(null))}>
          <Board
            label="The whole of it"
            box={all1}
            mini={mini}
            focus={line ? { key: `line:${line.id}`, box: boxes[`line:${line.id}`]! } : { key: "map", box: all1 }}
            least={line ? 0.8 : 0.62}
            onEmpty={() => (line ? setPicked(null) : setLooked(null))}
            tidy={line ? Object.keys(stepsMoved).length > 0 : Object.keys(moved).some((k) => !k.startsWith("step:"))}
            onTidy={() => setMoved((m) => without(m, (k) => (line ? k.startsWith(own1("")) : !k.startsWith("step:"))), true)}
            corner={
              line && (canUndo || canRedo) && (
                <>
                  <IconButton variant="secondary" label="Undo" icon={<Glyph name="back" />} disabled={!canUndo} onClick={() => step("undo")} />
                  <IconButton variant="secondary" label="Redo" icon={<Glyph name="forth" />} disabled={!canRedo} onClick={() => step("redo")} />
                </>
              )
            }
            foot={
              (err || (line && (going || busy === "test" || noStep.length > 0)) || cant || (!line && view.on && view.held)) && (
                <div className="fc-line-foot">
                  {err ? (
                    <p role="alert" data-tone="bad">{err}</p>
                  ) : !line ? (
                    view.on && view.held && !cant && <p role="status"><Glyph name="pause" size={13} /><span>{view.held}</span></p>
                  ) : busy === "test" ? (
                    <p role="status"><Finding /></p>
                  ) : going ? (
                    <p>
                      <TestSays item={going} />
                      {!running && <Button size="sm" variant="ghost" onClick={() => setTest(null)}>Clear</Button>}
                    </p>
                  ) : (
                    noStep.map((p) => <p key={p.text} data-tone="need">{p.text}</p>)
                  )}
                  {cant && (
                    <p role="status" data-tone="need">
                      <span title={cant}>{cant}</span>
                      {block.l.id !== line?.id && <Button size="sm" variant="ghost" onClick={() => show(block.l.id, block.step)}>Show it</Button>}
                    </p>
                  )}
                </div>
              )
            }
          >
            {!line && <div className="fc-map-group" style={{ left: at0.group.x, top: at0.group.y, width: at0.group.w, height: at0.group.h }} />}
            <Wires wires={wires.filter((w) => !line || w.id.endsWith(`>line:${line.id}`) === false)} />
            {asked && (
              <Placed {...node("src:you")}>
                <button type="button" className="fc-map-press" data-grab="" onClick={() => go("work", { add: true })}><Head tone="on" icon={<Glyph name="review" />} title="You" says="Ask for anything" /></button>
              </Placed>
            )}
            {taken.map((k) => {
              const n = waiting(view, k), off = !letsIn(view.limits, k), blind = off ? undefined : view.missed?.find((m) => m.startsWith(`${READ_AS[k] ?? SOURCES[k]}:`));
              return (
                <Placed key={k} {...node(`src:${k}`)} data-off={off || undefined}>
                  <button type="button" className="fc-map-press" data-grab="" title={blind} onClick={() => go("limits")}><Head icon={<Glyph name={SOURCE_ICONS[k]} />} title={SOURCES[k]} says={off ? "Off in Rules" : blind ? "Couldn't be read" : n ? `${n} waiting` : "None waiting"} /></button>
                </Placed>
              );
            })}
            <nav className="fc-line-side" aria-label="What it does">
              <ul>
                {lines.map((l) => {
                  const jobs = jobsOf(l), n = jobs.length, isOpen = l.id === line?.id, id = `line:${l.id}`, name = l.name || "No name yet", run = lives.get(l.id);
                  // Off is only that it finds nothing by itself: the one that builds what you ask for still does.
                  const off = !!l.off && l !== asked;
                  return (
                    <Placed as="li" key={l.id} {...node(id)} fixed={isOpen} data-line={l.id} data-open={isOpen || undefined} data-live={(!isOpen && n > 0) || undefined} data-off={(!isOpen && off) || undefined} onContextMenu={(e) => (e.target as HTMLElement).closest(".ui-flow") || (e.preventDefault(), setMenu({ at: { x: e.clientX, y: e.clientY }, items: lineItems(l) }))}>
                      <span className="fc-map-row">
                        <button type="button" className="fc-map-press" data-grab="" aria-current={isOpen || undefined} aria-label={[name, off && "off", isDirty(l.id) && "not saved", n > 0 && `${n} working`].filter(Boolean).join(", ")} onClick={() => !isOpen && open(l.id)}>
                          <Head tone={off ? undefined : "on"} icon={<Glyph name={l.icon} />} title={<><span className="fc-line-name" title={l.name}>{name}</span>{isDirty(l.id) && <i className="fc-line-unsaved" title="Not saved" />}</>} says={isOpen ? undefined : l.off && !off ? "Only what you ask for" : says(l)} end={!isOpen && n > 0 && <Badge size="md" tone="info">{n} working</Badge>} />
                        </button>
                        {off && <button type="button" className="fc-line-on" aria-label={`Turn on ${l.name || "this"}`} onClick={() => turn(l)}>Turn on</button>}
                        <DropdownMenu align="end" aria-label={`${name}: more`} items={[
                          ...(mayNow(l) ? [{ label: "Do it now", onSelect: () => doNow(l) }] : []),
                          { label: l.off ? "Turn on" : "Turn off", onSelect: () => turn(l) },
                          { label: "Rename", onSelect: () => rename(l.id) },
                          { label: "Copy", onSelect: () => add({ ...l, id: fresh(), name: free(`${l.name} copy`), updated: 0 }) },
                          { label: "Remove", danger: true, disabled: !!busy, onSelect: () => removeLine(l) },
                        ]} trigger={({ triggerProps }) => <button type="button" {...triggerProps} className="fc-line-more" aria-label={`More for ${l.name || "this"}`}><Glyph name="dots" weight={2.6} /></button>} />
                        {isOpen && <button type="button" className="fc-map-shut" aria-label="Back to the whole map" title="Back to the whole map" onClick={close}><Glyph name="close" /></button>}
                      </span>
                      {!isOpen && l.steps.length > 0 && <Mini steps={l.steps} glyph={(s) => <Glyph name={s.kind === "ask" ? "review" : PICK[s.kind].icon} size={13} />} state={(sid) => ((r) => (r === "done" || r === "running" ? r : undefined))(run?.runs.findLast((r) => r.id === sid)?.state)} />}
                      {!isOpen && n > 0 && (
                        <div className="fc-map-jobs">
                          {jobs.slice(0, 2).map((i) => <button key={i.id} type="button" className="fc-map-job" title={i.waits ? `${i.title}: ${i.waits}` : i.title} onClick={() => go("work", { item: i.id })}>{i.waits ? <Glyph name="pause" size={12} /> : <Spinner size={12} />}<span>{i.title}</span></button>)}
                          {n > 2 && <p className="fc-map-more">{n - 2} more</p>}
                        </div>
                      )}
                    </Placed>
                  );
                })}
                <Placed as="li" {...node("new")} data-off="" className="fc-map-new">
                  <button type="button" className="fc-map-press" data-grab="" aria-haspopup="dialog" onClick={() => setMaking(true)}><Head icon={<Glyph name="plus" />} title="New workflow" says="Say what it should do" /></button>
                </Placed>
              </ul>
            </nav>
            <Placed {...node("rules")}>
              <button type="button" className="fc-map-press" data-grab="" onClick={() => go("limits")}><Head icon={<Glyph name="security" />} title="Rules" says={view.limits.mergeOn ? "Small and safe goes in" : "You say yes to each"} /></button>
            </Placed>
            <Placed {...node("done")}>
              <button type="button" className="fc-map-press" data-grab="" onClick={() => go("work")}><Head icon={<Glyph name="merge" />} title="Done" says={((n) => (n ? `${n} this week` : "None this week"))(thisWeek(view))} /></button>
            </Placed>
            <Placed {...node("turn")} data-need={needs.length ? "" : undefined} data-picked={look ? "" : undefined}>
              <Head tone={needs.length ? "need" : undefined} icon={<Glyph name="review" />} title="Your turn" says={needs.length ? `${needs.length} ready for you` : "Nothing right now"} />
              {needs.length > 0 && <div className="fc-map-jobs">{needs.slice(0, 3).map((i) => <button key={i.id} type="button" className="fc-map-job" title={i.title} aria-pressed={i.id === look?.id} onClick={() => (line && setAt(""), setLooked(i.id === look?.id ? null : i.id))}><span>{i.title}</span></button>)}</div>}
            </Placed>
            <Placed {...node("learned")}>
              <button type="button" className="fc-map-press" data-grab="" onClick={() => go("learning")}><Head tone="on" icon={<Glyph name="code" />} title="Learned" says={kept.length ? `${kept.length} ${kept.length === 1 ? "check" : "checks"}${caught ? `, caught ${caught} ${caught === 1 ? "mistake" : "mistakes"}` : ""}` : "From what you correct"} /></button>
            </Placed>
            {line && <Wires wires={wires.filter((w) => w.id.endsWith(`>line:${line.id}`))} />}
            {line && (
              <div className="fc-map-steps" style={{ left: sheet!.x, top: sheet!.y }}>
                <FlowBuilder
                  key={line.id}
                  name={line.name}
                  steps={flow}
                  at={drawn!}
                  origin={sheet!}
                  onPlace={(id, by) => setMoved((m) => ({ ...m, [own1(id)]: ((was) => ({ x: was.x + by.x, y: was.y + by.y }))((picks.current ??= { id, at: m[own1(id)] ?? { x: 0, y: 0 } }).at) }), false)}
                  onPlaced={(id, stays) => ((picks.current = null), setMoved((m) => (stays ? m : without(m, (k) => k === own1(id))), true))}
                  onStepsChange={(n) => take(n)}
                  templates={TEMPLATES}
                  onAdd={onAdd}
                  onUndo={() => step("undo")}
                  onRedo={() => step("redo")}
                  status={status}
                  selected={picked}
                  onSelect={setPicked}
                  onMenu={(id, p) => {
                    const s = all.find((x) => x.id === id);
                    if (s) (setPicked(id), setMenu({ at: p, items: stepItems(s) }));
                  }}
                  maxSteps={STEPS_MAX}
                  maxDepth={PATHS_DEEP}
                />
              </div>
            )}
          </Board>
        </div>
      ) : (
        <div className="fc-line-none">
          {err && <p role="alert">{err}</p>}
          <p>It does nothing here yet</p>
          <Button variant="primary" onClick={() => setMaking(true)}>New workflow</Button>
        </div>
      )}
      {(line || look) && (
        <aside className="fc-line-panel" aria-label={look ? look.title : chosen ? `${chosen.title} settings` : `${line!.name} settings`}>
          {look ? (
            <Waiting key={look.id} item={look} line={lines.find((l) => l.id === look.lineId)} identity={identity} view={view} patch={patch} reload={reload} onWhole={() => go("work", { item: look.id })} onClose={() => setLooked(null)} />
          ) : chosen ? (
            <StepPanel
              key={chosen.id}
              identity={identity}
              step={chosen}
              line={line!}
              tools={here}
              accounts={machine.tools.find((t) => t.tool === chosen.tool)?.accounts ?? []}
              models={chosen.tool ? modelsOf(chosen.tool) : []}
              problems={problems.filter((p) => p.step === chosen.id).map((p) => p.text)}
              items={stepItems(chosen)}
              set={(over, key) => set(chosen.id, over, key)}
            />
          ) : (
            <LinePanel key={line!.id} change={<ChangeIt identity={identity} folder={view.folder} line={line!} onChange={(made, was) => print(latest.current[was.id]?.now ?? saved.get(was.id)) === print(was) && (edit(() => made, "", was), true)} />} line={line!} limits={view.limits} field={nameField} set={(over, key) => edit((l) => ({ ...l, ...over }), key)} />
          )}
        </aside>
      )}
      {own && <OwnStep tools={here} first={all.find((s) => s.tool)?.tool ?? here[0] ?? "claude"} onClose={() => setOwn(null)} onMake={(over) => (place("custom", own, over), setOwn(null))} />}
      {making && <NewWorkflow identity={identity} folder={view.folder} lines={lines} tools={here} glyph={(n) => <Glyph name={n} />} fresh={fresh} say={wish} setSay={setWish} onClose={() => setMaking(false)} onMake={(l) => (setMaking(false), add({ ...l, name: free(l.name) }))} />}
      {menu && <ContextMenu at={menu.at} items={() => menu.items} onClose={() => setMenu(null)} />}
      {confirmBox}
    </div>
    </div>
  );
}

/** Before a try-out's first step: a past change is looked for and proven to fail without its fix, which takes as long as it takes. */
const Finding = () => <><Spinner size={13} /><span>Finding past work to try it on</span></>;

/** Where a test stands, in a badge and the step or the reason. */
function TestSays({ item }: { item: FactoryItem }) {
  const now = item.runs.find((r) => r.state === "running");
  const bad = item.runs.find((r) => r.state === "failed");
  if (item.state === "done") return <><Badge size="md" tone="success">Passed</Badge><span>{item.title}</span></>;
  if (item.state === "failed") return <><Badge size="md" tone="danger">Failed</Badge><span>{bad?.line || bad?.title || item.note || item.title}</span></>;
  if (item.state === "stopped") return <><Badge size="md">Stopped</Badge><span>{item.title}</span></>;
  if (item.state === "needs") return <><Badge size="md" tone="warning">Needs you</Badge><span>{item.needs?.text ?? item.title}</span></>;
  return now ? <><Badge size="md" tone="info">Running</Badge><span>{now.title}</span></> : item.runs.some((r) => r.state === "done") ? <><Badge size="md" tone="info">Running</Badge><span>{item.title}</span></> : <Finding />;
}

const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="fc-line-field">
    <span>{label}</span>
    {children}
  </div>
);

/** The two most people have; every other tool is behind Other. */
const TILES: EngineTool[] = ["claude", "codex"];
const PROOF = [["clip", "Before and after", "film"], ["test", "A test", "test"], ["themes", "Light and dark", "themes"]] as const;

/** One step: who does it, what to do, what comes back, and the rest under More options. */
function StepPanel({ identity, step: s, line, tools, accounts, models, problems, items, set }: { identity: Identity; step: FactoryStep; line: FactoryLine; tools: EngineTool[]; accounts: { id: string; label: string; loggedIn: boolean | null }[]; models: readonly { id: string; label: string; blurb?: string; group?: string }[]; problems: string[]; items: { label: string; danger?: boolean; disabled?: boolean; onSelect: () => void }[]; set: (over: Partial<FactoryStep>, key?: string) => void }) {
  const agent = isAgentStep(s.kind), judge = isJudge(s.kind);
  const earlier = (before(line.steps, s.id) ?? []).filter((x) => isAgentStep(x.kind));
  // Closed while everything in it is as it came, so nothing the person set, and nothing a move broke, is out of sight.
  const theirs = !!(s.account || s.model || s.effort || s.uses?.length || s.onLimit === "ask" || !!s.askAfter !== (s.kind === "plan")) || (judge && s.back !== writer(earlier)?.id) || (s.kind === "branch" && !!s.on && s.on.by !== "risk");
  const [more, setMore] = useState(theirs);
  useEffect(() => { if (theirs) setMore(true); }, [theirs]);
  const moreId = useId();
  return (
    <>
      <header>
        <span className="fc-line-tile" data-tone={s.kind === "ask" ? "need" : undefined}>{agent && s.tool ? <EngineMark tool={s.tool} size={14} /> : <Glyph name={s.kind === "ask" ? "review" : PICK[s.kind].icon} />}</span>
        <TextField className="fc-line-title" size="sm" aria-label="Step's name" value={s.title} maxLength={60} placeholder={STEP_START[s.kind].title} onChange={(e) => set({ title: e.target.value }, "title")} onBlur={() => !s.title.trim() && set({ title: STEP_START[s.kind].title }, "title")} />
        <DropdownMenu align="end" aria-label={`${s.title}: more`} items={items.map(({ label, danger, disabled, onSelect }) => ({ label, danger, disabled, onSelect }))} trigger={({ triggerProps }) => <button type="button" {...triggerProps} className="fc-line-dots" aria-label={`More for ${s.title || "this step"}`}><Glyph name="dots" size={16} weight={2.6} /></button>} />
      </header>
      {problems.length > 0 && <div className="fc-line-problem">{problems.map((p) => <p key={p}>{p}</p>)}</div>}
      {agent && <Who tool={s.tool} tools={tools} onPick={(t) => t !== s.tool && set({ tool: t, account: undefined, model: undefined, effort: s.effort && EFFORT_LEVELS[t] && stepEfforts(t).includes(s.effort) ? s.effort : undefined })} />}
      {(agent || s.kind === "command" || s.kind === "ask") && (
        <section>
          <span className="fc-line-head">{s.kind === "command" ? "What to run" : s.kind === "ask" ? "What it asks you" : "What to do"}</span>
          <TextArea className={s.kind === "command" ? "fc-line-mono" : undefined} aria-label={s.kind === "command" ? "What to run" : s.kind === "ask" ? "What it asks you" : "What to do"} value={s.does} minRows={s.kind === "command" ? 1 : 2} maxRows={12} maxLength={8000} spellCheck={s.kind !== "command"} placeholder={s.kind === "command" ? "npm test" : "Say it as you would to a person"} onChange={(e) => set({ does: e.target.value }, "does")} />
        </section>
      )}
      {agent && <Proof value={s.proof} set={(proof) => set({ proof })} />}
      {s.kind === "merge" && <section><p className="fc-line-say">You decide in Rules what may go in without you.</p></section>}
      {s.kind === "branch" && <section><p className="fc-line-say">{asks(s.on)}</p></section>}
      {judge && s.back && (
        <section>
          <Row label={isFor(line) === "fix" ? "If it isn't fixed, try again" : "If it isn't right, try again"}>
            <NumberInput size="sm" className="fc-line-num" unit="×" aria-label="Times to try again" min={1} max={TRIES_MAX} value={s.tries ?? 3} onValueChange={(n) => n !== null && set({ tries: n }, "tries")} />
          </Row>
        </section>
      )}
      {s.kind !== "merge" && s.kind !== "ask" && (
        <section className="fc-line-more-options">
          <button type="button" aria-expanded={more} aria-controls={moreId} onClick={() => setMore((x) => !x)}>
            More options
            <Glyph name="chevron" />
          </button>
          {more && (
            <div id={moreId}>
              {agent && s.tool && <Tuning identity={identity} step={s} tool={s.tool} accounts={accounts} models={models} set={set} />}
              {s.kind === "branch" && s.paths && <BranchFields step={s} set={set} />}
              {judge && (
                <Row label="Goes back to">
                  <Select size="sm" aria-label="Goes back to" placeholder="Pick a step" value={s.back && !earlier.some((x) => x.id === s.back) ? null : (s.back ?? "")} options={[...earlier.map((x) => ({ value: x.id, label: x.title, icon: <Glyph name="back" /> })), { value: "", label: "Nowhere, ask me" }]} onChange={(b) => set({ back: b || undefined })} />
                </Row>
              )}
              {s.kind !== "branch" && <Switch className="fc-line-quiet" size="sm" placement="end" label="Ask me after" checked={!!s.askAfter} onChange={(e) => set({ askAfter: e.target.checked || undefined })} />}
            </div>
          )}
        </section>
      )}
    </>
  );
}

/** Who does it, as logos. One that isn't on this computer can't be picked, but stays as it is where it was already. */
function Who({ tool, tools, onPick }: { tool?: EngineTool; tools: EngineTool[]; onPick: (t: EngineTool) => void }) {
  const missing = (t: EngineTool) => tools.length > 0 && !tools.includes(t);
  const other = tool && !TILES.includes(tool) ? tool : undefined;
  const rest = [...new Set([...tools, ...(other ? [other] : [])])].filter((t) => !TILES.includes(t));
  return (
    <section>
      <span className="fc-line-head">Who does it</span>
      <div className="fc-line-who" role="group" aria-label="Who does it">
        {TILES.map((t) => (
          <button key={t} type="button" aria-label={ENGINE_NAMES[t]} aria-pressed={t === tool} disabled={missing(t) && t !== tool} title={missing(t) ? "Not ready on this computer" : undefined} onClick={() => onPick(t)}>
            <EngineMark tool={t} size={20} />
            <span>{ENGINE_NAMES[t]}</span>
          </button>
        ))}
        <DropdownMenu align="end" aria-label="Other tools" empty="No other tool on this computer" items={rest.map((t) => ({ label: ENGINE_NAMES[t], logo: <EngineMark tool={t} size={14} />, checked: t === tool, ...(missing(t) ? { description: "Not ready on this computer" } : {}), onSelect: () => onPick(t) }))} trigger={({ triggerProps }) => (
          <button type="button" {...triggerProps} data-on={other ? "" : undefined} aria-label={other ? `${ENGINE_NAMES[other]}, pick another` : "Other"} title={other && missing(other) ? "Not ready on this computer" : undefined}>
            {other ? <EngineMark tool={other} size={20} /> : <Glyph name="dots" size={20} weight={2.4} />}
            <span>{other ? ENGINE_NAMES[other] : "Other"}</span>
          </button>
        )} />
      </div>
    </section>
  );
}

/** What it must hand in, as chips: a press takes one off, Add offers what isn't there. */
function Proof({ value, set }: { value?: StepProof; set: (p: StepProof) => void }) {
  const row = useRef<HTMLDivElement>(null);
  const p: StepProof = value ?? { test: false, clip: false, themes: false };
  const off = PROOF.filter(([k]) => !p[k]);
  // The button pressed is gone after it: the last one left takes the keyboard.
  const turn = (k: keyof StepProof, on: boolean) => (set({ ...p, [k]: on }), setTimeout(() => [...(row.current?.querySelectorAll("button") ?? [])].at(-1)?.focus()));
  return (
    <section>
      <span className="fc-line-head">What you get to see</span>
      <div ref={row} className="fc-line-chips">
        {PROOF.filter(([k]) => p[k]).map(([k, label, icon]) => (
          <button key={k} type="button" className="fc-line-chip" aria-label={`Take off ${label}`} title="Take off" onClick={() => turn(k, false)}>
            <span className="fc-line-swap"><i className="fc-line-pic"><Glyph name={icon} size={13} /></i><i className="fc-line-off"><Glyph name="close" size={13} /></i></span>
            {label}
          </button>
        ))}
        {off.length > 0 && (
          <DropdownMenu aria-label="Add something to see" items={off.map(([k, label, icon]) => ({ label, icon: <Glyph name={icon} />, onSelect: () => turn(k, true) }))} trigger={({ triggerProps }) => (
            <button type="button" {...triggerProps} className="fc-line-chip" data-add="" aria-label="Add something to see"><Glyph name="plus" size={12} />Add</button>
          )} />
        )}
      </div>
    </section>
  );
}

/** How its tool runs it: nobody has to touch these. */
function Tuning({ identity, step: s, tool, accounts, models, set }: { identity: Identity; step: FactoryStep; tool: EngineTool; accounts: { id: string; label: string; loggedIn: boolean | null }[]; models: readonly { id: string; label: string; group?: string }[]; set: (over: Partial<FactoryStep>) => void }) {
  const [typing, setTyping] = useState(false);
  const short = models.filter((m) => m.id !== "auto" && (m.group !== "More models" || m.id === s.model));
  const OTHER = " other";
  // Low to High for a tool with levels of its own; the picked model's for one that says them by model, once this computer has said.
  const said = useEffortLevels(tool, s.model ?? "", identity);
  const levels = EFFORT_LEVELS[tool] ? stepEfforts(tool) : (said ?? []);
  // A level the next model doesn't have goes back to Auto.
  const pickModel = (model?: string) => set({ model, ...(s.effort && !EFFORT_LEVELS[tool] && !effortLevelsNow(tool, model ?? "")?.includes(s.effort) ? { effort: undefined } : {}) });
  const efforts = [{ value: "auto", label: "Auto" }, ...levels.map((e) => ({ value: e as string, label: ENGINE_EFFORT_INFO[e].label }))];
  const pickEffort = (v: string) => set({ effort: v === "auto" ? undefined : (v as EngineEffort) });
  const effort = s.effort && levels.includes(s.effort) ? s.effort : "auto";
  const modelList: SelectOption[] = [{ value: "", label: "Usual model" }, ...short.map((m) => ({ value: m.id, label: m.label })), ...(s.model && !short.some((m) => m.id === s.model) ? [{ value: s.model, label: s.model }] : []), { value: OTHER, label: "Another model…" }];
  return (
    <>
      {(accounts.length > 1 || s.account) && (
        <Row label="Account">
          <Select size="sm" aria-label="Account" value={s.account ?? ""} options={[{ value: "", label: "The one it uses" }, ...accounts.map((a) => ({ value: a.id, label: a.label, ...(a.loggedIn === false ? { description: "Signed out" } : {}) })), ...(s.account && !accounts.some((a) => a.id === s.account) ? [{ value: s.account, label: "Not on this computer" }] : [])]} onChange={(a) => set({ account: a || undefined })} />
        </Row>
      )}
      <Row label="Model">
        {typing ? (
          <ModelNameInput tool={tool} current={s.model ?? ""} className="fc-line-typed" onDone={(m) => (setTyping(false), m && pickModel(m))} />
        ) : (
          <Select size="sm" aria-label="Model" value={s.model ?? ""} options={modelList} onChange={(m) => (m === OTHER ? setTyping(true) : pickModel(m || undefined))} />
        )}
      </Row>
      {levels.length > 0 && (
        <Row label="Effort">
          {efforts.length > 4 ? <Select size="sm" aria-label="Effort" value={effort} options={efforts} onChange={pickEffort} /> : <SegmentedControl variant="tray" size="sm" aria-label="Effort" value={effort} options={efforts} onChange={pickEffort} />}
        </Row>
      )}
      <Row label="May use">
        <ToggleGroup size="sm" aria-label="May use" value={s.uses ?? []} items={[{ value: "browser", label: "Browser", icon: <Glyph name="walk" size={13} /> }, { value: "terminal", label: "Terminal", icon: <Glyph name="command" size={13} /> }]} onChange={(uses) => set({ uses: uses as FactoryStep["uses"] })} />
      </Row>
      <Row label="At a usage limit">
        <Select size="sm" aria-label="At a usage limit" value={s.onLimit ?? "wait"} options={[{ value: "wait", label: "Wait" }, { value: "ask", label: "Ask me" }]} onChange={(v) => set({ onLimit: v as "wait" | "ask" })} />
      </Row>
    </>
  );
}

function BranchFields({ step: s, set }: { step: FactoryStep; set: (over: Partial<FactoryStep>, key?: string) => void }) {
  const on = s.on ?? { by: "risk", under: 30 };
  const label = (i: 0 | 1, v: string) => set({ paths: s.paths!.map((p, n) => (n === i ? { ...p, label: v } : p)) as [FactoryPath, FactoryPath] }, `path ${i}`);
  return (
    <>
      <Row label="Asks about">
        <Select size="sm" aria-label="Asks about" value={on.by} options={[{ value: "risk", label: "How safe it is" }, { value: "files", label: "Which files" }, { value: "source", label: "Where it came from" }]} onChange={(by) => by !== on.by && set({ on: by === "files" ? { by, globs: [] } : by === "source" ? { by, kinds: [] } : { by: "risk", under: 30 } })} />
      </Row>
      {on.by === "files" && <TagInput aria-label="Files it asks about" placeholder="src/checkout, *.sql" value={on.globs} max={50} validate={(t) => cleanPaths([t]).length > 0 || "Only folders and files in this project"} onChange={(globs) => set({ on: { by: "files", globs: cleanPaths(globs) } })} />}
      {on.by === "source" &&
        SOURCES_READ.map((k) => (
          <Switch key={k} size="sm" placement="end" label={SOURCES[k]} checked={on.kinds.includes(k)} onChange={(e) => set({ on: { by: "source", kinds: SOURCE_KINDS.filter((x) => (x === k ? e.target.checked : on.kinds.includes(x))) } })} />
        ))}
      {([0, 1] as const).map((i) => (
        <Row key={i} label={i ? "If not, it says" : "If so, it says"}>
          <TextField size="sm" className="fc-line-path" aria-label={i ? "If not, it says" : "If so, it says"} value={s.paths![i].label} maxLength={24} onChange={(e) => label(i, e.target.value)} onBlur={() => !s.paths![i].label.trim() && label(i, i ? "No" : "Yes")} />
        </Row>
      ))}
    </>
  );
}

const DAYS: Every["day"][] = ["day", "weekday", 1, 2, 3, 4, 5, 6, 0];
const HOURS = Array.from({ length: 24 }, (_, h) => h);
/** With no step picked, or its first card: the whole of it. */
function LinePanel({ line, change, limits, field, set }: { line: FactoryLine; /** Changing it by saying so. */ change: ReactNode; limits: FactoryLimits; field: React.RefObject<HTMLInputElement | null>; set: (over: Partial<FactoryLine>, key?: string) => void }) {
  return (
    <>
      <header>
        <span className="fc-line-tile"><Glyph name={line.icon} /></span>
        <TextField ref={field} className="fc-line-title" size="sm" aria-label="Name" value={line.name} maxLength={60} placeholder="Name it" onChange={(e) => set({ name: e.target.value }, "name")} />
      </header>
      {change}
      <section>
        <Row label="Icon">
          <SegmentedControl variant="tray" size="sm" aria-label="Icon" value={line.icon} options={ICONS.map(([value, label]) => ({ value, ariaLabel: label, icon: <Glyph name={value} /> }))} onChange={(icon) => set({ icon: icon as FactoryLine["icon"] })} />
        </Row>
      </section>
      <section className="fc-line-proof" data-finds={line.off ? undefined : ""}>
        <Switch size="sm" placement="end" label="Finds work by itself" checked={!line.off} onChange={(e) => set({ off: e.target.checked ? undefined : true })} />
        {!line.off && SOURCES_READ.filter((k) => k !== "you").map((k) => (
          <Switch key={k} size="sm" placement="end" label={SOURCES[k]} description={line.takes.includes(k) && !letsIn(limits, k) ? "Off in Rules" : undefined} checked={line.takes.includes(k)} onChange={(e) => set({ takes: SOURCE_KINDS.filter((x) => (x === k ? e.target.checked : line.takes.includes(x))) })} />
        ))}
        {!line.off && (
          <Row label="On a schedule">
            <Select size="sm" aria-label="On a schedule" value={line.every ? String(line.every.day) : ""} options={[{ value: "", label: "No" }, ...DAYS.map((day) => ({ value: String(day), label: everyWords({ day }) }))]} onChange={(v) => set({ every: v === "" ? undefined : { hour: 9, ask: "", ...line.every, day: v === "day" || v === "weekday" ? v : Number(v) } })} />
          </Row>
        )}
        {!line.off && line.every && (
          <>
            <Row label="At">
              <Select size="sm" aria-label="At" value={String(line.every.hour)} options={HOURS.map((h) => ({ value: String(h), label: hourWords(h) }))} onChange={(v) => set({ every: { ...line.every!, hour: Number(v) } })} />
            </Row>
            <TextArea aria-label="What it does each time" placeholder="What it does each time" minRows={2} maxRows={8} maxLength={4000} value={line.every.ask} onChange={(e) => set({ every: { ...line.every!, ask: e.target.value } }, "ask")} />
          </>
        )}
      </section>
    </>
  );
}

function OwnStep({ tools, first, onMake, onClose }: { tools: EngineTool[]; first: EngineTool; onMake: (over: Partial<FactoryStep>) => void; onClose: () => void }) {
  const [title, setTitle] = useState("");
  const [does, setDoes] = useState("");
  const [tool, setTool] = useState<EngineTool>(first);
  const ready = !!title.trim() && !!does.trim();
  const make = () => ready && onMake({ title: title.trim(), does: does.trim(), tool });
  return (
    <Dialog
      open
      size="sm"
      title="Make your own step"
      onOpenChange={(o) => !o && onClose()}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!ready} onClick={make}>Add step</Button>
        </>
      }
    >
      <div className="fc-line-own">
        <TextField label="Name" value={title} maxLength={60} placeholder="Update the docs" onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && make()} />
        <TextArea label="What to do" value={does} minRows={4} maxRows={10} maxLength={8000} placeholder="Say it as you would to a person" onChange={(e) => setDoes(e.target.value)} onSubmitShortcut={make} />
        <Select label="Who does it" value={tool} options={[...new Set([...tools, first])].map((t) => ({ value: t, label: ENGINE_NAMES[t], icon: <EngineMark tool={t} size={14} /> }))} onChange={(t) => setTool(t as EngineTool)} />
      </div>
    </Dialog>
  );
}
