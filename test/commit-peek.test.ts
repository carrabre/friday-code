import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { commitLine, fileStatus } from "../src/client/CommitPeek.js";
import { showOf } from "../src/runner/git.js";
import { readRepo } from "../src/runner/repo-read.js";

/** A commit pressed in the chat (issues #70 to #73): what the window is told, and what it says of it. */

async function repo(t: { after: (fn: () => unknown) => void }) {
  const dir = await mkdtemp(path.join(tmpdir(), "friday-peek-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.test", "-c", "core.autocrlf=false", ...a], { cwd: dir, encoding: "utf8" }).trim();
  return { dir, git };
}
const show = async (dir: string, ref: string) => JSON.parse(await readRepo(dir, { op: "show", ref, mode: "plan" })) as { files?: { path: string; additions: number; truncated?: boolean }[]; rest?: { files: number }; missing?: boolean; error?: string };

test("a commit the folder doesn't have is missing, an empty one has no files, and a folder that can't be read is an error", async (t) => {
  const { dir, git } = await repo(t);
  assert.deepEqual(await show(dir, "abcdef1"), { files: [], missing: true }, "a folder that is no repository has no commit");
  git("init", "-q", "-b", "main");
  await writeFile(path.join(dir, "a.txt"), "one\n");
  git("add", ".");
  git("commit", "-qm", "first");
  git("commit", "-q", "--allow-empty", "-m", "nothing");
  assert.deepEqual(await show(dir, git("rev-parse", "HEAD")), { files: [] });
  assert.deepEqual(await show(dir, "0123456789abcdef0123456789abcdef01234567"), { files: [], missing: true });
  assert.deepEqual(await show(dir, git("rev-parse", "HEAD:a.txt")), { files: [], missing: true }, "a file's hash is no commit");
  assert.ok((await show(path.join(dir, "gone"), "abcdef1")).error, "a folder that is gone couldn't be read");
});

test("a merge shows what it brought to its branch", async (t) => {
  const { dir, git } = await repo(t);
  git("init", "-q", "-b", "main");
  await writeFile(path.join(dir, "a.txt"), "one\n");
  git("add", ".");
  git("commit", "-qm", "first");
  git("switch", "-qc", "side");
  await writeFile(path.join(dir, "b.txt"), "two\n");
  git("add", ".");
  git("commit", "-qm", "side");
  git("switch", "-q", "main");
  git("merge", "-q", "--no-ff", "-m", "merge", "side");
  assert.deepEqual((await showOf(dir, git("rev-parse", "HEAD")))?.map((f) => f.path), ["b.txt"]);
});

test("a big commit says how many files it really has, a rename past the cap counted once, and a cut diff keeps its own count", async (t) => {
  const { dir, git } = await repo(t);
  git("init", "-q", "-b", "main");
  const name = (i: number) => `f${String(i).padStart(3, "0")}.txt`;
  for (let i = 0; i < 100; i++) await writeFile(path.join(dir, name(i)), `file ${i}\nsame\nsame\nsame\n`);
  git("add", ".");
  git("commit", "-qm", "first");
  for (let i = 0; i < 99; i++) await writeFile(path.join(dir, name(i)), `file ${i} again\nsame\nsame\nsame\n`);
  git("mv", name(99), "z-moved.txt");
  git("add", ".");
  git("commit", "-qm", "many");
  const many = await show(dir, git("rev-parse", "HEAD"));
  assert.equal(many.files?.length, 80);
  assert.equal(many.rest?.files, 20);
  assert.equal(commitLine(many as never), "100 files changed, the first 80 shown");

  await writeFile(path.join(dir, "long.txt"), `${"x".repeat(90)}\n`.repeat(1500));
  git("add", ".");
  git("commit", "-qm", "long");
  const [long] = (await show(dir, git("rev-parse", "HEAD"))).files!;
  assert.equal(long!.additions, 1500);
  assert.equal(long!.truncated, true);
  assert.equal(fileStatus(long as never), "added · cut short");
});

test("the window's line: each answer in its own words", () => {
  const f = { path: "a", status: "added", additions: 1, deletions: 0, patch: "" } as const;
  assert.equal(commitLine({ failed: "Friday isn't answering." }), "Couldn't read this commit.");
  assert.equal(commitLine({ files: [], missing: true }), "This commit isn't in any folder this agent works in.");
  assert.equal(commitLine({ files: [] }), "No file changes in this commit.");
  assert.equal(commitLine({ files: [f] }), "1 file changed");
  assert.equal(commitLine({ files: [f], dir: "C:\\work\\api" }), "1 file changed in api");
});
