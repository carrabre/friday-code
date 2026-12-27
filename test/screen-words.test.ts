// What Settings says the screen switch and the folders cover (src/client/ComputerUse.tsx): what off can't stop is said, the Mac's own
// setting only on a Mac, and the tools whose old versions can't be checked in Full access are named, as docs/screen-access.md has them.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import "./fake-dom.js";
const { FOLDERS_HELP, lockCopy, screenHelp } = await import("../src/client/ComputerUse.js");

test("the switch's help claims no more than it does", async () => {
  const mac = screenHelp("macOS");
  const win = screenHelp("Windows");
  for (const h of [mac, win]) {
    assert.match(h, /the usual commands .* are stopped/);
    assert.match(h, /a check, not a lock: .* can still get past it/);
    assert.ok(!/\u2014|only in the folders/.test(h));
  }
  assert.match(mac, /Lock the screen/);
  assert.ok(!/Lock the screen|Simulator/.test(win), "named only where it is offered");
  assert.match(screenHelp("Linux", true), /Lock the screen/);
  const docs = await readFile(new URL("../docs/screen-access.md", import.meta.url), "utf8");
  for (const tool of ["Cursor", "Amp", "OpenCode", "Kilo", "Muse", "Goose", "Aider", "Crush"]) assert.ok(mac.includes(tool) && docs.includes(tool), tool);
  assert.match(FOLDERS_HELP, /can read and change anything your account can/);
});

test("the lock's words are this system's own: what it does there, and what it costs", async () => {
  const [mac, win, linux] = ["macOS", "Windows", "Linux"].map(lockCopy) as [ReturnType<typeof lockCopy>, ReturnType<typeof lockCopy>, ReturnType<typeof lockCopy>];
  for (const c of [mac, win, linux]) assert.ok(!/\u2014/.test(c.sub + c.help));
  assert.match(mac.sub, /macOS/);
  for (const c of [win, linux]) assert.ok(!/macOS|Friday agents/.test(c.sub + c.help));
  assert.match(win.help, /In Manual and Plan, Codex asks you before each command\./);
  assert.match(win.help, /can still do it/);
  assert.match(linux.help, /sudo doesn't work/);
  const docs = await readFile(new URL("../docs/screen-access.md", import.meta.url), "utf8");
  for (const h of ["## Lock the screen", "### Mac", "### Linux", "### Windows"]) assert.ok(docs.includes(h), h);
});
