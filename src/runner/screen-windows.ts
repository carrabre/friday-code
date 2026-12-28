import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { goneWords, outside, placesIn, windowOf, type Bounds, type Desk, type Place, type PlaceOption, type Win } from "../screen-place.js";

/** The windows on this Mac, for an agent held to one of them (screen-place.ts): read, brought to the front, and what was picked for whom. */

/** What the windows are and which app has the keyboard. Metadata only: no picture is taken, and macOS asks for nothing. */
const LIST = `ObjC.import('AppKit'); ObjC.import('CoreGraphics');
const all = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(17, 0))) || [];
JSON.stringify({ front: $.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier, wins: all.filter((w) => Number(w.kCGWindowAlpha) > 0).map((w) => ({ id: w.kCGWindowNumber, pid: w.kCGWindowOwnerPID, app: w.kCGWindowOwnerName || '', title: w.kCGWindowName || '', layer: w.kCGWindowLayer, bounds: { x: +w.kCGWindowBounds.X, y: +w.kCGWindowBounds.Y, width: +w.kCGWindowBounds.Width, height: +w.kCGWindowBounds.Height } })) })`;
const FRONT = "ObjC.import('AppKit'); function run(a) { const r = $.NSRunningApplication.runningApplicationWithProcessIdentifier(Number(a[0])); r.activateWithOptions(2); return ObjC.unwrap(r.bundleURL.path); }";

const jxa = (script: string, ...args: string[]) =>
  new Promise<string>((resolve, reject) => execFile("osascript", ["-l", "JavaScript", "-e", script, ...args], { timeout: 8000, maxBuffer: 8 * 1024 * 1024 }, (e, out) => (e ? reject(e) : resolve(out.trim()))));
const fake = () => process.env.FRIDAY_COMPUTER_FAKE || "";

/** Whether one app or window can be picked here. */
export const canPlace = () => process.platform === "darwin" || !!fake();
export async function readDesk(): Promise<Desk> {
  return JSON.parse(fake() ? await readFile(`${fake()}.windows`, "utf8") : await jxa(LIST)) as Desk;
}
/** Friday's own windows, never offered and never in the way (its bar lets an agent's clicks through). */
const OWN = [process.pid, process.ppid];

let offered = new Map<string, { place: Place; option: PlaceOption }>();
export async function listPlaces(): Promise<{ can: boolean; places: PlaceOption[] }> {
  if (!canPlace()) return { can: false, places: [] };
  try {
    offered = placesIn((await readDesk()).wins, OWN);
  } catch {
    return { can: false, places: [] };
  }
  return { can: true, places: [...offered.values()].map((o) => o.option) };
}

/** Picked on a lane's card, until its yes takes it. */
const picked = new Map<string, Place>();
/** Pick by the id it was offered as; none is everything. False for one that is no longer known: nothing is picked, and nothing allowed. */
export function pickPlace(key: string, id: string | null): boolean {
  picked.delete(key);
  if (!id) return true;
  const o = offered.get(id);
  if (o) picked.set(key, o.place);
  return !!o;
}
export function takePlace(key: string): Place | null {
  const p = picked.get(key) ?? null;
  picked.delete(key);
  return p;
}

export async function placeWindow(place: Place): Promise<Win | { error: string }> {
  const desk = await readDesk().catch(() => null);
  if (!desk) return { error: "Friday couldn't read which windows are open, so nothing was seen or done." };
  return windowOf(place, desk.wins) ?? { error: goneWords(place) };
}

/** Just before the steps are done: the place's app is brought to the front for keys, and anything outside it is refused with why. */
export async function heldTo(place: Place, ops: readonly { t: string }[], seen: Bounds | null): Promise<string | null> {
  try {
    let desk = await readDesk();
    const win = windowOf(place, desk.wins);
    if (win && desk.front !== win.pid && !fake() && ops.some((o) => o.t === "key" || o.t === "text" || o.t === "move")) {
      await jxa(FRONT, String(win.pid));
      for (let i = 0; i < 5 && desk.front !== win.pid; i++) {
        await new Promise((r) => setTimeout(r, 120));
        desk = await readDesk();
      }
    }
    return outside(place, ops, desk, seen, OWN);
  } catch {
    return "Friday couldn't read which windows are open, so nothing was done.";
  }
}
