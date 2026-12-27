import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { BugIcon, GripVerticalIcon, RotateCwIcon, TagIcon, ZapIcon } from "lucide-react";
import { Badge, Button, Checkbox, Dialog, EmptyState, SegmentedControl, Select, Spinner, TextArea } from "@/components/affect";
import { allSteps, buildLine, isJudge, type FactoryItem, type FactoryLine, type FactoryStep, type FoundWork, type ItemAct, type ItemProof, type ItemStory, type StepRun } from "../../factory-model.js";
import { engineName } from "../../types.js";
import { AgentLoop, LoopArtifacts, type LoopArtifact, type LoopBack, type LoopStep } from "../components/affect-pro/agent-loop.js";
import { AgentTaskCard, type AgentTaskCardProps, type TaskSubtask } from "../components/affect-pro/agent-task-card.js";
import { api } from "../api.js";
import { EngineMark } from "../BrandMarks.js";
import { Icon } from "../icons.js";
import { Lightbox } from "../Lightbox.js";
import { tickEvery } from "../presence.js";
import { agoWords, ContextMenu, MenuButton, type MenuItem } from "../ui.js";
import type { TabProps } from "./parts.js";
import "./work.css";

/**
 * The Factory's Work tab (spec 36, drawing simple/2-work): what is ready for the person, what Friday is on, what is next and what
 * ended, at the left; at the right the picked one in plain words: what happened, before and after, how we know, and the answers. The
 * rest (code, tries, risk, every step) is folded under it. What is pressed shows at once, over the server's answer: one that is
 * refused is lifted off again, with the server's words beside the item.
 */

/** What each answer is called on its button. */
const ACT: Record<ItemAct, string> = { ok: "Go on", back: "Send back", stop: "Stop", again: "Run again", merge: "Merge", takeover: "Take over", remove: "Remove" };
/** What may be done to an item that isn't asking, by its state; one that asks says so itself (needs.acts). */
const MAY: Record<FactoryItem["state"], ItemAct[]> = { working: ["takeover", "stop"], needs: [], queued: ["remove"], done: ["remove"], stopped: ["again", "remove"], failed: ["again", "remove"] };
/** Its pieces do the work: the yes to its plan left none of its own steps waiting. Stopped before that yes, it can still be run. */
const isSplit = (i: FactoryItem): boolean => !!i.pieces?.length && !i.runs.some((r) => r.state === "waiting");
/** What the server would refuse isn't offered: something in pieces is run and taken over piece by piece, and a try-out only from Steps. */
const mayDo = (i: FactoryItem, whole?: FactoryItem): ItemAct[] =>
  (i.state === "needs" ? (i.needs?.acts ?? []) : MAY[i.state].filter((a) => a !== "takeover" || !i.pieces?.length)).filter((a) => (a === "again" ? !i.test && !isSplit(i) : a === "takeover" ? !i.test : a !== "remove" || !whole || !["needs", "working", "queued"].includes(whole.state)));
/** The item as it stands the moment one is pressed. Taking over changes nothing until the server hands the thread over. */
const AFTER: Record<ItemAct, ((i: FactoryItem) => FactoryItem | null) | undefined> = {
  ok: (i) => ({ ...i, state: "working", needs: undefined }),
  merge: (i) => ({ ...i, state: "working", needs: undefined }),
  back: (i) => ({ ...i, state: "working", needs: undefined }),
  stop: (i) => ({ ...i, state: "stopped", needs: undefined, runs: i.runs.map((r) => (r.state === "running" ? { ...r, state: "waiting" } : r)) }),
  again: (i) => ({ ...i, state: "queued", needs: undefined }),
  remove: () => null,
  takeover: undefined,
};

/** Friday's own steps as they go and once they have; one the person named keeps its name. */
const TENSE: Record<string, [string, string]> = {
  "Plan it": ["Planning it", "Planned it"],
  "Show the bug": ["Showing the bug", "Showed the bug"],
  "Fix it": ["Fixing it", "Fixed it"],
  "Build it": ["Building it", "Built it"],
  "Update it": ["Updating it", "Updated it"],
  "Write a test": ["Writing a test", "Wrote a test"],
  "Check it": ["Checking it", "Checked it"],
  "Second opinion": ["Getting a second opinion", "Got a second opinion"],
  "Security check": ["Checking it's secure", "Checked it's secure"],
  "Run the tests": ["Running the tests", "Ran the tests"],
  "Merge it": ["Merging it", "Merged it"],
};
const said = (r: Pick<StepRun, "title" | "state">): string => (r.state === "running" ? (TENSE[r.title]?.[0] ?? r.title) : r.state === "done" ? (TENSE[r.title]?.[1] ?? r.title) : r.title);
/** The same on a step's own card, where what "it" is stands above: "Fixed". */
const short = (r: Pick<StepRun, "title" | "state">): string => (TENSE[r.title] && r.state !== "waiting" ? said(r).replace(/ it$/, "") : said(r));
const stop = (t: string): string => (/[.!?…]$/.test(t) ? t : `${t}.`);
const lower = (t: string): string => (/^(Friday|[A-Z]{2})/.test(t) ? t : t.charAt(0).toLowerCase() + t.slice(1));
const web = (u?: string): string | undefined => (u && /^https?:\/\//i.test(u) ? u : undefined);
/** A picture's or clip's address: Friday's own, or the web's. */
const media = (u?: string): string | undefined => (u && (/^\/(?![/\\])/.test(u) || web(u)) ? u : undefined);
const from = (i: Pick<FactoryItem, "source">): string => (/^(Sentry|Linear)$/.test(i.source.label) ? `From ${i.source.label}` : i.source.label);

/** Every step, the path not taken left out; before it has run, the line's own, up to where it parts. */
function runsOf(i: FactoryItem, line?: FactoryLine): StepRun[] {
  const runs = i.runs.filter((r) => r.state !== "skipped");
  // A piece was planned with the rest of what it is a part of.
  return runs.length ? runs : (i.steps ?? line?.steps ?? []).filter((s) => !i.of || s.kind !== "plan").map((s) => ({ id: s.id, title: s.title, kind: s.kind, state: "waiting", tool: s.tool, runs: 0 }));
}
/** The ones somebody follows: where it is decided, and by whom, is the last one, "Your turn". */
const DECIDES: readonly StepRun["kind"][] = ["branch", "ask", "merge"];
const mainOf = (runs: StepRun[]): StepRun[] => runs.filter((r) => !DECIDES.includes(r.kind));

/** Something made new, not something put right: it was planned, and has no bug to show. */
const isBuilt = (i: FactoryItem, runs: StepRun[]): boolean => !!i.of || !!i.plan || !!i.pieces || runs.some((r) => r.kind === "plan");

/** One piece of something big: the item it became once the plan was agreed, and the one it waits for. */
interface Part { key: string; title: string; ask: string; item?: FactoryItem; waits?: string; joined: boolean }
/** The pieces of something big, in the plan's order; none while the plan itself is still asked about. */
export function partsOf(i: FactoryItem, items: readonly FactoryItem[]): Part[] {
  const left = items.filter((x) => x.of === i.id);
  const take = (title: string): FactoryItem | undefined => ((n) => (n < 0 ? undefined : left.splice(n, 1)[0]))(left.findIndex((x) => x.title === title));
  const list = (i.pieces ?? []).map((p) => ({ p, item: take(p.title) }));
  const all = [...list, ...left.map((item) => ({ p: { title: item.title, ask: item.ask, after: [] as number[] }, item }))];
  return all.map(({ p, item }, n) => {
    const before = item?.after ? all.flatMap((x, k) => (x.item && item.after!.includes(x.item.id) ? [k] : [])) : p.after;
    const stops = before.filter((k) => all[k] && all[k].item?.state !== "done"), at = stops[0];
    return { key: item?.id ?? `piece ${n}`, title: item?.title ?? p.title, ask: item?.ask || p.ask, item, joined: n > 0 && (before.includes(n - 1) || p.after.includes(n - 1)), waits: at === undefined || (item && item.state !== "queued") ? undefined : at === n - 1 ? "Waits for the one before" : `Waits for “${all[at]!.p.title}”` };
  });
}
const doneOf = (parts: Part[]): number => parts.filter((p) => p.item?.state === "done").length;
const partState = (p: Part): "todo" | "working" | "done" | "failed" | "yours" => ({ needs: "yours", working: "working", done: "done", failed: "failed", stopped: "todo", queued: "todo" } as const)[p.item?.state ?? "queued"];
/** Where it stands: something big stands where its pieces do, so one that is ready or still going is never put away with a stopped whole. */
export const stateOf = (i: FactoryItem, parts: Part[]): FactoryItem["state"] => (["needs", "working"] as const).find((s) => i.state === s || parts.some((p) => p.item?.state === s)) ?? i.state;
/** Something big, in one line: what is ready of it, else how much is done. */
export function partsLine(parts: Part[]): string {
  const ready = parts.filter((p) => p.item?.state === "needs").length;
  return ready ? `${ready} ${ready === 1 ? "piece is" : "pieces are"} ready for you` : `${doneOf(parts)} of ${parts.length} pieces done`;
}

/** What Friday is doing to it, when that can be said in Friday's own words. */
function doing(i: FactoryItem, busy?: ItemAct): string | undefined {
  if (busy === "merge") return "Merging it";
  if (busy === "back" && isBuilt(i, i.runs) && i.runs.every((r) => r.kind === "plan" || r.state === "waiting")) return "Changing the plan";
  const now = i.runs.find((r) => r.state === "running");
  if (now) return now.title === "Check it" && i.runs.some((r) => r.title === "Fix it") ? "Checking the fix" : TENSE[now.title]?.[0];
  return i.runs.some((r) => r.state === "done") ? "Working on it" : "Starting";
}
/** What was done, off the steps that really ended: "Fixed and checked". */
function made(i: FactoryItem): string {
  const at = i.runs.map((r) => r.kind === "code" && r.state === "done").lastIndexOf(true);
  if (at < 0) return "";
  const did = TENSE[i.runs[at]!.title] ? short(i.runs[at]!) : "Finished";
  return i.runs.slice(at).some((r) => r.state === "done" && ["walk", "test", "review", "security", "command"].includes(r.kind)) ? `${did} and checked` : did;
}
export function lineOf(i: FactoryItem, busy?: ItemAct): string {
  if (i.state === "working" && i.waits) return i.waits;
  if (i.state === "needs") return i.needs?.kind === "plan" ? "The plan is ready" : (i.needs?.kind === "merge" && made(i)) || i.needs?.text || "Waiting for you";
  if (i.state === "working") return doing(i, busy) ?? i.runs.find((r) => r.state === "running")!.title;
  return i.state === "queued" ? from(i) : ended(i);
}
/** What waits for an account's week: it, or the piece of it whose turn it is. */
const waits = (i: FactoryItem, parts: Part[]): FactoryItem | undefined => (i.week ? i : parts.some((p) => p.item?.state === "needs" || (p.item?.state === "working" && !p.item.week)) ? undefined : parts.find((p) => p.item?.week)?.item);
/** The one sentence under its name: what happened, and what the person has to do about it. */
function sentence(i: FactoryItem, on: boolean, parts: Part[], held: string, busy?: ItemAct): string {
  const full = waits(i, parts)?.week;
  if (full && i.state !== "needs") {
    const best = full.others[0];
    return `Not going yet: ${engineName(full.tool)}${full.account ? ` (${full.account})` : ""} has used ${full.used}% of its week${best ? `. ${best.label} has used ${best.used}%` : ""}.`;
  }
  if (parts.length && i.state !== "needs" && stateOf(i, parts) !== "done") {
    const at = (s: FactoryItem["state"]) => parts.find((p) => p.item?.state === s)?.title, ready = at("needs"), now = at("working"), failed = at("failed"), off = at("stopped");
    return `${doneOf(parts)} of ${parts.length} pieces done. ${ready ? `“${ready}” is ready for you.` : now ? `Friday is building “${now}”.` : failed ? `“${failed}” failed.` : off || i.state === "stopped" ? `${off ? `“${off}”` : "The rest"} was stopped.` : i.state === "failed" ? stop(ended(i)) : on ? "Friday starts the next one by itself." : "Press Start and Friday goes on."}`;
  }
  if (i.state === "needs") {
    const why = i.needs?.text ?? "It waits for you", did = i.needs?.kind === "merge" ? made(i) : "";
    // Its reason comes as a sentence or as a few words; only a sentence can follow "because".
    return did ? (/^(it|its|it's|merging|friday|a|the|this|you)\s/i.test(why) ? `${did}. It's yours because ${stop(lower(why))}` : `${did}. ${stop(why)}`) : stop(why);
  }
  if (i.state === "working" && i.waits) return i.waits === "Paused" ? "Paused. Press Start and Friday goes on with it." : `${stop(i.waits)} Nothing for you to do.`;
  if (i.state === "working") return ((d) => `Friday is ${d && d !== "Starting" ? lower(d) : "on it"}. Nothing for you to do.`)(doing(i, busy));
  if (i.nothing) return "Friday looked, and there was nothing to change this time.";
  if (i.state === "queued") return on ? (held ? `Not started yet. ${stop(held)}` : "Friday starts it when it's this one's turn. Nothing for you to do.") : "Press Start and Friday takes it when it's this one's turn.";
  return [i.state === "done" && i.story?.fix && !i.merged?.undone ? stop(i.story.fix) : "", stop(ended(i)), (i.state !== "done" || i.merged?.undone) && i.note ? stop(i.note) : ""].filter(Boolean).join(" ");
}
const ended = (i: FactoryItem): string => {
  const what = i.nothing ? "Nothing to change" : i.merged?.undone ? "Undone" : i.merged ? `Merged by ${i.merged.by === "you" ? "you" : "Friday"}` : i.test && i.state === "done" ? "Tested, not merged" : i.state === "failed" ? "Failed" : i.state === "stopped" ? "Stopped" : "Done, not merged";
  const at = i.merged?.at ?? i.ended;
  return [what, i.merged?.wrong && !i.merged.undone ? "fixed later" : "", at ? agoWords(at) : ""].filter(Boolean).join(", ");
};

export function LineIcon({ icon }: { icon?: FactoryLine["icon"] }) {
  const p = { size: 14, strokeWidth: 1.8 };
  return icon === "bolt" ? <ZapIcon {...p} /> : icon === "reload" ? <RotateCwIcon {...p} /> : icon === "line" ? <Icon name="factory" size={14} /> : <BugIcon {...p} />;
}

export function WorkTab({ identity, view, reload, patch, onOpen, actions, onDirty, landing }: TabProps) {
  const { folder, limits, lines } = view;
  /** What was pressed and isn't answered yet, drawn over what the server last said, so a read landing meanwhile can't undo it. */
  const [over, setOver] = useState<Record<string, ItemAct>>({});
  const [refused, setRefused] = useState<Record<string, string>>({});
  const [order, setOrder] = useState<string[] | null>(null);
  const [running, setRunning] = useState<boolean | null>(null);
  const [runErr, setRunErr] = useState("");
  const [lineId, setLineId] = useState("");
  const [picked, setPicked] = useState<string | null>(landing?.item ?? null);
  const [folded, setFolded] = useState(false);
  /** Whether the ended ones are shown, once the person said so; until then only while one of them is looked at. */
  const [past, setPast] = useState<boolean | null>(null);
  const [allDone, setAllDone] = useState(false);
  const [adding, setAdding] = useState(!!landing?.add);
  const [menu, setMenu] = useState<{ at: { x: number; y: number }; id: string } | null>(null);
  const [drag, setDrag] = useState<{ id: string; on?: string; side?: "before" | "after" } | null>(null);
  const [told, setTold] = useState("");
  /** What is being written to send one back, kept while another is looked at and when the server refuses it. */
  const [says, setSays] = useState<Record<string, string>>({});
  const [, tick] = useState(0);
  const unsaved = useRef({ own: false, say: false });
  const dirty = useCallback((what: "own" | "say", d: boolean) => ((unsaved.current[what] = d), onDirty(unsaved.current.own || unsaved.current.say)), [onDirty]);
  const ownDirty = useCallback((d: boolean) => dirty("own", d), [dirty]);
  // Words count while the box they are in can be got back to: as the server has it, so they still do while they are being sent.
  const typed = (but?: string) => view.items.some((i) => i.id !== but && i.state === "needs" && !!says[i.id]?.trim());
  const typing = useRef(typed);
  typing.current = typed;
  const writing = typed();
  useEffect(() => (dirty("say", writing), () => dirty("say", false)), [writing, dirty]);
  const root = useRef<HTMLDivElement>(null);
  /** Gone once the person is on another tab or project, or came back to a new one of these: a late answer then opens and says nothing. */
  const here = useRef(true);
  useEffect(() => ((here.current = true), () => void (here.current = false)), []);
  const on = running ?? view.on;
  const post = <T,>(path: string, body: object) => api<T>(identity, `/api/factory${path}`, { method: "POST", body: JSON.stringify({ folder, ...body }) });

  const items = useMemo(() => {
    const now = view.items.flatMap((i) => ((then) => (then ? (then(i) ?? []) : i))(over[i.id] && AFTER[over[i.id]!]));
    if (!order) return now;
    const at = new Map(order.map((id, n) => [id, n]));
    const queue = now.filter((i) => i.state === "queued").sort((a, b) => (at.get(a.id) ?? 1e9) - (at.get(b.id) ?? 1e9));
    return now.map((i) => (i.state === "queued" ? queue.shift()! : i));
  }, [view.items, over, order]);
  const lineBy = new Map(lines.map((l) => [l.id, l]));
  const kinds = lines.filter((l) => items.some((i) => i.lineId === l.id));
  const filter = lineBy.has(lineId) ? lineId : "";
  // Something big is one row, and its pieces are inside it, wherever each of them is.
  const byId = new Map(items.map((i) => [i.id, i]));
  const rowOf = (i: FactoryItem): FactoryItem => (i.of && byId.get(i.of)) || i;
  const shown = filter ? items.filter((i) => rowOf(i).lineId === filter) : items;
  const rows = shown.filter((i) => rowOf(i) === i);
  const parts = new Map(rows.map((i) => [i.id, i.needs?.kind === "plan" ? [] : partsOf(i, items)]));
  const of = (...s: FactoryItem["state"][]) => rows.filter((i) => s.includes(stateOf(i, parts.get(i.id)!)));
  const needs = of("needs"), working = of("working"), queue = of("queued");
  const done = of("done", "stopped", "failed").sort((a, b) => (b.ended ?? b.merged?.at ?? b.at) - (a.ended ?? a.merged?.at ?? a.at));

  // Something is always picked, and stays picked while it is there: a read never moves what is being looked at.
  const kept = useRef<string | null>(null);
  const item = shown.find((i) => i.id === picked) ?? shown.find((i) => i.id === kept.current) ?? needs[0] ?? working[0] ?? queue[0] ?? done[0];
  kept.current = item?.id ?? null;
  // One shows its steps: the picked one, else the first Friday is on.
  const row = item && rowOf(item);
  const steps = (i?: FactoryItem) => !!i && (i.state === "working" || parts.get(i.id)!.length > 0);
  const unfolded = steps(row) ? row!.id : working[0]?.id;
  const why = (i: FactoryItem) => refused[i.id] ?? parts.get(i.id)?.map((p) => p.item && refused[p.item.id]).find(Boolean);
  const pastOpen = past ?? done.some((i) => i === row);
  // A refusal in there is shown once; after that it folds like any other time.
  const refusedPast = done.flatMap((i) => (why(i) ? [`${i.id} ${why(i)}`] : [])).join("\n");
  useEffect(() => void (refusedPast && setPast(true)), [refusedPast]);

  useEffect(() => (working.length ? tickEvery(30_000, tick) : undefined), [working.length > 0]); // eslint-disable-line react-hooks/exhaustive-deps

  // An item moves from one part of the list to another as it goes, and its button is drawn anew there: what had the keyboard has it
  // again, or the nearest thing to it that is left. Only when it was lost to the drawing, never when the person left it.
  const had = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!had.current || (document.activeElement && document.activeElement !== document.body)) return;
    const by = (key: string) => [...(root.current?.querySelectorAll<HTMLElement>("[data-fk]") ?? [])].find((x) => x.dataset.fk === key && x.getClientRects().length > 0);
    (by(had.current) ?? by(`${had.current.split(" ")[0]} card`) ?? by("title"))?.focus({ preventScroll: true });
  });

  // ── What is pressed ──

  const busy = useRef(new Set<string>());
  const act = async (i: FactoryItem, a: ItemAct, say?: string): Promise<boolean> => {
    if (busy.current.has(i.id)) return false;
    busy.current.add(i.id);
    setOver((o) => ({ ...o, [i.id]: a }));
    setRefused(({ [i.id]: _, ...rest }) => rest);
    const lift = () => (busy.current.delete(i.id), setOver(({ [i.id]: _, ...rest }) => rest));
    try {
      const r = await post<{ item?: FactoryItem }>("/item/act", { id: i.id, act: a, ...(say ? { say } : {}) });
      // The page has been read since they left: an answer from before it is never put over that.
      if (!here.current) return void reload(), true;
      patch((v) => ({ ...v, items: a === "remove" ? v.items.filter((x) => x.id !== i.id) : v.items.map((x) => (x.id === r.item?.id ? r.item : x)) }));
      lift();
      setSays(({ [i.id]: _, ...rest }) => rest);
      const sid = r.item?.sid ?? i.sid;
      if (a === "takeover" && sid) {
        // Its own words went with the answer; only another's are still unsaved when the thread opens.
        dirty("say", typing.current(i.id));
        onOpen(sid);
      }
      void reload();
      return true;
    } catch (e) {
      if (!here.current) return false;
      lift();
      setRefused((x) => ({ ...x, [i.id]: (e as Error).message }));
      void reload();
      return false;
    }
  };

  /** Past a full week, on the person's word: on another account, or this one all the same. */
  const [weekly, setWeekly] = useState("");
  const pastWeek = async (i: FactoryItem, account?: string) => {
    if (weekly) return;
    setWeekly(`${i.id} ${account ?? ""}`);
    setRefused(({ [i.id]: _, ...rest }) => rest);
    try {
      const r = await post<{ item: FactoryItem }>("/item/week", { id: i.id, ...(account ? { account } : {}) });
      if (here.current) patch((v) => ({ ...v, items: v.items.map((x) => (x.id === r.item.id ? r.item : x)) }));
    } catch (e) {
      if (here.current) setRefused((x) => ({ ...x, [i.id]: (e as Error).message }));
    }
    if (here.current) setWeekly("");
    void reload();
  };

  const toggleRun = async () => {
    if (running !== null) return;
    setRunning(!on);
    setRunErr("");
    try {
      const r = await post<{ on?: boolean }>("/run", { on: !on });
      patch((v) => ({ ...v, on: r.on ?? !on }));
    } catch (e) {
      setRunErr((e as Error).message);
    }
    setRunning(null);
    void reload();
  };

  // One order is sent at a time, and the newest after it: the last one dropped is the one that stands.
  const nextOrder = useRef<{ ids: string[]; id: string } | null>(null);
  const sending = useRef(false);
  const place = async (id: string, to: string, side: "before" | "after") => {
    const ids = items.filter((i) => i.state === "queued").map((i) => i.id);
    if (id === to || !ids.includes(id) || !ids.includes(to)) return;
    const next = ids.filter((x) => x !== id);
    next.splice(next.indexOf(to) + (side === "after" ? 1 : 0), 0, id);
    if (next.join() === ids.join()) return;
    setOrder(next);
    setRefused(({ [id]: _, ...rest }) => rest);
    const inView = next.filter((x) => queue.some((q) => q.id === x));
    setTold(`${items.find((i) => i.id === id)?.title}: ${inView.indexOf(id) + 1} of ${inView.length}`);
    nextOrder.current = { ids: next, id };
    if (sending.current) return;
    sending.current = true;
    while (nextOrder.current) {
      const sent = nextOrder.current;
      nextOrder.current = null;
      try {
        await post("/order", { ids: sent.ids });
        const at = new Map(sent.ids.map((x, n) => [x, n]));
        patch((v) => {
          const q = v.items.filter((i) => i.state === "queued").sort((a, b) => (at.get(a.id) ?? 1e9) - (at.get(b.id) ?? 1e9));
          return { ...v, items: v.items.map((i) => (i.state === "queued" ? q.shift()! : i)) };
        });
      } catch (e) {
        if (!nextOrder.current) setRefused((x) => ({ ...x, [sent.id]: (e as Error).message }));
      }
    }
    sending.current = false;
    setOrder(null);
    void reload();
  };
  const step = (id: string, by: -1 | 1) => {
    const n = queue.findIndex((i) => i.id === id) + by;
    if (queue[n]) void place(id, queue[n].id, by < 0 ? "before" : "after");
  };

  const pick = (id: string) => (setPicked(id), setFolded(false));
  /** Opens one from the page of another: the keyboard goes with it. */
  const go = (id: string) => (pick(id), focusSoon("title"));
  const focusSoon = (key: string) => requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(`[data-fk="${CSS.escape(key)}"]`)?.focus());
  /** Opens the words that go with sending one back, as they were left. */
  const sayBack = (id: string) => {
    pick(id);
    setSays((x) => ({ ...x, [id]: x[id] ?? "" }));
    focusSoon("say");
  };

  /** Everything that may be done to one, for its right-click and its ⋯. */
  const menuFor = (i: FactoryItem | undefined): MenuItem[] => {
    if (!i) return [];
    const n = queue.findIndex((x) => x.id === i.id);
    const ICON = { ok: "check", back: "arrowLeft", stop: "stop", again: "refresh", merge: "gitMerge", takeover: "hand", remove: "trash" } as const;
    const pr = web(i.prUrl), src = web(i.source.url);
    return [
      i.sid ? { label: "Open thread", icon: "threadCard", onSelect: () => onOpen(i.sid!) } : null,
      pr ? { label: "Open pull request", icon: "gitPullRequest", onSelect: () => void window.open(pr, "_blank", "noopener,noreferrer") } : null,
      src ? { label: `Open ${i.source.label}`, icon: "external", onSelect: () => void window.open(src, "_blank", "noopener,noreferrer") } : null,
      i.state === "queued" && n > 0 && { label: "Move to the top", icon: "arrowUp", onSelect: () => void place(i.id, queue[0]!.id, "before") },
      i.state === "queued" && n >= 0 && n < queue.length - 1 && { label: "Move down", icon: "arrowDown", onSelect: () => step(i.id, 1) },
      ...mayDo(i, i.of ? byId.get(i.of) : undefined).map((a): MenuItem => ({ label: a === "back" ? `${nameOf(i, a)}…` : nameOf(i, a), icon: ICON[a], danger: a === "remove", disabled: !!over[i.id], onSelect: () => (a === "back" ? sayBack(i.id) : void act(i, a)) })),
    ];
  };

  // ── One in the list ──

  const card = (i: FactoryItem, o: { tone: AgentTaskCardProps["tone"]; icon?: ReactNode; trailing?: ReactNode; drag?: AgentTaskCardProps["drag"] }) => {
    const line = lineBy.get(i.lineId), pieces = parts.get(i.id)!, works = i.state === "working", unfolds = steps(i), open = unfolds && i.id === unfolded && !folded;
    const subtasks: TaskSubtask[] = pieces.length
      ? pieces.map((p): TaskSubtask => ({ id: p.key, label: p.title, state: partState(p), ...(p.item ? { onPress: () => pick(p.item!.id), says: p.item.state === "stopped" ? "stopped" : p.waits && lower(p.waits), picked: p.item.id === item?.id, focusKey: `${p.item.id} piece`, onContextMenu: (e) => (e.preventDefault(), e.stopPropagation(), setMenu({ at: { x: e.clientX, y: e.clientY }, id: p.item!.id })) } : {}) }))
      : works
      ? [
          ...mainOf(runsOf(i, line)).map((r): TaskSubtask => ({ id: r.id, label: said(r), state: r.state === "running" && i.waits ? "todo" : r.state === "running" ? "working" : r.state === "done" || r.state === "failed" ? r.state : "todo", activity: r.state === "running" ? r.line : undefined, agent: r.tool && { name: engineName(r.tool), logo: <EngineMark tool={r.tool} size={14} /> } })),
          { id: "end:", label: "Your turn", state: "todo" },
        ]
      : [];
    return (
      <AgentTaskCard
        key={i.id}
        title={i.title}
        line={pieces.length && i.state !== "needs" && (stateOf(i, pieces) !== i.state || works || i.state === "queued") ? partsLine(pieces) : lineOf(i, over[i.id])}
        icon={o.icon ?? <LineIcon icon={line?.icon} />}
        tone={o.tone}
        subtasks={subtasks}
        picked={i === row}
        open={open}
        onOpenChange={() => (i.id === item?.id && unfolds && root.current!.clientWidth > 760 ? setFolded(!folded) : pick(i.id))}
        trailing={stateOf(i, pieces) === "working" && !i.waits && !open && o.tone === "blue" && (!pieces.length || pieces.some((p) => !p.item || (p.item.state === "working" && !p.item.waits))) ? <Spinner size={13} /> : o.trailing}
        drag={o.drag}
        focusKey={`${i.id} card`}
        note={why(i) && <Refused text={why(i)!} />}
        onContextMenu={(e) => (e.preventDefault(), setMenu({ at: { x: e.clientX, y: e.clientY }, id: i.id }))}
      />
    );
  };
  const dragOf = (i: FactoryItem): AgentTaskCardProps["drag"] => ({
    held: drag?.id === i.id,
    over: drag?.on === i.id && drag.id !== i.id ? drag.side : undefined,
    onDragStart: (e: DragEvent) => ((e.dataTransfer.effectAllowed = "move"), e.dataTransfer.setData("text/plain", i.title), setDrag({ id: i.id })),
    onDragOver: (e: DragEvent) => {
      if (!drag) return;
      e.preventDefault();
      const r = e.currentTarget.getBoundingClientRect(), side = e.clientY < r.top + r.height / 2 ? "before" : "after";
      if (drag.on !== i.id || drag.side !== side) setDrag({ ...drag, on: i.id, side });
    },
    onDragEnd: () => setDrag(null),
    onDrop: (e: DragEvent) => {
      if (!drag) return;
      e.preventDefault();
      if (drag.side) void place(drag.id, i.id, drag.side);
      setDrag(null);
    },
  });

  const lineMenu = (kinds.length > 1 || !!filter) && (
    <MenuButton className="fc-work-filter" compact end label="Show" text={filter ? lineBy.get(filter)!.name || "Unnamed" : "All work"} items={() => [{ label: "All work", checked: !filter, onSelect: () => setLineId("") }, ...kinds.map((l) => ({ label: l.name || "Unnamed", checked: l.id === filter, onSelect: () => setLineId(l.id) }))]} />
  );
  const add = (
    <Button data-fk="add" size="md" variant="primary" icon={<Icon name="plus" size={14} />} aria-label="Build something" aria-haspopup="dialog" onClick={() => setAdding(true)}>
      Build<span className="fc-work-wide"> something</span>
    </Button>
  );
  const groups = [
    { key: "needs", name: "Ready for you", list: needs, one: (i: FactoryItem) => card(i, { tone: "amber", icon: <Icon name="user" size={14} /> }) },
    { key: "working", name: "Friday is on it", list: working, one: (i: FactoryItem) => card(i, { tone: "blue" }) },
    {
      key: "next",
      name: "Next",
      list: queue,
      one: (i: FactoryItem) =>
        card(i, {
          tone: "quiet",
          drag: queue.length > 1 ? dragOf(i) : undefined,
          trailing: queue.length > 1 && (
            <button type="button" className="fc-work-grip" data-fk={`${i.id} grip`} aria-label={`Move ${i.title}`} title="Drag, or press ↑ and ↓" onKeyDown={(e) => (e.key === "ArrowUp" || e.key === "ArrowDown") && (e.preventDefault(), step(i.id, e.key === "ArrowUp" ? -1 : 1))}>
              <GripVerticalIcon size={14} strokeWidth={2} />
            </button>
          ),
        }),
    },
    { key: "done", name: "Done", list: !pastOpen ? [] : allDone ? done : done.slice(0, 5), one: (i: FactoryItem) => card(i, i.merged?.wrong || i.state === "failed" ? { tone: "red", icon: <Icon name="x" size={14} /> } : i.state === "done" ? { tone: "green", icon: <Icon name="check" size={14} /> } : { tone: "quiet", icon: <Icon name="stop" size={14} /> }) },
  ].filter((g) => g.list.length || (g.key === "done" && done.length));

  return (
    <div
      className="fc-work"
      ref={root}
      data-detail={picked && item?.id === picked ? "" : undefined}
      onFocusCapture={(e) => (had.current = (e.target as HTMLElement).closest<HTMLElement>("[data-fk]")?.dataset.fk ?? null)}
      onBlurCapture={() => (had.current = null)}
    >
      {actions &&
        createPortal(
          <>
            {view.used !== undefined && view.used >= limits.stopAt * 0.8 && <Used used={view.used} stop={limits.stopAt} />}
            <Button size="md" variant="secondary" loading={running !== null} onClick={() => void toggleRun()}>
              {on ? "Pause" : "Start"}
            </Button>
            {add}
          </>,
          actions,
        )}
      <span className="sr-only" role="status">
        {told}
      </span>
      {items.length > 0 && (
        <div className="fc-work-list" role="region" aria-label="All work">
          <Held on={on} why={view.held} err={runErr} />
          {on && !!view.missed?.length && (
            <p className="fc-work-held" title={view.missed.join("\n")}>
              <Icon name="eye" size={13} />
              {`Couldn't look for work in ${view.missed.map((m) => m.split(":")[0]!).map((m, n) => (n && !/^(GitHub|Linear)/.test(m) ? lower(m) : m)).join(", ")}`}
            </p>
          )}
          {groups.map((g, n) => (
            <section key={g.key} aria-label={g.name}>
              <header>
                <h2>
                  {g.key === "done" ? (
                    <button type="button" className="fc-work-past" data-fk="done" aria-expanded={pastOpen} onClick={() => setPast(!pastOpen)}>
                      Done
                      <Icon name="chevronRight" size={13} />
                      <span>{done.length}</span>
                    </button>
                  ) : (
                    g.name
                  )}
                </h2>
                {n === 0 && lineMenu}
              </header>
              {g.list.map(g.one)}
              {g.key === "done" && pastOpen && done.length > 5 && (
                <Button size="sm" variant="ghost" data-fk="all done" aria-expanded={allDone} onClick={() => setAllDone(!allDone)}>
                  {allDone ? "Show fewer" : `Show all ${done.length}`}
                </Button>
              )}
            </section>
          ))}
          {!groups.length && (
            <div className="fc-work-none">
              {lineMenu}
              <p>Nothing of this kind.</p>
            </div>
          )}
        </div>
      )}
      {item ? (
        <Detail key={item.id} item={item} whole={row !== item ? row : undefined} parts={parts.get(item.id) ?? []} onItem={go} line={lineBy.get(item.lineId)} on={on} mergeOn={limits.mergeOn} held={view.held ?? ""} weekly={weekly} pastWeek={pastWeek} busy={over[item.id]} refused={refused[item.id]} act={act} onOpen={onOpen} onBack={() => (setPicked(null), focusSoon(`${row!.id} card`))} say={says[item.id]} onSayBack={() => sayBack(item.id)} onSay={(t) => setSays(({ [item.id]: _, ...rest }) => (t === undefined ? rest : { ...rest, [item.id]: t }))} />
      ) : items.length ? null : (
        <div className="fc-work-empty">
          <Held on={on} why={view.held} err={runErr} />
          <EmptyState bare icon={<Icon name="factory" size={18} />} title="What do you want to build?" text={!lines.length ? "Set up how Friday works first, in Steps." : buildLine(lines)?.steps[0]?.kind === "plan" ? "Say it in your own words. Friday plans it with you, builds it and checks it." : "Say it in your own words. Friday builds it and checks it."} action={lines.length ? <Button variant="primary" data-fk="add first" onClick={() => setAdding(true)}>Say what to build</Button> : undefined} />
        </div>
      )}
      <AddWork open={adding} onClose={() => setAdding(false)} lines={lines} folder={folder} identity={identity} onDirty={ownDirty} onAdded={(i) => patch((v) => ({ ...v, items: v.items.some((x) => x.id === i.id) ? v.items : [...v.items, i] }))} reload={reload} />
      {menu && <ContextMenu at={menu.at} items={() => menuFor(items.find((i) => i.id === menu.id))} onClose={() => setMenu(null)} />}
    </div>
  );
}

const Refused = ({ text }: { text: string }) => (
  <p className="fc-work-refused" role="alert">
    <Icon name="x" size={13} />
    {text}
  </p>
);

/** Why nothing new starts though it is on, or why Start and Pause was refused. */
function Held({ on, why, err }: { on: boolean; why?: string; err: string }) {
  if (err) return <Refused text={err} />;
  if (!on || !why) return null;
  return (
    <p className="fc-work-held">
      <Icon name="pause" size={13} />
      {why}
    </p>
  );
}

/** The week of the most used account, with a mark where no new step starts. */
function Used({ used, stop }: { used: number; stop: number }) {
  const n = Math.round(used);
  return (
    <span className="fc-work-used" role="img" aria-label={`${n}% of the week used. Stops at ${stop}%`} title={`${n}% of the week used. Stops at ${stop}%`}>
      <span>Usage</span>
      <span className="fc-work-bar">
        <i style={{ width: `${Math.min(100, Math.max(0, used))}%` }} />
        <u style={{ left: `${Math.min(100, Math.max(0, stop))}%` }} />
      </span>
      {n} of {stop}%
    </span>
  );
}

// ── The picked one ───────────────────────────────────────────────────────────────

const BADGE = { before: { text: "Before", tone: "red" }, after: { text: "After", tone: "green" }, passed: { text: "Passed", tone: "green" }, failed: { text: "Failed", tone: "red" }, now: { text: "Now", tone: "blue" } } as const;
const KIND = { clip: "Clip", picture: "Picture", test: "Test", log: "Log" } as const;
const WHERE: Partial<Record<FactoryItem["source"]["kind"], string>> = { issue: "GitHub", linear: "Linear", sentry: "Sentry" };

/** The two answers it is asked for; what else may be done to it is under everything. */
const answers = (i: FactoryItem, whole?: FactoryItem): ItemAct[] => (i.state === "needs" ? mayDo(i, whole).filter((a, n) => !n || a !== "stop").slice(0, 2) : mayDo(i, whole).filter((a) => a === "again"));
const nameOf = (i: FactoryItem, a: ItemAct): string => (i.needs?.kind === "plan" && a === "ok" ? "Looks good, build it" : i.needs?.kind === "plan" && a === "back" ? "Change it" : a === "again" && i.needs?.kind === "tries" ? "Try again" : a === "stop" && isSplit(i) ? "Stop all of it" : ACT[a]);
const TIMES = (n: number) => (n === 1 ? "once" : n === 2 ? "twice" : `${n} times`);

/** The last card: the person's turn, now or later, or how it ended. */
function endOf(i: FactoryItem, mergeOn: boolean, busy?: ItemAct): LoopStep {
  const logo = <Icon name="user" size={14} className="fc-work-quiet" />, id = "end:", at = i.merged?.at ?? i.ended, facts = at ? agoWords(at) : undefined;
  if (i.state === "needs") {
    const say = answers(i).map((a) => nameOf(i, a));
    return { id, label: "Your turn", status: "yours", logo, summary: say.map((t, n) => (n ? lower(t) : t)).join(" or "), facts: i.needs?.kind === "merge" ? "Nothing else to do" : undefined };
  }
  if (busy === "merge" || i.runs.some((r) => r.kind === "merge" && r.state === "running")) return { id, label: "Merging", status: "running" };
  if (i.merged?.undone) return { id, label: "Undone", status: "failed", summary: "Not in the project", facts };
  if (i.merged) return { id, label: "Merged", status: "done", summary: i.merged.by === "you" ? "By you" : "By Friday", facts: i.merged.wrong ? "Fixed again later" : facts };
  if (i.state === "done") return { id, label: "Done", status: "done", summary: i.nothing ? "Nothing to change" : "Not merged", facts };
  if (i.state === "failed" || i.state === "stopped") return { id, label: i.state === "failed" ? "Failed" : "Stopped", status: i.state === "failed" ? "failed" : "queued", summary: "Not merged", facts };
  return { id, label: "Your turn", status: "queued", logo, summary: mergeOn && i.runs.some((r) => isJudge(r.kind)) ? "Unless it's small and safe" : undefined };
}

/** A piece as a card: done, being built, or waiting; one that is there opens, one only planned says what it is. */
const pieceCard = (p: Part, onItem: (id: string) => void): LoopStep => {
  const st = partState(p), now = p.item?.runs.find((r) => r.state === "running");
  return {
    id: p.key,
    label: p.title,
    status: st === "yours" || st === "done" || st === "failed" ? st : st === "working" && !p.item?.waits ? "running" : "queued",
    summary: st === "yours" ? "Ready for you" : st === "done" ? "Done" : st === "working" ? (p.item?.waits ?? "Being built") : st === "failed" ? "Failed" : p.item?.state === "stopped" ? "Stopped" : (p.waits ?? (p.item ? "Next" : undefined)),
    facts: now?.line,
    progress: now?.progress,
    joined: p.joined,
    onPress: p.item && (() => onItem(p.item!.id)),
    body: p.ask && p.ask !== p.title ? <p className="q">{p.ask}</p> : undefined,
  };
};

function Detail({ item: i, whole, parts, onItem, line, on, mergeOn, held, weekly, pastWeek, busy, refused, act, onOpen, onBack, say, onSay, onSayBack }: { item: FactoryItem; /** What it is a piece of. */ whole?: FactoryItem; parts: Part[]; onItem: (id: string) => void; line?: FactoryLine; on: boolean; mergeOn: boolean; held: string; /** The press on a full week that isn't answered yet: "item account". */ weekly: string; pastWeek: (i: FactoryItem, account?: string) => Promise<void>; busy?: ItemAct; refused?: string; act: (i: FactoryItem, a: ItemAct, say?: string) => Promise<boolean>; onOpen: (sid: string) => void; onBack: () => void; say?: string; onSay: (t: string | undefined) => void; onSayBack: () => void }) {
  const [large, setLarge] = useState<string | null>(null);
  /** Clips and pictures that couldn't be shown: their words stand in for them. */
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const [more, setMore] = useState(false);
  const all = runsOf(i, line), main = mainOf(all), built = isBuilt(i, all), plans = i.state === "needs" && i.needs?.kind === "plan";
  const plan = new Map<string, FactoryStep>(allSteps(i.steps ?? line?.steps ?? []).map((s) => [s.id, s]));
  const steps: LoopStep[] = main.map((r) => ({
    id: r.id,
    label: short(r),
    status: r.state === "waiting" || r.state === "skipped" || (r.state === "running" && i.waits) ? "queued" : r.state,
    logo: r.tool ? <EngineMark tool={r.tool} size={14} /> : undefined,
    model: r.tool ? [engineName(r.tool), r.model].filter(Boolean).join(", ") : undefined,
    summary: r.line,
    // The lines added and taken away are for whoever reads the code, under everything.
    facts: r.facts?.replace(/,?\s*\+\d+\s*[−-]\d+/, ""),
    progress: r.progress,
    runs: r.runs,
    body: plan.get(r.id)?.does && <p className="q">{plan.get(r.id)!.does}</p>,
  }));
  // Asked halfway, it is the person's turn there, and the steps after it wait.
  const asked = i.state === "needs" ? main.map((r) => r.state !== "waiting").lastIndexOf(true) + 1 : main.length;
  steps.splice(asked, 0, endOf(i, mergeOn, busy));
  if (whole) steps.unshift({ id: "found:", label: "Planned", status: "done", logo: <Icon name="list" size={14} className="fc-work-quiet" />, summary: "Part of", facts: whole.title, body: i.ask && i.ask !== i.title ? <p className="q">{i.ask}</p> : undefined });
  else if (!built) steps.unshift({
    id: "found:",
    label: i.source.kind === "you" ? "Added" : "Found",
    status: "done",
    logo: <TagIcon size={14} strokeWidth={1.8} className="fc-work-quiet" />,
    summary: i.source.label,
    facts: i.source.by ? [i.source.by, WHERE[i.source.kind] && `on ${WHERE[i.source.kind]}`].filter(Boolean).join(", ") : undefined,
    body: i.ask && i.ask !== i.title ? <p className="q">{i.ask}</p> : undefined,
  });
  // Sent back from where it is decided is sent back by the last card.
  const loops: LoopBack[] = i.backs.map((b) => ({ ...b, from: main.some((r) => r.id === b.from) ? b.from : "end:" }));

  const seen = i.proof.filter((p) => (p.kind === "clip" || p.kind === "picture") && media(p.src) && !gone.has(p.src!));
  const frame = (state: "before" | "after") => seen.filter((p) => p.state === state).at(-1);
  const before = frame("before"), after = frame("after");
  const titleOf = (id: string) => all.find((r) => r.id === id)?.title ?? plan.get(id)?.title;
  const rest: LoopArtifact[] = i.proof.filter((p) => p !== before && p !== after && (seen.includes(p) || p.lines?.length)).map((p) => ({ id: p.id, kind: p.kind, title: p.title, step: p.step, src: media(p.src), lines: p.lines, badge: BADGE[p.state], meta: titleOf(p.step) ? `${KIND[p.kind]} from “${titleOf(p.step)}”` : KIND[p.kind] }));

  const ready = parts.find((p) => p.item?.state === "needs")?.item;
  const full = i.state === "needs" ? undefined : waits(i, parts), others = full?.week?.others ?? [], best = others[0];
  const does = ready ? [] : answers(i, whole), under = mayDo(i, whole).filter((a) => !does.includes(a));
  const press = (a: ItemAct) => (a === "back" ? onSayBack() : void act(i, a));
  const send = () => !!say?.trim() && void act(i, "back", say.trim());
  const pr = web(i.prUrl), src = web(i.source.url);
  const mins = i.state === "working" && i.started ? Math.floor((Date.now() - i.started) / 60_000) : 0;
  const tries = Math.max(1, ...i.runs.map((r) => r.runs));
  const facts: [string, string | undefined][] = [
    ["Branch", i.branch],
    ["Tries", tries > 1 ? String(tries) : undefined],
    ["Risk", i.risk && [`${i.risk.score} of 100`, ...new Set([...i.risk.reasons, ...i.risk.guard].map(lower))].join(", ")],
    ["Working for", mins < 1 ? undefined : mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)} h ${mins % 60} min`],
    ["From", built && !whole && i.source.kind !== "you" ? [i.source.label, i.source.by].filter(Boolean).join(", ") : undefined],
    ["The plan", plans ? undefined : i.plan?.map(stop).join(" ")],
    ["Asked", i.ask && i.ask !== i.title && i.needs?.kind !== "outside" ? i.ask : undefined],
    ["Note", i.nothing || i.state === "failed" || i.state === "stopped" || i.merged?.undone ? undefined : i.note],
  ];
  return (
    <div className="fc-work-one" role="region" aria-label={i.title}>
      <header className="fc-work-head">
        <button type="button" className="icon-btn tiny fc-work-back" aria-label="Back to all work" onClick={onBack}>
          <Icon name="arrowLeft" size={15} />
        </button>
        <div>
          {whole && (
            <button type="button" className="fc-work-whole" onClick={() => onItem(whole.id)}>
              <Icon name="arrowLeft" size={12} />
              <span>{whole.title}</span>
            </button>
          )}
          <h2 tabIndex={-1} data-fk="title">
            {plans ? "Here is the plan" : i.title}
          </h2>
          <p>{plans ? i.title : sentence(i, on, parts, held, busy)}</p>
        </div>
        {ready && (
          <div className="fc-work-answers">
            <Button variant="primary" onClick={() => onItem(ready.id)}>
              Look at it
            </Button>
          </div>
        )}
        {full && (
          <div className="fc-work-answers" role="group" aria-label="Your answer">
            <Button variant={best ? "secondary" : "primary"} loading={weekly === `${full.id} `} onClick={() => void pastWeek(full)}>
              {full.state === "working" ? "Go on anyway" : "Start anyway"}
            </Button>
            {others.length > 1 && <MenuButton label="Another account" text="Others" compact end items={() => others.slice(1).map((a) => ({ label: a.label, hint: `${a.used}% used`, onSelect: () => void pastWeek(full, a.id) }))} />}
            {best && (
              <Button variant="primary" title="For everything the Factory does in this project. Steps has it for each one." loading={weekly === `${full.id} ${best.id}`} onClick={() => void pastWeek(full, best.id)}>
                Use {best.label}
              </Button>
            )}
          </div>
        )}
        {!plans && say === undefined && does.length > 0 && (
          <div className="fc-work-answers" role="group" aria-label="Your answer">
            {[...does].reverse().map((a) => (
              <Button key={a} variant={a === does[0] ? "primary" : "secondary"} data-fk={`${i.id} ${a}`} loading={busy === a} onClick={() => press(a)}>
                {nameOf(i, a)}
              </Button>
            ))}
          </div>
        )}
      </header>
      {refused && (
        <div className="fc-work-narrow">
          <Refused text={refused} />
        </div>
      )}
      {i.state === "needs" && i.needs?.kind === "outside" && <blockquote className="fc-work-words">{i.ask}</blockquote>}
      {plans && <Plan i={i} />}
      {plans && say === undefined && (
        <div className="fc-work-answers fc-work-agree" role="group" aria-label="Your answer">
          {[...does].reverse().map((a) => (
            <Button key={a} size="lg" variant={a === does[0] ? "primary" : "secondary"} data-fk={`${i.id} ${a}`} onClick={() => press(a)}>
              {nameOf(i, a)}
            </Button>
          ))}
        </div>
      )}
      {i.state === "needs" && say !== undefined && (
        <div className="fc-work-say">
          <TextArea
            data-fk="say"
            aria-label={plans ? "What should be different?" : "What should change?"}
            placeholder={plans ? "What should be different?" : "What should change?"}
            minRows={2}
            maxRows={8}
            maxLength={4000}
            value={say}
            onChange={(e) => onSay(e.target.value)}
            onSubmitShortcut={send}
            onKeyDown={(e) => {
              if (e.key !== "Escape" || say.trim()) return;
              e.stopPropagation();
              onSay(undefined);
            }}
          />
          <div className="fc-work-answers">
            <Button variant="ghost" data-fk={`${i.id} back`} onClick={() => onSay(undefined)}>
              Cancel
            </Button>
            <Button variant="primary" disabled={!say.trim()} onClick={send}>
              {plans ? "Plan it again" : "Send back"}
            </Button>
          </div>
        </div>
      )}
      {plans ? null : parts.length ? <AgentLoop unit="piece" label={`Pieces of ${i.title}`} steps={parts.map((p) => pieceCard(p, onItem))} /> : <AgentLoop label={`Steps of ${i.title}`} steps={steps} loops={loops} />}
      <Shown i={i} built={built} before={before} after={after} onLarge={setLarge} onGone={(u) => setGone((x) => new Set([...x, u]))} />
      <section className="fc-work-more">
        <button type="button" data-fk="more" aria-expanded={more} onClick={() => setMore(!more)}>
          See the code and every step
          <Icon name="chevronRight" size={14} />
        </button>
        {more && (
          <div>
            {(i.sid || pr || src || under.length > 0) && (
              <div className="fc-work-answers">
                {i.sid && (
                  <Button variant="secondary" data-fk={`${i.id} thread`} onClick={() => onOpen(i.sid!)}>
                    Open thread
                  </Button>
                )}
                {pr && (
                  <a className="btn" href={pr} target="_blank" rel="noreferrer noopener">
                    See the changes
                  </a>
                )}
                {src && (
                  <a className="btn" href={src} target="_blank" rel="noreferrer noopener">
                    Open {i.source.label}
                  </a>
                )}
                {under.map((a) => (
                  <Button key={a} variant="secondary" data-fk={`${i.id} ${a}`} loading={busy === a} onClick={() => press(a)}>
                    {nameOf(i, a)}
                  </Button>
                ))}
              </div>
            )}
            <dl>
              {facts.map(
                ([k, v]) =>
                  v && (
                    <div key={k}>
                      <dt>{k}</dt>
                      <dd>{v}</dd>
                    </div>
                  ),
              )}
              {i.backs.map((b) => b.count > 0 && (
                <div key={`${b.from} ${b.to}`}>
                  <dt>Sent back {TIMES(b.count)}</dt>
                  <dd>{[`From “${titleOf(b.from) ?? "Your turn"}” to “${titleOf(b.to) ?? "an earlier step"}”`, ...b.reasons].join(". ")}</dd>
                </div>
              ))}
            </dl>
            {all.length > 0 && (
              <ol aria-label="Every step">
                {all.map((r) => (
                  <li key={r.id} data-state={r.state}>
                    <span aria-hidden="true">{r.state === "running" ? <Spinner size={12} /> : r.state === "done" && r.kind !== "branch" ? <Icon name="check" size={13} /> : r.state === "failed" ? <Icon name="x" size={13} /> : <i />}</span>
                    <b>{r.title}</b>
                    <span className="fc-work-quiet">{[r.tool && [engineName(r.tool), r.model].filter(Boolean).join(" "), r.line, r.facts, r.runs > 1 && `ran ${TIMES(r.runs)}`, r.state === "waiting" && "not started", r.state === "failed" && "failed"].filter(Boolean).join(", ")}</span>
                  </li>
                ))}
              </ol>
            )}
            {rest.length > 0 && <LoopArtifacts artifacts={rest} title="More of what it handed in" onMedia={(a) => setLarge(a.id)} />}
          </div>
        )}
      </section>
      {large && seen.length > 0 && <Lightbox items={seen.map((p) => ({ src: media(p.src)!, alt: `${p.title}, ${BADGE[p.state].text.toLowerCase()}`, ...(p.kind === "clip" ? { file: "clip.webm" } : {}) }))} start={Math.max(0, seen.findIndex((p) => p.id === large))} onClose={() => setLarge(null)} />}
    </div>
  );
}

/** What it wants to build, before anything is made: its plain sentences, and the pieces in the order they are made. */
function Plan({ i }: { i: FactoryItem }) {
  const pieces = i.pieces ?? [];
  return (
    <div className="fc-work-plan">
      {i.plan?.length ? (
        <ul>
          {i.plan.map((t, n) => (
            <li key={n}>{t}</li>
          ))}
        </ul>
      ) : (
        i.needs?.text && <p>{stop(i.needs.text)}</p>
      )}
      {pieces.length > 0 && (
        <>
          <h3>Built in {pieces.length} pieces, each checked by itself</h3>
          <AgentLoop unit="piece" label="Pieces of the plan" steps={partsOf(i, []).map((p, n) => ({ ...pieceCard(p, () => {}), logo: <span className="fc-work-nth">{n + 1}</span>, status: "planned" as const, summary: p.waits ? p.waits.replace("Waits for", "After") : "First" }))} />
        </>
      )}
    </div>
  );
}

/** Before, after and how we know, joined: each only when there is something to show, a clip first, else the story's own words. */
function Shown({ i, built, before, after, onLarge, onGone }: { i: FactoryItem; built: boolean; before?: ItemProof; after?: ItemProof; onLarge: (id: string) => void; onGone: (src: string) => void }) {
  const checks = i.story?.checks ?? [];
  const checker = i.runs.filter((r) => r.state === "done" && r.tool && ["walk", "review", "security"].includes(r.kind)).at(-1)?.tool;
  const frame = (key: "before" | "after", p?: ItemProof, words?: string) =>
    (p || words) && (
      <li key={key}>
        {p ? (
          <button type="button" className="fc-work-frame" aria-haspopup="dialog" aria-label={`${BADGE[key].text}: ${p.title}. ${p.kind === "clip" ? "Watch the clip" : "See the picture"}`} onClick={() => onLarge(p.id)}>
            <span className="fc-work-view">
              {p.kind === "clip" ? <video src={`${media(p.src)}#t=0.1`} preload="metadata" muted playsInline onError={() => onGone(p.src!)} /> : <img src={media(p.src)} alt="" onError={() => onGone(p.src!)} />}
              <i data-tone={key}>{BADGE[key].text}</i>
            </span>
            <b>{p.title}</b>
            <small>{p.kind === "clip" ? "Watch the clip" : "See the picture"}</small>
          </button>
        ) : (
          <div className="fc-work-view" data-words="">
            <i data-tone={key}>{BADGE[key].text}</i>
            <p>{words}</p>
          </div>
        )}
      </li>
    );
  const panels = [
    // Something new has no before, and a picture of after stands alone better than beside a frame of words.
    frame("before", before, built || after ? undefined : i.story?.problem),
    frame("after", after, i.story?.fix),
    checks.length > 0 && (
      <li key="know">
        <div className="fc-work-view" data-know="">
          <ul>
            {checks.filter((c) => c.seen).map((c, n) => (
              <Check key={n} c={c} />
            ))}
          </ul>
          {checks.some((c) => !c.seen) && (
            <>
              <h4>{checker ? `${engineName(checker)} tried` : "The agent tried"}</h4>
              <ul>
                {checks.filter((c) => !c.seen).map((c, n) => (
                  <Check key={n} c={c} />
                ))}
              </ul>
            </>
          )}
        </div>
        <b>How we know</b>
        {checker && <small>Checked by {engineName(checker)}</small>}
      </li>
    ),
  ].filter(Boolean);
  return panels.length ? (
    <ul className="fc-work-shown" data-n={panels.length} data-low={(!before && !after) || undefined} data-alone={(after && !before) || undefined}>
      {panels}
    </ul>
  ) : null;
}
/** A tick is only for what Friday saw itself; what an agent says it tried is a dot. */
const Check = ({ c }: { c: ItemStory["checks"][number] }) => (
  <li data-seen={c.seen || undefined}>
    <i aria-hidden="true">{c.seen && <Icon name="check" size={10} />}</i>
    <span>
      {c.text}
      {c.learned && <small>You taught it this</small>}
    </span>
  </li>
);

// ── Building something, or finding work ──────────────────────────────────────────────────────────────────

/** What it is called in the list: its first sentence, cut at a word when it is long. */
const titled = (ask: string): string => {
  const t = ask.trim().split(/\n|(?<=[.!?])\s/)[0]!.replace(/\.$/, "");
  return t.length <= 80 ? t : `${t.slice(0, 79).replace(/\s+\S*$/, "")}…`;
};

function AddWork({ open, onClose, lines, folder, identity, onDirty, onAdded, reload }: { open: boolean; onClose: () => void; lines: FactoryLine[]; folder: string; identity: TabProps["identity"]; onDirty: (d: boolean) => void; onAdded: (i: FactoryItem) => void; reload: () => Promise<void> }) {
  const [tab, setTab] = useState<"find" | "own">("own");
  const [found, setFound] = useState<FoundWork[] | null>(null);
  /** What couldn't be looked at, in the server's words. */
  const [missed, setMissed] = useState<string[]>([]);
  const [err, setErr] = useState("");
  const [on, setOn] = useState<ReadonlySet<string>>(new Set());
  const [bad, setBad] = useState<Record<string, string>>({});
  const [line, setLine] = useState("");
  const [ask, setAsk] = useState("");
  const [ownErr, setOwnErr] = useState("");
  const [busy, setBusy] = useState(false);
  const going = useRef(false);
  const looked = useRef(0);

  const look = useCallback(async () => {
    const n = ++looked.current;
    setFound(null);
    setMissed([]);
    setErr("");
    setBad({});
    try {
      const r = await api<{ found: FoundWork[]; missed?: string[] }>(identity, `/api/factory/found?folder=${encodeURIComponent(folder)}`, { timeout: 60_000 });
      if (n !== looked.current) return;
      setFound(r.found);
      setMissed(r.missed ?? []);
      setOn((was) => new Set(r.found.filter((f) => was.has(f.id)).map((f) => f.id)));
    } catch (e) {
      if (n === looked.current) setErr((e as Error).message);
    }
  }, [identity, folder]);
  useEffect(() => {
    if (open && tab === "find" && !going.current) void look();
  }, [open, tab, look]);
  const form = useRef<HTMLFormElement>(null);
  /** The button goes as it is pressed: the keyboard stays in the box. */
  const lookAgain = () => (form.current?.focus(), void look());
  const dirty = !!ask.trim();
  useEffect(() => (onDirty(dirty), () => onDirty(false)), [dirty, onDirty]);

  const send = (body: object) => api<{ item?: FactoryItem }>(identity, "/api/factory/item", { method: "POST", body: JSON.stringify({ folder, ...body }) });
  /** One at a time, and each found one leaves the list as it is taken: what is refused stays, ticked, with why. */
  const once = async (go: () => Promise<boolean>) => {
    if (going.current) return;
    going.current = true;
    setBusy(true);
    const all = await go();
    going.current = false;
    setBusy(false);
    void reload();
    if (all) onClose();
  };
  const takes = (f: FoundWork) => line || (lines.find((l) => l.takes.includes(f.source.kind)) ?? buildLine(lines))?.id;
  const addFound = () =>
    once(async () => {
      let all = true;
      for (const f of found!.filter((x) => on.has(x.id))) {
        try {
          const r = await send({ lineId: takes(f), title: f.title, ask: f.ask, source: f.source });
          if (r.item) onAdded(r.item);
          setFound((x) => x && x.filter((y) => y.id !== f.id));
          setOn((x) => new Set([...x].filter((y) => y !== f.id)));
          setBad(({ [f.id]: _, ...rest }) => rest);
        } catch (e) {
          all = false;
          setBad((x) => ({ ...x, [f.id]: (e as Error).message }));
        }
      }
      return all;
    });
  const addOwn = () =>
    once(async () => {
      setOwnErr("");
      try {
        const r = await send({ lineId: line || buildLine(lines)!.id, title: titled(ask), ask: ask.trim() });
        if (r.item) onAdded(r.item);
        setAsk("");
        return true;
      } catch (e) {
        setOwnErr((e as Error).message);
        return false;
      }
    });
  const names = lines.map((l) => ({ value: l.id, label: l.name || "Unnamed" }));
  const can = !busy && lines.length > 0 && (tab === "find" ? !!found && on.size > 0 : dirty);
  const submit = (e?: FormEvent) => (e?.preventDefault(), can && void (tab === "find" ? addFound() : addOwn()));
  const every = !!found?.length && found.every((f) => on.has(f.id));
  const unseen = missed.length > 0 && (
    <div className="fc-work-missed" role="status">
      <div>
        <p>Friday couldn't look everywhere for work.</p>
        <ul>
          {missed.map((m) => (
            <li key={m}>{m}</li>
          ))}
        </ul>
      </div>
      <Button size="sm" variant="secondary" disabled={busy} onClick={lookAgain}>
        Look again
      </Button>
    </div>
  );
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title="Build something"
      width={520}
      footer={
        <>
          <Button variant="secondary" onClick={() => (busy || (setAsk(""), setOwnErr("")), onClose())}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} disabled={!can && !busy} onClick={() => submit()}>
            {tab === "own" ? "Build it" : on.size > 1 ? `Add ${on.size}` : "Add"}
          </Button>
        </>
      }
    >
      <form ref={form} tabIndex={-1} className="fc-work-add" onSubmit={submit}>
        <div className="fc-work-add-top">
          <SegmentedControl size="sm" variant="tray" aria-label="Where it comes from" disabled={busy} value={tab} onChange={(t) => setTab(t as "find" | "own")} options={[{ value: "own", label: "Your idea" }, { value: "find", label: "Find work" }]} />
          {lines.length > 1 && <Select size="sm" aria-label="Kind of work" value={line || (tab === "find" ? "" : buildLine(lines)!.id)} onChange={setLine} options={tab === "find" ? [{ value: "", label: "Friday picks the kind" }, ...names] : names} />}
        </div>
        {!lines.length && <p className="fc-work-quiet">Set up how Friday works first, in Steps.</p>}
        {tab === "own" ? (
          <>
            <TextArea autoFocus label="What do you want to build?" placeholder="People can save things for later" minRows={5} maxRows={14} maxLength={20_000} readOnly={busy} value={ask} onChange={(e) => setAsk(e.target.value)} onSubmitShortcut={() => submit()} />
            {ownErr && <Refused text={ownErr} />}
          </>
        ) : err ? (
          <div className="fc-work-wait">
            <Refused text={err} />
            <Button size="sm" variant="secondary" onClick={lookAgain}>
              Try again
            </Button>
          </div>
        ) : !found ? (
          <div className="fc-work-wait">
            <Spinner size={16} label="Looking for work" />
          </div>
        ) : !found.length ? (
          unseen ? <div className="fc-work-wait">{unseen}</div> : <p className="fc-work-wait">Nothing new found.</p>
        ) : (
          <>
            {unseen}
            {found.length > 2 && <Checkbox label="All of them" checked={every} indeterminate={!every && on.size > 0} disabled={busy} onChange={() => setOn(every ? new Set() : new Set(found.map((f) => f.id)))} />}
            <ul className="fc-work-found">
              {found.map((f) => (
                <li key={f.id}>
                  <Checkbox
                    label={
                      <>
                        {f.title}
                        {f.source.outside && <Badge>Outside</Badge>}
                      </>
                    }
                    description={[f.source.label, f.why].filter(Boolean).join(", ")}
                    checked={on.has(f.id)}
                    disabled={busy}
                    onChange={(e) => setOn((x) => (e.target.checked ? new Set([...x, f.id]) : new Set([...x].filter((y) => y !== f.id))))}
                  />
                  {bad[f.id] && <Refused text={bad[f.id]!} />}
                </li>
              ))}
            </ul>
          </>
        )}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
