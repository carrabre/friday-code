import { classOfWords } from "./command-class.js";
import { lexLine } from "./command-shape.js";
import { isWork } from "./did-work.js";
import { looks } from "./mesh-rules.js";
import { MAIN_LANE, type SessionEvent } from "./types.js";

/**
 * Agents that only read. Reading is work, so it lets a chain of agents go on (did-work.ts): a review that changes nothing is a real
 * step. But two agents that each read one file a turn and write to each other went on for good, 60 messages of 60, on the person's
 * usage (2026-12-24 review). So there is a second, higher ceiling on what comes of nothing but reading: how many messages in a row
 * led here with nothing changed on the way, no file, no command that does more than look, no commit, no board task moved, no word
 * from a person. Past it messages wait, longer each time (held-messages.ts), and none is lost.
 */

/** Messages in a row, each from an agent that only read, before the next one waits. A coordinator walking work past six reviewers and back is twelve. */
export const READ_HOPS = 16;
/** Messages between the same two with nothing changed by anyone here, before the next one waits: several at once don't make a chain. */
export const READ_PAIR = 24;

const FRIDAYS = /^(?:mcp__)?friday(?:__|[_.:/])/i;
/** Tools that look, as the session names every coding tool's (runner/adapters.ts) and as some name their own. */
const LOOKING = new Set([
  "read", "search", "web_search", "web_fetch", "grep", "glob", "ls", "list_dir", "list_directory", "view", "open", "find",
  "read_file", "read_many_files", "list_files", "search_code", "fetch_url", "read_background", "show_preview", "use_skill",
  "websearch", "webfetch", "notebookread", "bashoutput", "taskoutput", "skill", "codebase_search", "file_search", "grep_search", "readlints", "read_lints",
]);
/** A connector's tool by its verb: mcp__github__list_issues. */
const LOOKING_VERB = /^(?:get|list|search|read|find|fetch|view|describe|query|show|check|lookup|count|download|browse|inspect|screenshot|snapshot)(?:[_-]|$|(?=[A-Z]))/;
const SHELL = new Set(["shell", "bash", "powershell", "run_command", "run_terminal_cmd", "exec_command", "terminal"]);

/** Whether a command line only looks: every part of it, and nothing written. What can't be read for certain is taken to change something. */
export function onlyLooks(command: string): boolean {
  const lines = command.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  return lines.length > 0 && lines.every((line) => {
    const l = lexLine(line);
    if (!l) return false;
    return l.pieces.every(({ words }) => {
      // A command run inside it ("$(…)") could be anything; a plain variable is only a name filled in.
      if (words.some((w) => w.expands && /\$\(|`/.test(w.text)) || words[0]?.expands) return false;
      const w = words.map((x) => x.text);
      const [bin = "", a = "", b = ""] = w;
      if (/^(?:sleep|jq|nl|less|more|column|tac|cksum|md5|md5sum|shasum|sha256sum|ps|lsof|exit|Get-ChildItem|Get-Content|Select-String|dir|type|findstr|where)$/i.test(bin)) return true;
      if (bin === "awk") return !w.some((x) => /[>|]|system\s*\(|^-i/.test(x));
      if (bin === "git" && a === "-C") return classOfWords(["git", ...w.slice(3)]) === "read";
      if (bin === "git" && a === "fetch") return true;
      if (bin === "gh") return a === "api" ? !w.some((x) => /^(?:-X|-f|-F|--method|--field|--raw-field|--input)/.test(x)) : /^(?:view|list|diff|status|checks|watch)$/.test(b);
      return classOfWords(w) === "read";
    });
  });
}

function parsed(raw: string): Record<string, unknown> {
  try {
    const v = JSON.parse(raw || "{}") as unknown;
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Whether a tool call changes something, or may: not talk, a plan, or a look. */
export function callChanges(name: string, args: string): boolean {
  if (!isWork(name)) return false;
  const bare = name.replace(FRIDAYS, "");
  if (SHELL.has(bare.toLowerCase())) {
    const a = parsed(args);
    const line = a.command ?? a.cmd;
    return !(typeof line === "string" && onlyLooks(line));
  }
  if (LOOKING.has(bare.toLowerCase())) return false;
  if (bare !== name) return !looks(bare, parsed(args));
  const mcp = /^mcp__.+?__(.+)$/.exec(name);
  return !(mcp && LOOKING_VERB.test(mcp[1]!));
}

const known = new WeakMap<SessionEvent, boolean>();
/** Whether this event shows something changed. A diff is what its folder holds, said again each turn: compared by the caller. */
function changed(e: SessionEvent): boolean {
  const b = e.body;
  if (b.type === "folder.committed" || b.type === "board.finished" || b.type === "board.posted") return true;
  if (b.type !== "agent.message" || !b.toolCalls.length) return false;
  let v = known.get(e);
  if (v === undefined) known.set(e, (v = b.toolCalls.some((c) => callChanges(c.name, c.arguments))));
  return v;
}

export interface Looked {
  /** How many agent-to-agent messages in a row led to what `lane` does now, with nothing changed on the way. */
  depth(lane: string): number;
  /** The last event on `lane` that changed something, or a person's word to it. */
  since(lane: string): number;
  /** The last such event anywhere in the session. */
  anywhere: number;
}

/** The log read once, for how long the agents here have only read. */
export function looked(events: readonly SessionEvent[]): Looked {
  const depth = new Map<string, number>();
  const last = new Map<string, number>();
  const diffs = new Map<string, string>();
  /** What each waiting instruction carries. */
  const carried = new Map<number, number>();
  /** Lanes whose turn hasn't been given its messages yet, and those that changed something in it. */
  const opening = new Set<string>();
  const moved = new Set<string>();
  let anywhere = 0;
  const at = (l: string) => depth.get(l) ?? 0;
  for (const e of events) {
    const lane = e.lane ?? MAIN_LANE;
    const b = e.body;
    let change = false;
    if (b.type === "instruction") {
      const person = e.actor.kind === "human";
      // A person's word, or a routine they set going, starts afresh; Friday's own word to carry on goes on from where the agent was.
      if (person || (b.ownTurn && b.hop === undefined && !b.mesh && !b.peer)) carried.set(e.seq, 0);
      // The board's report: a task moved. Friday's own word to an agent, said from its lane, is no step between two.
      else if (b.mesh) carried.set(e.seq, b.mesh.batch && b.mesh.fromName === "The board" ? 0 : at(b.mesh.fromLane) + (b.mesh.fromLane === lane ? 0 : 1));
      else if (b.peer) carried.set(e.seq, b.peer.looked ?? 1);
      else carried.set(e.seq, at(b.handoff?.fromLane ?? lane));
      if (person) (last.set(lane, e.seq), (anywhere = e.seq));
    } else if (b.type === "run.started") (opening.add(lane), moved.delete(lane));
    else if (b.type === "instructions.delivered") {
      const given = b.seqs.flatMap((q) => ((v) => (v === undefined ? [] : [v]))(carried.get(q)));
      for (const q of b.seqs) carried.delete(q);
      if (!given.length) continue;
      const most = given.includes(0) ? 0 : Math.max(...given);
      depth.set(lane, opening.delete(lane) ? most : moved.has(lane) || !most ? 0 : Math.max(at(lane), most));
    } else if (b.type === "agent.diff") {
      const now = JSON.stringify([b.files, b.more, b.rest]);
      change = now !== (diffs.get(lane) ?? JSON.stringify([[], undefined, undefined]));
      diffs.set(lane, now);
    } else change = changed(e);
    if (!change) continue;
    depth.set(lane, 0);
    moved.add(lane);
    last.set(lane, e.seq);
    anywhere = e.seq;
  }
  return { depth: at, since: (l) => last.get(l) ?? 0, anywhere };
}

/** Whether the next message from `from` to `to`, both in this session, is past the ceiling on reading only. */
export function readsOnly(events: readonly SessionEvent[], from: string, to: string): boolean {
  const l = looked(events);
  if (l.depth(from) + 1 > READ_HOPS) return true;
  const between = events.filter((e) => {
    if (e.seq <= l.anywhere || e.body.type !== "instruction" || !e.body.mesh) return false;
    const lane = e.lane ?? MAIN_LANE;
    return (lane === to && e.body.mesh.fromLane === from) || (lane === from && e.body.mesh.fromLane === to);
  });
  return between.length >= READ_PAIR;
}

/** How many messages to or from these agents were held for this since any of them changed something or heard from a person. */
export function readHolds(events: readonly SessionEvent[], lanes: readonly string[]): number {
  const l = looked(events);
  const from = Math.max(0, ...lanes.map((x) => l.since(x)));
  return events.filter((e) => e.seq > from && e.body.type === "mesh.held" && e.body.why === "reading" && (lanes.includes(e.lane ?? MAIN_LANE) || (!!e.body.mesh && lanes.includes(e.body.mesh.fromLane)))).length;
}
