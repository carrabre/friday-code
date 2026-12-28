import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { skillsNote } from "../src/runner/shared-skills.js";

// Claude Code's plugins are found through CLAUDE_CONFIG_DIR when it is set, as it is in a Claude Code session with a config folder
// of its own: run from one, these tests read that session's real plugins instead of the made-up home's.
delete process.env.CLAUDE_CONFIG_DIR;

/** A skill folder with its SKILL.md. */
async function skill(dir: string, folder: string, header: string) {
  await mkdir(path.join(dir, folder), { recursive: true });
  await writeFile(path.join(dir, folder, "SKILL.md"), `---\n${header}\n---\n\nDo the thing.\n`);
}

test("every coding tool is told the skills on this computer it doesn't load itself: Claude Code's, its plugins', the repo's, the shared ones", async () => {
  // Arun, 2026-10-21: "ensure the coding tools are able to use their skills and stuff that is already downloaded too". The skills
  // downloaded for Claude Code were there for Claude Code alone; Codex beside it in the same session never knew of them.
  const home = await mkdtemp(path.join(tmpdir(), "friday-skills-home-"));
  const cwd = await mkdtemp(path.join(tmpdir(), "friday-skills-repo-"));
  try {
    await skill(path.join(home, ".claude", "skills"), "design-taste", "name: design-taste\ndescription: Art direction for websites.");
    // A description over several lines, as many SKILL.md files write it.
    await skill(path.join(home, ".claude", "skills"), "reverse", "name: reverse-engineer\ndescription: >\n  Reverse engineer native and\n  browser targets.");
    const plugin = path.join(home, ".claude", "plugins", "cache", "mk", "marketing", "2.0.0");
    await skill(path.join(plugin, "skills"), "copywriting", "name: copywriting\ndescription: Write marketing copy.");
    await writeFile(path.join(home, ".claude", "plugins", "installed_plugins.json"), JSON.stringify({ version: 2, plugins: { "marketing@mk": [{ scope: "user", installPath: plugin }] } }));
    await skill(path.join(cwd, ".claude", "skills"), "token-optimizer", "name: token-optimizer\ndescription: Keep context small.");
    await skill(path.join(home, ".agents", "skills"), "shared-one", "name: shared-one\ndescription: For any agent.");
    // Codex's own: never listed back to it, and its name wins over another of the same name elsewhere.
    await skill(path.join(home, ".codex", "skills"), "own", "name: design-taste\ndescription: Codex's own design skill.");
    await skill(path.join(home, ".codex", "skills"), ".system", "name: hidden\ndescription: Built in.");

    // Folders as this computer writes them: read with forward slashes, whatever the platform.
    const codex = (await skillsNote("codex", cwd, home)).replaceAll(path.sep, "/");
    assert.match(codex, /^Skills on this computer that Codex doesn't load by itself/);
    assert.match(codex, /In \.\/\.claude\/skills:\n- token-optimizer: Keep context small\./, "the repository's, first, by its own path");
    assert.match(codex, /In ~\/\.claude\/skills:\n- reverse-engineer \(folder reverse\): Reverse engineer native and browser targets\./, "a folded description in one line, and the folder when it isn't the name");
    assert.match(codex, /In ~\/\.claude\/plugins\/cache\/mk\/marketing\/2\.0\.0\/skills:\n- copywriting: Write marketing copy\./, "a Claude Code plugin's");
    assert.doesNotMatch(codex, /design-taste/, "a name it has a skill of its own by is its own");
    assert.doesNotMatch(codex, /shared-one|hidden/, "Codex reads ~/.agents itself, and a folder starting with a dot is none");

    // Claude Code loads its own folders and its plugins: told only of the rest.
    const claude = (await skillsNote("claude", cwd, home)).replaceAll(path.sep, "/");
    assert.match(claude, /- shared-one: For any agent\./);
    assert.doesNotMatch(claude, /Codex's own/, "Codex's design-taste goes by a name Claude Code has a skill of its own by");
    assert.doesNotMatch(claude, /copywriting|token-optimizer|reverse-engineer/);

    // OpenCode reads Claude Code's folders itself, not its plugins.
    const opencode = (await skillsNote("opencode", cwd, home)).replaceAll(path.sep, "/");
    assert.match(opencode, /copywriting/);
    assert.doesNotMatch(opencode, /token-optimizer|reverse-engineer|shared-one/);

    // Nothing to add: no note at all.
    const bare = await mkdtemp(path.join(tmpdir(), "friday-skills-bare-"));
    assert.equal(await skillsNote("codex", bare, bare), "");
    await rm(bare, { recursive: true, force: true });
  } finally {
    await rm(home, { recursive: true, force: true });
    await rm(cwd, { recursive: true, force: true });
  }
});

test("another coding tool's own built-in skills are left out of the note, the person's own skills in any tool's folder kept", async () => {
  // 2026-11-29: Cursor's, Codex's system skills, Antigravity's built-ins and VS Code's synced agent-host skills were 67 of the 69 in the
  // note every turn carried, each for a feature only its own tool has ("You MUST use a canvas" told to Claude Code).
  const home = await mkdtemp(path.join(tmpdir(), "friday-skills-home-"));
  const cwd = await mkdtemp(path.join(tmpdir(), "friday-skills-repo-"));
  try {
    await skill(path.join(home, ".agents", "skills"), "mine", "name: mine\ndescription: The person's own.");
    await skill(path.join(home, ".codex", "skills"), "installed", "name: installed\ndescription: Installed for Codex.");
    await skill(path.join(home, ".cursor", "skills-cursor"), "canvas", "name: canvas\ndescription: You MUST use a canvas.");
    await skill(path.join(home, ".codex", "skills", ".system"), "skill-installer", "name: skill-installer\ndescription: Codex's own installer.");
    await skill(path.join(home, ".gemini", "antigravity-cli", "builtin", "skills"), "swarm", "name: swarm\ndescription: Antigravity's swarm.");
    await skill(path.join(home, ".vscode", "agent-plugins", "host-copilotcli", "1", "skills"), "merge", "name: merge\ndescription: VS Code's session merge.");
    const note = await skillsNote("claude", cwd, home);
    assert.match(note, /- mine:/);
    assert.match(note, /- installed:/);
    for (const name of ["canvas", "skill-installer", "swarm", "merge"]) assert.doesNotMatch(note, new RegExp(`- ${name}\\b`), `${name} is another tool's built-in`);
  } finally {
    await rm(home, { recursive: true, force: true });
    await rm(cwd, { recursive: true, force: true });
  }
});

test("a plugin's many skills go by name alone, while the person's own and the project's keep what each is for", async () => {
  // 2026-12-26: one marketing plugin's 49 descriptions were half of what Codex was handed with every thread.
  const home = await mkdtemp(path.join(tmpdir(), "friday-skills-home-"));
  const cwd = await mkdtemp(path.join(tmpdir(), "friday-skills-repo-"));
  try {
    const plugins = path.join(home, ".claude", "plugins");
    const plugin = (name: string) => path.join(plugins, "cache", "mk", name, "1.0.0");
    const names = ["a", "b", "c", "d", "e", "f", "g"];
    for (const n of names) {
      await skill(path.join(plugin("big"), "skills"), `big-${n}`, `name: big-${n}\ndescription: Bundled ${n}.`);
      await skill(path.join(home, ".claude", "skills"), `own-${n}`, `name: own-${n}\ndescription: Own ${n}.`);
      // In a folder of the repository's that is itself called plugins.
      await skill(path.join(cwd, "plugins", ".claude", "skills"), `repo-${n}`, `name: repo-${n}\ndescription: Repo ${n}.`);
    }
    await skill(path.join(plugin("small"), "skills"), "little", "name: little\ndescription: One of few.");
    await writeFile(
      path.join(plugins, "installed_plugins.json"),
      JSON.stringify({ version: 2, plugins: { "big@mk": [{ scope: "user", installPath: plugin("big") }], "small@mk": [{ scope: "user", installPath: plugin("small") }] } }),
    );
    const note = (await skillsNote("codex", cwd, home)).replaceAll(path.sep, "/");
    const line = note.split("\n").find((l) => l.includes("/big/")) ?? "";
    for (const n of names) {
      assert.match(line, new RegExp(`big-${n}\\b`), "every bundled skill is still named, beside the folder it is in");
      assert.match(note, new RegExp(`- own-${n}: Own ${n}\\.`));
      assert.match(note, new RegExp(`- repo-${n}: Repo ${n}\\.`));
    }
    assert.doesNotMatch(note, /Bundled/);
    assert.match(note, /- little: One of few\./, "a small plugin costs little, so it keeps its description");
  } finally {
    await rm(home, { recursive: true, force: true });
    await rm(cwd, { recursive: true, force: true });
  }
});
