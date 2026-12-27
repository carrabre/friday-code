import { BOOKKEEPING } from "./keep-going.js";
import { MAIN_LANE, type SessionEvent } from "./types.js";

/**
 * Whether an agent did something or only talked. The guards on agents waking agents (agent-mesh.ts, app-tools.ts, team-away.ts)
 * are there for the second: a chain of five agents that each built, checked or fixed something is a pipeline, and its report has
 * to arrive; five that only passed words on are a loop.
 */

/** Friday's tools for talking to the others, waiting on them and looking at where they stand. */
const TALK = new Set([
  "message_agent", "message_team", "ask_agent", "reply_to_agent", "check_messages", "post_update", "wait_for_agent", "list_agents", "read_notes", "list_tasks",
  "wake_me_when", "assign_task", "steer_agent", "message_session", "ask_session", "read_session", "list_sessions", "search_sessions",
]);
/** Friday's own tools as each coding tool names them: mcp__friday__x, friday_x, friday.x, friday/x. */
const OURS = /^(?:mcp__)?friday(?:__|[_.:/])/i;

/** Whether a tool call is work: not talking to another agent, not its plan, and not looking a tool up. */
export function isWork(tool: string): boolean {
  const name = tool.replace(OURS, "");
  return !TALK.has(name) && !BOOKKEEPING.has(name) && !BOOKKEEPING.has(tool) && name !== "ToolSearch";
}

/** Something this event shows done: a tool run, files changed, a commit, a board task moved. */
export function showsWork(e: SessionEvent): boolean {
  const b = e.body;
  if (b.type === "agent.message") return b.toolCalls.some((c) => isWork(c.name));
  return b.type === "agent.diff" || b.type === "folder.committed" || b.type === "board.finished" || b.type === "board.posted";
}

/** Whether the agent on `lane` did any work after `from` (and before `to`). */
export function didWork(events: readonly SessionEvent[], lane: string, from: number, to = Infinity): boolean {
  return events.some((e) => e.seq > from && e.seq < to && (e.lane ?? MAIN_LANE) === lane && showsWork(e));
}
