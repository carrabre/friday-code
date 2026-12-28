/**
 * The Factory (spec 36): each project's lines, limits and work, kept on this computer, and what starts, holds and ends it. One file a
 * project, written whole before anything is done about it, so a restart goes on from what it says; a damaged one is set aside and the
 * project starts over with merging off. factory-run.ts walks an item through its line; the page's routes are `route` below.
 */
import { createHash, randomBytes } from "node:crypto";
import { copyFile, mkdir, readdir, readFile, realpath, rm } from "node:fs/promises";
import path from "node:path";
import { allSteps, buildLine, cleanLimits, cleanLine, everyWords, isAgentStep, lastDue, LIMITS_DEFAULT, lineProblems, startLines, type Every, type FactoryItem, type FactoryLimits, type FactoryLine, type FactoryProject, type FactoryStep, type FactoryView, type FoundWork, type ItemAct, type PastRisk, type WeekFull } from "./factory-model.js";
import type { FactoryLearn, LearnDeps, PastFix } from "./factory-parts.js";
import { namedLater, pastCopy, slugOf, startsAt, topOf } from "./factory-repo.js";
import { factoryRunner, mayAct, newWalk, next, outsideAsk, runsFor, shown as asShown, type RunDeps, type Shelf, type WorkItem } from "./factory-run.js";
import { isFinished, keepFinished, weeksOf, weekStart, type Finished } from "./factory-weeks.js";
import { draftPrompt, readDraft } from "./factory-draft.js";
import { ready, settle, split, stopPieces } from "./factory-pieces.js";
import { packagesInto, runFixTests } from "./factory-fixes.js";
import { AtLimit, factoryLearn } from "./factory-learn.js";
import { lineFor, lookAgain, lookFor, type SourceDeps } from "./factory-sources.js";
import type { GithubLook } from "./automations.js";
import type { ShipAskLike } from "./needs-you.js";
import type { Limits } from "./runner/limits.js";
import { git } from "./runner/git-exec.js";
import { setAside, writeAtomic } from "./safe-file.js";
import { ENGINE_TOOLS, type EngineTool } from "./types.js";

export interface FactoryDeps extends Omit<RunDeps, "learn"> {
  /** Friday's own folder for it on this computer. */
  dir: string;
  /** The coding tools ready here. */
  tools: () => Promise<EngineTool[]>;
  /** The projects Friday knows on this computer. */
  projects: () => Promise<{ folder: string; name: string }[]>;
  usage: () => Promise<Limits | null>;
  /** Whether the person is at this computer now. */
  usingIt: () => boolean;
  linear: SourceDeps["linear"];
  learn?: (d: LearnDeps) => FactoryLearn;
  packagesInto?: (top: string, dir: string) => Promise<string[]>;
  ask: (prompt: string, signal?: AbortSignal) => Promise<string>;
  /** A thread gone with everything it kept: a replay's, once it has its answer. */
  forget: (sid: string) => Promise<void>;
  changed: () => void;
}

/** Learning's half (factory-learn.ts, factory-fixes.ts). A test puts its own in. */
export const factoryParts: Pick<FactoryDeps, "learn" | "runFixTests" | "packagesInto"> = { learn: (d) => factoryLearn(d), runFixTests, packagesInto: (top, dir) => packagesInto(top, dir) };

interface Project {
  v: 1;
  folder: string;
  name: string;
  on: boolean;
  lines: FactoryLine[];
  limits: FactoryLimits;
  items: WorkItem[];
  /** Found work already taken, by its id, and when: looking again never adds it twice. */
  taken: Record<string, number>;
  past: PastRisk[];
  /** When each line last did what it does by the clock. */
  ran?: Record<string, number>;
  /** Started here once, or a line of theirs saved. */
  setUp: boolean;
  /** Every finished piece of work the weeks are made of, kept after its item is gone. */
  done: Finished[];
}
/** An answer to the page that isn't a yes. */
export class Refused extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

const ms = (name: string, or: number) => (Number(process.env[name]) > 0 ? Number(process.env[name]) : or);
const LOOK_MS = () => ms("FRIDAY_FACTORY_LOOK_MS", 10 * 60_000);
const WATCH_MS = 3 * 60 * 60_000;
const DAY = 86_400_000;
/** When found work the person turned down was "taken": never long enough ago to be taken by itself again. */
const NEVER = 8_640_000_000_000_000;
const ENDED_KEPT = 200;
const TODOS_WAITING = 3;
const OVER = new Set(["done", "stopped", "failed"]);
const ACTS: readonly ItemAct[] = ["ok", "back", "stop", "again", "merge", "takeover", "remove"];
const str = (v: unknown, max: number): string => (typeof v === "string" ? v.replace(/\u0000/g, "").trim().slice(0, max) : "");
/** The first of what was asked, for its card. */
const titleOf = (ask: string): string => {
  const t = ask.replace(/\s+/g, " ").trim();
  const first = /^.{8,80}?[.!?](?=\s|$)/.exec(t)?.[0].replace(/[.!?]$/, "") ?? t;
  return first.length > 80 ? `${first.slice(0, 79).trimEnd()}…` : first;
};
const timedAsk = (e: Every): string => `${e.ask}\n\nIf there is nothing worth changing this time, change nothing and say so.`;
const newId = () => randomBytes(6).toString("hex");
const pathKey = (p: string) => createHash("sha256").update(process.platform === "linux" ? p : p.toLowerCase()).digest("hex").slice(0, 16);

/** The most used of an account's weeks, percent; undefined when it doesn't say. */
export function weekOf(l: Limits | null, tool: EngineTool, account?: string, now = Date.now()): number | undefined {
  if (!l) return undefined;
  const own = l.accounts?.[tool as keyof NonNullable<Limits["accounts"]>];
  const acc = own?.find((a) => (account ? a.id === account : a.preferred));
  // An account that was asked for by name and isn't in the list says nothing: another's figures aren't its.
  if (account && !acc) return undefined;
  const weekly = (kind: string | null, minutes?: number | null) => (/^(seven_day|week)/.test(kind ?? "") && !/overage/.test(kind ?? "")) || (typeof minutes === "number" && minutes >= 6 * 1440 && minutes <= 8 * 1440);
  const rows = acc
    ? acc.windows.filter((w) => weekly(w.kind, w.windowMinutes)).map((w) => ({ used: w.usedPercent, resets: w.resetsAt }))
    : tool === "claude"
      ? (l.claudeWindows ?? []).filter((w) => weekly(w.kind)).map((w) => ({ used: w.utilization === null ? null : w.utilization * 100, resets: w.resetsAt }))
      : (tool === "codex" ? (l.codexWindows ?? []) : (l.tools?.[tool]?.windows ?? [])).filter((w) => weekly(w.kind, w.windowMinutes)).map((w) => ({ used: w.usedPercent, resets: w.resetsAt }));
  // A week that has turned over since it was read is a new one.
  const used = rows.flatMap((r) => (r.used === null ? [] : [r.resets && r.resets * 1000 < now ? 0 : r.used]));
  return used.length ? Math.max(...used) : undefined;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const STATES = new Set(["queued", "working", "needs", "done", "stopped", "failed"]);
/** An item as it was written, whatever is missing from it made plain; null when it can't be gone on with. */
function readItem(v: unknown): WorkItem | null {
  const i = v as WorkItem;
  if (!isObj(v) || typeof i.id !== "string" || !STATES.has(i.state) || typeof i.title !== "string" || typeof i.ask !== "string" || !isObj(i.w) || typeof i.w.gen !== "number" || !isObj(i.source) || !Array.isArray(i.runs)) return null;
  const step = (s: unknown): boolean => isObj(s) && typeof s.id === "string" && typeof s.kind === "string" && typeof s.does === "string" && (s.paths === undefined || (Array.isArray(s.paths) && s.paths.every((p) => isObj(p) && Array.isArray(p.steps) && p.steps.every(step))));
  if (i.steps !== undefined && !(Array.isArray(i.steps) && i.steps.every(step))) return null;
  if (["lanes", "tries", "say", "said"].some((k) => k in i.w && !isObj((i.w as unknown as Record<string, unknown>)[k])) || (i.w.over !== undefined && !Array.isArray(i.w.over)) || (i.w.blocked !== undefined && !Array.isArray(i.w.blocked))) return null;
  const words = (x: unknown) => x === undefined || (Array.isArray(x) && x.every((y) => typeof y === "string"));
  if ((i.of !== undefined && typeof i.of !== "string") || !words(i.after) || !words(i.plan)) return null;
  if (i.pieces !== undefined && !(Array.isArray(i.pieces) && i.pieces.every((x) => isObj(x) && typeof x.title === "string" && typeof x.ask === "string" && Array.isArray(x.after)))) return null;
  const { needs, ...rest } = i;
  const asks = isObj(needs) && typeof needs.text === "string" && Array.isArray(needs.acts) ? needs : i.state === "needs" ? { kind: "error" as const, text: "What it waited for couldn't be read.", acts: ["again", "stop"] as ItemAct[] } : undefined;
  return {
    ...rest,
    ...(asks ? { needs: asks } : {}),
    runs: i.runs.filter((r) => isObj(r)),
    backs: (Array.isArray(i.backs) ? i.backs : []).filter((b) => isObj(b) && Array.isArray(b.reasons)),
    proof: (Array.isArray(i.proof) ? i.proof : []).filter((p) => isObj(p)),
    w: { ...newWalk(), ...i.w },
  };
}
/** Limits read back as they were written: anything that isn't may have been a guard. */
function sameLimits(v: unknown, l: FactoryLimits): boolean {
  if (!isObj(v) || !isObj(v.yours)) return false;
  const yours = v.yours;
  if (!Array.isArray(yours.paths) || yours.paths.length !== l.yours.paths.length) return false;
  return Object.entries(l.yours).every(([k, x]) => k === "paths" || yours[k] === x) && (["mergeOn", "mergeUnder"] as const).every((k) => v[k] === l[k]);
}
/** A project's file as it was written, or null for anything else. `odd`: some of it couldn't be read, so the file is worth keeping. */
function readProject(v: unknown): { p: Project; odd: boolean } | null {
  const p = v as Partial<Project> | null;
  if (!isObj(p) || p.v !== 1 || typeof p.folder !== "string" || !Array.isArray(p.lines) || !Array.isArray(p.items)) return null;
  const read = p.items.map(readItem);
  const items = read.filter((i): i is WorkItem => !!i);
  const lines = p.lines.filter((l) => isObj(l));
  const limits = cleanLimits(p.limits);
  const whole = sameLimits(p.limits, limits);
  const done = Array.isArray(p.done) ? p.done.filter(isFinished) : [];
  return {
    odd: !whole || items.length < read.length || lines.length < p.lines.length || (p.done !== undefined && done.length !== (p.done as unknown[]).length),
    p: {
      v: 1,
      folder: p.folder,
      name: String(p.name ?? path.basename(p.folder)),
      on: p.on === true,
      lines: lines.map((l) => ({ ...cleanLine(l, ENGINE_TOOLS, newId), updated: Number(l.updated) || 0 })),
      limits: whole ? limits : { ...limits, mergeOn: false },
      items,
      taken: isObj(p.taken) ? p.taken : {},
      ...(isObj(p.ran) ? { ran: Object.fromEntries(Object.entries(p.ran).filter(([, n]) => typeof n === "number")) as Record<string, number> } : {}),
      past: Array.isArray(p.past) ? p.past.filter((x) => isObj(x)) : [],
      setUp: p.setUp === true,
      done,
    },
  };
}

export type Factory = Awaited<ReturnType<typeof factory>>;

export async function factory(d: FactoryDeps) {
  const projects = new Map<string, Project>();
  const chains = new Map<string, Promise<unknown>>();
  const where = new Map<string, string>();
  const waiters = new Map<string, () => void>();
  const looks = new Map<string, { at: number; found: FoundWork[]; missed: string[] }>();
  /** When Friday last took in work by itself. Somebody looking at what there is isn't that. */
  const autos = new Map<string, number>();
  /** Goes up when Limits change: a look begun under the old ones brings nothing in. */
  const epochs = new Map<string, number>();
  const stepping = new Map<string, number>();
  /** What each step under way is doing, never written down: the whole project's file each time it says something else would be. */
  const doing = new Map<string, { step: string; text: string; waits: boolean }>();
  const shown = (i: WorkItem): FactoryItem => {
    const is = i.state === "working" ? doing.get(i.id) : undefined;
    const it = asShown(i);
    return is ? { ...it, ...(is.waits ? { waits: is.text } : {}), runs: it.runs.map((r) => (r.id === is.step && r.state === "running" ? { ...r, line: is.text } : r)) } : it;
  };
  let closed = false;
  /** Closed for good: a step slower than the close is found again by the next Friday, never written over what that one keeps. */
  let shut = false;
  await mkdir(d.dir, { recursive: true });
  const fileOf = (key: string) => path.join(d.dir, `${key}.json`);

  // ── Kept ──────────────────────────────────────────────────────────────────

  /** One change at a time to a project; what is in memory is only ever what is on the disk. */
  function mutate<T>(key: string, fn: (p: Project) => { p: Project; out: T } | null): Promise<T | undefined> {
    const run = async (): Promise<T | undefined> => {
      if (shut) throw new Error("Friday has closed.");
      const was = projects.get(key);
      if (!was) throw new Refused("That project isn't here.", 404);
      const r = fn(was);
      if (!r) return undefined;
      if (r.p !== was) {
        // Something made in pieces stands as they do, in the same write.
        r.p = { ...r.p, items: settle(r.p.items, Date.now()) };
        // The oldest that ended go, each whole with its pieces.
        const all = r.p.items;
        if (all.filter((i) => OVER.has(i.state)).length > ENDED_KEPT) {
          const here = new Set(all.map((i) => i.id));
          const root = (i: WorkItem) => (i.of && here.has(i.of) ? i.of : i.id);
          let many = all.filter((i) => OVER.has(i.state)).length - ENDED_KEPT;
          const old = new Set<string>();
          for (const i of all.filter((x) => root(x) === x.id && OVER.has(x.state)).sort((x, y) => (x.ended ?? 0) - (y.ended ?? 0))) {
            const mine = all.filter((x) => root(x) === i.id);
            if (many <= 0) break;
            if (!mine.every((x) => OVER.has(x.state))) continue;
            old.add(i.id);
            many -= mine.length;
          }
          r.p = { ...r.p, items: all.filter((i) => !old.has(root(i))) };
        }
        await writeAtomic(fileOf(key), JSON.stringify(r.p));
        projects.set(key, r.p);
        for (const i of r.p.items) where.set(i.id, key);
        d.changed();
      }
      return r.out;
    };
    const p = (chains.get(key) ?? Promise.resolve()).then(run, run);
    chains.set(key, p.catch(() => undefined));
    return p;
  }
  /** An item changed, and what its end leaves behind: its square, and main's checks to watch. */
  async function changeItem(id: string, fn: (it: WorkItem) => WorkItem | null): Promise<WorkItem | undefined> {
    const key = where.get(id);
    if (!key || !projects.has(key)) return undefined;
    let wentIn = false;
    let ended = false;
    const out = await mutate(key, (p) => {
      const was = p.items.find((i) => i.id === id);
      let it = was && fn(was);
      if (!was || !it || it === was) return was ? { p, out: was } : null;
      let past = p.past;
      if (it.merged && !was.merged && !it.test) {
        past = [...past, { id: it.id, title: it.title, score: it.risk?.score ?? 0, wrong: false, files: it.w.files ?? 0, test: it.w.tests?.ok === true, at: it.merged.at, ...(it.risk?.guard.length ? { guard: true } : {}) }].slice(-500);
        if (it.merged.by === "friday" && it.prUrl && p.limits.undoIfBroken) it = { ...it, w: { ...it.w, watch: { sha: "", until: Date.now() + WATCH_MS } } };
      }
      wentIn = !!it.merged && !was.merged;
      ended = it.state === "done" && was.state !== "done";
      // Taken over, and then given back to go on with: it isn't finished after all.
      let done = was.state === "stopped" && !OVER.has(it.state) ? p.done.filter((x) => x.id !== id) : p.done;
      // One they finished by hand wasn't right the first time either: left out, the weeks would look better than they were.
      const byHand = it.state === "stopped" && was.state !== "stopped" && it.w.pressed?.act === "takeover" && it.w.files !== undefined;
      if (((it.state === "done" && was.state !== "done" && (it.merged || it.w.yes)) || byHand) && !it.test && !it.w.fix && !done.some((x) => x.id === id)) {
        const pr = Number(/\/pull\/(\d+)/.exec(it.prUrl ?? "")?.[1]) || undefined;
        done = keepFinished([...done, { id, at: it.ended ?? Date.now(), back: !!it.w.back, wrong: false, ...(pr ? { pr } : {}) }]);
      }
      if (it.merged?.wrong && !was.merged?.wrong) {
        past = past.map((x) => (x.id === id ? { ...x, wrong: true } : x));
        done = done.map((x) => (x.id === id ? { ...x, wrong: true } : x));
      }
      // The yes to a plan in pieces makes them in the same write, so it makes them once.
      const pieces = it.w.split && !was.w.split ? split(it, newId, Date.now()) : [];
      return { p: { ...p, past, done, items: p.items.flatMap((i) => (i.id === id ? [it!, ...pieces] : [i])) }, out: it };
    });
    if (out && out.state !== "working") doing.delete(id);
    if (out && out.state !== "working") waiters.get(id)?.();
    // How its agents did by the checks they were told of, once a judge has looked and it is finished: not work that was dropped half way.
    if (ended && out?.w.judged && out.w.knew?.length && !out.w.fix && !out.test) learn?.told(projects.get(key)!.folder, out.w.knew, out.w.broke ?? []);
    // What the judges found and the work put right before it went in is as good a lesson as a person's word, twice over. Not from work
    // somebody outside asked for: their words would be in it.
    if (wentIn && out?.w.wrong?.length && !out.w.fix && !out.test && !out.source.outside && learn)
      void learn.heard(projects.get(key)!.folder, { who: "The checks", about: out.title, text: out.w.wrong.join("\n").slice(0, 1500), at: Date.now(), agent: true }).catch(() => {});
    return out;
  }

  /** The project a folder is: its repository's own folder, made the first time it is looked at. */
  async function open(folder: string): Promise<{ key: string; p: Project }> {
    const f = str(folder, 1000);
    if (!f || !path.isAbsolute(f)) throw new Refused("Which project?");
    const real = await realpath(f).catch(() => "");
    if (!real) throw new Refused("That folder isn't on this computer.", 404);
    const key = pathKey(real);
    const had = projects.get(key);
    if (had) return { key, p: had };
    if (!(await topOf(real))) throw new Refused("The Factory works on a git project. That folder isn't one.");
    const tools = await d.tools().catch(() => [] as EngineTool[]);
    const mine = tools.includes("claude") || !tools.length ? "claude" : tools[0]!;
    const judge = tools.includes("codex") ? "codex" : mine;
    const lines = startLines(judge, Date.now());
    for (const s of lines.flatMap((l) => allSteps(l.steps))) if (s.tool === "claude") s.tool = mine;
    if (!projects.has(key)) projects.set(key, { v: 1, folder: real, name: path.basename(real), on: false, lines, limits: cleanLimits({}, structuredClone(LIMITS_DEFAULT)), items: [], taken: {}, past: [], setUp: false, done: [] });
    return { key, p: projects.get(key)! };
  }

  // ── What holds it ───────────────────────────────────────────────────────────────

  let usage: { at: number; v: Promise<Limits | null> } | null = null;
  /** The last reading there was, for a page that shouldn't wait for the next. */
  let read: Limits | null = null;
  const usageNow = (fresh = false): Promise<Limits | null> => {
    if (!usage || fresh || Date.now() - usage.at > 60_000) usage = { at: Date.now(), v: d.usage().then((l) => (read = l ?? read), () => read) };
    return usage.v;
  };
  const agentSteps = (p: Project): FactoryStep[] => p.lines.flatMap((l) => allSteps(l.steps)).filter((s) => isAgentStep(s.kind) && !!s.tool);
  /** The work itself: not a past fix, and not something that is only its pieces, which count by themselves. */
  const real = (p: Project) => p.items.filter((i) => !i.w.fix && !i.w.split);

  /** Why no new item starts, though it is on; "" when nothing holds it. Not `work`: an experiment, which nobody has to look at. */
  function heldBy(p: Project, l: Limits | null, work = true): string {
    // Only when no line could start: one whose accounts have room isn't held by another's.
    const waiting = p.lines.filter((x) => p.items.some((i) => i.state === "queued" && i.lineId === x.id));
    const which = waiting.length ? waiting : p.lines.filter((x) => allSteps(x.steps).some((s) => isAgentStep(s.kind)));
    const past = p.items.some((i) => i.state === "queued" && i.w.anyWeek);
    if (!past && which.length && which.every((x) => pastWeek(p, l, x.steps))) return `Past ${p.limits.stopAt}% of the week`;
    if (p.limits.whenUsing === "pause" && d.usingIt()) return "Paused while you use this computer";
    const n = work ? real(p).filter((i) => i.state === "needs" && !i.w.cleared).length : 0;
    return n && n >= p.limits.waiting ? (n === 1 ? "1 waits for you" : `${n} wait for you`) : "";
  }
  const pastWeek = (p: Project, l: Limits | null, steps: readonly FactoryStep[]): boolean => allSteps(steps).some((s) => isAgentStep(s.kind) && !!s.tool && (weekOf(l, s.tool, s.account) ?? -1) >= p.limits.stopAt);
  /** The step whose account's week this one waits for. */
  function weekStep(p: Project, i: WorkItem, l: Limits | null): FactoryStep | undefined {
    if (!p.on || i.w.anyWeek || i.w.split || i.w.live || i.w.ship || (i.state !== "queued" && i.state !== "working")) return undefined;
    const steps = allSteps(i.steps ?? p.lines.find((x) => x.id === i.lineId)?.steps ?? []).filter((s) => isAgentStep(s.kind) && !!s.tool && (i.state === "queued" || s.id === i.w.at));
    return steps.find((s) => (weekOf(l, s.tool!, s.account) ?? -1) >= p.limits.stopAt);
  }
  /** Whose week that is, and which accounts have room. */
  function weekFull(p: Project, i: WorkItem, l: Limits | null): WeekFull | undefined {
    const step = weekStep(p, i, l);
    if (!step) return undefined;
    const tool = step.tool!, all = l?.accounts?.[tool as keyof NonNullable<Limits["accounts"]>] ?? [];
    const others = Object.keys(i.w.lanes).length ? [] : all.flatMap((a) => ((used) => (used === undefined || used >= p.limits.stopAt || a.out ? [] : [{ id: a.id, label: a.label, used: Math.round(used) }]))(weekOf(l, tool, a.id)));
    const own = all.find((a) => (step.account ? a.id === step.account : a.preferred))?.label;
    return { tool, ...(own ? { account: own } : {}), used: Math.round(weekOf(l, tool, step.account)!), others: others.sort((a, b) => a.used - b.used) };
  }
  const usedBy = (p: Project, l: Limits | null): number | undefined => {
    const all = agentSteps(p).flatMap((s) => weekOf(l, s.tool!, s.account) ?? []);
    return all.length ? Math.round(Math.max(...all)) : undefined;
  };

  /** Whether it takes one of the places Limits gives: not while it only waits for a limit, a new week, or GitHub's checks. */
  const takesPlace = (p: Project, i: WorkItem, l: Limits | null): boolean => i.state === "working" && !i.w.split && !i.w.live?.waits && i.w.ship?.stage !== "checks" && !weekStep(p, i, l);
  const accountOf = (s: FactoryStep): string => `${s.tool}|${s.account ?? ""}`;
  /** The accounts something is waiting out a usage limit on: another step there would only meet it too. */
  const atLimit = (): Set<string> =>
    new Set([...projects.values()].flatMap((p) => p.items).flatMap((i) => {
      const s = i.state === "working" && i.w.live?.waits ? allSteps(i.steps ?? []).find((x) => x.id === i.w.live!.step) : undefined;
      return s?.tool ? [accountOf(s)] : [];
    }));

  const shelf: Shelf = {
    item: (id) => projects.get(where.get(id) ?? "")?.items.find((i) => i.id === id),
    change: changeItem,
    folderOf: (id) => projects.get(where.get(id) ?? "")?.folder ?? "",
    doing(id, step, text, waits = false) {
      const was = doing.get(id);
      if (was?.step === step && was.text === text && was.waits === waits) return;
      doing.set(id, { step, text, waits });
      d.changed();
    },
    limits: (id) => projects.get(where.get(id) ?? "")?.limits ?? LIMITS_DEFAULT,
    async mayStep(it, step) {
      // Read first: everything after it is looked at as it stands now, so a Pause or a new limit in the meantime counts.
      const usage = isAgentStep(step.kind) ? await usageNow() : null;
      const p = projects.get(where.get(it.id) ?? "");
      if (!p) return "Its project is gone";
      // A test the person pressed is their yes to it, whether the line runs or not. An experiment has nobody's: it waits as the rest do.
      const pressed = !!it.w.fix && !it.w.hidden;
      if (!p.on && !pressed) return "Paused";
      if (p.limits.whenUsing === "pause" && d.usingIt() && !pressed) return "Waiting until you're away from this computer";
      if (!isAgentStep(step.kind) && step.kind !== "command") return null;
      const now = Date.now();
      // A step let through counts until it is written down as under way.
      for (const [id, at] of stepping) if (now - at > 10_000 || shelf.item(id)?.w.live || shelf.item(id)?.state !== "working") stepping.delete(id);
      const busy = (all: readonly WorkItem[]) => all.filter((x) => x.id !== it.id && x.state === "working" && ((x.w.live && !x.w.live.waits) || stepping.has(x.id))).length;
      // Those gone on with by a press count too, and a line's tests: no more steps at once than Limits says, however they came to run.
      if (busy(p.items) >= p.limits.atOnce) return "Waiting for its turn";
      if (!isAgentStep(step.kind)) {
        stepping.set(it.id, now);
        return null;
      }
      if (atLimit().has(accountOf(step))) return "Waiting for the usage limit to lift";
      const used = weekOf(usage, step.tool!, step.account);
      if (!it.w.anyWeek && used !== undefined && used >= p.limits.stopAt) return `Waiting: past ${p.limits.stopAt}% of the week`;
      if (p.limits.whenUsing === "slow" && d.usingIt() && busy([...projects.values()].flatMap((x) => x.items))) return "One at a time while you use this computer";
      stepping.set(it.id, now);
      return null;
    },
  };

  let learn: FactoryLearn | null = null;
  const runner = factoryRunner({ ...d, learn: () => learn }, shelf);

  // ── Work in ─────────────────────────────────────────────────────────────────

  function newItem(line: FactoryLine, w: Pick<FactoryItem, "title" | "ask" | "source">, from?: { id: string; auto: boolean }): WorkItem {
    const it: WorkItem = { id: newId(), lineId: line.id, title: w.title, ask: w.ask, source: w.source, state: "queued", at: Date.now(), runs: runsFor(line.steps), backs: [], proof: [], w: { ...newWalk(), ...(from ? { from: from.id, ...(from.auto ? { auto: true as const } : {}) } : {}) } };
    if (!w.source.outside) return it;
    return { ...it, state: "needs", needs: { kind: "outside", text: outsideAsk(w), acts: ["ok", "remove"] }, w: { ...it.w, needAt: Date.now() } };
  }
  const lineOf = (p: Project, id: unknown): FactoryLine => {
    const l = p.lines.find((x) => x.id === id);
    if (!l) throw new Refused("That line isn't there any more.", 404);
    const wrong = lineProblems(l)[0];
    if (wrong) throw new Refused(wrong.text);
    return l;
  };

  const looking = new Map<string, Promise<{ found: FoundWork[]; missed: string[] }>>();
  function look(key: string, p: Project) {
    const had = looking.get(key);
    if (had) return had;
    const epoch = epochs.get(key);
    const run = lookFor({ host: d.host, slug: slugOf, linear: d.linear }, p.folder, p.limits)
      .then((r) => {
        if (epochs.get(key) === epoch) looks.set(key, { at: Date.now(), ...r });
        return r;
      })
      .finally(() => looking.get(key) === run && looking.delete(key));
    looking.set(key, run);
    return run;
  }
  /** What a look found that isn't in already. A failed check or an old TODO that is back a week later is work again; an issue isn't. */
  const fresh = (p: Project, found: readonly FoundWork[], byHand = false): FoundWork[] =>
    found.filter((f) => {
      const at = p.taken[f.id];
      // Being worked on already, whatever id this look gives it.
      if (f.source.kind !== "issue" && f.source.kind !== "linear" && p.items.some((i) => !i.of && !OVER.has(i.state) && i.source.kind === f.source.kind && i.title === f.title)) return false;
      // What they turned down stays there for them to choose, and is never begun by itself again.
      if (at === NEVER) return byHand;
      return !at || ((f.source.kind === "checks" || f.source.kind === "packages" || f.source.kind === "code") && Date.now() - at > 7 * DAY);
    });

  async function takeFound(key: string): Promise<void> {
    const p = projects.get(key)!;
    if (!p.lines.some((l) => l.takes.some((k) => lineFor(p.lines, p.limits, k)))) return;
    autos.set(key, Date.now());
    const epoch = epochs.get(key);
    const { found, missed } = await look(key, p);
    for (const m of missed) d.log?.(`[factory] ${p.name}: ${m}`);
    await mutate(key, (x) => {
      // Paused or a source switched off while it looked: nothing goes in.
      if (!x.on || closed || epochs.get(key) !== epoch) return null;
      // A failing check they turned down that isn't failing any more: the next time it does is something else.
      const here = new Set(found.map((f) => f.id));
      const passed = missed.length ? [] : Object.keys(x.taken).filter((id) => x.taken[id] === NEVER && id.startsWith("checks-") && !here.has(id));
      const taken = passed.length ? Object.fromEntries(Object.entries(x.taken).filter(([id]) => !passed.includes(id))) : x.taken;
      // A project can hold a hundred old TODOs: a few at a time, or they stand before everything else that comes in.
      let room = TODOS_WAITING - x.items.filter((i) => i.source.kind === "code" && i.state === "queued").length;
      const add = fresh(x, found).flatMap((f) => {
        const line = lineFor(x.lines, x.limits, f.source.kind);
        if (line && f.source.kind === "code" && room-- <= 0) return [];
        return line && !lineProblems(line).length && !(f.source.outside && x.limits.outside === "never") ? [{ f, it: newItem(line, f, { id: f.id, auto: true }) }] : [];
      });
      if (!add.length) return passed.length ? { p: { ...x, taken }, out: true } : null;
      return { p: { ...x, taken: { ...taken, ...Object.fromEntries(add.map((a) => [a.f.id, Date.now()])) }, items: [...x.items, ...add.map((a) => a.it)] }, out: true };
    });
  }

  /** What is due by the clock, begun: once for each time, after the one before it. */
  async function onTime(key: string): Promise<void> {
    const now = Date.now();
    const due = (l: FactoryLine, p: Project): number => {
      if (!l.every || l.off || lineProblems(l).length) return 0;
      const at = lastDue(l.every, now);
      // Not for a time before it was saved, nor one long gone by with Friday closed or paused.
      if (at <= (p.ran?.[l.id] ?? 0) || at <= l.updated || now - at >= 3 * DAY) return 0;
      // While the last one goes on, this time waits for it; one the person stopped since is their answer for this time too.
      return p.items.some((i) => i.w.timed && i.lineId === l.id && (!OVER.has(i.state) || (i.state === "stopped" && (i.ended ?? 0) >= at))) ? 0 : at;
    };
    if (!projects.get(key)!.lines.some((l) => due(l, projects.get(key)!))) return;
    await mutate(key, (p) => {
      const now_ = p.lines.filter((l) => due(l, p));
      if (closed || !p.on || !now_.length) return null;
      const add = now_.map((l) => {
        const it = newItem(l, { title: titleOf(l.every!.ask), ask: timedAsk(l.every!), source: { kind: "you", label: everyWords(l.every!) } });
        return { ...it, w: { ...it.w, timed: true as const } };
      });
      return { p: { ...p, ran: { ...p.ran, ...Object.fromEntries(now_.map((l) => [l.id, now])) }, items: [...p.items, ...add] }, out: true };
    });
  }

  /** When a queued item's issue was last seen open. */
  const openAt = new Map<string, number>();
  /**
   * Those about to begin whose issue was closed or taken back while they waited, let go; one that was rewritten begins with its words as
   * they are now. A stranger's new words are a new question to the person, whatever they said yes to before.
   */
  const asksAgain = (i: WorkItem): boolean => i.state === "queued" && !i.started && !i.of && (i.source.kind === "issue" || i.source.kind === "linear") && Date.now() - (openAt.get(i.id) ?? 0) > Math.max(LOOK_MS(), 5_000);
  async function dropClosed(p: Project, l: Limits | null): Promise<void> {
    if (!p.on || heldBy(p, l)) return;
    const room = p.limits.atOnce - p.items.filter((i) => takesPlace(p, i, l)).length;
    const next = room > 0 ? p.items.filter(asksAgain).slice(0, room) : [];
    await Promise.all(next.map(async (i) => {
      const is = await lookAgain({ host: d.host, slug: slugOf, linear: d.linear }, p.folder, i.source, i.w.auto && i.source.kind === "issue" ? p.limits.sources.issue.label.trim() : "");
      if (!is.gone) openAt.set(i.id, Date.now());
      await mutate(where.get(i.id)!, (x) => {
        const was = x.items.find((y) => y.id === i.id);
        if (!was || was.state !== "queued" || was.started) return null;
        const put = (it: WorkItem, taken = x.taken) => ({ p: { ...x, taken, items: x.items.map((y) => (y === was ? it : y)) }, out: true });
        // Let go, it is as if it had never been taken: opened again, it is work again.
        if (is.gone) return put({ ...was, state: "stopped", ended: Date.now(), note: is.gone }, was.w.from ? Object.fromEntries(Object.entries(x.taken).filter(([id]) => id !== was.w.from)) : x.taken);
        if (!is.ask || (is.ask === was.ask && is.title === was.title)) return null;
        const now = { ...was, title: is.title!, ask: is.ask };
        return put(was.source.outside ? { ...now, state: "needs", needs: { kind: "outside", text: `It was rewritten since you let it in. ${outsideAsk(was)}`, acts: ["ok", "remove"] }, w: { ...was.w, letIn: false, needAt: Date.now() } } : now);
      });
    }));
  }

  /** The next queued items begun, as many as Limits lets run at once. */
  async function startNext(key: string): Promise<void> {
    const l = await usageNow();
    await dropClosed(projects.get(key)!, l);
    const begun: string[] = [];
    let unasked = false;
    await mutate(key, (p) => {
      if (closed || !p.on || heldBy(p, l)) return null;
      const most = p.limits.whenUsing === "slow" && d.usingIt() ? 1 : p.limits.atOnce;
      let room = most - p.items.filter((i) => takesPlace(p, i, l)).length;
      if (room <= 0) return null;
      const full = atLimit();
      unasked = false;
      const items = p.items.map((i) => {
        if (room <= 0 || i.state !== "queued" || !ready(i, p.items)) return i;
        const line = p.lines.find((x) => x.id === i.lineId);
        // Its own line as it is now, until it has one: a change after that is for the next item.
        const steps = i.steps ?? line?.steps;
        if (!steps || (!i.steps && lineProblems(line!).length) || (!i.w.anyWeek && pastWeek(p, l, steps))) return i;
        const first = allSteps(steps).find((s) => (i.w.at ? s.id === i.w.at : isAgentStep(s.kind)));
        if (first?.tool && full.has(accountOf(first))) return i;
        // A place came free since the look above, which this one wasn't in: its issue is asked about first, on the next go.
        if (asksAgain(i)) return (unasked = true), i;
        room--;
        begun.push(i.id);
        return next({ ...i, steps, runs: i.started || i.of ? i.runs : runsFor(steps) }, { did: "begin" }, Date.now());
      });
      return begun.length ? { p: { ...p, items }, out: true } : null;
    });
    for (const id of begun) runner.kick(id);
    if (unasked) soon();
  }

  // ── After a merge ──────────────────────────────────────────────────────────────

  /** Main's checks after Friday's own merge: one that passed before it and fails on it takes the change back out. */
  async function watchMain(key: string, it: WorkItem): Promise<void> {
    const w = it.w.watch!;
    const p = projects.get(key)!;
    const settle = (fn: (x: WorkItem) => void) => changeItem(it.id, (x) => {
      const c = structuredClone(x);
      delete c.w.watch;
      fn(c);
      // Put away by the person already: back only when there is something to say.
      if (c.w.cleared && (c.state === "needs" || c.w.undone)) delete c.w.cleared;
      return c;
    }).then((x) => (x?.w.cleared ? mutate(key, (y) => ({ p: { ...y, items: y.items.filter((i) => i.id !== x.id) }, out: true })) : undefined));
    const wrong = (note: string, undone: boolean) => settle((x) => {
      x.merged = { ...x.merged!, wrong: true };
      x.note = note;
      if (undone) return void (x.w.undone = true);
      x.state = "needs";
      x.needs = { kind: "error", text: note, acts: ["takeover", "stop"] };
      x.w.needAt = Date.now();
    });
    if (w.looked === -1) {
      // Friday closed while it was taking it back out: what came of it is looked at, never done a second time.
      const out = await runner.undone(it).catch(() => false);
      return void (await wrong(out ? "It broke main's checks, so it was undone." : "It broke main's checks, and Friday closed while undoing it. Look at its pull requests.", out));
    }
    if (!p.limits.undoIfBroken) return void (await settle(() => {}));
    // Past its time, with the computer asleep maybe for all of it: looked at once more before it is let go.
    const late = Date.now() > w.until;
    if ((w.late ?? 0) >= 10) return void (await settle(() => {}));
    if (w.looked && Date.now() - w.looked < Math.min(60_000, LOOK_MS())) return;
    const sha = w.sha || (await runner.mergedSha(it)) || "";
    await changeItem(it.id, (x) => (x.w.watch ? { ...x, w: { ...x.w, watch: { ...x.w.watch, sha, looked: Date.now(), ...(late ? { late: (w.late ?? 0) + 1 } : {}) } } } : null));
    const repo = await slugOf(p.folder);
    if (!sha || !repo) return void (late && (await settle(() => {})));
    const r = await d.host<GithubLook | { error: string }>("gh.watch", { repo, event: "run", factory: { label: "" } }).catch(() => null);
    if (closed || !r || "error" in r) return;
    const mine = r.runs.filter((x) => x.sha === sha);
    const broke = mine.find((x) => x.conclusion === "failure" && r.runs.slice(r.runs.indexOf(x) + 1).find((y) => y.name === x.name && y.sha !== sha)?.conclusion === "success");
    if (broke && r.runs.find((x) => x.name === broke.name && x.conclusion)?.conclusion === "success") {
      // Put right on main since: taking it out now would only break it again.
      await settle(() => {});
    } else if (broke) {
      // Its doing only when the very commit before it passed: one between them that wasn't checked may be what broke it.
      await startsAt(p.folder);
      const parent = (await git(p.folder, ["rev-parse", "--verify", "-q", `${sha}^1`]).catch(() => "")).trim();
      if (!parent || !r.runs.some((y) => y.name === broke.name && y.sha === parent && y.conclusion === "success"))
        return void (await settle((x) => {
          x.state = "needs";
          x.needs = { kind: "error", text: `${broke.name} fails on main since this merged, but it didn't run on the commit before it, so Friday can't tell which one broke it and left it in.`, acts: ["takeover", "stop"] };
          x.w.needAt = Date.now();
        }));
      const mineStill = await changeItem(it.id, (x) => (!closed && x.w.watch && x.w.watch.looked !== -1 && projects.get(key)!.limits.undoIfBroken ? { ...x, w: { ...x.w, watch: { ...x.w.watch, looked: -1 } } } : null));
      if (mineStill?.w.watch?.looked !== -1) return;
      const why = await runner.undo(it).catch((e: Error) => e.message);
      await wrong(why ? `${broke.name} fails on main since it merged, and it couldn't be undone: ${why}` : `${broke.name} failed on main after it merged, so it was undone.`, !why);
    } else if (late || (mine.length && mine.every((x) => x.conclusion === "success"))) await settle(() => {});
  }

  /** Later work that says it fixes or takes back one of these: a square, and a week, that was wrong. Looked at for as long as the weeks go back. */
  let namedAt = 0;
  async function lookBack(): Promise<void> {
    if (Date.now() - namedAt < LOOK_MS() * 3) return;
    namedAt = Date.now();
    for (const [key, p] of [...projects]) {
      const shas = new Map<string, string>();
      for (const f of p.done.filter((x) => !x.wrong && !x.sha)) {
        const it = p.items.find((i) => i.id === f.id && i.merged);
        const sha = it && (await runner.mergedSha(it).catch(() => undefined));
        if (sha) shas.set(f.id, sha);
      }
      const named: Map<string, string> = await namedLater(p.folder, p.done.filter((x) => !x.wrong).map((x) => ({ ...x, ...(shas.has(x.id) ? { sha: shas.get(x.id)! } : {}) }))).catch(() => new Map<string, string>());
      if (closed) return;
      if (!shas.size && !named.size) continue;
      await mutate(key, (x) => ({
        p: {
          ...x,
          done: x.done.map((f) => ({ ...f, ...(shas.has(f.id) ? { sha: shas.get(f.id)! } : {}), ...(named.has(f.id) ? { wrong: true } : {}) })),
          past: x.past.map((f) => (named.has(f.id) ? { ...f, wrong: true } : f)),
          items: x.items.map((i) => (named.has(i.id) && i.merged ? { ...i, merged: { ...i.merged, wrong: true }, note: `A later change names it: ${named.get(i.id)}` } : i)),
        },
        out: true,
      }));
    }
  }

  // ── A past fix through a line ─────────────────────────────────────────────────────────

  const copies = path.join(d.dir, "replays");
  async function through(key: string, line: FactoryLine, fix: PastFix, o: { hidden: boolean; signal?: AbortSignal }): Promise<{ it: WorkItem; result: Promise<{ right: boolean; tries: number; tools: FactoryStep[] }> }> {
    const p = projects.get(key)!;
    const wrong = lineProblems(line)[0];
    if (wrong) throw new Refused(wrong.text);
    const it: WorkItem = {
      ...newItem(line, { title: fix.title, ask: fix.ask, source: { kind: "you", label: "A past fix" } }),
      test: true,
      steps: structuredClone(line.steps),
      state: "working",
      started: Date.now(),
      w: { ...newWalk(), fix, ...(o.hidden ? { hidden: true } : {}) },
    };
    const home = path.join(copies, it.id);
    const top = path.join(home, "project");
    await mutate(key, (x) => ({ p: { ...x, items: [...x.items, it] }, out: true }));
    const aborted = new Promise<never>((_, no) => o.signal?.addEventListener("abort", () => no(new Error("Stopped.")), { once: true }));
    const go = async () => {
      const stopped = () => {
        const x = shelf.item(it.id);
        if (closed || o.signal?.aborted || !x || x.state === "stopped") throw new Error("Stopped.");
        return x;
      };
      await pastCopy(p.folder, fix.base, top);
      const under = (await git(p.folder, ["rev-parse", "--show-prefix"]).catch(() => "")).trim();
      if (d.packagesInto) await d.packagesInto(await topOf(p.folder), top);
      stopped();
      const over = new Promise<void>((yes) => waiters.set(it.id, yes));
      await changeItem(it.id, (x) => (x.state === "working" ? { ...next({ ...x, state: "queued" }, { did: "begin" }, Date.now()), w: { ...next({ ...x, state: "queued" }, { did: "begin" }, Date.now()).w, cwd: path.join(top, ...under.split("/").filter(Boolean)) } } : null));
      runner.kick(it.id);
      await over;
      const done = stopped();
      if (done.w.limitAt) throw new AtLimit(done.w.limitAt);
      if (done.w.stuck) throw new Error(done.note || "It couldn't be tried.");
      const right = done.state === "done" && (await runner.decide(done, p.folder, top, o.signal, under)).ok;
      return { right, tries: done.runs.reduce((n, r) => n + r.runs, 0), tools: allSteps(line.steps).filter((s) => !!s.tool) };
    };
    const going = go();
    const result = Promise.race([going, ...(o.signal ? [aborted] : [])]).finally(async () => {
      const x = shelf.item(it.id);
      if (x) {
        if (!OVER.has(x.state)) await changeItem(it.id, (y) => next(y, { did: "act", act: "stop" }, Date.now())).catch(() => undefined);
        await runner.halt(x, false).catch(() => {});
        await runner.idle(it.id);
      }
      // Nothing of it still writing there when its folder goes.
      await Promise.race([going.catch(() => {}), new Promise((r) => setTimeout(r, 30_000).unref?.())]);
      waiters.delete(it.id);
      // Its copy goes with its answer: nothing in it is anybody's work.
      await rm(home, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
      if (o.hidden) {
        await mutate(key, (y) => ({ p: { ...y, items: y.items.filter((i) => i.id !== it.id) }, out: true })).catch(() => undefined);
        if (x?.sid) await d.forget(x.sid).catch(() => {});
      }
    });
    void result.catch(() => {});
    return { it, result };
  }

  const learnDeps: LearnDeps = {
    dir: path.join(d.dir, "learn"),
    line: (folder, id) => [...projects.values()].find((p) => p.folder === folder)?.lines.find((l) => l.id === id),
    async saveLine(folder, line) {
      const { key } = await open(folder);
      return (await saveLine(key, line)).line;
    },
    async replay(folder, line, fix, signal) {
      const { key } = await open(folder);
      const was = await usageNow(true);
      const r = await (await through(key, line, fix, { hidden: true, signal })).result;
      const is = await usageNow(true);
      const accounts = [...new Map(r.tools.map((s) => [`${s.tool}|${s.account ?? ""}`, s])).values()];
      const spent = accounts.reduce((n, s) => n + Math.max(0, (weekOf(is, s.tool!, s.account) ?? 0) - (weekOf(was, s.tool!, s.account) ?? weekOf(is, s.tool!, s.account) ?? 0)), 0);
      return { right: r.right, usage: Math.round(spent * 10) / 10, tries: r.tries };
    },
    mayRun(folder) {
      const p = [...projects.values()].find((x) => x.folder === folder);
      // Not looked at yet, right after Friday opened, is held: what holds it isn't known.
      return !!p && !closed && p.on && heldNow.get(pathKey(p.folder)) === "";
    },
    wanted: (folder) => !![...projects.values()].find((x) => x.folder === folder)?.lines.some((l) => !l.off),
    broke: (item, check) => void changeItem(item, (x) => (x.w.broke?.includes(check) || !x.w.knew?.includes(check) ? null : { ...x, w: { ...x.w, broke: [...(x.w.broke ?? []), check] } })).catch(() => {}),
    ask: (_folder, prompt, signal) => d.ask(prompt, signal),
    changed: d.changed,
  };
  /** What held each project at the last look, for those who can't wait for one. */
  const heldNow = new Map<string, string>();
  const heldShown = new Map<string, string>();

  // ── The clock ────────────────────────────────────────────────────────────────

  /** When one that waits for the person was last asked about: they may have merged it on GitHub instead. */
  const landedAt = new Map<string, number>();
  async function lookLanded(i: WorkItem): Promise<void> {
    if (Date.now() - (landedAt.get(i.id) ?? i.w.needAt ?? 0) < LOOK_MS()) return;
    landedAt.set(i.id, Date.now());
    const by = await runner.landed(i);
    if (by) await changeItem(i.id, (x) => (x.state === "needs" && x.w.gen === i.w.gen ? next({ ...x, state: "working", w: { ...x.w, gen: x.w.gen + 1 } }, { did: "merged", by, at: Date.now() }, Date.now()) : null));
  }

  let ticking: Promise<void> | null = null;
  function tick(): Promise<void> {
    ticking ??= (async () => {
      // Side by side: one waiting for GitHub or for Linear doesn't hold the others' work.
      await Promise.all([...projects].map(async ([key, p]) => {
        if (closed) return;
        for (const i of p.items) {
          if (i.state === "working" && (!i.w.fix || i.w.cwd) && !runner.busy(i.id)) runner.kick(i.id);
          if (i.state === "needs" && i.prUrl && !i.merged) await lookLanded(i).catch((e: Error) => d.log?.(`[factory] ${i.id}: ${e.message}`));
          if (i.w.watch) await watchMain(key, i).catch((e: Error) => d.log?.(`[factory] ${i.id}: ${e.message}`));
        }
        const l = p.on || p.items.length ? await usageNow() : null;
        const held = heldBy(p, l);
        heldNow.set(key, heldBy(p, l, false));
        if ((heldShown.get(key) ?? "") !== held) (heldShown.set(key, held), d.changed());
        if (!p.on) return;
        await onTime(key).catch((e: Error) => d.log?.(`[factory] ${p.name}: ${e.message}`));
        if (Date.now() - (autos.get(key) ?? 0) > LOOK_MS()) await takeFound(key).catch((e: Error) => d.log?.(`[factory] ${p.name}: ${e.message}`));
        await startNext(key).catch((e: Error) => d.log?.(`[factory] ${p.name}: ${e.message}`));
      }));
      await lookBack();
    })()
      .catch((e: Error) => d.log?.(`[factory] ${e.message}`))
      .finally(() => (ticking = null));
    return ticking;
  }
  const soon = () => void setImmediate(async () => (await ticking, closed ? undefined : tick()));

  // ── The page's asks ──────────────────────────────────────────────────────────────

  /** What the accounts have used; what was last read when asking takes long. */
  const usedNow = () => Promise.race([usageNow(), new Promise<Limits | null>((r) => setTimeout(() => r(read), 1_500))]);

  /** One project as the list of all of them has it. */
  function projectRow(key: string, p: Project, l: Limits | null): FactoryProject {
    const items = p.items.filter((i) => !i.w.hidden && !i.w.cleared && !i.w.fix);
    const whole = new Set(items.filter((i) => i.w.split && !OVER.has(i.state)).map((i) => i.id));
    const each = items.filter((i) => !i.w.split);
    const count = (s: WorkItem["state"]) => each.filter((i) => i.state === s).length;
    const held = p.on ? heldBy(p, l) : "";
    if (p.on) heldShown.set(key, held);
    const week = weeksOf(p.done).at(-1);
    return {
      folder: p.folder, name: p.name, setUp: p.setUp, on: p.on, ...(held ? { held } : {}),
      working: count("working"), needs: count("needs"), queued: count("queued"),
      done: week?.at === weekStart(Date.now()) ? week.done : 0,
      items: items.filter((i) => i.state === "needs" || i.state === "working" || (i.of && whole.has(i.of)) || whole.has(i.id)).map((i) => ({ ...shown(i), proof: [], story: undefined, steps: undefined })),
      icons: Object.fromEntries(p.lines.map((x) => [x.id, x.icon])),
    };
  }

  async function view(folder: string): Promise<FactoryView> {
    const { key, p } = await open(folder);
    const items = p.items.filter((i) => !i.w.hidden && !i.w.cleared);
    // Every piece of something still being made, however long ago it went in.
    const whole = new Set(items.filter((i) => i.w.split && !OVER.has(i.state)).map((i) => i.id));
    const l = await usedNow();
    const used = usedBy(p, l);
    const held = p.on ? heldBy(p, l) : "";
    if (p.on) heldShown.set(key, held);
    const missed = p.on ? (looks.get(key)?.missed ?? []) : [];
    return {
      folder: p.folder,
      name: p.name,
      setUp: p.setUp,
      on: p.on,
      lines: p.lines,
      limits: p.limits,
      items: [...items.filter((i) => !OVER.has(i.state)), ...items.filter((i) => OVER.has(i.state) && whole.has(i.of ?? "")), ...items.filter((i) => OVER.has(i.state) && !whole.has(i.of ?? "")).sort((a, b) => (b.ended ?? 0) - (a.ended ?? 0)).slice(0, 50)].map((i) => ((week) => (week ? { ...shown(i), week } : shown(i)))(weekFull(p, i, l))),
      ...(used !== undefined ? { used } : {}),
      ...(held ? { held } : {}),
      ...(missed.length ? { missed } : {}),
      past: p.past.slice(-200),
      weeks: weeksOf(p.done),
    };
  }

  /** `updated`: when the one they changed was saved, if the page said: another save since then is never written over. */
  async function saveLine(key: string, raw: unknown, updated?: unknown): Promise<{ line: FactoryLine }> {
    const line = cleanLine(raw, ENGINE_TOOLS, newId, Date.now());
    await mutate(key, (p) => {
      const had = p.lines.find((l) => l.id === line.id);
      if (had && updated !== undefined && updated !== had.updated) throw new Refused("These steps were changed somewhere else since you opened them. Open them again to see how they are now.", 409);
      if (!had && typeof updated === "number" && updated > 0) throw new Refused("These steps were removed somewhere else since you opened them. Copy them to keep yours.", 409);
      // Two saves in the same moment are still two.
      if (had) line.updated = Math.max(line.updated, had.updated + 1);
      if (!had && p.lines.length >= 20) throw new Refused("That's as many workflows as a project can have.");
      return { p: { ...p, setUp: true, lines: had ? p.lines.map((l) => (l.id === line.id ? line : l)) : [...p.lines, line] }, out: true };
    });
    autos.delete(key);
    soon();
    return { line };
  }

  async function addItem(key: string, b: Record<string, unknown>): Promise<{ item: FactoryItem }> {
    // One that is done by the clock, done now: with its own words, whoever pressed.
    const timed = b.now === true ? lineOf(projects.get(key)!, b.lineId).every : undefined;
    if (b.now === true && !timed) throw new Refused("It isn't done by the clock.");
    const title = timed ? titleOf(timed.ask) : str(b.title, 200);
    const ask = timed ? timedAsk(timed) : str(b.ask, 20_000);
    if (!title && !ask) throw new Refused("Say what it should do.");
    const s = (b.source && typeof b.source === "object" ? b.source : {}) as Record<string, unknown>;
    const kind = str(s.kind, 20);
    let source: FactoryItem["source"] = { kind: "you", label: "You" };
    let id = "";
    if (kind && kind !== "you") {
      // Found work as Friday itself found it: who wrote it, and whether they may write here, is never the page's to say.
      const f = looks.get(key)?.found.find((x) => x.source.kind === kind && x.source.label === s.label && (x.source.url ?? "") === (str(s.url, 500) || "") && (kind === "issue" || kind === "linear" || x.title === title));
      if (!f) throw new Refused("That isn't in the last look any more. Look again.", 409);
      source = f.source;
      id = f.id;
    }
    const out = await mutate(key, (p) => {
      if (source.outside && p.limits.outside === "never") throw new Refused("Limits keeps out issues from people who can't write to this repo.");
      const line = lineOf(p, b.lineId);
      const had = id ? p.items.find((i) => !i.of && i.source.kind === source.kind && i.source.label === source.label && i.source.url === source.url && !OVER.has(i.state) && (source.kind === "issue" || source.kind === "linear" || i.title === title)) : undefined;
      if (had) return { p, out: had };
      const going = timed && p.items.find((i) => i.w.timed && i.lineId === line.id && !OVER.has(i.state));
      if (going) return { p, out: going };
      const made = newItem(line, { title: title || titleOf(ask), ask: ask || title, source }, id ? { id, auto: false } : undefined);
      const it: WorkItem = timed ? { ...made, w: { ...made.w, timed: true } } : made;
      return { p: { ...p, items: [...p.items, it], ...(id ? { taken: { ...p.taken, [id]: Date.now() } } : {}) }, out: it };
    });
    soon();
    return { item: shown(out!) };
  }

  async function act(key: string, id: string, what: ItemAct, say: string): Promise<{ item: FactoryItem }> {
    const was = projects.get(key)?.items.find((i) => i.id === id && !i.w.hidden && !i.w.cleared);
    if (!was) throw new Refused("That isn't here any more.", 404);
    if (was.w.split) return actWhole(key, was, what);
    if (what === "remove" && was.of && projects.get(key)!.items.some((i) => i.id === was.of && !OVER.has(i.state))) throw new Refused("It's a piece of something still being made.", 409);
    // The change as it stood when it was sent back, for what is learned from it.
    const change = what === "back" && say ? await runner.diffNow(was).catch(() => undefined) : undefined;
    let took = false;
    let named: string[] = [];
    const out = await changeItem(id, (it) => {
      // The same press twice is one, however the second got here.
      if (it.w.pressed?.act === what && (Date.now() - it.w.pressed.at < 2_000 || mayAct(it, what))) return null;
      const no = mayAct(it, what);
      if (no) throw new Refused(no, 409);
      if (what === "again" && !it.steps && !projects.get(key)!.lines.some((l) => l.id === it.lineId)) throw new Refused("Its line was deleted. Add it to another one.", 409);
      const r = next(it, { did: "act", act: what, ...(say ? { say } : {}) }, Date.now());
      took = r !== it;
      if (what === "ok" && it.needs?.kind === "tries" && it.w.named?.length) {
        named = it.w.named;
        // What they say was no mistake was none: neither caught nor broken.
        for (const k of ["hits", "broke"] as const) if (r.w[k]) r.w[k] = r.w[k]!.filter((c) => !named.includes(c));
      }
      return r;
    });
    const it = out ?? was;
    if (!took) return { item: shown(it) };
    for (const c of named) learn?.caught(projects.get(key)!.folder, c, false);
    if (what === "back" && say && learn) void learn.heard(projects.get(key)!.folder, { who: d.me().name, about: it.title, text: say, at: Date.now(), item: id, on: was.needs?.kind === "plan" ? "plan" : "work", ...(was.needs?.kind === "plan" && was.plan?.length ? { plan: was.plan } : {}), ...(change ? { change } : {}) }).catch(() => {});
    if (what === "stop" || what === "takeover" || what === "remove") {
      await runner.halt(it, what === "takeover").catch((e: Error) => d.log?.(`[factory] ${id}: ${e.message}`));
      if (what === "takeover") void runner.idle(id).then(() => runner.hand(it, projects.get(key)!.folder)).catch((e: Error) => d.log?.(`[factory] ${id}: ${e.message}`));
      // Stopped or put away by the person, what Friday found by itself isn't begun by itself again.
      const from = it.w.from;
      if (what !== "takeover" && from && !it.merged && !it.source.outside && it.source.kind !== "issue" && it.source.kind !== "linear") await mutate(key, (p) => ({ p: { ...p, taken: { ...p.taken, [from]: NEVER } }, out: true }));
      if (what === "remove") {
        // Nothing was made in it: its thread and copy are nobody's to keep.
        await runner.idle(id);
        const empty = !!it.sid && (await runner.empty(it).catch(() => false));
        // Pressed again while that stopped, it is wanted after all.
        const gone = await mutate(key, (p) => {
          const x = p.items.find((i) => i.id === id && i.w.gen === it.w.gen);
          if (!x) return null;
          // Main's checks are still watched for it: off the page, and gone once that is settled.
          return { p: { ...p, items: x.w.watch ? p.items.map((i) => (i === x ? { ...x, w: { ...x.w, cleared: true as const } } : i)) : p.items.filter((i) => i !== x) }, out: !x.w.watch };
        });
        if (gone && empty) await d.forget(it.sid!).catch((e: Error) => d.log?.(`[factory] ${id}: ${e.message}`));
      }
    } else if (it.state === "working") runner.kick(id);
    soon();
    // As it stands now: a yes to a plan in pieces, or a piece's own turn, may have moved it on.
    return { item: shown(shelf.item(id) ?? it) };
  }

  /** The person's word on a full week: this one goes on all the same, or it and what comes after it run on an account with room. */
  async function pastTheWeek(key: string, id: string, account: string): Promise<{ item: FactoryItem }> {
    const l = await usageNow();
    const out = await mutate(key, (p) => {
      const it = p.items.find((i) => i.id === id && !i.w.hidden);
      if (!it) throw new Refused("That isn't here any more.", 404);
      const full = weekFull(p, it, l);
      // The same press twice, or a week that turned over meanwhile: it goes on already.
      if (!full) return { p, out: it };
      if (!account) {
        const on = { ...it, w: { ...it.w, anyWeek: true } };
        return { p: { ...p, items: p.items.map((i) => (i === it ? on : i)) }, out: on };
      }
      if (!full.others.some((a) => a.id === account)) throw new Refused("That account has no room either.", 409);
      const own = l?.accounts?.[full.tool as keyof NonNullable<Limits["accounts"]>]?.find((a) => a.preferred)?.id;
      const from = weekStep(p, it, l)!.account ?? own;
      const on = (steps: readonly FactoryStep[]): boolean => allSteps(steps).some((s) => s.tool === full.tool && (s.account ?? own) === from);
      const move = (steps: FactoryStep[]): FactoryStep[] =>
        steps.map((s) => ({ ...s, ...(s.tool === full.tool && (s.account ?? own) === from ? { account } : {}), ...(s.paths ? { paths: s.paths.map((x) => ({ ...x, steps: move(x.steps) })) as FactoryStep["paths"] } : {}) }));
      const now = Date.now();
      const items = p.items.map((i) => (i.steps && !OVER.has(i.state) && !Object.keys(i.w.lanes).length && !i.w.live ? { ...i, steps: move(i.steps) } : i));
      return { p: { ...p, lines: p.lines.map((x) => (on(x.steps) ? { ...x, steps: move(x.steps), updated: Math.max(now, x.updated + 1) } : x)), items }, out: items.find((i) => i.id === id)! };
    });
    soon();
    return { item: shown(out!) };
  }

  /** Stop and remove for something made in pieces: them, all in one write. */
  async function actWhole(key: string, was: WorkItem, what: ItemAct): Promise<{ item: FactoryItem }> {
    // The yes that split it, pressed again.
    if (what === "ok" && was.w.pressed?.act === "ok") return { item: shown(was) };
    let stopped: string[] = [];
    await mutate(key, (p) => {
      const it = p.items.find((i) => i.id === was.id);
      if (!it) return null;
      const no = mayAct(it, what);
      if (no && what === "stop" && it.state === "stopped") return null;
      if (no) throw new Refused(no, 409);
      if (what === "remove") return { p: { ...p, items: p.items.filter((i) => i.id !== it.id && i.of !== it.id) }, out: true };
      const r = stopPieces(p.items, it.id, Date.now());
      stopped = r.stopped;
      return { p: { ...p, items: r.items }, out: true };
    });
    for (const id of stopped) await runner.halt(shelf.item(id) ?? was, false).catch((e: Error) => d.log?.(`[factory] ${id}: ${e.message}`));
    soon();
    return { item: shown(projects.get(key)?.items.find((i) => i.id === was.id) ?? was) };
  }

  async function testLine(key: string, lineId: unknown): Promise<{ item: FactoryItem }> {
    if (!learn || !d.runFixTests) throw new Refused("This version of Friday can't try a line on a past fix yet.", 501);
    const p = projects.get(key)!;
    const line = lineOf(p, lineId);
    if (readying.has(key) || p.items.some((i) => i.test && !i.w.hidden && !OVER.has(i.state))) throw new Refused("A test is running already.", 409);
    readying.add(key);
    try {
      return await tryLine(key, line);
    } finally {
      readying.delete(key);
    }
  }
  /** Projects whose next test is being got ready: finding a past fix takes a while, and a second press then is the same press. */
  const readying = new Set<string>();
  async function tryLine(key: string, line: FactoryLine): Promise<{ item: FactoryItem }> {
    // Two are enough to not try the same one twice, and each new one takes a few test runs to prove.
    const usage = await usageNow();
    const p = projects.get(key)!;
    if (pastWeek(p, usage, line.steps)) throw new Refused(`Past ${p.limits.stopAt}% of the week, so it isn't tried now.`, 409);
    const fixes = await learn!.fixes(p.folder, 2);
    // Not the one tried last, when there is another.
    const last = projects.get(key)!.items.filter((i) => i.test && !i.w.hidden).at(-1)?.w.fix?.commit;
    const fix = fixes.find((f) => f.commit !== last) ?? fixes[0];
    if (!fix) throw new Refused("There's no past fix to try it on yet: a commit that changed code and a test that fails without it.", 409);
    const { it, result } = await through(key, line, fix, { hidden: false });
    const settle = (state: "done" | "failed", note: string) => changeItem(it.id, (x) => (x.state === "stopped" ? { ...x, w: { ...x.w, decided: true } } : { ...x, state, note: note.slice(0, 400), ended: x.ended ?? Date.now(), w: { ...x.w, decided: true } }));
    void result
      .then(
        (r) => settle(r.right ? "done" : "failed", r.right ? "It got the past fix right: the test that was kept from it passes." : shelf.item(it.id)?.state === "failed" ? (shelf.item(it.id)?.note ?? "It didn't get to the end.") : "It got to the end, but the test that was kept from it fails."),
        (e: Error) => settle("failed", e.message || "It couldn't be tried."),
      )
      .catch(() => {});
    return { item: shown(it) };
  }

  /** The person's words as steps, for them to look at: nothing here is kept. */
  async function draftLine(p: Project, say: string, raw: unknown): Promise<{ line: FactoryLine }> {
    if (!say) throw new Refused("Say what it should do.");
    const line = raw && typeof raw === "object" ? cleanLine(raw, ENGINE_TOOLS, newId, Number((raw as { updated?: unknown }).updated) || 0) : undefined;
    const ready = await d.tools().catch(() => [] as EngineTool[]);
    if (!ready.length) throw new Refused("No coding tool is ready on this computer.", 409);
    const maker = allSteps(p.lines.flatMap((l) => l.steps)).find((s) => s.kind === "code" && s.tool && ready.includes(s.tool))?.tool ?? (ready.includes("claude") ? "claude" : ready[0]!);
    const judge = maker !== "codex" && ready.includes("codex") ? "codex" : (ready.find((t) => t !== maker) ?? maker);
    const scripts = await readFile(path.join(p.folder, "package.json"), "utf8").then((s) => Object.keys((JSON.parse(s) as { scripts?: object }).scripts ?? {}).filter((k) => /^[\w:.-]{1,40}$/.test(k)).slice(0, 40), () => [] as string[]);
    const o = { say, ...(line ? { line } : {}), scripts, tools: { maker, judge }, known: ENGINE_TOOLS, newId };
    const prompt = draftPrompt(o);
    // Asked twice at most: an answer that isn't steps the first time usually is the second.
    for (let n = 0; n < 2; n++) {
      const text = await d.ask(prompt, AbortSignal.timeout(90_000)).catch((e: Error) => {
        throw new Refused(`Friday couldn't ask ${ready.includes(maker) ? "its coding tool" : "a coding tool"}: ${e.message.slice(0, 200)}`, 502);
      });
      const made = readDraft(text, o);
      if (made) return { line: made };
    }
    throw new Refused("Friday couldn't make steps out of that. Say it another way, or start from one of the ready-made ones.", 422);
  }
  /** What other projects here have that this one could take: not the ones every project starts with. */
  function linesElsewhere(key: string): { project: string; line: FactoryLine }[] {
    const plain = (l: FactoryLine) => JSON.stringify([l.name, l.takes, l.every ?? null, allSteps(l.steps).map((s) => [s.kind, s.title, s.does])]);
    const seen = new Set([...startLines().map(plain), ...projects.get(key)!.lines.map(plain)]);
    return [...projects].flatMap(([k, p]) => (k === key ? [] : p.lines.filter((l) => !seen.has(plain(l)) && !!seen.add(plain(l))).map((line) => ({ project: p.name, line })))).slice(0, 40);
  }

  /** A route under /api/factory answered; null for one that isn't there. Throws Refused with what to say. */
  async function route(method: string, at: string, q: URLSearchParams, body: Record<string, unknown>): Promise<object | null> {
    const is = `${method} ${at.replace(/\/+$/, "") || "/"}`;
    if (is === "GET /projects") {
      const list = await d.projects().catch(() => []);
      const out = new Map<string, FactoryProject>();
      const l = await usedNow();
      for (const [key, p] of projects) out.set(key, projectRow(key, p, l));
      for (const x of list) {
        const r = await realpath(x.folder).catch(() => "");
        if (r && !out.has(pathKey(r))) out.set(pathKey(r), { folder: r, name: x.name, setUp: false, on: false, working: 0, needs: 0, queued: 0, done: 0, items: [], icons: {} });
      }
      return { projects: [...out.values()] };
    }
    const known = ["GET /", "PUT /line", "DELETE /line", "PUT /limits", "POST /start", "POST /run", "GET /found", "POST /item", "POST /item/act", "POST /item/week", "POST /order", "POST /line/test", "POST /line/draft", "GET /lines", "GET /learn", "POST /learn/check", "POST /learn/try", "POST /learn/act"];
    if (!known.includes(is)) return null;
    const folder = method === "GET" || method === "DELETE" ? (q.get("folder") ?? "") : str(body.folder, 1000);
    if (is === "GET /") return view(folder);
    const { key, p } = await open(folder);
    switch (is) {
      case "PUT /line": {
        if (!body.line || typeof body.line !== "object") throw new Refused("There's no line to save.");
        const wrong = lineProblems(cleanLine(body.line, ENGINE_TOOLS, newId, 0))[0];
        if (wrong) throw new Refused(wrong.text);
        return saveLine(key, body.line, (body.line as { updated?: unknown }).updated);
      }
      case "DELETE /line": {
        const id = q.get("id") ?? "";
        await mutate(key, (x) => {
          if (!x.lines.some((l) => l.id === id)) return null;
          if (x.items.some((i) => i.lineId === id && !OVER.has(i.state))) throw new Refused("Something is still going through this line. Stop it first.", 409);
          return { p: { ...x, lines: x.lines.filter((l) => l.id !== id) }, out: true };
        });
        return {};
      }
      case "PUT /limits": {
        const limits = await mutate(key, (x) => {
          const l = cleanLimits(body.limits, x.limits);
          return { p: { ...x, limits: l }, out: l };
        });
        epochs.set(key, (epochs.get(key) ?? 0) + 1);
        for (const m of [looks, looking, autos]) m.delete(key);
        soon();
        return { limits };
      }
      case "POST /start": {
        const ids = Array.isArray(body.lines) ? body.lines : [];
        const ask = str(body.ask, 20_000);
        if ((!ids.length && !ask) || (body.lines !== undefined && !Array.isArray(body.lines))) throw new Refused("Say what to build, or pick something it should do.");
        const item = await mutate<WorkItem | null>(key, (x) => {
          for (const id of ids) lineOf(x, id);
          const on = ask ? lineOf(x, buildLine(x.lines)?.id) : null;
          // The same words still under way are the same press.
          const had = on ? x.items.find((i) => i.source.kind === "you" && i.ask === ask && !i.of && !i.test && !OVER.has(i.state)) : undefined;
          const made = on && !had ? newItem(on, { title: titleOf(ask), ask, source: { kind: "you", label: "You" } }) : undefined;
          const lines = x.lines.map((l) => {
            const { off, ...rest } = l;
            return ids.includes(l.id) ? (off ? rest : l) : off ? l : { ...l, off: true };
          });
          // The same press again finds it all as it is.
          return x.on && x.setUp && !made && lines.every((l, i) => l === x.lines[i]) ? { p: x, out: had ?? null } : { p: { ...x, lines, on: true, setUp: true, items: made ? [...x.items, made] : x.items }, out: made ?? had ?? null };
        });
        autos.delete(key);
        soon();
        return { on: true, ...(item ? { item: shown(item) } : {}) };
      }
      case "POST /run": {
        if (typeof body.on !== "boolean") throw new Refused("On or off?");
        const on = body.on;
        await mutate(key, (x) => (x.on === on ? null : { p: { ...x, on, setUp: x.setUp || on }, out: true }));
        if (on) autos.delete(key);
        soon();
        return { on };
      }
      case "GET /found": {
        const r = await look(key, p);
        return { found: fresh(projects.get(key)!, r.found, true), missed: r.missed };
      }
      case "POST /item":
        return addItem(key, body);
      case "POST /item/act": {
        const what = ACTS.find((a) => a === body.act);
        if (!what) throw new Refused("There's no such thing to do.");
        return act(key, str(body.id, 60), what, str(body.say, 8000));
      }
      case "POST /item/week":
        return pastTheWeek(key, str(body.id, 60), str(body.account, 60));
      case "POST /order": {
        const ids = Array.isArray(body.ids) ? body.ids.filter((x): x is string => typeof x === "string").slice(0, 1000) : [];
        await mutate(key, (x) => {
          const queued = x.items.filter((i) => i.state === "queued");
          const at = new Map(ids.map((id, n) => [id, n]));
          const sorted = queued.map((i, n) => ({ i, n: at.get(i.id) ?? ids.length + n })).sort((a, b) => a.n - b.n).map((r) => r.i);
          return { p: { ...x, items: x.items.map((i) => (i.state === "queued" ? sorted.shift()! : i)) }, out: true };
        });
        return {};
      }
      case "POST /line/draft":
        return draftLine(p, str(body.say, 4000), body.line);
      case "GET /lines":
        return { lines: linesElsewhere(key) };
      case "POST /line/test":
        return testLine(key, body.lineId);
    }
    if (!learn) {
      if (is === "GET /learn") return { corrections: [], checks: [], experiments: [], fixes: 0, looked: false };
      throw new Refused("Learning isn't in this version of Friday yet.", 501);
    }
    switch (is) {
      case "GET /learn":
        return learn.view(p.folder);
      case "POST /learn/check":
        return { check: await learn.check(p.folder, str(body.id, 80), body.keep === true) };
      case "POST /learn/try": {
        const change = body.change as { what?: unknown } | null;
        if (!change || !["add", "remove", "set"].includes(String(change.what))) throw new Refused("What should it change?");
        lineOf(p, body.lineId);
        return { experiment: await learn.tryChange(p.folder, { name: str(body.name, 80), lineId: String(body.lineId), change: change as never, size: Math.min(100, Math.max(1, Math.round(Number(body.size)) || 10)) }) };
      }
      case "POST /learn/act":
        if (body.act !== "stop" && body.act !== "use") throw new Refused("Stop it or use it?");
        return { experiment: await learn.act(p.folder, str(body.id, 80), body.act) };
    }
    return null;
  }

  // ── Needs you ───────────────────────────────────────────────────────────────

  const SAYS: Record<ItemAct, string> = { ok: "OK", merge: "Merge", back: "Send back", again: "Try again", takeover: "Take over", stop: "Stop", remove: "Leave it" };
  const asks = async (): Promise<ShipAskLike[]> =>
    [...projects].flatMap(([key, p]) =>
      real(p).filter((i) => i.state === "needs" && i.needs).map((i): ShipAskLike => {
        const [yes, no] = answers(i);
        return { id: `factory:${key}:${i.id}:${i.w.gen}`, kind: "ticket", title: i.title, text: i.needs!.text, detail: `${p.name}, in the Factory${i.needs!.kind === "plan" ? planSaid(i) : ""}${i.backs.at(-1)?.reasons.at(-1) ? `. Last sent back: ${i.backs.at(-1)!.reasons.at(-1)}` : ""}`, at: i.w.needAt ?? i.at, choices: [{ label: SAYS[yes], value: "yes" }, { label: SAYS[no], value: "no" }], ...(i.sid ? { sid: i.sid } : {}), ...(i.prUrl ? { url: i.prUrl } : {}) };
      }),
    );
  /** All a yes from here is a yes to. */
  const planSaid = (i: WorkItem): string => [...(i.plan ?? []).map((l) => `\n${l}`), ...(i.pieces ?? []).map((x, n) => `\n${n + 1}. ${x.title}: ${x.ask}`)].join("");
  /** Two buttons: the plain answer, and stopping. Send back needs words, so there it is trying again. */
  const answers = (i: WorkItem): [ItemAct, ItemAct] => {
    const acts = i.needs!.acts;
    return [acts.find((a) => a !== "back") ?? "stop", acts.includes("remove") ? "remove" : "stop"];
  };
  async function answer(id: string, ok: boolean): Promise<unknown> {
    const [, key = "", item = "", gen = ""] = id.split(":");
    const it = projects.get(key)?.items.find((i) => i.id === item);
    if (!it?.needs || String(it.w.gen) !== gen) throw new Error("That was answered already.");
    return act(key, item, answers(it)[ok ? 0 : 1], "");
  }

  // ── Start ──────────────────────────────────────────────────────────────────

  for (const f of (await readdir(d.dir).catch(() => [])).filter((x) => /^[0-9a-f]{16}\.json$/.test(x))) {
    const file = path.join(d.dir, f);
    let got: ReturnType<typeof readProject> = null;
    try {
      got = readProject(JSON.parse(await readFile(file, "utf8")));
    } catch {}
    const p = got?.p;
    if (got?.odd) {
      // Kept as it was beside the one that goes on, so nothing left out of it is gone.
      const beside = `${file}.unreadable-${Date.now()}`;
      const kept = await copyFile(file, beside).then(() => writeAtomic(file, JSON.stringify(got!.p))).then(() => `It is kept whole in ${beside}`, (e: Error) => `It couldn't be kept: ${e.message}`);
      d.log?.(`[factory] Part of ${f} couldn't be read. ${kept}`);
    }
    if (!p) {
      d.log?.(`[factory] ${f} couldn't be read. It was set aside: ${(await setAside(file)) ?? "it couldn't be moved"}`);
      continue;
    }
    if (p.limits.runs !== "always") p.on = false;
    // A past fix's run ends with Friday: its copy is half made, and an experiment starts it again itself.
    p.items = p.items.filter((i) => !i.w.hidden).map((i) => (i.w.fix && !i.w.decided ? { ...i, state: i.state === "stopped" ? "stopped" : "failed", ended: i.ended ?? Date.now(), note: "Friday closed while this ran.", w: { ...i.w, decided: true } } : i));
    projects.set(f.slice(0, 16), p);
    for (const i of p.items) where.set(i.id, f.slice(0, 16));
  }
  await rm(copies, { recursive: true, force: true }).catch(() => {});
  learn = d.learn?.(learnDeps) ?? null;

  return {
    route,
    asks,
    answer,
    tick,
    hear: (sid: string, type: string) => runner.hear(sid, type),
    /** Once what was going when Friday closed is back: items go on, and so do experiments. */
    begin(): void {
      learn?.resume();
      soon();
    },
    learnDeps,
    async close(): Promise<void> {
      closed = true;
      await Promise.all([learn?.stop().catch(() => {}), runner.stop(), Promise.race([ticking, new Promise((r) => setTimeout(r, 3_000).unref?.())])]);
      await Promise.all([...chains.values()]);
      shut = true;
      await Promise.all([...chains.values()]);
    },
  };
}
