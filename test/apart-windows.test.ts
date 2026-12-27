import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { windowsApart } from "../src/runner/apart-windows.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const H = "C:\\Program Files\\Friday\\friday-apart.exe";

/** What the helper's own command line would be, as Node writes one: quoted where it has to be, or as it stands. */
function line(how: ReturnType<typeof windowsApart>): string {
  const o = how.opts as { windowsVerbatimArguments?: boolean; argv0?: string };
  const q = (s: string) => (o.windowsVerbatimArguments || !/[\s"]/.test(s) ? s : `"${s.replace(/"/g, '\\"')}"`);
  return [o.argv0 ?? how.command, ...how.args].map(q).join(" ");
}

test("Lock the screen on Windows: a program and its arguments go after the helper as they are", () => {
  const how = windowsApart(H, "C:\\my tools\\codex.exe", ["exec", "two words"], { cwd: "C:\\x" } as object);
  assert.deepEqual(how, { command: H, args: ["C:\\my tools\\codex.exe", "exec", "two words"], opts: { cwd: "C:\\x" } });
});

test("a shell's line is written as Node writes one, with the helper in front", () => {
  const how = windowsApart(H, "npm.cmd", ["run", "dev"], { shell: true, cwd: "C:\\x" }, "C:\\Windows\\system32\\cmd.exe");
  assert.equal(line(how), `"${H}" C:\\Windows\\system32\\cmd.exe /d /s /c "npm.cmd run dev"`);
  assert.equal(how.opts.shell, false);
  assert.equal(how.opts.cwd, "C:\\x");
  const bash = windowsApart(H, "ls", ["-l"], { shell: "C:\\Program Files\\Git\\bin\\bash.exe" });
  assert.deepEqual(bash.args, ["C:\\Program Files\\Git\\bin\\bash.exe", "-c", "ls -l"]);
  assert.equal(line(bash), `"${H}" "C:\\Program Files\\Git\\bin\\bash.exe" -c "ls -l"`);
});

test("a line already written for its program stays as written, with both paths quoted", () => {
  const how = windowsApart(H, "C:\\my tools\\x.exe", ["/s", '"a b"'], { windowsVerbatimArguments: true });
  assert.equal(line(how), `"${H}" "C:\\my tools\\x.exe" /s "a b"`);
});

// The bench it is proven on isn't in the open-source copy.
const bench = { skip: existsSync(path.join(root, "scripts", "lock-check")) ? false : "needs scripts/lock-check" };
test("what is proven on Windows is what ships (scripts/lock-check-copy.mjs)", bench, () => {
  for (const f of ["apart/apart-windows.cs", "src/runner/apart-windows.ts"])
    assert.equal(readFileSync(path.join(root, "scripts", "lock-check", path.basename(f)), "utf8"), readFileSync(path.join(root, f), "utf8"), `${f}: run node scripts/lock-check-copy.mjs`);
});
