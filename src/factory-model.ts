/**
 * The Factory's shapes (spec 36; Arun, 2026-12-25: "make it very customizable"): lines a person builds step by step, the work that
 * goes through them, what merges by itself, and what is learned. For the whole of development, not only bugs (Arun, 2026-12-25): the person
 * says what they want built, it is planned with them, made in pieces, tried and handed over; found bugs and old packages go the same way. Shared by the server (factory.ts, factory-run.ts, factory-learn.ts)
 * and the page (client/factory/), so there is no Node here. Every change to a shape is made here and nowhere else.
 *
 * Routes, all under /api/factory, on the person's own computer only. `folder` is the project's folder, in the query on GET and DELETE,
 * in the body otherwise. An error answers { error } in plain words.
 *   GET    /projects                 { projects: FactoryProject[] }
 *   GET    /?folder                  FactoryView
 *   PUT    /line                     { folder, line }            → { line }     saved whole, made safe by cleanLine; refused with a problem
 *                                            in it (lineProblems), and with 409 when it was saved elsewhere since (`updated`)
 *   DELETE /line?folder&id           {}                          refused while something is going through it
 *   PUT    /limits                   { folder, limits }          → { limits }
 *   POST   /start                    { folder, lines, ask? }     → { on, item? } the first page's Start: only these lines take work by themselves, and it runs;
 *                                            `ask`, what the person wants built, is the first item, on the line for that (buildLine)
 *   POST   /run                      { folder, on }              → { on }       start, or pause: what is mid-step finishes that step
 *   GET    /found?folder             { found: FoundWork[], missed: string[] } looked for now; nothing is added by looking. `missed`: what couldn't be, in plain words
 *   POST   /item                     { folder, lineId, title, ask, source? } → { item }
 *   POST   /item/act                 { folder, id, act, say? }   → { item }     act: ItemAct
 *   POST   /item/week                { folder, id, account? }    → { item }     past the week it waits for (`week`): on another account, with
 *                                            the rest of the project's steps that ran on the full one, or, with no account, this one all the same
 *   POST   /order                    { folder, ids }             → {}           the queue's order
 *   POST   /line/draft               { folder, say, line? }      → { line }     the person's words as a line, or `line` changed as they say; nothing is kept
 *   GET    /lines?folder             { lines: { project, line }[] }             what other projects here have, to copy from
 *   POST   /line/test                { folder, lineId }          → { item }     the line on one past fix, never merged
 *   GET    /learn?folder             LearnView
 *   POST   /learn/check              { folder, id, keep }        → { check }
 *   POST   /learn/try                { folder, name, lineId, change, size } → { experiment }
 *   POST   /learn/act                { folder, id, act: "stop" | "use" }    → { experiment }
 */
import { ACP_EFFORT_TOOLS, EFFORT_LEVELS, ENGINE_EFFORTS, type EngineEffort, type EngineTool } from "./types.js";

// ── A line ───────────────────────────────────────────────────────────────────────

export const STEP_KINDS = ["plan", "reproduce", "code", "test", "walk", "review", "security", "command", "branch", "ask", "merge", "custom"] as const;
export type FactoryStepKind = (typeof STEP_KINDS)[number];
/** Done by a coding tool; the rest Friday does itself (command, branch, merge) or waits for the person (ask). */
export const isAgentStep = (k: FactoryStepKind): boolean => !["command", "branch", "ask", "merge"].includes(k);
/** Judges the work so far: ends in a pass or a fail, and may send it back. A command does too. */
export const isJudge = (k: FactoryStepKind): boolean => ["walk", "review", "security", "command"].includes(k);

const STEP_EFFORTS = ["low", "medium", "high"] as const satisfies readonly EngineEffort[];
/**
 * The levels a step can keep for its tool: Low to High for one with levels of its own, any for one that says them model by model
 * (ACP_EFFORT_TOOLS; its page offers the picked model's, and a run asks only for one that model has), none for the rest.
 */
export const stepEfforts = (tool: EngineTool): readonly EngineEffort[] => (ACP_EFFORT_TOOLS.has(tool) ? ENGINE_EFFORTS : EFFORT_LEVELS[tool] ? STEP_EFFORTS : []);
/** What a step must hand in before the work goes on. Friday looks for it itself; an agent saying so isn't enough. */
export interface StepProof { test: boolean; clip: boolean; themes: boolean }

/** What an If / else asks. Its first path is Yes, its second No. */
/** By risk: answered from Rules (limits.mergeUnder), the one place that number is set; `under` is only what an older line was saved with. */
export type BranchOn =
  | { by: "risk"; under: number }
  | { by: "files"; globs: string[] }
  | { by: "source"; kinds: SourceKind[] };

export interface FactoryStep {
  id: string;
  kind: FactoryStepKind;
  title: string;
  /** Its instructions; a command's command line; what an ask step asks. */
  does: string;
  tool?: EngineTool;
  /** The tool's account on this computer; absent is the one the tool uses. Only the person sets it: work never moves account by itself. */
  account?: string;
  /** "" or absent: the tool's own. */
  model?: string;
  effort?: EngineEffort;
  /** What it may use beside its files. */
  uses?: ("browser" | "terminal")[];
  /** At a usage limit: wait for it to lift, or ask the person. */
  onLimit?: "wait" | "ask";
  proof?: StepProof;
  /** A judge's: the earlier step a fail goes back to; absent asks the person. */
  back?: string;
  /** How many times it is sent back before the person is asked. */
  tries?: number;
  /** Waits for the person's OK once it is done. */
  askAfter?: boolean;
  /** A branch's question and its two paths. Nothing follows a branch in its own list. */
  on?: BranchOn;
  paths?: [FactoryPath, FactoryPath];
}
export interface FactoryPath { id: string; label: string; steps: FactoryStep[] }

export interface FactoryLine {
  id: string;
  name: string;
  icon: "bug" | "bolt" | "reload" | "line";
  /** What it takes by itself, of the sources Limits lets in. */
  takes: SourceKind[];
  steps: FactoryStep[];
  /** Does this by itself, this often, on this computer's own clock. */
  every?: Every;
  /** Takes nothing by itself; work the person gives it still goes through. */
  off?: boolean;
  updated: number;
}

/** How often: each day, Monday to Friday, or one day of the week (0 is Sunday), at this hour. `ask` is what to do each time. */
export interface Every { day: "day" | "weekday" | number; hour: number; ask: string }
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const everyWords = (e: Pick<Every, "day">): string => (e.day === "day" ? "Every day" : e.day === "weekday" ? "Every weekday" : `Every ${DAY_NAMES[e.day]}`);
/** The last time it was due, on this computer's clock. */
export function lastDue(e: Every, now: number): number {
  const at = new Date(now);
  at.setHours(e.hour, 0, 0, 0);
  const on = (d: Date) => (e.day === "day" ? true : e.day === "weekday" ? d.getDay() > 0 && d.getDay() < 6 : d.getDay() === e.day);
  // By the calendar, not by 24 hours: a day the clocks change is still one day.
  while (at.getTime() > now || !on(at)) (at.setDate(at.getDate() - 1), at.setHours(e.hour, 0, 0, 0));
  return at.getTime();
}

// ── Limits ───────────────────────────────────────────────────────────────────────

export const SOURCE_KINDS = ["issue", "checks", "sentry", "linear", "packages", "code", "you"] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];
/** What a person can pick: Friday has no way to read Sentry's list yet (factory-sources.ts), so nothing offers it. */
export const SOURCES_READ = SOURCE_KINDS.filter((k) => k !== "sentry");

export interface FactoryLimits {
  /** Changes under this risk (review-risk.ts, 0 to 100) may merge by themselves. */
  mergeUnder: number;
  /** Off until the person turns it on: until then every merge is theirs, whatever the line and the risk say. */
  mergeOn: boolean;
  /** Always the person's, whatever the risk. */
  yours: { signIn: boolean; payments: boolean; database: boolean; deploys: boolean; paths: string[] };
  atOnce: number;
  /** No new step starts once an account a step runs on is past this much of its week. Percent. */
  stopAt: number;
  /** No new item starts while this many wait for the person. */
  waiting: number;
  whenUsing: "slow" | "same" | "pause";
  /** "press": only while the person has it running. "always": it is running again after a restart. */
  runs: "press" | "always";
  undoIfBroken: boolean;
  sources: { issue: { on: boolean; label: string }; checks: boolean; sentry: boolean; linear: boolean; code: boolean };
  /** An issue by somebody without write access to the repo: its words are never an agent's instructions without the person's OK. */
  outside: "ask" | "never";
}

// ── Work ─────────────────────────────────────────────────────────────────────────

export type ItemState = "queued" | "working" | "needs" | "done" | "stopped" | "failed";
export type StepState = "waiting" | "running" | "done" | "failed" | "skipped";
export type ItemAct = "ok" | "back" | "stop" | "again" | "merge" | "takeover" | "remove";

export interface StepRun {
  id: string;
  title: string;
  kind: FactoryStepKind;
  state: StepState;
  tool?: EngineTool;
  model?: string;
  /** One line on what it did or is doing. */
  line?: string;
  /** A second, quieter one: "2 files, +14 −6". */
  facts?: string;
  /** 0 to 1, only when something really counts it. */
  progress?: number;
  runs: number;
}
/** Work sent back from one step to an earlier one, and why each time. */
export interface SentBack { from: string; to: string; count: number; reasons: string[] }
export interface ItemProof {
  id: string;
  kind: "clip" | "picture" | "test" | "log";
  title: string;
  /** Which step handed it in. */
  step: string;
  state: "before" | "after" | "passed" | "failed" | "now";
  /** A picture's or clip's address in Friday. */
  src?: string;
  lines?: string[];
}
export interface ItemNeeds {
  kind: "ok" | "plan" | "merge" | "tries" | "limit" | "outside" | "proof" | "error";
  text: string;
  /** What may be pressed, the first the plain answer. */
  acts: ItemAct[];
}
/** The item in plain words, for somebody who has never read its code: one short sentence each, no file names, no jargon. */
export interface ItemStory {
  /** What was wrong, or what was wanted: "Pressing Apply twice took the discount off twice", "People can save things for later". */
  problem?: string;
  /** What is different now: "A coupon now counts once per order", "A heart on each product saves it to a list". */
  fix?: string;
  /** What shows it works. `seen` is what Friday saw itself (a test it ran, a clip it holds); the rest is what the checking agent says it
   *  tried, and the page never shows one as the other. `learned` is the check it came from, when the person taught it. */
  checks: { text: string; seen: boolean; learned?: string }[];
}
/** A part of something big, small enough to be made, tried and merged by itself. */
export interface Piece { title: string; ask: string; /** Places in the list, before this one, that must be merged first. */ after: number[] }
export interface FactoryItem {
  id: string;
  lineId: string;
  title: string;
  /** What its agents are asked, in full. */
  ask: string;
  source: { kind: SourceKind; label: string; url?: string; by?: string; outside?: boolean };
  state: ItemState;
  at: number;
  started?: number;
  ended?: number;
  /** The line as it was when the item started: a change to the line is for the next item. */
  steps?: FactoryStep[];
  /** In the order they run, the path not taken marked skipped. */
  runs: StepRun[];
  backs: SentBack[];
  proof: ItemProof[];
  story?: ItemStory;
  /** What its plan step proposed, in plain sentences; the person's OK comes before anything is made. */
  plan?: string[];
  /** The parts the plan split it into, two at least. Once the person says yes each is an item of its own (`of` this one) that goes through
   *  the same line after its plan step, and this one is done when they all are. Absent: small enough to go on as it is. */
  pieces?: Piece[];
  /** The item it is a piece of, and the ones that must be merged before it starts. */
  of?: string;
  after?: string[];
  needs?: ItemNeeds;
  /** The step it is on hasn't begun, or stands still, and why: "Paused". Only in what the page is given. */
  waits?: string;
  /** It waits for an account's week, and what the person may do about that. Only in what the page is given. */
  week?: WeekFull;
  /** It was looked at and there was nothing to change. */
  nothing?: boolean;
  sid?: string;
  branch?: string;
  prUrl?: string;
  risk?: { score: number; reasons: string[]; guard: string[] };
  /** How it ended: merged by Friday, by the person, or neither; and whether it was undone or a later fix named it. */
  merged?: { by: "friday" | "you"; at: number; wrong?: boolean; /** Taken back out of main. */ undone?: boolean };
  /** A test of the line on a past fix: never merged, never counted. */
  test?: boolean;
  note?: string;
}

/** An account past what Limits lets the Factory use of its week. `others` have room, the least used first: none when it has begun, since
 *  its agents stay on the account they started on. */
export interface WeekFull { tool: EngineTool; /** Absent when the tool has only one. */ account?: string; used: number; others: { id: string; label: string; used: number }[] }
export interface FoundWork { id: string; title: string; ask: string; source: FactoryItem["source"]; why: string }
export interface FactoryProject {
  folder: string; name: string; setUp: boolean; on: boolean;
  /** Why nothing new starts there though it is on. */
  held?: string;
  working: number; needs: number; queued: number;
  /** Finished in the last week. */
  done: number;
  /** What waits for the person or is being worked on, with every piece of something big; without its proof and its steps, which are read with the project. */
  items: FactoryItem[];
  icons: Record<string, FactoryLine["icon"]>;
}
/** One change that ended, for the merge line's squares. */
export interface PastRisk { id: string; title: string; score: number; wrong: boolean; files: number; test: boolean; at: number; /** Something in it is always the person's (Limits `yours`), whatever its score. */ guard?: boolean }
/** One week's finished work: how many the person took as they came, never sent back by them, undone or fixed again later. Whether the
 *  factory really gets better is read off these and nothing else. */
export interface WeekRight { at: number; done: number; first: number }
export interface FactoryView {
  folder: string;
  name: string;
  /** False until it was started here once, or a line was saved: the page then shows what a factory is and one Start. */
  setUp: boolean;
  on: boolean;
  lines: FactoryLine[];
  limits: FactoryLimits;
  /** Everything not ended, then the latest that ended (50). */
  items: FactoryItem[];
  /** The most used of the accounts its lines run on, percent of its week, when known. */
  used?: number;
  /** Why nothing new starts though it is on: "Past 50% of the week". */
  held?: string;
  /** What the last look for work couldn't read, in plain words: "GitHub issues: …". */
  missed?: string[];
  past: PastRisk[];
  /** Oldest first, up to 12, only weeks something finished in. */
  weeks: WeekRight[];
}

// ── Learning ─────────────────────────────────────────────────────────────────────

export interface Correction { id: string; who: string; about: string; at: number; text: string; check?: string }
/** How many learned checks a step that judges is given; past these, the ones about its work. */
export const JUDGE_CHECKS = 40;
export interface LearnedCheck {
  id: string;
  text: string;
  topic: string;
  state: "new" | "kept" | "dropped";
  corrections: number;
  caught: number;
  wrong: number;
  /** Tried on the past mistakes it came from, before it counts. Absent: it couldn't be tried, and the page says so. */
  past?: { caught: number; of: number };
  /** How many pieces of work were made by agents who had been told of it, and in how many it was broken all the same. */
  told?: number;
  broken?: number;
}
/** One change to a line, tried on past fixes beside the line as it is. */
export type ExperimentChange = { what: "add"; step: FactoryStep; after: string } | { what: "remove"; step: string } | { what: "set"; step: string; to: Partial<Pick<FactoryStep, "tool" | "model" | "effort" | "does">> };
export interface ExperimentSide { key: "A" | "B"; name: string; done: number; right: number; usage: number; tries: number }
export interface Experiment {
  id: string;
  name: string;
  lineId: string;
  change: ExperimentChange;
  size: number;
  state: "running" | "done" | "stopped" | "used";
  sides: [ExperimentSide, ExperimentSide];
  /** "better" and "worse" only when the difference is more than luck would give (factory-learn.ts); otherwise "same". */
  verdict?: "better" | "worse" | "same";
  at: number;
  note?: string;
}
export interface LearnView { corrections: Correction[]; checks: LearnedCheck[]; experiments: Experiment[]; /** Past fixes that can be replayed: a commit that changed code and a test that fails without it. */ fixes: number; /** Past commits were looked at, so none found means there are none. */ looked: boolean }

// ── What a project starts with ───────────────────────────────────────────────────

export const LIMITS_DEFAULT: FactoryLimits = {
  mergeUnder: 30,
  mergeOn: false,
  yours: { signIn: true, payments: true, database: true, deploys: true, paths: [] },
  atOnce: 3,
  stopAt: 50,
  waiting: 5,
  whenUsing: "slow",
  runs: "press",
  undoIfBroken: true,
  sources: { issue: { on: true, label: "bug" }, checks: true, sentry: false, linear: false, code: true },
  outside: "ask",
};
export const TRIES_MAX = 5;
export const STEPS_MAX = 24;
export const AT_ONCE_MAX = 8;

const NO_PROOF: StepProof = { test: false, clip: false, themes: false };
/** What each kind is called and does until the person says otherwise. */
export const STEP_START: Record<FactoryStepKind, { title: string; does: string; proof?: StepProof }> = {
  plan: { title: "Plan it", does: "Read the code this touches and write a short plan: what it will do for the person using it, what changes, and what could go wrong. If it is big, split it into pieces that each work and can be merged alone. Change nothing yet." },
  reproduce: { title: "Show the bug", does: "Show the problem in the running app first, with the steps that lead to it. If it can't be shown, say so and stop: don't guess." },
  code: { title: "Build it", does: "Do what was asked, and nothing beside it. Keep the change small." },
  test: { title: "Write a test", does: "Write a test that fails without the change and passes with it. Run both.", proof: { ...NO_PROOF, test: true } },
  walk: { title: "Check it", does: "Use the changed app the way a person would and see that it does what was asked. Then try to break it.", proof: { ...NO_PROOF, test: true, clip: true } },
  review: { title: "Second opinion", does: "Read the change as somebody who didn't write it. Say what is wrong, with the file and line." },
  security: { title: "Security check", does: "Look for what the change opens up: input it trusts, secrets it shows, access it gives away." },
  command: { title: "Run a command", does: "npm test" },
  branch: { title: "Small and safe?", does: "" },
  ask: { title: "Ask me", does: "Look at this before it goes on." },
  merge: { title: "Merge it", does: "" },
  custom: { title: "New step", does: "" },
};

export const newStep = (kind: FactoryStepKind, id: string, over: Partial<FactoryStep> = {}): FactoryStep => ({
  id,
  kind,
  ...STEP_START[kind],
  ...(isAgentStep(kind) ? { tool: "claude" as EngineTool, onLimit: "wait" as const } : {}),
  ...(isJudge(kind) ? { tries: 3 } : {}),
  ...(kind === "branch" ? { on: { by: "risk" as const, under: 30 }, paths: [{ id: `${id}-y`, label: "Yes", steps: [] }, { id: `${id}-n`, label: "No", steps: [] }] as [FactoryPath, FactoryPath] } : {}),
  ...over,
});

const gate = (): FactoryStep =>
  newStep("branch", "gate", { paths: [{ id: "gate-y", label: "Yes", steps: [newStep("merge", "merge")] }, { id: "gate-n", label: "No", steps: [newStep("ask", "ask")] }] });
/** How every line ends unless the person made it end otherwise: what Rules allow goes in, and the rest is asked about. */
export const finish = (newId: () => string): FactoryStep[] => {
  const g = gate();
  return [{ ...g, id: newId(), paths: g.paths!.map((p) => ({ ...p, id: newId(), steps: p.steps.map((s) => ({ ...s, id: newId() })) })) as [FactoryPath, FactoryPath] }];
};

/** The line for what the person asks to have built: the first that plans, else the first. */
export const buildLine = (lines: readonly FactoryLine[]): FactoryLine | undefined => lines.find((l) => l.steps[0]?.kind === "plan") ?? lines[0];
/** The lines a new project has, building first. Codex proves where it is there, so the work isn't judged by the tool that did it. */
export function startLines(judge: EngineTool = "codex", now = 0): FactoryLine[] {
  return [
    { id: "features", name: "Build features", icon: "bolt", takes: ["linear"], updated: now, steps: [newStep("plan", "plan", { askAfter: true }), newStep("code", "build"), newStep("test", "test"), newStep("walk", "check", { tool: judge, back: "build" }), gate()] },
    { id: "bugs", name: "Fix bugs", icon: "bug", takes: ["issue", "checks", "sentry"], updated: now, steps: [newStep("reproduce", "reproduce"), newStep("code", "fix", { title: "Fix it", does: "Fix the cause, not the one place it showed. Keep the change small." }), newStep("walk", "prove", { tool: judge, back: "fix", does: "Follow the steps that showed the bug again on the changed app. Then try to break it." }), gate()] },
    { id: "updates", name: "Update packages", icon: "reload", takes: ["packages"], updated: now, steps: [newStep("code", "bump", { title: "Update it", does: "Update the one dependency named, and fix what the update breaks." }), newStep("command", "tests", { title: "Run the tests", back: "bump" }), gate()] },
  ];
}

/** Ready-made ones to start from, beside those a project begins with. Each is a whole line: the person changes what they like and saves. */
export interface Starter { key: string; says: string; line: Omit<FactoryLine, "id" | "updated"> }
export function starters(newId: () => string, maker: EngineTool = "claude", judge: EngineTool = "codex"): Starter[] {
  const make = (kind: FactoryStepKind, title: string, does: string, over: Partial<FactoryStep> = {}) => newStep(kind, newId(), { title, does, tool: isJudge(kind) ? judge : maker, proof: undefined, ...over });
  const line = (name: string, icon: FactoryLine["icon"], every: Every | undefined, steps: FactoryStep[]): Starter["line"] => {
    const at = steps.findLast((s) => s.kind === "code" || s.kind === "test")!.id;
    return { name, icon, takes: [], ...(every ? { every } : {}), steps: [...steps.map((s) => (isJudge(s.kind) ? { ...s, back: at } : s)), ...finish(newId)] };
  };
  return [
    { key: "tests", says: "The riskiest untested part, every week", line: line("Write missing tests", "bolt", { day: 1, hour: 9, ask: "Find the part of this project that would hurt most if it broke and has no test, and write tests for it." }, [
      make("custom", "Find the gap", "Look for the code that matters most and is tested least. Name one part and say why it is the one. Change nothing yet."),
      make("test", "Write the tests", "Write tests for that part. Test what it should do, not how it does it, and run them.", { proof: { ...NO_PROOF, test: true } }),
      make("review", "Read them", "Would these tests fail if the code were wrong? Say no to any that would pass whatever the code did."),
    ]) },
    { key: "docs", says: "Checked against the code, every week", line: line("Keep the docs right", "line", { day: 5, hour: 9, ask: "Compare the README and the docs with what the code does now, and put right what is wrong or missing." }, [
      make("code", "Update the docs", "Compare the docs with the code as it is now. Put right what is wrong and add what is missing. Change no code, and leave what is still true as it is."),
      make("review", "Check them", "Follow the changed docs as somebody new would. Say no if anything in them isn't so."),
    ]) },
    { key: "security", says: "One real problem at a time, every week", line: line("Look for security problems", "bug", { day: 3, hour: 9, ask: "Look for security problems in this project and fix the worst one." }, [
      make("custom", "Look for problems", "Look for input it trusts, secrets it shows and access it gives away. Name only what could really be used against it, worst first. Change nothing yet."),
      make("code", "Fix the worst one", "Fix the worst of what was found, and nothing else. Keep the change small."),
      make("security", "Try to get past it", "Try to use the problem again now that it is fixed. Look for the same mistake close by."),
    ]) },
    { key: "speed", says: "Measured before and after", line: line("Make it faster", "bolt", undefined, [
      make("custom", "Measure it", "Find what makes this slow, and measure it a few times. Say the numbers and how you got them. Change nothing yet."),
      make("code", "Make it faster", "Take away the biggest cause you measured. What it does stays the same."),
      make("review", "Measure again", "Measure it the same way again. Say no unless it is clearly faster and does everything it did."),
    ]) },
    { key: "tidy", says: "Unused code out, a little each week", line: line("Tidy the code", "reload", { day: 5, hour: 14, ask: "Find code nothing uses any more and take it out." }, [
      make("code", "Take out what's unused", "Find code nothing uses any more: files, functions, settings, packages. Take out only what you can show is unused, and keep the change small."),
      make("review", "Make sure", "Look for any way each removed thing could still be used, by name or from outside. Say no if there is one."),
    ]) },
  ];
}

// ── Reading one ──────────────────────────────────────────────────────────────────

/** Every step, a branch's paths after it, Yes first. */
export const allSteps = (steps: readonly FactoryStep[]): FactoryStep[] => steps.flatMap((s) => [s, ...(s.paths ?? []).flatMap((p) => allSteps(p.steps))]);

/** The steps that surely ran before `id`, nearest last: what it may be sent back to. */
export function before(steps: readonly FactoryStep[], id: string): FactoryStep[] | null {
  const seen: FactoryStep[] = [];
  for (const s of steps) {
    if (s.id === id) return seen;
    for (const p of s.paths ?? []) {
      const inside = before(p.steps, id);
      if (inside) return [...seen, s, ...inside];
    }
    seen.push(s);
  }
  return null;
}

export interface LineProblem { step?: string; text: string }
/** What stops a line from running, in plain words, the page's and the server's alike. */
export function lineProblems(l: Pick<FactoryLine, "name" | "steps" | "every">): LineProblem[] {
  const out: LineProblem[] = [];
  const all = allSteps(l.steps);
  if (!l.name.trim()) out.push({ text: "It needs a name" });
  if (!all.some((s) => isAgentStep(s.kind))) out.push({ text: "Add a step that does the work" });
  if (l.every && !l.every.ask.trim()) out.push({ text: "Say what it does each time" });
  const lists = (steps: readonly FactoryStep[]): void => {
    steps.forEach((s, i) => {
      if (s.kind === "branch" && i < steps.length - 1) out.push({ step: s.id, text: "Nothing can come after a question. Move it under Yes or No" });
      if (s.kind === "merge" && i < steps.length - 1) out.push({ step: s.id, text: "Merge has to be the last step" });
      s.paths?.forEach((p) => lists(p.steps));
    });
  };
  lists(l.steps);
  for (const s of all) {
    if (["code", "custom", "command", "ask"].includes(s.kind) && !s.does.trim()) out.push({ step: s.id, text: `${s.title || "A step"} has nothing to do yet` });
    if (s.back) {
      const to = before(l.steps, s.id)?.find((x) => x.id === s.back);
      if (!to || !isAgentStep(to.kind)) out.push({ step: s.id, text: `${s.title} goes back to a step that isn't before it` });
    }
  }
  return out;
}

// ── Made safe ────────────────────────────────────────────────────────────────────

const text = (v: unknown, max: number): string => (typeof v === "string" ? v.replace(/\u0000/g, "").trim().slice(0, max) : "");
const flag = (v: unknown, or: boolean): boolean => (typeof v === "boolean" ? v : or);
const count = (v: unknown, lo: number, hi: number, or: number): number => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : or);
const one = <T extends string>(v: unknown, of: readonly T[], or: T): T => (of.includes(v as T) ? (v as T) : or);
const some = <T extends string>(v: unknown, of: readonly T[]): T[] => (Array.isArray(v) ? of.filter((x) => v.includes(x)) : []);
/** Folders and globs inside the repo: nothing absolute, nothing that climbs out. */
export const cleanPaths = (v: unknown, max = 50): string[] =>
  [...new Set((Array.isArray(v) ? v : []).map((p) => text(p, 200).replace(/\\/g, "/").replace(/^\.\//, "")).filter((p) => p && !/^(\/|~|[a-z]:)/i.test(p) && !p.split("/").includes("..")))].slice(0, max);
const ID = /^[\w-]{1,40}$/;
type Raw = Record<string, unknown>;
const raw = (v: unknown): Raw => (v && typeof v === "object" && !Array.isArray(v) ? (v as Raw) : {});

/**
 * A line as the page sent it, made safe: unknown words become the plain default, and a repeated or odd id is given a new one, so a
 * step can always be told apart. `tools` are the coding tools Friday knows. What is wrong with its order is lineProblems' to say.
 */
export function cleanLine(v: unknown, tools: readonly EngineTool[], newId: () => string, now = Date.now()): FactoryLine {
  const r = raw(v);
  const ids = new Set<string>();
  let left = STEPS_MAX;
  const idOf = (x: unknown): string => {
    let id = typeof x === "string" && ID.test(x) && !ids.has(x) ? x : newId();
    while (ids.has(id)) id = newId();
    ids.add(id);
    return id;
  };
  const steps = (list: unknown, deep: number): FactoryStep[] => {
    const out: FactoryStep[] = [];
    for (const x of Array.isArray(list) ? list : []) {
      if (left <= 0) break;
      const s = raw(x);
      const kind = one(s.kind, STEP_KINDS, "custom");
      if (kind === "branch" && deep >= 3) continue;
      left--;
      const id = idOf(s.id);
      const step: FactoryStep = { id, kind, title: text(s.title, 60) || STEP_START[kind].title, does: text(s.does, 8000) };
      if (isAgentStep(kind)) {
        step.tool = one(s.tool, tools, tools[0] ?? "claude");
        if (text(s.account, 40)) step.account = text(s.account, 40);
        if (text(s.model, 80)) step.model = text(s.model, 80);
        if (s.effort) step.effort = one(s.effort, ACP_EFFORT_TOOLS.has(step.tool) ? ENGINE_EFFORTS : STEP_EFFORTS, "medium");
        if (Array.isArray(s.uses)) step.uses = some(s.uses, ["browser", "terminal"] as const);
        step.onLimit = one(s.onLimit, ["wait", "ask"] as const, "wait");
        const p = raw(s.proof);
        if (p.test || p.clip || p.themes) step.proof = { test: p.test === true, clip: p.clip === true, themes: p.themes === true };
      }
      if (isJudge(kind)) {
        step.tries = count(s.tries, 1, TRIES_MAX, 3);
        if (typeof s.back === "string" && ID.test(s.back)) step.back = s.back;
      }
      if (s.askAfter === true && kind !== "branch" && kind !== "merge" && kind !== "ask") step.askAfter = true;
      if (kind === "branch") {
        const on = raw(s.on);
        step.on = on.by === "files" ? { by: "files", globs: cleanPaths(on.globs) } : on.by === "source" ? { by: "source", kinds: some(on.kinds, SOURCE_KINDS) } : { by: "risk", under: count(on.under, 0, 100, 30) };
        const ps = Array.isArray(s.paths) ? s.paths : [];
        step.paths = [0, 1].map((i) => ({ id: idOf(raw(ps[i]).id), label: text(raw(ps[i]).label, 24) || (i ? "No" : "Yes"), steps: steps(raw(ps[i]).steps, deep + 1) })) as [FactoryPath, FactoryPath];
      }
      out.push(step);
    }
    return out;
  };
  const e = raw(r.every);
  const day = e.day === "day" || e.day === "weekday" ? e.day : typeof e.day === "number" && Number.isInteger(e.day) && e.day >= 0 && e.day <= 6 ? e.day : null;
  return { id: typeof r.id === "string" && ID.test(r.id) ? r.id : newId(), name: text(r.name, 60), icon: one(r.icon, ["bug", "bolt", "reload", "line"] as const, "line"), takes: some(r.takes, SOURCE_KINDS), steps: steps(r.steps, 0), ...(day !== null ? { every: { day, hour: count(e.hour, 0, 23, 9), ask: text(e.ask, 4000) } } : {}), ...(r.off === true ? { off: true } : {}), updated: now };
}

/** Limits as the page sent them. Anything missing keeps what it was, so an older page can't switch a guard off by not knowing it. */
export function cleanLimits(v: unknown, was: FactoryLimits = LIMITS_DEFAULT): FactoryLimits {
  const r = raw(v), y = raw(r.yours), s = raw(r.sources), i = raw(s.issue);
  return {
    mergeUnder: count(r.mergeUnder, 0, 100, was.mergeUnder),
    mergeOn: flag(r.mergeOn, was.mergeOn),
    yours: { signIn: flag(y.signIn, was.yours.signIn), payments: flag(y.payments, was.yours.payments), database: flag(y.database, was.yours.database), deploys: flag(y.deploys, was.yours.deploys), paths: Array.isArray(y.paths) ? cleanPaths(y.paths) : was.yours.paths },
    atOnce: count(r.atOnce, 1, AT_ONCE_MAX, was.atOnce),
    stopAt: count(r.stopAt, 5, 100, was.stopAt),
    waiting: count(r.waiting, 1, 50, was.waiting),
    whenUsing: one(r.whenUsing, ["slow", "same", "pause"] as const, was.whenUsing),
    runs: one(r.runs, ["press", "always"] as const, was.runs),
    undoIfBroken: flag(r.undoIfBroken, was.undoIfBroken),
    sources: { issue: { on: flag(i.on, was.sources.issue.on), label: typeof i.label === "string" ? text(i.label, 50) : was.sources.issue.label }, checks: flag(s.checks, was.sources.checks), sentry: flag(s.sentry, was.sources.sentry), linear: flag(s.linear, was.sources.linear), code: flag(s.code, was.sources.code) },
    outside: one(r.outside, ["ask", "never"] as const, was.outside),
  };
}

/** Whether Limits lets this kind of work in: what the person adds themselves always is, and packages are found by reading the code. */
export const letsIn = (l: FactoryLimits, k: SourceKind): boolean => (k === "you" ? true : k === "issue" ? l.sources.issue.on : l.sources[k === "packages" ? "code" : k]);
/** Whether a change may merge by itself, and if not, why: the one place that decides it. */
export function mayMerge(l: FactoryLimits, item: Pick<FactoryItem, "risk" | "test">): { ok: boolean; why: string } {
  if (item.test) return { ok: false, why: "A try-out is never merged" };
  if (!item.risk) return { ok: false, why: "Friday couldn't tell how risky it is" };
  if (item.risk.guard.length) return { ok: false, why: item.risk.guard[0]! };
  if (!l.mergeOn) return { ok: false, why: "Merging by itself is off" };
  if (item.risk.score >= l.mergeUnder) return { ok: false, why: "Bigger or riskier than you allow in Rules" };
  return { ok: true, why: "Small and safe" };
}
