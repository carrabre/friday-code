import { useState, type CSSProperties, type ReactNode } from "react";
import { Badge, Button } from "@/components/affect";
import { weekStart } from "../../factory-weeks.js";
import type { FactoryItem, FactoryLine, FactoryStep, FactoryView, SourceKind } from "../../factory-model.js";
import { api } from "../api.js";
import { EngineMark } from "../BrandMarks.js";
import { Icon } from "../icons.js";
import { useDrag } from "./board.js";
import type { Box, Moved, Point } from "./map-layout.js";
import type { TabProps } from "./parts.js";
import "./map.css";

/**
 * The parts the Factory's map is drawn with (Line.tsx, and Start.tsx before it has run): a card that stays where it is put, the wires
 * between them with the work moving on them, and what one piece of work waiting for the person says beside it.
 */
export interface Wire { id: string; d: string; mid: Point; label?: string; dash?: boolean; /** Work is on its way along it now. */ live?: boolean; dim?: boolean }

export const Wires = ({ wires }: { wires: Wire[] }) => (
  <>
    <svg className="fc-map-wires" width="1" height="1" aria-hidden="true">
      {wires.map((w, i) => (
        <g key={w.id} data-live={w.live || undefined} data-dim={w.dim || undefined}>
          <path d={w.d} style={{ d: `path("${w.d}")` } as CSSProperties} data-dash={w.dash || undefined} markerEnd="url(#fc-map-end)" />
          {w.live && !w.dim && (
            <g className="fc-map-token" style={{ offsetPath: `path("${w.d}")`, animationDelay: `${-(i * 0.73) % 2.8}s` } as CSSProperties}>
              <circle r="7" />
              <circle r="3.5" />
            </g>
          )}
        </g>
      ))}
      <defs>
        <marker id="fc-map-end" viewBox="0 0 8 8" refX="4" refY="4" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse"><circle cx="4" cy="4" r="3" /></marker>
      </defs>
    </svg>
    {wires.map((w) => w.label && <span key={w.id} className="fc-map-word" data-dim={w.dim || undefined} style={{ left: w.mid.x, top: w.mid.y }}>{w.label}</span>)}
  </>
);

/** Moves with the pointer and stays there. */
export function Placed({ as: As = "div", box, id, moved, setMoved, fixed, className, children, ...rest }: { as?: "div" | "li"; box: Box; id: string; moved: Moved; setMoved: (f: (m: Moved) => Moved, done: boolean) => void; fixed?: boolean; className?: string; children: ReactNode; onClick?: (e: React.MouseEvent) => void; onContextMenu?: (e: React.MouseEvent) => void } & { [k: `data-${string}`]: unknown }) {
  const [from, setFrom] = useState<Point | null>(null);
  const { props } = useDrag({
    off: fixed,
    onMove: (d) => {
      const was = from ?? moved[id] ?? { x: 0, y: 0 };
      if (!from) setFrom(was);
      setMoved((m) => ({ ...m, [id]: { x: was.x + d.x, y: was.y + d.y } }), false);
    },
    onDrop: () => (setFrom(null), setMoved((m) => m, true)),
  });
  return <As {...props} {...rest} data-card={fixed ? undefined : ""} className={`fc-map-card ${className ?? ""}`} style={{ left: box.x, top: box.y, width: box.w, height: box.h }}>{children}</As>;
}

export const Tile = ({ tone, children }: { tone?: "on" | "need"; children: ReactNode }) => <i className="fc-map-tile" data-tone={tone} aria-hidden="true">{children}</i>;
/** A card's first row. */
export const Head = ({ icon, tone, title, says, end }: { icon: ReactNode; tone?: "on" | "need"; title: ReactNode; says?: ReactNode; end?: ReactNode }) => (
  <span className="fc-map-head">
    <Tile tone={tone}>{icon}</Tile>
    <span className="fc-map-words">
      <b>{title}</b>
      {says && <small>{says}</small>}
    </span>
    {end}
  </span>
);

const MOST = 7;
/** A line's steps in small, with how far its work is. */
export function Mini({ steps, glyph, state }: { steps: readonly FactoryStep[]; glyph: (s: FactoryStep) => ReactNode; state?: (id: string) => "done" | "running" | undefined }) {
  const list = steps.length > MOST ? steps.slice(0, MOST - 1) : steps;
  return (
    <span className="fc-map-mini" aria-hidden="true">
      {list.map((s) => <i key={s.id} data-state={state?.(s.id)}>{s.tool ? <EngineMark tool={s.tool} size={13} /> : glyph(s)}</i>)}
      {steps.length > MOST && <i>+{steps.length - list.length}</i>}
    </span>
  );
}
/** The height a line's card has: its head, its steps in small, and what it is working on. */
export const lineHigh = (steps: number, jobs: number, more: boolean) => 54 + (steps ? 37 : 0) + (jobs ? 5 + jobs * 34 : 0) + (more ? 24 : 0);

// ── What the map says ───────────────────────────────────────────────────────────

/** What is really being worked on: a try-out isn't, and something split up is its pieces. */
export const isWork = (i: FactoryItem) => !i.test && !(i.pieces?.length && !i.runs.some((r) => r.state === "running"));
export const waiting = (v: FactoryView, k: SourceKind) => v.items.filter((i) => !i.test && !i.of && i.state === "queued" && i.source.kind === k).length;
/** This week's finished ones, as the weeks behind "Learned" count them. */
export const thisWeek = (v: FactoryView, now = Date.now()): number => ((w) => (w?.at === weekStart(now) ? w!.done : 0))(v.weeks.at(-1));

const seenAt = (src?: string) => (src && (/^\/(?![/\\])/.test(src) || /^https?:\/\//i.test(src)) ? src : undefined);
/** One piece of work that waits for the person: what it was, what it is now, how Friday knows, and the plain answer. The rest is under Work. */
export function Waiting({ item: i, line, identity, view, patch, reload, onWhole, onClose }: { item: FactoryItem; line?: FactoryLine; onWhole: () => void; onClose: () => void } & Pick<TabProps, "identity" | "view" | "patch" | "reload">) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const pics = (["before", "after"] as const).flatMap((s) => ((p) => (p && seenAt(p.src) ? [{ s, p }] : []))(i.proof.findLast((p) => p.state === s && (p.kind === "clip" || p.kind === "picture"))));
  const seen = i.story?.checks.filter((c) => c.seen) ?? [];
  const yes = i.needs?.acts[0] === "merge" ? "Merge" : i.needs?.kind === "plan" && i.needs.acts[0] === "ok" ? "Looks good, build it" : null;
  const go = async () => {
    setBusy(true);
    setErr("");
    try {
      const r = await api<{ item?: FactoryItem }>(identity, "/api/factory/item/act", { method: "POST", body: JSON.stringify({ folder: view.folder, id: i.id, act: i.needs!.acts[0] }) });
      patch((v) => ({ ...v, items: v.items.map((x) => (x.id === r.item?.id ? r.item : x)) }));
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy(false);
    void reload();
  };
  return (
    <>
      <header>
        <Tile tone="need"><Icon name="user" size={14} /></Tile>
        <span className="fc-map-words"><b title={i.title}>{i.title}</b><small>{[i.source.label, line?.name].filter(Boolean).join(", ")}</small></span>
        <button type="button" className="fc-line-dots" aria-label="Close" onClick={onClose}><Icon name="x" size={15} /></button>
      </header>
      {(pics.length > 0 || i.story?.problem || i.story?.fix) && (
        <section>
          {pics.length > 0 && <div className="fc-map-pics" data-n={pics.length}>{pics.map(({ s, p }) => <figure key={s}>{p.kind === "clip" ? <video src={`${p.src}#t=0.1`} preload="metadata" muted playsInline controls /> : <img src={p.src} alt={p.title} />}<Badge size="sm" tone={s === "after" ? "success" : "danger"}>{s === "after" ? "After" : "Before"}</Badge></figure>)}</div>}
          {i.story?.fix ? <p>{i.story.fix}</p> : i.story?.problem && <p>{i.story.problem}</p>}
        </section>
      )}
      {!!i.plan?.length && i.needs?.kind === "plan" && <section><ol className="fc-map-plan">{i.plan.map((p) => <li key={p}>{p}</li>)}</ol></section>}
      {!!i.pieces?.length && i.needs?.kind === "plan" && <section><span className="fc-line-head">Built in {i.pieces.length} pieces</span><ol className="fc-map-plan">{i.pieces.map((p) => <li key={p.title}>{p.title}</li>)}</ol></section>}
      {seen.length > 0 && <section className="fc-map-seen">{seen.map((c) => <p key={c.text}><Icon name="check" size={14} />{c.text}</p>)}</section>}
      <section>
        {i.needs && <p className="fc-line-say">{i.needs.text}</p>}
        {err && <p role="alert" className="fc-map-err">{err}</p>}
        <div className="fc-map-acts">
          <Button variant="secondary" onClick={onWhole}>See all of it</Button>
          {yes && <Button variant="primary" loading={busy} onClick={() => void go()}>{yes}</Button>}
        </div>
      </section>
    </>
  );
}
