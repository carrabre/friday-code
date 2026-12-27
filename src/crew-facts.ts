import { randomBytes } from "node:crypto";
import type { Redis } from "ioredis";
import { plainNote } from "./mate-memory.js";

/**
 * What every crew mate knows (Arun, 2026-12-26: "making crew mates function and be on par with grok bots"): the few facts that are
 * the person's, not one mate's. Their name and time zone, and above all where a number comes from and what counts in it: asked for
 * the downloads nine times across three mates, Arun got five different numbers, each mate starting over from its own source.
 *
 * Kept once for the crew under `crew:facts` (crew-move.ts carries every `crew:` key with it), read ahead of a turn when it changes,
 * and outliving any one mate. A mate adds to it with propose_memory `everyone`; the person sees it said, with Undo.
 */
export interface CrewFact {
  id: string;
  text: string;
  /** The mate that saved it, by name. */
  by: string;
  at: number;
  /** What it took the place of, whole, so Undo puts that back and it can be undone in turn; the last few only. */
  was?: CrewFact;
}

export const MAX_CREW_FACTS = 40;
/** A change to these, in a mate.learned line: told apart from a change to the mate's own memory by this. */
export const CREW_CHANGE = "crew-";

const same = (a: string, b: string) => plainNote(a).toLowerCase() === plainNote(b).toLowerCase();

/** How many earlier wordings a fact keeps. */
const KEEP_WAS = 5;
const trimmed = (f: CrewFact, left = KEEP_WAS): CrewFact => {
  const { was, ...rest } = f;
  return was && left > 1 ? { ...rest, was: trimmed(was, left - 1) } : rest;
};

/** The one fact a few words name: the whole line, or the only one with those words in it. Null for none, "many" for several. */
export function factNamed(list: readonly CrewFact[], words: string): CrewFact | "many" | null {
  const want = plainNote(words).toLowerCase();
  if (!want) return null;
  const whole = list.find((f) => same(f.text, want));
  if (whole) return whole;
  const hits = list.filter((f) => f.text.toLowerCase().includes(want));
  return hits.length > 1 ? "many" : (hits[0] ?? null);
}

/** What leads a mate's turn: the facts, or nothing when there are none. */
export const crewFactsNote = (list: readonly CrewFact[]): string => (list.length ? `[Friday] What everyone in the crew knows, kept for all of you:\n${list.map((f) => `- ${f.text}`).join("\n")}` : "");

export type FactSaved = { ok: true; fact: CrewFact } | { ok: false; error: string };

export function crewFacts(d: { redis: Pick<Redis, "get" | "set">; prefix: string; now?: () => number }) {
  const key = `${d.prefix}crew:facts`;
  const list = async (): Promise<CrewFact[]> => {
    const raw = await d.redis.get(key);
    if (!raw) return [];
    try {
      const v = JSON.parse(raw) as unknown;
      return Array.isArray(v) ? (v as CrewFact[]).filter((f) => f && typeof f.id === "string" && typeof f.text === "string") : [];
    } catch {
      return [];
    }
  };
  // One change at a time: two mates saving at once would each write over the other's.
  let held: Promise<unknown> = Promise.resolve();
  const change = <T>(fn: (l: CrewFact[]) => { list?: CrewFact[]; out: T }): Promise<T> => {
    const run = held.then(async () => {
      const r = fn(await list());
      if (r.list) await d.redis.set(key, JSON.stringify(r.list));
      return r.out;
    });
    held = run.catch(() => undefined);
    return run;
  };

  /** One more, in place of the one `replaces` names when it is given. */
  const add = (text: string, by: string, replaces = ""): Promise<FactSaved> =>
    change<FactSaved>((l) => {
      const clean = text.replace(/\s+/g, " ").trim();
      if (l.some((f) => same(f.text, clean))) return { out: { ok: false, error: "Everyone in the crew knows that already." } };
      const old = replaces ? factNamed(l, replaces) : null;
      if (old === "many") return { out: { ok: false, error: `More than one of the crew's facts says "${replaces}". Say a few more words to pick one.` } };
      if (!old && l.length >= MAX_CREW_FACTS) return { out: { ok: false, error: `The crew keeps ${MAX_CREW_FACTS} facts, and has them all. Replace one (replaces), or keep this in your own memory.` } };
      const fact: CrewFact = { id: randomBytes(5).toString("hex"), text: clean, by, at: d.now?.() ?? Date.now(), ...(old ? { was: trimmed(old) } : {}) };
      return { list: old ? l.map((f) => (f.id === old.id ? fact : f)) : [...l, fact], out: { ok: true, fact } };
    });

  /** Taken away: null when it is gone already. */
  const remove = (id: string): Promise<CrewFact | null> =>
    change((l) => {
      const f = l.find((x) => x.id === id) ?? null;
      return f ? { list: l.filter((x) => x.id !== id), out: f } : { out: null };
    });

  /** Undone, from its line in the chat: what it took the place of comes back. */
  const undo = (id: string): Promise<CrewFact | null> =>
    change((l) => {
      const f = l.find((x) => x.id === id) ?? null;
      if (!f) return { out: null };
      return { list: f.was ? l.map((x) => (x.id === id ? f.was! : x)) : l.filter((x) => x.id !== id), out: f };
    });

  return { list, add, remove, undo };
}

export type CrewFacts = ReturnType<typeof crewFacts>;
