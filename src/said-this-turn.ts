import { MAIN_LANE, type SessionEvent } from "./types.js";

/**
 * The person's own newest words to this lane, when its turn now is about them: said since the turn before this one began, so a message
 * that waited in the queue counts. Null in a turn something else woke (a thread that ended, another agent, Friday carrying work on).
 * For what only the person may decide, such as throwing a thread's work away. Not an answer to a permission ask, nor what an agent or
 * an app sent in their name.
 */
export function saidThisTurn(events: readonly SessionEvent[], lane: string): SessionEvent | null {
  const mine = events.filter((e) => (e.lane ?? MAIN_LANE) === lane);
  const before = mine.filter((e) => e.body.type === "run.started").at(-2)?.seq ?? 0;
  return mine.findLast((e) => e.seq > before && e.actor.kind === "human" && e.body.type === "instruction" && !e.body.approval && !e.body.peer && !e.body.mesh && !e.body.via) ?? null;
}
