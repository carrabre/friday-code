import assert from "node:assert/strict";
import test from "node:test";
import { askLine, atLimit, badModel, cleanAtLimit, fullOf, openFallbacks, ranOn, strandedAt, type ToolLook } from "../src/crew-limits.js";
import { phoneAllowed } from "../src/local/phone.js";
import { onBackup, type Teammate } from "../src/teammates.js";
import type { EngineTool, EventBody, SessionEvent } from "../src/types.js";

const NOW = Date.parse("2026-12-25T12:00:00Z");
const mate = (more: Partial<Teammate> = {}) => ({ id: "m1", name: "Ada", role: "", tool: "claude", lane: "l1", folder: "/tmp/ada", created: 0, ...more }) as Teammate;
const at = (usedPercent: number | null, kind = "five_hour", hours = 2) => ({ kind, usedPercent, resetsAt: NOW / 1000 + hours * 3600 });
const log = (...bodies: [EventBody | Record<string, unknown>, (string | undefined)?, string?][]): SessionEvent[] => bodies.map(([body, lane, by], i) => ({ seq: i + 1, ts: NOW - 3_600_000 + i, actor: { id: by ?? "friday", name: by ?? "Friday", kind: by ? "human" : "system" }, lane: lane ?? "l1", body }) as unknown as SessionEvent);

test("what it does at a limit: the person's pick, else as saved before there was one to make", () => {
  assert.equal(atLimit(mate(), "limit"), "move", "out of usage it has always moved");
  assert.equal(atLimit(mate(), "mark"), "wait", "a mark set before this held it, and no fallback was ever named");
  assert.equal(atLimit(mate({ backup: "codex" }), "mark"), "move", "the old single backup is a pick");
  assert.equal(atLimit(mate({ backups: ["codex"] }), "mark"), "move");
  assert.equal(atLimit(mate({ onLimit: "ask" }), "mark"), "ask", "Ask me before switching, saved before, now covers the mark");
  assert.equal(atLimit(mate({ backups: ["codex"], onLimit: "wait" }), "limit"), "wait");
  assert.equal(cleanAtLimit(""), undefined);
  assert.equal(cleanAtLimit("everything"), undefined);
});

test("a window past its reset, or one model's own week, doesn't stop a tool", () => {
  assert.equal(fullOf([at(95, "five_hour", -1)], 90, NOW), null);
  assert.equal(fullOf([at(100, "seven_day_opus")], undefined, NOW), null);
  assert.deepEqual(fullOf([at(92), at(91, "seven_day", 50)], 90, NOW), { used: 91, resetsAt: NOW + 50 * 3_600_000 }, "the one that starts over last");
});

test("fallbacks: never one at the mark, spent, signed out, or paid for by use unless picked; an earlier one with room again counts", () => {
  const looks = (l: Partial<Record<EngineTool, Partial<ToolLook>>>) => (t: EngineTool) => (l[t] ? { ready: true, windows: [], ...l[t] } : undefined);
  const names = (t: Teammate, l: Partial<Record<EngineTool, Partial<ToolLook>>>, mark?: number) => openFallbacks(t, looks(l), mark, NOW).map((f) => f.tool);
  const m = mate({ backups: ["codex", "opencode", "cursor"] });
  assert.deepEqual(names(m, {}), ["codex", "opencode", "cursor"], "a computer that can't say is tried, as before");
  assert.deepEqual(names(m, { codex: { windows: [at(93)] } }, 90), ["opencode", "cursor"]);
  assert.deepEqual(names(m, { codex: { windows: [at(93)] } }), ["codex", "opencode", "cursor"], "no mark: 93% is room");
  assert.deepEqual(names(m, { codex: { windows: [at(100)] }, opencode: { ready: false } }), ["cursor"]);
  assert.deepEqual(names(mate(), { codex: { metered: true } }), [], "nobody picked it, and it costs by use");
  assert.deepEqual(names(mate(), {}), [], "nobody picked it, and nobody can say");
  assert.deepEqual(names(mate(), { codex: { ready: true } }), []);
  assert.deepEqual(names(mate(), { codex: { metered: false } }), ["codex"], "on a plan");
  assert.deepEqual(names(mate({ backups: ["codex"] }), { codex: { metered: true } }), ["codex"], "picked by the person");
  const second = mate({ tool: "opencode", backups: ["codex", "opencode", "cursor"], switched: { from: "claude", until: null, at: NOW } });
  assert.deepEqual(names(second, { codex: { windows: [at(100)] } }), ["cursor"]);
  assert.deepEqual(names(second, { codex: { windows: [at(3)] }, cursor: { ready: false } }), ["codex"], "it has room again");
});

test("the tool a turn ran on is the one attached before it ended, not the one there now", () => {
  const events = log([{ type: "engine.attached", engine: { tool: "claude" } }], [{ type: "run.started", causedBy: 0 }], [{ type: "run.ended", outcome: "error" }], [{ type: "engine.attached", engine: { tool: "codex" } }]);
  assert.equal(ranOn(events, "l1", 3), "claude");
  assert.equal(ranOn(events, "l1", 9), "codex");
});

test("stopped with nothing to carry it on: not while something waits there, not once a person called it off", () => {
  const stop = [{ type: "run.ended", outcome: "error", error: "Claude usage limit reached. Try again in 3 hours." }] as [Record<string, unknown>];
  const run = [{ type: "run.started", causedBy: 0 }] as [Record<string, unknown>];
  assert.equal(strandedAt(log(run, stop), "l1", NOW)?.why, "limit");
  assert.equal(strandedAt(log(run, stop), "l1", NOW - 3_600_000 + 100), null, "just stopped: what follows a run's end is on it");
  assert.equal(strandedAt(log(run, stop, [{ type: "instruction", text: "go on" }]), "l1", NOW), null);
  const set = log(run, stop, [{ type: "resume.scheduled", at: NOW + 1 }]);
  assert.equal(strandedAt(set, "l1", NOW), null, "set for the reset");
  assert.equal(strandedAt(set, "l1", NOW, { moved: true })?.why, "limit", "on another tool since: that reset isn't its any more");
  assert.equal(strandedAt(log(run, stop, [{ type: "resume.cancelled", why: "" }, "l1", "Arun"]), "l1", NOW, { moved: true }), null);
  assert.equal(strandedAt(log(run, [{ type: "run.ended", outcome: "error", error: "Something broke" }]), "l1", NOW), null, "an error of its own");
});

test("a fallback's model that its tool no longer has is dropped, and a tool saying so is heard", () => {
  assert.equal(onBackup(mate({ backups: [{ tool: "codex", model: "gpt-gone" }] }), null, NOW)?.model, "auto");
  assert.equal(onBackup(mate({ backups: [{ tool: "codex", model: "gpt-6-luna" }] }), null, NOW)?.model, "gpt-6-luna");
  for (const e of ["There's an issue with the selected model (opus-9). It may not exist", "The model `gpt-gone` does not exist or you do not have access to it.", "model_not_found"]) assert.ok(badModel(e), e);
  assert.ok(!badModel("Claude usage limit reached"));
  assert.ok(!badModel("The model took too long to answer"));
});

test("the ask says why, in plain words", () => {
  assert.equal(askLine({ from: "claude", to: "codex", why: "mark", used: 91 }), "Claude Code is at 91% of its plan. Carry on with Codex?");
  assert.equal(askLine({ from: "claude", to: "codex", why: "limit" }), "Claude Code is out of usage. Carry on with Codex?");
});

test("the phone may answer a switch, for a crew mate only", () => {
  assert.ok(phoneAllowed("POST", "/api/teammates/abcd1234/switch"));
  assert.ok(!phoneAllowed("GET", "/api/teammates/abcd1234/switch"));
  assert.ok(!phoneAllowed("POST", "/api/teammates/rooms/abcd1234/switch"));
});
