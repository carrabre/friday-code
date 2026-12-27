import { hasUiChange } from "./preview-check.js";
import { MAIN_LANE, type DiffFile, type SessionEvent } from "./types.js";

/** What a recording is of: the files an agent's work changed, and the event that says so. */
export interface ShownWork {
  files: { path: string; status?: DiffFile["status"] }[];
  seq: number;
}

/** A commit of what a lane had changed: its change set is empty from here on, its work is not gone. */
const kept = (b: SessionEvent["body"]) => b.type === "folder.committed" || (b.type === "ship" && !!b.ship.prUrl) || (b.type === "split.combine" && b.view.state === "done");

/**
 * The newest work on a lane that a person can see on a page, committed or not (Arun, 2026-12-24: "do we have the proof clips and stuff for
 * the team runs??? ... its not popping up for me"). A thread's change set is what isn't committed yet, so the moment a job was committed
 * and its pull request opened there was nothing to record, and a team's run always ends so. A change taken back without a commit is no
 * work. The files a large change names past the ones it lists count too.
 */
export function shownWork(events: readonly SessionEvent[], lane = MAIN_LANE): ShownWork | null {
  let newest = true;
  let committed = false;
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if ((e.lane ?? MAIN_LANE) !== lane) continue;
    const b = e.body;
    if (kept(b)) committed = true;
    if (b.type !== "agent.diff") continue;
    const files = [...b.files.map((f) => ({ path: f.path, status: f.status })), ...(b.more ?? []).map((path) => ({ path }))];
    if ((newest || committed) && hasUiChange(files)) return { files, seq: e.seq };
    newest = false;
  }
  return null;
}

/** The threads whose work was brought together into this one, and the event that did it: null where nothing was. */
export function broughtIn(events: readonly SessionEvent[]): { sids: string[]; seq: number } | null {
  const seq = events.findLast((e) => e.body.type === "split.combine" && e.body.view.state === "done")?.seq;
  if (!seq) return null;
  return { sids: [...new Set(events.flatMap((e) => (e.body.type === "thread.started" && e.body.split ? [e.body.sid] : [])))], seq };
}
