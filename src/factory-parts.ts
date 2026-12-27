/**
 * What the Factory's two server halves ask of each other (spec 36): factory-learn.ts is built with LearnDeps and gives FactoryLearn;
 * the engine (factory.ts, factory-run.ts) and the routes in app.ts use it through that alone. Types only, no code.
 */
import type { Experiment, ExperimentChange, FactoryLine, LearnView, LearnedCheck } from "./factory-model.js";

/** A past fix that can be replayed: a commit that changed code and a test, where that test fails without the code change. */
export interface PastFix {
  commit: string;
  /** The commit before it: where a replay starts. */
  base: string;
  /** The commit's subject, for the person only: it often names the fix, so it is never given to an agent. */
  title: string;
  /** What an agent is asked. Never names the fix, the commit or the hidden test. */
  ask: string;
  /** The tests that decide it, kept from the agent until its work is in. */
  tests: string[];
}

export interface LearnDeps {
  /** Where it keeps its own files. */
  dir: string;
  line(folder: string, id: string): FactoryLine | undefined;
  saveLine(folder: string, line: FactoryLine): Promise<FactoryLine>;
  /** The engine takes one past fix through one line in a copy of its own, puts the hidden tests in, and says how it went. Never merged.
   *  The copy holds no history after `fix.base` (a worktree of the same repo does: the agent could read the fix there). `tries` is the
   *  step runs it took. `usage` is percent of a week, 0 when the tool doesn't say. Rejects when it couldn't be run at all: that is no result, not a wrong one; with AtLimit (factory-learn.ts) when it only has to wait. */
  replay(folder: string, line: FactoryLine, fix: PastFix, signal: AbortSignal): Promise<{ right: boolean; usage: number; tries?: number }>;
  /** False while Limits or the person hold the Factory: an experiment waits. */
  mayRun(folder: string): boolean;
  /** Whether any line is on: with none, nothing is looked at ahead of time. */
  wanted?(folder: string): boolean;
  /** The person sent an item back over a check its agents had been told of. */
  broke?(item: string, check: string): void;
  /** One cheap question to a model, answered in text. Rejects at a limit. */
  ask(folder: string, prompt: string, signal?: AbortSignal): Promise<string>;
  /** The page should read again. */
  changed(): void;
}

export interface FactoryLearn {
  view(folder: string): Promise<LearnView>;
  check(folder: string, id: string, keep: boolean): Promise<LearnedCheck>;
  tryChange(folder: string, o: { name: string; lineId: string; change: ExperimentChange; size: number }): Promise<Experiment>;
  act(folder: string, id: string, act: "stop" | "use"): Promise<Experiment>;
  /** The person's words to an agent, from an item sent back or a chat: kept only when it is a correction. `change` is the
   *  diff as it stood then: without it a check can't be tried on the mistake it came from. */
  heard(folder: string, o: { who: string; about: string; text: string; at: number; change?: string; /** The item it was said of. */ item?: string; /** What it answers: a plan, before anything was made, or the work. */ on?: "plan" | "work"; plan?: string[]; /** A judge's finding that was put right, not a person's words: offered once two pieces of work had it. */ agent?: true }): Promise<void>;
  /** The checks that count, for the steps' instructions. */
  kept(folder: string): LearnedCheck[];
  /** A judge said a check caught something, or the person said it was wrong to. */
  caught(folder: string, id: string, right: boolean): void;
  /** One more finished piece of work whose agents were told of these before they made it, and those broken in it all the same. */
  told(folder: string, ids: readonly string[], broke?: readonly string[]): void;
  /** Newest first, proven replayable. */
  fixes(folder: string, max: number): Promise<PastFix[]>;
  /** After a restart: running experiments go on from the last finished replay. */
  resume(): void;
  stop(): Promise<void>;
}
