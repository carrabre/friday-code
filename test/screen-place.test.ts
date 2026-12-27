// One app or window instead of the whole screen (src/screen-place.ts, runner/screen-windows.ts): what is offered, what is refused, and
// the whole way through on a stand-in screen (FRIDAY_COMPUTER_FAKE). No window of this computer is read or touched.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { goneWords, outside, placesIn, windowOf, type Desk, type Place, type Win } from "../src/screen-place.js";
import { callHost, type HostContext } from "../src/runner/local-api.js";
import { act, setIdleSource } from "../src/runner/computer.js";
import { listPlaces, pickPlace, takePlace } from "../src/runner/screen-windows.js";

const win = (id: number, pid: number, app: string, title: string, x: number, y: number, width: number, height: number, layer = 0): Win => ({ id, pid, app, title, layer, bounds: { x, y, width, height } });
// Front to back: Notes over a corner of the second Safari window, which is on a display to the left.
const NOTES = win(1, 10, "Notes", "Groceries", 100, 100, 400, 300);
const SAFARI = win(2, 20, "Safari", "Docs", 0, 0, 1000, 800);
const SAFARI2 = win(3, 20, "Safari", "Bank", -1900, 0, 1200, 900);
const DOCK = win(9, 5, "Dock", "", -1920, 0, 4000, 1200, 20);
const desk: Desk = { front: 10, wins: [DOCK, NOTES, SAFARI, SAFARI2] };
const safari: Place = { kind: "app", app: "Safari", pid: 20 };
const bank: Place = { kind: "window", app: "Safari", pid: 20, id: 3, title: "Bank" };
const move = (x: number, y: number) => ({ t: "move", x, y });
const key = (k: string, ...mods: string[]) => ({ t: "key", key: k, mods });

test("what the card offers: the Simulator, each app, each window of an app with several, never Friday or the Dock", () => {
  const all = [...placesIn([...desk.wins, win(4, 77, "Friday", "Friday", 0, 0, 900, 700)], [77]).values()].map((o) => o.option);
  assert.deepEqual(all, [{ id: "simulator", label: "iOS Simulator" }, { id: "app:10", label: "Notes" }, { id: "app:20", label: "Safari" }, { id: "win:2", label: "Docs", detail: "Safari" }, { id: "win:3", label: "Bank", detail: "Safari" }]);
});

test("a click goes only where the picture was, on any display, and not on a window lying over it", () => {
  assert.equal(outside(safari, [move(900, 700), { t: "click" }], desk, SAFARI.bounds), null);
  assert.match(outside(safari, [move(200, 200)], desk, SAFARI.bounds)!, /only Safari, and a window of Notes is over it/);
  assert.match(outside(safari, [move(1200, 50)], desk, SAFARI.bounds)!, /outside it/);
  assert.match(outside(safari, [move(900, 700), { t: "down" }, move(1200, 50), { t: "up" }], desk, SAFARI.bounds)!, /outside it/, "a drag's end too");
  assert.equal(outside(bank, [move(-1000, 400)], desk, SAFARI2.bounds), null, "left of the main display");
  assert.match(outside(bank, [move(900, 700)], desk, SAFARI2.bounds)!, /outside it/, "another window of the same app");
  assert.match(outside(safari, [move(900, 700)], desk, NOTES.bounds)!, /moved or changed/);
  assert.match(outside(safari, [move(900, 700)], desk, null)!, /Take another/);
});

test("keys go only to it, and none that leave it", () => {
  const front = { ...desk, front: 20 };
  assert.match(outside(safari, [{ t: "text" }], desk, null)!, /doesn't have the keyboard/);
  assert.equal(outside(safari, [{ t: "text" }], front, null), null);
  assert.equal(outside(safari, [key("t", "cmd")], front, null), null);
  for (const k of [key("tab", "cmd"), key("space", "cmd"), key("4", "cmd", "shift"), key("left", "ctrl"), key("q", "cmd", "ctrl")]) assert.match(outside(safari, [k], front, null)!, /Those keys leave it/, JSON.stringify(k));
  assert.match(outside(bank, [{ t: "text" }], front, null)!, /another window of Safari is in front/);
});

test("its open menu is part of it; gone, nothing is done, and the Simulator says how to open it", () => {
  const menu = win(8, 20, "Safari", "", 850, 650, 200, 300, 101);
  assert.equal(windowOf(safari, [menu, ...desk.wins])!.id, 8);
  assert.equal(windowOf({ kind: "app", app: "Safari", pid: 21 }, desk.wins), null, "another app since given its number, or another copy");
  assert.equal(outside(bank, [move(0, 0)], { front: 20, wins: [NOTES] }, SAFARI2.bounds), goneWords(bank));
  assert.match(goneWords({ kind: "simulator" }), /open -a Simulator/);
});

test("the whole way: picked for one lane, taken once; its picture is that window's, and what is outside never reaches the mouse", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "friday-place-"));
  const file = path.join(dir, "steps");
  await mkdir(dir, { recursive: true });
  process.env.FRIDAY_COMPUTER_FAKE = file;
  setIdleSource(async () => null);
  t.after(async () => {
    delete process.env.FRIDAY_COMPUTER_FAKE;
    setIdleSource(null);
    await rm(dir, { recursive: true, force: true });
  });
  const windows = (d: Desk) => writeFile(`${file}.windows`, JSON.stringify(d));
  await windows(desk);
  assert.equal((await listPlaces()).can, true);
  assert.equal(pickPlace("s|main", "win:404"), false, "not one it offered");
  assert.equal(pickPlace("s|main", "app:10"), true);
  assert.equal(takePlace("s|other"), null);
  const place = takePlace("s|main")!;
  assert.deepEqual([place, takePlace("s|main")], [{ kind: "app", app: "Notes", pid: 10 }, null]);

  const who = { lane: "s|main", name: "Claude", place };
  const shot = await act({ action: "screenshot" }, null, undefined, who);
  assert.deepEqual(shot.screen!.bounds, NOTES.bounds);
  const ok = await act({ action: "click", x: 10, y: 10 }, shot.screen, undefined, who);
  assert.ok(!ok.answer.isError, ok.answer.output);
  assert.match(await readFile(file, "utf8"), /"x":110,"y":110/);
  const before = await readFile(file, "utf8");
  await windows({ front: 20, wins: [SAFARI, NOTES] });
  const covered = await act({ action: "click", x: 10, y: 10 }, ok.screen, undefined, who);
  assert.match(covered.answer.output!, /Safari is over it/);
  assert.match((await act({ action: "type", text: "hi" }, ok.screen, undefined, who)).answer.output!, /doesn't have the keyboard/);
  await windows({ front: 20, wins: [SAFARI] });
  const gone = await act({ action: "screenshot" }, ok.screen, undefined, who);
  assert.ok(gone.answer.isError && !gone.answer.content, "no picture of anything else");
  assert.equal(await readFile(file, "utf8"), before, "nothing more was done");
});

test("the card is offered places wherever the windows can be read, and none where they can't (a stand-in screen with no windows written)", async (t) => {
  const fake = path.join(await mkdtemp(path.join(tmpdir(), "friday-places-")), "steps");
  const was = process.env.FRIDAY_COMPUTER_FAKE;
  process.env.FRIDAY_COMPUTER_FAKE = fake;
  t.after(async () => (was === undefined ? delete process.env.FRIDAY_COMPUTER_FAKE : (process.env.FRIDAY_COMPUTER_FAKE = was), await rm(path.dirname(fake), { recursive: true, force: true })));
  const ctx = { runners: new Map([["s1|main", {}]]) } as unknown as HostContext;
  const ask = (sid = "s1") => callHost("computerUse.places", { sid, lane: "main" }, ctx) as Promise<{ can: boolean; places: { label: string }[] }>;
  assert.deepEqual(await ask(), { can: false, places: [] });
  await writeFile(`${fake}.windows`, JSON.stringify({ front: 1, wins: [{ id: 1, pid: 999_999, app: "Notes", title: "", layer: 0, bounds: { x: 0, y: 0, width: 400, height: 300 } }] }));
  const r = await ask();
  assert.ok(r.can && r.places.some((p) => p.label === "Notes"), JSON.stringify(r));
  assert.equal((await ask("another")).can, false, "not a session of this computer's");
});
