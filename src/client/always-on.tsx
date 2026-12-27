import { useCallback, useEffect, useState } from "react";
import { ArrowLeftIcon, MoonIcon, ServerIcon } from "lucide-react";
import { Button, Checkbox, Dialog, TextField } from "@/components/affect";
import { api } from "./api.js";
import { Icon } from "./icons.js";
import { openHost, openHostSettings, type HostView } from "./hosts.js";
import type { Identity } from "./storage.js";
import { MenuButton, Picker, Switch } from "./ui.js";
import { stayWords } from "../crew-always-on.js";
import type { MovePlan } from "../crew-move.js";
import type { SetupView } from "../local/always-on-setup.js";
import "./always-on.css";
import { StatusMark } from "./status-mark.js";

/**
 * The crew, always on, in the page (spec 24, wave 1; Arun, 2026-12-08: "I WANT TO MAKE CREW SO ADVANCED AND BASICALLY 24/7 READY
 * AGENTS"): where the crew lives on the Crew page's header, moving it to an always-on computer of yours and back, the one-time
 * "open at login" question, and Settings › Devices' rows for what the app does with the crew in hand. The app's side lives in
 * the desktop app (local/desktop-always-on.ts) and the move in Friday's server (crew-home.ts).
 */

type Link = "up" | "connecting" | "down";
export interface MoveStep {
  id: string;
  state: "waiting" | "doing" | "done" | "failed";
  text: string;
}
export interface MoveJob {
  id: string;
  kind: "move" | "back";
  host: { id: string; label: string; ssh: string };
  steps: MoveStep[];
  done: boolean;
  error?: string;
  said?: string;
}
export interface HomeView {
  where: "here" | "taking" | "moving" | "host" | "back" | "gone";
  words: string;
  platform: string;
  machine: string;
  host?: { id: string; label: string; ssh: string; link: Link; offlineSince: number | null; error?: string };
  since?: number;
  came?: { from: string; at: number };
  to?: string;
  stalled?: boolean;
  setup?: SetupView | null;
  job?: MoveJob | null;
  hosts: { id: string; label: string; ssh: string; link: Link }[];
  canHost: boolean;
}
interface AlwaysOnState {
  login: { on: boolean; asked: boolean };
  quit: "ask" | "keep" | "quit";
  plugged: boolean;
  /** Awake the whole time it is plugged in ("Keep this Mac awake"). */
  stay?: boolean;
  onBattery: boolean;
  awake: boolean;
  crew: { mates: number } | null;
  platform: string;
}
type Bridge = { get(): Promise<AlwaysOnState | null>; set(p: Partial<{ login: boolean; loginAsked: boolean; quit: AlwaysOnState["quit"]; plugged: boolean; stay: boolean }>): Promise<AlwaysOnState | null> };
const bridge = (): Bridge | null => (typeof window !== "undefined" ? ((window as { fridayDesktop?: { alwaysOn?: Bridge } }).fridayDesktop?.alwaysOn ?? null) : null);

/** The desktop app's always-on settings, kept current; null in a browser (no app to start at login, nothing to quit). */
export function useAlwaysOn(): [AlwaysOnState | null, (p: Parameters<Bridge["set"]>[0]) => void] {
  const [s, setS] = useState<AlwaysOnState | null>(null);
  useEffect(() => {
    const b = bridge();
    if (!b) return;
    let live = true;
    const read = () => void b.get().then((x) => live && x && setS(x), () => {});
    read();
    const t = setInterval(read, 10_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, []);
  return [s, (p) => void bridge()?.set(p).then((x) => x && setS(x), () => {})];
}

/** Where the crew lives (GET /api/crew/home): every 10 s, every second while a move is under way. */
export function useCrewHome(identity: Identity): [HomeView | null, () => void] {
  const [v, setV] = useState<HomeView | null>(null);
  const [n, setN] = useState(0);
  const moving = (!!v?.job && !v.job.done) || v?.setup?.stage === "running";
  useEffect(() => {
    let live = true;
    const read = () => void api<HomeView>(identity, "/api/crew/home").then((x) => live && setV((was) => (JSON.stringify(was) === JSON.stringify(x) ? was : x)), () => {});
    read();
    const t = setInterval(read, moving ? 1_000 : 10_000);
    const on = () => read();
    addEventListener("friday:crew-home", on);
    return () => {
      live = false;
      clearInterval(t);
      removeEventListener("friday:crew-home", on);
    };
  }, [identity, moving, n]);
  const reload = useCallback(() => setN((x) => x + 1), []);
  return [v, reload];
}

const toneOf = (v: HomeView): "here" | "on" | "off" | "busy" => {
  if (v.where === "here") return v.setup?.stage === "running" ? "busy" : v.setup ? "off" : "here";
  if (v.where === "moving" || v.where === "back" || v.where === "taking") return "busy";
  return v.where === "host" && v.host?.link === "up" && !v.stalled ? "on" : "off";
};

/** The chip's words: where the crew runs, or how setting up its always-on computer stands. */
export function chipWords(v: HomeView): string {
  const s = v.where === "here" ? v.setup : null;
  if (!s) return v.words;
  if (s.stage === "running") return `Setting up ${s.label}…`;
  return s.stage === "ask" ? `${s.label} is ready for your crew` : s.stage === "stopped" ? `${s.label} isn't finished` : `${s.label} needs you`;
}

/** A folder as it fits a row: the home folder as ~, a long one by its last two parts. */
const shortPath = (p: string) => {
  const s = p.replace(/^\/(Users|home)\/[^/]+/, "~");
  const parts = s.split("/");
  return s.length > 34 && parts.length > 3 ? `…/${parts.slice(-2).join("/")}` : s;
};

/** Opens the move, from anywhere (the Crew page, Settings › Devices). */
export const openMove = () => dispatchEvent(new CustomEvent("friday:crew-move"));

/**
 * The Crew page's header chip: where the crew lives and whether it's reachable ("On this Mac", "On mini.local · online", "On
 * mini.local · offline since 3:10"), and its menu: move it, open it there, bring it back.
 */
export function CrewHomeChip({ identity, home: v, reload }: { identity: Identity; home: HomeView | null; reload: () => void }) {
  if (!v || (v.where === "here" && !v.canHost && !v.came)) return null;
  const back = () => void api(identity, "/api/crew/move/back", { method: "POST", body: "{}" }).then(reload, () => reload());
  return (
    <>
      <MenuButton
        className={`ao-chip ao-${toneOf(v)}`}
        label={`Where your crew runs: ${chipWords(v)}`}
        items={() => [
          v.where === "here" && { label: v.setup ? `Carry on with ${v.setup.label}…` : `Keep working when this ${v.machine} sleeps…`, icon: "server" as const, onSelect: openMove },
          v.where === "host" && v.host && { label: `Open the crew on ${v.host.label}`, icon: "external" as const, onSelect: () => openHost({ id: v.host!.id } as HostView) },
          v.where === "host" && { label: `Bring the crew back to this ${v.machine}`, icon: "arrowLeft" as const, onSelect: back, disabled: v.host?.link !== "up" },
          { label: "Other computers…", icon: "settings" as const, onSelect: openHostSettings },
        ]}
      >
        <span className="ao-dot" aria-hidden />
        <span className="ao-chip-words">{chipWords(v)}</span>
        <Icon name="chevronDown" size={13} className="ao-chip-caret" />
      </MenuButton>
      <MoveDialog identity={identity} home={v} reload={reload} />
    </>
  );
}

/**
 * The Crew page while the crew lives on another computer: nothing of it runs here, so the page says where it is, opens it there
 * (the host's own window, through its tunnel) and brings it back. A move or a return under way shows its steps.
 */
export function CrewAway({ identity, home: v, reload }: { identity: Identity; home: HomeView | null; reload: () => void }) {
  const [err, setErr] = useState("");
  if (!v || v.where === "here") return null;
  const job = v.job && (!v.job.done || v.job.error) ? v.job : null;
  const back = async () => {
    setErr("");
    try {
      await api(identity, "/api/crew/move/back", { method: "POST", body: "{}" });
    } catch (e) {
      setErr((e as Error).message);
    }
    reload();
  };
  const up = v.host?.link === "up";
  const line =
    v.where === "gone"
      ? `It runs on ${v.to ?? "your other computer"} now.`
      : v.where === "taking"
        ? "It starts here once all of it has arrived. If it doesn't, it's still on the other computer."
        : v.stalled
          ? `It stopped on ${v.host?.label} and hasn't started here. Bring it back to carry on.`
          : v.where === "host"
        ? up
          ? `Working there with this ${v.machine} shut. Open it to talk to your crew.`
          : `${v.host?.label} isn't answering${v.host?.error ? `: ${v.host.error}` : "."} If it's on, your crew is still working there. If not, turn it on.`
        : v.where === "moving"
          ? "Moving now. It's stopped here, and starts there in a moment."
          : "Coming back now. It's stopped there, and starts here in a moment.";
  return (
    <section className="ao-away" aria-label="Where your crew runs">
      <div className="ao-card">
        <div className="ao-head">
          <span className={`ao-ic ao-${toneOf(v)}`} aria-hidden>
            <ServerIcon size={16} />
          </span>
          <div className="ao-tt">
            <div className="ao-title">{v.where === "gone" || v.where === "taking" || v.stalled ? v.words : `Your crew runs on ${v.host?.label ?? "another computer"}`}</div>
            <div className="ao-line">{line}</div>
          </div>
          {v.where === "host" && v.host && (
            <span className="ao-acts">
              <Button variant="ghost" size="sm" icon={<ArrowLeftIcon size={14} />} onClick={() => void back()} disabled={!up}>
                Bring back
              </Button>
              {!v.stalled && (
                <Button variant="secondary" size="sm" onClick={() => openHost({ id: v.host!.id } as HostView)} disabled={!up}>
                  Open
                </Button>
              )}
            </span>
          )}
        </div>
        {job && <StepList label={job.kind === "move" ? `Moving to ${job.host.label}` : `Bringing back from ${job.host.label}`} steps={job.steps} />}
        {(err || job?.error) && (
          <p role="alert" className="ao-said ao-err">
            {err || job?.error}
          </p>
        )}
      </div>
    </section>
  );
}

type StepState = MoveStep["state"] | "needs";
function StepList({ label, steps }: { label: string; steps: { id: string; state: StepState; text: string }[] }) {
  return (
    <ol className="ao-steps" aria-label={label} aria-live="polite">
      {steps.map((s) => (
        <li key={s.id} className={`ao-step ${s.state}`}>
          <StatusMark state={s.state === "doing" ? "working" : s.state === "waiting" ? "queued" : s.state} label={{ done: "Done", failed: "Failed", doing: "Working on it", waiting: "Waiting", needs: "Needs you" }[s.state]} />
          <span>{s.text}</span>
        </li>
      ))}
    </ol>
  );
}

/**
 * Keep working when this computer sleeps (Arun, 2026-12-26): two ways, in plain words. This computer stays awake while it is plugged
 * in; or the crew lives on one that is always on, walked through here: which machine, what it still needs (local/always-on-setup.ts
 * does it and keeps how far it got), what goes, yes, and the move's own steps. The window can be shut at any point: what is under way
 * goes on, and the chip on the Crew page says how it stands.
 */
export function MoveDialog({ identity, home, reload }: { identity: Identity; home: HomeView; reload: () => void }) {
  const [open, setOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const [ssh, setSsh] = useState("");
  const [names, setNames] = useState<string[]>([]);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [map, setMap] = useState<Record<string, string | null>>({});
  const [replace, setReplace] = useState(false);
  const [apps, setApps] = useState(false);
  const [job, setJob] = useState<MoveJob | null>(null);
  const [on, setOn] = useAlwaysOn();
  const setup = home.setup ?? null;
  const plan = setup?.stage === "ask" ? setup.plan : undefined;
  const planned = plan ? setup!.id : "";
  useEffect(() => {
    const show = () => {
      setOpen(true);
      setPicking(false);
      setErr("");
      setReplace(false);
      setApps(false);
      setJob(null);
      reload();
    };
    addEventListener("friday:crew-move", show);
    return () => removeEventListener("friday:crew-move", show);
  }, [reload]);
  // The machines there are to pick from: those Friday has, and the names in ~/.ssh/config.
  useEffect(() => {
    if (!open || !picking) return;
    let live = true;
    api<{ ssh: string[] }>(identity, "/api/crew/home/setup").then((r) => live && setNames(r.ssh), () => {});
    return () => {
      live = false;
    };
  }, [open, picking, identity]);
  useEffect(() => {
    if (plan) setMap(Object.fromEntries(plan.folders.map((f) => [f.path, f.suggest])));
  }, [planned]); // eslint-disable-line react-hooks/exhaustive-deps
  // A move under way, also one begun before the window was shut and opened again.
  const running = home.job && !home.job.done && home.job.kind === "move" ? home.job : null;
  const seen = job && home.job?.id === job.id ? home.job : (job ?? running);
  useEffect(() => {
    if (open && running && running.id !== job?.id) setJob(running);
  }, [open, running, job]);

  const act = async (what: () => Promise<unknown>) => {
    setErr("");
    setBusy(true);
    try {
      await what();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
      reload();
    }
  };
  const post = <T,>(path: string, body: unknown = {}) => api<T>(identity, path, { method: "POST", body: JSON.stringify(body), timeout: 60_000 });
  const start = (to = ssh) => void act(async () => (await post("/api/crew/home/setup", { ssh: to }), setPicking(false)));
  const again = () => void act(() => post("/api/crew/home/setup/again"));
  const drop = () => void act(() => api(identity, "/api/crew/home/setup", { method: "DELETE" }));
  const go = () => void act(async () => setJob(await post<MoveJob>("/api/crew/move", { host: setup!.host, map, replace, apps })));

  const word = home.machine;
  const finished = !!seen?.done && !seen.error;
  const badFolder = !!plan?.folders.some((f) => map[f.path] !== null && !/^(\/|[A-Za-z]:[\\/])/.test(map[f.path] ?? ""));
  const blocked = !plan || !!plan.tools.length || (plan.replaces > 0 && !replace) || badFolder;
  const s = plan?.summary;
  const count = (n: number, one: string) => (n ? `${n} ${one}${n === 1 ? "" : "s"}` : "");
  const what = s ? [count(s.mates.length, "mate"), count(s.rooms, "room"), count(s.routines, "routine"), count(s.goals, "goal")].filter(Boolean).join(", ") : "";
  const view = seen ? "moving" : home.where !== "here" ? "away" : picking ? "pick" : setup ? "setup" : "choose";
  const shut = () => setOpen(false);
  const title = view === "choose" || view === "away" ? `Keep working when this ${word} sleeps` : view === "pick" ? "Pick a computer that's always on" : finished ? `Your crew runs on ${seen!.host.label}` : `Move your crew to ${view === "moving" ? seen!.host.label : setup!.label}`;
  const said = view === "choose" ? "Two ways to keep your crew going." : view === "pick" ? `A Mac or Linux computer you can reach over SSH.` : view === "away" ? home.words : finished ? `It keeps working there with this ${word} shut.` : setup?.stage === "ask" || view === "moving" ? "It runs in one place at a time." : setup?.stage === "running" ? "You can close this window. It carries on." : "Nothing has moved yet.";

  const footer =
    view === "moving" ? (
      seen!.error ? (
        <>
          <Button variant="ghost" onClick={shut}>
            Close
          </Button>
          {home.where === "here" && setup && <Button onClick={() => (setJob(null), again())}>Try again</Button>}
        </>
      ) : (
        <Button variant={finished ? "primary" : "secondary"} onClick={shut}>
          {finished ? "Done" : "Close"}
        </Button>
      )
    ) : view === "pick" ? (
      <>
        <Button variant="ghost" onClick={() => setPicking(false)}>
          Back
        </Button>
        <Button onClick={() => start()} disabled={busy || !ssh.trim()}>
          Check it
        </Button>
      </>
    ) : view === "setup" ? (
      <>
        <Button variant="ghost" onClick={drop} disabled={busy}>
          {setup!.stage === "ask" ? "Not now" : "Cancel"}
        </Button>
        {setup!.stage === "ask" ? (
          <Button onClick={go} disabled={blocked || busy}>
            Move crew
          </Button>
        ) : setup!.stage === "running" ? (
          <Button variant="secondary" onClick={shut}>
            Close
          </Button>
        ) : (
          <>
            {setup!.stage === "failed" && !setup!.host && (
              <Button variant="secondary" onClick={() => (setSsh(setup!.ssh), setErr(""), setPicking(true))} disabled={busy}>
                Change address
              </Button>
            )}
            <Button onClick={again} disabled={busy}>
              {setup!.next ?? "Try again"}
            </Button>
          </>
        )}
      </>
    ) : (
      <Button variant="secondary" onClick={shut}>
        Done
      </Button>
    );

  const picks = [...home.hosts.map((x) => ({ ssh: x.ssh, label: x.label, hint: x.link === "up" ? "Friday is on it" : "Not reachable now" })), ...names.filter((n) => !home.hosts.some((x) => x.ssh === n)).map((n) => ({ ssh: n, label: n, hint: "" }))].slice(0, 8);

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) reload();
      }}
      title={title}
      description={said}
      size="md"
      footer={footer}
    >
      <div className="ao-move">
        {view === "choose" && (
          <>
            <div className="ao-way">
              <div className="ao-way-text">
                <span className="ao-way-name">Keep this {word} awake</span>
                <span className="ao-said">{on ? stayWords(on.platform) : `Open Friday's desktop app on this ${word} to turn this on.`}</span>
              </div>
              <Switch label={`Keep this ${word} awake while it's plugged in`} on={!!on?.stay} disabled={!on} onChange={(v) => setOn({ stay: v })} />
            </div>
            {home.canHost && (
              <div className="ao-way">
                <div className="ao-way-text">
                  <span className="ao-way-name">Use a computer that's always on</span>
                  <span className="ao-said">A Mac mini at home, or one you rent. Your crew lives there and works with this {word} shut or off.</span>
                </div>
                <Button size="sm" onClick={() => setPicking(true)}>
                  Set up
                </Button>
              </div>
            )}
          </>
        )}
        {view === "pick" && (
          <>
            {picks.length > 0 && (
              <div className="ao-picks" role="group" aria-label="Computers you have">
                {picks.map((x) => (
                  <button key={x.ssh} type="button" className="ao-pick" disabled={busy} onClick={() => start(x.ssh)}>
                    <ServerIcon size={15} aria-hidden />
                    <span className="ao-pick-name">{x.label}</span>
                    {x.hint && <span className="ao-pick-hint">{x.hint}</span>}
                  </button>
                ))}
              </div>
            )}
            <TextField label={picks.length ? "Or type its address" : "Its address"} placeholder="maya@mini.local" value={ssh} autoFocus={!picks.length} autoCapitalize="off" spellCheck={false} onChange={(e) => setSsh(e.target.value)} onKeyDown={(e) => e.key === "Enter" && ssh.trim() && !busy && start()} />
            <p className="ao-said">On a Mac, turn on Remote Login in System Settings › General › Sharing: it shows the address. A rented computer's address comes from whoever you rent it from.</p>
          </>
        )}
        {view === "setup" && (
          <>
            {setup!.stage !== "ask" && <StepList label={`Setting up ${setup!.label}`} steps={setup!.steps} />}
            {setup!.error && (
              <p role={setup!.stage === "stopped" ? "status" : "alert"} className={`ao-said${setup!.stage === "failed" ? " ao-err" : ""}`}>
                {setup!.error}
              </p>
            )}
            {setup!.commands?.map((c) => (
              <div key={c} className="ao-problem">
                <span className="ao-problem-text">Run this in a terminal here. It signs you in there:</span>
                <code className="ao-cmd">{c}</code>
              </div>
            ))}
            {setup!.warn && <p className="ao-said ao-warn">{setup!.warn}</p>}
            {plan && (
              <>
                <div className="ao-goes">
                  <p className="ao-said">
                    <b>Goes to {setup!.label}:</b> {what}, with their memory, knowledge and plans.
                  </p>
                  <p className="ao-said">
                    <b>Stays here:</b> your coding tools' sign-ins and your coding sessions.
                  </p>
                </div>
                {plan.unsure.length > 0 && <p className="ao-said">Couldn't tell whether {plan.unsure.join(" and ")} {plan.unsure.length === 1 ? "is" : "are"} signed in there.</p>}
                {!!plan.apps?.length && <Checkbox variant="card" label={`Copy the sign-ins for ${plan.apps.length === 1 ? plan.apps[0] : `${plan.apps.length} connected apps`}`} description={`${plan.apps.length === 1 ? "" : `${plan.apps.join(", ")}. `}Without this your crew can't use ${plan.apps.length === 1 ? "it" : "them"} there. An app may still ask you to sign in again.`} checked={apps} onChange={(e) => setApps(e.target.checked)} />}
                {!!plan.again?.length && <p className="ao-said">Connect {plan.again.join(" and ")} again on {setup!.label}: {plan.again.length === 1 ? "its password stays" : "their passwords stay"} on this computer.</p>}
                {plan.folders.length > 0 && (
                  <div className="ao-folders" role="group" aria-label="Folders that aren't there">
                    <p className="ao-said">Not on {setup!.label}: say where each is there, or skip it.</p>
                    {plan.folders.map((f) => (
                      <div key={f.path} className="ao-folder">
                        <div className="ao-folder-from" title={f.path}>
                          {shortPath(f.path)}
                          <span className="ao-folder-who">{f.mates.join(", ")}</span>
                        </div>
                        <div className="ao-folder-to">
                          <TextField size="sm" aria-label={`Where ${f.path} is on ${setup!.label}`} value={map[f.path] ?? ""} disabled={map[f.path] === null} onChange={(e) => setMap((m) => ({ ...m, [f.path]: e.target.value }))} />
                          <Checkbox label="Skip" checked={map[f.path] === null} onChange={(e) => setMap((m) => ({ ...m, [f.path]: e.target.checked ? null : f.suggest }))} />
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                {plan.replaces > 0 && <Checkbox variant="card" label={`Replace the crew on ${setup!.label}`} description={`It has ${count(plan.replaces, "mate")} of its own, which go.`} checked={replace} onChange={(e) => setReplace(e.target.checked)} />}
              </>
            )}
          </>
        )}
        {view === "moving" && (
          <>
            <StepList label={`Moving to ${seen!.host.label}`} steps={seen!.steps} />
            {seen!.error && (
              <p role="alert" className="ao-said ao-err">
                {seen!.error}
              </p>
            )}
            {finished && <p className="ao-said">To bring it back, press where your crew runs on the Crew page.</p>}
          </>
        )}
        {view === "away" && <p className="ao-said">Your crew isn't on this {word}, so it can sleep.</p>}
        {err && (
          <p role="alert" className="ao-said ao-err">
            {err}
          </p>
        )}
      </div>
    </Dialog>
  );
}

/**
 * Open at login, asked once with a clear line (spec 24: on by default once there's a crew, never silently): on the Crew page in
 * the desktop app, until answered here or in Settings.
 */
export function LoginAsk() {
  const [s, set] = useAlwaysOn();
  if (!s || s.login.asked || s.login.on || !s.crew?.mates) return null;
  return (
    <section className="ao-card ao-ask" aria-label="Open at login">
      <div className="ao-head">
        <span className="ao-ic" aria-hidden>
          <MoonIcon size={16} />
        </span>
        <div className="ao-tt">
          <div className="ao-title">Start Friday when you log in?</div>
          <div className="ao-line">So your crew is back after a restart, without opening anything.</div>
        </div>
        <span className="ao-acts">
          <Button variant="ghost" size="sm" onClick={() => set({ loginAsked: true })}>
            Not now
          </Button>
          <Button size="sm" onClick={() => set({ login: true })}>
            Turn on
          </Button>
        </span>
      </div>
    </section>
  );
}

/**
 * Settings › Devices › This computer: open at login, what quitting does with the crew in hand, keeping it running while plugged
 * in (with the plain word on a closed lid), and where the crew runs.
 */
export function AlwaysOnRows({ identity, Row, Switch }: { identity: Identity; Row: (p: { label: string; setting: string; sub?: string; help?: string; children?: React.ReactNode }) => React.ReactElement; Switch: (p: { "aria-label": string; checked: boolean; onCheckedChange: (on: boolean) => void }) => React.ReactElement }) {
  const [s, set] = useAlwaysOn();
  const [v] = useCrewHome(identity);
  const mac = (s?.platform ?? v?.platform) === "darwin";
  const word = v?.machine ?? (mac ? "Mac" : "computer");
  return (
    <>
      {s && (
        <Row label="Open Friday when you log in" setting="open-at-login" sub={s.login.on ? "It starts in the background, so your crew is back after a restart." : undefined}>
          <Switch aria-label="Open Friday when you log in" checked={s.login.on} onCheckedChange={(on) => set({ login: on })} />
        </Row>
      )}
      {s && (
        <Row label="When you quit with the crew working" setting="quit-crew" help={`Closing the window always leaves Friday in the ${mac ? "menu bar" : "tray"}. This is for quitting.`}>
          <Picker
            label="When you quit with the crew working"
            value={s.quit}
            onChange={(q) => set({ quit: q })}
            options={[
              { value: "ask" as const, label: "Ask" },
              { value: "keep" as const, label: "Keep the crew running" },
              { value: "quit" as const, label: "Quit everything" },
            ]}
          />
        </Row>
      )}
      {s && (
        <Row label="Keep the crew running while plugged in" setting="crew-plugged" sub={s.awake ? `Keeping this ${word} awake for the crew now.` : mac ? "A closed lid still sleeps a Mac unless an external display is connected." : "Closing the lid may still sleep it."}>
          <Switch aria-label="Keep the crew running while plugged in" checked={s.plugged} onCheckedChange={(on) => set({ plugged: on })} />
        </Row>
      )}
      {v && v.canHost && (
        <Row label="Where your crew runs" setting="crew-home" sub={v.where === "here" && !v.setup ? undefined : chipWords(v)}>
          {v.where === "here" ? (
            <Button variant="secondary" size="sm" onClick={openMove}>
              {v.setup ? "Carry on…" : `Keep working when this ${word} sleeps…`}
            </Button>
          ) : v.where === "host" && v.host ? (
            <Button variant="secondary" size="sm" onClick={() => openHost({ id: v.host!.id } as HostView)}>
              Open on {v.host.label}
            </Button>
          ) : null}
        </Row>
      )}
      {v && <MoveDialog identity={identity} home={v} reload={() => dispatchEvent(new Event("friday:crew-home"))} />}
    </>
  );
}
