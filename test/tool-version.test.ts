// Which version a coding tool is (runner/tool-version.ts): the program is asked at most once for as long as it is the same file, in the
// session's folder, and never where its path already says it.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { takesHooks } from "../src/runner/stop-hook.js";

test("asked once for one file, in the session's folder; again only when the file has changed; not at all where its path says it", async (t) => {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "friday-tool-version-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const log = path.join(dir, "log");
  const bin = path.join(dir, "claude.mjs");
  const say = (v: string) => writeFile(bin, `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(log)}, process.cwd() + "\\n");\nconsole.log("${v} (Claude Code)");\n`);
  const asked = async () => (await readFile(log, "utf8").catch(() => "")).split("\n").filter(Boolean);
  const cwd = path.join(dir, "repo");
  await mkdir(cwd);
  await say("2.1.353");
  const both = await Promise.all([takesHooks({ tool: "claude", cwd }, bin), takesHooks({ tool: "claude", cwd }, bin)]);
  assert.deepEqual([both, await takesHooks({ tool: "claude", cwd: dir }, bin)], [[true, true], true]);
  assert.deepEqual(await asked(), [cwd], "one start for every lane");
  await say("2.0.1");
  await utimes(bin, new Date(), new Date(Date.now() + 5000));
  assert.equal(await takesHooks({ tool: "claude", cwd }, bin), false);
  assert.equal((await asked()).length, 2);
  const kept = path.join(dir, "versions", "2.1.353");
  await mkdir(kept, { recursive: true });
  await writeFile(path.join(kept, "claude.mjs"), await readFile(bin));
  assert.equal(await takesHooks({ tool: "claude", cwd }, path.join(kept, "claude.mjs")), true);
  assert.equal((await asked()).length, 2);
});
