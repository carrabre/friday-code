import assert from "node:assert/strict";
import { test } from "node:test";
import { MESSAGE_MAX, messageText } from "../src/runner/output-keep.js";

test("an answer is kept whole up to the limit, and one past it says how much isn't there", () => {
  const plan = "x".repeat(60_000);
  assert.equal(messageText(plan), plan, "a long plan is whole (it was cut at 20,000 without a word)");
  assert.equal(messageText("y".repeat(MESSAGE_MAX)).length, MESSAGE_MAX);
  const cut = messageText("z".repeat(MESSAGE_MAX + 50_000));
  assert.ok(cut.length <= MESSAGE_MAX, `${cut.length}`);
  const kept = cut.indexOf("\n\n…[");
  assert.equal(cut.slice(kept), `\n\n…[${(MESSAGE_MAX + 50_000 - kept).toLocaleString("en-US")} more characters not kept: this answer was too long]`);
});

test("a cut never leaves half an emoji", () => {
  for (const pad of ["", "a"]) {
    const cut = messageText(pad + "😀".repeat(MESSAGE_MAX));
    assert.doesNotThrow(() => encodeURIComponent(cut), "no broken character");
  }
});
