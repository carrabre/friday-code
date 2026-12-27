import type http from "node:http";
import path from "node:path";
import type { Redis } from "ioredis";
import { clockWords, crewInHand, hostDownPush, homeWords, machineWord, type CrewNow } from "./crew-always-on.js";
import {
  clearKeys,
  crewKeys,
  dumpKeys,
  FILES_MAX,
  holdsHome,
  mapPath,
  movePlan,
  moveId,
  nextHome,
  packFolder,
  packSnapshot,
  remapRows,
  runsHere,
  summarize,
  unpackFiles,
  unpackSnapshot,
  writeRows,
  MOVE_KIND,
  MOVE_VERSION,
  type CarriedApp,
  type CrewHome,
  type CrewSnapshot,
  type HomeEvent,
  type HostCheck,
  type HostRef,
  type MoveFile,
  type MovePlan,
} from "./crew-move.js";
import type { HostView } from "./local/hosts.js";
import { AlwaysOnSetup, type SetupHosts, type SetupView } from "./local/always-on-setup.js";
import type { Room, Teammate } from "./teammates.js";

/**
 * Where this computer's crew lives, and moving it (spec 24, wave 1; Arun, 2026-12-08: "I WANT TO MAKE CREW SO ADVANCED AND
 * BASICALLY 24/7 READY AGENTS"): on this computer, or on an always-on computer of the person's own reached over SSH (a host,
 * local/hosts.ts, spec 15), which runs it as a service so it survives reboots there and keeps going with the laptop shut.
 *
 * Both ends are this same Friday. The laptop asks the host what it has (its coding tools and whether they are signed in, the
 * folders the mates work in), stops its own crew, sends it (crew-move.ts), and the host takes it in and starts it; the laptop's
 * Crew page then opens the host's crew. Bringing it back is the same the other way: the host stops and hands it over first.
 * The crew runs only where its home says "here" (runsHere): never on both. What that rests on (2026-12-26): each step is on the
 * disk before the other computer is asked to act on it; a crew half taken in is "taking", which runs nothing; and a move is only
 * given up once the other computer has said it will refuse it, so one that arrives late starts nothing.
 *
 * Kept in the store beside the crew (`crew:home`), so a restart in the middle of a move comes back knowing where it is.
 */

export interface CrewHomeDeps {
  redis: Redis;
  prefix: string;
  /** Friday's data folder here (FRIDAY_HOME): where the crew's artifacts are. */
  dataDir: string;
  /** The person's home folder here: what the mates' paths are said from. */
  userHome: string;
  platform: NodeJS.Platform;
  /** What this computer is called ("Maya's MacBook Pro"). */
  machine: () => string;
  teammates: { list(): Promise<Teammate[]>; rooms(): Promise<Room[]>; sessions(): Promise<string[]>; paused(): Promise<boolean>; setPaused?(on: boolean): Promise<void> };
  /** The whole crew held (true) or let go on (false): its queues, routines and wakes. */
  pause(on: boolean): Promise<void>;
  /** Every turn of the crew's stopped. */
  stopAll(): Promise<unknown>;
  /** A session's lanes looked over: a tool that isn't running here any more said gone (EngineHub.reap). */
  reap(sid: string): Promise<unknown>;
  /** Every mate's tool started here, in the Crew room and each room it's in, as Friday does when it opens (app.ts restored). */
  up?(): Promise<unknown>;
  /** Every mate's tool let go here once the crew has left: nothing of it stays, and it starts afresh when it comes back. */
  down?(): Promise<unknown>;
  crewNow(): Promise<CrewNow>;
  /** This computer's coding tools: installed (a path), signed in. */
  toolsHere(): Promise<{ tool: string; name: string; path: string | null; loggedIn: boolean | null }[]>;
  /** The command that signs a tool in ("claude /login"). */
  signIn(tool: string): string | undefined;
  exists(p: string): Promise<boolean>;
  hosts?: {
    list(): Promise<HostView[]>;
    call(id: string, route: string, o?: { method?: string; body?: Buffer | string; type?: string; ms?: number }): Promise<Response | null>;
    kick(id?: string): void;
  } & Partial<SetupHosts> | null;
  /** Everything kept so far on the disk now, or an error: a step the other computer acts on is never only in memory. */
  kept?(): Promise<void>;
  /** The mates' connected apps (runner/connections.ts): those they use, taken out with their sign-ins, taken in, and taken off. */
  apps?: {
    /** `stays`: one that only works on the computer it was connected on (Friday's own Email and Calendar). */
    used(mates: readonly Teammate[]): Promise<{ id: string; name: string; stays?: boolean }[]>;
    out(ids: readonly string[]): Promise<CarriedApp[]>;
    take(list: readonly CarriedApp[], o: { over?: boolean }): Promise<string[]>;
    drop(ids: readonly string[]): Promise<void>;
  };
  /** This Friday's version: a host set up on an older one is brought up to it before the crew goes there. */
  version?(): Promise<string>;
  /** The phone told, once by its key (local/phone-push.ts PhonePush.done). */
  push?: (once: string, note: { title: string; body: string }) => Promise<unknown>;
  log?: (line: string) => void;
}

export interface MoveStep {
  id: "check" | "stop" | "pack" | "send" | "start" | "open";
  state: "waiting" | "doing" | "done" | "failed";
  text: string;
}

export interface MoveJob {
  id: string;
  kind: "move" | "back";
  host: HostRef;
  steps: MoveStep[];
  done: boolean;
  error?: string;
  /** What went: mates, files, size. */
  said?: string;
}

/** What the Crew page shows of where the crew lives (GET /api/crew/home). */
export interface HomeView {
  where: CrewHome["where"];
  words: string;
  platform: string;
  machine: string;
  host?: HostRef & { link: "up" | "connecting" | "down"; offlineSince: number | null; error?: string };
  since?: number;
  came?: { from: string; at: number };
  to?: string;
  /** Stopped on the other computer and not started here: it runs nowhere until it is brought back. */
  stalled?: boolean;
  /** Setting up an always-on computer for it (local/always-on-setup.ts), as far as it got. */
  setup?: SetupView | null;
  job?: MoveJob | null;
  /** Hosts there are to move to, from Settings › Other computers. */
  hosts: { id: string; label: string; ssh: string; link: "up" | "connecting" | "down" }[];
  /** Hosts can be added here (this computer's own Friday, not a host). */
  canHost: boolean;
}

const bodyOf = (req: http.IncomingMessage, max: number): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const parts: Buffer[] = [];
    let n = 0;
    req.on("data", (c: Buffer) => {
      n += c.length;
      if (n > max) {
        req.destroy();
        reject(new Error("too big"));
      } else parts.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(parts)));
    req.on("error", reject);
  });

const send = (res: http.ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
};

export class CrewHomeKeeper {
  private cached: CrewHome | null = null;
  private loading: Promise<CrewHome> | null = null;
  private running: MoveJob | null = null;
  /** The host's outage the phone was told about (its start), so it is said once. */
  private downSaid: number | null = null;
  private downSince: number | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  /** A crew is being taken in here now (its home isn't "here" until it is whole). */
  private taking = false;

  /** The guided setup of a computer that is always on; only where hosts can be added. */
  readonly setup: AlwaysOnSetup | null;
  /** Moves this computer said it will refuse: the sender has taken its crew back. */
  private refused: Set<string> | null = null;

  constructor(private readonly d: CrewHomeDeps) {
    const h = d.hosts;
    this.setup = h?.add && h.job && h.probe && h.sshHosts ? new AlwaysOnSetup({ dir: d.dataDir, hosts: h as SetupHosts, plan: (id) => this.plan(id), ready: () => this.leavable(), ...(d.version ? { version: d.version } : {}), ...(d.log ? { log: d.log } : {}) }) : null;
    // The computer the crew lives on isn't taken off the list with the crew on it: nothing here could reach it any more.
    if (h?.add) h.holds = async (id) => {
      const at = await this.home();
      return "host" in at && at.host.id === id ? `Your crew runs on ${at.host.label}. Bring it back to this ${machineWord(d.platform)} first.` : null;
    };
  }

  /** Why the crew can't leave this computer now, or null when it can. */
  private async leavable(): Promise<string | null> {
    if ((await this.home()).where !== "here") return "Your crew is already on another computer.";
    return (await this.d.teammates.list()).length ? null : "There's no crew here to move yet.";
  }

  private key = () => `${this.d.prefix}crew:home`;

  async home(): Promise<CrewHome> {
    if (this.cached) return this.cached;
    return (this.loading ??= (async () => {
      // Not read isn't "here": the crew may be running on the other computer. Thrown, and read again the next time it is asked.
      const raw = await this.d.redis.get(this.key()).catch((e: Error) => {
        this.loading = null;
        throw e;
      });
      let h: CrewHome = { where: "here" };
      try {
        const x = raw ? (JSON.parse(raw) as CrewHome) : null;
        if (x && typeof x.where === "string") h = x;
      } catch {
        // A broken record: the crew is here, as it always was before moves.
      }
      // Cut off in the middle of a move by a restart: the crew wasn't started there yet unless it says so (resolved by asking the
      // host, recover: now, and on every tick while the host is out of reach).
      this.cached = h;
      this.loading = null;
      if (h.where === "moving" || h.where === "back") void Promise.resolve().then(() => this.recover()).catch(() => {});
      return h;
    })());
  }

  private async set(h: CrewHome): Promise<void> {
    if (h.where === "here" && !h.came) await this.d.redis.del(this.key());
    else await this.d.redis.set(this.key(), JSON.stringify(h));
    // Only once it is kept: the other computer is told what this says.
    this.cached = h;
  }

  /**
   * The next place, kept. `must`: the other computer acts on this one next (it takes the crew, or runs it), so it is on the disk
   * first or not at all; a step lost to a power cut there would have both running after it.
   */
  private async step(e: HomeEvent, must = false): Promise<CrewHome> {
    const was = await this.home();
    const next = nextHome(was, e);
    if ("error" in next) throw new Error(next.error);
    await this.set(next);
    try {
      await this.d.kept?.();
    } catch (err) {
      if (!must) return next;
      this.cached = was;
      await this.set(was);
      throw err;
    }
    return next;
  }

  /** What the host says of the crew it holds, or null when it can't be asked. */
  private async askState(hostId: string): Promise<{ where?: string; id?: string; busy?: boolean } | null> {
    try {
      return await this.callJson<{ where?: string; id?: string; busy?: boolean }>(hostId, "/api/crew/move/state", { ms: 15_000 });
    } catch {
      return null;
    }
  }

  /**
   * Asks the host to refuse this move from now on, unless it already has the crew: the only way a move is given up. Its answer is
   * what askState's is; null when it can't be asked. A host on a Friday from before this is only asked how it stands.
   */
  private async giveUp(hostId: string, id: string): Promise<{ where?: string; id?: string; busy?: boolean } | null> {
    try {
      const r = await this.d.hosts?.call(hostId, "/api/crew/move/cancel", { body: JSON.stringify({ id }), type: "application/json", ms: 15_000 });
      if (r?.status === 404) return this.askState(hostId);
      return r?.ok ? ((await r.json()) as { where?: string; id?: string; busy?: boolean }) : null;
    } catch {
      return null;
    }
  }

  /** The host's side of that. */
  private async refuse(id: string): Promise<{ where: string; id?: string; busy?: boolean }> {
    const no = await this.refusals();
    const h = await this.home();
    const state = { where: h.where, ...(h.where === "here" && h.came ? { id: h.came.id } : "id" in h && h.id ? { id: h.id } : {}) };
    if (this.taking) return { ...state, busy: true };
    if (h.where === "here" && h.came?.id === id) return state;
    no.add(id);
    await this.d.redis.set(`${this.d.prefix}crewhome:refused`, JSON.stringify([...no].slice(-20)));
    await this.d.kept?.();
    return state;
  }

  private async refusals(): Promise<Set<string>> {
    if (this.refused) return this.refused;
    // Not read isn't none: a move given up would be taken in after all, and run twice.
    const raw = await this.d.redis.get(`${this.d.prefix}crewhome:refused`);
    let ids: string[] = [];
    try {
      ids = raw ? (JSON.parse(raw) as string[]) : [];
    } catch {
      // Broken: none.
    }
    return (this.refused ??= new Set(ids));
  }

  /**
   * A move or a bring-back cut off (Friday quit or restarted in the middle) is settled by asking the host which side has the
   * crew. Never guesses: a host that can't be asked, or is still taking the crew in, leaves it as it is to be asked again.
   */
  async recover(): Promise<void> {
    if (this.running && !this.running.done) return;
    const h = await this.home();
    if (h.where !== "moving" && h.where !== "back") return;
    const there = h.where === "moving" ? await this.giveUp(h.host.id, h.id) : await this.askState(h.host.id);
    if (!there || there.busy) return;
    const has = there.where === "here" && there.id === h.id;
    try {
      if (h.where === "moving") {
        if (has) {
          await this.step({ type: "moved", at: Date.now() });
          await this.setup?.drop();
          this.d.log?.(`[crew home] recovered: the crew is running on ${h.host.label}`);
        } else {
          await this.d.teammates.setPaused?.(h.wasPaused);
          await this.step({ type: "move-failed" });
          await this.d.pause(h.wasPaused).catch(() => {});
          this.d.log?.(`[crew home] recovered: ${h.host.label} never took the crew, it stays here`);
        }
      } else if (has) {
        await this.step({ type: "back-failed" });
        this.d.log?.(`[crew home] recovered: the crew is still on ${h.host.label}`);
      } else if (there.where === "here" || (there.where === "gone" && (!there.id || there.id === h.id))) {
        // Stopped there and not started here yet, or not there at all any more: it runs nowhere, so the rest of the way is done now.
        this.d.log?.(`[crew home] recovered: carrying on bringing the crew back from ${h.host.label}`);
        this.back();
      }
    } catch {
      // The home moved on while the host was being asked.
    }
  }

  /** Whether the crew runs on this computer now: what every crew clock and queue asks (app.ts). */
  async runsHere(): Promise<boolean> {
    return this.home().then(runsHere, () => false);
  }

  /** The host's label for the crew's home, when it lives on one. */
  async elsewhere(): Promise<string | undefined> {
    const h = await this.home().catch(() => null);
    if (!h) return undefined;
    return h.where === "host" || h.where === "moving" || h.where === "back" ? h.host.label : h.where === "gone" ? h.to : h.where === "taking" ? h.from : undefined;
  }

  async view(): Promise<HomeView> {
    const h = await this.home();
    const hosts = (await this.d.hosts?.list().catch(() => [] as HostView[])) ?? [];
    const base = { platform: this.d.platform, machine: machineWord(this.d.platform), job: this.running, ...(this.setup ? { setup: h.where === "here" ? await this.setup.view() : null } : {}), hosts: hosts.map((x) => ({ id: x.id, label: x.label, ssh: x.ssh, link: x.link })), canHost: !!this.d.hosts };
    if (h.where === "here") return { ...base, where: "here", words: homeWords({ where: "here", platform: this.d.platform }), ...(h.came ? { came: { from: h.came.from, at: h.came.at } } : {}) };
    if (h.where === "gone") return { ...base, where: "gone", words: homeWords({ where: "gone", to: h.to }), to: h.to, since: h.at };
    if (h.where === "taking") return { ...base, where: "taking", words: homeWords({ where: "taking", label: h.from }), to: h.from, since: h.at };
    const v = hosts.find((x) => x.id === h.host.id);
    const link = v?.link ?? "down";
    const stalled = h.where === "host" && link === "up" && v?.crew?.where === "gone";
    const offlineSince = link === "up" ? null : (v?.lastSeen ?? this.downSince ?? h.since);
    return {
      ...base,
      where: h.where,
      words: homeWords({ where: h.where, label: h.host.label, link, offlineSince, stalled }),
      ...(stalled ? { stalled } : {}),
      host: { ...h.host, link, offlineSince, ...(v?.error ? { error: v.error } : {}) },
      since: h.since,
    };
  }

  job(): MoveJob | null {
    return this.running;
  }

  // ── on this computer: moving the crew out, and bringing it back ──────────────────────────────────────────────────────────

  private async hostRef(id: string): Promise<{ ref: HostRef; view: HostView } | { error: string }> {
    const v = (await this.d.hosts?.list().catch(() => [] as HostView[]))?.find((x) => x.id === id);
    if (!v) return { error: "There's no such computer. Add it in Settings › Devices › Other computers first." };
    return { ref: { id: v.id, label: v.label, ssh: v.ssh }, view: v };
  }

  private async callJson<T>(host: string, route: string, o: { body?: unknown; raw?: Buffer; ms?: number } = {}): Promise<T> {
    const r = await this.d.hosts?.call(host, route, o.raw ? { body: o.raw, type: "application/octet-stream", ms: o.ms ?? 10 * 60_000 } : o.body !== undefined ? { body: JSON.stringify(o.body), type: "application/json", ms: o.ms ?? 60_000 } : { ms: o.ms ?? 20_000 });
    if (!r) throw new Error("There's no such computer.");
    const text = await r.text();
    let j: unknown;
    try {
      j = JSON.parse(text);
    } catch {
      j = null;
    }
    if (!r.ok) throw new Error((j as { error?: string } | null)?.error ?? (r.status === 404 ? "The Friday there is older and can't take a crew. Update it from Settings › Devices › Other computers first." : `It answered ${r.status}.`));
    return j as T;
  }

  /** What the crew is, said before a move. */
  private async summary() {
    return summarize(await this.d.teammates.list(), await this.d.teammates.rooms());
  }

  /** What stands in the way of moving to a host (its tools, the folders), asked of it now. */
  async plan(hostId: string): Promise<MovePlan | { error: string }> {
    const h = await this.home();
    if (h.where !== "here") return { error: h.where === "gone" ? "This crew moved back to another computer." : "The crew is on another computer already." };
    const got = await this.hostRef(hostId);
    if ("error" in got) return got;
    if (got.view.link !== "up") return { error: `${got.ref.label} isn't reachable right now${got.view.error ? `: ${got.view.error}` : "."}` };
    const s = await this.summary();
    if (!s.mates.length) return { error: "There's no crew here to move yet." };
    const whole = s.mates.find((m) => holdsHome(m.folder, this.d.userHome));
    if (whole) return { error: `${whole.name}'s own folder is your whole home folder, which can't be moved. Give ${whole.name} a folder of its own first.` };
    const folders = [...new Set([...s.mates.flatMap((m) => m.projects), ...s.roomFolders])];
    try {
      const check = await this.callJson<HostCheck>(hostId, "/api/crew/move/check", { body: { tools: [...new Set(s.mates.map((m) => m.tool))], folders, fromHome: this.d.userHome } });
      const apps = (await this.d.apps?.used(await this.d.teammates.list()).catch(() => [])) ?? [];
      return { ...movePlan(s, check, { ssh: got.ref.ssh, fromHome: this.d.userHome }), apps: apps.filter((a) => !a.stays).map((a) => a.name), again: apps.filter((a) => a.stays).map((a) => a.name) };
    } catch (e) {
      return { error: `Couldn't ask ${got.ref.label}: ${(e as Error).message}` };
    }
  }

  private newJob(kind: MoveJob["kind"], host: HostRef): MoveJob {
    const there = host.label;
    const steps: MoveStep[] =
      kind === "move"
        ? [
            { id: "check", state: "doing", text: `Checking ${there} again` },
            { id: "stop", state: "waiting", text: `Stopping the crew on this ${machineWord(this.d.platform)}` },
            { id: "pack", state: "waiting", text: "Packing its mates, memory and rooms" },
            { id: "send", state: "waiting", text: `Sending it to ${there}` },
            { id: "start", state: "waiting", text: `Starting it on ${there}` },
          ]
        : [
            { id: "stop", state: "doing", text: `Stopping the crew on ${there}` },
            { id: "send", state: "waiting", text: `Bringing it to this ${machineWord(this.d.platform)}` },
            { id: "start", state: "waiting", text: "Starting it here" },
          ];
    return { id: moveId(), kind, host, steps, done: false };
  }

  private mark(job: MoveJob, id: MoveStep["id"], state: MoveStep["state"], text?: string) {
    const s = job.steps.find((x) => x.id === id);
    if (!s) return;
    s.state = state;
    if (text) s.text = text;
  }

  private fail(job: MoveJob, error: string) {
    const s = job.steps.find((x) => x.state === "doing");
    if (s) s.state = "failed";
    job.error = error;
    job.done = true;
    this.d.log?.(`[crew home] ${job.kind === "move" ? "move to" : "back from"} ${job.host.label} failed: ${error}`);
  }

  /** The crew's snapshot: every key of its own, its mates' folders, its artifacts. */
  async snapshot(id: string, extra: Partial<CrewSnapshot> = {}): Promise<CrewSnapshot> {
    const sids = new Set(await this.d.teammates.sessions());
    const keys = await crewKeys(this.d.redis, this.d.prefix, sids);
    const rows = await dumpKeys(this.d.redis, keys);
    const mates = await this.d.teammates.list();
    const budget = { left: FILES_MAX, skipped: [] as string[], count: 0 };
    const files: MoveFile[] = [];
    const home = this.d.userHome.replace(/[\\/]+$/, "");
    for (const folder of [...new Set(mates.map((t) => t.folder).filter(Boolean))]) {
      if (holdsHome(folder, home)) {
        budget.skipped.push(`${folder} (the whole home folder)`);
        continue;
      }
      const under = folder === home || folder.startsWith(home + path.sep) || folder.startsWith(home + "/");
      const got = await packFolder(folder, under ? { root: "home", base: home } : { root: "abs", base: path.parse(folder).root }, budget);
      files.push(...(under ? got : got.map((f) => ({ ...f, path: path.parse(folder).root + f.path }))));
    }
    files.push(...(await packFolder(path.join(this.d.dataDir, "artifacts"), { root: "data", base: this.d.dataDir }, budget)));
    return {
      friday: MOVE_KIND,
      version: MOVE_VERSION,
      id,
      from: { name: this.d.machine(), platform: this.d.platform, home },
      made: Date.now(),
      keys: rows,
      files,
      skipped: budget.skipped,
      summary: summarize(mates, await this.d.teammates.rooms()),
      ...extra,
    };
  }

  /**
   * Moving the crew to a host: checked again, stopped here, packed, sent, and started there. Any failure before the host says it
   * has it running puts it back here as it was; a lost answer is settled by asking the host which move it last took.
   */
  move(hostId: string, map: Record<string, string | null>, o: { replace?: boolean; /** The mates' connected apps go too, with their sign-ins. */ apps?: boolean } = {}): MoveJob | { error: string } {
    if (this.running && !this.running.done) return this.running;
    const job: MoveJob = this.newJob("move", { id: hostId, label: hostId, ssh: "" });
    this.running = job;
    void (async () => {
      const got = await this.hostRef(hostId);
      if ("error" in got) return this.fail(job, got.error);
      job.host = got.ref;
      job.steps = this.newJob("move", got.ref).steps;
      const plan = await this.plan(hostId);
      if ("error" in plan) return this.fail(job, plan.error);
      if (plan.tools.length) return this.fail(job, plan.tools.map((t) => t.text).join(" "));
      const unmapped = plan.folders.filter((f) => !(f.path in map));
      if (unmapped.length) return this.fail(job, `Say where ${unmapped[0]!.path} is on ${got.ref.label}, or skip it.`);
      if (plan.replaces && !o.replace) return this.fail(job, `${got.ref.label} has a crew of its own (${plan.replaces}). Moving replaces it.`);
      this.mark(job, "check", "done", `${got.ref.label} is ready`);
      // Stopped here before anything starts there.
      this.mark(job, "stop", "doing");
      const wasPaused = await this.d.teammates.paused();
      await this.step({ type: "move", host: got.ref, id: job.id, wasPaused, at: Date.now() }, true);
      let started = false;
      try {
        await this.d.pause(true);
        // One that can't be stopped may still be writing: the crew doesn't go while it might.
        await this.d.stopAll();
        this.mark(job, "stop", "done", `Stopped the crew on this ${machineWord(this.d.platform)}`);
        this.mark(job, "pack", "doing");
        const snap = await this.snapshot(job.id, { plan: { map }, paused: wasPaused, replace: !!o.replace, ...(o.apps && this.d.apps ? { apps: await this.d.apps.out((await this.d.apps.used(await this.d.teammates.list())).map((a) => a.id)) } : {}) } as Partial<CrewSnapshot>);
        const raw = packSnapshot(snap);
        const mb = Math.max(0.1, raw.length / 1048576).toFixed(raw.length > 10 * 1048576 ? 0 : 1);
        job.said = `${snap.summary.mates.length} mate${snap.summary.mates.length === 1 ? "" : "s"}${snap.summary.rooms ? `, ${snap.summary.rooms} room${snap.summary.rooms === 1 ? "" : "s"}` : ""}, ${mb} MB${snap.skipped.length ? `, ${snap.skipped.length} file${snap.skipped.length === 1 ? "" : "s"} left behind` : ""}`;
        this.mark(job, "pack", "done", `Packed ${job.said}`);
        this.mark(job, "send", "doing");
        let took: { ok?: boolean; mates?: number } | null = null;
        try {
          took = await this.callJson<{ ok: boolean; mates: number }>(hostId, "/api/crew/move/in", { raw });
        } catch (e) {
          // The answer lost (a timeout on a big crew): the host says whether it took this move.
          const there = await this.giveUp(hostId, job.id);
          // Can't tell, or still taking it in: never run it here again while the host might also run it. It stays "moving" and is
          // settled by asking again (recover).
          if (!there || there.busy) {
            started = true;
            this.fail(job, `Couldn't tell whether ${got.ref.label} took the crew (${(e as Error).message}). It stays held here, and Friday will check again and put it right.`);
            return;
          }
          if (there.id !== job.id || there.where !== "here") throw e;
          took = { ok: true };
        }
        started = !!took?.ok;
        this.mark(job, "send", "done", `Sent to ${got.ref.label}`);
        this.mark(job, "start", "done", `Running on ${got.ref.label}`);
        await this.step({ type: "moved", at: Date.now(), ...(took?.mates !== undefined ? { mates: took.mates } : {}) });
        await this.setup?.drop();
        await this.d.down?.().catch(() => {});
        job.done = true;
        this.d.log?.(`[crew home] moved to ${got.ref.label} (${job.said})`);
      } catch (e) {
        if (started) return;
        await this.d.teammates.setPaused?.(wasPaused).catch(() => {});
        await this.step({ type: "move-failed" }).catch(() => {});
        await this.d.pause(wasPaused).catch(() => {});
        this.fail(job, `It stayed on this ${machineWord(this.d.platform)}: ${(e as Error).message}`);
      }
    })().catch((e: Error) => this.fail(job, e.message));
    return job;
  }

  /** Bringing it back: the host stops it and hands it over, and only then does it start here. */
  back(): MoveJob | { error: string } {
    if (this.running && !this.running.done) return this.running;
    const h = this.cached;
    if (!h || (h.where !== "host" && h.where !== "back")) return { error: "The crew isn't on another computer." };
    const job = this.newJob("back", h.host);
    this.running = job;
    void (async () => {
      const v = (await this.d.hosts?.list().catch(() => [] as HostView[]))?.find((x) => x.id === h.host.id);
      if (!v || v.link !== "up") return this.fail(job, `${h.host.label} isn't reachable right now, so its crew can't be stopped there. Bringing it back now would run it twice: try again once it's online.`);
      if (h.where === "host") await this.step({ type: "back", at: Date.now() });
      let snap: CrewSnapshot;
      try {
        const r = await this.d.hosts!.call(h.host.id, "/api/crew/move/out", { body: JSON.stringify({ id: h.id, to: this.d.machine() }), type: "application/json", ms: 10 * 60_000 });
        if (!r) throw new Error("There's no such computer.");
        if (!r.ok) throw new Error(((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? `It answered ${r.status}.`);
        snap = unpackSnapshot(Buffer.from(await r.arrayBuffer()));
      } catch (e) {
        let there = await this.askState(h.host.id);
        // It runs a crew, and not this one: set up afresh since, or given another. Told to refuse this one for good, and only then
        // is the copy kept here started, rather than a crew that runs nowhere.
        if (there?.where === "here" && !there.busy && there.id !== h.id) there = await this.giveUp(h.host.id, h.id);
        if (there?.where === "here" && !there.busy && there.id !== h.id) {
          await this.d.teammates.setPaused?.(h.wasPaused);
          await this.step({ type: "back-done" }, true);
          await this.d.pause(h.wasPaused);
          if (!h.wasPaused) void this.d.up?.().catch(() => {});
          this.mark(job, "stop", "done", `${h.host.label} doesn't have this crew any more`);
          this.mark(job, "send", "done", `Kept the copy on this ${machineWord(this.d.platform)}, as it was when it left`);
          this.mark(job, "start", "done", "Running here");
          job.done = true;
          this.d.log?.(`[crew home] ${h.host.label} doesn't have the crew any more: the copy here is started`);
          return;
        }
        await this.step({ type: "back-failed" }).catch(() => {});
        return this.fail(job, there?.where === "gone" ? `It stopped on ${h.host.label} but didn't come over: ${(e as Error).message} Nothing is lost there; try again.` : `It's still on ${h.host.label}: ${(e as Error).message}`);
      }
      this.mark(job, "stop", "done", `Stopped on ${h.host.label}`);
      this.mark(job, "send", "doing");
      try {
        await this.takeIn(snap, { local: true });
      } catch (e) {
        // Stopped there, not started here: said plainly, with the crew's data safe on both computers. Home goes back to "host" so
        // it can be tried again (the host hands it over again from where it stopped).
        await this.step({ type: "back-failed" }).catch(() => {});
        return this.fail(job, `It stopped on ${h.host.label} but couldn't start here: ${(e as Error).message}. Its data is still there; try again.`);
      }
      this.mark(job, "send", "done");
      this.mark(job, "start", "done", "Running here");
      job.done = true;
      this.d.log?.(`[crew home] back from ${h.host.label}`);
      // It has its apps here again: what the move put there comes off.
      void this.callJson(h.host.id, "/api/crew/move/done", { body: { id: h.id } }).catch(() => {});
    })().catch((e: Error) => this.fail(job, e.message));
    return job;
  }

  /**
   * A crew taken in: from another computer (sent here to run), or back from a host (`local`). Whatever crew was here is stopped
   * and replaced, its paths changed to this computer's, its tools' lanes looked over, and it is started (unless it was paused).
   */
  async takeIn(s: CrewSnapshot & { plan?: { map: Record<string, string | null> }; paused?: boolean }, o: { local?: boolean } = {}): Promise<{ mates: number }> {
    const cur = await this.home();
    if (!o.local) {
      const ok = nextHome(cur, { type: "came", from: s.from.name, id: s.id, at: Date.now() });
      if ("error" in ok) throw new Error(ok.error);
    } else if (cur.where !== "back") throw new Error("The crew isn't on its way back.");
    if (o.local) return this.takeInNow(s, o, cur);
    const no = await this.refusals();
    if (this.taking) throw new Error("This computer is already taking a crew in.");
    // Sent twice: it is here and at work already, and what it did since stays.
    if (cur.where === "here" && cur.came?.id === s.id) return { mates: (await this.d.teammates.list()).length };
    // Nothing between these two waits: a refusal asked for from here on is told it is under way.
    this.taking = true;
    try {
      if (no.has(s.id)) throw new Error("That move was given up.");
      return await this.takeInNow(s, o, cur);
    } finally {
      this.taking = false;
    }
  }

  private async takeInNow(s: CrewSnapshot & { plan?: { map: Record<string, string | null> }; paused?: boolean }, o: { local?: boolean }, cur: CrewHome): Promise<{ mates: number }> {
    const was = cur.where === "here" && (await this.d.teammates.paused());
    await this.d.pause(true);
    try {
      await this.d.stopAll();
    } catch (e) {
      // Coming back, what is here isn't running anyway. A crew at work here that can't be stopped isn't written over.
      if (cur.where === "here") {
        await this.d.pause(was).catch(() => {});
        throw e;
      }
    }
    // Half a crew runs nothing: said before the first of it is written, so a power cut here leaves it held, not started.
    if (!o.local) await this.step({ type: "taking", from: s.from.name, id: s.id, at: Date.now() }, true);
    const before = new Set(await this.d.teammates.sessions());
    const plan = { fromHome: s.from.home, toHome: this.d.userHome.replace(/[\\/]+$/, ""), map: s.plan?.map ?? {} };
    const rows = remapRows(s.keys, this.d.prefix, plan);
    const incoming = new Set<string>();
    // The sessions it brings, read from its own keys, so what was here and isn't in it goes.
    for (const r of rows) {
      if (r.k === `${this.d.prefix}teammates:team` && typeof r.v === "string") incoming.add(r.v);
      if (r.k === `${this.d.prefix}teammates:rooms` && r.t === "hash") for (const raw of Object.values(r.v as Record<string, string>)) incoming.add(String((JSON.parse(raw) as { sid?: string }).sid ?? ""));
    }
    await clearKeys(this.d.redis, await crewKeys(this.d.redis, this.d.prefix, new Set([...before, ...incoming])));
    await writeRows(this.d.redis, rows);
    await unpackFiles(s.files, { home: plan.toHome, data: this.d.dataDir }, (p) => mapPath(p, plan));
    const apps = s.apps?.length && this.d.apps ? await this.d.apps.take(s.apps, { over: !o.local }) : [];
    // Written while it still runs nothing: cut off right after its home says here, it isn't left paused on both computers.
    const paused = o.local ? cur.where === "back" && (s.paused ?? cur.wasPaused) : !!s.paused;
    await this.d.teammates.setPaused?.(paused);
    // On the disk before the other computer is told: it lets go of the crew on this word.
    if (o.local) await this.step({ type: "back-done" }, true);
    else await this.step({ type: "came", from: s.from.name, id: s.id, at: Date.now(), ...(s.plan?.map ? { map: s.plan.map } : {}), ...(apps.length ? { apps } : {}) }, true);
    for (const sid of await this.d.teammates.sessions()) await this.d.reap(sid).catch(() => {});
    await this.d.pause(paused);
    // Its mates ready here at once, as after a restart, rather than offline until their next piece of work.
    if (!paused) void this.d.up?.().catch(() => {});
    return { mates: (await this.d.teammates.list()).length };
  }

  // ── on the host: what the laptop asks ───────────────────────────────────────────────────────────────────────────────────

  async check(b: { tools?: unknown; folders?: unknown; fromHome?: unknown }): Promise<HostCheck> {
    const tools = await this.d.toolsHere().catch(() => []);
    const want = Array.isArray(b.tools) ? b.tools.filter((t): t is string => typeof t === "string").slice(0, 40) : [];
    const fromHome = typeof b.fromHome === "string" ? b.fromHome : "";
    const exists: Record<string, boolean> = {};
    for (const f of (Array.isArray(b.folders) ? b.folders : []).filter((x): x is string => typeof x === "string").slice(0, 200)) {
      const there = mapPath(f, { fromHome, toHome: this.d.userHome, map: {} }) ?? f;
      exists[there] = await this.d.exists(there);
    }
    const h = await this.home();
    const mates = (await this.d.teammates.list()).length;
    return {
      name: this.d.machine(),
      platform: this.d.platform,
      home: this.d.userHome,
      tools: want.map((tool) => {
        const t = tools.find((x) => x.tool === tool);
        const sign = this.d.signIn(tool);
        return { tool, name: t?.name ?? tool, installed: !!t?.path, loggedIn: t?.path ? t.loggedIn : false, ...(sign ? { signIn: sign } : {}) };
      }),
      exists,
      crew: { mates, where: h.where, ...(h.where === "here" && h.came ? { from: h.came.from } : {}) },
    };
  }

  /** The host's side of bringing it back: stopped here, then handed over; its home then says where it went. */
  async giveBack(b: { id?: unknown; to?: unknown }): Promise<Buffer> {
    const h = await this.home();
    // Already handed over once and the take-in on the other side failed: it is stopped here, data intact, handed over again.
    if (h.where !== "here" && h.where !== "gone") throw new Error("This computer isn't running that crew.");
    // Its own crew, or none (set up afresh since): never handed over as the one that was sent, which it would replace there.
    if (h.where === "here" && (!h.came || (typeof b.id === "string" && h.came.id !== b.id))) throw new Error(h.came ? "This computer is running a crew from another move." : "This computer doesn't have that crew any more.");
    if (typeof b.id === "string" && h.where === "gone" && h.id && h.id !== b.id) throw new Error("This computer gave back a crew from another move.");
    const paused = h.where === "gone" ? !!h.paused : await this.d.teammates.paused();
    // Gone from here first, and on the disk as gone: whatever happens to this hand-over, this computer doesn't run it again.
    if (h.where === "here") await this.step({ type: "left", to: typeof b.to === "string" ? b.to.slice(0, 80) : "your other computer", at: Date.now(), paused }, true);
    await this.d.pause(true);
    // Not stopped: not handed over. It stays "gone", so asking again tries again.
    await this.d.stopAll();
    // The folders mapped on the way here, mapped back (a skipped one stays off the lists).
    const came = h.where === "here" ? h.came : { id: h.id, map: h.map, apps: h.apps };
    const back = Object.fromEntries(Object.entries(came?.map ?? {}).flatMap(([from, to]) => (to ? [[to, from]] : [])));
    // The apps that came with it, and any given to a mate here since, with their sign-ins as they are now.
    const given = (await this.d.teammates.list()).flatMap((t) => Object.keys(t.apps ?? {}));
    const apps = this.d.apps ? await this.d.apps.out([...new Set([...(came?.apps ?? []), ...given])]) : [];
    const snap = await this.snapshot(came?.id ?? (typeof b.id === "string" ? b.id : moveId()), { paused, plan: { map: back }, ...(apps.length ? { apps } : {}) } as Partial<CrewSnapshot>);
    await this.d.down?.().catch(() => {});
    return packSnapshot(snap);
  }

  // ── health: the host out of reach with crew work due there ─────────────────────────────────────────────────────────────

  async tick(now = Date.now()): Promise<void> {
    const h = await this.home();
    if (h.where === "moving" || h.where === "back") await this.recover();
    if (h.where !== "host") {
      this.downSince = null;
      return;
    }
    const v = (await this.d.hosts?.list().catch(() => [] as HostView[]))?.find((x) => x.id === h.host.id);
    const link = v?.link ?? "down";
    if (link === "up") {
      this.downSince = null;
      return;
    }
    this.downSince ??= v?.lastSeen ?? now;
    const crew = v?.crew ? { mates: v.crew.mates, working: v.crew.working, needs: v.crew.needs, nextAt: v.crew.nextAt, active: v.crew.active, paused: v.crew.paused } : null;
    if (!hostDownPush({ link, downSince: this.downSince, crew, said: this.downSaid, now })) return;
    this.downSaid = this.downSince;
    this.d.hosts?.kick(h.host.id);
    await this.d.push?.(`crew-host-down:${h.host.id}:${this.downSince}`, { title: "Crew out of reach", body: `${h.host.label} hasn't answered since ${clockWords(this.downSince, now)}, and your crew has work due there.` }).catch(() => {});
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick().catch(() => {}), 60_000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** The crew's routes, here and on a host. True when it answered. */
  async http(req: http.IncomingMessage, res: http.ServerResponse, url: URL, readJson: (req: http.IncomingMessage) => Promise<Record<string, unknown>>): Promise<boolean> {
    const p = url.pathname;
    if (!p.startsWith("/api/crew/home") && !p.startsWith("/api/crew/move")) return false;
    const m = req.method ?? "GET";
    if (m === "GET" && p === "/api/crew/home") return send(res, 200, await this.view()), true;
    if (m === "POST" && p === "/api/crew/move/plan") {
      const b = await readJson(req);
      const got = await this.plan(String(b.host ?? ""));
      return send(res, "error" in got ? 400 : 200, got), true;
    }
    if (m === "POST" && p === "/api/crew/move") {
      const b = await readJson(req);
      const map: Record<string, string | null> = {};
      if (b.map && typeof b.map === "object")
        for (const [k, v] of Object.entries(b.map as Record<string, unknown>)) if (path.isAbsolute(k) && (v === null || (typeof v === "string" && path.isAbsolute(v)))) map[k] = v as string | null;
      const got = this.move(String(b.host ?? ""), map, { replace: b.replace === true, apps: b.apps === true });
      return send(res, "error" in got ? 400 : 200, got), true;
    }
    if (m === "POST" && p === "/api/crew/move/back") {
      const got = this.back();
      return send(res, "error" in got ? 400 : 200, got), true;
    }
    if (p === "/api/crew/home/setup" || p.startsWith("/api/crew/home/setup/")) return this.setup ? this.setup.http(req, res, url, readJson) : (send(res, 404, { error: "Not from this computer." }), true);
    if (m === "GET" && p === "/api/crew/move/job") return send(res, 200, { job: this.running }), true;
    // What another computer of the person's asks of this one, through its SSH tunnel with this install's key: never a page.
    const fromProgram = req.headers.origin === undefined;
    if (p === "/api/crew/move/check" && m === "POST") {
      if (!fromProgram) return send(res, 403, { error: "Not from a page." }), true;
      return send(res, 200, await this.check(await readJson(req))), true;
    }
    if (p === "/api/crew/move/state" && m === "GET") {
      if (!fromProgram) return send(res, 403, { error: "Not from a page." }), true;
      const h = await this.home();
      return send(res, 200, { where: h.where, ...(this.taking ? { busy: true } : {}), ...(h.where === "here" && h.came ? { id: h.came.id, from: h.came.from } : h.where === "gone" && h.id ? { id: h.id } : {}) }), true;
    }
    if ((p === "/api/crew/move/cancel" || p === "/api/crew/move/done") && m === "POST") {
      if (!fromProgram) return send(res, 403, { error: "Not from a page." }), true;
      const id = String((await readJson(req)).id ?? "");
      if (!/^[\w-]{1,64}$/.test(id)) return send(res, 400, { error: "Which move?" }), true;
      try {
        if (p.endsWith("/cancel")) return send(res, 200, await this.refuse(id)), true;
        const h = await this.home();
        // Not while a crew comes in, nor one coming in meanwhile: its apps and its place would be written over.
        if (h.where === "gone" && h.id === id && h.apps?.length && !this.taking) {
          this.taking = true;
          try {
            await this.d.apps?.drop(h.apps);
            const { apps: _apps, ...rest } = h;
            await this.set(rest);
          } finally {
            this.taking = false;
          }
        }
        return send(res, 200, { ok: true }), true;
      } catch (e) {
        return send(res, 500, { error: (e as Error).message }), true;
      }
    }
    if (p === "/api/crew/move/in" && m === "POST") {
      if (!fromProgram) return send(res, 403, { error: "Not from a page." }), true;
      try {
        const s = unpackSnapshot(await bodyOf(req, 1024 * 1024 * 1024));
        const cur = await this.home();
        const mates = (await this.d.teammates.list()).length;
        if (mates && !(s as { replace?: boolean }).replace && !(cur.where === "here" && cur.came?.id === s.id) && cur.where !== "gone" && cur.where !== "taking") return send(res, 409, { error: "This computer has a crew of its own." }), true;
        const got = await this.takeIn(s as CrewSnapshot & { plan?: { map: Record<string, string | null> }; paused?: boolean });
        this.d.log?.(`[crew home] took in ${s.summary.mates.length} mates from ${s.from.name}`);
        return send(res, 200, { ok: true, mates: got.mates }), true;
      } catch (e) {
        return send(res, 400, { error: (e as Error).message }), true;
      }
    }
    if (p === "/api/crew/move/out" && m === "POST") {
      if (!fromProgram) return send(res, 403, { error: "Not from a page." }), true;
      try {
        const buf = await this.giveBack(await readJson(req));
        res.writeHead(200, { "content-type": "application/octet-stream", "cache-control": "no-store" });
        res.end(buf);
      } catch (e) {
        send(res, 400, { error: (e as Error).message });
      }
      return true;
    }
    return false;
  }
}

/** For the crew's own clocks (app.ts): whether something of the crew's would run now, given where it lives. */
export const crewWorkHere = (n: CrewNow | null, here: boolean) => here && crewInHand(n);
