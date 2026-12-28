import { openAsks, outdatedAsks } from "./outdated-asks.js";
import type { SessionState } from "./session/projection.js";
import type { ActorRef, SessionEvent } from "./types.js";

/**
 * When outdated asks (outdated-asks.ts) are looked for: as the work they were for is settled; as Friday starts, for what was settled
 * just as it closed; and as a session with an open ask is first read for a person since. Each is taken off in its session's log with
 * a line saying why. Never a message to the agent, so no turn ever starts from it.
 *
 * Starting reads only the sessions on a small kept list, those with an ask open when Friday closed, never every recent one's whole
 * log (test/boot-restore.test.ts, test/speed-budget.test.ts). One from before the list was kept isn't on it: `met` covers those, at
 * no reading of its own.
 */

const FRIDAY: ActorRef = { id: "friday", name: "Friday", kind: "system" };

/** What can end the work an ask was for. */
const SETTLES = new Set<SessionEvent["body"]["type"]>(["board.reviewed", "board.review", "board.done", "board.finished", "board.cancelled", "board.claimed", "board.posted", "pr.shepherd.ended"]);

/** What can open an ask, or take one off: whether its session belongs on the list is looked at again. */
const CHANGES = new Set<SessionEvent["body"]["type"]>(["engine.approval", "agent.question", "instruction", "instructions.delivered", "ask.cleared", "run.ended", "run.interrupt", "lane.removed"]);

/** The sessions with an ask open, kept between runs of Friday (a Redis set). */
export interface AskList {
  add: (sid: string) => Promise<unknown>;
  remove: (sid: string) => Promise<unknown>;
  all: () => Promise<string[]>;
}

export interface AskSweepDeps {
  state: (sid: string) => Promise<SessionState>;
  events: (sid: string) => Promise<SessionEvent[]>;
  /** SessionCore.clearAsk. */
  clear: (sid: string, a: { lane: string; of: number; why: string }, by: ActorRef) => Promise<boolean>;
  /** Kept only where Friday starts by looking (this computer's own); the hosted service has none. */
  list?: AskList;
}

export class AskSweep {
  constructor(private d: AskSweepDeps) {}
  /** Sessions looked at since this start because a person's page read them (met). */
  private seen = new Set<string>();
  private turn: Promise<unknown> = Promise.resolve();

  /** An event as it is written: what it settles is looked at again. */
  async hear(sid: string, ev: SessionEvent): Promise<void> {
    // An agent's own words may end on a question; a step of its work doesn't.
    if (CHANGES.has(ev.body.type) || (ev.body.type === "agent.message" && !ev.body.toolCalls.length)) await this.keep(sid);
    if (SETTLES.has(ev.body.type)) return void (await this.look(sid));
    if (ev.body.type !== "split.combine" || ev.body.view.state !== "done") return;
    for (const child of merged(ev)) await this.look(child);
  }

  /** Friday starting: the sessions an ask was open in, and no other. One with none left leaves the list. */
  async start(stop: () => boolean = () => false): Promise<void> {
    for (const sid of (await this.d.list?.all()) ?? []) {
      if (stop()) return;
      await this.look(sid);
      await this.keep(sid);
    }
  }

  /** A session's state just read for a person (their sessions listed, one opened): looked at once a start, one session at a time. */
  met(state: SessionState): Promise<unknown> {
    if (this.seen.has(state.id) || !openAsks(state).some((a) => !a.live)) return this.turn;
    this.seen.add(state.id);
    return (this.turn = this.turn.then(() => this.look(state.id)).then(() => this.keep(state.id)).catch(() => {}));
  }

  /** On the list while an ask is open. Looked at once more after taking it off, for one asked in between (store.ts settleLive). */
  private async keep(sid: string): Promise<void> {
    const list = this.d.list;
    if (!list) return;
    const open = async () => ((s) => !!s && openAsks(s).length > 0)(await this.d.state(sid).catch(() => null));
    if (await open()) return void (await list.add(sid));
    await list.remove(sid);
    if (await open()) await list.add(sid);
  }

  /** One session's asks: how many were taken off. */
  async look(sid: string): Promise<number> {
    const state = await this.d.state(sid).catch(() => null);
    if (!state || !openAsks(state).some((a) => !a.live)) return 0;
    const landed = state.options.parent ? landedAt(await this.d.events(state.options.parent).catch(() => []), sid) : undefined;
    let n = 0;
    for (const a of outdatedAsks(state, await this.d.events(sid), landed === undefined ? {} : { landed })) if (await this.d.clear(sid, a, FRIDAY)) n++;
    return n;
  }
}

const merged = (ev: SessionEvent): string[] => (ev.body.type === "split.combine" ? ev.body.view.steps.flatMap((s) => (s.kind === "merge" && s.mark === "done" && s.thread ? [s.thread.sid] : [])) : []);

/** When a linked thread's work was last brought into the one that opened it, and not taken back out. */
export function landedAt(parent: readonly SessionEvent[], sid: string): number | undefined {
  let at: number | undefined;
  let by = "";
  for (const e of parent) {
    if (e.body.type !== "split.combine") continue;
    if (e.body.view.state === "done" && merged(e).includes(sid)) (at = e.ts), (by = e.body.view.id);
    else if (e.body.view.state === "undone" && e.body.view.id === by) at = undefined;
  }
  return at;
}
