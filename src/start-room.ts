import { cpus, totalmem } from "node:os";
import { loaded } from "./check-queue.js";
import { runningRoom } from "./groups.js";

/**
 * How many agents Friday starts by itself in one look of its clocks (app.ts tickTalk, tickWakes, tickResumes): after a night asleep
 * everything held, due or untold came in one pass, and started every agent at the same moment. As many as the computer has room for,
 * by the rule linked threads start by (groups.ts runningRoom), and one while it is overloaded; the rest stay where they are kept and go
 * in the next look. Never none, so nothing waits for good behind long work.
 */

/** Agents this computer has room to run at once. FRIDAY_GROUP_ROOM is for measuring (e2e/local-many-threads.spec.ts). */
export const computerRoom = (): number => Number(process.env.FRIDAY_GROUP_ROOM) || runningRoom(totalmem() / 2 ** 30, cpus().length);

export class StartRoom {
  private readonly given = new Set<string>();
  constructor(private left: number) {}

  /** The room now, with `running` agents at work. */
  static now(running: number, busy: () => boolean = loaded, room = computerRoom()): StartRoom {
    return new StartRoom(busy() ? 1 : Math.max(1, room - running));
  }

  /** Whether the agent on `lane` may be woken in this look. One at work already, or woken in it before, takes no more room. */
  may(sid: string, lane: string, running: boolean): boolean {
    const key = `${sid} ${lane}`;
    if (running || this.given.has(key)) return true;
    if (this.left <= 0) return false;
    this.left--;
    this.given.add(key);
    return true;
  }
}
