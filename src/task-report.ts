import { putOff } from "./agent/announced.js";
import { strandedAt } from "./crew-limits.js";
import { didWork } from "./did-work.js";
import { retryAfterError } from "./recovery.js";
import { pendingFor, type SessionState } from "./session/projection.js";
import { MAIN_LANE, type SessionEvent } from "./types.js";

/**
 * What an agent has to say about one piece of work, and when: its own report, not whatever it said last.
 *
 * A run holds several turns: its queue goes on in it, one turn each. The words sent back as a task's report were the run's last, so a
 * message read after the task was done answered it with "Nothing new for me" (dropped-work census 2026-12-25, 6), and every
 * report waited for the whole queue.
 */

const on = (e: SessionEvent, lane: string) => (e.lane ?? MAIN_LANE) === lane;
/** A turn's start: what goes into a turn already running has none of its own. */
const isTurn = (e: SessionEvent) => e.body.type === "instructions.delivered" && !!e.body.turn && !e.body.steer;

/** The last words without a tool call between `after` and `before`, else the last words at all. */
export function lastWords(events: readonly SessionEvent[], lane: string, after: number, before: number): string {
  const said = events.filter((e) => e.seq > after && e.seq < before && on(e, lane) && e.body.type === "agent.message" && !!e.body.text.trim());
  const last = said.findLast((e) => e.body.type === "agent.message" && !e.body.toolCalls.length) ?? said.at(-1);
  return last?.body.type === "agent.message" ? last.body.text.trim() : "";
}

/** What a turn was for: another piece of work, more of the same one (Friday's word to go on, an answer it asked for), or somebody's message. */
function turnFor(given: readonly SessionEvent[], cutShort: boolean): "work" | "more" | "word" {
  const all = given.flatMap((e) => (e.body.type === "instruction" ? [{ b: e.body, who: e.actor.kind }] : []));
  if (all.some(({ b }) => b.mesh?.kind === "task" || !!b.mesh?.board)) return "work";
  if (all.some(({ b, who }) => !!b.keepGoing || !!b.approval || (who === "system" && !b.mesh && !b.peer) || (b.mesh?.kind === "reply" && !b.mesh.batch) || !!b.peer?.re || (cutShort && who === "human"))) return "more";
  return "word";
}

export interface TaskSpan {
  /** Its report. */
  text: string;
  /** Another piece of work began after it, at this event: this one is over though the run goes on. */
  next?: SessionEvent;
}

/**
 * What the agent on `lane` reports of the work it was given at `got`, in the turns up to `before`. Its first turn's last words; what it
 * said after going on with it is added, and is the report alone when the first only said what it waits for. `waits` reads that.
 */
export function taskReport(events: readonly SessionEvent[], lane: string, got: SessionEvent, before: number, waits: (said: string) => boolean = (s) => !!putOff(s)): TaskSpan {
  const seqs = got.body.type === "instructions.delivered" ? got.body.seqs : [];
  const turns = events.filter((e) => e.seq > got.seq && e.seq < before && on(e, lane) && isTurn(e));
  const givenOf = (e: SessionEvent) => (e.body.type === "instructions.delivered" ? e.body.seqs : []).flatMap((q) => events.find((x) => x.seq === q) ?? []);
  const kinds = turns.map((e, i) => {
    const given = givenOf(e);
    // The turn before it stopped partway, and a person had it go on.
    const cutShort = events.some((x) => x.seq > (turns[i - 1] ?? got).seq && x.seq < e.seq && on(x, lane) && ((x.body.type === "run.ended" && x.body.outcome === "error") || x.body.type === "run.pause"));
    // Given back to it (its connection went): the same work again.
    return { e, kind: given.some((g) => seqs.includes(g.seq)) ? ("more" as const) : turnFor(given, cutShort) };
  });
  const next = kinds.find((k) => k.kind === "work")?.e;
  const mine = kinds.filter((k) => !next || k.e.seq < next.seq);
  const upTo = next?.seq ?? before;
  const endOf = (i: number) => mine[i + 1]?.e.seq ?? upTo;
  const first = lastWords(events, lane, got.seq, endOf(-1));
  let later = "";
  mine.forEach(({ e, kind }, i) => {
    if (kind !== "more") return;
    const said = lastWords(events, lane, e.seq, endOf(i));
    if (said && (didWork(events, lane, e.seq, endOf(i)) || !(later || first) || waits(later || first))) later = said;
  });
  let text = first;
  if (later && later !== first) text = !first || waits(first) ? later : `${first}\n\n${later}`;
  return { text: text || lastWords(events, lane, got.seq, upTo), ...(next ? { next } : {}) };
}

/** How long Friday's own look leaves what follows a run's end to follow it (a retry being set, a switch asked). */
const FOLLOWS_MS = 60_000;

/**
 * Whether the agent on `lane`, whose run ended at `end` short of its work, goes on with it by itself: tried again after an error, back when its
 * limit lifts or its tool is signed in, or asking the person which tool to use. Its work is still its own then, and its giver hears when it is done; told at the first
 * stop, they never heard the end (census 9). `within`: only when that is so soon.
 */
export function comesBack(state: SessionState, events: readonly SessionEvent[], lane: string, end: SessionEvent, o: { now?: number; within?: number } = {}): boolean {
  if (end.body.type !== "run.ended" || end.body.outcome !== "error") return false;
  const now = o.now ?? Date.now();
  const soon = o.within ?? Infinity;
  const at = state.resumes[lane]?.at;
  // A minute or so past its time it is about to go: it leaves the list as it does.
  if (at !== undefined && at > now - 5 * FOLLOWS_MS && at - now <= soon && state.resumes[lane]!.seq > end.seq) return true;
  if (state.switchAsks?.[lane]) return soon === Infinity;
  // Signed out of its tool: it goes on by itself once a person signs that in (crew-switch.ts sweep), as it does once they answer.
  if (state.options.team && strandedAt(events, lane, now, { soon: true })?.why === "signedOut") return soon === Infinity;
  // Friday's word to go on is in its queue, or its mate was just moved to another tool and gets that word as the tool starts.
  const queued = pendingFor(state, lane);
  if (events.some((e) => e.seq > end.seq && ((e.body.type === "instruction" && on(e, lane) && e.actor.kind === "system" && queued.includes(e.seq)) || (e.body.type === "teammate.switched" && e.body.lane === lane && !e.body.back && now - e.ts < 5 * FOLLOWS_MS)))) return true;
  if (!state.options.team || now - end.ts >= FOLLOWS_MS) return false;
  const r = retryAfterError(events, lane, end, { by: "friday", now });
  return r.retry && r.at - now <= soon;
}

/** How long a finished report waits for the others still being worked on, so the lead reads them together. */
export const REPORT_WAIT_MS = 5 * 60_000;

type Asked = { id: string; reply?: { seq: number } };

/**
 * The finished tasks of `mine` that the agent on `lead` hasn't been handed the report of, oldest first. Each batch names those in it
 * (MeshNote.told); one written before it did speaks for all before it. `board`: whose batches have none of these in them.
 */
export function untoldReports<A extends Asked>(events: readonly SessionEvent[], lead: string, mine: readonly A[], board: string): (A & { reply: NonNullable<A["reply"]> })[] {
  const told = new Map<string, number>();
  let before = 0;
  for (const e of events) {
    const m = (e.body.type === "instruction" || e.body.type === "mesh.held") && on(e, lead) ? e.body.mesh : undefined;
    if (!m?.batch || m.fromName === board) continue;
    if (m.told) for (const id of m.told) told.set(id, e.seq);
    else before = e.seq;
  }
  return mine.filter((a): a is A & { reply: NonNullable<A["reply"]> } => !!a.reply && a.reply.seq > before && !((told.get(a.id) ?? 0) > a.reply.seq)).sort((a, b) => a.reply.seq - b.reply.seq);
}

/** `items` in as many messages as they need, none over `max` characters unless one alone is. */
export function inParts<T extends { text: string }>(items: readonly T[], max: number): T[][] {
  const out: T[][] = [];
  let size = 0;
  for (const x of items) {
    if (!out.length || size + x.text.length > max) (out.push([]), (size = 0));
    out.at(-1)!.push(x);
    size += x.text.length + 2;
  }
  return out;
}
