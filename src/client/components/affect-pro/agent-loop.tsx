// Agent Loop (affectUI Pro, rebuilt by hand from its public docs, clean style; no Pro source fetched): agents working in steps as a row
// of cards, and every time the work went back drawn as an arc underneath. The running step has a blue wash and a bar, the one that
// waits for the person an amber one; a step, an arc and an artifact each open a card. The Factory's Work tab (spec 36).
// Ours: a row that would shrink past reading stacks instead, what the run produced is a part of its own (LoopArtifacts), and a clip or
// picture opens large (onMedia).
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { Popover } from "../affect/popover.js";
import { Spinner } from "../affect/spinner.js";
import { Icon } from "../../icons.js";

/** `yours`: it waits for the person. `planned`: only proposed, so it is neither waiting nor faded. */
export type LoopStatus = "planned" | "queued" | "running" | "done" | "failed" | "yours";
export type LoopStep = {
  id: string;
  label: string;
  status: LoopStatus;
  /** Who does it, by name, for its card and a screen reader. */
  model?: string;
  logo?: ReactNode;
  /** One short line on what it did or is doing. */
  summary?: string;
  /** A second, quieter one. */
  facts?: string;
  /** 0 to 1 on the running step; left out, its bar sweeps. */
  progress?: number;
  runs?: number;
  /** It waits for the one before it: a line is drawn between them. */
  joined?: boolean;
  /** Pressing it does this instead of opening its card. */
  onPress?: () => void;
  /** More for its card. */
  body?: ReactNode;
};
export type LoopBack = { from: string; to: string; count: number; label?: string; reasons?: string[] };
export type LoopArtifact = {
  id: string;
  kind: "clip" | "picture" | "test" | "log";
  title: string;
  /** Under the title: "Clip from Prove". */
  meta?: string;
  step?: string;
  badge?: { text: string; tone: "blue" | "green" | "red" };
  src?: string;
  lines?: string[];
};

const STATUS = { planned: "", queued: "not started", running: "running", done: "done", failed: "failed", yours: "waiting for you" } as const;
const H = 96;
/** Stacked, its two quiet lines share one. */
const LOW = 64;
const times = (n: number) => (n === 1 ? "1 time" : `${n} times`);

/** Where each arc runs: its two ends and how deep it hangs, so a short one sits inside a long one and none cross. */
function arcs(loops: readonly { a: number; b: number }[], at: (i: number) => number, room: number): { x1: number; x2: number; deep: number }[] {
  const order = loops.map((_, i) => i).sort((p, q) => loops[p]!.b - loops[p]!.a - (loops[q]!.b - loops[q]!.a));
  const deep: number[] = [];
  for (const i of order) {
    const taken = order.filter((j) => deep[j] !== undefined && loops[j]!.a <= loops[i]!.b && loops[j]!.b >= loops[i]!.a).map((j) => deep[j]!);
    let d = 0;
    while (taken.includes(d)) d++;
    deep[i] = d;
  }
  const x = (node: number, i: number, end: "from" | "to"): number => {
    const ends = [
      ...loops.map((l, j) => ({ j, end: "from" as const, on: l.b === node })).filter((e) => e.on).sort((p, q) => deep[p.j]! - deep[q.j]!),
      ...loops.map((l, j) => ({ j, end: "to" as const, on: l.a === node })).filter((e) => e.on).sort((p, q) => deep[q.j]! - deep[p.j]!),
    ];
    // An arc back to the step it left goes out at the right and comes in at the left.
    const n = ends.findIndex((e) => e.j === i && e.end === end);
    const own = loops[i]!.a === loops[i]!.b ? ends.length - 1 - n : n;
    return at(node) + (own - (ends.length - 1) / 2) * Math.min(40, room / (ends.length + 1));
  };
  return loops.map((l, i) => ({ x1: x(l.b, i, "from"), x2: x(l.a, i, "to"), deep: deep[i]! }));
}

export function AgentLoop({ steps, loops = [], label, unit = "step" }: { /** What each is called to a screen reader: "piece 2 of 3". */ unit?: string; steps: LoopStep[]; loops?: LoopBack[]; /** The run's name, for a screen reader. */ label: string }) {
  const root = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [at, setAt] = useState<string | null>(null);
  const anchor = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    setWide(el.clientWidth);
    const ro = new ResizeObserver(() => setWide(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const n = steps.length;
  const place = new Map(steps.map((s, i) => [s.id, i]));
  // A loop nobody took, to a step that isn't here, or forwards, is left out.
  const seen = new Set<string>();
  const back = loops.flatMap((l) => {
    const a = place.get(l.to), b = place.get(l.from), key = `${l.from} ${l.to}`;
    if (!l.count || a === undefined || b === undefined || a > b || seen.has(key)) return [];
    seen.add(key);
    return [{ ...l, a, b, key: `loop ${key}` }];
  });

  // The cards share the width, 124 to 260 each; short of room the gaps narrow, then the row shrinks, and past reading it stacks.
  let gap = steps.some((s) => s.joined) ? 34 : 18;
  let w = n ? (wide - gap * (n - 1)) / n : 0;
  if (w < 124) (gap = 8), (w = Math.max(124, (wide - gap * (n - 1)) / n));
  w = Math.min(260, w);
  const scale = Math.min(1, wide / Math.max(1, n * w + (n - 1) * gap));
  const stack = wide > 0 && (wide < 560 || scale < 0.7);
  const side = stack && back.length ? 36 + 26 * Math.min(3, back.length) : 0;
  const run = arcs(back, stack ? (i) => i * (LOW + 10) + LOW / 2 : (i) => i * (w + gap) + w / 2, stack ? LOW * 0.8 : w);
  const deepest = run.reduce((m, r) => Math.max(m, r.deep), -1);
  const under = deepest < 0 || stack ? 0 : 50 + deepest * 34;

  // What was sent back while this is open runs a light back along its arc at once.
  const was = useRef(new Map<string, number>());
  const [lit, setLit] = useState<string | null>(null);
  const counts = back.map((l) => `${l.key}=${l.count}`).join();
  useEffect(() => {
    const more = back.find((l) => was.current.has(l.key) && l.count > was.current.get(l.key)!);
    was.current = new Map(back.map((l) => [l.key, l.count]));
    if (!more) return;
    setLit(more.key);
    const t = setTimeout(() => setLit(null), 1400);
    return () => clearTimeout(t);
  }, [counts]); // eslint-disable-line react-hooks/exhaustive-deps

  /** What stands forward while something is pointed at: a step with its loops, an arc with its two steps. */
  const near = (key: string, ids: (string | undefined)[]): true | undefined => {
    if (!back.length || !over || over === key) return undefined;
    const l = back.find((x) => x.key === over);
    const forward = l ? [`step ${l.from}`, `step ${l.to}`] : [over];
    return ids.some((x) => x && forward.includes(x)) ? undefined : true;
  };
  const point = (key: string) => ({ onPointerEnter: () => setOver(key), onPointerLeave: () => setOver(null) });
  const toggle = (key: string) => (e: { currentTarget: HTMLElement }) => {
    anchor.current = e.currentTarget;
    setOpen(open === key ? null : key);
  };
  const close = () => setOpen(null);

  const running = steps.find((s) => s.status === "running");
  const failed = steps.find((s) => s.status === "failed");
  const yours = steps.find((s) => s.status === "yours");
  const rove = at && place.has(at) ? at : (running ?? yours ?? steps[0])?.id;
  const keys = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const to = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1, Home: 0, End: n - 1 }[e.key];
    if (to === undefined || to < 0 || to >= n) return;
    e.preventDefault();
    root.current?.querySelectorAll<HTMLElement>("[data-loop-step]")[to]?.focus();
  };

  const openStep = steps.find((s) => `step ${s.id}` === open);
  const openLoop = back.find((l) => l.key === open);
  const nameOf = (id: string) => steps[place.get(id)!]?.label ?? id;

  return (
    <div className="ui-loop" ref={root} data-stack={stack || undefined}>
      <style href="ui-loop-clean" precedence="default">
        {css}
      </style>
      <span className="sr-only" role="status">
        {running ? `Running: ${running.label}` : failed ? `Failed: ${failed.label}` : yours ? yours.label : n && steps.every((s) => s.status === "done") ? "Done" : ""}
      </span>
      {wide > 0 && (
        <div className="ui-loop__fit" style={stack ? undefined : { height: (H + under) * scale }}>
          <div className="ui-loop__run" style={stack ? { paddingRight: side } : { width: n * w + (n - 1) * gap, transform: scale < 1 ? `scale(${scale})` : undefined }}>
            <ol className="ui-loop__steps" aria-label={label} data-tight={gap === 8 || undefined} style={{ gap: stack ? 10 : gap }}>
              {steps.map((s, i) => {
                const key = `step ${s.id}`;
                return (
                  <li key={s.id} data-joined={s.joined || undefined} style={{ ...(stack ? {} : { width: w }), "--i": i } as CSSProperties}>
                    <button
                      type="button"
                      data-loop-step=""
                      className="ui-loop__step"
                      data-status={s.status}
                      data-dim={near(key, [key])}
                      tabIndex={rove === s.id ? 0 : -1}
                      aria-haspopup={s.onPress ? undefined : "dialog"}
                      aria-expanded={s.onPress ? undefined : open === key}
                      title={s.label}
                      aria-label={[s.label, `${unit} ${i + 1} of ${n}`, STATUS[s.status], s.model, s.summary, s.facts, (s.runs ?? 0) > 1 ? `ran ${times(s.runs!)}` : ""].filter(Boolean).join(", ")}
                      onFocus={() => setAt(s.id)}
                      onKeyDown={(e) => keys(e, i)}
                      onClick={s.onPress ?? toggle(key)}
                      {...point(key)}
                    >
                      <span className="ui-loop__name">
                        {s.logo}
                        <b>{s.label}</b>
                        {s.status === "running" ? <Spinner size={12} /> : s.status === "done" ? <Icon name="check" size={14} /> : s.status === "failed" ? <Icon name="x" size={14} /> : null}
                      </span>
                      <span className="ui-loop__line">{s.summary}</span>
                      <span className="ui-loop__line">{s.facts}</span>
                      {s.status === "running" && (
                        <span className="ui-loop__bar" data-sweep={s.progress === undefined || undefined}>
                          <i style={s.progress === undefined ? undefined : { width: `${Math.round(Math.min(1, Math.max(0, s.progress)) * 100)}%` }} />
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ol>
            {back.length > 0 && (
              <div className="ui-loop__arcs" style={stack ? { width: side } : { height: under }}>
                <svg aria-hidden="true" width="100%" height="100%">
                  {back.map((l, i) => {
                    const { x1, x2, deep } = run[i]!;
                    const d = stack ? 20 + Math.min(deep, 2) * 26 : 28 + deep * 34;
                    const r = Math.min(7, Math.abs(x1 - x2) / 2);
                    // Out of the later step, along, and back into the earlier one; stacked, the same turned on its side.
                    const path = stack
                      ? `M 6 ${x1} H ${d - r} Q ${d} ${x1} ${d} ${x1 - r} V ${x2 + r} Q ${d} ${x2} ${d - r} ${x2} H 11`
                      : `M ${x1} 6 V ${d - r} Q ${x1} ${d} ${x1 - r} ${d} H ${x2 + r} Q ${x2} ${d} ${x2} ${d - r} V 11`;
                    return (
                      <g key={l.key} className="ui-loop__arc" data-lit={lit === l.key || undefined} data-dim={near(l.key, [`step ${l.from}`, `step ${l.to}`])} style={{ "--i": i } as CSSProperties}>
                        <path d={path} pathLength={100} />
                        {[0, 1, 2].map((k) => <path key={k} className="ui-loop__spark" d={path} pathLength={100} style={{ "--k": k } as CSSProperties} />)}
                        <path className="ui-loop__tip" d={stack ? `M 5 ${x2} l 6 -4 v 8 z` : `M ${x2} 5 l -4 6 h 8 z`} />
                      </g>
                    );
                  })}
                </svg>
                {back.map((l, i) => {
                  const { x1, x2, deep } = run[i]!;
                  const mid = (x1 + x2) / 2;
                  const says = l.label ?? `Tried again ${l.count === 1 ? "once" : l.count === 2 ? "twice" : times(l.count)}`;
                  return (
                    <button
                      key={l.key}
                      type="button"
                      className="ui-loop__count"
                      data-dim={near(l.key, [`step ${l.from}`, `step ${l.to}`])}
                      style={stack ? { left: 20 + Math.min(deep, 2) * 26 + (l.a === l.b ? 18 : 0), top: mid } : { left: mid, top: 28 + deep * 34, maxWidth: Math.max(110, x1 - x2 - 24) }}
                      aria-haspopup="dialog"
                      aria-expanded={open === l.key}
                      aria-label={`${says}, from ${nameOf(l.from)} back to ${nameOf(l.to)}`}
                      onClick={toggle(l.key)}
                      {...point(l.key)}
                    >
                      {stack ? <Icon name="refresh" size={12} /> : <span key={l.count}>{says}</span>}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
      <Popover open={!!openStep} onClose={close} anchor={anchor} width={320} title={openStep?.label} description={openStep && [openStep.model, STATUS[openStep.status], (openStep.runs ?? 0) > 1 ? `ran ${times(openStep.runs!)}` : ""].filter(Boolean).join(", ")}>
        {openStep && (
          <div className="ui-loop__card">
            {openStep.summary && <p>{openStep.summary}</p>}
            {openStep.facts && <p className="q">{openStep.facts}</p>}
            {openStep.body}
          </div>
        )}
      </Popover>
      <Popover open={!!openLoop} onClose={close} anchor={anchor} align="center" width={320} title={openLoop && `${nameOf(openLoop.from)} back to ${nameOf(openLoop.to)}`} description={openLoop && times(openLoop.count)}>
        {!!openLoop?.reasons?.length && (
          <ol className="ui-loop__card">
            {openLoop.reasons.map((r, i) => (
              <li key={i}>{r}</li>
            ))}
          </ol>
        )}
      </Popover>
    </div>
  );
}

/** What a run produced: each a tile that opens large, or its lines in a card. */
export function LoopArtifacts({ artifacts, title, onMedia }: { artifacts: LoopArtifact[]; title: string; /** A clip or a picture was pressed. */ onMedia: (a: LoopArtifact) => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const anchor = useRef<HTMLElement | null>(null);
  const shown = artifacts.find((a) => a.id === open);
  return (
    <section className="ui-loop ui-loop__arts" aria-label={title}>
      <style href="ui-loop-clean" precedence="default">
        {css}
      </style>
      <h3>{title}</h3>
      <ul>
        {artifacts.map((a) => {
          const media = !!a.src && (a.kind === "clip" || a.kind === "picture");
          return (
            <li key={a.id}>
              <button type="button" className="ui-loop__art" aria-haspopup="dialog" aria-expanded={media ? undefined : open === a.id} aria-label={[a.title, a.badge?.text, a.meta].filter(Boolean).join(", ")} onClick={(e) => (media ? onMedia(a) : ((anchor.current = e.currentTarget), setOpen(open === a.id ? null : a.id)))}>
                <span className="ui-loop__view">
                  {a.lines?.length ? <Lines lines={a.lines.slice(0, 5)} /> : <Media a={a} />}
                  {a.badge && (
                    <span className="ui-loop__badge" data-tone={a.badge.tone}>
                      {a.badge.text}
                    </span>
                  )}
                </span>
                <b>{a.title}</b>
                <small>{a.meta}</small>
              </button>
            </li>
          );
        })}
      </ul>
      <Popover open={!!shown} onClose={() => setOpen(null)} anchor={anchor} width={440} title={shown?.title} description={shown?.meta}>
        {shown && <div className="ui-loop__card">{!!shown.lines?.length && <Lines lines={shown.lines} />}</div>}
      </Popover>
    </section>
  );
}

const Lines = ({ lines }: { lines: string[] }) => (
  <span className="ui-loop__log">
    {lines.map((l, i) => (
      <span key={i} data-tone={/^\s*✗/.test(l) ? "red" : /^\s*✓/.test(l) ? "green" : undefined}>
        {l}
      </span>
    ))}
  </span>
);

function Media({ a }: { a: LoopArtifact }) {
  const [bad, setBad] = useState(false);
  useEffect(() => setBad(false), [a.src]);
  if (!a.src || bad) return <Icon name={a.kind === "clip" ? "play" : a.kind === "picture" ? "image" : "file"} size={18} className="ui-loop__none" />;
  return a.kind === "clip" ? <video src={`${a.src}#t=0.1`} preload="metadata" muted playsInline onError={() => setBad(true)} /> : <img src={a.src} alt="" loading="lazy" onError={() => setBad(true)} />;
}

const css = /* css */ `
.ui-loop { position: relative; min-width: 0; color: var(--ink); font: 400 13px/20px var(--font); }
.ui-loop button { margin: 0; border: 0; font: inherit; color: inherit; text-align: start; cursor: pointer; }
.ui-loop :is(button):focus-visible { outline: 2px solid var(--aui-focus); outline-offset: 2px; }
.ui-loop [data-dim] { opacity: .4; }
.ui-loop__fit { overflow: visible; }
.ui-loop__run { position: relative; transform-origin: 0 0; }
.ui-loop__steps { display: flex; margin: 0; padding: 0; list-style: none; }
.ui-loop[data-stack] .ui-loop__steps { flex-direction: column; }
.ui-loop__steps > li { position: relative; flex: none; min-width: 0; animation: ui-loop-in 420ms var(--aui-ease, ease-out) calc(var(--i) * 50ms) backwards; }
.ui-loop__steps > li[data-joined]::before { content: ""; position: absolute; z-index: 1; top: 44px; right: calc(100% - 4px); width: 42px; height: 8px; background: radial-gradient(circle at 4px 4px, var(--bg) 2.2px, var(--acc) 2.8px 3.6px, transparent 4.2px), radial-gradient(circle at 38px 4px, var(--bg) 2.2px, var(--acc) 2.8px 3.6px, transparent 4.2px), linear-gradient(color-mix(in srgb, var(--acc) 60%, transparent) 0 0) 8px 3.25px / 26px 1.5px no-repeat; }
.ui-loop__steps[data-tight] > li[data-joined]::before { right: 100%; top: 47px; width: 8px; height: 1.5px; background: color-mix(in srgb, var(--acc) 60%, transparent); }
.ui-loop[data-stack] .ui-loop__steps > li[data-joined]::before { top: -10px; right: auto; left: 18px; width: 1.5px; height: 10px; background: color-mix(in srgb, var(--acc) 60%, transparent); }
.ui-loop__step { position: relative; display: flex; flex-direction: column; width: 100%; height: 96px; padding: 11px 12px; overflow: hidden; border-radius: var(--r-lg); background: var(--card); box-shadow: 0 0 0 1px var(--border); transition: box-shadow 140ms ease, opacity 140ms ease; }
.ui-loop__step:hover { box-shadow: 0 0 0 1px var(--border-strong); }
.ui-loop__step[data-status="queued"]:not([data-dim]) { opacity: .6; }
.ui-loop__step[data-status="failed"] { box-shadow: 0 0 0 1px color-mix(in srgb, var(--red) 55%, transparent); }
.ui-loop__step[data-status="running"] { background: linear-gradient(135deg, color-mix(in srgb, var(--acc) 17%, var(--card)), var(--card) 70%); box-shadow: 0 0 0 1px color-mix(in srgb, var(--acc) 35%, transparent); }
.ui-loop__step[data-status="yours"] { background: linear-gradient(135deg, color-mix(in srgb, var(--amber) 16%, var(--card)), var(--card) 70%); box-shadow: 0 0 0 1px color-mix(in srgb, var(--amber) 45%, transparent); }
.ui-loop[data-stack] .ui-loop__step { flex-flow: row wrap; align-content: flex-start; column-gap: 10px; height: 64px; padding: 9px 12px; }
.ui-loop[data-stack] .ui-loop__name { flex: 0 0 100%; }
.ui-loop[data-stack] .ui-loop__line { flex: 0 1 auto; max-width: 100%; }
.ui-loop[data-stack] .ui-loop__name ~ .ui-loop__line:empty { display: none; }
.ui-loop[data-stack] .ui-loop__bar { bottom: 5px; }
.ui-loop__name { display: flex; align-items: center; gap: 7px; min-width: 0; margin-bottom: 4px; }
.ui-loop__name > svg { flex: none; }
.ui-loop__name b { flex: 1; min-width: 0; overflow: hidden; font-weight: 500; text-overflow: ellipsis; white-space: nowrap; }
.ui-loop__steps[data-tight] .ui-loop__name { min-height: 20px; line-height: 17px; }
.ui-loop__steps[data-tight] .ui-loop__name b { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; white-space: normal; }
.ui-loop__name b + svg { color: var(--green); }
.ui-loop__step[data-status="failed"] b + svg { color: var(--red); }
.ui-loop__step[data-status="running"] b { background: linear-gradient(90deg, var(--ink) 40%, var(--acc-text) 50%, var(--ink) 60%) 100% 0 / 250% 100%; background-clip: text; color: transparent; animation: ui-loop-shine 2.6s linear infinite; }
.ui-loop__line { flex: none; height: 20px; overflow: hidden; color: var(--text-muted); text-overflow: ellipsis; white-space: nowrap; }
.ui-loop__bar { position: absolute; inset: auto 12px 8px; height: 3px; overflow: hidden; border-radius: 2px; background: var(--hover-strong); }
.ui-loop__bar i { position: absolute; inset: 0 auto 0 0; border-radius: 2px; background: var(--acc); transition: width 500ms var(--aui-ease, ease-out); }
.ui-loop__bar[data-sweep] i { width: 35%; animation: ui-loop-sweep 1.6s ease-in-out infinite; }
.ui-loop__arcs { position: relative; }
.ui-loop[data-stack] .ui-loop__arcs { position: absolute; inset: 0 0 0 auto; }
.ui-loop__arcs svg { display: block; overflow: visible; }
.ui-loop__arc { --c: color-mix(in srgb, var(--acc) 45%, var(--card)); transition: opacity 140ms ease; }
.ui-loop__arc path { fill: none; stroke: var(--c); stroke-width: 1.5; }
.ui-loop__arc > path:first-child { stroke-dasharray: 100; animation: ui-loop-draw 700ms ease-out calc(250ms + var(--i) * 120ms) backwards; }
.ui-loop__arc .ui-loop__tip { fill: var(--c); stroke: none; }
.ui-loop__arc .ui-loop__tip:last-child { --c: color-mix(in srgb, var(--acc) 75%, var(--card)); }
.ui-loop__arc .ui-loop__spark { stroke: var(--acc); stroke-dasharray: calc(9 - var(--k) * 3) 200; stroke-dashoffset: 10; opacity: calc(.3 + var(--k) * .25); animation: ui-loop-spark 6s linear calc(1.5s + var(--i) * 1.3s) infinite; }
.ui-loop__arc[data-lit] .ui-loop__spark { stroke-width: 2.5; animation: ui-loop-spark-once 1.2s ease-in-out; }
.ui-loop__count { position: absolute; display: inline-flex; align-items: center; gap: 4px; height: 22px; padding: 0 7px; transform: translate(-50%, -50%); border-radius: var(--r-sm); background: var(--card); box-shadow: 0 0 0 1px var(--border); white-space: nowrap; transition: opacity 140ms ease, box-shadow 140ms ease; }
.ui-loop .ui-loop__count { color: var(--text-muted); font: 500 12px/16px var(--font); }
.ui-loop__count:hover { box-shadow: 0 0 0 1px var(--border-strong); }
.ui-loop__count span { min-width: 0; overflow: hidden; text-overflow: ellipsis; animation: ui-loop-roll 320ms var(--aui-ease, ease-out); }
.ui-loop__arts h3 { margin: 0 0 12px; font: 500 13px/20px var(--font); }
.ui-loop__arts ul { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 200px), 1fr)); gap: 16px; margin: 0; padding: 0; list-style: none; }
.ui-loop__arts li { min-width: 0; }
.ui-loop__art { display: block; width: 100%; padding: 0; border-radius: var(--r-lg); background: none; transition: opacity 140ms ease; }
.ui-loop__view { position: relative; display: grid; place-items: center; height: 128px; margin-bottom: 8px; overflow: hidden; border-radius: var(--r-lg); background: var(--hover-strong); box-shadow: 0 0 0 1px var(--border); }
.ui-loop__art:hover .ui-loop__view { box-shadow: 0 0 0 1px var(--border-strong); }
.ui-loop__view :is(img, video) { width: 100%; height: 128px; object-fit: cover; object-position: top; }
.ui-loop__none { color: var(--text-muted); }
.ui-loop__badge { position: absolute; top: 8px; right: 8px; display: inline-flex; align-items: center; gap: 5px; height: 20px; padding: 0 7px; border-radius: 6px; background: var(--card); box-shadow: 0 0 0 1px var(--border); font: 500 12px/16px var(--font); }
.ui-loop__badge[data-tone="blue"] { color: var(--acc-text); }
.ui-loop__badge[data-tone="green"] { color: var(--green); }
.ui-loop__badge[data-tone="red"] { color: var(--red); }
.ui-loop__art > :is(b, small) { display: block; padding: 0 1px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ui-loop__art > b { font-weight: 500; line-height: 18px; }
.ui-loop__art > small { height: 16px; color: var(--text-muted); font-size: 12px; line-height: 16px; }
.ui-loop__log { display: block; align-self: start; justify-self: stretch; padding: 14px; overflow: hidden; color: var(--text-muted); font: 400 11px/18px var(--mono); }
.ui-loop__log > span { display: block; min-height: 18px; overflow: hidden; text-overflow: ellipsis; white-space: pre; }
.ui-loop__log [data-tone="red"] { color: var(--red); }
.ui-loop__log [data-tone="green"] { color: var(--green); }
.ui-loop__card { display: flex; flex-direction: column; gap: 8px; margin: 8px 0 0; padding: 0; max-height: 320px; overflow: auto; color: var(--ink); font: 400 13px/19px var(--font); overflow-wrap: anywhere; }
.ui-loop__card p { margin: 0; white-space: pre-wrap; }
.ui-loop__card .q { color: var(--text-muted); }
ol.ui-loop__card { padding-left: 18px; }
.ui-loop__card .ui-loop__log { padding: 10px 12px; border-radius: var(--r-md); background: var(--hover-strong); overflow: visible; }
.ui-loop__card .ui-loop__log > span { white-space: pre-wrap; }
@keyframes ui-loop-in { from { opacity: 0; transform: translateY(6px); } }
@keyframes ui-loop-shine { to { background-position: 0 0; } }
@keyframes ui-loop-sweep { from { transform: translateX(-100%); } to { transform: translateX(290%); } }
@keyframes ui-loop-draw { from { stroke-dashoffset: 100; } }
@keyframes ui-loop-roll { from { opacity: 0; transform: translateY(60%); } }
@keyframes ui-loop-spark { from { stroke-dashoffset: 10; } 25%, to { stroke-dashoffset: -101; } }
@keyframes ui-loop-spark-once { from { stroke-dashoffset: 10; } to { stroke-dashoffset: -101; } }
@media (prefers-reduced-motion: reduce) {
  .ui-loop *, .ui-loop__arc > path:first-child { animation: none !important; transition: none !important; }
  .ui-loop__spark { display: none; }
  .ui-loop__step[data-status="running"] b { background: none; color: inherit; }
  .ui-loop__bar[data-sweep] i { width: 100%; opacity: .35; }
}
`;
