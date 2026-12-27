// Feedback Memory (affectUI Pro, rebuilt by hand from its public docs, clean style; no Pro source fetched): corrections on the left,
// what each became on the right, a curve between them, bars for how well a rule holds, and Keep or Forget on a new one. A new line
// draws in with a spark, its dot pops and its card glows once; cards and lines glide together when something comes or goes. Ours
// says each thing in two short lines, with no topics or counts beside them, and keeps the rules that wait for an answer under a
// heading of their own. Narrower than its curves need, the rules go on top and the curves step aside.
import { useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";

export interface MemoryFeedback {
  id: string;
  text: string;
  /** The quiet line under it: when, and who if it wasn't the person. */
  note: string;
  /** What it was said about, for whoever points at it. */
  about?: string;
  /** The rule it became. */
  rule?: string;
  /** Being turned into a rule right now: it shimmers and its dot sends out rings. */
  learning?: boolean;
}
export interface MemoryRule {
  id: string;
  text: string;
  /** Waits for Keep or Forget. */
  isNew?: boolean;
  /** 0 to 5 bars. */
  strength: number;
  note: string;
  /** Beside the bars, such as a menu. */
  more?: ReactNode;
  /** Under the rule: why a press didn't go through. */
  error?: string;
  /** A press on it is being saved. */
  busy?: boolean;
}

export interface FeedbackMemoryProps {
  /** Oldest first. */
  feedback: MemoryFeedback[];
  rules: MemoryRule[];
  title: string;
  feedbackTitle: string;
  /** Over the kept ones only. */
  rulesTitle: string;
  /** Over the ones that wait for Keep or Forget. */
  newTitle: string;
  onKeep: (id: string) => void;
  onForget: (id: string) => void;
  onRuleMenu?: (id: string, e: MouseEvent) => void;
  /** How many of the newest corrections show; the rest are counted above them. */
  limit?: number;
  /** Right under the kept rules, such as a way to see the rest. */
  more?: ReactNode;
  /** Under everything. */
  below?: ReactNode;
  /** In the kept rules' place while there are none. */
  noRules?: ReactNode;
  noFeedback?: ReactNode;
}

type Line = { key: string; d: string; from: [number, number]; to: [number, number] };
const still = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const EASE = "cubic-bezier(.22, 1, .36, 1)";

/** A forgotten rule fades where it stood, while the rest close up. */
function fade(root: HTMLElement | null, card: string) {
  const el = root?.querySelector<HTMLElement>(`[data-card="${CSS.escape(card)}"]`);
  if (!root || !el || still()) return;
  const ghost = el.cloneNode(true) as HTMLElement;
  delete ghost.dataset.card;
  ghost.inert = true;
  ghost.ariaHidden = "true";
  Object.assign(ghost.style, { position: "absolute", zIndex: "2", left: `${el.offsetLeft}px`, top: `${el.offsetTop}px`, width: `${el.offsetWidth}px`, pointerEvents: "none" });
  root.append(ghost);
  ghost.animate([{ opacity: 1 }, { opacity: 0, transform: "scale(.98)" }], { duration: 220, easing: "ease-out", fill: "forwards" }).finished.finally(() => ghost.remove());
}

export function FeedbackMemory({ feedback, rules, title, feedbackTitle, rulesTitle, newTitle, onKeep, onForget, onRuleMenu, limit = 8, more, below, noRules, noFeedback }: FeedbackMemoryProps) {
  const root = useRef<HTMLElement>(null);
  const [all, setAll] = useState(false);
  const [drawn, setDrawn] = useState<{ w: number; h: number; lines: Line[] } | null>(null);
  const shown = all ? feedback : feedback.slice(-limit);
  const earlier = feedback.length - shown.length;
  const known = new Set(rules.map((r) => r.id));
  const fresh = rules.filter((r) => r.isNew).length;

  // The curves, from where the cards are now: asked again while they glide.
  const draw = useRef(() => {});
  draw.current = () => {
    const el = root.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (!r.width) return;
    const k = el.offsetWidth / r.width; // the page's own zoom
    const n = (x: number) => Math.round(x * 10) / 10;
    const box = (id: string) => {
      const b = el.querySelector(`[data-card="${CSS.escape(id)}"]`)?.getBoundingClientRect();
      return b && { l: n((b.left - r.left) * k), r: n((b.right - r.left) * k), y: n(((b.top + b.bottom) / 2 - r.top) * k) };
    };
    const lines: Line[] = [];
    for (const f of shown) {
      if (!f.rule) continue;
      const a = box(`f ${f.id}`), b = box(`r ${f.rule}`);
      if (!a || !b) continue;
      const mid = (b.l - a.r) / 2;
      lines.push({ key: `${f.id} ${f.rule}`, d: `M${a.r} ${a.y}C${a.r + mid} ${a.y} ${b.l - mid} ${b.y} ${b.l} ${b.y}`, from: [a.r, a.y], to: [b.l, b.y] });
    }
    const next = { w: el.offsetWidth, h: el.offsetHeight, lines };
    setDrawn((was) => (JSON.stringify(was) === JSON.stringify(next) ? was : next));
  };

  // What came since the page opened, so only that is drawn in.
  const seen = useRef<Set<string> | null>(null);
  const [born, setBorn] = useState<ReadonlySet<string>>(new Set());
  const tops = useRef(new Map<string, number>());
  const pairs = shown.filter((f) => f.rule && known.has(f.rule)).map((f) => `${f.id} ${f.rule}`);
  const layout = `${shown.map((f) => f.id).join()}|${rules.map((r) => `${r.id}${r.isNew ? "?" : ""}${r.error ? "!" : ""}`).join()}|${pairs.join()}`;
  useLayoutEffect(() => {
    const el = root.current!;
    if (!seen.current) seen.current = new Set(pairs);
    else {
      const come = pairs.filter((p) => !seen.current!.has(p));
      for (const p of come) seen.current.add(p);
      if (come.length) setBorn(new Set(come));
    }
    // Cards that stand somewhere else now glide there, their lines with them.
    const was = tops.current;
    const now = new Map<string, number>();
    let moved = false;
    for (const c of el.querySelectorAll<HTMLElement>("[data-card]")) {
      const id = c.dataset.card!, top = c.offsetTop, before = was.get(id);
      now.set(id, top);
      if (!was.size || still()) continue;
      if (before === undefined) c.animate([{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }], { duration: 280, easing: EASE });
      else if (before !== top) (moved = true), c.animate([{ transform: `translateY(${before - top}px)` }, { transform: "none" }], { duration: 320, easing: EASE });
    }
    tops.current = now;
    draw.current();
    if (!moved) return;
    const until = performance.now() + 360;
    let raf = 0;
    const step = () => (draw.current(), performance.now() < until && (raf = requestAnimationFrame(step)));
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [layout]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const ro = new ResizeObserver(() => {
      draw.current();
      for (const c of root.current?.querySelectorAll<HTMLElement>("[data-card]") ?? []) tops.current.set(c.dataset.card!, c.offsetTop);
    });
    ro.observe(root.current!);
    return () => ro.disconnect();
  }, []);

  /** Its buttons go with the press, so the keyboard goes on to the next new rule, or stays on this one. */
  const press = (id: string, act: (id: string) => void) => {
    const next = rules.find((r) => r.isNew && r.id !== id);
    const to = next ? `[data-card="${CSS.escape(`r ${next.id}`)}"] button[data-keep]` : `[data-card="${CSS.escape(`r ${id}`)}"]`;
    if (act === onForget) fade(root.current, `r ${id}`);
    act(id);
    requestAnimationFrame(() => (root.current?.querySelector<HTMLElement>(to) ?? root.current)?.focus({ preventScroll: true }));
  };

  const list = (of: MemoryRule[]) => (
    <ul>
      {of.map((r) => (
        <li key={r.id} data-card={`r ${r.id}`} className="ui-fbm-rule" data-new={r.isNew || undefined} data-glow={glows.has(r.id) || undefined} tabIndex={-1} aria-busy={r.busy || undefined} onContextMenu={onRuleMenu && ((e) => onRuleMenu(r.id, e))}>
          <div>
            <b title={r.text}>{r.text}</b>
            {r.more}
            <span className="ui-fbm-bars" aria-hidden>
              {[0, 1, 2, 3, 4].map((i) => (
                <i key={i} data-on={i < r.strength || undefined} />
              ))}
            </span>
          </div>
          <div>
            <span className="ui-fbm-note" title={r.note}>{r.note}</span>
            {r.isNew && (
              <span className="ui-fbm-acts">
                <button type="button" aria-label={`Forget: ${r.text}`} onClick={() => press(r.id, onForget)}>Forget</button>
                <button type="button" data-keep aria-label={`Keep: ${r.text}`} onClick={() => press(r.id, onKeep)}>Keep</button>
              </span>
            )}
          </div>
          {r.error && <p className="ui-fbm-error" role="alert">{r.error}</p>}
        </li>
      ))}
    </ul>
  );
  const glows = new Set([...born].map((k) => k.split(" ")[1]));
  return (
    <section ref={root} className="ui-fbm" aria-label={title} tabIndex={-1}>
      <style href="ui-feedback-memory-clean" precedence="default">
        {css}
      </style>
      {drawn && (
        <svg className="ui-fbm-lines" viewBox={`0 0 ${drawn.w} ${drawn.h}`} aria-hidden>
          {drawn.lines.map((l) => (
            <g key={l.key} data-born={born.has(l.key) || undefined}>
              <path className="ui-fbm-line" pathLength={1} d={l.d} />
              {born.has(l.key) && <path className="ui-fbm-spark" pathLength={1} d={l.d} />}
              <circle cx={l.from[0]} cy={l.from[1]} r={3} />
              <circle className="ui-fbm-to" cx={l.to[0]} cy={l.to[1]} r={3} />
            </g>
          ))}
        </svg>
      )}

      <div className="ui-fbm-col">
        <div className="ui-fbm-head">
          <h2>{feedbackTitle}</h2>
          {earlier > 0 && (
            <button type="button" className="ui-fbm-more" onClick={() => setAll(true)}>
              {earlier} earlier
            </button>
          )}
        </div>
        {!shown.length && noFeedback}
        <ul>
          {shown.map((f) => {
            const gone = !!f.rule && !known.has(f.rule);
            return (
              <li key={f.id} data-card={`f ${f.id}`} className="ui-fbm-said" data-gone={gone || undefined} data-learning={f.learning || undefined}>
                <p title={f.about ? `${f.text}\n${f.about}` : f.text}>“{f.text}”</p>
                <small>{f.note}</small>
                <span className="sr-only">{f.learning ? "Being turned into a check" : gone ? "Not kept as a check" : f.rule ? `${rules.find((r) => r.id === f.rule)?.isNew ? "Could become" : "Became"}: ${rules.find((r) => r.id === f.rule)?.text}` : "No check came from it"}</span>
                {f.learning && <i className="ui-fbm-pulse" aria-hidden />}
              </li>
            );
          })}
        </ul>
      </div>

      <div className="ui-fbm-col">
        <div className="ui-fbm-head">
          <h2>{rulesTitle}</h2>
          <span className="sr-only" role="status">{fresh > 0 && `${fresh} new, to keep or forget`}</span>
        </div>
        {fresh === rules.length && noRules}
        {list(rules.filter((r) => !r.isNew))}
        {more}
        {fresh > 0 && (
          <>
            <div className="ui-fbm-head ui-fbm-wait">
              <h2>{newTitle}</h2>
            </div>
            {list(rules.filter((r) => r.isNew))}
          </>
        )}
        {below}
      </div>
    </section>
  );
}

const css = /* css */ `
.ui-fbm { position: relative; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); column-gap: 104px; align-items: start; min-width: 0; outline: none; font: 400 13px/20px var(--font); color: var(--ink); }
.ui-fbm ul { display: flex; flex-direction: column; gap: 12px; margin: 0; padding: 0; list-style: none; }
.ui-fbm p { margin: 0; }
.ui-fbm b { font-weight: 500; }
.ui-fbm-lines { position: absolute; inset: 0; z-index: 1; width: 100%; height: 100%; overflow: visible; pointer-events: none; }
.ui-fbm-line { fill: none; stroke: color-mix(in srgb, var(--acc) 50%, var(--card)); stroke-width: 1.5; }
.ui-fbm-lines circle { fill: var(--card); stroke: var(--acc); stroke-width: 1.5; }
.ui-fbm-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; height: 20px; margin-bottom: 12px; }
.ui-fbm-wait { margin-top: 20px; }
.ui-fbm-head h2 { min-width: 0; margin: 0; overflow: hidden; color: var(--text-muted); font: 500 12px/16px var(--font); text-overflow: ellipsis; white-space: nowrap; }
.ui-fbm-more { padding: 0 4px; border: 0; border-radius: 4px; background: none; color: var(--text-muted); font: 500 12px/20px var(--font); cursor: pointer; }
.ui-fbm-more:hover { color: var(--ink); }
.ui-fbm-said { position: relative; height: 68px; padding: 13px 14px; border-radius: 10px; background: var(--aui-subtle); }
.ui-fbm-said > p { overflow: hidden; font-size: 14px; line-height: 20px; text-overflow: ellipsis; white-space: nowrap; }
.ui-fbm-said small { display: block; overflow: hidden; color: var(--text-muted); font-size: 12px; line-height: 16px; text-overflow: ellipsis; white-space: nowrap; }
.ui-fbm-said[data-gone] > p { color: var(--text-muted); text-decoration: line-through; }
.ui-fbm-said[data-learning] > p { background: linear-gradient(90deg, var(--ink) 35%, var(--text-muted) 50%, var(--ink) 65%) 0 / 250% 100%; background-clip: text; -webkit-background-clip: text; color: transparent; animation: ui-fbm-shimmer 2.2s linear infinite; }
.ui-fbm-pulse { position: absolute; right: -3px; top: calc(50% - 3px); width: 6px; height: 6px; border-radius: 50%; background: var(--acc); }
.ui-fbm-pulse::after { content: ""; position: absolute; inset: -4px; border-radius: 50%; border: 1.5px solid var(--acc); opacity: 0; animation: ui-fbm-ring 1.8s ease-out infinite; }
.ui-fbm-rule { min-height: 68px; padding: 12px 14px; border-radius: 10px; background: var(--card); box-shadow: 0 0 0 1px var(--border); outline: none; }
.ui-fbm-rule[data-new] { background: linear-gradient(135deg, color-mix(in srgb, var(--acc) 14%, var(--card)), var(--card) 70%); box-shadow: 0 0 0 1px var(--acc-line); }
.ui-fbm-rule:focus-visible { outline: 2px solid var(--border-focus); outline-offset: 2px; }
.ui-fbm-rule > div { display: flex; align-items: center; gap: 8px; height: 20px; }
.ui-fbm-rule > div + div { margin-top: 4px; }
.ui-fbm-rule b { font-size: 14px; }
.ui-fbm-rule b, .ui-fbm-note { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ui-fbm-note { color: var(--text-muted); }
.ui-fbm-bars { display: flex; flex: none; gap: 2px; }
.ui-fbm-bars i { width: 3px; height: 13px; border-radius: 1px; background: var(--border-strong); transition: background-color .3s ease .3s; }
.ui-fbm-bars i[data-on] { background: var(--acc); }
.ui-fbm-acts { display: flex; flex: none; gap: 8px; }
.ui-fbm-acts button { height: 26px; padding: 0 10px; border: 0; border-radius: var(--r-md); background: var(--card); box-shadow: 0 0 0 1px var(--border-strong); color: var(--ink); font: 500 12px/16px var(--font); cursor: pointer; transition: background-color .14s ease, transform .14s ease; }
.ui-fbm-acts button:hover { background: var(--hover); }
.ui-fbm-acts button:active { transform: scale(.97); }
.ui-fbm-acts button[data-keep] { background: var(--acc); box-shadow: none; color: var(--on-acc); }
.ui-fbm-acts button[data-keep]:hover { background: var(--acc-hover); }
.ui-fbm :is(.ui-fbm-acts button, .ui-fbm-more):focus-visible { outline: 2px solid var(--border-focus); outline-offset: 2px; }
.ui-fbm-error { margin-top: 8px !important; color: var(--red); font-size: 12px; line-height: 16px; overflow-wrap: anywhere; }

.ui-fbm g[data-born] .ui-fbm-line { stroke-dasharray: 1; animation: ui-fbm-draw .7s ease-in-out both; }
.ui-fbm-spark { fill: none; stroke: var(--acc); stroke-width: 2.5; stroke-linecap: round; stroke-dasharray: .1 2; animation: ui-fbm-spark .7s ease-in-out both; }
.ui-fbm g[data-born] .ui-fbm-to { transform-box: fill-box; transform-origin: center; animation: ui-fbm-pop .35s ${EASE} .6s both; }
.ui-fbm-rule[data-glow] { animation: ui-fbm-glow 1.1s ease-out .6s; }

@container (max-width: 760px) {
  .ui-fbm { grid-template-columns: minmax(0, 1fr); row-gap: 24px; }
  .ui-fbm-col:last-child { order: -1; }
  .ui-fbm-lines, .ui-fbm-pulse { display: none; }
}
@container (max-width: 420px) {
  .ui-fbm-rule > div + div { flex-wrap: wrap; height: auto; }
  .ui-fbm-note { flex-basis: 40%; }
}
@keyframes ui-fbm-draw { from { stroke-dashoffset: 1; } to { stroke-dashoffset: 0; } }
@keyframes ui-fbm-spark { 0% { stroke-dashoffset: .1; opacity: 1; } 90% { opacity: 1; } 100% { stroke-dashoffset: -1; opacity: 0; } }
@keyframes ui-fbm-pop { 0% { transform: scale(0); } 70% { transform: scale(1.6); } 100% { transform: none; } }
@keyframes ui-fbm-glow { 30% { box-shadow: 0 0 0 1px var(--acc-line), 0 0 0 5px var(--acc-soft); } }
@keyframes ui-fbm-ring { 0% { transform: scale(.4); opacity: .7; } 100% { transform: scale(1.5); opacity: 0; } }
@keyframes ui-fbm-shimmer { from { background-position: 100% 0; } to { background-position: -50% 0; } }
@media (prefers-reduced-motion: reduce) { .ui-fbm *, .ui-fbm *::after { animation: none !important; transition: none !important; } .ui-fbm-spark { display: none; } .ui-fbm-said[data-learning] > p { background: none; color: inherit; } }
`;
