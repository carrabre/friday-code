// What the Telegram and Discord tests share: a home of its own, a Friday with two crew mates whose tools never start (their turns
// are written into the log as a tool's would be), and everything Friday printed, to look for the token in.
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { EventBody } from "../src/types.js";

const root = await mkdtemp(path.join(tmpdir(), "friday-chat-"));
process.env.HOME = path.join(root, "home");
process.env.USERPROFILE = process.env.HOME;
process.env.FRIDAY_HOME = path.join(process.env.HOME, ".friday");
process.env.FRIDAY_STATE_DIR = path.join(root, "state");
process.env.FRIDAY_NO_TELEMETRY = "1";
process.env.FRIDAY_TEAMMATES_DRY = "1";
process.env.FRIDAY_EDITION = "local";
process.env.FRIDAY_CHAT_ASK_MS = "50";
process.env.FRIDAY_CHANNELS_HANDOFF_MS = "200";
await mkdir(process.env.HOME, { recursive: true });

/** Everything this process printed. */
export const printed: string[] = [];
for (const k of ["log", "error", "warn", "info"] as const) {
  const real = console[k].bind(console);
  console[k] = (...a: unknown[]) => (printed.push(a.map((x) => (x instanceof Error ? `${x.stack} ${String(x.cause)}` : typeof x === "string" ? x : JSON.stringify(x))).join(" ")), real(...a));
}

export async function until<T>(f: () => T | Promise<T>, what: string, ms = 15_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await f();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}
export const quiet = (ms = 400) => new Promise((r) => setTimeout(r, ms));

let homes = 0;
export const newHome = async () => {
  const home = path.join(root, `friday-${++homes}`);
  await mkdir(home, { recursive: true });
  return home;
};
export const cleanUp = () => rm(root, { recursive: true, force: true, maxRetries: 3 });

export async function friday(home: string) {
  const { createApp } = await import("../src/app.js");
  const { localKV } = await import("../src/local/kv.js");
  const { NO_MODELS } = await import("../src/local/no-models.js");
  const kv = await localKV(home);
  const app = await createApp({ port: 0, redisUrl: "", prefix: "friday:", secret: "s", driverGraceMs: 15_000, llm: NO_MODELS, dataDir: path.join(home, "uploads"), local: { redis: kv.redis, sub: kv.sub, user: { id: "local", name: "Ada" }, channels: path.join(home, "channels.json") }, teammatesHome: home });
  const call = async (p: string, body?: unknown) => {
    const r = await fetch(app.url + p, { headers: { "content-type": "application/json", "x-friday-local": "1" }, ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }) });
    return { status: r.status, body: (await r.json()) as any };
  };
  const hire = async (name: string) => {
    const r = await call("/api/teammates", { name, role: "Helps.", tool: "claude", folder: path.join(home, name) });
    return { sid: r.body.sid as string, lane: (r.body.teammates as { name: string; lane: string }[]).find((t) => t.name === name)!.lane };
  };
  const agent = { kind: "agent", id: "agent", name: "Claude Code" } as const;
  const add = async (m: { sid: string; lane: string }, body: EventBody) => {
    const r = await app.store.append(m.sid, agent, body, { lane: m.lane });
    if (!r.ok) throw new Error("not appended");
    return r.seq;
  };
  const said = async (m: { sid: string; lane: string }) => (await app.store.events(m.sid)).filter((e) => e.lane === m.lane && e.body.type === "instruction").map((e) => ({ seq: e.seq, via: e.actor.via, by: e.actor.id, kind: e.actor.kind, ...(e.body as { text: string; attachments?: { id: string; name: string; size: number }[]; approval?: { id: string; approve: boolean }; answers?: number }) }));
  /** The mate's turn on everything waiting for it: started, told, and (with `text`) its answer and the end. */
  const begin = async (m: { sid: string; lane: string }) => {
    const seqs = (await app.store.state(m.sid)).lanePending[m.lane] ?? [];
    await add(m, { type: "run.started" } as EventBody);
    if (seqs.length) await add(m, { type: "instructions.delivered", seqs: [...seqs] } as EventBody);
  };
  const end = async (m: { sid: string; lane: string }, text: string, outcome: "done" | "waiting" | "error" = "done", error?: string) => {
    if (text) await add(m, { type: "agent.message", text, toolCalls: [] } as unknown as EventBody);
    await add(m, { type: "run.ended", outcome, ...(error ? { error } : {}) } as EventBody);
  };
  const turn = async (m: { sid: string; lane: string }, text: string) => (await begin(m), await end(m, text));
  return { app, kv, call, hire, add, said, begin, end, turn, close: async () => (await app.close(), await kv.close()) };
}
export type Friday = Awaited<ReturnType<typeof friday>>;
