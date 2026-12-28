/**
 * What leads two of a crew mate's turns, so it works like someone you hired (Arun, 2026-12-26: "making crew mates function and be on
 * par with grok bots"):
 *
 * - Its first. Hired from one sentence, it was handed that sentence as though it were a task, and answered "There's no task in this
 *   message, so I'm not starting anything". Now it is told the sentence is its job: look first, then come back with real offers.
 * - One the person keeps asking for. "Friday downloads" was asked nine times and nobody offered to just send it each morning.
 *
 * Pure: app.ts gives it what was said.
 */

/** Ahead of a new mate's first turn. */
export const firstNote = (job: string): string =>
  [
    `[Friday] This is your first turn. The person just hired you, and what they wrote is your job: "${job.replace(/\s+/g, " ").trim().slice(0, 600)}". Never answer that there is no task in it. This once, look for work yourself:`,
    "1. If it names something to do now, do it. If it is to be done again and again, make it your routine too (manage_routine, asked true).",
    "2. Otherwise look at what you can already reach that this job is about: the apps you were given, your project, what the crew knows, the web. Only look: send nothing, change nothing.",
    "3. Reply in one or two sentences with what you found, naming real things. No introduction, and no list of what you could do.",
    "4. Under it put up to three offers, the most useful first: work you would do next (offer_work, with a title), something worth doing on a schedule (propose_routine). If the job needs an app you don't have, ask for the one that matters most (request_app).",
    "Nothing you can reach? Ask for that one app, and offer what you can do without it.",
  ].join("\n");

// ── Asked again and again ──────────────────────────────────────────────────────────────────────────────────────────────────────

export const REPEAT_WINDOW_MS = 14 * 86_400_000;
export const REPEAT_TIMES = 3;
/** Longer than this is a piece of work told in full, not the same short question again. */
const SHORT_ASK = 14;

/** Words that carry nothing of what is asked for: grammar, and how people talk to someone who is already working. */
const SMALL = new Set(
  "a about again all also am an and any are as at be been but by can check continue could did do does doing done for from get give go going good got had has have he hello help here hey hi how i if in is it its just keep know latest let like look lot make many me more much my need no not now of ok okay on one or our out over please pls put ready really retry run said same say see send show so some start status stop sure tell thank thanks that the them then there these they thing this those to today too try up update us use want was way we were what whats when where which who why will with work would yes yep you your"
    .split(" "),
);

/** One word whatever its ending or two letters swapped round: "downlaods" is "downloads". */
const root = (w: string) => {
  const s = w.length > 3 ? w.replace(/(?<!s)s$/, "") : w;
  return s.length >= 6 ? s[0]! + [...s.slice(1)].sort().join("") : s;
};

/** What an ask is about, as roots; empty for one that is only talk ("ok go"), or too long to be a question asked again. */
export function askWords(text: string): string[] {
  const words = text.toLowerCase().replace(/['’]/g, "").match(/[\p{L}\p{N}]+/gu) ?? [];
  if (!words.length || words.length > SHORT_ASK) return [];
  return [...new Set(words.filter((w) => w.length > 1 && !SMALL.has(w) && !/^\d+$/.test(w)).map(root))];
}

/** Two asks for the same thing: one says all the other does in few words, or half of what either says is in both. */
export function sameAsk(a: readonly string[], b: readonly string[]): boolean {
  if (!a.length || !b.length) return false;
  const [small, big] = a.length <= b.length ? [a, b] : [b, a];
  const both = small.filter((w) => big.includes(w)).length;
  return (both === small.length && big.length <= 3) || both / (a.length + b.length - both) >= 0.5;
}

/**
 * How many times the person has asked for this lately, this time included, on how many days; null when it isn't something they
 * keep asking for. `had`: the routines there are and the ones offered lately, in words; one about the same thing means it is
 * looked after, or was turned down.
 */
export function askedAgain(text: string, before: readonly { text: string; ts: number }[], had: readonly string[], now: number): { times: number; days: number } | null {
  const ask = askWords(text);
  if (!ask.length) return null;
  const day = (ts: number) => new Date(ts).toDateString();
  const like = before.filter((b) => now - b.ts < REPEAT_WINDOW_MS && sameAsk(ask, askWords(b.text)));
  const days = new Set([day(now), ...like.map((b) => day(b.ts))]).size;
  // Several times in one sitting is one question being put right, not a habit.
  if (like.length + 1 < REPEAT_TIMES || days < 2) return null;
  for (const h of had) {
    const has = new Set((h.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).map(root));
    if (ask.filter((w) => has.has(w)).length * 2 > ask.length) return null;
  }
  return { times: like.length + 1, days };
}

/** Ahead of a turn that asks for it again. */
export const againNote = (a: { times: number; days: number }): string =>
  `[Friday] The person has asked the crew for this ${a.times} times on ${a.days} days. Answer it first, from the same source and counted the same way as before (what the crew knows, your memory). Then offer it once as a routine with propose_routine, so it comes to them without asking.`;
