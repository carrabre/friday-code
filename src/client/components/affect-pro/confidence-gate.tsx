// Confidence Gate (affectUI Pro, rebuilt by hand from its public docs, clean style; no Pro source fetched): the newest item, every
// past one as a square on a scale, a line dragged across them, and the two ways out. Ours runs the other way (low risk on the left
// goes by itself), uses amber where theirs is pink, and speaks in words: the scores are for a screen reader and for whoever points at
// something. The line is a real range input laid over the chart: arrows move it by one, Home and End jump.
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

export interface GateItem {
  id: string;
  /** 0 to 100, low goes by itself. */
  score: number;
  title: string;
  /** Known afterwards: it went wrong. */
  wrong?: boolean;
  /** Goes to `review` whatever its score. */
  held?: boolean;
  /** Small gray tags on the newest item's card. */
  facts?: string[];
  mark?: ReactNode;
}
export interface GateWay { label: string; via: string; icon: ReactNode }

export interface ConfidenceGateProps {
  /** Oldest first: the last one is the newest. */
  items: GateItem[];
  threshold: number;
  onThresholdChange: (n: number) => void;
  /** Off: no line, quiet squares, and everything goes to `review`. */
  on: boolean;
  /** Said in the chart while it is off. */
  offText: string;
  /** Said in the squares' place while there are too few to show anything. */
  fewText?: string;
  /** Under the chart, for what went wrong with a change. */
  note?: ReactNode;
  /** The newest item's second line. */
  newestLabel: string;
  /** The scale's two ends, low first; the newest item is called by the one it falls under. */
  ends: [string, string];
  /** What a held item is called instead. */
  heldLabel: string;
  /** What the line is called on the page, and its fuller name for a screen reader. */
  handle: string;
  lineLabel: string;
  auto: GateWay;
  review: GateWay;
}

/** Points in a column. The scale runs to 102, so every column is as wide as the next and 100 has one of its own. */
const BIN = 3, SCALE = 102, COLS = SCALE / BIN;
/** The squares' room, and how far one row is from the next while they fit. */
const TALL = 99, ROW = 11;
const at = (n: number) => `${(n / SCALE) * 100}%`;

type Lines = { w: number; h: number; into: string; auto: string; review: string; dots: [number, number][] };

export function ConfidenceGate({ items, threshold, onThresholdChange, on, offText, fewText, note, newestLabel, ends, heldLabel, handle, lineLabel, auto, review }: ConfidenceGateProps) {
  const root = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const chart = useRef<HTMLDivElement>(null);
  const autoEl = useRef<HTMLDivElement>(null);
  const reviewEl = useRef<HTMLDivElement>(null);
  const [lines, setLines] = useState<Lines | null>(null);

  const newest = items.at(-1);
  const passes = (i: GateItem) => !i.held && i.score < threshold;
  const under = items.filter(passes);
  const goesAuto = !!newest && on && passes(newest);

  // The connectors, from where the cards really are.
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const draw = () => {
      const r = el.getBoundingClientRect();
      if (!r.width) return;
      const k = el.offsetWidth / r.width; // the page's own zoom
      const box = (e: HTMLElement | null) => {
        const b = e!.getBoundingClientRect();
        return { l: (b.left - r.left) * k, r: (b.right - r.left) * k, y: ((b.top + b.bottom) / 2 - r.top) * k };
      };
      const a = box(card.current), c = box(chart.current), o = box(autoEl.current), v = box(reviewEl.current);
      const n = (x: number) => Math.round(x * 10) / 10;
      const curve = (b: { l: number; y: number }) => {
        const mid = (b.l - c.r) * 0.8;
        return `M${n(c.r)} ${n(c.y)}C${n(c.r + mid)} ${n(c.y)} ${n(b.l - mid)} ${n(b.y)} ${n(b.l)} ${n(b.y)}`;
      };
      const next: Lines = { w: el.offsetWidth, h: el.offsetHeight, into: `M${n(a.r)} ${n(a.y)}H${n(c.l)}`, auto: curve(o), review: curve(v), dots: ([[a.r, a.y], [c.l, a.y], [c.r, c.y], [o.l, o.y], [v.l, v.y]] as [number, number][]).map(([x, y]) => [n(x), n(y)]) };
      setLines((was) => (JSON.stringify(was) === JSON.stringify(next) ? was : next));
    };
    draw();
    const ro = new ResizeObserver(draw);
    for (const e of [el, card.current, chart.current, autoEl.current, reviewEl.current]) if (e) ro.observe(e);
    return () => ro.disconnect();
  }, []);

  // One that wasn't here when the page opened runs through: a light to the chart, its square into its column, a light to where it went.
  const first = useRef(newest?.id);
  const [run, setRun] = useState("");
  useEffect(() => {
    if (!newest || newest.id === first.current) return;
    first.current = newest.id;
    setRun(newest.id);
  }, [newest]);

  const columns: GateItem[][] = Array.from({ length: COLS }, () => []);
  for (const i of items) columns[Math.min(COLS - 1, Math.max(0, Math.floor(i.score / BIN)))]!.push(i);
  for (const c of columns) c.sort((a, b) => Number(!!b.wrong) - Number(!!a.wrong) || a.score - b.score);
  const pitch = Math.min(ROW, TALL / Math.max(1, ...columns.map((c) => c.length)));
  const gap = pitch > 6 ? 2 : pitch * 0.25;

  const small = !!newest && passes(newest);
  const called = newest?.held ? heldLabel : small ? ends[0] : ends[1];
  // The line's name stays inside the chart at both ends.
  const lean = threshold < 10 ? 20 + threshold * 3 : threshold > 90 ? 80 - (100 - threshold) * 3 : 50;

  return (
    <div ref={root} className="ui-cg" data-on={on || undefined} data-few={fewText ? "" : undefined}>
      <style href="ui-confidence-gate-clean" precedence="default">
        {css}
      </style>
      {lines && (
        <svg className="ui-cg-lines" viewBox={`0 0 ${lines.w} ${lines.h}`} aria-hidden>
          <path d={lines.into} />
          <path d={lines.auto} data-dash={!on || undefined} />
          <path d={lines.review} data-dash={on || undefined} />
          {run && (
            <g key={run}>
              <path className="ui-cg-light" pathLength={1} d={lines.into} />
              <path className="ui-cg-light" data-late pathLength={1} d={goesAuto ? lines.auto : lines.review} />
            </g>
          )}
          {lines.dots.map(([x, y], i) => (
            <circle key={i} cx={x} cy={y} r={3} />
          ))}
        </svg>
      )}

      <div className="ui-cg-in">
        <div ref={card} className="ui-cg-card">
          <div key={newest?.id ?? ""} className="ui-cg-new" data-run={run && run === newest?.id ? "" : undefined}>
            <div className="ui-cg-row">
              {newest?.mark && <span className="ui-cg-tile">{newest.mark}</span>}
              <div className="ui-cg-words">
                <b title={newest?.title}>{newest?.title ?? "Nothing yet"}</b>
                <small>{newestLabel}</small>
              </div>
            </div>
            {newest && (
              <div className="ui-cg-facts">
                {newest.facts?.map((f) => (
                  <span key={f} className="ui-cg-tag">{f}</span>
                ))}
                <span className="ui-cg-tag" data-tone={!on ? undefined : small ? "blue" : "amber"} title={`Risk ${newest.score} of 100`}>{called}</span>
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="ui-cg-mid">
        <div ref={chart} className="ui-cg-chart">
          {on ? (
            <>
              <span className="ui-cg-side" data-tone="blue">{auto.label}</span>
              <span className="ui-cg-side" data-tone="amber">{review.label}</span>
            </>
          ) : (
            <span className="ui-cg-side">{offText}</span>
          )}
          <div className="ui-cg-plot">
            {fewText && <p className="ui-cg-empty">{fewText}</p>}
            {!fewText && columns.map((c, x) =>
              c.map((i, y) => (
                <i
                  key={i.id}
                  className="ui-cg-sq"
                  data-tone={i.wrong ? "red" : !on ? undefined : passes(i) ? "blue" : "amber"}
                  data-run={run === i.id || undefined}
                  title={`${i.title}, risk ${i.score}${i.held ? `, ${heldLabel.toLowerCase()}` : ""}${i.wrong ? ", went wrong" : ""}`}
                  style={{ left: at(x * BIN), bottom: y * pitch, height: pitch - gap }}
                />
              )),
            )}
            {on && (
              <>
                <input
                  type="range"
                  className="ui-cg-range"
                  min={0}
                  max={100}
                  step={1}
                  value={threshold}
                  aria-label={lineLabel}
                  aria-valuetext={`Under ${threshold} of 100: ${under.length} of ${items.length}`}
                  onChange={(e) => onThresholdChange(Number(e.target.value))}
                />
                <span className="ui-cg-line" style={{ left: at(threshold) }} aria-hidden>
                  <b style={{ transform: `translateX(-${lean}%)` }}>
                    {handle}
                    <span>{threshold}</span>
                  </b>
                </span>
              </>
            )}
          </div>
          <div className="ui-cg-scale" aria-hidden>
            <span>{ends[0]}</span>
            <span>{ends[1]}</span>
          </div>
        </div>
        {note}
      </div>

      <div className="ui-cg-out">
        {([[auto, autoEl, on ? under.length : 0, "blue"], [review, reviewEl, items.length - (on ? under.length : 0), "amber"]] as const).map(([w, ref, n, tone]) => (
          <div key={tone} ref={ref} className="ui-cg-card ui-cg-way" data-off={(tone === "blue" && !on) || undefined}>
            <span className="ui-cg-tile" data-tone={tone}>{w.icon}</span>
            <div className="ui-cg-words">
              <b title={w.label}>{w.label}</b>
              <small title={w.via}>{w.via}</small>
            </div>
            <span className="ui-cg-tag">{n}</span>
          </div>
        ))}
      </div>

      <span className="sr-only" role="status">
        {run && newest?.id === run ? `${newest.title}, ${called.toLowerCase()}: ${goesAuto ? auto.label : review.label}` : ""}
      </span>
    </div>
  );
}

const css = /* css */ `
.ui-cg { position: relative; display: grid; grid-template-columns: 250px minmax(0, 1fr) 230px; gap: 64px; align-items: center; min-width: 0; font: 400 13px/20px var(--font); color: var(--ink); --cg-line: color-mix(in srgb, var(--acc) 50%, var(--card)); --cg-ease: cubic-bezier(.22, 1, .36, 1); }
.ui-cg b { font-weight: 500; }
.ui-cg small { display: block; font-size: 12px; line-height: 15px; color: var(--text-muted); }
.ui-cg-lines { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; pointer-events: none; }
.ui-cg-lines path { fill: none; stroke: var(--cg-line); stroke-width: 1.5; }
.ui-cg-lines path[data-dash] { stroke-dasharray: 4 4; }
.ui-cg-lines circle { fill: var(--card); stroke: var(--acc); stroke-width: 1.5; }
.ui-cg-lines .ui-cg-light { stroke: var(--acc); stroke-width: 2; stroke-linecap: round; stroke-dasharray: .2 2; stroke-dashoffset: .2; opacity: 0; animation: ui-cg-light .55s ease-in-out both; }
.ui-cg-lines .ui-cg-light[data-late] { animation-delay: .95s; }
.ui-cg-card { min-width: 0; padding: 12px; border-radius: var(--r-lg); background: var(--card); box-shadow: 0 0 0 1px var(--border); }
.ui-cg-in, .ui-cg-mid { min-width: 0; }
.ui-cg-row { display: flex; align-items: center; gap: 10px; min-width: 0; }
.ui-cg-words { flex: 1; min-width: 0; }
.ui-cg-words > * { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ui-cg-words b { display: block; }
.ui-cg-tile { display: grid; flex: none; place-items: center; width: 26px; height: 26px; border-radius: 7px; background: var(--card); box-shadow: 0 0 0 1px var(--border); color: var(--text-muted); }
.ui-cg-tile[data-tone] { box-shadow: none; }
.ui-cg-tile[data-tone="blue"] { background: var(--acc-soft); color: var(--acc-text); }
.ui-cg-tile[data-tone="amber"] { background: color-mix(in srgb, var(--amber) 15%, transparent); color: var(--amber); }
.ui-cg-facts { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
.ui-cg-tag { flex: none; height: 20px; padding: 2px 7px; border-radius: 6px; background: var(--aui-subtle); color: var(--text-muted); font: 500 12px/16px var(--font); font-variant-numeric: tabular-nums; white-space: nowrap; }
.ui-cg-tag[data-tone="blue"] { background: var(--acc-soft); color: var(--acc-text); }
.ui-cg-tag[data-tone="amber"] { background: color-mix(in srgb, var(--amber) 14%, transparent); color: var(--amber); }
.ui-cg-new[data-run] > * { animation: ui-cg-swap .4s var(--cg-ease) both; }
.ui-cg-new[data-run] > *:nth-child(2) { animation-delay: .08s; }

.ui-cg-chart { position: relative; height: 192px; border-radius: 10px; background: var(--panel); box-shadow: 0 0 0 1px var(--border); }
.ui-cg-side { position: absolute; left: 14px; top: 12px; color: var(--text-muted); font-size: 12px; line-height: 16px; }
.ui-cg-side[data-tone="blue"] { color: var(--acc-text); }
.ui-cg-side[data-tone="amber"] { left: auto; right: 14px; color: var(--amber); }
.ui-cg-plot { position: absolute; left: 20px; right: 16px; top: 32px; bottom: 30px; }
.ui-cg-empty { position: absolute; inset: 14px 0 auto; margin: 0; color: var(--text-muted); text-align: center; text-wrap: balance; }
.ui-cg-sq { position: absolute; width: calc(${100 / COLS}% - 3px); border-radius: 2px; background: var(--border-strong); transition: background-color .16s ease, opacity .16s ease; }
.ui-cg-sq[data-tone="blue"] { background: var(--acc); opacity: .85; }
.ui-cg-sq[data-tone="amber"] { background: color-mix(in srgb, var(--amber) 45%, var(--card)); }
.ui-cg-sq[data-tone="red"] { background: var(--red); }
.ui-cg:not([data-on]) .ui-cg-sq[data-tone="red"] { opacity: .55; }
.ui-cg-sq[data-run] { animation: ui-cg-drop .45s var(--cg-ease) .5s both; }
.ui-cg-line { position: absolute; top: 0; bottom: -4px; width: 2px; margin-left: -2.5px; background: var(--acc); pointer-events: none; }
.ui-cg-line b { position: absolute; left: 50%; top: 0; height: 20px; padding: 2px 7px; border-radius: 6px; background: var(--acc); color: var(--on-acc); font: 500 12px/16px var(--font); font-variant-numeric: tabular-nums; white-space: nowrap; }
.ui-cg-line b span { display: none; margin-left: 5px; opacity: .8; }
:is(.ui-cg-range:hover, .ui-cg-range:focus-visible) + .ui-cg-line b span { display: inline; }
.ui-cg[data-few] .ui-cg-line { top: 58px; }
/* The thumb's middle sits on the line at both ends: the input is one thumb wider than the scale from 0 to 100. Only the thumb takes the
   pointer, so a square under the rest of it can still say what it was. */
.ui-cg-range { position: absolute; z-index: 1; left: -16px; top: 0; bottom: -4px; width: calc(${(100 / SCALE) * 100}% + 32px); height: auto; margin: 0; padding: 0; background: none; -webkit-appearance: none; appearance: none; outline: none; pointer-events: none; touch-action: pan-y; }
.ui-cg-range::-webkit-slider-runnable-track { height: 100%; background: none; }
.ui-cg-range::-webkit-slider-thumb { -webkit-appearance: none; width: 32px; height: 100%; border: 0; background: none; box-shadow: none; pointer-events: auto; cursor: ew-resize; }
.ui-cg-range::-moz-range-track { background: none; }
.ui-cg-range::-moz-range-thumb { width: 32px; height: 100%; border: 0; background: none; pointer-events: auto; cursor: ew-resize; }
.ui-cg-range:focus-visible + .ui-cg-line b { outline: 2px solid var(--border-focus); outline-offset: 2px; }
.ui-cg-scale { position: absolute; left: 20px; right: 16px; bottom: 7px; display: flex; justify-content: space-between; gap: 8px; color: var(--text-muted); font-size: 12px; line-height: 15px; white-space: nowrap; }

.ui-cg-out { display: flex; flex-direction: column; gap: 34px; min-width: 0; }
.ui-cg-way { display: flex; align-items: center; gap: 10px; padding: 11px 12px; }
.ui-cg-way small { white-space: normal; }
.ui-cg-way[data-off] :is(.ui-cg-tile, b) { opacity: .6; }

@container (max-width: 1080px) { .ui-cg { grid-template-columns: 200px minmax(0, 1fr) 206px; gap: 36px; } }
@container (max-width: 860px) {
  .ui-cg { grid-template-columns: minmax(0, 1fr); gap: 12px; }
  .ui-cg-lines { display: none; }
  .ui-cg-out { flex-direction: row; gap: 8px; }
  .ui-cg-out > * { flex: 1; }
}
@container (max-width: 480px) {
  .ui-cg-out { flex-direction: column; }
  .ui-cg-sq { width: calc(${100 / COLS}% - 1.5px); }
}
@keyframes ui-cg-light { 0% { stroke-dashoffset: .2; opacity: 1; } 90% { opacity: 1; } 100% { stroke-dashoffset: -1; opacity: 0; } }
@keyframes ui-cg-drop { from { opacity: 0; transform: translateY(-56px); } }
@keyframes ui-cg-swap { from { opacity: 0; filter: blur(4px); transform: translateY(6px); } }
@media (prefers-reduced-motion: reduce) { .ui-cg *, .ui-cg *::after { animation: none !important; transition: none !important; } .ui-cg-light { display: none; } }
`;
