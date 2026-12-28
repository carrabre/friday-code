/**
 * Where on this computer an agent may look, click and type (asked for 2026-12-24: one app or window rather than everything): what a
 * person picks on the card that asks, and the rules it comes to. Only the rules are here; reading the windows is runner/screen-windows.ts.
 * macOS for now: Windows and Linux offer everything or nothing.
 */

/** The card's words for using the computer (runner.ts computerAsk), which the card knows itself by. */
export const COMPUTER_ITEM = "Use this computer: see the screen, move the mouse and type";

/** One app (whichever of its windows is in front), one window of one, or the iOS Simulator, open yet or not. None is everything. */
export type Place = { kind: "app"; app: string; pid: number } | { kind: "window"; app: string; pid: number; id: number; title: string } | { kind: "simulator" };
/** As the card offers it: `id` names it back to the computer that listed it. */
export interface PlaceOption {
  id: string;
  label: string;
  /** A window's app, under its title. */
  detail?: string;
}
export const placeName = (p: Place): string => (p.kind === "simulator" ? "the iOS Simulator" : p.kind === "app" ? p.app : `the window “${p.title}” of ${p.app}`);

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}
/** A window on the screen, as macOS lists them: front to back. */
export interface Win {
  id: number;
  pid: number;
  app: string;
  title: string;
  /** 0 is an ordinary window; an open menu is 101. */
  layer: number;
  bounds: Bounds;
}
export interface Desk {
  wins: Win[];
  /** The app with the keyboard. */
  front: number;
}
const MENU = 101;
const inside = (b: Bounds, p: { x: number; y: number }) => p.x >= b.x && p.y >= b.y && p.x < b.x + b.width && p.y < b.y + b.height;
export const sameBounds = (a: Bounds, b: Bounds) => (["x", "y", "width", "height"] as const).every((k) => Math.abs(a[k] - b[k]) <= 1);

/** What a person can pick: the Simulator, each app with a window, and each window of an app with several. Never Friday (`not`): its own settings. */
export function placesIn(wins: readonly Win[], not: readonly number[] = []): Map<string, { place: Place; option: PlaceOption }> {
  const out = new Map<string, { place: Place; option: PlaceOption }>();
  const add = (id: string, place: Place, label: string, detail?: string) => void out.set(id, { place, option: { id, label, ...(detail ? { detail } : {}) } });
  add("simulator", { kind: "simulator" }, "iOS Simulator");
  const real = wins.filter((w) => w.layer === 0 && w.app && w.app !== "Simulator" && !not.includes(w.pid) && w.bounds.width >= 80 && w.bounds.height >= 60);
  const apps = [...new Set(real.map((w) => w.pid))].map((pid) => real.filter((w) => w.pid === pid)).sort((a, b) => a[0]!.app.localeCompare(b[0]!.app));
  for (const own of apps) {
    const { app, pid } = own[0]!;
    add(`app:${pid}`, { kind: "app", app, pid }, app);
    if (own.length > 1) for (const w of own) if (w.title) add(`win:${w.id}`, { kind: "window", app, pid, id: w.id, title: w.title }, w.title.slice(0, 80), app);
  }
  return out;
}

/** The place's window now: a menu of its app while one is open, else the window picked, or the app's front one. */
export function windowOf(place: Place, wins: readonly Win[]): Win | null {
  const mine = wins.filter((w) => (place.kind === "simulator" ? w.app === "Simulator" : w.pid === place.pid && w.app === place.app));
  const win = place.kind === "window" ? mine.find((w) => w.id === place.id) : mine.find((w) => w.layer === 0 && w.bounds.width >= 80 && w.bounds.height >= 60);
  return win ? (mine.find((w) => w.layer === MENU) ?? win) : null;
}
export const goneWords = (p: Place): string =>
  p.kind === "simulator" ? "The person let you use only the iOS Simulator, and it has no window open. Open it (open -a Simulator) and try again." : `The person let you use only ${placeName(p)}, and it isn't on the screen now. Tell them, if you still need it.`;

/** Keys macOS takes for itself, whichever app has the keyboard: they leave it, or picture the whole screen. */
function leaves(key: string, mods: readonly string[]): boolean {
  const cmd = mods.includes("cmd");
  const ctrl = mods.includes("ctrl");
  if (cmd && /^(tab|space)$/.test(key)) return true;
  if (cmd && mods.includes("shift") && /^[3-6]$/.test(key)) return true;
  if (cmd && mods.includes("alt") && /^(escape|space|d)$/.test(key)) return true;
  if (cmd && ctrl && /^(q|space|f|d)$/.test(key)) return true;
  return ctrl && /^(up|down|left|right|space|[0-9]|f[1-9])$/.test(key);
}

type Step = { t: string; x?: number; y?: number; key?: string; mods?: readonly string[] };
/**
 * Why these steps may not be done in this place, for the agent; null when they may. Each point has to be in its window as it is now,
 * with no other app's window over it there; keys need its app to have the keyboard. `seen`: where the agent's screenshot was.
 */
export function outside(place: Place, ops: readonly Step[], desk: Desk, seen: Bounds | null, not: readonly number[] = []): string | null {
  const win = windowOf(place, desk.wins);
  if (!win) return goneWords(place);
  const only = `The person let you use only ${placeName(place)}`;
  const points = ops.filter((o): o is Step & { x: number; y: number } => o.t === "move" && typeof o.x === "number" && typeof o.y === "number");
  if (points.length && (!seen || !sameBounds(seen, win.bounds))) return "Nothing was done: its window has moved or changed since your last screenshot. Take another, and give your points in that.";
  for (const p of points) {
    if (!inside(win.bounds, p)) return `${only}. That point is outside it, so nothing was done.`;
    // Drawn over everything and as big as a screen, it is a see-through layer (the Dock's, a pointer's), not a window to click.
    const top = desk.wins.find((w) => w.layer >= 0 && w.layer <= MENU && !not.includes(w.pid) && inside(w.bounds, p) && !(w.layer > 0 && w.layer < MENU && w.bounds.width >= 1000 && w.bounds.height >= 600));
    if (top && top.id !== win.id && !(place.kind !== "window" && top.pid === win.pid)) return `${only}, and ${top.app === win.app ? "another of its windows" : `a window of ${top.app}`} is over it there, so nothing was done.`;
  }
  const keys = ops.filter((o) => o.t === "key" || o.t === "text");
  if (!keys.length) return null;
  if (keys.some((o) => o.t === "key" && leaves(o.key ?? "", o.mods ?? []))) return `${only}. Those keys leave it, so they weren't pressed.`;
  if (desk.front !== win.pid) return `${only}, and it doesn't have the keyboard now, so nothing was typed. Click in it first.`;
  if (place.kind === "window" && desk.wins.find((w) => w.pid === win.pid && (w.layer === 0 || w.layer === MENU))?.id !== win.id) return `${only}, and another window of ${place.app} is in front, so nothing was typed. Click in yours first.`;
  return null;
}
