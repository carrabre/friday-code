import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button, EmptyState, Spinner } from "@/components/affect";
import type { FactoryItem, FactoryProject } from "../../factory-model.js";
import { api } from "../api.js";
import { pollWhileShown } from "../app-push.js";
import { AgentTaskCard } from "../components/affect-pro/agent-task-card.js";
import { Icon } from "../icons.js";
import type { Identity } from "../storage.js";
import type { FactoryTab, Landing } from "./parts.js";
import { LineIcon, lineOf, partsLine, partsOf, stateOf } from "./Work.js";
import "./all-projects.css";

/**
 * Every project the Factory works in, at once (Arun, 2026-12-26: "add multi project view too"): what is ready for the person and what
 * Friday is on, wherever it is, then each project with how it stands and its own Start and Pause. Pressing anything opens it in its project.
 */
interface Shown { p: FactoryProject; i: FactoryItem; line: string; state: FactoryItem["state"] }

/** Something big is one card here too, as it is under Work. */
const shownOf = (p: FactoryProject): Shown[] =>
  p.items.filter((i) => !i.of || !p.items.some((x) => x.id === i.of)).map((i) => {
    const parts = i.needs?.kind === "plan" ? [] : partsOf(i, p.items);
    return { p, i, state: stateOf(i, parts), line: parts.length && i.state !== "needs" ? partsLine(parts) : lineOf(i) };
  });
const standing = (p: FactoryProject, items: Shown[]): string => (!p.on ? "Paused" : p.held ? p.held : items.some((x) => x.state === "working") ? "Working" : p.queued ? "Starting the next one" : "Looking for work");

export function AllProjects({ identity, actions, onProject, onAdd }: { identity: Identity; actions: HTMLElement | null; onProject: (folder: string, tab: FactoryTab, to?: Landing) => void; /** Opens the list of projects from this button. */ onAdd: (from: HTMLElement) => void }) {
  const [list, setList] = useState<FactoryProject[] | null>(null);
  const [err, setErr] = useState("");
  /** Pressed and not answered yet: what each was asked to be. */
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [refused, setRefused] = useState<Record<string, string>>({});
  /** Reads may take longer than the time between them: one counts unless a later one is already shown. */
  const asked = useRef(0), landed = useRef(0);
  const reload = useCallback(async () => {
    const n = ++asked.current;
    try {
      const r = await api<{ projects: FactoryProject[] }>(identity, "/api/factory/projects");
      if (n > landed.current) ((landed.current = n), setList(r.projects), setErr(""));
    } catch (e) {
      if (n > landed.current) setErr((e as Error).message);
    }
  }, [identity]);
  useEffect(() => pollWhileShown(() => void reload(), { every: 5_000, on: ["factory"] }), [reload]);

  const run = async (which: FactoryProject[], on: boolean) => {
    const of = which.filter((p) => !(p.folder in busy));
    const mark = Object.fromEntries(of.map((p) => [p.folder, on]));
    setBusy((b) => ({ ...b, ...mark }));
    setRefused((r) => Object.fromEntries(Object.entries(r).filter(([f]) => !(f in mark))));
    await Promise.all(of.map((p) => api(identity, "/api/factory/run", { method: "POST", body: JSON.stringify({ folder: p.folder, on }) }).catch((e: Error) => setRefused((r) => ({ ...r, [p.folder]: e.message })))));
    await reload();
    setBusy((b) => Object.fromEntries(Object.entries(b).filter(([f]) => !(f in mark))));
  };

  if (!list) return err ? <p className="fc-say" role="alert">{err}</p> : null;
  const rows = list.filter((p) => p.setUp).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  const shown = new Map(rows.map((p) => [p.folder, shownOf(p)]));
  const every = [...shown.values()].flat();
  const groups = [
    { name: "Ready for you", list: every.filter((x) => x.state === "needs"), tone: "amber" as const },
    { name: "Friday is on it", list: every.filter((x) => x.state === "working"), tone: "blue" as const },
  ].filter((g) => g.list.length);
  const on = rows.filter((p) => p.on);
  const add = (variant: "primary" | "secondary") => <Button size="md" variant={variant} icon={<Icon name="plus" size={14} />} aria-haspopup="dialog" onClick={(e) => onAdd(e.currentTarget)}>Add project</Button>;
  return (
    <div className="fc-every">
      {actions && rows.length > 0 && createPortal(
        <>
          {rows.length > 1 && <Button size="md" variant="secondary" loading={Object.keys(busy).length > 1} onClick={() => void run(on.length ? on : rows, !on.length)}>{on.length ? "Pause all" : "Start all"}</Button>}
          {add("primary")}
        </>,
        actions,
      )}
      {err && <p className="fc-every-stale" role="status">Friday can't read the Factory right now, so this may be out of date.</p>}
      {!rows.length ? (
        <EmptyState bare icon={<Icon name="factory" size={18} />} title="No projects yet" text="Add one, and Friday finds work in it, does it and checks it." action={add("primary")} />
      ) : (
        <>
          {groups.map((g) => (
            <section key={g.name} aria-label={g.name}>
              <h2>{g.name}</h2>
              <div className="fc-every-grid">
                {g.list.map(({ p, i, line }) => (
                  <AgentTaskCard key={`${p.folder} ${i.id}`} title={i.title} line={`${p.name}: ${line}`} icon={g.tone === "amber" ? <Icon name="user" size={14} /> : <LineIcon icon={p.icons[i.lineId]} />} tone={g.tone} open={false} trailing={g.tone === "blue" && !i.waits ? <Spinner size={13} /> : undefined} onOpenChange={() => onProject(p.folder, "work", { item: i.id })} />
                ))}
              </div>
            </section>
          ))}
          <section aria-label="Projects">
            <h2>Projects</h2>
            <div className="fc-every-grid">
              {rows.map((p) => {
                const items = shown.get(p.folder)!;
                const facts = [p.needs && `${p.needs} ready for you`, p.working && `${p.working} working`, p.queued && `${p.queued} next`, p.done && `${p.done} done this week`].filter(Boolean).join(", ");
                return (
                  <article key={p.folder} className="fc-every-one" data-on={(p.on && !p.held) || undefined} aria-label={p.name}>
                    <button type="button" aria-label={`Open ${p.name}`} title={p.folder} onClick={() => onProject(p.folder, "line")} />
                    <span className="fc-every-text">
                      <b>{p.name}</b>
                      <small title={standing(p, items)}>{standing(p, items)}</small>
                    </span>
                    <Button size="sm" variant="secondary" loading={p.folder in busy} aria-label={`${p.on ? "Pause" : "Start"} ${p.name}`} onClick={() => void run([p], !p.on)}>{p.on ? "Pause" : "Start"}</Button>
                    <p>{facts || "Nothing yet this week"}</p>
                    {refused[p.folder] && <p role="alert">{refused[p.folder]}</p>}
                  </article>
                );
              })}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
