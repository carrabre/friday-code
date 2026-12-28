// Experiment Card (affectUI Pro, rebuilt by hand from its public docs, clean style; no Pro source fetched): two sides of a try, a bar
// and a rolling number each, and what to do about it. Ours asks a question and answers it: the one number that settles it is always in
// view, the others wait behind Details, and there is nothing to pick, since only a side that won can be used.
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

export interface ExperimentSideRow {
  id: string;
  name: string;
  /** What the other is measured against: drawn quiet. */
  control?: boolean;
}
export interface ExperimentMetric {
  id: string;
  label: string;
  /** One per side, in their order; null when there isn't one yet. */
  values: (number | null)[];
  format: (n: number, side: number) => string;
  /** The bar's full width. Absent: a little over the largest value. */
  full?: number;
}
export interface ExperimentCardProps {
  /** "Would planning first help?" */
  title: string;
  /** Its answer, or how far it is. */
  status: ReactNode;
  sides: ExperimentSideRow[];
  /** The first settles it; the rest are the details. */
  metrics: [ExperimentMetric, ...ExperimentMetric[]];
  /** The last row's words. */
  foot: ReactNode;
  action?: ReactNode;
  error?: string;
}

const still = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Every number in one shared run to its new value. */
function useRolled(to: (number | null)[]): (number | null)[] {
  const [now, setNow] = useState(to);
  const from = useRef(to);
  const key = JSON.stringify(to);
  useEffect(() => {
    const a = from.current;
    if (JSON.stringify(a) === key) return;
    if (still()) return void ((from.current = to), setNow(to));
    const t0 = performance.now();
    let raf = 0;
    const step = () => {
      const t = Math.min(1, (performance.now() - t0) / 380), e = 1 - (1 - t) ** 3;
      const next = t === 1 ? to : to.map((n, i) => (n === null || a[i] == null ? n : a[i]! + (n - a[i]!) * e));
      from.current = next;
      setNow(next);
      if (t < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return now;
}

function Rows({ sides, metric }: { sides: ExperimentSideRow[]; metric: ExperimentMetric }) {
  const shown = useRolled(metric.values);
  const full = metric.full ?? Math.max(...metric.values.map((n) => n ?? 0)) / 0.82;
  return (
    <ul className="ui-xpc-rows" aria-label={metric.label}>
      {sides.map((s, i) => (
        <li key={s.id} data-quiet={s.control || undefined}>
          <span className="ui-xpc-name" title={s.name}>{s.name}</span>
          <span className="ui-xpc-bar" aria-hidden>
            <i style={{ width: `${full ? Math.min(1, (metric.values[i] ?? 0) / full) * 100 : 0}%` }} />
          </span>
          <span className="ui-xpc-n">{shown[i] == null ? "–" : metric.format(shown[i]!, i)}</span>
        </li>
      ))}
    </ul>
  );
}

export function ExperimentCard({ title, status, sides, metrics, foot, action, error }: ExperimentCardProps) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const [main, ...rest] = metrics;
  return (
    <section className="ui-xpc" aria-label={title}>
      <style href="ui-experiment-card-clean" precedence="default">
        {css}
      </style>
      <div className="ui-xpc-head">
        <h3>{title}</h3>
        {status}
      </div>
      <Rows sides={sides} metric={main} />
      <div className="ui-xpc-foot">
        <span role="status">{foot}</span>
        {rest.length > 0 && (
          <button type="button" className="ui-xpc-more" aria-expanded={open} aria-controls={id} aria-label={`Details: ${title}`} onClick={() => setOpen(!open)}>
            Details
            <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="m9 6 6 6-6 6" />
            </svg>
          </button>
        )}
        {action}
      </div>
      {error && <p className="ui-xpc-error" role="alert">{error}</p>}
      <div id={id} className="ui-xpc-fold" data-open={open || undefined} inert={!open}>
        <div>
          {rest.map((m) => (
            <div key={m.id} className="ui-xpc-part">
              <h4>{m.label}</h4>
              <Rows sides={sides} metric={m} />
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

const css = /* css */ `
.ui-xpc { align-self: start; min-width: 0; padding: 14px 16px; border-radius: var(--r-lg); background: var(--card); box-shadow: 0 0 0 1px var(--border); font: 400 13px/20px var(--font); color: var(--ink); container: xpc / inline-size; }
.ui-xpc-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; margin-bottom: 12px; }
.ui-xpc-head h3 { min-width: 0; margin: 0; font: 500 13px/20px var(--font); overflow-wrap: anywhere; }
.ui-xpc-head > :last-child { flex: none; }
.ui-xpc-rows { margin: 0; padding: 0; list-style: none; }
.ui-xpc-rows li { display: flex; align-items: center; gap: 10px; height: 34px; }
.ui-xpc-name { flex: 0 1 176px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ui-xpc-rows [data-quiet] .ui-xpc-name { color: var(--text-muted); }
.ui-xpc-bar { flex: 1 1 80px; height: 8px; overflow: hidden; border-radius: 3px; background: var(--hover-strong); }
.ui-xpc-bar i { display: block; height: 100%; border-radius: 3px; background: var(--acc); transition: width .38s cubic-bezier(.22, 1, .36, 1); }
.ui-xpc-rows [data-quiet] i { background: var(--border-hover); }
.ui-xpc-n { flex: none; min-width: 62px; font-weight: 500; font-variant-numeric: tabular-nums; text-align: right; white-space: nowrap; }
.ui-xpc-foot { display: flex; align-items: center; gap: 10px; min-height: 39px; margin-top: 10px; padding-top: 12px; border-top: 1px solid var(--border); }
.ui-xpc-foot > span:first-child { flex: 1; min-width: 0; color: var(--text-muted); overflow-wrap: anywhere; }
.ui-xpc-foot > button { flex: none; }
.ui-xpc-more { display: inline-flex; align-items: center; gap: 4px; height: 26px; padding: 0 6px; border: 0; border-radius: var(--r-sm); background: none; color: var(--text-muted); font: 500 12px/16px var(--font); cursor: pointer; }
.ui-xpc-more:hover { background: var(--aui-subtle); color: var(--ink); }
.ui-xpc-more:focus-visible { outline: 2px solid var(--border-focus); outline-offset: -1px; }
.ui-xpc-more svg { transition: transform .16s ease; }
.ui-xpc-more[aria-expanded="true"] svg { transform: rotate(90deg); }
.ui-xpc-fold { display: grid; grid-template-rows: 0fr; opacity: 0; transition: grid-template-rows .3s cubic-bezier(.22, 1, .36, 1), opacity .2s ease; }
.ui-xpc-fold[data-open] { grid-template-rows: 1fr; opacity: 1; }
.ui-xpc-fold > div { min-height: 0; overflow: hidden; }
.ui-xpc-part { padding-top: 12px; }
.ui-xpc-part h4 { margin: 0; color: var(--text-muted); font: 500 12px/16px var(--font); }
.ui-xpc-error { margin: 8px 0 0; color: var(--red); font-size: 12px; line-height: 16px; overflow-wrap: anywhere; }
@container xpc (max-width: 420px) { .ui-xpc-bar { flex-basis: 32px; } .ui-xpc-name { flex-basis: 96px; } }
@media (prefers-reduced-motion: reduce) { .ui-xpc *, .ui-xpc *::after { animation: none !important; transition: none !important; } }
`;
