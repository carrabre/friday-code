import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeArgs } from "../src/runner/ship-gh.js";

const base = { repo: "o/r", number: 7 };
const sha = "a".repeat(40);

test("a merge without a commit is asked for exactly as before", () => {
  assert.deepEqual(mergeArgs(base), ["pr", "merge", "7", "--repo", "o/r", "--squash"]);
});

test("a merge held to a commit names it, as an argument of its own", () => {
  const a = mergeArgs({ ...base, match: sha });
  assert.equal(a[a.indexOf("--match-head-commit") + 1], sha);
  assert.deepEqual(a.filter((x) => x !== "--match-head-commit" && x !== sha), mergeArgs(base));
});

test("anything but a whole commit id refuses the merge, never drops the hold", () => {
  for (const match of ["", "abc", "a".repeat(39), "a".repeat(41), `${sha} --admin`, `${sha}\n`, "main", undefined, null, 5]) assert.throws(() => mergeArgs({ ...base, match } as never), /nothing was merged/, String(match));
});
