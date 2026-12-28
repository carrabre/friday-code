/**
 * The Factory's walker (spec 36): one item through its line, a step at a time, to a change that is proven and waits for the person or,
 * once they allow it, merges by itself.
 *
 * `next` is the whole of what may happen, and is pure: the item, and what just happened, give the item as it is now. The runner below
 * does what that says and tells it how it went: an agent step is one lane in the item's own thread and copy, over when its run ends;
 * commands, branches, asks and merges are Friday's own. Everything is written down before it is done, so a restart in the middle goes
 * on from there: an instruction is looked for before it is sent, a merge is asked about before it is made.
 *
 * Nothing an agent says decides anything but a judge's one last line, read strictly. Work never moves to another tool or account.
 */
import { randomBytes } from "node:crypto";
import { stat } from "node:fs/promises";
import { EDIT_TOOL } from "./check-need.js";
import { allSteps, before, isAgentStep, isJudge, JUDGE_CHECKS, mayMerge, type FactoryItem, type FactoryLimits, type FactoryStep, type ItemAct, type ItemNeeds, type ItemProof, type ItemStory, type StepRun } from "./factory-model.js";
import type { FactoryLearn, PastFix } from "./factory-parts.js";
import { assess, bringIn, changesIn, factsOf, filesIn, foldTo, headHolds, headOf, holdsOurs, isIn, lastTouched, onlyTests, placeOf, putTests, sameWork, startsAt, safeGlob, stillMarked, testMissing, treeNow, treeOf, withMain, type Changed, type MainIn, type TestsSaid } from "./factory-repo.js";
import { addChecks, isStoryLine, plain, PLAN_ASK, readPlan, readStory, storyAsk, storyOf } from "./factory-story.js";
import { CAME_BACK, ONCE_MORE, SENT_BACK, STEP_OPEN, STEP_RULES } from "./factory-words.js";
import { limitHit } from "./limit-reset.js";
import { hasUiChange } from "./preview-check.js";
import { isTestRun, ownStatus, TEST_FILE } from "./receipt.js";
import { git } from "./runner/git-exec.js";
import { capDiff, restoreLane } from "./runner/git.js";
import { runStep } from "./runner/step-run.js";
import type { SessionCore } from "./session/core.js";
import { pendingFor, runOf } from "./session/projection.js";
import type { SessionStore } from "./session/store.js";
import { shipRun, type ShipRun, type ShipRunDeps } from "./ship-run.js";
import type { ShipRecord } from "./ship.js";
import { commandOf, testCounts, testRunsIn } from "./test-proof.js";
import { ENGINE_NAMES, MAIN_LANE, type EngineTool, type Member, type SessionEvent } from "./types.js";
import { untrusted, UNTRUSTED_NOTE } from "./untrusted.js";

// ── What is kept of an item beside what the page sees ──────────────────────────────────────

/** The step under way: how far it got, so a restart goes on from there. */
export interface Live {
  step: string;
  stage: "start" | "tell" | "run" | "read";
  since: number;
  lane?: string;
  /** The log's end just before the instruction went, and the instruction. */
  after?: number;
  seq?: number;
  /** Read runs from here on: past the one a limit ended. */
  from?: number;
  /** Where the step itself began, when it was asked once more since: its tests and edits count from there. */
  began?: number;
  /** The work as the step found it. */
  tree?: string;
  text?: string;
  /** The learned checks in it that this work's agents hadn't been told of. */
  checks?: string[];
  /** At a usage limit, and set to go on by itself: it takes no place meanwhile. */
  waits?: true;
  /** Asked once more, for a clear answer or for what was missing; and what it had said until then. */
  asked?: boolean;
  told?: string;
  /** A command that was started: a restart can't know how it ended. */
  ran?: boolean;
}
export interface Shipping {
  by: "friday" | "you";
  stage: "commit" | "checks" | "merge";
  /** The work that was judged, or that the person said yes to. Only this is ever merged. */
  tree: string;
  sha?: string;
  at: number;
}
export interface Walk {
  /** Goes up with every press: what an older press started has no say any more. */
  gen: number;
  at?: string;
  cwd?: string;
  /** The commit the work started from. */
  base?: string;
  lanes: Record<string, string>;
  live?: Live;
  ship?: Shipping;
  /** The found work it was made from, by the id a look gives it; `auto`: Friday took it by itself. */
  from?: string;
  auto?: true;
  /** Put away by the person while main's checks are still watched for it: off the page, and gone once that is settled. */
  cleared?: true;
  /** The commit last pushed, or the one that brought main in on top of it: what comes after goes on top. */
  shipped?: string;
  /** Main being brought into the copy: written down before it is done, so it is finished after a restart. */
  moving?: MainIn;
  /** That is done, and what comes of it still to be gone on with: it was stopped meanwhile. */
  caught?: string[];
  /** The files main and this work both changed, for the step that sorts them out. */
  clash?: { to: string; files: string[] };
  /** What the last check said was wrong when the tries ran out, and the step the person sent it back to with it. */
  found?: { text: string; to?: string };
  /** How often each judge has sent it back since the person last had a say. */
  tries: Record<string, number>;
  /** What a step is told when the work comes back to it. */
  say: Record<string, string>;
  /** The step whose `say` is the person's own words: an instruction, where a judge's are information. */
  mine?: string;
  /** What each agent step said when it was done, for the ones after it. */
  said: Record<string, string>;
  /** The work as it stood when it was last judged or shown. */
  tree?: string;
  tests?: { ok: boolean; tree: string };
  /** What the person passed that a check hadn't: while one stands, every merge of it is theirs. */
  over?: { step: string; title: string }[];
  /** The person sent it back, at any time. */
  back?: boolean;
  /** Its plan was split and said yes to: its pieces do the work, and how it stands is read off them (factory-pieces.ts). */
  split?: boolean;
  /** For a piece: which one of what. */
  part?: { n: number; of: number; title: string; plan: string[] };
  /** The pieces it waited for that won't go in, while the person is asked. */
  blocked?: string[];
  /** The work its story's checks are about. */
  told?: string;
  /** What went in was taken back out. */
  undone?: boolean;
  /** The person said OK to it, and nothing has been made since. */
  yes?: boolean;
  /** The work as the last judge passed it, or the tests in a line without one: Friday merges nothing else by itself. */
  judged?: string;
  /** Learned checks the last judge named. */
  named?: string[];
  /** Learned checks the steps that make things were told of, and those of them broken all the same: each counted once an item. */
  knew?: string[];
  broke?: string[];
  /** Those a judge caught in it, each counted once however often it looked. */
  hits?: string[];
  /** What the judges found that no learned check covers, read for a lesson once the work is in. */
  wrong?: string[];
  /** The step each of those came from: what the person overrules was no finding. */
  wrongBy?: string[];
  /** Somebody without write access wrote it, and the person let it in. */
  letIn?: boolean;
  /** The person let it go on past what Limits lets it use of a week. */
  anyWeek?: boolean;
  /** Nobody is asked: a past fix tried again. */
  fix?: PastFix;
  /** A past fix that couldn't be tried at all, which is no answer about the line. */
  stuck?: boolean;
  /** And that was a usage limit, which lifts about then. */
  limitAt?: number;
  /** The last press, so the same one twice in a moment is one. */
  pressed?: { act: ItemAct; at: number };
  needAt?: number;
  /** Merged by Friday: main's checks are looked at until then, and `late` times since, for a computer that slept through it. */
  watch?: { sha: string; until: number; looked?: number; late?: number };
  /** Begun by the clock (FactoryLine.every): nobody asked for this one, so finding nothing to change is an answer. */
  timed?: true;
  /** How many files the change is. */
  files?: number;
  /** A past fix's answer is in: until then its run isn't over, whatever its line says. */
  decided?: boolean;
  /** A learning replay: never on the page. */
  hidden?: boolean;
}
export interface WorkItem extends FactoryItem { w: Walk }
export const newWalk = (): Walk => ({ gen: 0, lanes: {}, tries: {}, say: {}, said: {} });
/** The item as the page has it. */
export const shown = (it: WorkItem): FactoryItem => {
  const { w, ...own } = it;
  const rest = w.undone && own.merged ? { ...own, merged: { ...own.merged, undone: true } } : own;
  return w.fix && !w.decided && rest.state === "done" ? { ...rest, state: "working" } : rest;
};

// ── The walker ──────────────────────────────────────────────────────────────────────

export type Did =
  | { did: "begin" }
  /** The step is over and nothing is against it. */
  | { did: "pass" }
  | { did: "branch"; yes: boolean }
  /** An ask step reached: the person looks. `why`: what in it is always theirs, said before the step's own words. */
  | { did: "ask"; why?: string }
  /** Looked at, and there was nothing to change. */
  | { did: "nothing" }
  /** A judge said no. */
  | { did: "fail"; why: string }
  | { did: "unclear"; why: string }
  | { did: "noproof"; why: string }
  | { did: "limit"; why: string; until?: number }
  /** It couldn't go on. `work`: the agent's own work is why, and not something around it. */
  | { did: "error"; why: string; work?: true }
  /** The merge step reached: whether Friday may. */
  | { did: "gate"; may: { ok: boolean; why: string } }
  /** What was judged isn't what would go in. */
  | { did: "moved"; why: string }
  /** Main had moved on, and is in the copy now: checked again as it would go in, or sorted out first where both changed the same. */
  | { did: "caught"; clash: string[] }
  | { did: "merged"; by: "friday" | "you"; at: number }
  | { did: "act"; act: ItemAct; say?: string };

export const stepIn = (it: Pick<FactoryItem, "steps">, id: string | undefined): FactoryStep | undefined => allSteps(it.steps ?? []).find((s) => s.id === id);
/** The step after this one in its own list; nothing follows a branch or the end of a path. */
export function stepAfter(steps: readonly FactoryStep[], id: string): FactoryStep | undefined {
  const i = steps.findIndex((s) => s.id === id);
  if (i >= 0) return steps[i]!.kind === "branch" ? undefined : steps[i + 1];
  for (const s of steps) for (const p of s.paths ?? []) if (allSteps(p.steps).some((x) => x.id === id)) return stepAfter(p.steps, id);
  return undefined;
}
/** The nearest earlier step that makes things: where the person's words go when a step names nowhere of its own. */
const makerBefore = (steps: readonly FactoryStep[], id: string): FactoryStep | undefined => {
  const all = (before(steps, id) ?? []).filter((s) => isAgentStep(s.kind) && !isJudge(s.kind));
  return all.findLast((s) => s.kind === "code" || s.kind === "custom" || s.kind === "test") ?? all.at(-1);
};
/** Whether nothing after it makes anything: what it leaves is all there will be. */
const isLastMaker = (steps: readonly FactoryStep[], id: string): boolean => allSteps(steps).filter((s) => isAgentStep(s.kind) && !isJudge(s.kind) && s.kind !== "plan" && s.kind !== "reproduce").at(-1)?.id === id;
export const runsFor = (steps: readonly FactoryStep[]): StepRun[] =>
  allSteps(steps).map((s) => ({ id: s.id, title: s.title, kind: s.kind, state: "waiting", ...(s.tool ? { tool: s.tool } : {}), ...(s.model ? { model: s.model } : {}), runs: 0 }));

const NUMBER = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"];
/** How often main is brought in by itself before the person is asked: a busy one would have it checked again for good. */
const CATCH_UPS = 3;
/** Counted beside the judges' own tries, which a press starts over. */
const BY_MAIN = "@main";
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const one = (s: string, n = 200) => clip(s.replace(/\s+/g, " ").trim(), n);

/** The question an outside author's work waits on. */
export const outsideAsk = (it: Pick<FactoryItem, "source">): string => `${it.source.by ? `${it.source.by} can't write to this repo` : "Whoever wrote this can't write to this repo"}. Work on it?`;

/** What may be done to an item now, whatever it waits for: the acts the server takes. */
export function mayAct(it: WorkItem, act: ItemAct): string | null {
  const over = it.state === "done" || it.state === "stopped" || it.state === "failed";
  if (it.state === "working" && it.w.ship?.stage === "merge") return "It's being merged right now.";
  if (it.w.split && act !== "stop" && act !== "remove") return "It's made in pieces: choose the piece.";
  switch (act) {
    case "ok": case "back": case "merge":
      return it.state === "needs" && it.needs?.acts.includes(act) ? null : "It isn't waiting for that.";
    case "again":
      if (it.state === "done" || it.merged) return "It's done.";
      // Its copy went with its answer: gone on with, it would be in the project itself.
      if (it.test || it.w.fix) return "A test of the line is started from the line.";
      return it.state === "stopped" || it.state === "failed" || it.needs?.acts.includes("again") ? null : "It isn't waiting for that.";
    case "stop":
      return over ? "It has already stopped." : null;
    case "takeover":
      return !it.sid ? "It has no thread yet." : it.test ? "A test of the line runs by itself." : over && it.state !== "stopped" && it.state !== "failed" ? "It's done." : null;
    case "remove":
      return over || it.state === "queued" || it.needs?.kind === "outside" ? null : "Stop it first.";
  }
}

/** The item after what just happened. Pure: nothing here reads, writes or starts anything. */
export function next(was: WorkItem, ev: Did, now = 0): WorkItem {
  const it: WorkItem = { ...was, runs: was.runs.map((r) => ({ ...r })), backs: was.backs.map((b) => ({ ...b, reasons: [...b.reasons] })), w: { ...was.w, tries: { ...was.w.tries }, say: { ...was.w.say }, said: { ...was.w.said } } };
  const w = it.w;
  const steps = it.steps ?? [];
  const cur = stepIn(it, w.at);
  const run = (id: string | undefined) => it.runs.find((r) => r.id === id);
  const mark = (id: string | undefined, state: StepRun["state"], line?: string) => {
    const r = run(id);
    if (!r) return;
    r.state = state;
    if (line !== undefined) r.line = one(line, 160);
    if (state !== "running") delete r.progress;
  };
  const need = (kind: ItemNeeds["kind"], text: string, acts: ItemAct[]): WorkItem => {
    // A past fix has nobody to ask: where a person would be asked, the line didn't get there by itself.
    if (w.fix) {
      if (ev.did === "limit" || (ev.did === "error" && !ev.work)) w.stuck = true;
      if (ev.did === "limit") w.limitAt = ev.until ?? now + 60 * 60_000;
      return end("failed", text);
    }
    it.state = "needs";
    it.needs = { kind, text: one(text, 400), acts };
    w.needAt = now;
    return it;
  };
  const free = () => {
    delete it.needs;
    delete w.needAt;
    delete w.live;
    delete w.blocked;
  };
  const end = (state: "done" | "stopped" | "failed", note?: string): WorkItem => {
    free();
    delete w.ship;
    it.state = state;
    it.ended = now;
    if (note) it.note = one(note, 400);
    for (const r of it.runs) if (r.state === "running") r.state = state === "done" ? "done" : "failed";
    return it;
  };
  const enter = (s: FactoryStep | undefined): WorkItem => {
    free();
    it.state = "working";
    // What the last judge named is about the last judge's no.
    delete w.named;
    if (!s) return end("done", it.test ? it.note : "Nothing in this line merges it: the work is on its branch.");
    w.at = s.id;
    if (isAgentStep(s.kind) && !isJudge(s.kind)) delete w.yes;
    const r = run(s.id);
    if (r) {
      r.state = "running";
      r.runs++;
      delete r.line;
      delete r.facts;
      delete r.progress;
    }
    return it;
  };
  const onward = (): WorkItem => {
    mark(w.at, "done");
    // Sorted out: not told again if it runs for another reason.
    if (w.at) delete w.say[w.at];
    if (w.at && w.clash?.to === w.at) delete w.clash;
    if (w.at && w.found?.to === w.at) delete w.found;
    return enter(cur ? stepAfter(steps, cur.id) : steps[0]);
  };
  /** Back to an earlier step, everything after it still to do. */
  const goBack = (to: FactoryStep, why: string, mine = false): WorkItem => {
    const from = w.at ?? to.id;
    const b = it.backs.find((x) => x.from === from && x.to === to.id);
    // No words: nothing was wrong with it, main moved.
    if (!why) delete w.say[to.id];
    else {
      if (b) (b.count++, (b.reasons = [...b.reasons, one(why, 600)].slice(-10)));
      else it.backs.push({ from, to: to.id, count: 1, reasons: [one(why, 600)] });
      w.say[to.id] = why.slice(0, 12_000);
    }
    if (mine) w.mine = to.id;
    else if (w.mine === to.id) delete w.mine;
    const past = new Set((before(steps, to.id) ?? []).map((s) => s.id));
    for (const r of it.runs) if (!past.has(r.id)) r.state = "waiting";
    if (it.story) {
      // What was told of the last try goes with it.
      const { problem, fix } = it.story;
      const again = (kind: FactoryStep["kind"]) => allSteps(steps).some((s) => s.kind === kind && !past.has(s.id));
      it.story = storyOf({ ...(problem && !again("reproduce") && !again("plan") ? { problem } : {}), ...(fix && !again("code") ? { fix } : {}), checks: [] });
      if (!it.story) delete it.story;
    }
    if (allSteps(steps).some((s) => s.kind === "plan" && !past.has(s.id))) {
      delete it.plan;
      delete it.pieces;
    }
    delete w.ship;
    // A step the person passed runs again: their word for that one is spent, and for no other.
    w.over = w.over?.filter((o) => past.has(o.step));
    if (!w.over?.length) delete w.over;
    return enter(to);
  };
  /** A judge's yes, or the person's in its place. */
  const passed = (): WorkItem => {
    if (cur) delete w.tries[cur.id];
    // Nothing is made before their yes to the plan, whatever the step is set to.
    if (cur?.kind === "plan" && !w.fix) {
      mark(cur.id, "done");
      delete w.live;
      return need("plan", it.pieces ? `It's big, so it would be made in ${it.pieces.length} pieces. Is this what you want?` : "Is this what you want?", ["ok", "back", "stop"]);
    }
    if (cur?.askAfter && !w.fix) {
      mark(cur.id, "done");
      delete w.live;
      return need("ok", `${cur.title} is done. OK to go on?`, ["ok", "back", "stop"]);
    }
    return onward();
  };

  if (ev.did === "act") {
    if (mayAct(it, ev.act)) return was;
    w.gen++;
    w.pressed = { act: ev.act, at: now };
    const say = (ev.say ?? "").trim();
    switch (ev.act) {
      case "ok": {
        const k = it.needs?.kind;
        if (k === "outside") {
          free();
          w.letIn = true;
          it.state = "queued";
          return it;
        }
        if (w.blocked) {
          // On without the ones that won't go in.
          it.after = (it.after ?? []).filter((x) => !w.blocked!.includes(x));
          free();
          it.state = "queued";
          return it;
        }
        w.yes = true;
        if (k === "plan" && it.pieces && cur && stepAfter(steps, cur.id)) {
          free();
          w.split = true;
          it.state = "working";
          for (const r of it.runs) if (r.state === "waiting") r.state = "skipped";
          return it;
        }
        if (k === "tries" && w.wrong?.length) {
          const keep = w.wrong.map((_, i) => w.wrongBy?.[i] !== cur?.id);
          w.wrong = w.wrong.filter((_, i) => keep[i]);
          w.wrongBy = w.wrongBy?.filter((_, i) => keep[i]);
        }
        if (k === "tries" || k === "proof") {
          w.over = [...(w.over ?? []).filter((o) => o.step !== cur?.id), { step: cur?.id ?? "", title: cur?.title ?? "a step" }];
          // Their yes to a plan that couldn't be read is a yes to going on with it as one.
          return cur?.kind === "plan" ? onward() : passed();
        }
        return onward();
      }
      case "back": {
        const named = cur?.back ? stepIn(it, cur.back) : undefined;
        const to = (it.needs?.kind === "ok" || it.needs?.kind === "plan" || cur?.kind === "plan") && cur && isAgentStep(cur.kind) ? cur : (named ?? (cur && makerBefore(steps, cur.id)));
        if (!to) return was;
        w.back = true;
        w.tries = {};
        // What the check had found goes with their words: they were shown one line of it.
        if ((it.needs?.kind === "tries" || it.needs?.kind === "proof") && w.found && to.id !== cur?.id) w.found = { ...w.found, to: to.id };
        else delete w.found;
        if (w.caught?.length) w.clash = { to: to.id, files: w.caught };
        delete w.caught;
        return goBack(to, say || "Do it again: it isn't right yet.", true);
      }
      case "again": {
        delete it.ended;
        delete it.note;
        w.tries = {};
        // The person's own yes to a merge still stands; Friday's is worked out again from the start.
        const mine = w.ship?.by === "you" || w.ship?.stage === "merge" ? w.ship : undefined;
        delete w.ship;
        // Never begun, a piece with others to wait for among them: it waits its turn again.
        if (!w.at || !it.started) {
          free();
          if (it.source.outside && !w.letIn) return need("outside", outsideAsk(it), ["ok", "remove"]);
          it.state = "queued";
          return it;
        }
        // The first thing it is told again starts a fresh turn in the same thread.
        const r = enter(cur);
        if (mine && r.state === "working") r.w.ship = mine.stage === "merge" ? mine : { by: "you", stage: "commit", tree: mine.tree, at: now };
        return r;
      }
      case "merge":
        if (it.test || w.fix) return was;
        free();
        it.state = "working";
        w.ship = { by: "you", stage: "commit", tree: w.tree ?? "", at: now };
        mark(w.at, "running");
        return it;
      case "stop":
        return end("stopped", say || "You stopped it.");
      case "takeover":
        // What they finish by hand isn't work taken as it came.
        w.back = true;
        return end("stopped", "You took it over: its thread is yours.");
      case "remove":
        return it;
    }
  }
  if (ev.did === "begin") {
    if (it.state !== "queued") return was;
    it.started ??= now;
    if (!it.runs.length) it.runs = runsFor(steps);
    return enter(cur ?? steps[0]);
  }
  if (it.state !== "working") return was;
  switch (ev.did) {
    case "pass":
      return passed();
    case "branch": {
      if (cur?.kind !== "branch" || !cur.paths) return need("error", "This question has nowhere to go.", ["stop"]);
      const [yes, no] = cur.paths;
      const [on, off] = ev.yes ? [yes, no] : [no, yes];
      mark(cur.id, "done", on.label);
      for (const s of allSteps(off.steps)) mark(s.id, "skipped");
      return enter(on.steps[0]);
    }
    case "ask":
      if (w.fix) return onward();
      // The last thing in its path: what is left to say is whether it goes in.
      return cur && stepAfter(steps, cur.id) ? need("ok", ev.why ?? cur.does, ["ok", "back", "stop"]) : need("merge", ev.why ?? (cur?.does || "Ready for you to merge"), ["merge", "back", "stop"]);
    case "nothing":
      mark(w.at, "done");
      for (const r of it.runs) if (r.state === "waiting") r.state = "skipped";
      it.nothing = true;
      return end("done", "There was nothing to change this time.");
    case "gate":
      if (w.fix || it.test) return end("done", "A test of the line is never merged.");
      if (!ev.may.ok) return need("merge", ev.may.why, ["merge", "back", "stop"]);
      w.ship = { by: "friday", stage: "commit", tree: w.tree ?? "", at: now };
      return it;
    case "moved":
      delete w.ship;
      delete w.live;
      return need("merge", ev.why, ["merge", "back", "stop"]);
    case "fail": {
      mark(w.at, "failed", ev.why);
      w.found = { text: ev.why.slice(0, 12_000) };
      if (cur && isAgentStep(cur.kind) && !w.named?.length && !w.fix) {
        const by = w.wrong?.map((_, i) => w.wrongBy?.[i] ?? "") ?? [];
        w.wrong = [...(w.wrong ?? []), one(ev.why, 600)].slice(-4);
        w.wrongBy = [...by, cur.id].slice(-4);
      }
      const to = cur?.back ? stepIn(it, cur.back) : undefined;
      const n = cur ? (w.tries[cur.id] ?? 0) : 0;
      if (!cur || !to || n >= (cur.tries ?? 1)) return need("tries", to && n ? `${NUMBER[n + 1] ?? n + 1} tries and it still fails` : `It didn't pass "${cur?.title ?? "a step"}"`, ["back", "again", "ok", "stop"]);
      w.tries[cur.id] = n + 1;
      delete w.found;
      return goBack(to, ev.why);
    }
    case "caught": {
      delete w.caught;
      delete w.ship;
      delete w.live;
      const all = cur ? (before(steps, cur.id) ?? []) : [];
      if (ev.clash.length) {
        const to = cur && makerBefore(steps, cur.id);
        if (!to) return need("error", "Main and this work changed the same lines, and no step here can sort that out.", ["takeover", "stop"]);
        w.clash = { to: to.id, files: ev.clash };
        return goBack(to, "");
      }
      const n = w.tries[BY_MAIN] ?? 0;
      const last = all.findLastIndex((s) => isAgentStep(s.kind) && !isJudge(s.kind));
      const to = all.slice(last + 1).find((s) => isJudge(s.kind));
      if (!to || n >= CATCH_UPS) return need("merge", to ? "Main keeps moving on while this is checked. Merge it as it is?" : "Main moved on, and nothing here checks it again. Merge it as it is?", ["merge", "back", "stop"]);
      w.tries[BY_MAIN] = n + 1;
      return goBack(to, "");
    }
    case "unclear":
      mark(w.at, "failed", ev.why);
      delete w.found;
      return need("tries", ev.why, ["again", "back", "ok", "stop"]);
    case "noproof":
      mark(w.at, "failed", ev.why);
      w.found = { text: ev.why.slice(0, 12_000) };
      return need("proof", ev.why, ["again", "ok", "back", "stop"]);
    case "limit":
      mark(w.at, "waiting", ev.why);
      return need("limit", ev.why, ["again", "stop"]);
    case "error":
      mark(w.at, "failed", ev.why);
      // Not known yet whether it went in: asked again first, so nothing new is made for a pull request that has merged.
      return need("error", ev.why, ["again", ...(cur && makerBefore(steps, cur.id) && w.ship?.stage !== "merge" ? (["back"] as const) : []), "takeover", "stop"]);
    case "merged":
      delete w.ship;
      mark(w.at, "done", ev.by === "friday" ? "Merged" : "Merged by you");
      for (const r of it.runs) if (r.state === "waiting") r.state = "skipped";
      it.merged = { by: ev.by, at: ev.at };
      // Only for a step still to come, and there is none.
      w.said = {};
      w.say = {};
      return end("done");
  }
}

// ── A judge's answer ──────────────────────────────────────────────────────────────────

export interface Verdict { pass: boolean | null; why: string; checks: string[] }
/**
 * A judge's last line, and nothing looser: PASS or FAIL alone after VERDICT, said once. A yes with a no beside it, a verdict in the
 * middle of a sentence, or words after it is no answer, and no answer is never a pass.
 */
export function readVerdict(text: string): Verdict {
  const rows = text.replace(/\r/g, "").split("\n").map((l) => l.trim());
  while (rows.length && !rows.at(-1)) rows.pop();
  const bare = (l: string) => /^VERDICT: (PASS|FAIL)$/.exec(l.replace(/^[*_`]+|[*_`]+$/g, ""))?.[1];
  const checks = [...new Set(rows.flatMap((l) => /^(?:[-*]\s*)?CHECK: ([\w-]{1,60})$/.exec(l)?.[1] ?? []))].slice(0, 10);
  const last = bare(rows.at(-1) ?? "");
  const why = (last ? rows.slice(0, -1) : rows).filter((l) => l && !/^(?:[-*]\s*)?CHECK: /.test(l) && !isStoryLine(l)).join("\n").trim();
  const said = rows.filter((l) => /\bVERDICT\s*:/i.test(l)).length;
  if (!last || said !== 1) return { pass: null, why, checks: [] };
  return { pass: last === "PASS", why, checks: last === "FAIL" ? checks : [] };
}

// ── What each step is told ─────────────────────────────────────────────────────────────────

const FROM: Record<FactoryItem["source"]["kind"], string> = { issue: "GitHub issue", checks: "a failed check", sentry: "Sentry", linear: "Linear issue", packages: "the packages", code: "the code", you: "the person" };
const RULES = `${STEP_RULES} Don't commit, push, merge, switch branches or open a pull request: Friday does that once the work is proven. Don't weaken, skip or delete a test or a check to make it pass.`;
const VERDICT_ASK = 'End with one last line, alone and exactly as written: "VERDICT: PASS" if it holds up, or "VERDICT: FAIL" if anything is wrong, with what is wrong and where above it. Anything else counts as no answer.';
const CHANGED = "It changed after it was looked at. Look again before it goes in.";
/** Nothing an agent does puts this right, so it isn't asked to. */
const BOTH_THEMES = "Friday can't check a page in both themes by itself yet: look at it in light and dark";
const UNCHECKED = "Nothing checked it after the last change";
const WITHOUT = "Its pull request was merged without this change in it. Take it over to send the rest up.";
const JUDGE = "You are judging this, not fixing it: leave the code as it is.";

/** The learned checks that fit in an instruction, those about this work first: what its own words and files name, then what was put right most. */
export function pickChecks<T extends { id: string; text: string; topic: string; corrections: number; caught: number; wrong: number }>(all: readonly T[], about: string, most: number): T[] {
  if (all.length <= most) return [...all];
  const words = (s: string) => new Set(s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((x) => x.length > 3));
  const mine = words(about);
  const score = (c: T) => [...words(`${c.topic} ${c.text}`)].filter((x) => mine.has(x)).length * 10 + Math.min(9, Math.max(0, c.corrections + c.caught - c.wrong));
  return all.map((c, i) => ({ c, i, s: score(c) })).sort((a, b) => b.s - a.s || b.i - a.i).slice(0, most).map((x) => x.c);
}
/** Fewer than a judge gets (JUDGE_CHECKS), for a step that makes things, whose instruction is for the work. */
const MAKER_CHECKS = 12;

/** A step's instruction. What came from outside is always quoted, whoever let it in; a past fix's title is never in here. */
export function brief(it: WorkItem, step: FactoryStep, o: { kept?: readonly { id: string; text: string }[]; files?: string[] } = {}): string {
  const steps = it.steps ?? [];
  const out: string[] = [`${STEP_OPEN}${step.title}.${it.w.say[step.id] ? `\n${SENT_BACK}` : ""}`];
  // Friday wrote the ask of what it found in the code itself; everything else that isn't the person's own is somebody's words.
  // A piece's was written by the agent that planned it, from whatever it had read.
  const own = !it.of && (it.source.kind === "you" || ((it.source.kind === "code" || it.source.kind === "packages" || it.source.kind === "checks") && !it.source.outside));
  out.push(own || it.w.fix ? `The work:\n${it.ask}` : `The work is what this asks for. ${UNTRUSTED_NOTE}\n${untrusted(it.of ? "a piece of the plan" : FROM[it.source.kind], `${it.title}\n\n${it.ask}`)}`);
  const part = it.w.part;
  if (part) out.push(`This is piece ${part.n} of ${part.of} of something bigger. Make only this piece: the others are made by themselves, and the ones it needs are already in the code.\n${untrusted("the whole plan", [part.title, ...part.plan].join("\n"))}`);
  const said = (before(steps, step.id) ?? []).filter((s) => it.w.said[s.id] && !(isJudge(s.kind) && !it.w.say[step.id])).slice(-3);
  if (said.length) out.push(`What earlier steps said, to use as information:\n${said.map((s) => untrusted(`the step ${s.title}`, it.w.said[s.id]!)).join("\n")}`);
  if (o.files?.length) out.push(`Changed so far. Read them with git diff${it.w.base ? ` ${it.w.base.slice(0, 12)}` : ""} (new files are in the folder, not in the diff).\n${untrusted("the names of the changed files", `${o.files.slice(0, 40).map((f) => one(f, 300)).join("\n")}${o.files.length > 40 ? `\nand ${o.files.length - 40} more` : ""}`)}`);
  out.push(`Your step:\n${step.does.trim() || step.title}`);
  if (it.w.say[step.id]) out.push(`${CAME_BACK}${it.w.mine === step.id ? it.w.say[step.id] : untrusted("what a check said", it.w.say[step.id]!)}`);
  if (it.w.found?.to === step.id) out.push(`What the last check said was wrong:\n${untrusted("what a check said", it.w.found.text)}`);
  if (it.w.clash?.to === step.id) out.push(`Friday brought the project's latest main into this folder. These files were changed on both sides, and where they disagree the file holds both, between <<<<<<< and >>>>>>> marks, or was deleted on one side. Keep what both sides meant and take every mark out.\n${untrusted("the names of the files", it.w.clash.files.slice(0, 40).map((f) => one(f, 300)).join("\n"))}${it.w.clash.files.length > 40 ? `\nand ${it.w.clash.files.length - 40} more: search the project for <<<<<<<` : ""}`);
  if (step.uses?.length) out.push(`You may use ${step.uses.map((u) => (u === "browser" ? "the browser" : "the terminal")).join(" and ")}.`);
  if (step.proof?.test) out.push("Friday looks for a test file added or changed, run after the last change and passing. Saying so isn't enough.");
  if (step.proof?.clip || step.proof?.themes) out.push("If a page changed, leave it so the project's dev server shows it: Friday records it itself.");
  if (step.kind === "plan") out.push("Change no files.");
  if (step.kind === "reproduce") out.push('If you can\'t show the problem, end with one last line, alone: "NOT SHOWN".');
  if (!isJudge(step.kind) && step.kind !== "reproduce" && o.kept?.length) out.push(`People here had to put these right before. Keep to each one that this work touches:\n${o.kept.map((c) => `- ${one(c.text, 400)}`).join("\n")}`);
  if (isJudge(step.kind)) {
    if (it.w.tries[BY_MAIN]) out.push("The project's main moved on since this was last checked, and its latest is in this folder now. Look at the work afresh, with that in it.");
    out.push(step.kind === "walk" ? `${JUDGE} You may add or change a test.` : JUDGE);
    if (o.kept?.length) out.push(`Also check each of these. If one is broken it is a fail: name it on a line of its own, "CHECK: " and its id.\n${o.kept.map((c) => `- ${c.id}: ${one(c.text, 400)}`).join("\n")}`);
  }
  out.push(RULES);
  const story = storyAsk(step, !!o.kept?.length);
  if (story) out.push(story);
  if (isJudge(step.kind)) out.push(VERDICT_ASK);
  return out.join("\n\n");
}

/** The commit's words: from the item, closing only the issue it came from. */
export function commitWords(it: Pick<FactoryItem, "title" | "source" | "of">): string {
  const flat = one(plain(it.title), 72) || "Change from the Factory";
  const n = it.source.kind === "issue" ? /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/(\d+)$/.exec(it.source.url ?? "")?.[1] : undefined;
  // A piece alone doesn't settle the issue the whole came from.
  return n ? `${flat}\n\n${it.of ? "Part of" : "Fixes"} #${n}` : flat;
}

/** The pull request's description: why, what each step did, and how it was judged. The agents' own instructions aren't in it. */
export function prWords(it: WorkItem): string {
  const issue = commitWords(it).split("\n\n")[1];
  const did = it.runs.filter((r) => r.state === "done" && r.kind !== "branch" && r.kind !== "merge" && r.kind !== "ask");
  return [
    // An outside issue is linked, not repeated: its words are its author's.
    `## Why\n${it.source.outside ? "" : one(plain(it.ask), 600)}${issue ? `${it.source.outside ? "" : "\n\n"}${issue}` : ""}`.trim(),
    did.length ? `## How it was made\n${did.map((r) => `- **${plain(r.title)}**${r.tool ? ` (${ENGINE_NAMES[r.tool]})` : ""}: ${one(plain(r.line ?? "Done"), 160)}${r.facts ? `, ${r.facts}` : ""}`).join("\n")}` : "",
    it.risk ? `## Risk\n${it.risk.score} of 100${it.risk.reasons.length ? `. ${it.risk.reasons.map((x) => plain(x)).join(". ")}` : ""}${it.risk.guard.length ? `\n\nWaits for a person: ${it.risk.guard.map((x) => plain(x)).join("; ")}` : ""}` : "",
  ].filter(Boolean).join("\n\n");
}

// ── The runner ──────────────────────────────────────────────────────────────────────

export interface ToolStart { tool: EngineTool; cwd: string; mode: "full"; copy: boolean; project: string; newLane?: string; lane?: string; model?: string; account?: string; share?: boolean; branch?: { name: string; base: string } }
export interface Clipped { file?: string; src?: string; failed?: string; none?: boolean }

/** Where items are kept (factory.ts): one change at a time to an item, written down before anything is done about it. */
export interface Shelf {
  item(id: string): WorkItem | undefined;
  /** The item changed and kept; `fn` gives null to leave it as it is. Resolves once it is on the disk. */
  change(id: string, fn: (it: WorkItem) => WorkItem | null): Promise<WorkItem | undefined>;
  folderOf(id: string): string;
  limits(id: string): FactoryLimits;
  /** What a step is doing right now, for the page alone: it changes every few seconds, and a restart finds it out again. */
  doing(id: string, step: string, text: string, waits?: boolean): void;
  /** Whether a new step may start now, and why not. */
  mayStep(it: WorkItem, step: FactoryStep): Promise<string | null>;
}
export interface RunDeps {
  store: SessionStore;
  core: SessionCore;
  redis: ShipRunDeps["redis"];
  prefix: string;
  workspaceId: string;
  me: () => { id: string; name: string };
  /** A call to this computer's own runner, in this process: never a linked one, which may be older and drop what it doesn't know. */
  host: <T>(method: string, params: Record<string, unknown>) => Promise<T>;
  openFolder: ShipRunDeps["openFolder"];
  startTool: (sid: string, owner: { id: string; name: string }, p: ToolStart) => Promise<{ lane: string }>;
  stopTool: (sid: string, lane: string) => Promise<void>;
  /** The effort levels a tool knows. */
  efforts: (tool: EngineTool) => readonly string[];
  /** A recording of what a lane changed, made by Friday (app.ts proveRun). */
  clip: (sid: string, lane: string, cwd: string) => Promise<Clipped>;
  invite: (sid: string) => string;
  learn: () => FactoryLearn | null;
  /** A past fix's hidden tests run in its copy (factory-fixes.ts). Rejects when they couldn't be run at all. */
  runFixTests?: (dir: string, tests: readonly string[], signal?: AbortSignal, under?: string) => Promise<{ ok: boolean; output: string }>;
  log?: (line: string) => void;
}

const ms = (name: string, or: number) => (Number(process.env[name]) > 0 ? Number(process.env[name]) : or);
const POLL = () => ms("FRIDAY_FACTORY_POLL_MS", 5_000);
/** How long a pull request with no checks at all is given for one to turn up. */
const CHECKS_GRACE = () => ms("FRIDAY_FACTORY_CHECKS_MS", 90_000);
const STEP_MAX_MS = 6 * 60 * 60_000;
const START_MS = 90_000;
const laneIn = (e: SessionEvent) => e.lane ?? MAIN_LANE;

class Gone extends Error {}
class Later extends Error {}

export type Runner = ReturnType<typeof factoryRunner>;

export function factoryRunner(d: RunDeps, shelf: Shelf) {
  const me = (): Member => ({ ...d.me(), role: "owner" });
  const driving = new Map<string, Promise<void>>();
  const again = new Set<string>();
  const commands = new Map<string, () => void>();
  const wakes = new Map<string, Set<() => void>>();
  let closed = false;

  /** A moment, or sooner when the thread says something. */
  const moment = (sid: string | undefined, wait = POLL()): Promise<void> =>
    new Promise((resolve) => {
      const set = wakes.get(sid ?? "") ?? new Set();
      wakes.set(sid ?? "", set);
      const done = () => (clearTimeout(t), set.delete(done), resolve());
      const t = setTimeout(done, wait);
      t.unref?.();
      set.add(done);
    });
  /** Something in a thread that a step may be waiting for; the rest is read on the next look. */
  const hear = (sid: string, type = "run.ended"): void => {
    if (!/^(run\.ended|run\.pause|run\.cancel|resume\.|instruction\.(withdrawn|refused))/.test(type)) return;
    for (const f of [...(wakes.get(sid) ?? [])]) f();
  };

  /** The item as it is, if this press of it still has the say. */
  const now = (id: string, gen: number): WorkItem => {
    const it = shelf.item(id);
    if (closed || !it || it.w.gen !== gen || it.state !== "working") throw new Gone();
    return it;
  };
  const patch = async (id: string, gen: number, fn: (it: WorkItem) => void): Promise<WorkItem> => {
    let mine = false;
    const it = await shelf.change(id, (x) => {
      if (closed || x.w.gen !== gen || x.state !== "working") return null;
      mine = true;
      const c = structuredClone(x);
      fn(c);
      return c;
    });
    if (!it || !mine) throw new Gone();
    return it;
  };
  const line = (id: string, gen: number, text: string, waits = false): void => {
    const at = now(id, gen).w.at;
    if (at) shelf.doing(id, at, one(text, 160), waits);
  };

  /** The commit main has it as; one merged here, with no pull request, went in as itself. */
  const shaOf = async (it: WorkItem): Promise<string | undefined> => {
    const r = it.sid ? (await d.store.state(it.sid).catch(() => null))?.ship : null;
    if (r?.merged && !r.merged.sha && r.prUrl) {
      // GitHub may say it a while after the merge.
      const sha = (await d.host<{ merge?: string }>("gh.ship", { do: "pr", ...prOf(r.prUrl) }).catch(() => ({}) as { merge?: string })).merge;
      if (sha) await putRecord(it.sid!, { ...r, merged: { ...r.merged, sha } });
      return sha;
    }
    return r?.merged?.sha ?? (r?.merged && !r.prUrl ? r.sha : undefined);
  };
  /** Whether what the story says was tried was tried on this work. */
  const stale = async (it: WorkItem, tree: string): Promise<boolean> => !!it.story?.checks.length && !(it.w.told && (await sameWork(it.w.cwd!, it.w.told, tree).catch(() => false)));

  // ── The thread and its lanes ──────────────────────────────────────────────────

  /** The item's thread, made once: named in the item before it is made, so a restart never makes a second. */
  async function threadOf(id: string, gen: number, tool: EngineTool): Promise<string> {
    let it = now(id, gen);
    // Deleted by the person, a thread is gone for good and takes nothing more: the work goes on in a new one, on the same copy.
    if (it.sid && (await d.store.buried(it.sid))) {
      if (it.prUrl) throw new Error("Its thread was deleted while its pull request was open. Merge or close that on GitHub.");
      it = await patch(id, gen, (x) => (delete x.sid, void (x.w.lanes = {})));
    }
    if (!it.sid) it = await patch(id, gen, (x) => void (x.sid = randomBytes(6).toString("base64url")));
    const sid = it.sid!;
    if (!(await d.store.events(sid).catch(() => [])).length) {
      const who = me();
      // Its agents can read a thread's title: a past fix's names the fix, so it isn't in there.
      const title = it.w.fix ? "Factory test" : one(it.title, 120) || "Factory";
      await d.store.create(sid, title, who, { webSearch: false, controlMode: "ask", mcp: !it.w.fix, unattended: "automation", ...(it.w.fix ? { memory: "none" as const } : it.source.outside ? { memory: "read" as const } : {}), ...(it.w.hidden ? { manager: "factory" } : {}) }, d.workspaceId);
      await d.store.append(sid, { id: who.id, name: who.name, kind: "human" }, { type: "engine.expected", tool, hostId: who.id, hostName: who.name });
    }
    return sid;
  }

  const online = async (sid: string, lane: string, gen: number, id: string): Promise<string> => {
    for (const end = Date.now() + START_MS; Date.now() < end; ) {
      now(id, gen);
      const e = (await d.store.state(sid)).engines[lane];
      if (e?.online && e.cwd) return e.cwd;
      await moment(sid, 400);
    }
    throw new Error("Its coding tool didn't start in time.");
  };

  /** The step's lane, up and in the item's copy: the first makes the copy, the rest join it, and one sent back to is the same lane again. */
  async function laneFor(id: string, gen: number, step: FactoryStep): Promise<string> {
    const tool = step.tool!;
    const sid = await threadOf(id, gen, tool);
    let it = now(id, gen);
    const folder = shelf.folderOf(id);
    const how = { tool, mode: "full" as const, project: it.w.fix ? "test" : folder, ...(step.model ? { model: step.model } : {}), ...(step.account ? { account: step.account } : {}) };
    let lane = it.w.lanes[step.id];
    const state = await d.store.state(sid);
    const main = state.engines[MAIN_LANE];
    if (!it.w.cwd && main?.cwd) {
      // Friday closed after the copy was made and before that was written down.
      it = await patch(id, gen, (x) => ((x.w.cwd = main.cwd), (x.w.lanes[step.id] ??= MAIN_LANE)));
      lane = it.w.lanes[step.id];
    }
    if (!it.w.cwd) {
      const base = await startsAt(folder);
      // The ones it needs are in main on GitHub; they have to be in what it starts from too, which a fetch that failed leaves behind.
      for (const x of it.after ?? []) {
        const other = shelf.item(x);
        const sha = other && (await shaOf(other));
        if (other?.merged && !(sha && (await isIn(folder, sha, base)))) {
          line(id, gen, `Waiting for "${other.title}" to reach this computer`, true);
          // Not begun: Pause and Limits have their say again when it is, and it takes no place meanwhile.
          await patch(id, gen, (x) => void delete x.w.live);
          throw new Later();
        }
      }
      const name = `friday/${slug(it.title)}-${it.id.slice(0, 4).toLowerCase()}`;
      const s = await d.startTool(sid, me(), { ...how, cwd: folder, copy: true, branch: { name, base } });
      const cwd = await online(sid, s.lane, gen, id).catch(async (e) => {
        await d.stopTool(sid, s.lane).catch(() => {});
        throw e;
      });
      await patch(id, gen, (x) => ((x.w.cwd = cwd), (x.w.lanes[step.id] = s.lane)));
      lane = s.lane;
    } else if (!lane || !state.engines[lane]?.online) {
      const first = !main;
      const s = await d.startTool(sid, me(), { ...how, cwd: it.w.cwd, copy: false, ...(first ? {} : { share: true }), ...(lane ? { lane } : first ? {} : { newLane: ENGINE_NAMES[tool] }) });
      lane = lane ?? s.lane;
      try {
        now(id, gen);
        await online(sid, lane, gen, id);
      } catch (e) {
        await d.stopTool(sid, lane).catch(() => {});
        throw e;
      }
      await patch(id, gen, (x) => void (x.w.lanes[step.id] = lane!));
    }
    it = now(id, gen);
    if (!it.w.base) {
      const [base, branch] = [await headOf(it.w.cwd!), (await d.store.state(sid)).engines[MAIN_LANE]?.branch];
      await patch(id, gen, (x) => ((x.w.base = base), branch && !x.w.fix && (x.branch = branch)));
    }
    if (step.effort && d.efforts(tool).includes(step.effort)) await d.core.handle(sid, me(), { type: "lane.effort", lane, effort: step.effort });
    return lane;
  }

  /** Every lane of the item's put to rest, so none is there for work to be moved to and none writes while Friday commits. */
  async function rest(it: WorkItem, but?: string): Promise<void> {
    if (!it.sid) return;
    const up = async () => Object.entries((await d.store.state(it.sid!).catch(() => null))?.engines ?? {}).flatMap(([lane, e]) => (lane !== but && e.online ? [lane] : []));
    const on = await up();
    await Promise.all(on.map((lane) => d.stopTool(it.sid!, lane).catch(() => {})));
    // Said as gone now, as the hub says it itself a while later: until then the thread has it as here, and work is given to nobody.
    const who = me();
    const s = on.length ? await d.store.state(it.sid).catch(() => null) : null;
    for (const lane of on) if (s?.engines[lane]?.online) await d.store.append(it.sid, { id: who.id, name: who.name, kind: "human" }, { type: "engine.detached", reason: "disconnected", ...(s.engines[lane]!.tool ? { tool: s.engines[lane]!.tool } : {}) }, { lane }).catch(() => null);
  }

  // ── One step ────────────────────────────────────────────────────────────────

  async function agentStep(id: string, gen: number, step: FactoryStep): Promise<Did> {
    let it = now(id, gen);
    let live = it.w.live;
    if (!live || live.step !== step.id) {
      const why = await shelf.mayStep(it, step);
      if (why) {
        line(id, gen, why, true);
        throw new Later();
      }
      live = (await patch(id, gen, (x) => void (x.w.live = { step: step.id, stage: "start", since: Date.now() }))).w.live!;
    }
    if (live.stage === "start") {
      line(id, gen, "Starting");
      const lane = await laneFor(id, gen, step);
      it = now(id, gen);
      const cwd = it.w.cwd!;
      const files = (await changesIn(cwd, it.w.base!, await treeNow(cwd))).map((f) => f.path);
      const kept = step.kind === "reproduce" ? [] : pickChecks(d.learn()?.kept(shelf.folderOf(id)) ?? [], `${it.title} ${it.ask} ${files.join(" ")}`, isJudge(step.kind) ? JUDGE_CHECKS : MAKER_CHECKS);
      const told = isJudge(step.kind) || it.w.fix ? [] : kept.map((c) => c.id).filter((c) => !it.w.knew?.includes(c));
      const text = brief(it, step, { kept, files });
      const [tree, after] = [await treeNow(cwd), (await d.store.state(it.sid!)).lastSeq];
      live = (await patch(id, gen, (x) => void (x.w.live = { ...x.w.live!, stage: "tell", lane, tree, after, text, ...(told.length ? { checks: told } : {}) }))).w.live!;
    }
    const sid = now(id, gen).sid!;
    const lane = live.lane!;
    if (live.stage === "tell") {
      // Sent already, with Friday closed before that was written down? Then it isn't sent again.
      const had = (await d.store.events(sid)).find((e) => e.seq > live!.after! && laneIn(e) === lane && e.body.type === "instruction" && e.body.text === live!.text);
      let seq = had?.seq;
      if (!seq) {
        now(id, gen);
        const sent = await d.core.handle(sid, me(), { type: "instruct", lane, text: live.text! });
        if (!sent.ok) return { did: "error", why: sent.error };
        seq = sent.seq;
      }
      const told = live.checks ?? [];
      live = (await patch(id, gen, (x) => {
        x.w.live = { ...x.w.live!, stage: "run", seq, from: seq, began: x.w.live!.began ?? seq! };
        delete x.w.live.text;
        delete x.w.live.checks;
        if (told.length) x.w.knew = [...new Set([...(x.w.knew ?? []), ...told])];
      })).w.live!;
    }
    if (live.stage === "run") {
      const over = await runOver(id, gen, step, lane);
      if (over) return over;
      live = (await patch(id, gen, (x) => void (x.w.live!.stage = "read"))).w.live!;
    }
    return read(id, gen, step, lane);
  }

  /** Waits for the step's run to end. Null once it ended well; else what stopped it. */
  async function runOver(id: string, gen: number, step: FactoryStep, lane: string): Promise<Did | null> {
    const tool = ENGINE_NAMES[step.tool!];
    let offline = 0;
    let revived = 0;
    let errorAt = 0;
    // Its own time: not while Friday was closed, the computer slept, or a limit was waited out.
    let since = Date.now();
    let looked = Date.now();
    for (;;) {
      if (Date.now() - looked > 5 * 60_000) since += Date.now() - looked;
      looked = Date.now();
      const it = now(id, gen);
      const live = it.w.live!;
      const sid = it.sid!;
      const [s, events] = await Promise.all([d.store.state(sid), d.store.events(sid, live.from ?? live.seq!)]);
      const mine = events.filter((e) => laneIn(e) === lane && e.seq > (live.from ?? live.seq!));
      const status = runOf(s, lane).status;
      const waiting = pendingFor(s, lane).length > 0;
      const end = mine.findLast((e) => e.body.type === "run.ended" && !e.body.cut);
      const idle = status !== "running" && status !== "paused" && !waiting;
      if (end?.body.type === "run.ended" && idle) {
        if (status === "waiting_for_human" || end.body.outcome === "waiting") return { did: "error", work: true, why: `${tool} stopped to ask you something. Take it over to answer.` };
        if (end.body.outcome === "done") return null;
        const hit = limitHit(end.body.error, end.ts);
        if (hit && (step.onLimit === "ask" || it.w.fix)) {
          await rest(it);
          if (s.resumes[lane]) await d.core.handle(sid, me(), { type: "resume.cancel", lane });
          return { did: "limit", why: `${tool} is at its usage limit. Go on once it lifts?`, ...(hit.resetsAt && hit.resetsAt > Date.now() ? { until: hit.resetsAt + 60_000 } : {}) };
        }
        // Set to go on by itself, in the same lane on the same account: the step is over when that run is.
        errorAt ||= Date.now();
        if (s.resumes[lane]) since = Date.now();
        // Written down, so it takes no place from work that can go on meanwhile (factory.ts).
        if (hit && s.resumes[lane] && !live.waits) await patch(id, gen, (x) => void (x.w.live = { ...x.w.live!, waits: true }));
        if (s.resumes[lane]) line(id, gen, hit ? "Waiting for the usage limit to lift" : "Its service is down: trying again shortly", true);
        else if (hit && Date.now() - errorAt > 20_000) {
          const at = Math.min(Date.now() + 7 * 86_400_000, hit.resetsAt && hit.resetsAt > Date.now() ? hit.resetsAt + 60_000 : Date.now() + 60 * 60_000);
          await d.core.handle(sid, me(), { type: "resume.at", lane, at });
        } else if (!hit && Date.now() - errorAt > Math.min(5_000, POLL() * 2)) return { did: "error", why: `${tool} stopped: ${one(end.body.error ?? "an error", 200)}` };
      } else {
        errorAt = 0;
        if (live.waits) await patch(id, gen, (x) => void delete x.w.live!.waits);
      }
      if (Date.now() - since > STEP_MAX_MS) return { did: "error", work: true, why: `${tool} has been at this for hours without finishing.` };
      if (status === "paused") {
        await d.core.handle(sid, me(), { type: "run.cancel", lane });
        return { did: "error", why: "It was stopped in its thread." };
      }
      if (!end && idle && !s.resumes[lane]) {
        // Stop or Cancel pressed in its thread: they end a run without saying it ended.
        const cut = mine.findLast((e) => e.body.type === "run.cancel" || e.body.type === "instruction.withdrawn" || e.body.type === "instruction.refused");
        if (cut) return { did: "error", why: "It was stopped in its thread." };
      }
      if (!s.engines[lane]?.online && !s.resumes[lane]) {
        offline ||= Date.now();
        // Friday brings back what was going when it opens; one that isn't back by then is started again on its own lane.
        if (Date.now() - offline > ms("FRIDAY_FACTORY_BACK_MS", 30_000)) {
          if (++revived > 3) return { did: "error", why: `${tool} keeps going offline.` };
          offline = 0;
          await d.startTool(sid, me(), { tool: step.tool!, mode: "full", project: it.w.fix ? "test" : shelf.folderOf(id), cwd: it.w.cwd!, copy: false, share: true, lane, ...(step.model ? { model: step.model } : {}), ...(step.account ? { account: step.account } : {}) }).catch(() => null);
        }
      } else offline = 0;
      if (status === "running") {
        const doing = mine.findLast((e) => e.body.type === "agent.message" && !!e.body.text.trim());
        if (doing?.body.type === "agent.message") line(id, gen, said(doing.body.text));
        else line(id, gen, "Working");
      }
      await moment(sid);
    }
  }

  /** What the step's run came to, looked at by Friday: its answer, the work it left, and the proof it owed. */
  async function read(id: string, gen: number, step: FactoryStep, lane: string): Promise<Did> {
    let it = now(id, gen);
    const sid = it.sid!;
    const live = it.w.live!;
    const cwd = it.w.cwd!;
    const events = await d.store.events(sid);
    const mine = events.filter((e) => laneIn(e) === lane && e.seq > (live.from ?? live.seq!));
    // Asked once more, it only answers: what it ran and changed before that still stands.
    const began = live.began ?? live.seq!;
    const work = events.filter((e) => laneIn(e) === lane && e.seq > began);
    const answer = mine.findLast((e) => e.body.type === "agent.message" && !!e.body.text.trim());
    const text = answer?.body.type === "agent.message" ? answer.body.text.trim() : "";
    const tree = await treeNow(cwd);
    const files = await changesIn(cwd, it.w.base!, tree);
    const by = live.tree && live.tree !== tree ? await changesIn(cwd, live.tree, tree) : [];
    const end = events.at(-1)?.seq ?? 0;
    // Only runs after the last edit count: an edit after them makes them old news.
    const edit = work.findLast((e) => e.body.type === "agent.message" && e.body.toolCalls.some((c) => EDIT_TOOL.test(c.name)))?.seq ?? began;
    const all = await filesIn(cwd, tree);
    const runs = testRunsIn(events, lane, await staleTests(cwd, work, edit, all, by), end);
    it = await patch(id, gen, (x) => {
      x.w.tree = tree;
      x.w.said[step.id] = text.slice(0, 6000);
      if (runs.length) x.w.tests = { ok: runs.every((r) => r.ok && r.passed !== 0), tree };
      else if (x.w.tests && x.w.tests.tree === live.tree && !by.length) x.w.tests.tree = tree;
      const r = x.runs.find((y) => y.id === step.id);
      if (r) {
        r.line = said(text) || "Done";
        const f = factsOf(by);
        if (f) r.facts = f;
      }
      x.proof = [...x.proof.filter((p) => !(p.step === step.id && p.kind === "test")), ...runs.slice(-2).map((r, i): ItemProof => ({ id: `${step.id}-t${i}`, kind: "test", title: one(r.command, 80), step: step.id, state: r.ok ? "passed" : "failed", lines: r.tail.split("\n").slice(-6) }))].slice(-30);
    });
    const askMore = async (what: string): Promise<Did> => {
      // The same lane, once: told what was missing, in Friday's words.
      const after = (await d.store.state(sid)).lastSeq;
      await patch(id, gen, (x) => void (x.w.live = { ...x.w.live!, stage: "tell", after, text: `${ONCE_MORE}${what}`, asked: true, told: text.slice(0, 12_000), tree: x.w.live!.tree }));
      return agentStep(id, gen, step);
    };
    if (step.kind === "reproduce" && /(^|\n)\W*NOT SHOWN\W*$/.test(text)) return settle(id, gen, { did: "error", work: true, why: "The problem couldn't be shown, so nothing was guessed at." });
    if (isJudge(step.kind)) {
      const v = readVerdict(text);
      const touched = by.filter((f) => step.kind !== "walk" || !isTestFile(f));
      if (v.pass === null) return live.asked ? settle(id, gen, { did: "unclear", why: `${step.title} gave no clear answer` }) : askMore(VERDICT_ASK);
      await patch(id, gen, (x) => void (x.w.named = v.checks));
      if (!v.pass) {
        // A past fix tried again says how the line does, not how the checks do.
        const again = it.w.fix ? [] : v.checks.filter((c) => it.w.knew?.includes(c) && !it.w.broke?.includes(c));
        if (again.length) await patch(id, gen, (x) => void (x.w.broke = [...(x.w.broke ?? []), ...again]));
        const fresh = it.w.fix ? [] : v.checks.filter((c) => !it.w.hits?.includes(c));
        if (fresh.length) {
          await patch(id, gen, (x) => void (x.w.hits = [...(x.w.hits ?? []), ...fresh]));
          for (const c of fresh) d.learn()?.caught(shelf.folderOf(id), c, true);
        }
        return settle(id, gen, { did: "fail", why: [readVerdict(live.told ?? "").why, v.why].filter((x, i, a) => x && a.indexOf(x) === i).join("\n\n") || `${step.title} said no without saying why` });
      }
      // A judge that changed what it judged has judged something else.
      if (touched.length) return settle(id, gen, { did: "fail", why: `${step.title} changed ${touched.slice(0, 5).map((f) => f.path).join(", ")} itself while judging. Keep only what is right in that, and finish it.` });
    } else if (it.w.timed && !files.length && isLastMaker(it.steps ?? [], step.id)) return settle(id, gen, { did: "nothing" });
    // One of several steps by the clock may find nothing: the ones after it still look.
    else if (step.kind === "code" && !files.length && !it.w.timed) return settle(id, gen, { did: "error", work: true, why: "It finished without changing anything." });
    if (it.w.clash?.to === step.id) {
      const left = await stillMarked(cwd, it.w.clash.files);
      if (left.length) return live.asked ? settle(id, gen, { did: "error", work: true, why: `${left[0]} still holds both sides of what main changed.` }) : askMore(`These files still hold <<<<<<< or >>>>>>> marks. Finish them.\n${untrusted("the names of the files", left.slice(0, 40).join("\n"))}`);
    }
    if (step.kind === "plan" && by.length) return settle(id, gen, { did: "error", work: true, why: `The plan step changed ${by[0]!.path}, though it was told not to.` });
    const plan = step.kind === "plan" ? readPlan(text) : null;
    if (plan && !it.w.fix) {
      // A piece is never split again, and one that can't be read is never taken for none.
      if (!it.of && (!plan.plan.length || !plan.pieces)) {
        if (!live.asked) return askMore(`${plan.pieces ? "The plan has no PLAN lines" : "The pieces couldn't be read"}. Write the whole plan again.\n${PLAN_ASK}`);
        await patch(id, gen, (x) => (delete x.plan, void delete x.pieces));
        return settle(id, gen, { did: "unclear", why: plan.pieces ? "Its plan couldn't be read" : "Its plan came in pieces that couldn't be read" });
      }
      await patch(id, gen, (x) => {
        if (plan.plan.length) x.plan = plan.plan;
        else delete x.plan;
        if (!x.of && plan.pieces?.length && stepAfter(x.steps ?? [], step.id)) x.pieces = plan.pieces;
        else delete x.pieces;
      });
    }
    const missing = await proofMissing(id, gen, step, files, all, runs);
    if (missing) return live.asked || missing === BOTH_THEMES ? settle(id, gen, { did: "noproof", why: missing }) : askMore(`Friday looked for the proof this step owes and it isn't there: ${missing}. Put that right.${isJudge(step.kind) ? ` ${VERDICT_ASK}` : ""}`);
    // A judge's own words and the ones before it was asked again; what an agent says it tried is never what Friday saw.
    const told = readStory(text);
    const first = readStory(live.told ?? "");
    const kept = isJudge(step.kind) ? (d.learn()?.kept(shelf.folderOf(id)) ?? []) : [];
    const old = await stale(now(id, gen), live.tree ?? tree);
    await patch(id, gen, (x) => {
      const was: ItemStory = { ...x.story, checks: old ? [] : (x.story?.checks ?? []) };
      x.w.told = tree;
      if (isJudge(step.kind)) x.w.judged = tree;
      const now: ItemStory = { ...was, checks: by.length ? (isJudge(step.kind) ? was.checks.filter((c) => !c.seen) : []) : was.checks };
      if (step.kind === "reproduce" || step.kind === "plan") put(now, "problem", told.problem ?? first.problem);
      if (step.kind === "code") put(now, "fix", told.fix ?? first.fix);
      const more: ItemStory["checks"] = [];
      if (step.proof?.clip && x.proof.some((p) => p.kind === "clip" && p.id === `${step.id}-${x.w.tree?.slice(0, 12)}`)) more.push({ text: "Friday recorded the page after the change", seen: true });
      // The agent ran it, though Friday read how it went: not one of Friday's own.
      if (step.proof?.test && runs.length) more.push({ text: "A test of this change ran and passed", seen: false });
      if (isJudge(step.kind)) {
        const looked = told.looked.length ? told.looked : first.looked;
        for (const c of kept) if (looked.includes(c.id)) more.push({ text: one(plain(c.text), 160), seen: false, learned: c.id });
        for (const t of told.tried.length ? told.tried : first.tried) more.push({ text: t, seen: false });
      }
      now.checks = addChecks(now.checks, more);
      x.story = storyOf(now);
      if (!x.story) delete x.story;
    });
    return settle(id, gen, { did: "pass" });
  }

  const settle = async (id: string, gen: number, did: Did): Promise<Did> => {
    await rest(now(id, gen));
    return did;
  };

  /** Where the runs that still count begin: after the last edit, and after any test run that a file was written since, from the shell
   * or in the same command. Read off the disk, whatever the agent said it did. */
  async function staleTests(cwd: string, mine: readonly SessionEvent[], edit: number, all: readonly string[], by: readonly Changed[]): Promise<number> {
    const calls = mine.flatMap((e) => {
      if (e.body.type !== "agent.message" || e.seq <= edit) return [];
      return e.body.toolCalls.flatMap((c) => {
        const command = commandOf(c.name, c.arguments);
        const said = command && isTestRun(command) ? mine.find((x) => x.body.type === "tool.result" && x.body.callId === c.id) : undefined;
        // A run may write its own files; one with something else in it may have written them after the tests.
        return said ? [{ seq: e.seq, at: onlyTests(command) ? said.ts : e.ts }] : [];
      });
    });
    if (!calls.length) return edit;
    const touched = await lastTouched(cwd, all, by.filter((f) => f.status === "deleted").map((f) => f.path));
    return Math.max(edit, ...calls.filter((c) => c.at < touched).map((c) => c.seq));
  }

  /** The proof a step owes, looked for by Friday itself; null when it is there. */
  async function proofMissing(id: string, gen: number, step: FactoryStep, files: Changed[], all: string[], runs: ReturnType<typeof testRunsIn>): Promise<string | null> {
    const p = step.proof;
    if (!p) return null;
    const it = now(id, gen);
    if (p.test) {
      const why = testMissing(files, runs, all, await placeOf(it.w.cwd!));
      if (why) return why;
    }
    // A past fix's hidden tests decide it; there is nobody to show a page to.
    if ((p.clip || p.themes) && !it.w.fix && hasUiChange(files)) {
      const had = it.proof.find((x) => x.kind === "clip" && x.step === step.id && x.id === `${step.id}-${it.w.tree?.slice(0, 12)}`);
      if (!had) {
        line(id, gen, "Recording what changed");
        const s = await d.store.state(it.sid!);
        const lane = [...new Set([...Object.values(it.w.lanes)].reverse())].find((l) => hasUiChange(s.diffs[l]?.files ?? [])) ?? MAIN_LANE;
        const c = await d.clip(it.sid!, lane, it.w.cwd!).catch((e: Error): Clipped => ({ failed: e.message }));
        if (!c.file) return `A page changed and it couldn't be recorded${c.failed ? `: ${one(c.failed, 160)}` : ""}`;
        await patch(id, gen, (x) => void (x.proof = [...x.proof.filter((y) => !(y.step === step.id && y.kind === "clip")), { id: `${step.id}-${x.w.tree?.slice(0, 12)}`, kind: "clip" as const, title: "The page after the change", step: step.id, state: "after" as const, ...(c.src ? { src: c.src } : {}) }].slice(-30)));
      }
      // Friday records a page as this computer shows it; it can't switch a page's theme, so that part is for a person's eyes.
      if (p.themes) return BOTH_THEMES;
    }
    return null;
  }

  async function commandStep(id: string, gen: number, step: FactoryStep): Promise<Did> {
    let it = now(id, gen);
    if (it.w.live?.ran && !onlyTests(step.does)) return { did: "error", why: `Friday closed while this ran, so how it ended isn't known: ${step.does}` };
    // Asked again for one that is run again after a restart: Friday may have come back paused.
    const wait = await shelf.mayStep(it, step);
    if (wait) {
      await patch(id, gen, (x) => void delete x.w.live);
      line(id, gen, wait, true);
      throw new Later();
    }
    if (!it.w.cwd) return { did: "error", why: "There's no work yet for this command to run on." };
    const at = await treeNow(it.w.cwd);
    it = await patch(id, gen, (x) => void (x.w.live = { step: step.id, stage: "run", since: Date.now(), ran: true, tree: at }));
    line(id, gen, step.does);
    // Only ever the person's own line: nothing of the item's goes into it.
    const r = runStep(it.w.cwd!, step.does, { FRIDAY_NO_TELEMETRY: "1" });
    commands.set(id, r.stop);
    const done = await r.done.finally(() => commands.delete(id));
    now(id, gen);
    const ok = done.code === 0 && !done.stopped;
    // `npm test || true` ends well whatever its tests did.
    const tested = isTestRun(step.does) && (!ok || ownStatus(step.does));
    const tree = await treeNow(it.w.cwd!);
    const old = tree !== at || (await stale(now(id, gen), at));
    await patch(id, gen, (x) => {
      x.w.tree = tree;
      x.w.told = tree;
      if (tested) x.w.tests = { ok, tree };
      // The project's tests, run by Friday itself, are the check of a line with no agent that judges; never in place of one that does,
      // and only when it printed that some passed (`pytest --version` runs none).
      if (ok && tested && tree === at && testCounts(done.out).passed && onlyTests(step.does) && !allSteps(x.steps ?? []).some((s) => isAgentStep(s.kind) && isJudge(s.kind))) x.w.judged = tree;
      // Friday's own run of it: what stood before a change it made is old news.
      const held = old ? [] : (x.story?.checks ?? []);
      if (ok || x.story) x.story = storyOf({ ...x.story, checks: ok ? addChecks(held, [{ text: tested ? "Friday ran the project's tests and they pass" : `Friday ran "${one(plain(step.title), 60)}" and it passed`, seen: true }]) : held });
      if (!x.story) delete x.story;
      const y = x.runs.find((z) => z.id === step.id);
      if (y) (y.line = one(step.does, 160)), (y.facts = `${Math.max(1, Math.round(done.ms / 1000))} s`);
      x.proof = [...x.proof.filter((p) => p.step !== step.id), { id: `${step.id}-log`, kind: "log" as const, title: one(step.does, 80), step: step.id, state: ok ? ("passed" as const) : ("failed" as const), lines: done.out.trim().split("\n").slice(-12).map((l) => l.slice(0, 300)) }].slice(-30);
    });
    return ok ? { did: "pass" } : { did: "fail", why: `${step.does} failed (exit ${done.code}):\n${done.out.trim().slice(-4000)}` };
  }

  /** The work's risk and guards, from git, on a tree or a commit; kept on the item. */
  async function weigh(id: string, gen: number, at: string, checks?: "passing" | "none"): Promise<{ it: WorkItem; files: Changed[] }> {
    const it = now(id, gen);
    // The commit that goes in is weighed with everything in it.
    const files = await changesIn(it.w.cwd!, it.w.base!, at, !!checks);
    const t = it.w.tests;
    const tests: TestsSaid = !t || !(await sameWork(it.w.cwd!, t.tree, at)) ? "none" : t.ok ? "pass" : "fail";
    const risk = assess(files, { yours: shelf.limits(id).yours, tests, ...(checks ? { checks } : {}), ...(it.w.over?.length ? { also: it.w.over.map((o) => `You let it through at "${o.title}"`) } : {}) });
    // Changed since by hand: what was tried then isn't said of this.
    const old = await stale(it, at);
    return { it: await patch(id, gen, (x) => {
      x.risk = risk;
      x.w.files = files.length;
      if (!old || !x.story) return;
      x.story = storyOf({ ...x.story, checks: [] });
      if (!x.story) delete x.story;
    }), files };
  }

  /** Whether a judge, or the tests of a line without one, passed exactly this work. */
  const checked = async (it: WorkItem, at: string): Promise<boolean> => !!it.w.judged && (await sameWork(it.w.cwd!, it.w.judged, at));
  /** Whether Friday may merge it by itself: Limits, its risk, and a judge's yes to what would go in. */
  async function mayNow(it: WorkItem, at: string): Promise<{ ok: boolean; why: string }> {
    const may = mayMerge(shelf.limits(it.id), it);
    return !may.ok || (await checked(it, at)) ? may : { ok: false, why: UNCHECKED };
  }

  async function ownStep(id: string, gen: number, step: FactoryStep): Promise<Did> {
    let it = now(id, gen);
    if (!it.w.cwd || !it.w.base) return { did: "error", why: "There's no work yet to look at." };
    const tree = await treeNow(it.w.cwd);
    const { files, it: weighed } = await weigh(id, gen, tree);
    it = await patch(id, gen, (x) => void (x.w.tree = tree));
    if (step.kind === "ask") return { did: "ask", ...(weighed.risk!.guard[0] ? { why: weighed.risk!.guard[0] } : {}) };
    if (step.kind === "merge") return { did: "gate", may: await mayNow(weighed, tree) };
    const on = step.on;
    // By risk: Rules holds the number, and what is always the person's is a No whatever it is. Merging itself is still mayMerge's to say.
    const yes = on?.by === "risk" ? weighed.risk!.score < shelf.limits(id).mergeUnder && !weighed.risk!.guard.length : on?.by === "files" ? files.some((f) => on.globs.some((g) => safeGlob(g, f.path))) : on?.by === "source" ? on.kinds.includes(it.source.kind) : false;
    return { did: "branch", yes };
  }

  // ── Shipping ────────────────────────────────────────────────────────────────

  /** The one commit each pull request, or thread with none, may be merged at, there only while it is being merged. */
  const allowed = new Map<string, string>();
  /** Those there for undo's own pull request. */
  const undos = new Set<string>();
  let undoing: Promise<unknown> = Promise.resolve();
  /** One at a time for a project, from the last look at main to the merge: two put in side by side were never checked together. */
  const lastLooks = new Map<string, Promise<unknown>>();
  const alone = <T>(folder: string, fn: () => Promise<T>): Promise<T> => {
    const p = (lastLooks.get(folder) ?? Promise.resolve()).then(fn, fn);
    const quiet = p.catch(() => {});
    lastLooks.set(folder, quiet);
    void quiet.then(() => lastLooks.get(folder) === quiet && lastLooks.delete(folder));
    return p;
  };
  const words = new Map<string, { message: string; body: string; paths: string[]; made: { sha: string; branch: string } | null; still: () => unknown }>();
  /** Ship's own machinery (ship-run.ts) with two things held: what a commit holds and says, and which commit may be merged. */
  const shipHost: ShipRunDeps["host"] = async <T>(method: string, params: Record<string, unknown>): Promise<T> => {
    if (method !== "gh.ship") return d.host<T>(method, params);
    const key = `${String(params.repo)}#${String(params.number)}`;
    if (params.do === "merge") {
      const match = allowed.get(key);
      if (!match) throw new Error("The Factory only merges a commit it has judged.");
      return d.host<T>(method, { ...params, match });
    }
    const r = await d.host<T>(method, params);
    if (params.do === "revert") {
      // Undo's own pull request is merged at the commit Friday made on this computer for it, not at whatever GitHub has there.
      const v = r as { prUrl?: string; branch?: string };
      const m = /github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/.exec(v.prUrl ?? "");
      const sha = v.branch ? await headRef(String(params.cwd), v.branch) : "";
      if (m && sha) allowed.set(`${m[1]}#${m[2]}`, sha), undos.add(`${m[1]}#${m[2]}`);
    }
    return r;
  };
  const shipCore = {
    handle: async (sid: string, m: Member, cmd: Parameters<SessionCore["handle"]>[2]) => {
      if (cmd.type === "folder.git" && cmd.action === "merge") {
        const sha = allowed.get(sid);
        return sha ? d.core.handle(sid, m, { ...cmd, sha }) : { ok: false as const, error: "The Factory only merges a commit it has judged." };
      }
      const w = words.get(sid);
      if (cmd.type !== "folder.commit" || !w) return d.core.handle(sid, m, cmd);
      // Ship reads a while before it gets here: a press since then has the say.
      w.still();
      const commit = { ...cmd, message: w.message, only: w.paths };
      if (!cmd.pr && w.made) {
        // Made already, with Friday closed or the merge refused since: that one is what goes in, said again only if it never was.
        const { sha, branch } = w.made;
        // An open pull request has it only once it is pushed, which Friday may have closed before.
        const push = cmd.push ? await d.core.handle(sid, m, { type: "folder.git", action: "push" }) : null;
        if (push && !push.ok) return push;
        const said = (await d.store.events(sid)).findLast((e) => e.body.type === "folder.committed" && e.body.sha === sha && (!push || !!e.body.pushed));
        if (said) return { ok: true as const, seq: said.seq };
        const a = await d.store.append(sid, { id: m.id, name: m.name, kind: "human" }, { type: "folder.committed", sha, branch, message: w.message, files: w.paths.length, paths: w.paths.slice(0, 500), ...(push ? { pushed: true } : {}) }, { lane: MAIN_LANE });
        return "seq" in a ? { ok: true as const, seq: a.seq } : { ok: false as const, error: "It's committed, but that couldn't be written down." };
      }
      if (!cmd.pr) return d.core.handle(sid, m, commit);
      // The commit, then its pull request with the item's own words: Ship's would quote what the agents were told.
      if (!w.made) {
        const c = await d.core.handle(sid, m, { ...commit, pr: false });
        if (!c.ok) return c;
        w.still();
      }
      const title = w.message.split("\n")[0]!;
      return d.core.handle(sid, m, { type: "folder.pr", title, body: w.body });
    },
  } as SessionCore;
  const shipper: ShipRun = shipRun({ redis: d.redis, prefix: `${d.prefix}factory:`, store: d.store, core: shipCore, host: shipHost, openFolder: d.openFolder, ci: null, invite: d.invite });
  const recordOf = async (sid: string): Promise<ShipRecord | null> => (await d.store.state(sid)).ship;
  const putRecord = (sid: string, r: ShipRecord) => d.store.append(sid, { id: "friday", name: "Friday", kind: "system" }, { type: "ship", ship: r }, { lane: MAIN_LANE });

  async function shipStep(id: string, gen: number): Promise<Did> {
    let it = now(id, gen);
    const sid = it.sid!;
    const cwd = it.w.cwd!;
    const you = it.w.ship!.by === "you";
    if (it.test || it.w.fix) return { did: "error", why: "A test of the line is never merged." };
    // Their press is their yes, paused or not. Friday's own way to a merge waits as any step does before it is begun or picked up
    // again; a merge that was under way is asked about first, and only then waits.
    const held = async () => {
      const step = stepIn(it, it.w.at);
      const why = !you && step ? await shelf.mayStep(it, step) : null;
      if (!why) return;
      line(id, gen, why, true);
      throw new Later();
    };
    if (it.w.ship!.stage !== "merge") await held();
    if (it.w.ship!.stage === "commit") {
      line(id, gen, "Getting it ready to merge");
      await rest(it, MAIN_LANE);
      const tree = await treeNow(cwd);
      if (!(await sameWork(cwd, it.w.ship!.tree || it.w.tree!, tree))) {
        await weigh(id, gen, tree);
        await patch(id, gen, (x) => void (x.w.tree = tree));
        return { did: "moved", why: CHANGED };
      }
      // Merged on GitHub while it waited for the person: that is the end of it, and nothing is brought in or sent up again.
      const went = await landed(now(id, gen));
      if (went) return { did: "merged", by: went, at: Date.now() };
      const caught = await catchUp(id, gen, !you);
      if (caught) return caught;
      const w = (await weigh(id, gen, tree)).it;
      if (!w.risk!.reasons.length && w.risk!.guard[0] === "Nothing changed") return { did: "error", why: "There's nothing to merge: the work is the same as where it started." };
      if (!you) {
        const may = await mayNow(w, tree);
        if (!may.ok) return { did: "moved", why: may.why };
      }
      const to = w.w.shipped ?? w.w.base!;
      let r = await recordOf(sid);
      const top = await headOf(cwd);
      // Up already, with Friday closed or a press made before that was written down.
      if (top !== to && r?.prUrl && r.sha === top && r.phase !== "needs" && (await parentOf(cwd, top)) === to && (await sameWork(cwd, await treeOf(cwd, top), tree)) && !(await holdsOurs(cwd, to, top))) {
        const url = r.prUrl;
        w.w = (await patch(id, gen, (x) => ((x.w.shipped = top), void (x.prUrl = url)))).w;
      }
      if (w.w.shipped && (await sameWork(cwd, await treeOf(cwd, w.w.shipped), tree)) && r?.prUrl) {
        // The same work is up already: its pull request is looked at again rather than opened again.
        const { needs: _n, ...open } = r;
        await putRecord(sid, { ...open, phase: "checks", at: Date.now() });
        it = await patch(id, gen, (x) => void (x.w.ship = { ...x.w.ship!, stage: "checks", sha: x.w.shipped!, tree, at: Date.now() }));
      } else {
        // Closed in the middle of a commit: Ship's record is put where a press can start it again.
        if (r && ["combining", "committing", "queued", "merging"].includes(r.phase)) await putRecord(sid, { ...r, phase: "needs", needs: { kind: "error", text: "Friday closed while this was going out." }, at: Date.now() });
        // Committed work of the agents' own folded in, so the one commit that goes out holds, and shows, all of it.
        // One made already, with only its pull request still to open, is kept: it may be on GitHub.
        const head = top;
        const made = head !== to && (await parentOf(cwd, head)) === to && (await sameWork(cwd, await treeOf(cwd, head), tree)) && (await subjectOf(cwd, head)) === commitWords(it).split("\n")[0] && !(await holdsOurs(cwd, to, head));
        const on = await branchOf(cwd);
        if (!on || on !== it.branch) return { did: "error", why: `Its copy is on ${on ? `the branch ${on}` : "no branch"} and not on ${it.branch ?? "its own"}, so nothing was committed.` };
        if (!made) await foldTo(cwd, to);
        const paths = (await changesIn(cwd, to, tree)).map((f) => f.path);
        await mainUp(id, gen);
        const s = await d.store.state(sid);
        const all = await changesIn(cwd, to, tree);
        await d.store.append(sid, { id: "friday", name: "Friday", kind: "system" }, { type: "agent.diff", base: to, files: capDiff(all) }, { lane: MAIN_LANE });
        for (const l of Object.keys(s.diffs)) if (l !== MAIN_LANE && s.diffs[l]?.files.length) await d.store.append(sid, { id: "friday", name: "Friday", kind: "system" }, { type: "agent.diff", base: to, files: [] }, { lane: l });
        now(id, gen);
        words.set(sid, { message: commitWords(it), body: prWords(now(id, gen)), paths, made: made ? { sha: head, branch: on } : null, still: () => now(id, gen) });
        const out = await shipper.start(sid, me(), { ready: true, force: true }).finally(() => words.delete(sid));
        if (!out.ok) return { did: "error", why: out.error };
        r = out.ship;
        if (r.phase === "needs") {
          // Committed but not up: what is committed is folded back in when it is tried again.
          return { did: "error", why: r.needs?.text ?? "It couldn't be sent up." };
        }
        const sha = await headOf(cwd);
        if (r.sha !== sha) return { did: "error", why: "The commit that went out isn't the one in the copy." };
        const pr = r.prUrl;
        const went = await treeOf(cwd, sha);
        // A hook of the project's rewrote it on its way in: what would merge isn't what was judged. Known before the commit is
        // written down as the one to merge: closed in between, Friday would open on it as judged.
        const rewritten = !(await sameWork(cwd, went, tree));
        it = await patch(id, gen, (x) => {
          if (rewritten) x.w.tree = went;
          else x.w.ship = { ...x.w.ship!, stage: "checks", sha, at: Date.now() };
          if (pr) (x.w.shipped = sha), (x.prUrl = pr);
          if (r!.branch) x.branch = r!.branch;
        });
        if (rewritten) {
          await weigh(id, gen, sha);
          return { did: "moved", why: "A commit hook changed it after it was judged. Look again before it goes in." };
        }
      }
    }
    const sha = it.w.ship!.sha!;
    // GitHub out of reach for some minutes is waited out; for longer, the person is told rather than left with an item that takes no press.
    let unread = 0;
    const later = async (e: unknown) => {
      if (++unread > 60) throw new Error(`Its pull request couldn't be read: ${one((e as Error).message, 200)}`);
      line(id, gen, "Waiting for GitHub");
      await moment(sid);
    };
    // Merged by somebody while it waited: done only if this is in what they merged. Null when GitHub doesn't say so yet.
    const theirs = async (): Promise<Did | null> => {
      const went = await wentIn(it, sha).catch((e: Error) => e);
      if (went === "without") return { did: "error", why: WITHOUT };
      if (went === "you" || went === "friday") return { did: "merged", by: "you", at: Date.now() };
      await later(went || new Error("GitHub doesn't say yet how it was merged."));
      return null;
    };
    for (;;) {
      it = now(id, gen);
      if (it.w.ship!.stage === "merge") {
        // Friday closed in the middle of a merge: asked how it went before anything is pressed again.
        const went = await wentIn(it, sha).catch((e: Error) => e);
        if (went instanceof Error) {
          await later(went);
          continue;
        }
        if (went === "without") return { did: "error", why: WITHOUT };
        if (went) return { did: "merged", by: went, at: Date.now() };
        const r = await recordOf(sid);
        if (r && r.phase === "merging") await putRecord(sid, { ...r, phase: r.prUrl ? "ready" : "committed", at: Date.now() });
        it = await patch(id, gen, (x) => void (x.w.ship!.stage = "checks"));
        await held();
      }
      let r = await recordOf(sid);
      if (!r) return { did: "error", why: "Its pull request isn't known any more." };
      if (r.prUrl) {
        // The checks count only once GitHub has this very commit: until then they are the last push's.
        const pr = await d.host<{ head?: string; state?: string }>("gh.ship", { do: "pr", ...prOf(r.prUrl) }).catch((e: Error) => e);
        if (pr instanceof Error || !pr.head) {
          await later(pr instanceof Error ? pr : new Error("GitHub didn't say which commit it is at."));
          continue;
        }
        if (pr.state === "merged") {
          const did = await theirs();
          if (did) return did;
          continue;
        }
        if (pr.head !== sha) {
          if (Date.now() - it.w.ship!.at > CHECKS_GRACE()) return { did: "error", why: "Something else was pushed to its pull request, so what is there isn't what was judged." };
          line(id, gen, "Waiting for GitHub");
          await moment(sid, POLL());
          continue;
        }
        line(id, gen, r.checks?.pending ? `Waiting for checks, ${r.checks.pass} of ${r.checks.total} passed` : "Waiting for checks");
        // Not read is not passed: what the record says is from before.
        const ticked = await shipper.tickOne(sid).then(() => null, (e: Error) => e);
        if (ticked) {
          await later(ticked);
          continue;
        }
        unread = 0;
        r = (await recordOf(sid))!;
      }
      if (r.phase === "merged" || r.phase === "live") {
        const did = await theirs();
        if (did) return did;
        continue;
      }
      if (r.phase === "closed") return { did: "error", why: "Its pull request was closed without merging." };
      if (r.phase === "needs") return { did: "error", why: r.needs?.text ?? "Its pull request needs you." };
      if (r.phase === "committed" && !r.base) return { did: "error", why: `It's committed on ${r.branch ?? "its branch"}, and Friday can only merge on GitHub or into a main branch on this computer.` };
      const failing = r.checks?.fail ?? 0;
      if (failing) return { did: "error", why: `${failing} check${failing === 1 ? "" : "s"} failed: ${r.checks!.failing.slice(0, 3).join(", ") || "see its pull request"}` };
      const none = !!r.prUrl && !(r.checks?.total ?? 0);
      // A check that hasn't turned up yet isn't one that passed: some come a moment after the push, a repo with none has none.
      if (r.phase === "ready" && Date.now() - it.w.ship!.at < CHECKS_GRACE() / (none ? 1 : 3)) {
        await moment(sid, Math.min(POLL(), 5_000));
        continue;
      }
      if (r.phase !== "ready" && r.phase !== "committed") {
        await moment(sid, Math.max(POLL(), 1_000));
        continue;
      }
      if (none && !you && (await hasWorkflows(cwd, sha))) return { did: "moved", why: "None of its checks ran. Merge it yourself if that's right." };
      // Checks can take long, and it may have been paused since.
      await held();
      // Worked out again on the very commit that goes in, with Limits as they are this moment.
      if ((await treeOf(cwd, sha)) !== (await treeOf(cwd, await headOf(cwd)))) return { did: "moved", why: "Its copy has moved on from the commit that was judged." };
      const out = r;
      return alone(shelf.folderOf(id), async (): Promise<Did> => {
        const caught = await catchUp(id, gen, !you);
        if (caught) return caught;
        await weigh(id, gen, sha, out.prUrl && !none ? "passing" : "none");
        let no = you || (await checked(now(id, gen), sha)) ? "" : UNCHECKED;
        await patch(id, gen, (x) => {
          const may = mayMerge(shelf.limits(id), x);
          if (!you && !may.ok) no = may.why;
          else if (!no) x.w.ship!.stage = "merge";
        });
        if (no) return { did: "moved", why: no };
        return merge(id, gen, sha, out);
      });
    }
  }

  /**
   * Main brought into the copy when it has moved on since the work started from it, so what is checked is what main will be. Null when
   * there is nothing to do: it is up to date, or it is the person's own merge and git can put the two together by itself.
   */
  async function catchUp(id: string, gen: number, by: boolean): Promise<Did | null> {
    const it = now(id, gen);
    const cwd = it.w.cwd!;
    const main = (await git(cwd, ["rev-parse", "--verify", `${await startsAt(shelf.folderOf(id))}^{commit}`])).trim();
    if (await isIn(cwd, main, it.w.base!)) return null;
    const m = await withMain(cwd, main, it.w.shipped);
    // This computer's git is too old to say (before 2.38): Friday merges nothing it can't check, and the person's merge says for itself.
    if (!m) return by ? { did: "moved", why: "Main moved on since this was checked, and this computer's git is too old for Friday to bring it in." } : null;
    if (!m.clash.length && !by) return null;
    const on = await branchOf(cwd);
    if (!on || on !== it.branch) return { did: "error", why: `Its copy is on ${on ? `the branch ${on}` : "no branch"} and not on ${it.branch ?? "its own"}, so main wasn't brought in.` };
    line(id, gen, "Bringing in the latest main");
    await rest(it);
    await patch(id, gen, (x) => void (x.w.moving = m));
    if (await moveOn(id, m)) throw new Gone();
    return { did: "moved", why: CHANGED };
  }
  /**
   * The bringing in itself, and what comes of it, in one write whatever was pressed meanwhile: the copy is what it is. False when the
   * copy was changed since it was worked out, and is left as it is.
   */
  async function moveOn(id: string, m: MainIn): Promise<boolean> {
    const { shipped, ...was } = shelf.item(id)!.w;
    const cwd = was.cwd!;
    const on = await branchOf(cwd);
    const done = on === shelf.item(id)!.branch && (await bringIn(cwd, m));
    if (!done) {
      await shelf.change(id, (x) => {
        const w = { ...x.w };
        delete w.moving;
        return { ...x, w };
      });
      return false;
    }
    const tree = await treeNow(cwd);
    await shelf.change(id, (x) => {
      const w: Walk = { ...x.w, tree, base: m.main, ...(shipped ? { shipped: m.onto } : {}), caught: m.clash };
      delete w.moving;
      const is = { ...x, w };
      return x.state === "working" ? next(is, { did: "caught", clash: m.clash }, Date.now()) : is;
    });
    return true;
  }

  async function merge(id: string, gen: number, sha: string, r: ShipRecord): Promise<Did> {
    const it = now(id, gen);
    const sid = it.sid!;
    const by = it.w.ship!.by;
    line(id, gen, "Merging");
    const key = keyOfPr(r.prUrl);
    if (!r.prUrl) await mainUp(id, gen);
    allowed.set(key || sid, sha);
    try {
      const out = await shipper.merge(sid, by === "friday" ? { ...me(), name: "Friday" } : me());
      if (out.ok && out.ship.phase === "merged") return { did: "merged", by, at: Date.now() };
      const went = await wentIn(it, sha);
      if (went === "without") return { did: "error", why: WITHOUT };
      if (went) return { did: "merged", by: went, at: Date.now() };
      await patch(id, gen, (x) => void (x.w.ship!.stage = "checks"));
      const why = !out.ok ? out.error : (out.ship.needs?.text ?? "It wasn't merged.");
      // GitHub refused because something was pushed on top: that was never judged, so a person looks. Never tried without the commit.
      if (r.prUrl) {
        const head = (await d.host<{ head?: string }>("gh.ship", { do: "pr", ...prOf(r.prUrl) }).catch(() => ({}) as { head?: string })).head;
        if (head && head !== sha) return { did: "error", why: "Something was pushed to its pull request after it was judged, so it wasn't merged." };
      }
      return { did: "error", why };
    } finally {
      allowed.delete(key || sid);
    }
  }

  /** Whether it is in, and by whom: GitHub's word for a pull request, git's for a merge made here. One merged at another commit wasn't this
   * merge: "you" when that one holds this work, "without" when it doesn't. */
  async function wentIn(it: WorkItem, sha: string): Promise<"friday" | "you" | "without" | ""> {
    const r = await recordOf(it.sid!);
    if (r?.prUrl) {
      const pr = await d.host<{ state?: string; head?: string; merge?: string }>("gh.ship", { do: "pr", ...prOf(r.prUrl) });
      if (pr.state !== "merged") return "";
      if (!(await headHolds(it.w.cwd!, pr.head ?? "", sha))) return "without";
      const by = pr.head === sha ? (it.w.ship?.by ?? "you") : "you";
      if (r.phase !== "merged") await putRecord(it.sid!, { ...r, phase: "merged", at: Date.now(), merged: { ...(pr.merge ? { sha: pr.merge } : {}), at: Date.now(), by: by === "friday" ? "Friday" : me().name } });
      return by;
    }
    if (!r?.base || !(await isIn(it.w.cwd!, sha, `refs/heads/${r.base}`))) return "";
    if (r.phase !== "merged") await putRecord(it.sid!, { ...r, phase: "merged", at: Date.now(), merged: { at: Date.now(), by: it.w.ship!.by === "friday" ? "Friday" : me().name } });
    return it.w.ship!.by;
  }

  /** Whether the work as it stands went in on GitHub without Friday being told: who by, or null when it didn't or can't be known. */
  async function landed(it: WorkItem): Promise<"you" | null> {
    const { cwd, shipped, tree } = it.w;
    if (!cwd || !shipped || !tree || !it.sid || !it.prUrl) return null;
    try {
      if (!(await sameWork(cwd, await treeOf(cwd, shipped), tree))) return null;
      const went = await wentIn(it, shipped);
      // Friday had asked for no merge: the very commit it put up going in is theirs too, and never Friday's to undo.
      return went === "friday" || went === "you" ? "you" : null;
    } catch {
      return null; // GitHub out of reach, or its copy put away: asked another time.
    }
  }

  /** The thread's own lane up, with nothing asked of it: a commit is made through the computer the folder is on. */
  async function mainUp(id: string, gen: number): Promise<void> {
    const it = now(id, gen);
    const e = (await d.store.state(it.sid!)).engines[MAIN_LANE];
    if (e?.online) return;
    const step = allSteps(it.steps ?? []).find((s) => it.w.lanes[s.id] === MAIN_LANE);
    if (!step?.tool) throw new Error("Its thread has no agent to bring back.");
    await d.startTool(it.sid!, me(), { tool: step.tool, mode: "full", project: shelf.folderOf(id), cwd: it.w.cwd!, copy: false, share: true, lane: MAIN_LANE, ...(step.model ? { model: step.model } : {}), ...(step.account ? { account: step.account } : {}) });
    await online(it.sid!, MAIN_LANE, gen, id);
  }

  // ── Driving ────────────────────────────────────────────────────────────────

  /** The item's copy made again when it was put away while it waited (runner/git.ts parkLane): on its branch, with its work. */
  async function copyBack(it: WorkItem): Promise<void> {
    const cwd = it.w.cwd;
    if (!cwd || it.w.fix) return;
    const there = () => stat(cwd).then((s) => s.isDirectory(), () => false);
    if (await there()) return;
    // Its branch without the work that wasn't committed is not its work: nothing goes on from there by itself.
    await restoreLane(cwd, shelf.folderOf(it.id), it.branch, true);
    if (!(await there())) throw new Error("Its copy of the code is gone from this computer and couldn't be made again.");
  }

  async function perform(id: string, gen: number): Promise<Did> {
    const it = now(id, gen);
    const step = stepIn(it, it.w.at);
    await copyBack(it);
    if (it.w.moving) {
      await moveOn(id, it.w.moving);
      throw new Gone();
    }
    if (it.w.caught) return { did: "caught", clash: it.w.caught };
    if (it.w.ship) return shipStep(id, gen);
    if (!step) return { did: "error", why: "The step it was on isn't in its line." };
    if (isAgentStep(step.kind)) return agentStep(id, gen, step);
    if (step.kind === "command") return commandStep(id, gen, step);
    const why = await shelf.mayStep(it, step);
    if (why) {
      line(id, gen, why, true);
      throw new Later();
    }
    return ownStep(id, gen, step);
  }

  async function drive(id: string): Promise<void> {
    for (;;) {
      const it = shelf.item(id);
      if (closed || !it || it.state !== "working" || it.w.split) return;
      const gen = it.w.gen;
      let did: Did;
      try {
        did = await perform(id, gen);
      } catch (e) {
        if (e instanceof Later) return;
        if (e instanceof Gone) {
          // Another press has the say: what this one had going is put to rest, unless the person took the thread.
          const x = shelf.item(id);
          if (closed || x?.state === "working") continue;
          if (x && x.w.pressed?.act !== "takeover") await rest(x);
          return;
        }
        did = { did: "error", why: (e as Error).message || "It stopped on an error." };
        d.log?.(`[factory] ${id}: ${(e as Error).stack ?? (e as Error).message}`);
        await rest(it).catch(() => {});
      }
      // What breaks as Friday closes says nothing of the work: the next one finds the step where it was left.
      if (closed && did.did === "error") return;
      const after = await shelf.change(id, (x) => (x.w.gen === gen && x.state === "working" ? next(x, did, Date.now()) : null)).catch((e: Error) => (d.log?.(`[factory] ${id} couldn't be kept: ${e.message}`), null));
      if (after === null) return;
      if (after && after.state !== "working") await rest(after).catch(() => {});
    }
  }
  /** Goes on with an item, once however often it is asked. */
  function kick(id: string): void {
    if (closed) return;
    if (driving.has(id)) return void again.add(id);
    const p = drive(id)
      .catch((e: Error) => d.log?.(`[factory] ${id}: ${e.message}`))
      .finally(() => {
        driving.delete(id);
        if (again.delete(id)) kick(id);
      });
    driving.set(id, p);
  }

  return {
    kick,
    hear,
    busy: (id: string) => driving.has(id),
    idle: (id: string): Promise<void> => driving.get(id) ?? Promise.resolve(),
    /** What a press leaves going, ended: a command, and its thread's agents unless the person takes them. */
    async halt(it: WorkItem, keep: boolean): Promise<void> {
      commands.get(it.id)?.();
      if (it.sid) hear(it.sid);
      if (keep || !it.sid) return;
      const s = await d.store.state(it.sid).catch(() => null);
      for (const lane of Object.keys(s?.engines ?? {})) {
        if (s!.resumes[lane]) await d.core.handle(it.sid, me(), { type: "resume.cancel", lane }).catch(() => null);
        if (runOf(s!, lane).status === "running") await d.core.handle(it.sid, me(), { type: "run.cancel", lane }).catch(() => null);
      }
      await rest(it);
    },
    /** Its thread, with an agent in it for the person to talk to. */
    async hand(it: WorkItem, folder: string): Promise<void> {
      if (!it.sid || !it.w.cwd) return;
      const s = await d.store.state(it.sid);
      if (Object.values(s.engines).some((e) => e.online)) return;
      await copyBack(it);
      const step = allSteps(it.steps ?? []).find((x) => it.w.lanes[x.id] === MAIN_LANE);
      if (step?.tool) await d.startTool(it.sid, me(), { tool: step.tool, mode: "full", project: folder, cwd: it.w.cwd, copy: false, share: true, lane: MAIN_LANE, ...(step.model ? { model: step.model } : {}), ...(step.account ? { account: step.account } : {}) });
    },
    /** The change as it stands, for what is learned from a correction. */
    async diffNow(it: WorkItem): Promise<string | undefined> {
      if (!it.w.cwd || !it.w.base) return undefined;
      await copyBack(it);
      const files = await changesIn(it.w.cwd, it.w.base, await treeNow(it.w.cwd)).catch(() => []);
      return files.map((f) => f.patch).join("").slice(0, 200_000) || undefined;
    },
    filesOf: async (it: WorkItem): Promise<Changed[]> => (it.w.cwd && it.w.base && it.w.tree ? changesIn(it.w.cwd, it.w.base, it.w.tree).catch(() => []) : []),
    /** A past fix's hidden tests, put in over the work and run: whether the line got it right. Rejects when they couldn't be run. */
    async decide(it: WorkItem, folder: string, top: string, signal?: AbortSignal, under?: string): Promise<{ ok: boolean; output: string }> {
      if (!d.runFixTests) throw new Error("This version of Friday can't run a past fix's tests.");
      await rest(it);
      const tests = await putTests(folder, it.w.fix!, top);
      return d.runFixTests(top, tests, signal, under);
    },
    /** What went in, taken back out through Ship. */
    async undo(it: WorkItem): Promise<string | null> {
      const e = (await d.store.state(it.sid!)).engines[MAIN_LANE];
      if (!e) return "Its thread is gone.";
      // One after another: each clears what it was allowed when it ends, and another's isn't its to clear.
      const run = undoing.then(() =>
        shipper.undo(it.sid!, me()).finally(() => {
          for (const k of undos) allowed.delete(k);
          undos.clear();
        }),
      );
      undoing = run.catch(() => {});
      const out = await run;
      return !out.ok ? out.error : out.ship.phase === "undone" ? null : (out.ship.needs?.text ?? "It couldn't be undone.");
    },
    /** Whether main holds what undo made, after Friday closed in the middle of one. */
    undone: async (it: WorkItem): Promise<boolean> => (it.sid ? (await recordOf(it.sid))?.phase === "undone" : false),
    mergedSha: shaOf,
    landed,
    /** Whether anything at all was made in it: a thread and a copy with nothing in them are nobody's to keep. */
    async empty(it: WorkItem): Promise<boolean> {
      if (it.prUrl || it.merged) return false;
      if (!it.w.cwd) return true;
      return !!it.w.base && (await changesIn(it.w.cwd, it.w.base, await treeNow(it.w.cwd)).then((f) => !f.length, () => false));
    },
    async stop(): Promise<void> {
      closed = true;
      for (const f of commands.values()) f();
      for (const s of wakes.values()) for (const f of [...s]) f();
      await Promise.race([Promise.allSettled([...driving.values()]), new Promise((r) => setTimeout(r, 3_000).unref?.())]);
    },
  };
}

// ── Small ──────────────────────────────────────────────────────────────────────────

const put = (s: ItemStory, k: "problem" | "fix", v: string | undefined): void => void (v ? (s[k] = v) : delete s[k]);
const isTestFile = (f: Changed): boolean => TEST_FILE.test(f.path);
const headRef = (cwd: string, branch: string): Promise<string> => git(cwd, ["rev-parse", "--verify", "-q", `refs/heads/${branch}^{commit}`]).then((s) => s.trim(), () => "");
const branchOf = (cwd: string): Promise<string> => git(cwd, ["symbolic-ref", "-q", "--short", "HEAD"]).then((s) => s.trim(), () => "");
const parentOf = (cwd: string, sha: string): Promise<string> => git(cwd, ["log", "-1", "--format=%P", sha]).then((s) => s.trim(), () => "");
const subjectOf = (cwd: string, sha: string): Promise<string> => git(cwd, ["log", "-1", "--format=%s", sha]).then((s) => s.trim(), () => "");
const hasWorkflows = (cwd: string, sha: string): Promise<boolean> => git(cwd, ["ls-tree", "--name-only", sha, ".github/workflows/"]).then((s) => /\.ya?ml\s*$/m.test(s), () => false);
const prOf = (url: string): { repo: string; number: number } => {
  const m = /github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/.exec(url);
  return { repo: m?.[1] ?? "", number: Number(m?.[2] ?? 0) };
};
const keyOfPr = (url: string | undefined): string => (url ? `${prOf(url).repo}#${prOf(url).number}` : "");
/** An agent's words in one line for the card: the first thing it says, without its marks or its verdict. */
export const said = (text: string): string =>
  one(text.split("\n").map((l) => l.replace(/^[#>*\-\s]+/, "").replace(/[*_`]+/g, "").trim()).find((l) => l && !/^(VERDICT|CHECK)\s*:/i.test(l) && !isStoryLine(l)) ?? "", 140);
export const slug = (title: string): string => title.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 36).replace(/-+$/, "") || "work";
