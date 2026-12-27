import assert from "node:assert/strict";
import { test } from "node:test";
import { drawFlow, flatFlow, type FlowStep } from "../src/client/components/affect-pro/flow-builder.js";
import { grow, layoutMap, type Box, type MapIn } from "../src/client/factory/map-layout.js";

const over = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const clashes = (all: [string, Box][]) => all.flatMap(([n, a], i) => all.slice(i + 1).filter(([, b]) => over(a, b)).map(([m]) => `${n} over ${m}`));

const map = (over: Partial<MapIn> = {}): MapIn => ({
  sources: [{ id: "you", to: ["a"] }, { id: "issue", to: ["b"] }, { id: "linear", to: ["a", "b"] }, { id: "packages", to: ["c"] }],
  lines: [{ id: "a", h: 130 }, { id: "b", h: 164 }, { id: "c", h: 91 }],
  extra: { id: "new", h: 52 },
  rules: true,
  ends: [{ id: "done", w: 224, h: 52 }, { id: "turn", w: 224, h: 159 }],
  learned: { id: "learned", w: 244, h: 52 },
  ...over,
});

test("nothing on the map stands on anything else, whatever is open and however much there is", () => {
  const cases: MapIn[] = [
    map(),
    map({ lines: [{ id: "a", h: 130 }, { id: "b", w: 1700, h: 380 }, { id: "c", h: 91 }] }),
    map({ lines: [{ id: "a", h: 91 }], sources: [{ id: "you", to: ["a"] }], extra: undefined }),
    map({ lines: Array.from({ length: 12 }, (_, i) => ({ id: `l${i}`, h: 91 })), sources: Array.from({ length: 7 }, (_, i) => ({ id: `s${i}`, to: [`l${i % 2}`] })) }),
    map({ rules: false, sources: [{ id: "you", to: ["a"], w: 360, h: 186 }], extra: undefined, ends: [{ id: "done", w: 244, h: 52 }] }),
  ];
  for (const c of cases) assert.deepEqual(clashes(Object.entries(layoutMap(c).boxes)), []);
});

test("work goes left to right, and all of it is inside what is shown", () => {
  const { boxes, all, group } = layoutMap(map());
  assert.ok(boxes.issue!.x + boxes.issue!.w < boxes.b!.x && boxes.b!.x + boxes.b!.w < boxes.rules!.x && boxes.rules!.x + boxes.rules!.w < boxes.done!.x);
  for (const b of [...Object.values(boxes), group]) assert.ok(b.x >= all.x && b.y >= all.y && b.x + b.w <= all.x + all.w && b.y + b.h <= all.y + all.h);
});

test("what was moved is that far from its place, and moves nothing else", () => {
  const was = layoutMap(map()).boxes, now = layoutMap(map(), { rules: { x: 40, y: -90 }, gone: { x: 5, y: 5 } }).boxes;
  assert.deepEqual(now.rules, { ...was.rules!, x: was.rules!.x + 40, y: was.rules!.y - 90 });
  assert.deepEqual({ ...now, rules: 0 }, { ...was, rules: 0 });
});

test("what stands around one that grows makes room for it", () => {
  const plain = layoutMap(map()).boxes, id = Object.keys(plain).find((k) => plain[k]!.h > 52 && plain[k]!.x > 208)!, b = plain[id]!;
  const to = { x: b.x - 10, y: b.y - 20, w: b.w + 40, h: b.h + 100 }, now = grow(plain, plain, id, to);
  assert.deepEqual(now[id], to);
  assert.deepEqual(clashes(Object.entries(now)), []);
  // One dragged to the other side of it stays where it was put, the same distance on.
  const moved = layoutMap(map(), { rules: { x: -900, y: 0 } }).boxes;
  assert.equal(grow(moved, plain, id, to).rules!.x, moved.rules!.x + 30);
});

const step = (id: string, o: Partial<FlowStep> = {}): FlowStep => ({ id, kind: "agent", title: id, detail: "d", note: "n", ...o });
const fork = (id: string, yes: FlowStep[], no: FlowStep[]): FlowStep => step(id, { kind: "branch", note: undefined, paths: [{ id: `${id}y`, label: "Yes", steps: yes }, { id: `${id}n`, label: "No", steps: no }] });
const FLOWS: Record<string, FlowStep[]> = {
  plain: [step("t", { kind: "trigger" }), step("a"), step("b", { back: { to: "a", label: "Tries again" } }), fork("g", [step("m", { last: true })], [step("k")])],
  empty: [step("t", { kind: "trigger" })],
  deep: [step("t", { kind: "trigger" }), step("a"), fork("g", [step("y1", { back: { to: "a", label: "Tries again" } }), step("y2")], [step("n1"), step("n2", { back: { to: "n1", label: "Tries again" } }), fork("h", [step("z1"), step("z2")], [])])],
};

test("a line's steps stand clear of each other and of the + between them, forks in forks too", () => {
  for (const [name, flow] of Object.entries(FLOWS)) {
    const d = drawFlow(flow);
    assert.deepEqual(d.nodes.map((n) => n.step.id), flatFlow(flow).map((s) => s.id), `${name}: in reading order`);
    const words = [...d.loops.map((l): [string, Box] => [`arrow ${l.id}`, { x: l.x - 40, y: l.y - 10, w: 80, h: 20 }]), ...d.names.map((l): [string, Box] => [`name ${l.id}`, { x: l.x - 20, y: l.y - 10, w: 40, h: 20 }]), ...d.plus.map((p): [string, Box] => [`+ ${p.name}`, p.look === "empty" ? { x: p.x - 54, y: p.y - 18, w: 108, h: 36 } : { x: p.x - 10, y: p.y - 10, w: 20, h: 20 }])];
    assert.deepEqual(clashes([...d.nodes.map((n): [string, Box] => [n.step.id, n]), ...words]), [], name);
  }
});

test("a step moved by hand takes its lines with it and stays in its order", () => {
  const was = drawFlow(FLOWS.plain!), now = drawFlow(FLOWS.plain!, { a: { x: 10, y: 120 } });
  const a = (d: typeof was) => d.nodes.find((n) => n.step.id === "a")!;
  assert.deepEqual([a(now).x - a(was).x, a(now).y - a(was).y], [10, 120]);
  assert.deepEqual(now.nodes.map((n) => n.step.id), was.nodes.map((n) => n.step.id));
  assert.notEqual(now.lines.find((l) => l.id === "a")!.d, was.lines.find((l) => l.id === "a")!.d);
  assert.equal(now.lines.find((l) => l.id === "gy")!.d, was.lines.find((l) => l.id === "gy")!.d);
});
