/**
 * How the Factory's own instructions to a step begin, and what is read back out of one. They go to a thread as the person's, so
 * whatever learns from what people write has to tell them apart: a brief is Friday's, and only what came back to the step is a
 * correction (brain.ts correctionOf, route-learning.ts).
 */
export const STEP_OPEN = "You are one step of a line: ";
export const ONCE_MORE = "Friday, once more on the same step: ";
/** Said in the brief's second line, before anything it quotes: the same words further down may be somebody else's. */
export const SENT_BACK = "You had it before and it came back.";
export const CAME_BACK = "It came back to you. Sort this out first:\n";
export const STEP_RULES = "Work only in this folder.";

/** Null when it isn't the Factory's. `back`: what the step was sent back with. */
export function factoryBrief(text: string): { back?: string } | null {
  if (text.startsWith(ONCE_MORE)) return {};
  if (!text.startsWith(STEP_OPEN)) return null;
  if (text.split("\n", 2)[1] !== SENT_BACK) return {};
  // The last one: the work's own words come before it, and may hold the same line.
  const at = text.lastIndexOf(`\n\n${CAME_BACK}`);
  if (at < 0) return {};
  const back = text.slice(at + 2 + CAME_BACK.length).split(`\n\n${STEP_RULES}`)[0]!.trim();
  return back ? { back } : {};
}
