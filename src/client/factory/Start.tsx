import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { BugIcon, FlaskConicalIcon, GitBranchIcon, PencilLineIcon, RotateCwIcon, UserIcon, ZapIcon } from "lucide-react";
import { Badge, Button, Checkbox, Spinner, TextArea } from "@/components/affect";
import { buildLine, type FactoryLine, type FactoryStep, type FactoryView, type FoundWork } from "../../factory-model.js";
import { api } from "../api.js";
import { Board } from "./board.js";
import { across, curve, footOf, layoutMap, leftOf, rightOf, topOf, type Box, type Moved } from "./map-layout.js";
import { Head, lineHigh, Mini, Placed, Wires, type Wire } from "./MapParts.js";
import type { TabProps } from "./parts.js";
import "./start.css";

/**
 * The Factory before it has run here (Arun, 2026-12-25: "so simple for anyone to use and fully understand", "make it clear that this is
 * a software factory where agents will learn and get better to autonomously work for you", "not for bugs but for full on development";
 * 2026-12-26: "make this entire process from setting up to running so streamlined"): the same map it runs on, not running yet. What to
 * build is typed on it, what else to do by itself is switched on on it, and one Start sets it going where it stands. Narrow, the same
 * cards stand under each other.
 */
const ICONS = { bug: BugIcon, bolt: ZapIcon, reload: RotateCwIcon, line: GitBranchIcon };
const SAYS: Record<string, string> = { bugs: "GitHub issues and failing checks", features: "Issues given to it in Linear", updates: "One at a time, tested" };
const KINDS: Partial<Record<FactoryStep["kind"], typeof BugIcon>> = { branch: UserIcon, ask: UserIcon, merge: GitBranchIcon, command: FlaskConicalIcon };
const glyph = (s: FactoryStep) => ((I) => <I size={13} />)(KINDS[s.kind] ?? ZapIcon);
const NARROW = 860;

export function Start({ identity, view, reload, patch, onDirty, onMine }: Pick<TabProps, "identity" | "view" | "reload" | "patch" | "onDirty"> & { /** To the four tabs, with nothing started. */ onMine: () => void }) {
  const [on, setOn] = useState<ReadonlySet<string>>(new Set());
  const [ask, setAsk] = useState("");
  const [found, setFound] = useState<FoundWork[] | "looking">("looking");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  /** False once another project is picked: an answer that lands after that is not for the page now shown. */
  const here = useRef(true);
  useEffect(() => ((here.current = true), () => void (here.current = false)), []);
  const [looks, setLooks] = useState(0);
  /** Some of where it looks couldn't be read: fewer found than there may be. */
  const [missed, setMissed] = useState(false);
  useEffect(() => {
    let here = true;
    (setFound("looking"), setMissed(false));
    api<{ found: FoundWork[]; missed?: string[] }>(identity, `/api/factory/found?folder=${encodeURIComponent(view.folder)}`).then((r) => here && (setFound(r.found), setMissed(!!r.missed?.length)), () => here && (setFound([]), setMissed(true)));
    return () => void (here = false);
  }, [identity, view.folder, looks]);
  /** Each piece of work counted once, for the first line that takes its kind. */
  const counts = useMemo(() => {
    const n = new Map<string, number>();
    for (const f of Array.isArray(found) ? found : []) {
      const l = view.lines.find((x) => x.takes.includes(f.source.kind));
      if (l) n.set(l.id, (n.get(l.id) ?? 0) + 1);
    }
    return n;
  }, [found, view.lines]);
  const build = buildLine(view.lines);
  /** What it can do by itself: every line but the one for what the person asks, unless that one finds work too. */
  const others = view.lines.filter((l) => l !== build || (l.takes.includes("linear") && view.limits.sources.linear));
  const flip = (l: FactoryLine) => setOn((was) => ((next) => (next.delete(l.id) || next.add(l.id), next))(new Set(was)));
  /** Read off the lines as they are now: the page reads them again while the person is still picking. */
  const picked = others.filter((l) => on.has(l.id)).map((l) => l.id);
  const wanted = ask.trim();
  const ready = !!wanted || picked.length > 0;
  useEffect(() => onDirty(!!wanted), [wanted, onDirty]);
  const start = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setErr("");
    try {
      await api(identity, "/api/factory/start", { method: "POST", body: JSON.stringify({ folder: view.folder, lines: picked, ...(wanted ? { ask: wanted } : {}) }) });
      if (!here.current) return;
      onDirty(false);
      patch((v: FactoryView) => ({ ...v, setUp: true, on: true }));
      await reload();
    } catch (e) {
      if (!here.current) return;
      setErr((e as Error).message);
      setBusy(false);
    }
  };

  // ── The map ──
  const root = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const read = () => setNarrow(root.current!.clientWidth < NARROW);
    read();
    const ro = new ResizeObserver(read);
    ro.observe(root.current!);
    return () => ro.disconnect();
  }, []);
  const [moved, setMoved] = useState<Moved>({});
  const [still, setStill] = useState(false);
  const place = (f: (m: Moved) => Moved, done: boolean) => (setStill(!done), setMoved(f));
  const lines = [...(build ? [build] : []), ...view.lines.filter((l) => l !== build)];
  const lives = (l: FactoryLine) => (l === build ? !!wanted || on.has(l.id) : on.has(l.id));
  const { boxes, all } = layoutMap(
    {
      sources: build ? [{ id: "ask", to: [`line:${build.id}`], w: 360, h: 186 }] : [],
      lines: lines.map((l) => ({ id: `line:${l.id}`, h: lineHigh(l.steps.length, 0, false) })),
      rules: false,
      ends: [{ id: "yes", w: 244, h: 52 }],
      learned: { id: "learns", w: 244, h: 52 },
    },
    moved,
  );
  const wires: Wire[] = narrow ? [] : [
    ...(build ? [{ id: "ask>", ...across(rightOf(boxes.ask!), leftOf(boxes[`line:${build.id}`]!)), live: !!wanted }] : []),
    ...lines.map((l) => ({ id: `${l.id}>yes`, ...across(rightOf(boxes[`line:${l.id}`]!), leftOf(boxes.yes!)), dash: !lives(l), dim: !lives(l) && l !== build })),
    { id: "yes>learns", ...curve(footOf(boxes.yes!), { x: 0, y: 40 }, topOf(boxes.learns!), { x: 0, y: -40 }), label: "You correct it", dash: true },
    ...lines.slice(-1).map((l) => ({ id: "learns>", ...curve(leftOf(boxes.learns!), { x: -60, y: 0 }, { ...rightOf(boxes[`line:${l.id}`]!), y: rightOf(boxes[`line:${l.id}`]!).y + 24 }, { x: 60, y: 0 }), label: "Better next time", dash: true })),
  ];
  /** On the map it stands where the layout says and can be moved; narrow, where the page puts it. */
  const Spot = (id: string, children: ReactNode, o: { [k: `data-${string}`]: unknown } = {}, press?: () => void) => {
    // The whole card is the tick box, for the pointer; the box itself is for the keyboard.
    const onClick = press && ((e: React.MouseEvent) => void ((e.target as HTMLElement).closest(".fc-map-check") || press()));
    return narrow ? <div key={id} className="fc-map-card" onClick={onClick} {...o}>{children}</div> : <Placed key={id} id={id} box={boxes[id] as Box} moved={moved} setMoved={place} onClick={onClick} {...o}>{children}</Placed>;
  };
  const cards = (
    <>
      {build && Spot("ask", (
        <>
          <Head tone="on" icon={<UserIcon size={14} />} title="What do you want to build?" says="Say it in your own words" />
          <TextArea className="fc-start-ask" aria-label="What do you want to build?" minRows={5} maxRows={5} maxLength={8000} value={ask} readOnly={busy} onChange={(e) => setAsk(e.target.value)} onSubmitShortcut={() => void start()} placeholder="Let people save products for later and find them again on their account page" />
        </>
      ), { "data-picked": wanted ? "" : undefined })}
      {lines.map((l) => {
        const I = ICONS[l.icon], n = counts.get(l.id), may = others.includes(l), live = lives(l);
        return Spot(`line:${l.id}`, (
          <>
            <Head tone={live ? "on" : undefined} icon={<I size={14} />} title={l.name} says={l === build && !may ? "Plans it with you, then builds it" : SAYS[l.id]} end={may && (
              <span className="fc-map-check">
                {found === "looking" && l.takes.length > 0 ? <Spinner size={13} label="Looking for work" /> : n ? <Badge tone={on.has(l.id) ? "info" : "neutral"}>{n} found</Badge> : null}
                <Checkbox checked={on.has(l.id)} disabled={busy} onChange={() => flip(l)} aria-label={l.name} />
              </span>
            )} />
            {l.steps.length > 0 && <Mini steps={l.steps} glyph={glyph} />}
          </>
        ), { "data-live": live || undefined, "data-off": (!live && l !== build) || undefined, "data-press": may || undefined }, may && !busy ? () => flip(l) : undefined);
      })}
      {Spot("yes", <Head tone="need" icon={<UserIcon size={14} />} title="You say yes" says={view.limits.mergeOn ? "Or your Rules do" : "With pictures of it working"} />, { "data-need": "" })}
      {Spot("learns", <Head tone="on" icon={<PencilLineIcon size={14} />} title="It learns" says="From what you correct" />)}
    </>
  );
  return (
    <div ref={root} className={`fc-start ${still ? "fc-map-still" : ""}`} data-narrow={narrow || undefined}>
      <header>
        <h2>Your software factory</h2>
        <p className="fc-start-lead">Say what you want. Agents plan it, build it and prove it works. Correct them once and they get better at working for you.</p>
      </header>
      {narrow ? <div className="fc-start-list">{cards}</div> : <Board label="Your software factory" bare box={all} mini={[]} focus={{ key: "start", box: all }} least={0.6} inset={{ top: 148, low: 96 }}><Wires wires={wires} />{cards}</Board>}
      <footer className="fc-start-go">
        {missed && others.some((l) => l.takes.length > 0) && <p className="fc-start-missed" role="status">Friday couldn't look everywhere for work. <Button size="sm" variant="ghost" onClick={() => setLooks((n) => n + 1)}>Look again</Button></p>}
        <div>
          {err ? <p role="alert">{err}</p> : <p>{view.limits.mergeOn ? "It merges what your Rules allow" : "Nothing merges until you say so"}. It stops at {view.limits.stopAt}% of your weekly usage.</p>}
          <Button variant="ghost" size="lg" onClick={onMine} disabled={busy}>Set it up myself</Button>
          <Button variant="primary" size="lg" onClick={() => void start()} loading={busy} disabled={!ready}>Start the factory</Button>
        </div>
      </footer>
    </div>
  );
}
