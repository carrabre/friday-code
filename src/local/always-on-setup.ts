import { randomBytes } from "node:crypto";
import type http from "node:http";
import path from "node:path";
import type { MovePlan } from "../crew-move.js";
import { objectShape, readJson as readFileJson, updateJson } from "../safe-file.js";
import type { AddJob, HostView, Probe } from "./hosts.js";

/**
 * "Keep working when this computer sleeps", on a computer that is always on (Arun, 2026-12-26: a setup a person who isn't technical
 * can finish). One thread through what was there in pieces: the machine looked over (hosts.ts probe), Friday put there (Hosts.add),
 * its coding tools asked about (crew-home.ts plan), then the person asked. The move itself is crew-home.ts's.
 *
 * It runs here, not in the page: the window can be closed and opened again. What was picked and how far it got is kept in
 * `always-on-setup.json`, so after a restart it says where it stopped and carries on from there when asked. Every step can be done
 * again without harm: a machine already set up is found so.
 *
 * Never a coding tool's sign-in: one that is signed out there is said, with how to sign in on that computer.
 */

export interface SetupHosts {
  list(): Promise<HostView[]>;
  add(ssh: string, label?: string, update?: string): AddJob | { error: string };
  job(id: string): AddJob | null;
  probe(ssh: string): Promise<Probe>;
  sshHosts(): Promise<string[]>;
  kick(id?: string): void;
  holds?: (id: string) => Promise<string | null>;
}

export type SetupStepId = "reach" | "room" | "install" | "tools";
export interface SetupStep {
  id: SetupStepId;
  state: "waiting" | "doing" | "done" | "failed" | "needs";
  text: string;
}
/** running: at work; ask: ready, the person says yes to the move; needs: waits on something they do there; failed; stopped: Friday closed on the way. */
export type SetupStage = "running" | "ask" | "needs" | "failed" | "stopped";
export interface SetupView {
  id: string;
  ssh: string;
  label: string;
  /** Its id once it is one of the person's computers. */
  host?: string;
  stage: SetupStage;
  steps: SetupStep[];
  /** What went wrong, or what to do there, in words. */
  error?: string;
  /** What the next press is called. */
  next?: string;
  /** Lines to run on the other computer, one for each coding tool signed out. */
  commands?: string[];
  /** Worth knowing, not in the way (it goes to sleep by itself). */
  warn?: string;
  plan?: MovePlan;
}

type Kept = { id: string; ssh: string; label: string; step: SetupStepId; stage: SetupStage; error?: string };
type File = { setup?: Kept };

const ORDER: SetupStepId[] = ["reach", "room", "install", "tools"];
const words = (label: string): Record<SetupStepId, string> => ({
  reach: `Reaching ${label}`,
  room: "Checking its disk and what it has",
  install: "Installing Friday there",
  tools: "Checking your coding tools are signed in there",
});

/** 0.4.9 before 0.4.24; false when either isn't a version. */
export function olderVersion(a: string | undefined, b: string | undefined): boolean {
  const n = (v = "") => /^(\d+)\.(\d+)\.(\d+)/.exec(v)?.slice(1).map(Number);
  const [x, y] = [n(a), n(b)];
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! < y[i]!;
  return false;
}

export class AlwaysOnSetup {
  private now: SetupView | null = null;
  private loaded: Promise<void> | null = null;
  private readonly file: string;
  private readonly wait: number;

  constructor(
    private readonly d: {
      dir: string;
      hosts: SetupHosts;
      plan(hostId: string): Promise<MovePlan | { error: string }>;
      /** Why the crew can't leave this computer, or null. */
      ready(): Promise<string | null>;
      version?(): Promise<string>;
      log?: (line: string) => void;
      /** Between looks at a job or a link (ms), for the tests. */
      wait?: number;
    },
  ) {
    this.file = path.join(d.dir, "always-on-setup.json");
    this.wait = d.wait ?? 500;
  }

  private load(): Promise<void> {
    return (this.loaded ??= readFileJson(this.file, (v) => objectShape<File>(v), () => ({}) as File)
      .catch(() => ({}) as File)
      .then(({ setup: k }) => {
        if (!k || this.now || typeof k.ssh !== "string" || !ORDER.includes(k.step)) return;
        // Kept from before a restart: nothing of it is running, and it is not started again until asked.
        const at = ORDER.indexOf(k.step);
        const t = words(k.label);
        const failed = k.stage === "failed" || k.stage === "needs";
        this.now = {
          id: k.id,
          ssh: k.ssh,
          label: k.label,
          stage: failed ? k.stage : "stopped",
          steps: ORDER.map((id, i) => ({ id, text: t[id], state: i < at || k.stage === "ask" ? "done" : i === at ? (k.stage === "failed" ? "failed" : k.stage === "needs" ? "needs" : "waiting") : "waiting" })),
          error: failed ? k.error : k.stage === "ask" ? `${k.label} is set up. Your crew hasn't moved yet.` : "Friday closed before this finished. It carries on from here.",
          next: failed ? "Try again" : "Carry on",
        };
      }));
  }

  private async keep(): Promise<void> {
    const v = this.now;
    const at = v?.steps.find((s) => s.state !== "done")?.id ?? "tools";
    await updateJson(this.file, { shape: (x) => objectShape<File>(x), empty: () => ({}) as File, mode: 0o600 }, (s) => {
      if (v) s.setup = { id: v.id, ssh: v.ssh, label: v.label, step: at, stage: v.stage, ...(v.error ? { error: v.error } : {}) };
      else delete s.setup;
    }).catch((e: Error) => this.d.log?.(`[always on] couldn't keep how far the setup got: ${e.message}`));
  }

  async view(): Promise<SetupView | null> {
    await this.load();
    return this.now;
  }

  /** Put away: the person changed their mind, or the crew is there. The computer stays on their list. */
  async drop(): Promise<void> {
    await this.load();
    if (!this.now) return;
    this.now = null;
    await this.keep();
  }

  async start(ssh: string, label?: string): Promise<SetupView | { error: string }> {
    await this.load();
    const no = await this.d.ready();
    if (no) return { error: no };
    ssh = ssh.trim().replace(/^ssh\s+/, "");
    if (this.now?.stage === "running") return this.now.ssh === ssh ? this.now : { error: `${this.now.label} is being set up. Wait for it, or cancel it first.` };
    const known = (await this.d.hosts.list()).find((h) => h.ssh === ssh);
    const name = label?.replace(/\s+/g, " ").trim().slice(0, 40) || known?.label || ssh.replace(/^.*@/, "");
    this.now = { id: randomBytes(6).toString("hex"), ssh, label: name, ...(known ? { host: known.id } : {}), stage: "running", steps: [] };
    this.go();
    return this.now!;
  }

  /** Again from the start: what is done already is found done. */
  async again(): Promise<SetupView | { error: string }> {
    await this.load();
    if (!this.now) return { error: "Nothing is being set up." };
    const no = await this.d.ready();
    if (no) return { error: no };
    if (this.now.stage !== "running") this.go();
    return this.now!;
  }

  private go(): void {
    const v = this.now!;
    const t = words(v.label);
    const fresh: SetupView = { id: v.id, ssh: v.ssh, label: v.label, ...(v.host ? { host: v.host } : {}), stage: "running", steps: ORDER.map((id, i) => ({ id, state: i ? "waiting" : "doing", text: t[id] })) };
    this.now = fresh;
    void this.run(fresh, v.stage === "needs").catch((e: Error) => this.stop(fresh, "failed", e.message));
  }

  private mine = (v: SetupView) => this.now === v;

  private async at(v: SetupView, id: SetupStepId, state: SetupStep["state"], text?: string): Promise<void> {
    const s = v.steps.find((x) => x.id === id)!;
    s.state = state;
    if (text) s.text = text;
    if (this.mine(v)) await this.keep();
  }

  private async stop(v: SetupView, stage: "failed" | "needs", error: string, next = "Try again"): Promise<void> {
    const s = v.steps.find((x) => x.state === "doing");
    if (s) s.state = stage;
    Object.assign(v, { stage, error, next });
    this.d.log?.(`[always on] ${v.label}: ${error}`);
    if (this.mine(v)) await this.keep();
  }

  private pause = () => new Promise((r) => setTimeout(r, this.wait));

  /** Friday put there, or brought up to this one's version. Why it couldn't, or null. */
  private async install(v: SetupView, update?: HostView): Promise<string | null> {
    const got = this.d.hosts.add(v.ssh, v.label, update?.id);
    if (!("steps" in got)) return got.error;
    for (;;) {
      const j = this.d.hosts.job(got.id);
      if (!j) return "Friday lost track of the install. Try again.";
      const doing = j.steps.find((s) => s.state === "doing");
      if (doing && doing.id !== "connect") v.steps.find((s) => s.id === "install")!.text = doing.id === "install" ? (update ? "Updating Friday there" : "Installing Friday there, a minute or two the first time") : doing.text;
      if (j.done) {
        if (j.host) v.host = j.host.id;
        if (j.warn) v.warn = j.warn;
        return j.error ?? null;
      }
      if (!this.mine(v)) return "Cancelled.";
      await this.pause();
    }
  }

  /** `asked`: it stopped on a coding tool signed out there, and this is "Check again". */
  private async run(v: SetupView, asked: boolean): Promise<void> {
    await this.keep();
    const p = await this.d.hosts.probe(v.ssh);
    if (!this.mine(v)) return;
    if (!p.ok) {
      if (p.at === "room") {
        await this.at(v, "reach", "done", `Reached ${v.label}`);
        await this.at(v, "room", "doing");
      }
      return this.stop(v, "failed", p.error);
    }
    await this.at(v, "reach", "done", `Reached ${v.label}`);
    await this.at(v, "room", "done", p.said);
    if (p.warn) v.warn = p.warn;

    await this.at(v, "install", "doing");
    const find = async () => (await this.d.hosts.list()).find((h) => h.ssh === v.ssh);
    let host = await find();
    if (host && host.link !== "up") {
      this.d.hosts.kick(host.id);
      for (let i = 0; i < 40 && host && host.link !== "up" && this.mine(v); i++) {
        await this.pause();
        host = await find();
      }
    }
    // One set up already is left as it is, unless it doesn't answer or is on an older Friday (and has nothing running to cut off).
    const old = !!host && host.link === "up" && !host.running && olderVersion(host.version, await this.d.version?.().catch(() => undefined));
    if (!host || host.link !== "up" || old) {
      const bad = await this.install(v, host);
      if (!this.mine(v)) return;
      if (bad) return this.stop(v, "failed", bad);
      host = await find();
    }
    if (!host) return this.stop(v, "failed", `${v.label} was set up, but isn't on your list of computers. Try again.`);
    v.host = host.id;
    await this.at(v, "install", "done", `Friday${host.version ? ` ${host.version}` : ""} is running there`);

    await this.at(v, "tools", "doing");
    let plan = await this.d.plan(host.id);
    // Just signed in there: that computer may still say what it saw a moment ago (adapters.ts loginStatusCached keeps it five
    // seconds, and answers with it when the tool is slow), so it is asked once more before it is said again.
    if (asked && !("error" in plan) && plan.tools.some((t) => t.problem === "signed-out") && this.mine(v)) {
      for (let i = 0; i < 12 && this.mine(v); i++) await this.pause();
      plan = await this.d.plan(host.id);
    }
    if (!this.mine(v)) return;
    if ("error" in plan) return this.stop(v, "failed", plan.error);
    if (plan.tools.length) {
      v.steps.find((s) => s.id === "tools")!.text = "Your coding tools need you there";
      v.commands = plan.tools.flatMap((t) => (t.command ? [t.command] : []));
      return this.stop(v, "needs", `${plan.tools.map((t) => t.text).join(" ")} Friday never copies these sign-ins.`, "Check again");
    }
    await this.at(v, "tools", "done", plan.unsure.length ? `Couldn't tell whether ${plan.unsure.join(" and ")} ${plan.unsure.length === 1 ? "is" : "are"} signed in there` : "Your coding tools are signed in there");
    v.plan = plan;
    v.stage = "ask";
    await this.keep();
  }

  /**
   * GET    /api/crew/home/setup        how far it is, and the machines there are to pick from
   * POST   /api/crew/home/setup        { ssh, label } begins one
   * POST   /api/crew/home/setup/again  carries on, or tries again
   * DELETE /api/crew/home/setup        put away
   */
  async http(req: http.IncomingMessage, res: http.ServerResponse, url: URL, readJson: (req: http.IncomingMessage) => Promise<Record<string, unknown>>): Promise<true> {
    const send = (status: number, body: unknown): true => {
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(body));
      return true;
    };
    const again = url.pathname === "/api/crew/home/setup/again";
    if (!again && url.pathname !== "/api/crew/home/setup") return send(404, { error: "Not found." });
    if (req.method === "GET" && !again) return send(200, { setup: await this.view(), ssh: await this.d.hosts.sshHosts().catch(() => []) });
    if (req.method === "DELETE" && !again) return await this.drop(), send(200, { setup: null });
    if (req.method !== "POST") return send(405, { error: "Method not allowed." });
    const b = again ? {} : await readJson(req);
    const got = again ? await this.again() : await this.start(String((b as { ssh?: unknown }).ssh ?? ""), typeof (b as { label?: unknown }).label === "string" ? String((b as { label?: unknown }).label) : undefined);
    return send("error" in got && !("stage" in got) ? 400 : 200, "stage" in got ? { setup: got } : got);
  }
}
