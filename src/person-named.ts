import type { SessionEvent } from "./types.js";

/**
 * A name a person gave a room or a thread stays (Joseph, 2026-12-25: "wants a hand-given room name to stay put"). Friday names a
 * thread from its first message or its work, and an agent may rename one it runs, only while no person has.
 */

/** Whether this event is a person naming it: a rename from any page or the phone, never Friday's or an agent's own (`by`). */
export const givenByPerson = (ev: SessionEvent): boolean =>
  ev.body.type === "session.updated" && !!ev.body.title && ev.actor.kind === "human" && ev.body.by === undefined && ev.body.options?.nameFromFirst === undefined;

/** Why an agent may not rename it, or null when it may. A room is named by the person as it is made. */
export function keepsName(s: { title: string; named?: true; options: { team?: boolean } }): string | null {
  if (s.options.team) return `"${s.title}" is a room, and a room keeps the name the person gave it. Leave it as it is.`;
  return s.named ? `The person named "${s.title}" themselves, so it keeps that name. Leave it as it is.` : null;
}
