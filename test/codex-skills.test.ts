// Codex's `/` menu lists every skill Codex would use, as Codex says it, not the two folders Friday used to read (issue 75).
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { codexSkills, skillsFrom } from "../src/runner/codex-skills.js";
import { toolCommandsIn } from "../src/runner/tool-commands.js";

const skill = (name: string, more: object = {}) => ({ name, description: `The ${name} skill`, enabled: true, scope: "user", ...more });

test("every skill that is on, wherever it is from, one row a name, without Codex's own", () => {
  const got = skillsFrom({
    data: [{ errors: [{ message: "one bad file" }], skills: [skill("near", { scope: "repo" }), skill("near"), skill("off", { enabled: false }), skill("imagegen", { scope: "system" }), skill("figma:draw", { interface: { shortDescription: "Draw it" } })] }],
  });
  assert.deepEqual(got, [
    { name: "near", description: "The near skill", insert: "$near " },
    { name: "figma:draw", description: "Draw it", insert: "$figma:draw " },
  ]);
  assert.deepEqual(skillsFrom({ data: [{ skills: [], errors: [] }] }), [], "none is an answer");
  for (const none of [undefined, {}, { data: [{ skills: [], errors: [{ message: "no" }] }] }]) assert.equal(skillsFrom(none), null, "not an answer: the folders are read");
});

/** A Codex that answers `initialize`, then does what `then` says with the next question. */
async function standIn(t: TestContext, then: string) {
  const dir = await mkdtemp(path.join(tmpdir(), "friday-codex-skills-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }).catch(() => {}));
  const file = path.join(dir, "codex.mjs");
  await writeFile(file, `import { createInterface } from "node:readline";
const say = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
createInterface({ input: process.stdin }).on("line", (l) => { const m = JSON.parse(l); if (m.method === "initialize") say({ id: m.id, result: {} }); if (m.method === "skills/list") { ${then} } });`);
  return { launch: { command: process.execPath, prefix: [file] }, o: { cwd: dir, env: process.env } };
}

test("asked of Codex for the thread's folder, past anything else it says", async (t) => {
  const c = await standIn(t, `say({ method: "skills/changed", params: {} }); say({ id: m.id, result: { data: [{ cwd: m.params.cwds[0], errors: [], skills: [{ name: "here", description: m.params.cwds[0], enabled: true, scope: "repo" }] }] } });`);
  assert.deepEqual(await codexSkills(c.launch, c.o), [{ name: "here", description: c.o.cwd, insert: "$here " }]);
});

test("a Codex too old for the question, one that never answers, one that stops and none at all are no answer", async (t) => {
  const old = await standIn(t, `say({ id: m.id, error: { code: -32601, message: "Method not found" } });`);
  const quiet = await standIn(t, "");
  const stops = await standIn(t, "process.exit(1);");
  assert.deepEqual(await Promise.all([codexSkills(old.launch, old.o), codexSkills(quiet.launch, quiet.o, 1_500), codexSkills(stops.launch, stops.o), codexSkills({ command: path.join(old.o.cwd, "none"), prefix: [] }, old.o)]), [null, null, null, null]);
});

test("read from the folders, a linked skill counts too", async (t) => {
  const home = await mkdtemp(path.join(tmpdir(), "friday-cmds-"));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  await mkdir(path.join(home, "kept", "shared"), { recursive: true });
  await mkdir(path.join(home, ".cursor", "skills"), { recursive: true });
  await writeFile(path.join(home, "kept", "shared", "SKILL.md"), "---\nname: shared\ndescription: One copy\n---\n");
  await symlink(path.join(home, "kept", "shared"), path.join(home, ".cursor", "skills", "shared"), "junction");
  assert.deepEqual((await toolCommandsIn("cursor", path.join(home, "repo"), home)).map((c) => c.name), ["shared"]);
});
