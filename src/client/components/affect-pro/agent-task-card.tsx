// Agent Task Card (affectUI Pro, rebuilt by hand from its public docs, clean style; no Pro source fetched): a task as a two-line card
// that unfolds into its steps on a line, with what the agent is doing now and which tool does each. The Factory's Work tab (spec 36).
// Left out, to keep a row to one plain line: priority, how far in numbers, the time it took and a mark for each retry.
import type { CSSProperties, DragEvent, MouseEvent, ReactNode } from "react";
import { Spinner } from "../affect/spinner.js";

export type TaskSubtask = {
  id: string;
  label: string;
  /** `yours`: it waits for the person. */
  state: "todo" | "working" | "done" | "failed" | "yours";
  /** What the agent is doing right now, in place of the label. */
  activity?: string;
  /** Who does it. */
  agent?: { name: string; logo: ReactNode };
  /** It can be opened by itself: a part of something bigger, and whether it is the one shown. */
  onPress?: () => void;
  /** Where it stands, in place of the plain word for its state: "waits for the one before". */
  says?: string;
  onContextMenu?: (e: MouseEvent) => void;
  picked?: boolean;
  focusKey?: string;
};

const STATE = { todo: "not started", working: "in progress", done: "done", failed: "failed", yours: "ready for you" } as const;

export type AgentTaskCardProps = {
  title: string;
  /** The second line. */
  line?: string;
  icon: ReactNode;
  tone?: "blue" | "amber" | "green" | "red" | "quiet";
  subtasks?: TaskSubtask[];
  open: boolean;
  /** The one shown beside the list: ringed. */
  picked?: boolean;
  onOpenChange: (open: boolean) => void;
  /** At the end of the first line. */
  trailing?: ReactNode;
  /** Under everything, folded and open: what went wrong. */
  note?: ReactNode;
  onContextMenu?: (e: MouseEvent) => void;
  drag?: { onDragStart: (e: DragEvent) => void; onDragOver: (e: DragEvent) => void; onDragEnd: () => void; onDrop: (e: DragEvent) => void; over?: "before" | "after" | undefined; held?: boolean };
  /** Finds its button again after the list was drawn anew. */
  focusKey?: string;
};

export function AgentTaskCard({ title, line, icon, tone = "blue", subtasks = [], open, picked, onOpenChange, trailing, note, onContextMenu, drag, focusKey }: AgentTaskCardProps) {
  const unfolds = subtasks.length > 0;
  const shown = open && unfolds;
  return (
    <article className="ui-atc" data-open={shown || undefined} data-picked={picked || undefined} data-over={drag?.over} data-held={drag?.held || undefined} aria-label={title} onContextMenu={onContextMenu} draggable={drag ? true : undefined} onDragStart={drag?.onDragStart} onDragOver={drag?.onDragOver} onDragEnd={drag?.onDragEnd} onDrop={drag?.onDrop}>
      <style href="ui-atc-clean" precedence="default">
        {css}
      </style>
      <div className="ui-atc__head">
        <button type="button" className="ui-atc__toggle" data-fk={focusKey} aria-expanded={unfolds ? shown : undefined} aria-current={picked || undefined} aria-label={[title, line].filter(Boolean).join(", ")} onClick={() => onOpenChange(!open)} />
        <span className="ui-atc__icon" data-tone={tone} aria-hidden="true">
          {icon}
        </span>
        <span className="ui-atc__text">
          <b title={title}>{title}</b>
          {line && <small title={line}>{line}</small>}
        </span>
        {trailing}
      </div>
      {unfolds && (
        <div className="ui-atc__fold" inert={!shown}>
          <div>
            <ul>
              {subtasks.map((s, i) => (
                <li key={s.id} data-state={s.state} data-picked={s.picked || undefined} onContextMenu={s.onContextMenu} style={{ "--i": i } as CSSProperties}>
                  <span className="ui-atc__dot" aria-hidden="true">
                    {s.state === "working" ? <Spinner size={13} /> : <i />}
                  </span>
                  <span className="ui-atc__step" title={s.activity ?? s.label}>
                    {!s.onPress && (
                      <span className="sr-only">
                        {s.label}, {STATE[s.state]}
                        {s.agent ? `, ${s.agent.name}` : ""}
                      </span>
                    )}
                    <span key={s.activity ?? ""} aria-hidden="true">
                      {s.activity ?? s.label}
                    </span>
                  </span>
                  {s.onPress && <button type="button" data-fk={s.focusKey} aria-current={s.picked || undefined} aria-label={`${s.label}, ${i + 1} of ${subtasks.length}, ${s.says ?? STATE[s.state]}`} onClick={s.onPress} />}
                  {s.agent && (
                    <span className="ui-atc__logo" title={s.agent.name} aria-hidden="true">
                      {s.agent.logo}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
      {note}
    </article>
  );
}

const css = /* css */ `
.ui-atc { position: relative; flex: none; min-width: 0; padding: 11px 12px; border-radius: var(--r-lg); background: var(--card); box-shadow: 0 0 0 1px var(--border); color: var(--ink); font: 400 13px/20px var(--font); transition: box-shadow 140ms ease, opacity 140ms ease; }
.ui-atc:hover { box-shadow: 0 0 0 1px var(--border-strong); }
.ui-atc[data-picked] { box-shadow: 0 0 0 1.5px var(--acc); }
.ui-atc[data-held] { opacity: .5; }
.ui-atc[data-over]::after { content: ""; position: absolute; right: 0; left: 0; height: 2px; border-radius: 1px; background: var(--acc); }
.ui-atc[data-over="before"]::after { top: -5px; }
.ui-atc[data-over="after"]::after { bottom: -5px; }
.ui-atc__head { display: flex; align-items: center; gap: 9px; min-width: 0; }
.ui-atc__toggle { position: absolute; inset: 0 0 auto; width: 100%; height: 57px; margin: 0; padding: 0; border: 0; border-radius: var(--r-lg); background: none; cursor: pointer; }
.ui-atc__toggle:focus-visible { outline: 2px solid var(--aui-focus); outline-offset: 2px; }
.ui-atc__head > :not(.ui-atc__toggle, button, [data-press]) { pointer-events: none; }
.ui-atc__head > :is(button:not(.ui-atc__toggle), [data-press]) { position: relative; }
.ui-atc__icon { display: grid; flex: none; place-items: center; width: 26px; height: 26px; border-radius: 7px; background: var(--card); box-shadow: 0 0 0 1px var(--border); color: var(--text-muted); }
.ui-atc__icon[data-tone="blue"] { background: var(--acc-soft); box-shadow: none; color: var(--acc-text); }
.ui-atc__icon[data-tone="amber"] { background: var(--amber-soft); box-shadow: none; color: var(--amber); }
.ui-atc__icon[data-tone="green"] { background: color-mix(in srgb, var(--green) 13%, transparent); box-shadow: none; color: var(--green); }
.ui-atc__icon[data-tone="red"] { background: var(--red-soft); box-shadow: none; color: var(--red); }
.ui-atc__text { flex: 1; min-width: 0; }
.ui-atc__text > * { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ui-atc__text b { font-weight: 500; line-height: 19px; }
.ui-atc__text small { color: var(--text-muted); font-size: 12px; line-height: 16px; }
.ui-atc__fold { display: grid; grid-template-rows: 0fr; visibility: hidden; transition: grid-template-rows 380ms var(--aui-ease, ease-out), visibility 0s 380ms; }
.ui-atc[data-open] .ui-atc__fold { grid-template-rows: 1fr; visibility: visible; transition: grid-template-rows 380ms var(--aui-ease, ease-out); }
.ui-atc__fold > div { min-height: 0; overflow: hidden; }
.ui-atc__fold ul { margin: 10px 0 2px; padding: 0; list-style: none; }
.ui-atc__fold li { display: flex; align-items: center; gap: 10px; height: 28px; }
.ui-atc[data-open] li > * { animation: ui-atc-blur 360ms ease-out calc(var(--i) * 45ms) backwards; }
.ui-atc__fold li[data-state="todo"] { color: var(--text-muted); }
.ui-atc__fold li[data-state="todo"] .ui-atc__logo { opacity: .6; }
.ui-atc__fold li { position: relative; }
.ui-atc__fold li > button { position: absolute; inset: 1px 0; margin: 0; padding: 0; border: 0; border-radius: var(--r-sm); background: none; cursor: pointer; }
.ui-atc__fold li > button:hover { background: var(--hover); }
.ui-atc__fold li > button:focus-visible { outline: 2px solid var(--aui-focus); outline-offset: -2px; }
.ui-atc__fold li[data-picked] .ui-atc__step { color: var(--acc-text); font-weight: 500; }
.ui-atc__dot { position: relative; display: grid; flex: none; place-items: center; width: 26px; height: 28px; }
li + li > .ui-atc__dot::before { content: ""; position: absolute; top: -8px; left: 12.25px; width: 1.5px; height: 16px; background: var(--border-strong); }
.ui-atc__dot > * { position: relative; }
.ui-atc__dot i { box-sizing: border-box; width: 10px; height: 10px; border: 2px solid var(--border-strong); border-radius: 50%; background: var(--card); }
li[data-state="done"] .ui-atc__dot i { border-color: var(--acc); background: var(--acc); animation: ui-atc-pop 320ms var(--aui-ease, ease-out); }
li[data-state="yours"] .ui-atc__dot i { border-color: var(--amber); background: var(--amber); }
li[data-state="failed"] .ui-atc__dot i { border-color: var(--red); background: var(--red); }
.ui-atc__step { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
li[data-state="working"] .ui-atc__step > span:last-child { background: linear-gradient(90deg, var(--ink) 40%, var(--text-muted) 50%, var(--ink) 60%) 100% 0 / 250% 100%; background-clip: text; color: transparent; animation: ui-atc-shine 2.6s linear infinite; }
.ui-atc__logo { display: grid; flex: none; place-items: center; }
@keyframes ui-atc-blur { from { opacity: 0; filter: blur(3px); } }
@keyframes ui-atc-pop { from { transform: scale(.4); } }
@keyframes ui-atc-shine { to { background-position: 0 0; } }
@media (pointer: coarse) { .ui-atc__toggle { height: 62px; } }
@media (prefers-reduced-motion: reduce) {
  .ui-atc *, .ui-atc[data-open] .ui-atc__fold, .ui-atc[data-open] li > * { animation: none !important; transition: none !important; }
  li[data-state="working"] .ui-atc__step > span:last-child { background: none; color: inherit; }
}
`;
