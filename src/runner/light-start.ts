import { createHash } from "node:crypto";
import { open, readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { objectShape, readJson, writeAtomic } from "../safe-file.js";
import { logRoots } from "./all-usage.js";

/**
 * A lighter start for Claude Code (Arun, 2026-12-26: "every thread loads about 59k tokens before it does anything… Friday would load
 * only what fits the task").
 *
 * Claude Code puts a line for every connector tool, custom agent and skill it can find in front of each conversation and each
 * subagent. Measured here that day: 60.5k tokens, 26k of them for things not used in a month. What most conversations here use stays;
 * the rest is set aside for the thread and said to the agent in a line. A server is connected the moment it is needed, in the same
 * turn: a message names it, or the agent asks for it or for what it wants to do (USE_SERVER; "connect it when it is needed", Arun, the
 * same day). Nothing is changed in the person's own setup: it is all told to the Claude Code Friday starts.
 *
 * Only names and dates are taken from the transcripts, never what was said, and nothing leaves this computer.
 */

const DAY = 86_400_000;
/** How far back use is looked for. */
const USED = 30 * DAY;
/** The share of the month's conversations, in this folder or anywhere, that used a server for it to be there from the start. Listed, a
 *  server costs every conversation about 2.8k tokens' worth over its turns; connected when wanted, about 6.7k the once. */
const SHARE = 1 / 3;
/** Conversations that used a custom agent for it to stay everywhere; one that did in the same folder is enough there. */
const OFTEN = 3;
/** An agent added this lately stays, though nobody has used it yet. */
const NEW = 14 * DAY;
/** Fewer conversations than this to go by, and nothing is set aside: unused would only mean new here. */
const ENOUGH = 20;
const AGAIN = 60 * 60_000;
/** What Claude Code itself gives the skills' descriptions on a small model. Every name is listed whatever this is, and the ones used most keep their words. */
const SKILL_CHARS = "8000";
/** Tools of Claude Code's that do nothing in Friday (1.4k tokens): a card only its own apps draw (a review is then given in words), and a link for its own onboarding. */
const NOT_HERE = ["ReportFindings", "ShareOnboardingGuide"];
const CHUNK = 4 * 1024 * 1024;
/** A line longer than this (pictures pasted by the dozen) is passed over rather than held whole. */
const LONGEST = 64 * 1024 * 1024;

export interface Kit {
  v: 1;
  scanned: number;
  /** The last month's transcripts: how far each was read, and the servers (`claude_ai_Gmail`) and agents it called. */
  files: Record<string, { size: number; at: number; servers: string[]; agents: string[] }>;
  /** Servers Claude Code has said it had, by its own name for them. */
  seen: string[];
  /** The tools each server had when it was last listed, by the name its tools carry: what a need is matched with. */
  tools: Record<string, string[]>;
  /** What each conversation started with, by its id: it is started the same way for as long as it lasts, or its cached start is paid for again. */
  begun: Record<string, { at: number; set: string; on: string[] }>;
  /** What was aside for them, once for all that began alike. */
  sets: Record<string, Aside>;
}
const empty = (): Kit => ({ v: 1, scanned: 0, files: {}, seen: [], tools: {}, begun: {}, sets: {} });
const store = () => path.join(process.env.FRIDAY_STATE_DIR || path.join(homedir(), ".friday"), "light-start.json");

let kept: Promise<Kit> | null = null;
const load = () => (kept ??= readJson<Kit>(store(), (v) => (objectShape<Kit>(v)?.v === 1 ? { ...empty(), ...(v as Kit) } : null), empty));
let saving: Promise<unknown> = Promise.resolve();
/** One write after another, each of the whole as it is by then: two at once could leave the older one on disk. */
const save = (k: Kit) => (saving = saving.then(() => writeAtomic(store(), JSON.stringify(k), { mode: 0o600 })).catch(() => {}));

/** The server's name as its tools carry it. */
export const toolName = (server: string) => server.replace(/[^\w-]/g, "_");

const CALL = Buffer.from('"type":"tool_use"');
const AGENT = Buffer.from('"subagent_type":"');
/** The names a piece of transcript shows used. A quote inside what somebody wrote is escaped, so only real calls match. */
export function usedIn(b: Buffer, on: { server(n: string): void; agent(n: string): void }): void {
  for (let i = b.indexOf(CALL); i >= 0; i = b.indexOf(CALL, i + 1)) {
    const m = /^[^{]{0,160}?"name":"mcp__([^"]+?)__/.exec(b.toString("latin1", i, i + 320));
    if (m) on.server(m[1]!);
  }
  for (let i = b.indexOf(AGENT); i >= 0; i = b.indexOf(AGENT, i + 1)) {
    const from = i + AGENT.length;
    const to = b.indexOf(34, from);
    if (to > from && to - from < 200) on.agent(b.toString("utf8", from, to));
  }
}

const LISTED = Buffer.from('"addedNames":[');
const MOST_TOOLS = 80;
/** The servers' tools a piece of transcript says there were. */
export function toolsIn(b: Buffer, tools: Record<string, string[]>): void {
  for (let i = b.indexOf(LISTED); i >= 0; i = b.indexOf(LISTED, i + 1)) {
    const end = b.indexOf(93, i);
    // Inside what somebody wrote its quotes are escaped, so this is Claude Code's own.
    if (end < 0) return;
    const by: Record<string, string[]> = Object.create(null);
    for (const m of b.toString("latin1", i, end).matchAll(/"mcp__([\w-]+?)__([\w-]+)"/g)) (by[m[1]!] ??= []).push(m[2]!);
    for (const [s, l] of Object.entries(by)) if (!(s in Object.prototype)) tools[s] = l.slice(0, MOST_TOOLS);
  }
}

/** Reads what the transcripts have gained since the last look. */
async function scan(k: Kit, now: number): Promise<void> {
  const files: Kit["files"] = {};
  for (const root of await logRoots()) {
    if (root.tool !== "claude") continue;
    for (const e of await readdir(root.dir, { withFileTypes: true, recursive: true }).catch(() => [])) {
      if (!e.isFile() || !e.name.endsWith(".jsonl")) continue;
      const file = path.join(e.parentPath, e.name);
      const s = await stat(file).catch(() => null);
      if (!s || now - s.mtimeMs > USED) continue;
      const had = k.files[file];
      const whole = !had || s.size < had.at;
      let at = whole ? 0 : had.at;
      const servers = new Set(whole ? [] : had.servers);
      const agents = new Set(whole ? [] : had.agents);
      if (s.size > at) {
        const h = await open(file, "r").catch(() => null);
        if (!h) continue;
        try {
          let rest: Buffer = Buffer.alloc(0);
          for (let pos = at; pos < s.size; ) {
            const b = Buffer.allocUnsafe(rest.length + Math.min(CHUNK, s.size - pos));
            rest.copy(b);
            const { bytesRead } = await h.read(b, rest.length, b.length - rest.length, pos);
            if (!bytesRead) break;
            pos += bytesRead;
            const got = b.subarray(0, rest.length + bytesRead);
            const end = got.lastIndexOf(10) + 1;
            usedIn(got.subarray(0, end), { server: (n) => servers.add(n), agent: (n) => agents.add(n) });
            toolsIn(got.subarray(0, end), k.tools);
            rest = got.length - end > LONGEST ? Buffer.alloc(0) : Buffer.from(got.subarray(end));
            at = pos - rest.length;
          }
        } catch {
          // Gone or unreadable meanwhile: read again next time from where it got to.
        } finally {
          await h.close();
        }
      }
      files[file] = { size: s.size, at, servers: [...servers], agents: [...agents] };
    }
  }
  k.files = files;
  k.scanned = now;
}

let scanning: Promise<void> | null = null;
/** What this computer's history shows in use. Never waited for beyond the file: the first look runs beside the first threads. */
export async function kitNow(now = Date.now()): Promise<Kit> {
  const k = await load();
  if (now - k.scanned > AGAIN) void lookAgain(now);
  return k;
}
export function lookAgain(now = Date.now()): Promise<void> {
  return (scanning ??= load()
    .then(async (k) => (await scan(k, now), save(k)))
    .catch(() => {})
    .finally(() => (scanning = null)));
}

/** The servers a Claude Code said it had as it started. */
export async function sawServers(names: string[]): Promise<void> {
  const k = await load();
  const fresh = names.filter((n) => !k.seen.includes(n));
  if (!fresh.length) return;
  k.seen.push(...fresh);
  await save(k);
}
/** One that was just connected, and the tools it turned out to have. */
export async function sawTools(server: string, tools: string[]): Promise<void> {
  const k = await load();
  k.tools[toolName(server)] = tools.slice(0, MOST_TOOLS);
  await save(k);
}

/** How a conversation was begun, if Friday began it light. */
export async function begunAs(id: string): Promise<(Aside & { on: string[] }) | null> {
  const k = await load();
  const b = k.begun[id];
  const set = b && k.sets[b.set];
  return set ? { ...set, on: b.on } : null;
}
/** Kept for as long as a conversation is likely to be gone back to. */
export async function begins(id: string, a: Aside, on: string[], now = Date.now()): Promise<void> {
  const k = await load();
  const set = settingsTag(a);
  k.sets[set] = a;
  k.begun[id] = { at: now, set, on };
  for (const [x, b] of Object.entries(k.begun)) if (now - b.at > 90 * DAY) delete k.begun[x];
  const used = new Set(Object.values(k.begun).map((b) => b.set));
  for (const x of Object.keys(k.sets)) if (!used.has(x)) delete k.sets[x];
  await save(k);
}

export interface HelperFile {
  name: string;
  /** When the file was put there or last changed. */
  at: number;
}
/** The person's own custom agents (~/.claude/agents). A project's are its team's, and always stay. */
export async function helperFiles(home: string): Promise<HelperFile[]> {
  const dir = path.join(home, "agents");
  const out: HelperFile[] = [];
  for (const e of await readdir(dir, { withFileTypes: true, recursive: true }).catch(() => [])) {
    if (!e.name.endsWith(".md")) continue;
    const file = path.join(e.parentPath, e.name);
    const [s, text] = await Promise.all([stat(file).catch(() => null), readFile(file, "utf8").catch(() => "")]);
    const name = /^---\r?\n[\s\S]*?^name:[ \t]*(.+?)[ \t]*$/m.exec(text)?.[1]?.replace(/^(["'])(.*)\1$/, "$2");
    if (s && name) out.push({ name, at: Math.max(s.mtimeMs, s.birthtimeMs || 0) });
  }
  return out;
}

export interface Aside {
  servers: string[];
  agents: string[];
}
/** Claude Code's folder of transcripts for a project's folder. */
const folderOf = (cwd: string) => cwd.replace(/[^A-Za-z0-9]/g, "-");
/** What goes unlisted: not what most conversations use. `keep`: the project's own, and Friday's. */
export function setAside(k: Kit, helpers: HelperFile[], servers: string[], keep: Set<string>, cwd: string, now: number): Aside {
  // A subagent's transcript is in a folder of its conversation's.
  const threads = new Set<string>();
  const uses = { servers: new Map<string, Set<string>>(), agents: new Map<string, Set<string>>() };
  const here = { threads: new Set<string>(), uses: new Map<string, Set<string>>() };
  const add = (m: Map<string, Set<string>>, n: string, thread: string) => void (m.get(n) ?? m.set(n, new Set()).get(n)!).add(thread);
  for (const [file, f] of Object.entries(k.files)) {
    const thread = file.replace(/\.jsonl$/, "").replace(/[\\/]subagents[\\/].*$/, "");
    threads.add(thread);
    const mine = thread.split(/[\\/]/).includes(folderOf(cwd));
    if (mine) here.threads.add(thread);
    for (const kind of ["servers", "agents"] as const)
      for (const n of f[kind]) {
        if (mine) add(here.uses, `${kind} ${n}`, thread);
        add(uses[kind], n, thread);
      }
  }
  if (threads.size < ENOUGH) return { servers: [], agents: [] };
  const usual = (n: string) => (uses.servers.get(n)?.size ?? 0) >= threads.size * SHARE || (here.uses.get(`servers ${n}`)?.size ?? 0) >= Math.max(1, here.threads.size * SHARE);
  const idle = (n: string) => (uses.agents.get(n)?.size ?? 0) < OFTEN && !here.uses.has(`agents ${n}`);
  return {
    servers: [...new Set(servers)].filter((n) => !keep.has(n) && !keep.has(toolName(n)) && !usual(toolName(n))).sort(),
    agents: helpers.filter((h) => !keep.has(h.name) && idle(h.name) && now - h.at > NEW).map((h) => h.name).sort(),
  };
}

/** A name as a person would type it: "claude.ai Clinical Trials" is Clinical Trials, "plugin:paradev:paradev" is paradev. */
export const spoken = (name: string) => name.replace(/^claude\.ai /, "").replace(/^plugin:.*:/, "");
const flat = (s: string) => ` ${s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
/** Servers called by a word any task may have ("render the list", "an edge case"): meant only with a capital, or said to be a server. */
const EVERYDAY = new Set(["render", "edge", "paper", "box", "linear", "canvas", "meetings", "make"]);
/** Those of `names` the text speaks of. `asked`: the text is a name somebody gave, not a sentence. */
export function namedIn(text: string, names: string[], asked = false): string[] {
  const t = flat(text);
  return names.filter((n) => {
    const said = spoken(n);
    const word = flat(said).trim();
    if (!word || !t.includes(` ${word} `)) return false;
    if (asked || !EVERYDAY.has(word)) return true;
    return new RegExp(`(^|[^\\w])${word[0]!.toUpperCase()}${word.slice(1)}(?![\\w])`).test(text) || new RegExp(` ${word} (mcp|server|connector|tools?|app|account) `).test(t);
  });
}

/** Words that say nothing of which server is meant. */
const COMMON = new Set("a an and any at by for from get in into it list me my of on or search find read look need please some that the their them this to tool tools server use using want what with".split(" "));
const words = (s: string) => new Set(s.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().split(/[^\p{L}\p{N}]+/u).map((w) => w.replace(/(?<=..)s$/, "")).filter((w) => w.length > 1 && !COMMON.has(w)));
/** Which of the servers a need speaks of, by their names and their tools' names, the likeliest first: a word few of them have says more. */
export function fitting(need: string, servers: string[], tools: Kit["tools"]): { server: string; score: number }[] {
  const has = servers.map((server) => ({ server, of: words([spoken(server), ...(tools[toolName(server)] ?? [])].join(" ")) }));
  return has
    .map(({ server, of }) => ({ server, score: [...words(need)].reduce((n, w) => n + (of.has(w) ? 1 / has.filter((h) => h.of.has(w)).length : 0), 0) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
}

export const USE_SERVER = {
  name: "use_server",
  description: "Connect one of the person's own servers that is set aside to keep this thread light. Its tools are there at once, in this same turn.",
  inputSchema: { type: "object", properties: { name: { type: "string", description: "The server, as your notes name it, or in a few words what you need one for." } }, required: ["name"], additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
};

/** What the agent is told of it: "" when nothing is aside. */
export function asideNote(a: Aside, helpersDir: string): string {
  const lines = [
    a.servers.length ? `servers ${[...new Map(a.servers.map((n) => [spoken(n).toLowerCase(), spoken(n)])).values()].join(", ")} (when the task needs one, connect it with Friday's use_server: it is there at once)` : "",
    a.agents.length ? `${a.agents.length} custom agents in ${helpersDir} (to use one, give its file to a general-purpose agent as its instructions)` : "",
  ].filter(Boolean);
  return lines.length ? `Set aside to keep this thread light, and still the person's to use: ${lines.join("; ")}.` : "";
}

/** Friday's settings for the tool (its hooks, JSON or null) with the agents that are aside added. The servers aren't in it: refused as it
 *  starts, one couldn't be connected until the next start (spawn-cli.ts WarmClaude.without). */
export function lightSettings(base: Record<string, unknown> | null, agents: string[], trimSkills: boolean): Record<string, unknown> | null {
  if (!agents.length && !trimSkills) return base;
  return {
    ...(base ?? {}),
    permissions: { deny: [...NOT_HERE, ...agents.map((n) => `Agent(${n})`)] },
    ...(trimSkills ? { env: { SLASH_COMMAND_TOOL_CHAR_BUDGET: SKILL_CHARS } } : {}),
  };
}

/** A short name for what a settings file holds: a kept Claude Code is used again only while it would be started the same way. */
export const settingsTag = (s: unknown) => createHash("sha1").update(JSON.stringify(s)).digest("hex").slice(0, 10);

const json = async (f: string) => readFile(f, "utf8").then((t) => JSON.parse(t) as Record<string, any>).catch(() => null);
/** The person's own setup of the tool: connectors it has had, and whether they set the skills' room themselves. */
export async function claudeSetup(home: string, configFile: string): Promise<{ connectors: string[]; skillRoom: boolean }> {
  const [config, settings] = await Promise.all([json(configFile), json(path.join(home, "settings.json"))]);
  const list: unknown = config?.claudeAiMcpEverConnected;
  return {
    connectors: Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [],
    skillRoom: !!process.env.SLASH_COMMAND_TOOL_CHAR_BUDGET || settings?.skillListingBudgetFraction !== undefined || settings?.env?.SLASH_COMMAND_TOOL_CHAR_BUDGET !== undefined,
  };
}
