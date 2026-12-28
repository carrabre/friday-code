import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { Badge, Button, Dialog, EmptyState, NumberInput, SegmentedControl, Select, Spinner, TextArea, TextField } from "@/components/affect";
import { ExperimentCard, type ExperimentMetric } from "@/components/affect-pro/experiment-card";
import { FeedbackMemory } from "@/components/affect-pro/feedback-memory";
import { allSteps, buildLine, isAgentStep, JUDGE_CHECKS, newStep, STEP_START, stepEfforts, type Experiment, type ExperimentChange, type FactoryLine, type FactoryStep, type FactoryStepKind, type LearnedCheck, type LearnView, type WeekRight } from "../../factory-model.js";
import { EFFORT_LEVELS, ENGINE_EFFORT_INFO, ENGINE_MODEL_INFO, ENGINE_NAMES, ENGINE_TOOLS, type EngineTool } from "../../types.js";
import { api } from "../api.js";
import { pollWhileShown } from "../app-push.js";
import { useEffortLevels, useEngineModelInfo } from "../EngineModelPill.js";
import { Icon } from "../icons.js";
import type { Identity } from "../storage.js";
import { ContextMenu, MenuButton, type MenuItem } from "../ui.js";
import type { TabProps } from "./parts.js";
import "./learning.css";

/**
 * What the Factory learned (spec 36; Arun, 2026-12-25: "make it clear that this is a software factory where agents will learn and get
 * better to autonomously work for you"): how much was right the first time each week, the corrections and the checks they became, and
 * changes tried on past work. It says only what was counted: a worse week shows as plainly as a better one, a check that couldn't be
 * tried says so, and a difference luck could give has no winner.
 */
const DAY = 86_400_000, WEEK = 7 * DAY;
const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
const day = (at: number) => new Date(at).toLocaleDateString([], { month: "short", day: "numeric" });
const when = (at: number): string => {
  const ago = Date.now() - at;
  if (ago < 60_000) return "Just now";
  if (ago < 3_600_000) return `${plural(Math.floor(ago / 60_000), "minute")} ago`;
  if (ago < DAY) return `${plural(Math.floor(ago / 3_600_000), "hour")} ago`;
  return ago < 6 * DAY ? new Date(at).toLocaleDateString([], { weekday: "long" }) : day(at);
};
/** A correction this new and without a check yet is still being read. */
const READING = 10 * 60_000;
/** Bars: what it came from and what it caught, less what it got wrong. */
const strength = (c: LearnedCheck) => Math.max(0, Math.min(5, Math.ceil((c.corrections + c.caught - c.wrong) / 2)));
const SHOWN = 8;

function noteOf(c: LearnedCheck): string {
  if (c.state === "new") {
    if (!c.past) return "Couldn’t be tried on past mistakes";
    const { caught, of } = c.past;
    return caught === of && of ? `Would have caught ${of === 1 ? "the past mistake" : of === 2 ? "both past mistakes" : `all ${of} past mistakes`}` : `Would have caught ${caught} of ${plural(of, "past mistake")}`;
  }
  const said = c.told ? `${c.broken ? `Broken in ${c.broken} of ${plural(c.told, "task")}` : `Kept in ${c.told === 1 ? "the 1 task" : `all ${c.told} tasks`}`} since agents were told` : c.caught ? `Caught ${plural(c.caught, "mistake")}` : `Nothing caught yet${c.past ? "" : ", and it couldn’t be tried on past mistakes"}`;
  return c.wrong ? `${said}, ${plural(c.wrong, "false alarm")}` : said;
}
/** Wrong more often than right: it costs more than it saves, and Forget is in sight. */
const noisy = (c: LearnedCheck) => c.state === "kept" && c.wrong >= 3 && c.wrong > c.caught;

// ── Right the first time ─────────────────────────────────────────────────────────

/** Fewer weeks than this can't show which way it goes. */
const WEEKS_MIN = 3;
/** The server keeps this many: with all of them, the oldest may not be the first there was. */
const WEEKS_MAX = 12;
const weekOf = (at: number): string => ((n) => (n <= 0 ? "this week" : n === 1 ? "last week" : `in the week of ${day(at)}`))(Math.floor((Date.now() - at) / WEEK));

function Weeks({ weeks }: { weeks: WeekRight[] }) {
  const all = weeks.filter((w) => w.done > 0);
  const a = all[0], b = all.at(-1);
  const early = all.length < WEEKS_MIN || !a || !b;
  const words = () => {
    const by = b!.first * a!.done - a!.first * b!.done;
    return `${by > 0 ? "Up" : by < 0 ? "Down" : "The same"}: ${b!.first} of ${b!.done} ${weekOf(b!.at)}, ${a!.first} of ${a!.done} ${all.length < WEEKS_MAX ? "when you started" : weekOf(a!.at)}`;
  };
  return (
    <section className="fc-learning-card fc-learning-weeks" aria-labelledby="fc-learning-weeks">
      <div>
        <h3 id="fc-learning-weeks">Right the first time</h3>
        <p>{early ? `Still too early to tell. It takes ${WEEKS_MIN} weeks with finished work, and there ${all.length === 1 ? "is 1" : `are ${all.length || "none"}`} so far.` : words()}</p>
      </div>
      {!early && (
        <ol data-many={all.length > 8 || undefined}>
          {all.map((w) => (
            <li key={w.at} title={`${w.first} of ${w.done}, ${weekOf(w.at)}`}>
              <i aria-hidden><b style={{ height: `${Math.min(1, w.first / w.done) * 100}%` }} /></i>
              <span className="sr-only">{weekOf(w.at)}: </span>
              <span>{w.first} of {w.done}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

export function LearningTab(p: TabProps) {
  const { identity } = p;
  const folder = p.view.folder;
  const [learn, setLearn] = useState<LearnView | null>(null);
  const [err, setErr] = useState("");
  /** Pressed, and not answered yet: shown as done meanwhile. */
  const [keeping, setKeeping] = useState<Record<string, LearnedCheck["state"]>>({});
  const [acting, setActing] = useState<Record<string, "stop" | "use">>({});
  /** What the server said no to, beside the check or experiment it was about. */
  const [refused, setRefused] = useState<Record<string, string>>({});
  const [menu, setMenu] = useState<{ at: { x: number; y: number }; id: string } | null>(null);
  const [trying, setTrying] = useState(false);
  const [allChecks, setAllChecks] = useState(false);
  const [gonePile, setGonePile] = useState(false);

  // Only the newest read counts, and none asked for before a change was answered.
  const asked = useRef(0);
  const reload = useCallback(async () => {
    const n = ++asked.current;
    try {
      const v = await api<LearnView>(identity, `/api/factory/learn?folder=${encodeURIComponent(folder)}`);
      if (n === asked.current) (setLearn(v), setErr(""));
    } catch (e) {
      if (n === asked.current) setErr((e as Error).message);
    }
  }, [identity, folder]);
  useEffect(() => pollWhileShown(() => void reload(), { every: 5_000, on: ["factory"] }), [reload]);

  /** The page may be on another project once this tab is gone: it isn't told then. */
  const here = useRef(true);
  useEffect(() => ((here.current = true), () => void (here.current = false)), []);

  const post = <T,>(path: string, body: object) => api<T>(identity, `/api/factory/learn/${path}`, { method: "POST", body: JSON.stringify({ folder, ...body }) });
  const without = <T,>(r: Record<string, T>, id: string) => (({ [id]: _, ...rest }) => rest)(r);

  const decide = async (id: string, keep: boolean) => {
    const state = keep ? "kept" : "dropped";
    setKeeping((k) => ({ ...k, [id]: state }));
    setRefused((r) => without(r, id));
    try {
      await post("check", { id, keep });
      asked.current++;
      setLearn((v) => v && { ...v, checks: v.checks.map((c) => (c.id === id ? { ...c, state } : c)) });
    } catch (e) {
      setRefused((r) => ({ ...r, [id]: (e as Error).message }));
    }
    setKeeping((k) => without(k, id));
    void reload();
  };
  const act = async (id: string, what: "stop" | "use") => {
    setActing((a) => ({ ...a, [id]: what }));
    setRefused((r) => without(r, id));
    try {
      await post("act", { id, act: what });
      // Using one changes the line itself, which is read first: whether it is in use is read off the line.
      if (what === "use" && here.current) await p.reload();
      asked.current++;
      setLearn((v) => v && { ...v, experiments: v.experiments.map((x) => (x.id === id ? { ...x, state: what === "stop" ? "stopped" : "used" } : x)) });
    } catch (e) {
      setRefused((r) => ({ ...r, [id]: (e as Error).message }));
    }
    setActing((a) => without(a, id));
    void reload();
  };

  const button = p.actions && createPortal(
    <Button size="sm" icon={<Icon name="plus" size={14} />} disabled={!learn?.fixes || !p.view.lines.length} title={learn && !learn.fixes ? (learn.looked ? "There is no past work to try it on yet" : "Friday hasn’t looked for past work to try it on yet") : undefined} onClick={() => setTrying(true)}>
      Try a change
    </Button>,
    p.actions,
  );

  const head = (
    <>
      <header className="fc-learning-ask">
        <h2>Your factory gets better as you use it</h2>
        <p>Correct it once and keep the check. Every step that checks work looks for it from then on{(learn?.checks.filter((c) => c.state === "kept").length ?? 0) > JUDGE_CHECKS ? `, up to the ${JUDGE_CHECKS} that fit the work best` : ""}.</p>
      </header>
      <Weeks weeks={p.view.weeks} />
    </>
  );
  if (!learn)
    return (
      <div className="fc-learning">
        {button}
        {head}
        <div className="fc-learning-wait">
          {err ? (
            <>
              <p role="alert">{err}</p>
              <Button variant="secondary" size="sm" onClick={() => (setErr(""), void reload())}>Try again</Button>
            </>
          ) : (
            <Spinner size={16} label="Reading what it learned" />
          )}
        </div>
      </div>
    );

  const checks = learn.checks.map((c) => (keeping[c.id] ? { ...c, state: keeping[c.id]! } : c));
  const corrections = [...learn.corrections].sort((a, b) => a.at - b.at);
  // Kept ones first, each in the order of the corrections they came from, so the curves cross as little as they can.
  const place = (c: LearnedCheck) => corrections.findLastIndex((x) => x.check === c.id);
  const live = checks.filter((c) => c.state !== "dropped").sort((a, b) => Number(a.state === "new") - Number(b.state === "new") || place(a) - place(b));
  const extra = allChecks ? 0 : live.filter((c) => c.state !== "new").length - SHOWN;
  // The newest are shown, and whatever waits for an answer always is.
  let skip = Math.max(0, extra);
  const shown = live.filter((c) => c.state === "new" || skip-- <= 0);
  const gone = checks.filter((c) => c.state === "dropped");
  // A forgotten one that couldn't be kept again says so, even with the pile closed.
  const pile = gonePile || gone.some((c) => refused[c.id]);
  const items = (id: string): MenuItem[] => {
    const c = checks.find((x) => x.id === id);
    if (!c) return [];
    const busy = !!keeping[id];
    return [c.state === "new" && { label: "Keep", icon: "check", disabled: busy, onSelect: () => void decide(id, true) }, { label: "Forget", icon: "x", disabled: busy, onSelect: () => void decide(id, false) }];
  };

  return (
    <div className="fc-learning">
      {button}
      {head}
      <div role="status">{err && <p className="fc-learning-old">This couldn’t be read again, so what is below may be old.</p>}</div>
      <section className="fc-learning-card fc-learning-memory" aria-label="Corrections and checks">
        <div>
          <FeedbackMemory
            title="What it learned"
            feedbackTitle="You said"
            rulesTitle="Friday now checks"
            newTitle={live.filter((c) => c.state === "new").length === 1 ? "Keep this one?" : "Keep these?"}
            feedback={corrections.map((c) => ({ id: c.id, text: c.text, note: c.who === "You" ? when(c.at) : `${c.who}, ${when(c.at)}`, about: c.about, rule: c.check && !shown.some((s) => s.id === c.check) && live.some((s) => s.id === c.check) ? undefined : c.check, learning: !c.check && Date.now() - c.at < READING }))}
            rules={shown.map((c) => ({
              id: c.id,
              text: c.text,
              isNew: c.state === "new",
              strength: strength(c),
              note: noteOf(c),
              busy: !!keeping[c.id],
              error: refused[c.id],
              more: noisy(c) ? <Button size="sm" variant="ghost" disabled={!!keeping[c.id]} onClick={() => void decide(c.id, false)}>Forget</Button> : c.state === "kept" && <MenuButton className="fc-learning-more" compact end label={`More for ${c.text}`} items={() => items(c.id)} />,
            }))}
            onKeep={(id) => void decide(id, true)}
            onForget={(id) => void decide(id, false)}
            onRuleMenu={(id, e) => (e.preventDefault(), setMenu({ at: { x: e.clientX, y: e.clientY }, id }))}
            noFeedback={<EmptyState bare icon={null} title="Nothing corrected yet" text="Send work back with a word on why, and it shows here." />}
            noRules={<EmptyState bare icon={null} title="No checks yet" text="A correction becomes one, and you say if it stays." />}
            more={extra > 0 && <button type="button" className="fc-learning-all" onClick={() => setAllChecks(true)}>Show {extra} more</button>}
            below={
              <>
                {gone.length > 0 && (
                  <button type="button" className="fc-learning-all" aria-expanded={pile} onClick={() => setGonePile(!pile)}>{gone.length} forgotten</button>
                )}
                {pile && gone.map((c) => (
                  <div key={c.id} className="fc-learning-dropped">
                    <span title={c.text}>{c.text}</span>
                    <button type="button" disabled={!!keeping[c.id]} aria-label={`Keep after all: ${c.text}`} onClick={() => void decide(c.id, true)}>Keep</button>
                    {refused[c.id] && <p role="alert">{refused[c.id]}</p>}
                  </div>
                ))}
              </>
            }
          />
        </div>
      </section>
      {menu && <ContextMenu at={menu.at} compact items={() => items(menu.id)} onClose={() => setMenu(null)} />}

      <section aria-labelledby="fc-learning-tried">
        <h2 id="fc-learning-tried">Tried on your past work</h2>
        {learn.experiments.length ? (
          <div className="fc-learning-grid">
            {[...learn.experiments].sort((a, b) => b.at - a.at).map((x) => (
              <Tried key={x.id} x={x} line={p.view.lines.find((l) => l.id === x.lineId)} acting={acting[x.id]} error={refused[x.id]} act={(what) => void act(x.id, what)} />
            ))}
          </div>
        ) : (
          <EmptyState title="Nothing tried yet" icon={null} text={learn.fixes ? "Try a change on past work before it changes your steps." : learn.looked ? "This needs past changes with a test that fails without them. There are none yet." : "Friday looks for past changes to try it on while the Factory runs."} />
        )}
      </section>
      <TryDialog open={trying} onClose={() => setTrying(false)} identity={identity} folder={folder} lines={p.view.lines} fixes={learn.fixes} onStarted={reload} />
    </div>
  );
}

// ── One change, tried ────────────────────────────────────────────────────────────

/** The names the Try a change form gives read as questions; one the person typed that doesn't is asked about as it is. */
function question(x: Experiment): string {
  const name = x.name.trim();
  if (name.endsWith("?")) return name;
  const to = x.change.what === "set" ? x.change.to : {};
  const other = to.model || to.tool ? /^(.+?) for (.+)$/.exec(name) : null;
  if (other) return `Is ${other[1]} enough for ${other[2]}?`;
  const without = /^without (.+)$/i.exec(name);
  if (without) return `Would it do as well without ${without[1]}?`;
  return /^(\w{3,}ing|an?|new|low|medium|high)\b/i.test(name) ? `Would ${name[0]!.toLowerCase()}${name.slice(1)} help?` : `Does this help: ${name}?`;
}

/** Whether the line still has the change: the person may have changed that step, or the line, since. */
function stillIn(x: Experiment, line?: FactoryLine): boolean {
  if (!line) return false;
  const c = x.change, steps = allSteps(line.steps);
  const step = steps.find((s) => s.id === (c.what === "add" ? c.step.id : c.step));
  if (c.what === "remove") return !step;
  const want: Partial<FactoryStep> = c.what === "add" ? c.step : c.to;
  // "" and absent are both the tool's own.
  return !!step && (["tool", "model", "effort", "does"] as const).every((k) => (c.what === "set" && !(k in want)) || (step[k] ?? "") === (want[k] ?? ""));
}

function Tried({ x, line, acting, error, act }: { x: Experiment; line?: FactoryLine; acting?: "stop" | "use"; error?: string; act: (what: "stop" | "use") => void }) {
  const [a, b] = x.sides;
  const running = x.state === "running", better = x.state === "done" && x.verdict === "better";
  const title = question(x);
  const changed = x.state === "used" && !acting && !stillIn(x, line);
  const each = (n: number, of: number) => (of ? n / of : null);
  const base = each(a.usage, a.done);
  const usage = x.sides.map((s) => ((n) => (n === null || !base ? null : (n / base) * 100))(each(s.usage, s.done)));
  const metrics: [ExperimentMetric, ...ExperimentMetric[]] = [
    { id: "right", label: "Done right", values: x.sides.map((s) => each(s.right, s.done)), format: (n, i) => `${Math.round(n * x.sides[i]!.done)} of ${x.sides[i]!.done}`, full: 1 },
    { id: "usage", label: "Usage", values: usage, format: (n) => `${Math.round(n)}%` },
    { id: "tries", label: "Tries for each", values: x.sides.map((s) => each(s.tries, s.done)), format: (n) => n.toFixed(1) },
  ];
  const state = changed ? "Changed since" : x.state === "used" ? "In use" : x.state === "stopped" ? "Stopped" : x.verdict === "better" ? "Yes" : x.verdict === "worse" ? "No" : "No real difference";
  const foot = running ? (x.note ?? "Too early to say") : changed ? (line ? "Your steps were changed after you used this" : "The steps it was for aren’t here any more") : x.note ? x.note : x.state === "stopped" ? "Stopped before it could tell" : x.state === "used" ? "Your steps have this change" : x.verdict === "worse" ? "It got fewer right" : x.verdict === "better" ? "Done right" : "The difference could be luck";
  return (
    <ExperimentCard
      title={title}
      status={
        running ? (
          <span className="fc-learning-running">
            {x.note ? <Icon name="pause" size={12} /> : <Spinner size={12} />}
            {Math.min(a.done, b.done)} of {x.size}
          </span>
        ) : (
          <Badge size="md" tone={(x.state === "used" && !changed) || better ? "success" : "neutral"}>{state}</Badge>
        )
      }
      sides={x.sides.map((s) => ({ id: s.key, name: s.name, control: s.key === "A" }))}
      metrics={metrics}
      foot={foot}
      error={error}
      action={
        running ? (
          <Button variant="secondary" size="sm" loading={!!acting} aria-label={`Stop: ${title}`} onClick={() => act("stop")}>Stop</Button>
        ) : better ? (
          <Button size="sm" loading={!!acting} aria-label={`Use it: ${title}`} onClick={() => act("use")}>Use it</Button>
        ) : null
      }
    />
  );
}

// ── Try a change ─────────────────────────────────────────────────────────────────

const ADDABLE: FactoryStepKind[] = ["plan", "reproduce", "test", "walk", "review", "security", "command", "custom"];
type Part = "tool" | "model" | "effort" | "does";
const PARTS: { value: Part; label: string }[] = [{ value: "model", label: "Model" }, { value: "tool", label: "Tool" }, { value: "effort", label: "Effort" }, { value: "does", label: "Instructions" }];
/** What adding each is called, so its name reads as a question: "Would planning after “Show the bug” help?" */
const ADDING: Partial<Record<FactoryStepKind, string>> = { plan: "Planning", reproduce: "Showing the bug", test: "Writing a test", walk: "Checking it", review: "A second opinion", security: "A security check", command: "Running a command" };
const FIXES_MIN = 5, FIXES_START = 40;
/** The most the server keeps of a step's instructions (cleanLine). */
const DOES_MAX = 8000;

interface TryProps { open: boolean; onClose: () => void; identity: Identity; folder: string; lines: FactoryLine[]; fixes: number; onStarted: () => Promise<void> }

function TryDialog(p: TryProps) {
  // Each opening is a new form; while it closes the old one stays, so nothing changes under the eye.
  const [n, setN] = useState(0);
  const [was, setWas] = useState(p.open);
  if (was !== p.open) {
    setWas(p.open);
    if (p.open) setN(n + 1);
  }
  return <TryForm key={n} {...p} />;
}

function TryForm({ open, onClose, identity, folder, lines, fixes, onStarted }: TryProps) {
  const [lineId, setLine] = useState(buildLine(lines)?.id ?? "");
  const line = lines.find((l) => l.id === lineId) ?? buildLine(lines);
  const steps = useMemo(() => (line ? allSteps(line.steps) : []), [line]);
  const agents = steps.filter((s) => isAgentStep(s.kind));
  const [what, setWhat] = useState<ExperimentChange["what"]>("add");
  const [kind, setKind] = useState<FactoryStepKind>("plan");
  const [part, setPart] = useState<Part>("model");
  /** What was picked or typed for each choice, so going to another and back loses nothing. */
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [size, setSize] = useState(Math.min(FIXES_START, fixes));
  const [name, setName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const [err, setErr] = useState("");

  // Which steps it can be about. One that waits for the person, or merges, isn't part of a run on a past fix, and the line needs one that does the work.
  const from = what === "add" ? steps.filter((s) => s.kind !== "branch" && s.kind !== "merge") : what === "set" ? agents : steps.filter((s) => s.kind === "command" || (isAgentStep(s.kind) && agents.length > 1));
  const atKey = `${line?.id} at ${what}`, doesKey = `new ${kind}`;
  const step = from.find((s) => s.id === drafts[atKey]) ?? from[0];
  const toKey = `${line?.id} ${step?.id} ${part}`;
  const does = drafts[doesKey] ?? STEP_START[kind].does, to = drafts[toKey];
  // A tool Friday lists no models for, and its models' levels: as this computer says them.
  const listed = useEngineModelInfo(step?.tool ?? "claude", identity), said = useEffortLevels(step?.tool ?? "", step?.model ?? "", identity);
  const levels = !step?.tool ? [] : EFFORT_LEVELS[step.tool] ? stepEfforts(step.tool) : (said ?? []);
  const models = (step?.tool ? (ENGINE_MODEL_INFO[step.tool]?.length ? ENGINE_MODEL_INFO[step.tool] : listed) : []).filter((m) => !m.gate && m.id !== "auto" && m.id !== step?.model);
  const values: { value: string; label: string }[] = part === "model" ? models.map((m) => ({ value: m.id, label: m.label })) : part === "tool" ? ENGINE_TOOLS.filter((t) => t !== step?.tool).map((t) => ({ value: t, label: ENGINE_NAMES[t] })) : part === "effort" ? levels.filter((e) => e !== step?.effort).map((e) => ({ value: e, label: ENGINE_EFFORT_INFO[e].label })) : [];
  const words = part === "does" ? (to ?? step?.does ?? "") : "";
  const value = part === "does" ? words.trim() : (values.find((v) => v.value === to) ?? values[0])?.value ?? "";
  const shownValue = values.find((v) => v.value === value)?.label ?? "";

  const it = `“${step?.title}”`;
  const title = !step ? "" : what === "add" ? `${ADDING[kind] ?? "A new step"} after ${it}` : what === "remove" ? `Without ${it}` : part === "does" ? `New instructions for ${it}` : part === "effort" ? `${shownValue} effort for ${it}` : `${shownValue} for ${it}`;
  const same = part === "does" && value === step?.does.trim();
  const problem = !step ? (what === "add" ? "There is no step to add one after" : "There is no step to change this way") : what === "add" && !does.trim() ? "Say what the step does" : what === "set" && (!value || same) ? (part === "does" ? "Change the instructions first" : "There is nothing else to pick here") : "";

  const start = async () => {
    if (problem || !step || !line || sending.current) return;
    sending.current = true;
    const was = document.activeElement;
    const tool = step.tool ?? agents[0]?.tool;
    const change: ExperimentChange =
      what === "add"
        ? { what, after: step.id, step: newStep(kind, crypto.randomUUID().slice(0, 8), { does: does.trim(), ...(isAgentStep(kind) && tool ? { tool } : {}) }) }
        : what === "remove"
          ? { what, step: step.id }
          : // Another tool doesn't know this one's models.
            { what, step: step.id, to: part === "tool" ? { tool: value as EngineTool, model: "" } : ({ [part]: value } as Partial<Pick<FactoryStep, Part>>) };
    setBusy(true);
    setErr("");
    try {
      await api(identity, "/api/factory/learn/try", { method: "POST", body: JSON.stringify({ folder, name: (name ?? title).trim() || title, lineId: line.id, change, size }) });
      await onStarted();
      onClose();
    } catch (e) {
      setErr((e as Error).message);
      // Only a refusal opens the form again; one that went through is closing.
      sending.current = false;
      setBusy(false);
      requestAnimationFrame(() => was instanceof HTMLElement && was.focus());
    }
  };

  const draft = (key: string) => (v: string) => (setDrafts((d) => ({ ...d, [key]: v })), setErr(""));
  const pick = <T,>(set: (v: T) => void) => (v: T) => (set(v), setErr(""));
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && !busy && onClose()}
      title="Try a change"
      description="On past work, done again. Your steps stay as they are."
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button type="submit" form="fc-learning-try" loading={busy} disabled={!!problem}>Try it</Button>
        </>
      }
    >
      <form id="fc-learning-try" className="fc-learning-form" onSubmit={(e: FormEvent) => (e.preventDefault(), void start())}>
        <Select disabled={busy} label="For" value={line?.id ?? null} options={lines.map((l) => ({ value: l.id, label: l.name }))} onChange={pick(setLine)} />
        <SegmentedControl disabled={busy} fullWidth variant="tray" aria-label="What to change" value={what} options={[{ value: "add", label: "Add a step" }, { value: "remove", label: "Remove a step" }, { value: "set", label: "Change a step" }]} onChange={pick(setWhat)} />
        {what === "add" && (
          <div className="fc-learning-two">
            <Select disabled={busy} label="Step" value={kind} options={ADDABLE.map((k) => ({ value: k, label: STEP_START[k].title }))} onChange={pick((k: string) => setKind(k as FactoryStepKind))} />
            <Select disabled={busy} label="After" value={step?.id ?? null} options={from.map((s) => ({ value: s.id, label: s.title }))} onChange={draft(atKey)} />
          </div>
        )}
        {what === "add" && <TextArea disabled={busy} label={kind === "command" ? "Command" : "What it does"} minRows={2} maxLength={DOES_MAX} value={does} onChange={(e) => draft(doesKey)(e.target.value)} />}
        {what === "remove" && <Select disabled={busy} label="Step" value={step?.id ?? null} options={from.map((s) => ({ value: s.id, label: s.title }))} onChange={draft(atKey)} />}
        {what === "set" && (
          <>
            <div className="fc-learning-two">
              <Select disabled={busy} label="Step" value={step?.id ?? null} options={from.map((s) => ({ value: s.id, label: s.title }))} onChange={draft(atKey)} />
              <Select disabled={busy} label="What" value={part} options={PARTS} onChange={pick((v: string) => setPart(v as Part))} />
            </div>
            {part === "does" ? <TextArea disabled={busy} label="Instructions" minRows={3} maxLength={DOES_MAX} value={words} onChange={(e) => draft(toKey)(e.target.value)} /> : <Select disabled={busy} label="To" value={value || null} options={values} onChange={draft(toKey)} />}
          </>
        )}
        <div className="fc-learning-two">
          <TextField disabled={busy} label="Name" value={name ?? title} maxLength={60} onChange={(e) => setName(e.target.value)} onBlur={() => !name?.trim() && setName(null)} />
          <NumberInput disabled={busy} label="Past changes" value={size} min={Math.min(FIXES_MIN, fixes)} max={fixes} step={1} largeStep={10} onValueChange={(n) => n !== null && setSize(n)} />
        </div>
        <p className="fc-learning-hint">{problem || `Each is done twice, with and without it: ${size * 2} runs on your own accounts.`}</p>
        {err && <p className="fc-learning-error" role="alert">{err}</p>}
      </form>
    </Dialog>
  );
}
