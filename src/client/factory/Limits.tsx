import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Button, NumberInput, SegmentedControl, Select, Switch, TagInput, TextField } from "@/components/affect";
import { ConfidenceGate, type GateItem } from "@/components/affect-pro/confidence-gate";
import { AT_ONCE_MAX, cleanPaths, isAgentStep, LIMITS_DEFAULT, type FactoryItem, type FactoryLimits, type PastRisk } from "../../factory-model.js";
import { api } from "../api.js";
import { EngineMark } from "../BrandMarks.js";
import { Icon, type IconName } from "../icons.js";
import type { Identity } from "../storage.js";
import { useConfirm } from "../ui.js";
import type { TabProps } from "./parts.js";
import "./limits.css";

/**
 * The Factory's Rules (spec 36; Arun, 2026-12-25: "make it so fkn simple for anyone to use and fully understand"): what it may
 * merge on top, what Friday always asks about, how much it does and where it looks for work; the rest waits under More options. There is no
 * Save: each change is sent as it is made, one at a time.
 */
type Edit = { field: string; to: (l: FactoryLimits) => FactoryLimits; /** Not sent before then: a line being dragged, a held − or +. */ due: number };

/**
 * A project's changes on their way. The routes take the limits whole, so each is made on what the server last answered and sent
 * after the one before it is answered: a slow answer can't undo a newer change, and a refused one takes only itself back. Kept
 * outside the page, so leaving the tab mid-way loses nothing.
 */
class Saver {
  private queue: Edit[] = [];
  private busy = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private subs = new Set<() => void>();
  private server: FactoryLimits | undefined;
  /** What is shown: the server's, with everything not yet answered on top. */
  now: { limits: FactoryLimits; errors: Record<string, string> } | undefined;
  /** The tab while it is open on this project. Told nothing once it isn't: the page may be on another project by then. */
  private page: TabProps | undefined;
  /** Something was saved with nobody told, so what the page has is from before it. */
  private untold = false;
  private old: FactoryLimits | undefined;
  constructor(private folder: string, private identity: Identity) {}

  open(p: TabProps) {
    this.page = p;
    if (!this.untold) return;
    this.untold = false;
    this.old = p.view.limits;
    void p.reload();
  }
  close = () => void (this.page = undefined);

  subscribe = (f: () => void) => (this.subs.add(f), () => void this.subs.delete(f));
  private show(errors = this.now?.errors ?? {}) {
    this.now = { limits: this.queue.reduce((l, e) => e.to(l), this.server!), errors };
    for (const f of this.subs) f();
  }
  /** What the page read. While a change is on its way it may be from before it. */
  read(l: FactoryLimits) {
    if (l === this.server || l === this.old || (this.now && (this.busy || this.queue.length))) return;
    this.server = l;
    this.show();
  }
  change(field: string, to: Edit["to"], wait = 0) {
    // One not sent yet is replaced; the one on its way isn't.
    this.queue = this.queue.filter((e, i) => e.field !== field || (this.busy && i === 0));
    this.queue.push({ field, to, due: Date.now() + wait });
    const { [field]: _, ...errors } = this.now?.errors ?? {};
    this.show(errors);
    void this.send();
  }
  private async send() {
    const e = this.queue[0];
    clearTimeout(this.timer);
    if (this.busy || !e) return;
    if (e.due > Date.now()) return void (this.timer = setTimeout(() => void this.send(), e.due - Date.now()));
    this.busy = true;
    let refused = "";
    try {
      const { limits } = await api<{ limits: FactoryLimits }>(this.identity, "/api/factory/limits", { method: "PUT", body: JSON.stringify({ folder: this.folder, limits: e.to(this.server!) }) });
      this.server = limits;
      if (this.page) this.page.patch((v) => ({ ...v, limits }));
      else this.untold = true;
    } catch (x) {
      refused = (x as Error).message;
    }
    this.busy = false;
    this.queue.shift();
    this.show(refused ? { ...this.now!.errors, [e.field]: refused } : undefined);
    if (refused) void this.page?.reload();
    void this.send();
  }
}
const savers = new Map<string, Saver>();
const saverOf = (folder: string, identity: Identity): Saver => savers.get(folder) ?? (savers.set(folder, new Saver(folder, identity)), savers.get(folder)!);

/** The tool that wrote a change, for its mark, while the change is still among the items. */
const writer = (i?: FactoryItem) => i?.runs.find((r) => r.kind === "code" && r.tool)?.tool ?? i?.runs.find((r) => isAgentStep(r.kind) && r.tool)?.tool;
const plural = (n: number, one: string) => `${n.toLocaleString()} ${one}${n === 1 ? "" : "s"}`;
const PAST_MAX = 200;
/** Fewer past changes than this say nothing about where the line should be. */
const FEW = 5;
const YOURS: { k: "signIn" | "payments" | "database" | "deploys"; label: string; icon: IconName }[] = [{ k: "signIn", label: "Sign-in", icon: "user" }, { k: "payments", label: "Payments", icon: "shield" }, { k: "database", label: "Database", icon: "server" }, { k: "deploys", label: "Deploys", icon: "globe" }];
/** What says its refusal only under More options, so that opens when one lands there. */
const MORE = ["all", "waiting", "runs", "undoIfBroken", "sources.issue.label", "outside"];
const USING: { value: FactoryLimits["whenUsing"]; label: string }[] = [{ value: "slow", label: "Slow down" }, { value: "pause", label: "Pause" }, { value: "same", label: "Keep going" }];

export function LimitsTab(p: TabProps) {
  const saver = saverOf(p.view.folder, p.identity);
  if (!saver.now) saver.read(p.view.limits);
  useEffect(() => {
    saver.open(p);
    saver.read(p.view.limits);
  }); // every time it is drawn: `read` and `open` do nothing twice
  useEffect(() => saver.close, [saver]);
  const { limits: l, errors } = useSyncExternalStore(saver.subscribe, () => saver.now!);
  const [confirm, confirmBox] = useConfirm();
  const refused = MORE.filter((f) => errors[f]).join();
  const [more, setMore] = useState(!!refused);
  // A new one opens it, however long the answer took; folded after that, it stays folded.
  useEffect(() => {
    if (refused) setMore(true);
  }, [refused]);

  const set = <K extends keyof FactoryLimits>(k: K, v: FactoryLimits[K], wait?: number) => saver.change(k, (x) => ({ ...x, [k]: v }), wait);
  const yours = <K extends keyof FactoryLimits["yours"]>(k: K, v: FactoryLimits["yours"][K]) => saver.change(`yours.${k}`, (x) => ({ ...x, yours: { ...x.yours, [k]: v } }));
  const source = <K extends keyof FactoryLimits["sources"]>(k: K, v: Partial<FactoryLimits["sources"][K]> | boolean, field: string = k) =>
    saver.change(`sources.${field}`, (x) => ({ ...x, sources: { ...x.sources, [k]: typeof v === "boolean" ? v : { ...(x.sources[k] as object), ...v } } }));

  const past = [...p.view.past].sort((a, b) => a.at - b.at).slice(-PAST_MAX);
  const gate = (c: PastRisk, i: number): GateItem => {
    const tool = i === past.length - 1 ? writer(p.view.items.find((x) => x.id === c.id)) : undefined;
    return { id: c.id, score: c.score, title: c.title, wrong: c.wrong, held: c.guard, facts: [plural(c.files, "file"), c.test ? "Has a test" : "No test"], mark: tool ? <EngineMark tool={tool} size={14} /> : <Icon name="factory" size={14} /> };
  };

  const few = past.length < FEW;
  const wrong = (of: PastRisk[]) => of.filter((c) => c.wrong).length;
  const under = past.filter((c) => !c.guard && c.score < l.mergeUnder);

  const error = (field: string) => errors[field] && <p className="fc-limits-error" role="alert">{errors[field]}</p>;
  /** A setting with its control at the end; what the server refused is said under it. */
  const row = (label: string, field: string, control: ReactNode) => (
    <div className="fc-limits-row">
      <div>
        <span>{label}</span>
        {control}
      </div>
      {error(field)}
    </div>
  );
  const flip = (label: string, field: string, on: boolean, go: (on: boolean) => void) => (
    <div className="fc-limits-row">
      <Switch label={label} placement="end" checked={on} onChange={(e) => go(e.target.checked)} />
      {error(field)}
    </div>
  );
  const number = (label: string, k: "atOnce" | "waiting", min: number, max: number) =>
    row(label, k, <NumberInput className="fc-limits-number" size="sm" aria-label={label} value={l[k]} min={min} max={max} onValueChange={(n) => n !== null && set(k, n, 350)} />);
  const choice = <K extends "whenUsing" | "runs" | "outside">(label: string, k: K, options: { value: FactoryLimits[K]; label: string }[]) =>
    row(label, k, <Select size="sm" aria-label={label} value={l[k]} onChange={(v) => set(k, v as FactoryLimits[K])} options={options} />);

  return (
    <div className="fc-limits">
      {confirmBox}

      <header className="fc-limits-ask">
        <div>
          <h2 id="fc-limits-ask">What may Friday merge by itself?</h2>
          <p>{few ? (l.mergeOn ? "Drag the line to say how big is too big." : "Every change waits for you.") : `Each square is one of your last ${plural(past.length, "change")}.${l.mergeOn ? " Drag the line." : ""}`}</p>
        </div>
        <SegmentedControl variant="tray" aria-labelledby="fc-limits-ask" value={l.mergeOn ? "small" : "none"} options={[{ value: "none", label: "Nothing, always ask me" }, { value: "small", label: "The small, safe ones" }]} onChange={(v) => set("mergeOn", v === "small")} />
      </header>
      {error("mergeOn")}

      <section className="fc-limits-card fc-limits-gate" aria-label="Your past changes">
        <div>
          <ConfidenceGate
            items={past.map(gate)}
            threshold={l.mergeUnder}
            onThresholdChange={(n) => set("mergeUnder", n, 350)}
            on={l.mergeOn}
            offText="Nothing merges without you"
            fewText={few ? `${past.length ? `Only ${plural(past.length, "change")} so far` : "No changes yet"}. They show here from ${FEW} on.` : undefined}
            note={error("mergeUnder")}
            newestLabel="Newest change"
            ends={["Small and safe", "Big or risky"]}
            heldLabel="Always asks you"
            handle="Your line"
            lineLabel="Your line: Friday merges what is smaller and safer"
            auto={{ label: "Friday merges", via: l.mergeOn ? `${wrong(under)} went wrong` : "Nothing", icon: <Icon name="zap" size={14} /> }}
            review={{ label: "Asks you", via: `${wrong(past) - (l.mergeOn ? wrong(under) : 0)} had a problem`, icon: <Icon name="user" size={14} /> }}
          />
        </div>
      </section>

      <div className="fc-limits-cards">
        <section className="fc-limits-card" aria-labelledby="fc-limits-yours">
          <h2 id="fc-limits-yours">Always ask me about</h2>
          <div className="fc-limits-tiles">
            {YOURS.map(({ k, label, icon }) => (
              <button key={k} type="button" role="switch" aria-checked={l.yours[k]} className="fc-limits-tile" onClick={() => yours(k, !l.yours[k])}>
                <span><Icon name={icon} size={14} /></span>
                {label}
              </button>
            ))}
          </div>
          {YOURS.map(({ k }) => errors[`yours.${k}`] && <div key={k}>{error(`yours.${k}`)}</div>)}
          <TagInput
            className="fc-limits-paths"
            aria-label="Folders and files to always ask me about"
            placeholder="Add a folder or file"
            value={l.yours.paths}
            normalize={(t) => cleanPaths([t])[0] ?? t.trim()}
            validate={(t) => (!cleanPaths([t]).length ? "Use a folder or file inside the project" : l.yours.paths.length >= 50 ? "50 is the most it can hold" : true)}
            onChange={(paths) => yours("paths", paths)}
            error={errors["yours.paths"]}
          />
        </section>

        <section className="fc-limits-card" aria-labelledby="fc-limits-runs">
          <h2 id="fc-limits-runs">How much it does</h2>
          {number("Changes at the same time", "atOnce", 1, AT_ONCE_MAX)}
          <StopAt value={l.stopAt} used={p.view.used} onChange={(n) => set("stopAt", n, 350)} />
          {error("stopAt")}
          {/* Paused is chosen under More options; the switch says so rather than call it slow. */}
          {flip(l.whenUsing === "pause" ? "Pause while I use the computer" : "Slow down while I use the computer", "whenUsing", l.whenUsing !== "same", (on) => set("whenUsing", on ? "slow" : "same"))}
        </section>

        <section className="fc-limits-card" aria-labelledby="fc-limits-sources">
          <h2 id="fc-limits-sources">Where it looks for work</h2>
          {flip("GitHub issues", "sources.issue.on", l.sources.issue.on, (on) => source("issue", { on }, "issue.on"))}
          {l.sources.issue.on && !l.sources.issue.label.trim() && <p className="fc-limits-hint">Takes none until it has a label, under More options</p>}
          {flip("Failing checks", "sources.checks", l.sources.checks, (on) => source("checks", on))}
          {/* No Sentry: Friday can't read it yet (factory-sources.ts), so a switch for it would do nothing. */}
          {flip("Linear", "sources.linear", l.sources.linear, (on) => source("linear", on))}
          {flip("Reading the code", "sources.code", l.sources.code, (on) => source("code", on))}
        </section>
      </div>

      <button type="button" className="fc-limits-more" aria-expanded={more} aria-controls="fc-limits-more" onClick={() => setMore(!more)}>
        More options
        <Icon name="chevronRight" size={14} />
      </button>
      <section id="fc-limits-more" className="fc-limits-card fc-limits-rest" aria-label="More options" hidden={!more}>
        {number("Start nothing new while this many wait for me", "waiting", 1, 50)}
        {choice("Runs", "runs", [{ value: "press", label: "When I press start" }, { value: "always", label: "Always, also after a restart" }])}
        {choice("While I use the computer", "whenUsing", USING)}
        {flip("Undo Friday’s own merge if it breaks main", "undoIfBroken", l.undoIfBroken, (on) => set("undoIfBroken", on))}
        {row("Only GitHub issues with this label", "sources.issue.label", <IssueLabel value={l.sources.issue.label} onSave={(label) => source("issue", { label }, "issue.label")} />)}
        {choice("GitHub issues from people outside the project", "outside", [{ value: "ask", label: "Ask me first" }, { value: "never", label: "Never" }])}
        <Button
          variant="ghost"
          size="sm"
          onClick={() => confirm({ title: "Reset the rules?", body: "Everything here goes back to how a new project starts. Friday merges nothing by itself then, and your own folders and files are taken off the list.", action: "Reset", danger: false, onConfirm: () => saver.change("all", () => LIMITS_DEFAULT) })}
        >
          Reset the rules
        </Button>
        {error("all")}
      </section>
    </div>
  );
}

const STOP_MIN = 5;
/** The week so far, and where it stops: a mark to drag, and the same number to type. */
function StopAt({ value, used, onChange }: { value: number; used?: number; onChange: (n: number) => void }) {
  return (
    <div className="fc-limits-stop">
      <div>
        <span>Stops at</span>
        <NumberInput size="sm" aria-label="Stops at, percent of my week" value={value} min={STOP_MIN} max={100} step={5} unit="%" onValueChange={(n) => n !== null && onChange(n)} />
        <span>of my week</span>
        {used !== undefined && <small>{Math.round(used)}% used</small>}
      </div>
      <div className="fc-limits-week">
        <i style={{ width: `${Math.min(100, Math.max(0, used ?? 0))}%` }} />
        <input type="range" min={0} max={100} value={value} aria-label="Where my week stops" aria-valuetext={`${value}% of my week`} onChange={(e) => onChange(Math.max(STOP_MIN, Number(e.target.value)))} />
        <b style={{ left: `${value}%` }} aria-hidden />
      </div>
    </div>
  );
}

/** The label an issue needs, saved when typing is done; Escape puts back what it was. Without one no issue is taken, so it is never saved empty. */
function IssueLabel({ value, onSave }: { value: string; onSave: (label: string) => void }) {
  const [typed, setTyped] = useState<string | null>(null);
  const done = () => {
    setTyped(null);
    if (typed?.trim() && typed.trim() !== value) onSave(typed.trim());
  };
  // Another tab pressed takes the box away before it is told it lost the keyboard.
  const leave = useRef(done);
  leave.current = done;
  useEffect(() => () => leave.current(), []);
  return (
    <TextField
      size="sm"
      className="fc-limits-label"
      aria-label="Only issues with this label"
      placeholder="A label"
      maxLength={50}
      spellCheck={false}
      prefix={
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden>
          <path d="M12 2H2v10l9.3 9.3a1 1 0 0 0 1.4 0l8.6-8.6a1 1 0 0 0 0-1.4zM7 7h.01" strokeLinecap="round" />
        </svg>
      }
      value={typed ?? value}
      onChange={(e) => setTyped(e.target.value)}
      onBlur={done}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.nativeEvent.isComposing) done();
        if (e.key === "Escape" && typed !== null) (e.stopPropagation(), setTyped(null));
      }}
    />
  );
}
