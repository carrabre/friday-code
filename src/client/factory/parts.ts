import type { FactoryView } from "../../factory-model.js";
import type { Identity } from "../storage.js";

export interface Landing { item?: string; add?: boolean }

/** What each tab of the Factory is given by its page (FactoryPage.tsx). */
export interface TabProps {
  identity: Identity;
  view: FactoryView;
  /** Read it again: after a change the server answered, or one it refused. */
  reload: () => Promise<void>;
  /** Shown at once, before the server answers; `reload` puts it right if it refuses. */
  patch: (next: (v: FactoryView) => FactoryView) => void;
  /** A thread, by its id. */
  onOpen: (sid: string) => void;
  /** Where the tab's own buttons go, at the right of the page's top row (createPortal). */
  actions: HTMLElement | null;
  /** Something is typed and not saved: moving to another tab or project asks first. */
  onDirty: (dirty: boolean) => void;
  /** To another tab, asking first when something isn't saved; under Work, to one piece of it or to adding one. */
  go: (tab: FactoryTab, to?: Landing) => void;
  /** What this tab was opened for, when another one led to it. */
  landing?: Landing;
}

export const FACTORY_TABS = [
  { value: "line", label: "Steps" },
  { value: "work", label: "Work" },
  { value: "limits", label: "Rules" },
  { value: "learning", label: "Learned" },
] as const;
export type FactoryTab = (typeof FACTORY_TABS)[number]["value"];
export const isFactoryTab = (v: unknown): v is FactoryTab => FACTORY_TABS.some((t) => t.value === v);
