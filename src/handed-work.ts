import { didWork } from "./did-work.js";
import { endedByPerson, stopsOn } from "./held.js";
export { stoppedByPerson } from "./held.js";
import { comesBack } from "./task-report.js";
import { laneOf, meshOf, pendingFor, roleOf, runOf, type SessionState } from "./session/projection.js";
import { MAIN_LANE, type EventBody, type SessionEvent } from "./types.js";

/**
 * Work one agent gave another with a message (message_agent, message_session, manage_threads hand_off), read from the log: where it
 * stands, and whether whoever gave it heard how it went. An assigned task and a question have an answer that goes back by itself
 * (agent-mesh.ts answerAsks); a message had none, so in a room with no lead the agent coordinating the work slept for hours after it
 * was done (2026-12-24, six apps). Told once, and only when it looked for word back: agents pass each other plenty that nobody
 * waits on.
 */

type Instruction = Extract<EventBody, { type: "instruction" }>;

/** How long after a turn ends the periodic look settles what its end should have: the end's own handling goes first. */
export const SETTLE_MS = 60_000;
/** Older than this, unheard work is history: nobody is woken for it. */
export const HANDED_MAX_MS = 2 * 86_400_000;

/** The message asks for word back. */
const ASKS_BACK =
  /\b(?:report back|let me know|tell me (?:when|once|what|if|how)|(?:come|get|hand (?:it )?|send (?:it )?|report) ?back to me|(?:message|ping|update) me|tell it with message_session|when(?:ever)? you(?:['’]re| are|['’]ve| have)? (?:done|finished|ready|stuck)|once (?:you(?:['’]re| are)|it(?:['’]s| is)|that(?:['’]s| is)) (?:done|finished|ready))\b/i;
export const asksBack = (text: string): boolean => ASKS_BACK.test(text);

const laneOfEvent = (e: SessionEvent) => e.lane ?? MAIN_LANE;
const isEnd = (e: SessionEvent) => (e.body.type === "run.ended" && !e.body.cut && e.body.outcome !== "waiting") || e.body.type === "run.pause" || e.body.type === "run.cancel";

/** A person telling an agent they stopped to take up the same work, rather than giving it something else. */
const CARRY_ON = /\b(?:carry on|continue|go on|go ahead|keep going|keep at it|resume|proceed|finish (?:it|this|that|what|your|the)|pick (?:it|this|that|up)|back to (?:it|work))\b/i;
/**
 * The turn in which the agent on `lane` took its work up again after it was cut short at `stop` (a person's Stop, an error, its limit),
 * because a person told it to, or let Friday's own word to go on through (a switch they answered, their one press): how that ends is still news to whoever gave the work, who heard only that it stopped.
 */
export function wentOn(events: readonly SessionEvent[], lane: string, stop: SessionEvent): { cause: SessionEvent; got: SessionEvent } | undefined {
  const got = events.find((e) => e.seq > stop.seq && laneOfEvent(e) === lane && e.body.type === "instructions.delivered" && !e.body.steer);
  if (got?.body.type !== "instructions.delivered") return undefined;
  const { seqs } = got.body;
  const cause = events.find((e) => e.body.type === "instruction" && seqs.includes(e.seq) && (e.actor.kind === "human" ? CARRY_ON.test(e.body.text) : e.actor.kind === "system" && !e.body.mesh && !e.body.peer && !e.body.ownTurn));
  return cause && { cause, got };
}

export interface HandedTell {
  /** The message, on the lane of the agent it was for. */
  ev: SessionEvent & { body: Instruction };
  /** What the giver is told by, once (MeshNote.re, PeerNote.after). */
  key: string;
  /** The agent that had the work last: another than it was sent to, when that one handed it on. */
  lane: string;
  /** Every lane that had it. */
  lanes: string[];
  /** Not finished yet: queued, or its turn still going, or Friday is about to carry it on. */
  open: boolean;
  got?: SessionEvent;
  end?: SessionEvent;
  /** A person stopped it, then had it carry on: what the giver heard before this isn't how it ended. */
  resumed?: SessionEvent;
  /** Work was done in the turn or turns it took. */
  worked: boolean;
}

/** The messages that gave the agents here something to do, each with how far it got. The newest from one agent to another speaks for those before it. */
export function handedTells(state: SessionState, events: readonly SessionEvent[], now: number): HandedTell[] {
  const newest = new Map<string, SessionEvent & { body: Instruction }>();
  for (const e of events) {
    if (e.body.type !== "instruction" || e.actor.kind !== "agent" || now - e.ts > HANDED_MAX_MS) continue;
    const { mesh, peer } = e.body;
    const tell = mesh ? mesh.kind === "tell" && !mesh.board && !mesh.re && mesh.fromName !== "Friday" && mesh.fromLane !== laneOfEvent(e) : !!peer && !peer.ask && !peer.re && !peer.after;
    if (tell && !state.withdrawn.includes(e.seq)) newest.set(`${mesh ? mesh.fromLane : `${peer!.fromSid} ${peer!.fromLane}`}>${laneOfEvent(e)}`, e as SessionEvent & { body: Instruction });
  }
  return [...newest.values()].map((ev) => track(state, events, ev, now));
}

function track(state: SessionState, events: readonly SessionEvent[], ev: SessionEvent & { body: Instruction }, now: number): HandedTell {
  const out: HandedTell = { ev, key: ev.body.mesh?.id ?? `m${ev.seq}`, lane: laneOfEvent(ev), lanes: [laneOfEvent(ev)], open: true, worked: false };
  let given: SessionEvent = ev;
  // Its turn, then any Friday had it carry on in, then whoever took the work over: each once.
  for (let i = 0; i < 12; i++) {
    const lane = laneOfEvent(given);
    const got = events.find((e) => e.seq > given.seq && e.body.type === "instructions.delivered" && laneOfEvent(e) === lane && e.body.seqs.includes(given.seq));
    const gone = lane !== MAIN_LANE && !laneOf(state, lane);
    // Never read, and nowhere to be read from: its queue was cancelled, or its agent is gone.
    if (!got) {
      if (!gone && (pendingFor(state, lane).includes(given.seq) || runOf(state, lane).status === "running")) return out;
      return { ...out, open: false, end: events.findLast((e) => e.seq > given.seq && (gone ? e.body.type === "lane.removed" && e.body.laneId === lane : laneOfEvent(e) === lane && isEnd(e))) };
    }
    out.got ??= got;
    out.lane = lane;
    if (!out.lanes.includes(lane)) out.lanes.push(lane);
    const end = events.find((e) => e.seq > got.seq && ((laneOfEvent(e) === lane && isEnd(e)) || (e.body.type === "lane.removed" && e.body.laneId === lane)));
    out.worked ||= didWork(events, lane, got.seq, end?.seq);
    if (!end) return out;
    const next = events.find((e) => e.seq > end.seq && laneOfEvent(e) === lane && e.body.type === "instructions.delivered" && !e.body.steer);
    // Waiting to go on (its limit, a try again) when a person stopped it: that is its end (seeds 11 and 2 of the crew days, 2026-12-25).
    const halt = stoppedShort(end) ? events.find((e) => e.seq > end.seq && e.seq < (next?.seq ?? Infinity) && stopsOn(e, lane)) : undefined;
    out.end = halt ?? end;
    // Handed on as it ended (its limit, a hand_off): whoever took it has it now.
    const on = events.find((e) => e.seq > got.seq && e.ts <= end.ts + 5 * 60_000 && e.body.type === "instruction" && e.body.handoff?.fromLane === lane);
    // Or carried on here by Friday itself (a try again after an error, its limit lifting, keep going).
    const cause = next?.body.type === "instructions.delivered" ? events.find((e) => e.body.type === "instruction" && (next.body as { seqs: number[] }).seqs.includes(e.seq)) : undefined;
    const carried = cause?.body.type === "instruction" && !cause.body.mesh && !cause.body.peer && !cause.body.handoff && (cause.body.keepGoing || cause.actor.kind === "system") && stoppedShort(end) ? cause : undefined;
    const again = !on && !carried && (endedByPerson(out.end) || stoppedShort(end)) ? wentOn(events, lane, out.end) : undefined;
    if (again) out.resumed = again.got;
    const then = on ?? carried ?? again?.cause;
    if (!then) return { ...out, open: !halt && comesBack(state, events, lane, end, { now }) };
    given = then;
  }
  return out;
}

const stoppedShort = (end: SessionEvent) => end.body.type === "run.ended" && end.body.outcome === "error";

/** Whether the giver's session shows it heard from the agent that had the work: a message, a report, a hand-off back, or this very word. */
export function heardBack(giver: readonly SessionEvent[], lane: string, t: HandedTell, workerSid: string | null, workerTitle = ""): boolean {
  const from = t.resumed ?? t.got ?? t.ev;
  const since = (e: SessionEvent) => (workerSid ? e.ts >= from.ts : e.seq > from.seq);
  return giver.some((e) => {
    const b = e.body;
    if (laneOfEvent(e) !== lane) return false;
    // A wake it had set already said how that agent's turn ended.
    if (b.type === "wake.fired") return since(e) && (workerSid ? !!workerTitle && b.why.includes(`"${workerTitle}"`) : !!t.ev.body.mesh && b.why.includes(t.ev.body.mesh.toName));
    if (b.type !== "instruction" && b.type !== "mesh.held") return false;
    if (b.mesh?.re === t.key || (workerSid && b.peer?.fromSid === workerSid && b.peer.after === t.key)) if (!t.resumed || since(e)) return true;
    if (b.type === "mesh.held" || !since(e)) return false;
    return workerSid ? b.peer?.fromSid === workerSid : (!!b.mesh && b.mesh.kind !== "ask" && b.mesh.fromName !== "Friday" && t.lanes.includes(b.mesh.fromLane)) || (!!b.handoff && t.lanes.includes(b.handoff.fromLane));
  });
}

/** Work that reaches the giver another way: a task or a board task the same agent had from it, whose report is on its way. */
export function reportsAnyway(state: SessionState, from: string, t: HandedTell): boolean {
  if (state.board?.fromLane === from && state.board.tasks.some((x) => !!x.lane && t.lanes.includes(x.lane) && x.status !== "cancelled")) return true;
  return Object.values(meshOf(state).asks).some((a) => a.fromLane === from && t.lanes.includes(a.toLane) && (!a.reply || a.reply.seq > (t.got ?? t.ev).seq));
}

/** Every current member of `s` is a current member of `me`, so nobody in `me` learns from `s` what they couldn't read there themselves. */
export const within = (s: SessionState, me: SessionState): boolean => Object.entries(s.members).every(([id, m]) => m.removed || !!roleOf(me, id));
