import { asksBack, handedTells } from "./handed-work.js";
import { asksOnlyToMerge, onlyMerges, prNumbers, saysMore } from "./merge-ask.js";
import type { SessionState } from "./session/projection.js";
import { askProse } from "./ask-parse.js";
import { MAIN_LANE, type SessionEvent } from "./types.js";

/**
 * What waits on a person and no longer has a reason to (Joseph, 2026-12-25: "Asks arrive for work already done, reviewed and
 * integrated").
 *
 * An ask belongs to the work its agent was on when it asked. Once that work is over (its board task done, passed, cancelled or
 * taken by another agent; or, for an ask whether to merge and nothing else, the merge itself or its linked thread brought in), Friday
 * clears it (ask.cleared): no message to the agent, no turn, and one quiet line in its session saying why. What it can't tell is left for the person, who can dismiss it.
 *
 * The other way matters more: an ask its tool is waiting on right now (`live`) is never cleared here, whatever became of the work,
 * as the tool would wait for ever on a card nobody can see. It goes with its turn (projection.ts). Nor is one whose agent has
 * anything left to do (`leftToDo`): it hears nothing of the clearing, so it would sit there for good. Any doubt, and the ask stays:
 * the person takes a leftover one off in a press.
 *
 * Pure: the log and its state in, what to clear out.
 */

export type OpenAskKind = "approval" | "question" | "ask";
export interface OpenAsk {
  kind: OpenAskKind;
  lane: string;
  /** The event that asked: what an answer, a dismissal and a clearing are all tied to. */
  seq: number;
  /** An approval's id. */
  id?: string;
  /** Its tool is waiting on the answer right now. */
  live?: true;
}

/** Everything one session's agents are waiting on a person for, one of each kind a lane. */
export function openAsks(state: Pick<SessionState, "approvals" | "openQuestions" | "asks">): OpenAsk[] {
  return [
    ...Object.entries(state.approvals ?? {}).map(([lane, a]) => ({ kind: "approval" as const, lane, seq: a.seq, id: a.id, ...(a.live ? { live: true as const } : {}) })),
    ...Object.entries(state.openQuestions ?? {}).map(([lane, q]) => ({ kind: "question" as const, lane, seq: q.seq })),
    ...Object.entries(state.asks ?? {}).map(([lane, a]) => ({ kind: "ask" as const, lane, seq: a.seq })),
  ];
}

/** Said to an answer whose question isn't open any more: it is never sent on as a message about whatever the agent does now. */
export const NOT_WAITING = "That question isn't waiting any more, so nothing was sent.";

/** The message holding this lane's newest plan (Plan first), which an approval is tied to; 0 for none. */
export const latestPlan = (events: readonly SessionEvent[], lane: string): number =>
  events.findLast((e) => laneOf(e) === lane && e.body.type === "agent.message" && e.body.toolCalls.some((c) => c.name === "update_plan"))?.seq ?? 0;

export interface Outdated {
  lane: string;
  of: number;
  why: string;
}

const LANDED = "the work landed";

/** What to clear now. `landed`: when this session's own work was brought into the thread that opened it (a linked thread). */
export function outdatedAsks(state: SessionState, events: readonly SessionEvent[], o: { landed?: number } = {}): Outdated[] {
  const out: Outdated[] = [];
  for (const ask of openAsks(state)) {
    if (ask.live) continue;
    // Answered already, the answer on its way to the agent.
    if (ask.kind === "question" && state.openQuestions[ask.lane]?.answer !== undefined) continue;
    const asked = events.find((e) => e.seq === ask.seq);
    if (!asked) continue;
    const task = taskAt(events, ask.lane, asked);
    const done = task && taskOver(state, events, ask, task);
    const merged = !done && asksToMerge(state, asked) && (prMerged(state, events, asked) || (o.landed !== undefined && asked.ts <= o.landed && !numbersIn(state, asked).length));
    const why = done || (merged ? LANDED : null);
    if (why && leftToDo(state, events, ask, task?.id, merged)) continue;
    if (why) out.push({ lane: ask.lane, of: ask.seq, why });
  }
  return out;
}

const laneOf = (e: SessionEvent) => e.lane ?? MAIN_LANE;

/**
 * Whether the agent has something still to do that nobody would tell it to go on with once its ask is gone: another task, a question
 * or work from another agent, or word somebody wanted back. For one that only asked to merge (`merge`), also what its plan, its own
 * last words or anything it was asked for say comes after the merge.
 */
function leftToDo(state: SessionState, events: readonly SessionEvent[], ask: OpenAsk, task: string | undefined, merge: boolean): boolean {
  const { lane } = ask;
  if (state.board?.tasks.some((t) => t.id !== task && ((t.status === "claimed" && t.lane === lane) || (t.status === "review" && t.reviewer?.lane === lane)))) return true;
  if (Object.values(state.mesh?.asks ?? {}).some((a) => a.toLane === lane && !a.reply)) return true;
  if (events.some((e) => laneOf(e) === lane && wantsWord(e)) && handedTells(state, events, Date.now()).some((t) => t.open && t.lane === lane && asksBack(t.ev.body.text))) return true;
  // A question from an agent in another session, its turn not finished since.
  const asking = events.findLast((e) => laneOf(e) === lane && e.body.type === "instruction" && !!e.body.peer?.ask);
  if (asking && !events.some((e) => e.seq > asking.seq && laneOf(e) === lane && e.body.type === "run.ended" && e.body.outcome === "done")) return true;
  if (!merge) return false;
  const plan = state.planDone?.[lane];
  if (plan && plan.done < plan.of) return true;
  if (state.board?.tasks.some((t) => t.id === task && t.status !== "done")) return true;
  const said = events.findLast((e) => e.seq <= ask.seq && laneOf(e) === lane && e.body.type === "agent.message" && !!e.body.text.trim());
  // Its question at the end of an answer was read already, on its own (asksToMerge): what stands before it is what counts.
  if (said?.body.type === "agent.message" && saysMore(said.seq === ask.seq ? askProse(said.body.text) : said.body.text)) return true;
  return events.some((e) => laneOf(e) === lane && e.actor.kind !== "system" && e.body.type === "instruction" && !e.body.approval && saysMore(e.body.text));
}

/** Another agent's message that gives this one something to do, not only something to know. */
function wantsWord(e: SessionEvent): boolean {
  const b = e.body;
  if (b.type !== "instruction" || e.actor.kind !== "agent" || b.mesh?.board) return false;
  return b.mesh ? b.mesh.kind === "ask" || b.mesh.kind === "task" || (b.mesh.kind === "tell" && asksBack(b.text)) : !!b.peer && (!!b.peer.ask || asksBack(b.text));
}

/**
 * The board task this lane had when it asked, doing it or checking it: the one a stuck agent's question names, else the one it had
 * claimed and not yet finished. None once the person or another agent gave the lane other work after it: the ask may be about that.
 * `own`: taken in a turn the person started, who may have asked for more in it than the task.
 */
type TaskThen = { id: string; checking?: true; own?: true };
function taskAt(events: readonly SessionEvent[], lane: string, asked: SessionEvent): TaskThen | null {
  if (asked.body.type === "agent.question" && asked.body.callId.startsWith("board:")) return { id: asked.body.callId.slice(6) };
  let at = null as TaskThen | null;
  let own = false;
  const people = new Set<number>();
  for (const e of events) {
    if (e.seq >= asked.seq) break;
    const b = e.body;
    if (b.type === "instruction" && e.actor.kind === "human" && !b.approval) people.add(e.seq);
    else if (b.type === "instructions.delivered" && laneOf(e) === lane) own ||= b.seqs.some((q) => people.has(q));
    else if (b.type === "run.ended" && laneOf(e) === lane && b.outcome === "done") own = false;
    if (b.type === "board.posted") at = null;
    else if (b.type === "board.claimed") at = b.lane === lane ? { id: b.id, ...(own ? { own } : {}) } : at?.id === b.id ? null : at;
    else if (b.type === "board.review") at = b.lane === lane ? { id: b.id, checking: true } : at?.id === b.id && at.checking ? null : at;
    // Sent back: the one that did the work has it again.
    else if (b.type === "board.reviewed" && at?.id === b.id && at.checking) at = null;
    else if ((b.type === "board.finished" || b.type === "board.released" || b.type === "board.done" || b.type === "board.cancelled") && at?.id === b.id) at = null;
    else if (b.type === "instruction" && laneOf(e) === lane && e.actor.kind === "human" && !b.mesh && !b.approval && b.answers === undefined) at = null;
    else if (laneOf(e) === lane && wantsWord(e)) at = null;
  }
  return at;
}

function taskOver(state: SessionState, events: readonly SessionEvent[], ask: OpenAsk, task: TaskThen): string | null {
  // A new board since: its tasks are other work, whatever their ids, and say nothing about this one.
  if (events.some((e) => e.seq > ask.seq && e.body.type === "board.posted")) return null;
  const t = state.board?.tasks.find((x) => x.id === task.id);
  // Only what happened after the ask can have overtaken it.
  const since = events.filter((e) => e.seq > ask.seq && "id" in e.body && e.body.id === task.id);
  if (!t || !since.length) return null;
  // Taken in the person's own turn, only the agent having finished it since says that turn went on without the answer.
  if (task.own && !since.some((e) => e.body.type === "board.finished" && e.body.lane === ask.lane)) return null;
  if (t.status === "cancelled" && since.some((e) => e.body.type === "board.cancelled")) return "the task was dropped";
  if (t.status === "done") {
    if (since.some((e) => e.body.type === "board.reviewed" && e.body.ok)) return "the work was done and checked";
    if (since.some((e) => e.body.type === "board.done" || e.body.type === "board.finished")) return "the work was done";
  }
  if (task.checking) return since.some((e) => e.body.type === "board.reviewed" || (e.body.type === "board.review" && e.body.lane && e.body.lane !== ask.lane)) ? "the work was checked" : null;
  const other = since.findLast((e) => e.body.type === "board.claimed");
  return other?.body.type === "board.claimed" && other.body.lane !== ask.lane && t.lane !== ask.lane ? `${other.body.name} took it over` : null;
}

/** What an ask says, question by question or command by command; null for one that offers more than a yes or a no. */
function wordsOf(state: SessionState, asked: SessionEvent): string[] | null {
  const b = asked.body;
  if (b.type === "engine.approval") return b.items;
  if (b.type === "agent.question") return [b.question];
  const qs = state.asks[laneOf(asked)]?.questions ?? [];
  return qs.every((q) => q.options.every((o) => /^(?:yes|no)\b[^,;]{0,20}$/i.test(o.label))) ? qs.map((q) => q.question) : null;
}
const numbersIn = (state: SessionState, asked: SessionEvent): string[] => (wordsOf(state, asked) ?? []).flatMap(prNumbers);

/** An ask whether to merge, and nothing else: the merge answers it (merge-ask.ts). */
function asksToMerge(state: SessionState, asked: SessionEvent): boolean {
  const said = wordsOf(state, asked);
  return !!said?.length && said.every(asked.body.type === "engine.approval" ? onlyMerges : asksOnlyToMerge);
}

/** Whether the pull request it asks to merge did merge since: the one it numbers, or the only one there is. */
function prMerged(state: SessionState, events: readonly SessionEvent[], asked: SessionEvent): boolean {
  const number = (url: string) => /\/(?:pull|merge_requests)\/(\d+)/.exec(url)?.[1];
  const named = numbersIn(state, asked);
  const all = new Set(events.flatMap((e) => (e.body.type === "pr.shepherd" ? [e.body.prUrl] : [])));
  let url = "";
  for (const e of events) {
    if (e.body.type === "pr.shepherd" && e.body.on) url = e.body.prUrl;
    if (e.seq <= asked.seq || e.body.type !== "pr.shepherd.ended" || e.body.outcome !== "merged" || laneOf(e) !== laneOf(asked)) continue;
    if (named.length ? named.every((n) => n === number(url)) : all.size === 1) return true;
  }
  return false;
}
