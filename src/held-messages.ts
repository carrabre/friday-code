import { showsWork } from "./did-work.js";
import { READ_HOPS, readHolds } from "./looking.js";
import { MAIN_LANE, type MeshNote, type PeerNote, type SessionEvent } from "./types.js";

/**
 * Messages between agents that a guard held back (agent-mesh.ts send, app-tools.ts and peers.ts for another session): kept in the
 * receiver's log (mesh.held) and handed over by Friday once what held them is over (mesh.released), in the same write as the
 * messages themselves, so a restart neither loses one nor sends one twice. A guard used to turn the message away for good: a
 * finished report was gone, and the agent it was for slept until a person carried it over by hand (2026-12-24, six apps).
 */

/**
 * What holds it:
 * - `chain`: agents woke each other several times in a row with no work done in between;
 * - `loop`: these two went back and forth with no work done;
 * - `reading`: many in a row from agents that only read, with nothing changed on the way (looking.ts);
 * - `pair`, `run`: a lot of messages between two of them, or from one turn;
 * - `limit`: the receiver is out of usage;
 * - `answer`: the receiver waits on an answer from the sender;
 * - `stopped`: word that a person stopped the work it gave out: read when it next runs, and never what starts it.
 */
export type HoldWhy = "chain" | "loop" | "reading" | "pair" | "run" | "limit" | "answer" | "stopped";

export interface HeldMessage {
  id: string;
  lane: string;
  seq: number;
  ts: number;
  why: HoldWhy;
  /** When it goes at the latest (not `limit`, which goes when the limit lifts). */
  until: number;
  text: string;
  mesh?: MeshNote;
  peer?: PeerNote;
}

const MINUTE = 60_000;
/** How long a turn's extra messages wait when nothing sooner lets them go (the turn's end does, inside a session). */
export const RUN_HOLD_MS = 2 * MINUTE;
export const ANSWER_HOLD_MS = 10 * MINUTE;
const IDLE_HOLD_MS = 10 * MINUTE;
const IDLE_HOLD_MAX_MS = 6 * 60 * MINUTE;

/**
 * How long a message with no work behind it waits: ten minutes, then twice as long each time since anyone here last did any work or a
 * person wrote, up to six hours. Nothing is lost, and two agents going round in circles come down to a few turns a night.
 */
export function idleHold(events: readonly SessionEvent[]): number {
  let n = 0;
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (showsWork(e) || (e.body.type === "instruction" && e.actor.kind === "human")) break;
    if (e.body.type === "mesh.held" && (e.body.why === "chain" || e.body.why === "loop")) n++;
  }
  return waitAfter(n);
}
const waitAfter = (n: number) => Math.min(IDLE_HOLD_MAX_MS, IDLE_HOLD_MS * 2 ** n);

/** The same growing wait for agents that only read, counted since any of `lanes` last changed something or heard from a person. */
export const readHold = (events: readonly SessionEvent[], lanes: readonly string[]): number => waitAfter(readHolds(events, lanes));

/** When the oldest of `times` (within `windowMs`) that must leave the window has left it, so that fewer than `max` are in it. */
export function roomAt(times: readonly number[], max: number, windowMs: number): number {
  const oldest = [...times].sort((a, b) => a - b).at(-max);
  return (oldest ?? 0) + windowMs;
}

/** Said with every such word: the person's Stop is theirs, and handing the work out again undoes it (2026-12-24 review). */
export const LEAVE_STOPPED = "The person stopped it, so don't hand this out again, to it or anyone else, unless they ask.";

/** Said when a message is longer than one holds: cut short without a word, its reader took the part it got for all of it. */
export const tooLong = (n: number, max: number): string =>
  `That is ${n.toLocaleString("en-US")} characters, and a message holds ${max.toLocaleString("en-US")}. Nothing was sent. Say it shorter, or put the details in a file in the project and say where it is.`;

/** Said to the agent that sent it: kept, not refused, so it neither sends it again nor tells the person it was lost. */
export function heldText(toName: string, why: HoldWhy, extra = ""): string {
  const when: Record<HoldWhy, string> = {
    chain: `several agents in a row have woken each other with no work done in between, so ${toName} gets it a little later, or as soon as it next works`,
    loop: `you two have gone back and forth with no work done in between, so ${toName} gets it a little later, or as soon as it next works`,
    reading: `the agents here have passed messages on for a while with nothing changed in between, so ${toName} gets it a little later, or as soon as it next works`,
    pair: `you two have sent each other a lot in the last 20 minutes, so ${toName} gets it in a few minutes, or as soon as it next works`,
    run: `this turn has sent a lot of messages, so ${toName} gets the rest together when your turn ends`,
    limit: `${toName} gets it when its usage limit lifts`,
    stopped: `${toName} gets it when it next works`,
    answer: `${toName} is waiting on an answer from you, so it gets this right after`,
  };
  return `Held, it will arrive: ${when[why]}.${extra ? ` ${extra}` : ""} Friday delivers it by itself: don't send it again.`;
}

/**
 * What holds a message to another session, if anything: the same guards as inside one (agent-mesh.ts send). `mine` is the sender's log and
 * `theirs` the receiver's; `out`, when the receiver is out of usage, says until when.
 */
export function peerHold(o: { mine: readonly SessionEvent[]; theirs: readonly SessionEvent[]; other: string; lane: string; /** The receiver's lane, and how many in a row led here from agents that only read (looking.ts). */ to: string; looked: number; runSince: number; hop: number; maxHops: number; maxExchanges: number; windowMs: number; maxPerRun: number; out?: { until: number | null } | undefined; now: number }): { why: HoldWhy; until: number } | null {
  if (o.out) return { why: "limit", until: o.out.until ?? o.now + 60 * MINUTE };
  if (o.hop > o.maxHops) return { why: "chain", until: o.now + idleHold(o.theirs) };
  if (o.looked > READ_HOPS) return { why: "reading", until: o.now + waitAfter(readHolds(o.theirs, [o.to]) + readHolds(o.mine, [o.lane])) };
  const lately = o.mine.filter((e) => e.ts >= o.now - o.windowMs && ((e.body.type === "peer.sent" && e.body.to.sid === o.other) || (e.body.type === "instruction" && e.body.peer?.fromSid === o.other)));
  if (lately.length >= o.maxExchanges) return { why: "pair", until: roomAt(lately.map((e) => e.ts), o.maxExchanges, o.windowMs) };
  const run = o.mine.filter((e) => e.seq > o.runSince && (e.lane ?? MAIN_LANE) === o.lane && e.body.type === "peer.sent");
  return run.length >= o.maxPerRun ? { why: "run", until: o.now + RUN_HOLD_MS } : null;
}

/** Whether the same words from the same agent already wait for `lane`. */
export function alreadyHeld(held: Record<string, HeldMessage> | undefined, lane: string, from: { lane: string; sid?: string }, text: string): HeldMessage | undefined {
  return Object.values(held ?? {}).find((h) => h.lane === lane && h.text === text && (h.peer ? h.peer.fromSid === from.sid && h.peer.fromLane === from.lane : !from.sid && h.mesh?.fromLane === from.lane));
}

/** How long ago a message was written, for its head, when that is long enough to matter. */
export function writtenAgo(sentAt: number | undefined, now = Date.now()): string {
  const mins = sentAt ? Math.round((now - sentAt) / MINUTE) : 0;
  if (mins < 2) return "";
  return mins < 90 ? ` It was written ${mins} minutes ago.` : ` It was written about ${Math.round(mins / 60)} hours ago.`;
}
