import { useCallback, useEffect, useRef, useState } from "react";
import { SegmentedControl } from "@/components/affect";
import type { FactoryProject, FactoryView } from "../../factory-model.js";
import { api } from "../api.js";
import { pollWhileShown } from "../app-push.js";
import { Icon } from "../icons.js";
import { holdLeave } from "../leave-guard.js";
import { ProjectPicker } from "../start-pickers.js";
import type { Identity } from "../storage.js";
import { loadRecentFolders } from "../storage.js";
import { useConfirm } from "../ui.js";
import { AllProjects } from "./AllProjects.js";
import { LearningTab } from "./Learning.js";
import { LimitsTab } from "./Limits.js";
import { LineTab } from "./Line.js";
import { FACTORY_TABS, isFactoryTab, type FactoryTab, type Landing, type TabProps } from "./parts.js";
import { Start } from "./Start.js";
import { WorkTab } from "./Work.js";
import "./factory.css";

/**
 * The Factory (spec 36; Arun, 2026-12-25): where it never ran, what it is and one Start (Start.tsx). After that work comes in, goes through a line the person built, proves itself, and is merged by the
 * person or, where they let it, by Friday. All projects at once (AllProjects.tsx), or one at a time in four tabs, the map of it all first: Line, Work, Limits, Learning. The project and the tab
 * are in the address, so a reload lands on both.
 */
const AT = "friday.factory.folder", ALL = "friday.factory.all";
const fromUrl = () => new URLSearchParams(location.search);
const TABS = { work: WorkTab, line: LineTab, limits: LimitsTab, learning: LearningTab } satisfies Record<FactoryTab, (p: TabProps) => unknown>;

export function FactoryPage({ identity, recents, onOpen }: { identity: Identity; recents: Parameters<typeof ProjectPicker>[0]["recents"]; onOpen: (sid: string) => void }) {
  const [folder, setFolder] = useState(() => fromUrl().get("folder") || localStorage.getItem(AT) || loadRecentFolders()[0] || "");
  /** Every project at once, instead of the one. */
  const [all, setAll] = useState(() => fromUrl().get("all") === "1" || (!fromUrl().get("folder") && localStorage.getItem(ALL) === "1"));
  const [tab, setTab] = useState<FactoryTab>(() => ((t) => (isFactoryTab(t) ? t : "line"))(fromUrl().get("tab")));
  const [view, setView] = useState<FactoryView | null>(null);
  const [err, setErr] = useState("");
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const [picking, setPicking] = useState(false);
  /** The button a project is added from, among all of them. */
  const [adding, setAdding] = useState<HTMLElement | null>(null);
  /** The project whose tabs were asked for before anything was started in it. */
  const [mine, setMine] = useState("");
  const [landing, setLanding] = useState<Landing>();
  const [confirm, confirmBox] = useConfirm();
  const trigger = useRef<HTMLButtonElement>(null);
  /** Something isn't saved: every way off the page asks first (leave-guard.ts), and this is what lets go of it. */
  const holding = useRef<(() => void) | null>(null);
  const hold = useCallback((d: boolean) => {
    if (d) return void (holding.current ??= holdLeave((go) => leaving.current(go)));
    holding.current?.();
    holding.current = null;
  }, []);
  /** One asked for the last project, or before a change, may land late and is let go; so is one a later read was quicker than. */
  const asked = useRef(0), landed = useRef(0);

  // The first time here with nothing remembered: the project whose factory is already set up.
  useEffect(() => {
    if (folder || all) return;
    void api<{ projects: FactoryProject[] }>(identity, "/api/factory/projects").then((r) => ((set) => (set.length > 1 ? setAll(true) : r.projects[0] && setFolder((f) => f || (set[0] ?? r.projects[0]!).folder)))(r.projects.filter((p) => p.setUp)), () => {});
  }, [identity, folder, all]);

  /** The project on the page: a tab of the last one may still be waiting for an answer, which is nothing to this one. */
  const now = useRef(folder);
  now.current = folder;
  const reload = useCallback(async () => {
    if (!folder || now.current !== folder) return;
    const n = ++asked.current;
    try {
      const v = await api<FactoryView>(identity, `/api/factory?folder=${encodeURIComponent(folder)}`);
      if (n > landed.current) ((landed.current = n), setView(v), setErr(""));
    } catch (e) {
      if (n > landed.current) setErr((e as Error).message);
    }
  }, [identity, folder]);
  const patch = useCallback((next: (v: FactoryView) => FactoryView) => {
    if (now.current !== folder) return;
    landed.current = asked.current;
    setView((v) => v && next(v));
  }, [folder]);
  useEffect(() => {
    localStorage.setItem(ALL, all ? "1" : "");
    if (!folder || all) return;
    localStorage.setItem(AT, folder);
    return pollWhileShown(() => void reload(), { every: 5_000, on: ["factory"] });
  }, [folder, reload, all]);
  useEffect(() => {
    const u = new URL(location.href);
    if (u.searchParams.get("view") !== "factory") return;
    if (all) (u.searchParams.set("all", "1"), u.searchParams.delete("folder"), u.searchParams.delete("tab"));
    else (u.searchParams.delete("all"), folder && u.searchParams.set("folder", folder), u.searchParams.set("tab", tab));
    history.replaceState(history.state, "", u);
  }, [folder, tab, all]);

  /** Go somewhere else on the page; with something not saved, after asking. */
  const leave = (go: () => void) => {
    const then = () => (hold(false), go());
    if (!holding.current) return then();
    // The tabs change as the mouse goes down: asked at once, the rest of that same press would count as one outside and close it.
    setTimeout(() => confirm({ title: "Leave without saving?", body: "Your changes to this page aren't saved yet.", action: "Leave", danger: true, onConfirm: then }));
  };
  const leaving = useRef(leave);
  leaving.current = leave;
  /** Which project and tab is on the page: one that has gone, still waiting for an answer, has no say here. */
  const shown = useRef("");
  const at = all ? "all" : `${folder} ${tab}`;
  shown.current = at;
  const onDirty = useCallback((d: boolean) => void (shown.current === at && hold(d)), [at, hold]);
  /** To a thread is off this page too. */
  const open = useCallback((sid: string) => void (shown.current === at && leaving.current(() => onOpen(sid))), [at, onOpen]);
  useEffect(() => () => hold(false), [hold]);

  const go = useCallback((to: FactoryTab, l?: Landing) => void (shown.current === at && leaving.current(() => (setLanding(l), setTab(to)))), [at]);

  /** To one project, wherever this was: read anew unless it is the one that was there. */
  const enter = (f: string, to?: FactoryTab, l?: Landing) =>
    leave(() => {
      if (f !== folder) ((landed.current = asked.current), setView(null), setErr(""), setFolder(f));
      setLanding(l);
      if (to) setTab(to);
      setAll(false);
    });
  const enterRef = useRef(enter);
  enterRef.current = enter;
  const toProject = useCallback((f: string, to: FactoryTab, l?: Landing) => enterRef.current(f, to, l), []);
  const add = useCallback((from: HTMLElement) => (setAdding(from), setPicking(true)), []);

  const Tab = TABS[tab];
  /** Set up from another window while something is typed here: the first page stays until that is sent or let go. */
  const kept = useRef("");
  const first = !!view && mine !== folder && (!view.setUp || (kept.current === folder && !!holding.current));
  kept.current = first ? folder : "";
  const name = view?.name || folder.split(/[\\/]/).filter(Boolean).at(-1) || "Pick a project";
  return (
    <div className="page conns-page fc-page">
      <header className="fc-top">
        <h1>Factory</h1>
        <div className="fc-where">
        <button type="button" className="fc-all" aria-current={all ? "page" : undefined} onClick={() => all || leave(() => setAll(true))}>
          <Icon name="grid" size={14} />
          <span>All projects</span>
        </button>
        {!all && (
        <button ref={trigger} type="button" className="fc-project" aria-haspopup="dialog" aria-expanded={picking} onClick={() => setPicking((x) => !x)}>
          <Icon name="folder" size={14} />
          <span>{name}</span>
          <Icon name="chevronDown" size={13} />
        </button>
        )}
        </div>
        {picking && <ProjectPicker identity={identity} trigger={all ? adding : trigger.current} current={null} recents={recents} onPick={(f) => f && f !== "none" && (all || f.path !== folder) && enter(f.path)} onClose={() => setPicking(false)} />}
        <div className="fc-tabs">
          {!all && view && !first && <SegmentedControl variant="tray" kind="tabs" aria-label="Factory" value={tab} options={FACTORY_TABS.map((t) => ({ ...t, controls: "fc-panel" }))} onChange={(t) => t !== tab && leave(() => (setLanding(undefined), setTab(t as FactoryTab)))} />}
        </div>
        <div className="fc-actions" ref={setActions} />
      </header>
      {!all && view && err && <p className="fc-stale" role="status">Friday can't read the Factory right now, so this may be out of date.</p>}
      <div id="fc-panel" role={first || all ? undefined : "tabpanel"} aria-label={first || all ? undefined : FACTORY_TABS.find((t) => t.value === tab)!.label} className="fc-panel">
        {all ? (
          <AllProjects identity={identity} actions={actions} onProject={toProject} onAdd={add} />
        ) : first ? (
          <Start key={folder} identity={identity} view={view} reload={reload} patch={patch} onDirty={onDirty} onMine={() => leave(() => (setMine(folder), setLanding(undefined), setTab("line")))} />
        ) : view ? (
          <Tab key={`${folder} ${tab}`} identity={identity} view={view} reload={reload} patch={patch} onOpen={open} actions={actions} onDirty={onDirty} go={go} landing={landing} />
        ) : err ? (
          <p className="fc-say" role="alert">{err}</p>
        ) : folder ? null : (
          <p className="fc-say">Pick a project to set up its line.</p>
        )}
      </div>
      {confirmBox}
    </div>
  );
}
