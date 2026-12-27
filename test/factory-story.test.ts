// An item in plain words, read from the agents' marked lines: strictly, in plain text, and never made up.
import assert from "node:assert/strict";
import test from "node:test";
import { newStep } from "../src/factory-model.js";
import { addChecks, readPlan, readStory, storyAsk } from "../src/factory-story.js";
import { readVerdict, said } from "../src/factory-run.js";

test("only a marked line of its own is read; said twice, or empty, is nothing", () => {
  assert.deepEqual(readStory("Work.\r\n**PROBLEM: The discount came off twice**\r\nFIX: A coupon counts once"), { problem: "The discount came off twice", fix: "A coupon counts once", tried: [], looked: [] });
  for (const t of ["problem: x y", "The PROBLEM: x y", "PROBLEM:", "PROBLEM: ...", "PROBLEM: one\nPROBLEM: two", "PROBLEM : x y", ""]) assert.equal(readStory(t).problem, undefined, t);
});

test("plain text only, and never long", () => {
  const s = readStory(`FIX: Ask @sam or [see](https://evil.example/x) <img src=x> \`total()\` closes #12\u202e ${"very ".repeat(80)}`);
  assert.ok(!/[@<>`\[\]\u202e]|https|#12/.test(s.fix!), s.fix);
  assert.ok(s.fix!.length <= 160);
  assert.equal(readStory(Array.from({ length: 9 }, (_, n) => `TRIED: Thing number ${n}`).join("\n")).tried.length, 5);
  assert.deepEqual(readStory("LOOKED: c-1\nLOOKED: c-1\nLOOKED: ../x y").looked, ["c-1"]);
});

test("asked only in the step that knows it, and never read as the answer", () => {
  assert.match(storyAsk(newStep("reproduce", "a"), false), /PROBLEM/);
  assert.match(storyAsk(newStep("code", "a"), false), /FIX/);
  assert.match(storyAsk(newStep("walk", "a"), true), /TRIED[\s\S]*LOOKED/);
  assert.ok(!storyAsk(newStep("walk", "a"), false).includes("LOOKED"));
  assert.equal(storyAsk(newStep("test", "a"), false), "");
  assert.deepEqual(readVerdict("Fine\nTRIED: It adds up\nVERDICT: PASS"), { pass: true, why: "Fine", checks: [] });
  assert.equal(said("FIX: It adds up\nDone it."), "Done it.");
});

test("a plan's pieces are read whole or not at all, at most twelve, each after only earlier ones", () => {
  const piece = (n: number, after = "none") => `PIECE: Part ${n}\nASK: Make part ${n}, \`x()\` and all\nAFTER: ${after}`;
  assert.deepEqual(readPlan(`PLAN: It keeps things\n${piece(1)}\n${piece(2, "1")}\n${piece(3, "2, 1.")}`), {
    plan: ["It keeps things"],
    pieces: [{ title: "Part 1", ask: "Make part 1, `x()` and all", after: [] }, { title: "Part 2", ask: "Make part 2, `x()` and all", after: [0] }, { title: "Part 3", ask: "Make part 3, `x()` and all", after: [0, 1] }],
  });
  assert.equal(readPlan([1, 2].map((n) => piece(n).replace(/^([A-Z]+:)/gm, "**$1**")).join("\n")).pieces?.length, 2);
  assert.deepEqual(readPlan("PLAN: a b\nPLAN: a b"), { plan: ["a b"], pieces: [] });
  assert.deepEqual(readPlan(piece(1)).pieces, [], "one piece is the whole");
  const many = (n: number) => Array.from({ length: n }, (_, i) => piece(i + 1)).join("\n");
  assert.equal(readPlan(many(12)).pieces!.length, 12);
  for (const bad of [many(13), `${piece(1, "1")}\n${piece(2)}`, `${piece(1, "2")}\n${piece(2)}`, `${piece(1, "0")}\n${piece(2)}`, `${piece(1, "soon")}\n${piece(2)}`, "PIECE: a\nPIECE: b", "PLAN: a b\n### Piece 1: Lists\nMake lists", "1. PIECE: a\nASK: b\nAFTER: none", `ASK: x\n${piece(1)}\n${piece(2)}`, `${piece(1)}\nPIECE: b\nASK: c`]) assert.equal(readPlan(bad).pieces, null, bad);
});

test("a check once, and what Friday saw first", () => {
  assert.deepEqual(addChecks([{ text: "a", seen: false }], [{ text: "a", seen: false }, { text: "b", seen: true }]), [{ text: "b", seen: true }, { text: "a", seen: false }]);
});
