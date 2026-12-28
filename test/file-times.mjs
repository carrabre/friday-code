// A reporter beside the spec one (scripts/test.mjs): each file's test time this run, as {"test/a.test.ts": ms}, so the next run
// starts the longest files first instead of finding one at the end of the alphabet holding the run open on its own. And the files with
// a failure in them, under FAILED, so the run can say which pass when they are run again alone.
import { realpathSync } from "node:fs";
import path from "node:path";

const root = realpathSync(process.cwd());

export const FAILED = "failed files";

export default async function* fileTimes(source) {
  const ms = {};
  const failed = new Set();
  for await (const e of source) {
    if ((e.type !== "test:pass" && e.type !== "test:fail") || e.data.nesting !== 0 || !e.data.file) continue;
    const f = path.relative(root, e.data.file).split(path.sep).join("/");
    ms[f] = (ms[f] ?? 0) + (e.data.details?.duration_ms ?? 0);
    // A test marked todo fails without failing the run.
    if (e.type === "test:fail" && e.data.todo === undefined) failed.add(f);
  }
  yield JSON.stringify(failed.size ? { ...ms, [FAILED]: [...failed] } : ms);
}
