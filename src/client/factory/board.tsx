import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { Box } from "./map-layout.js";
import "./board.css";

/**
 * The Factory's canvas (Arun, 2026-12-26: "a canvas where you can drag and zoom in"): a ground to drag, zoom with ⌘ or a pinch, a small
 * map and the zoom at its foot. It moves by the browser's own scrolling, so the keyboard, a screen reader, a trackpad and a finger bring
 * a card into sight the way they do anywhere; only the zoom is ours. What is drawn on it is in its own numbers (`box`), never the screen's.
 */
export const ZOOM = { min: 0.3, max: 1.6 };
/** What a thing on the board needs to be dragged: the zoom now, and where a point of the screen is on it. */
interface BoardApi { zoom: () => number; at: (clientX: number, clientY: number) => { x: number; y: number }; /** Bring this much of it into view, whole when it fits. */ show: (b: Box, o?: { least?: number; still?: boolean }) => void }
const Ctx = createContext<BoardApi | null>(null);
export const useBoard = (): BoardApi => useContext(Ctx)!;
export type MiniBox = Box & { id: string; tone?: "on" | "need" };

const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const Mark = ({ d }: { d: string }) => <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d={d} /></svg>;

export function Board({ label, box, mini, focus, least = 0.72, corner, foot, onTidy, tidy, bare, inset, onEmpty, children }: {
  label: string;
  /** Everything on it, in the board's own numbers. */
  box: Box;
  mini: MiniBox[];
  /** What to look at: when its key turns, the board goes there. */
  focus: { key: string; box: Box };
  /** The smallest a new view is shown at: past that it starts at its beginning instead of shrinking. */
  least?: number;
  corner?: ReactNode;
  /** Over the zoom, in the middle. */
  foot?: ReactNode;
  onTidy?: () => void;
  /** Something was moved, so there is something to put back. */
  tidy?: boolean;
  /** Without the bar and the small map. */
  bare?: boolean;
  /** What the page lays over its top and foot: kept clear of cards when it shows them. */
  inset?: { top: number; low: number };
  onEmpty?: () => void;
  children: ReactNode;
}) {
  const top = inset?.top ?? 24, low = inset?.low ?? (bare ? 24 : 76);
  const port = useRef<HTMLDivElement>(null), space = useRef<HTMLDivElement>(null), world = useRef<HTMLDivElement>(null), sight = useRef<HTMLElement>(null);
  const z = useRef(1);
  /** Where the board's 0,0 is in the scrolled space, and the room around everything. */
  const org = useRef({ x: 0, y: 0 });
  const drawn = useRef<Box | null>(null);
  const [pct, setPct] = useState(100);
  const glide = useRef(0);
  /** What is looked at: what the page asked for, all of it, or wherever the person went. A window that changes keeps to that. */
  const eye = useRef<"focus" | "all" | "theirs">("focus");
  const now = useRef(box);
  now.current = box;

  const M = useMemo(() => {
    const k = Math.min(148 / Math.max(box.w, 1), 84 / Math.max(box.h, 1));
    return { k, x: (168 - box.w * k) / 2 - box.x * k, y: (104 - box.h * k) / 2 - box.y * k };
  }, [box]);
  const mini0 = useRef(M);
  mini0.current = M;
  const look = useCallback(() => {
    const p = port.current, s = sight.current;
    if (!p || !s) return;
    const { k, x, y } = mini0.current, l = (p.scrollLeft - org.current.x) / z.current, t = (p.scrollTop - org.current.y) / z.current;
    s.style.transform = `translate(${l * k + x}px, ${t * k + y}px)`;
    s.style.width = `${(p.clientWidth / z.current) * k}px`;
    s.style.height = `${(p.clientHeight / z.current) * k}px`;
  }, []);
  /** Draws the zoom and the room, keeping the point `on` of the board under the point `under` of the window. */
  const apply = useCallback((zoom: number, on?: { x: number; y: number }, under?: { x: number; y: number }) => {
    const p = port.current;
    if (!p || !space.current || !world.current) return;
    const at = under ?? { x: p.clientWidth / 2, y: p.clientHeight / 2 };
    const keep = on ?? { x: (p.scrollLeft + at.x - org.current.x) / z.current, y: (p.scrollTop + at.y - org.current.y) / z.current };
    const b = now.current, px = Math.max(80, p.clientWidth - 140), py = Math.max(80, p.clientHeight - 120);
    z.current = zoom;
    org.current = { x: px - b.x * zoom, y: py - b.y * zoom };
    space.current.style.width = `${b.w * zoom + 2 * px}px`;
    space.current.style.height = `${b.h * zoom + 2 * py}px`;
    space.current.style.backgroundSize = `${20 * zoom}px ${20 * zoom}px`;
    space.current.style.backgroundPosition = `${org.current.x}px ${org.current.y}px`;
    world.current.style.transform = `translate(${org.current.x}px, ${org.current.y}px) scale(${zoom})`;
    p.scrollLeft = keep.x * zoom + org.current.x - at.x;
    p.scrollTop = keep.y * zoom + org.current.y - at.y;
    setPct(Math.round(zoom * 100));
    look();
  }, [look]);
  const zoomBy = useCallback((f: number, at?: { x: number; y: number }) => (cancelAnimationFrame(glide.current), (eye.current = "theirs"), apply(Math.min(ZOOM.max, Math.max(ZOOM.min, z.current * f)), undefined, at)), [apply]);

  const show = useCallback((b: Box, o: { least?: number; still?: boolean } = {}) => {
    const p = port.current;
    if (!p) return;
    const w = p.clientWidth - 48, h = p.clientHeight - top - low;
    const fits = Math.min(1, w / b.w, h / b.h), zoom = Math.max(ZOOM.min, Math.min(1, Math.max(fits, o.least ?? 0)));
    // Too wide or too tall at the smallest that can be read: from its start, where the work comes in.
    const on = { x: b.w * zoom > w ? b.x + w / 2 / zoom : b.x + b.w / 2, y: b.h * zoom > h ? b.y + h / 2 / zoom : b.y + b.h / 2 };
    const under = { x: p.clientWidth / 2, y: top + h / 2 };
    cancelAnimationFrame(glide.current);
    if (o.still || calm()) return apply(zoom, on, under);
    const from = { z: z.current, x: (p.scrollLeft + under.x - org.current.x) / z.current, y: (p.scrollTop + under.y - org.current.y) / z.current }, began = performance.now();
    const go = (t: number) => {
      const k = Math.min(1, Math.max(0, (t - began) / 320)), e = 1 - (1 - k) ** 3;
      apply(from.z + (zoom - from.z) * e, { x: from.x + (on.x - from.x) * e, y: from.y + (on.y - from.y) * e }, under);
      if (k < 1) glide.current = requestAnimationFrame(go);
    };
    glide.current = requestAnimationFrame(go);
  }, [apply, top, low]);
  useEffect(() => () => cancelAnimationFrame(glide.current), []);

  // More or less on it: the room around it changes, what is looked at stays where it is.
  useLayoutEffect(() => {
    if (drawn.current && JSON.stringify(drawn.current) !== JSON.stringify(box)) apply(z.current);
    drawn.current = box;
    look();
  }, [box, apply, look]);
  const went = useRef("");
  const target = useRef(focus);
  target.current = focus;
  useLayoutEffect(() => {
    eye.current = "focus";
    show(target.current.box, { least, still: !went.current });
    went.current = focus.key;
  }, [focus.key]); // eslint-disable-line react-hooks/exhaustive-deps
  // The window or the panel beside it changes: the person's own view stays, any other is shown again.
  useEffect(() => {
    const p = port.current!;
    let w = p.clientWidth, h = p.clientHeight;
    const ro = new ResizeObserver(() => {
      if (p.clientWidth === w && p.clientHeight === h) return;
      const mid = { x: (p.scrollLeft + w / 2 - org.current.x) / z.current, y: (p.scrollTop + h / 2 - org.current.y) / z.current };
      w = p.clientWidth;
      h = p.clientHeight;
      if (eye.current === "theirs") return apply(z.current, mid);
      const all = eye.current === "all";
      show(all ? now.current : target.current.box, { least: all ? 0 : least, still: true });
    });
    ro.observe(p);
    return () => ro.disconnect();
  }, [show, apply, least]);

  // ⌘ or Ctrl and the wheel, which is also what a pinch on a trackpad is; and two fingers on glass.
  useEffect(() => {
    const p = port.current!;
    const point = (x: number, y: number) => ((r) => ({ x: x - r.left, y: y - r.top }))(p.getBoundingClientRect());
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return (eye.current = "theirs"), cancelAnimationFrame(glide.current);
      e.preventDefault();
      zoomBy(Math.exp(-Math.max(-60, Math.min(60, e.deltaY * (e.deltaMode ? 16 : 1))) * 0.008), point(e.clientX, e.clientY));
    };
    let apart = 0;
    const spread = (t: TouchList) => Math.hypot(t[0]!.clientX - t[1]!.clientX, t[0]!.clientY - t[1]!.clientY);
    const start = (e: TouchEvent) => void (apart = e.touches.length === 2 ? spread(e.touches) : 0);
    const move = (e: TouchEvent) => {
      eye.current = "theirs";
      if (e.touches.length !== 2 || !apart) return;
      e.preventDefault();
      const d = spread(e.touches);
      zoomBy(d / apart, point((e.touches[0]!.clientX + e.touches[1]!.clientX) / 2, (e.touches[0]!.clientY + e.touches[1]!.clientY) / 2));
      apart = d;
    };
    p.addEventListener("wheel", wheel, { passive: false });
    p.addEventListener("touchstart", start, { passive: true });
    p.addEventListener("touchmove", move, { passive: false });
    return () => (p.removeEventListener("wheel", wheel), p.removeEventListener("touchstart", start), p.removeEventListener("touchmove", move));
  }, [zoomBy]);

  // The empty ground is dragged by the mouse; a finger scrolls it by itself. A press on it lets go of what is picked.
  const pan = useRef<{ x: number; y: number; l: number; t: number; moved: boolean } | null>(null);
  const [held, setHeld] = useState(false);
  const api = useMemo((): BoardApi => ({
    zoom: () => z.current,
    at: (x, y) => ((r, p) => ({ x: (x - r.left + p.scrollLeft - org.current.x) / z.current, y: (y - r.top + p.scrollTop - org.current.y) / z.current }))(port.current!.getBoundingClientRect(), port.current!),
    show,
  }), [show]);
  return (
    <Ctx.Provider value={api}>
      <div className="fc-board" role="group" aria-label={label}>
        <div
          ref={port}
          className="fc-board-port"
          style={{ scrollPadding: `${top + 4}px 28px ${low}px` }}
          data-held={held || undefined}
          onScroll={look}
          onPointerDown={(e) => {
            const on = e.target as HTMLElement;
            if (e.button || e.pointerType === "touch" || !port.current!.contains(on) || on.closest("[data-card], button, input, textarea, a, label")) return;
            cancelAnimationFrame(glide.current);
            pan.current = { x: e.clientX, y: e.clientY, l: port.current!.scrollLeft, t: port.current!.scrollTop, moved: false };
            port.current!.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            const p = pan.current;
            if (!p) return;
            if (!p.moved && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 4) (p.moved = true), (eye.current = "theirs"), setHeld(true);
            if (p.moved) (port.current!.scrollLeft = p.l - (e.clientX - p.x)), (port.current!.scrollTop = p.t - (e.clientY - p.y));
          }}
          onPointerUp={() => {
            if (pan.current && !pan.current.moved) onEmpty?.();
            pan.current = null;
            setHeld(false);
          }}
          onPointerCancel={() => ((pan.current = null), setHeld(false))}
        >
          <div ref={space} className="fc-board-space">
            <div ref={world} className="fc-board-world">{children}</div>
          </div>
        </div>
        {corner && <div className="fc-board-corner">{corner}</div>}
        {!bare && (
          <div className="fc-board-mini" aria-hidden="true" onPointerDown={(e) => {
            const r = e.currentTarget.getBoundingClientRect(), b = { x: (e.clientX - r.left - M.x) / M.k, y: (e.clientY - r.top - M.y) / M.k };
            eye.current = "theirs";
            apply(z.current, b);
          }}>
            {mini.map((b) => <i key={b.id} data-tone={b.tone} style={{ left: b.x * M.k + M.x, top: b.y * M.k + M.y, width: Math.max(2, b.w * M.k), height: Math.max(2, b.h * M.k) } as CSSProperties} />)}
            <em ref={sight} />
          </div>
        )}
        <div className="fc-board-foot">
          {foot}
          {!bare && (
            <div className="fc-board-bar" role="toolbar" aria-label="Zoom">
              <button type="button" aria-label="Zoom out" disabled={pct <= ZOOM.min * 100} onClick={() => zoomBy(1 / 1.2)}><Mark d="M5 12h14" /></button>
              <button type="button" className="fc-board-pct" aria-label={`Zoom ${pct}%, back to 100%`} onClick={() => zoomBy(1 / z.current)}>{pct}%</button>
              <button type="button" aria-label="Zoom in" disabled={pct >= ZOOM.max * 100} onClick={() => zoomBy(1.2)}><Mark d="M12 5v14M5 12h14" /></button>
              <i aria-hidden="true" />
              <button type="button" onClick={() => ((eye.current = "all"), show(now.current))}>Fit</button>
              {onTidy && <button type="button" disabled={!tidy} onClick={() => (onTidy(), (eye.current = "focus"), setTimeout(() => show(target.current.box, { least })))}>Tidy up</button>}
            </div>
          )}
        </div>
      </div>
    </Ctx.Provider>
  );
}

/** Moves a card with the pointer: what to spread on it. A press that didn't move it is still a press. `onMove` is given how far it has
 *  come in the board's own numbers, `onDrop` where the pointer let go. */
export function useDrag({ onMove, onDrop, off }: { onMove: (d: { x: number; y: number }, p: { x: number; y: number }) => void; onDrop: (p: { x: number; y: number }) => void; off?: boolean }) {
  const board = useBoard();
  const [moving, setMoving] = useState(false);
  const did = useRef(false);
  const fn = useRef({ onMove, onDrop });
  fn.current = { onMove, onDrop };
  const drop = useRef<(() => void) | null>(null);
  useEffect(() => () => drop.current?.(), []);
  /** Heard on the window for as long as the press lasts: a quick one leaves the card before the card hears it move. A finger that moves
   *  at once scrolls the board, as anywhere; one that rests on a card first lifts it. */
  const start = (e: React.PointerEvent) => {
    did.current = false;
    const touch = e.pointerType === "touch";
    const f = { ...board.at(e.clientX, e.clientY), cx: e.clientX, cy: e.clientY, moved: false, up: !touch }, id = e.pointerId;
    const rest = touch ? setTimeout(() => ((f.up = true), setMoving(true)), 280) : undefined;
    const move = (e: PointerEvent) => {
      if (e.pointerId !== id) return;
      if (!f.up) return void (Math.hypot(e.clientX - f.cx, e.clientY - f.cy) > 8 && drop.current?.());
      if (!f.moved && Math.hypot(e.clientX - f.cx, e.clientY - f.cy) > 4) (f.moved = true), setMoving(true);
      if (!f.moved) return;
      const p = board.at(e.clientX, e.clientY);
      fn.current.onMove({ x: p.x - f.x, y: p.y - f.y }, p);
    };
    const end = (e: PointerEvent | KeyboardEvent) => {
      const back = "key" in e;
      if (back ? e.key !== "Escape" || !f.moved : (e.pointerId === id) === (e.type === "pointerdown")) return;
      drop.current?.();
      setMoving(false);
      if (!f.moved) return;
      did.current = true;
      // The click that comes with letting go isn't a press; after Esc the button may be held a good while yet.
      const clear = () => void setTimeout(() => (did.current = false));
      if (back) addEventListener("pointerup", clear, { capture: true, once: true });
      else clear();
      if (!back && e.type === "pointerup") return fn.current.onDrop(board.at(e.clientX, e.clientY));
      // Let go of by the system, by Esc or by a second finger, which is a pinch: as it was.
      if (back) (e.preventDefault(), e.stopPropagation());
      fn.current.onMove({ x: 0, y: 0 }, f);
      fn.current.onDrop({ x: NaN, y: NaN });
    };
    /** Lifted, it is neither a scroll nor the menu a long press brings. */
    const keep = (e: Event) => f.up && e.cancelable && (e.preventDefault(), e.type === "contextmenu" && e.stopPropagation());
    const on: [string, (e: never) => void][] = [["pointermove", move], ["pointerup", end], ["pointercancel", end], ["keydown", end], ...(touch ? ([["pointerdown", end], ["touchmove", keep], ["contextmenu", keep]] as [string, (e: never) => void][]) : [])];
    drop.current?.();
    for (const [t, h] of on) addEventListener(t, h as unknown as EventListener, { capture: true, passive: false });
    drop.current = () => {
      clearTimeout(rest);
      for (const [t, h] of on) removeEventListener(t, h as unknown as EventListener, true);
      drop.current = null;
    };
  };
  return {
    moving,
    props: {
      "data-moving": moving || undefined,
      onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
        const inner = (e.target as HTMLElement).closest("button, input, textarea, a, label, [role=menuitem]");
        if (off || e.button || !e.currentTarget.contains(e.target as Node) || (inner && inner !== e.currentTarget && !inner.hasAttribute("data-grab"))) return;
        start(e);
      },
      onClickCapture: (e: React.MouseEvent) => did.current && (e.preventDefault(), e.stopPropagation()),
    },
  };
}
