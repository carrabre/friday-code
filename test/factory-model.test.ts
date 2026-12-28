// The Factory's shapes (factory-model.ts): what a new project starts with runs as it is, whatever a page sends is made safe, and the
// one place that says a change may merge by itself says no unless everything allows it.
import assert from "node:assert/strict";
import test from "node:test";
import { allSteps, before, buildLine, cleanLimits, cleanLine, lineProblems, LIMITS_DEFAULT, mayMerge, newStep, startLines, STEPS_MAX, type FactoryLine } from "../src/factory-model.js";

const ids = () => ((n) => () => `n${++n}`)(0);
const TOOLS = ["claude", "codex"] as const;

test("the lines a project starts with run as they are, and come back from cleaning the same", () => {
  assert.equal(buildLine(startLines())?.id, "features", "what the person asks for goes where it is planned first");
  assert.equal(buildLine([]), undefined);
  for (const l of startLines("codex", 5)) {
    assert.deepEqual(lineProblems(l), [], l.name);
    assert.deepEqual(cleanLine(JSON.parse(JSON.stringify(l)), TOOLS, ids(), 5), l, l.name);
  }
});

test("a line made safe: odd kinds, repeated ids, unknown tools, too many steps, junk", () => {
  const l = cleanLine({ id: "../x", name: " A ".repeat(90), takes: ["issue", "nope"], steps: [{ id: "a", kind: "wat", tool: "rm -rf" }, { id: "a", kind: "code", does: 4 }, null, "x"] }, TOOLS, ids());
  assert.match(l.id, /^n\d+$/);
  assert.ok(l.name.length <= 60);
  assert.deepEqual(l.takes, ["issue"]);
  assert.equal(l.steps[0]!.kind, "custom");
  assert.equal(l.steps[0]!.tool, "claude");
  assert.equal(new Set(l.steps.map((s) => s.id)).size, l.steps.length, "each step told apart");
  assert.equal(allSteps(cleanLine({ steps: Array.from({ length: 200 }, () => ({ kind: "code" })) }, TOOLS, ids()).steps).length, STEPS_MAX);
  assert.equal(cleanLine({ off: true }, TOOLS, ids()).off, true);
  assert.equal("off" in cleanLine({ off: "yes" }, TOOLS, ids()), false, "only a plain yes turns a line off");
  for (const junk of [null, 4, "x", [], { steps: { length: 9 } }]) assert.deepEqual(cleanLine(junk, TOOLS, ids()).steps, []);
});

test("what is wrong with a line is said by step", () => {
  const line = (steps: FactoryLine["steps"]) => lineProblems({ name: "L", steps }).map((p) => p.step ?? "line");
  assert.deepEqual(line([]), ["line"]);
  const code = newStep("code", "c");
  assert.deepEqual(line([newStep("merge", "m"), code]), ["m"]);
  assert.deepEqual(line([code, newStep("branch", "b"), newStep("review", "r")]), ["b"]);
  assert.deepEqual(line([newStep("review", "r", { back: "c" }), code]), ["r"], "back to a step after it");
  assert.deepEqual(line([code, newStep("branch", "b", { paths: [{ id: "y", label: "Yes", steps: [newStep("review", "r", { back: "c" })] }, { id: "n", label: "No", steps: [] }] })]), [], "a path may go back above its fork");
  const other = newStep("code", "z");
  assert.deepEqual(line([code, newStep("branch", "b", { paths: [{ id: "y", label: "Yes", steps: [other] }, { id: "n", label: "No", steps: [newStep("review", "r", { back: "z" })] }] })]), ["r"], "never into the path not taken");
  assert.equal(before([code], "gone"), null);
});

test("limits: what a page leaves out stays as it was, numbers stay in range, paths stay in the repo", () => {
  const was = cleanLimits({ yours: { payments: false }, mergeUnder: 12 });
  assert.equal(was.yours.payments, false);
  assert.equal(cleanLimits({}, was).yours.payments, false);
  assert.equal(cleanLimits({}, was).mergeUnder, 12);
  const l = cleanLimits({ atOnce: 900, stopAt: -4, mergeUnder: NaN, yours: { paths: ["/etc", "../x", "a/../../b", "~/.ssh", "C:\\x", "src\\pay", "./src/a", "src/a", "*.sql"] } });
  assert.deepEqual([l.atOnce, l.stopAt, l.mergeUnder], [8, 5, 30]);
  assert.deepEqual(l.yours.paths, ["src/pay", "src/a", "*.sql"]);
});

test("nothing merges by itself unless it is on, under the line, unguarded, known and no test", () => {
  const on = { ...LIMITS_DEFAULT, mergeOn: true };
  const risk = { score: 10, reasons: [], guard: [] as string[] };
  assert.equal(LIMITS_DEFAULT.mergeOn, false, "off for a new project");
  assert.equal(mayMerge(on, { risk }).ok, true);
  assert.equal(mayMerge(LIMITS_DEFAULT, { risk }).ok, false);
  assert.equal(mayMerge(on, {}).ok, false);
  assert.equal(mayMerge(on, { risk, test: true }).ok, false);
  assert.equal(mayMerge(on, { risk: { ...risk, score: 30 } }).ok, false, "at the line is the person's");
  assert.equal(mayMerge(on, { risk: { ...risk, guard: ["Touches payments"] } }).ok, false);
});
