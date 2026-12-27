import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button, Dialog, TextArea } from "@/components/affect";
import { startLines, starters, type FactoryLine } from "../../factory-model.js";
import type { EngineTool } from "../../types.js";
import { api } from "../api.js";
import type { Identity } from "../storage.js";
import "./new-workflow.css";

/**
 * A workflow of one's own (Arun, 2026-12-26: "all people to create their own work flows and stuff so easily"): said in a sentence and laid
 * out by Friday (factory-draft.ts), or started from a ready-made one or one of another project's. And one that is open changed the same way,
 * by saying what should be different. Either lands on the map as a draft: Save keeps it, Undo takes it back.
 */
const draft = (identity: Identity, folder: string, say: string, line?: FactoryLine) =>
  api<{ line: FactoryLine }>(identity, "/api/factory/line/draft", { method: "POST", body: JSON.stringify({ folder, say, ...(line ? { line } : {}) }), timeout: 200_000 }).then((r) => r.line);

export function NewWorkflow({ identity, folder, lines, tools, glyph, fresh, say, setSay, onMake, onClose }: { identity: Identity; folder: string; lines: readonly FactoryLine[]; tools: readonly EngineTool[]; glyph: (icon: FactoryLine["icon"] | "plus") => ReactNode; fresh: () => string; /** What is typed, kept while the box is closed. */ say: string; setSay: (t: string) => void; onMake: (l: FactoryLine) => void; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [theirs, setTheirs] = useState<{ project: string; line: FactoryLine }[]>([]);
  const here = useRef(true);
  useEffect(() => ((here.current = true), () => void (here.current = false)), []);
  useEffect(() => {
    let live = true;
    api<{ lines: { project: string; line: FactoryLine }[] }>(identity, `/api/factory/lines?folder=${encodeURIComponent(folder)}`).then((r) => live && setTheirs(r.lines), () => {});
    return () => void (live = false);
  }, [identity, folder]);
  const ready = useMemo(() => {
    const maker = !tools.length || tools.includes("claude") ? "claude" : tools[0]!;
    const judge = maker !== "codex" && tools.includes("codex") ? "codex" : (tools.find((t) => t !== maker) ?? maker);
    // Those a project begins with are offered again once they were removed.
    const SAYS: Record<string, string> = { features: "Planned with you, built, checked", bugs: "Shown first, fixed, checked", updates: "One at a time, tested" };
    const gone = startLines(judge).filter((l) => !lines.some((x) => x.id === l.id)).map((line) => ({ key: line.id, says: SAYS[line.id]!, line }));
    return [...gone, ...starters(fresh, maker, judge)];
  }, [lines, tools, fresh]);
  const make = async () => {
    if (!say.trim() || busy) return;
    setBusy(true);
    setErr("");
    try {
      const line = await draft(identity, folder, say.trim());
      if (here.current) (setSay(""), onMake(line));
    } catch (e) {
      if (here.current) (setErr((e as Error).message), setBusy(false));
    }
  };
  const from = (l: Omit<FactoryLine, "id" | "updated">) => onMake({ ...structuredClone(l), id: fresh(), updated: 0 } as FactoryLine);
  const tile = (key: string, l: Omit<FactoryLine, "id" | "updated">, says: string) => (
    <button key={key} type="button" className="fc-new-tile" disabled={busy} onClick={() => from(l)}>
      <span>{glyph(l.icon)}</span>
      <span><b>{l.name}</b><small>{says}</small></span>
    </button>
  );
  return (
    <Dialog
      open
      width={600}
      title="New workflow"
      onOpenChange={(o) => !o && onClose()}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={!say.trim()} onClick={() => void make()}>Make it</Button>
        </>
      }
    >
      <div className="fc-new">
        <TextArea autoFocus label="What should it do?" placeholder="Every Monday, find pages without a test and write one for the page people use most" minRows={3} maxRows={8} maxLength={4000} readOnly={busy} value={say} onChange={(e) => (setSay(e.target.value), setErr(""))} onSubmitShortcut={() => void make()} />
        {err && <p role="alert">{err}</p>}
        <h3>Or start from one</h3>
        <div className="fc-new-tiles">
          {ready.map((s) => tile(s.key, s.line, s.says))}
          <button type="button" className="fc-new-tile" data-empty="" disabled={busy} onClick={() => from({ name: "New workflow", icon: "line", takes: [], steps: [] })}>
            <span>{glyph("plus")}</span>
            <span><b>Empty</b><small>Add each step yourself</small></span>
          </button>
        </div>
        {theirs.length > 0 && (
          <>
            <h3>From your other projects</h3>
            <div className="fc-new-tiles">{theirs.map((t, i) => tile(`${t.project} ${i}`, t.line, t.project))}</div>
          </>
        )}
      </div>
    </Dialog>
  );
}

/** One that is open, changed by saying what should be different. */
export function ChangeIt({ identity, folder, line, onChange }: { identity: Identity; folder: string; line: FactoryLine; /** False when it was changed by hand meanwhile, and this one wasn't taken. */ onChange: (l: FactoryLine, was: FactoryLine) => boolean }) {
  const [say, setSay] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const here = useRef(true);
  useEffect(() => ((here.current = true), () => void (here.current = false)), []);
  const go = async () => {
    if (!say.trim() || busy) return;
    setBusy(true);
    setErr("");
    try {
      const made = await draft(identity, folder, say.trim(), line);
      if (!here.current) return;
      if (onChange(made, line)) setSay("");
      else setErr("You changed it meanwhile, so this wasn't used. Press again.");
    } catch (e) {
      if (here.current) setErr((e as Error).message);
    }
    if (here.current) setBusy(false);
  };
  return (
    <section className="fc-new-change">
      <TextArea aria-label="What should be different?" placeholder="Say what should be different" minRows={2} maxRows={8} maxLength={4000} readOnly={busy} value={say} onChange={(e) => (setSay(e.target.value), setErr(""))} onSubmitShortcut={() => void go()} />
      {err && <p role="alert">{err}</p>}
      {!!say.trim() && <Button size="sm" variant="secondary" loading={busy} onClick={() => void go()}>Change it</Button>}
    </section>
  );
}
