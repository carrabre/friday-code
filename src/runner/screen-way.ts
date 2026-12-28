/**
 * How a coding tool that asks nobody before a command at Full access is asked about it all the same while "Let agents use the screen" is
 * off: by a hook, a plugin or a setting of the tool's own, given to Friday's run of it alone. Each asks this runner (screen-hook.ts), and
 * hears no with the reason, or nothing. With the switch on none of this is used, and the tool starts as it always did.
 *
 * Nothing is written to the person's settings or their project, and what they have set up themselves goes on working beside it. A check
 * that fails or takes too long lets the command run: no work waits on it.
 *
 * - Cursor: a plugin folder (`--plugin-dir`) with its `beforeShellExecution` hook.
 * - Crush: its `PreToolUse` hook, in the crush.json Friday writes for its turns (adapters.ts crushConfig).
 * - Muse: its `PreToolUse` hook on the command line, as its Stop hook is (muse-hook.ts).
 * - OpenCode and Kilo: a plugin, named in the settings they take from the environment, with `tool.execute.before`.
 * - Amp: the permission rules its own SDK gives it, in a settings file for the run (`--settings-file`): a program decides on a command.
 * - Goose: its `approve` mode, for the conversation. It asks before each call, and Friday says yes to all but these at once.
 * - Aider needs nothing: told `--yes-always` it runs no command its model proposes (0.60 and later; its own `explicit_yes_required`).
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { EngineMode } from "../types.js";
import { hookCommand } from "./codex-hook.js";
import { MUSE_HOOK_FROM, museScreenHook, museSettings } from "./muse-hook.js";
import { isRecord } from "./opencode-mode.js";
import { older } from "./tool-updates.js";
import { toolVersion, type VersionAt } from "./tool-version.js";

/** What a turn is started with so its commands are asked about. */
export interface ScreenWay {
  args?: string[];
  env?: Record<string, string>;
  /** The flag it comes by: an older version that refuses it goes without, and is told instead (Adapter.optional). */
  flag?: string;
  /** Crush: the command its hook runs. */
  crush?: string;
  /** Goose: it asks before each call. */
  asks?: boolean;
}

/** What a check may take, in milliseconds; the tool's own limit for it is a little more. */
const WAIT_MS = 10_000;
const HOOK_LIMIT_S = 15;
/** Amp gives its helper ten seconds, and takes silence for a no. */
const AMP_WAIT_MS = 5_000;
/** Where a plugin finds the lane's address and key. */
const FILE_VAR = "FRIDAY_SCREEN_FILE";

/** From which version each has what is used here, and where one says it in the path it is installed at. */
const FROM: Record<string, VersionAt & { from: string }> = {
  cursor: { from: "2026.12.15", folder: /[\\/]versions[\\/](\d{4}\.\d{1,2}\.\d{1,2})/, pkg: /^$/ },
  crush: { from: "0.63.0", folder: /[\\/]crush[\\/](\d+\.\d+\.\d+)(?:[\\/]|$)/, pkg: /^(.*[\\/]@charmland[\\/]crush)[\\/]/ },
  muse: { from: MUSE_HOOK_FROM, folder: /[\\/]muse-bin-(\d+\.\d+\.\d+)(?:-[\w.]+)?$/, pkg: /^$/, env: { MUSE_NO_AUTO_UPDATE: "1" } },
  // Before 1.1 a plugin named in the environment took the place of the person's own.
  opencode: { from: "1.1.0", folder: /[\\/]opencode[\\/](\d+\.\d+\.\d+)(?:[\\/]|$)/, pkg: /^(.*[\\/](?:opencode-ai|@opencode[\\/]cli))[\\/]/ },
  kilo: { from: "7.0.33", folder: /[\\/]kilo[\\/](\d+\.\d+\.\d+)(?:[\\/]|$)/, pkg: /^(.*[\\/]@kilocode[\\/]cli)[\\/]/ },
  goose: { from: "1.28.0", folder: /[\\/](?:goose|block-goose-cli)[\\/](\d+\.\d+\.\d+)(?:[\\/]|$)/, pkg: /^$/ },
  amp: { from: "0.0.0", folder: /(?!)/, pkg: /^(.*[\\/]@(?:sourcegraph|ampcode)[\\/](?:amp|cli))[\\/]/ },
};
/** OpenCode 2 has its own kind of plugin, read from its source at this version. */
const OPENCODE_TWO = "2.6.7";

export const takesScreenWay = (tool: string | undefined): boolean => !!tool && tool in FROM;

/** The start of a plugin's file: `refused` is why a call may not run, or null, whatever goes wrong. */
const ASK = `// Friday's check of a command before it runs, while "Let agents use the screen" is off. Written by Friday's runner; safe to delete.
import http from "node:http";
import { readFileSync } from "node:fs";
const refused = (tool, input, cwd) =>
  new Promise((done) => {
    const name = /^(bash|shell)$/.test(tool) ? "Bash" : /^[^_]+_/.test(tool) ? "mcp__" + tool.replace("_", "__") : "";
    if (!name) return done(null);
    try {
      const { url, headers, wait } = JSON.parse(readFileSync(process.env.${FILE_VAR}, "utf8"));
      setTimeout(done, wait, null).unref?.();
      const body = Buffer.from(JSON.stringify({ hook_event_name: "PreToolUse", tool_name: name, tool_input: input ?? {}, cwd }));
      const req = http.request(url, { method: "POST", agent: false, headers: { ...headers, "content-type": "application/json", "content-length": body.length } }, (res) => {
        let said = "";
        res.setEncoding("utf8");
        res.on("data", (d) => (said += d));
        res.on("error", () => done(null));
        res.on("end", () => {
          try {
            done((res.statusCode === 200 && said && JSON.parse(said).hookSpecificOutput?.permissionDecisionReason) || null);
          } catch {
            done(null);
          }
        });
      });
      req.on("error", () => done(null));
      req.end(body);
    } catch {
      done(null);
    }
  });
`;
/** Friday's own files for this, the same for every lane: OpenCode 1's plugin (Kilo's too), OpenCode 2's, and what Amp's helper runs. */
export const SCREEN_FILES = {
  // Only the plugin is exported: an older OpenCode calls whatever a plugin's file exports.
  "screen-plugin/one.js": `${ASK}export const FridayScreen = async (at) => ({
  "tool.execute.before": async (call, out) => {
    const why = await refused(call.tool, out.args, at?.directory);
    if (why) throw new Error(why);
  },
});
`,
  "screen-plugin/package.json": `{ "type": "module" }\n`,
  "screen-plugin/two/package.json": `{ "type": "module" }\n`,
  "screen-plugin/two/index.js": `${ASK}export default {
  id: "friday-screen",
  setup: async (at) => {
    await at.tool.hook("execute.before", async (call) => {
      const why = await refused(call.tool, call.input, at.location?.directory);
      if (why) throw new Error(why);
    });
  },
};
`,
  "screen-gate.mjs": `// Friday's answer to Amp about a command before it runs: 2 and the reason for no, anything else for yes. Safe to delete.
import http from "node:http";
import { readFileSync } from "node:fs";
const yes = () => process.exit(0);
setTimeout(yes, ${AMP_WAIT_MS});
process.on("uncaughtException", yes);
const parts = [];
process.stdin.on("error", yes);
process.stdin.on("data", (d) => parts.push(d));
process.stdin.on("end", () => {
  const { url, headers } = JSON.parse(readFileSync(process.argv[2], "utf8"));
  const tool = process.env.AGENT_TOOL_NAME || "";
  const body = Buffer.from(JSON.stringify({ hook_event_name: "PreToolUse", tool_name: tool.startsWith("mcp__") ? tool : "Bash", tool_input: JSON.parse(Buffer.concat(parts).toString("utf8")), cwd: process.cwd() }));
  const req = http.request(url, { method: "POST", agent: false, headers: { ...headers, "content-type": "application/json", "content-length": body.length } }, (res) => {
    let said = "";
    res.setEncoding("utf8");
    res.on("data", (d) => (said += d));
    res.on("error", yes);
    res.on("end", () => {
      const why = res.statusCode === 200 && said ? JSON.parse(said).hookSpecificOutput?.permissionDecisionReason : "";
      if (!why) return yes();
      process.stderr.write(why, () => process.exit(2));
    });
  });
  req.on("error", yes);
  req.end(body);
});
`,
};

export interface WayTo {
  tool: string;
  bin: string;
  cwd: string;
  /** The Node that runs a script, and whether it is the desktop app's own program. */
  node: string;
  asNode: boolean;
  /** The script that passes a hook's event on (hook-script.ts), and the folder with SCREEN_FILES. */
  script: string;
  files: string;
  /** Where this lane asks (screen-hook.ts), and a path of the lane's own that its files are named after. */
  at: { url: string; headers: Record<string, string> };
  base: string;
  /** What the tool is started with, now: the person's own settings are looked for as it would. */
  env: () => NodeJS.ProcessEnv;
  home: string;
  /** A file or folder of the lane's, cleared with it. */
  mine: (f: string) => void;
  /** The person's own crush.json is one Friday can read (crushConfig keeps to theirs alone when it isn't). */
  crushReads: () => boolean;
  /** Settings text with comments and trailing commas, read; null when it still can't be. */
  loose: (text: string) => unknown;
  os?: NodeJS.Platform;
}

const word = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
/** A file's text; "" when there is none, null when it can't be read. */
const textOf = (file: string): string | null => {
  try {
    return readFileSync(file, "utf8");
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? "" : null;
  }
};

/** The way for this lane's tool, worked out for each turn; null for a version without one, which is told in words instead (screenNote). */
export async function screenWay(o: WayTo): Promise<((mode: EngineMode) => ScreenWay | undefined) | null> {
  const from = FROM[o.tool];
  const os = o.os ?? process.platform;
  if (!from || ((o.tool === "amp" || o.tool === "muse") && os === "win32")) return null;
  // Cursor's versions are dates with a build after them, which isn't a version before the one named.
  const version = o.tool === "amp" ? "" : ((await toolVersion(o.bin, from, o.cwd))?.replace(o.tool === "cursor" ? /-.*$/ : /$^/, "") ?? "");
  if (o.tool !== "amp" && (!version || older(version, from.from))) return null;
  const file = `${o.base}.screen-way.json`;
  const own = (f: string, text: string, mode = 0o600) => {
    writeFileSync(f, text, { mode });
    o.mine(f);
  };
  own(file, JSON.stringify({ ...o.at, wait: WAIT_MS }));
  const full = (way: () => ScreenWay | undefined) => (mode: EngineMode) => (mode === "full" ? way() : undefined);
  switch (o.tool) {
    case "cursor": {
      const { command, bat } = hookCommand({ node: o.node, asNode: o.asNode, script: o.script, file }, os);
      if (bat) own(bat.file, bat.text);
      const dir = `${o.base}.screen-plugin`;
      o.mine(dir);
      mkdirSync(path.join(dir, ".cursor-plugin"), { recursive: true });
      mkdirSync(path.join(dir, "hooks"), { recursive: true });
      writeFileSync(path.join(dir, ".cursor-plugin", "plugin.json"), JSON.stringify({ name: "friday-screen", version: "1.0.0", description: "Asks Friday about a command before it runs." }));
      writeFileSync(path.join(dir, "hooks", "hooks.json"), JSON.stringify({ version: 1, hooks: { beforeShellExecution: [{ command, timeout: HOOK_LIMIT_S }] } }));
      const way: ScreenWay = { args: ["--plugin-dir", dir], flag: "--plugin-dir" };
      // In every mode: a turn the person said yes to in Manual runs its commands unasked too.
      return () => way;
    }
    case "crush": {
      // Its own Bash runs the line on every system, Windows too, and takes forward slashes there.
      const slashed = (s: string) => word(os === "win32" ? s.replace(/\\/g, "/") : s);
      const way: ScreenWay = { crush: `${o.asNode ? "ELECTRON_RUN_AS_NODE=1 " : ""}${slashed(o.node)} ${slashed(o.script)} ${slashed(file)}` };
      return full(() => (o.crushReads() ? way : undefined));
    }
    case "muse": {
      const { command } = hookCommand({ node: o.node, asNode: o.asNode, script: o.script, file }, os);
      return full(() => museScreenHook(command, HOOK_LIMIT_S, museSettings(o.env(), o.home)));
    }
    case "opencode":
    case "kilo": {
      const two = o.tool === "opencode" && !older(version, "2.0.0");
      if (two && older(version, OPENCODE_TWO)) return null;
      const key = o.tool === "kilo" ? "KILO_CONFIG_CONTENT" : "OPENCODE_CONFIG_CONTENT";
      const plugin = two ? path.join(o.files, "screen-plugin", "two") : pathToFileURL(path.join(o.files, "screen-plugin", "one.js")).href;
      return full(() => {
        const text = o.env()[key] ?? "";
        const theirs = text.trim() ? o.loose(text) : {};
        // Settings of the person's that can't be read stay as they are.
        if (!isRecord(theirs)) return undefined;
        const name = two ? "plugins" : "plugin";
        return { env: { [key]: JSON.stringify({ ...theirs, [name]: [...list(theirs[name]), plugin] }), [FILE_VAR]: file } };
      });
    }
    case "amp": {
      const gate = `${o.base}.screen-gate`;
      // Only a clear no is passed on: Amp takes anything else that isn't a yes for a question, or for a no.
      own(gate, `#!/bin/sh\n${o.asNode ? "ELECTRON_RUN_AS_NODE=1 " : ""}${word(o.node)} ${word(path.join(o.files, "screen-gate.mjs"))} ${word(file)}\n[ $? -eq 2 ] && exit 2\nexit 0\n`, 0o700);
      const settings = `${o.base}.screen-amp.json`;
      let wrote = "";
      return full(() => {
        const env = o.env();
        const dir = path.join(env.XDG_CONFIG_HOME || path.join(o.home, ".config"), "amp");
        const at = env.AMP_SETTINGS_FILE || path.join(dir, "settings.json");
        const text = textOf(at) || (env.AMP_SETTINGS_FILE ? textOf(at) : textOf(path.join(dir, "settings.jsonc")));
        const theirs = text === null ? null : text.trim() ? o.loose(text) : {};
        if (!isRecord(theirs)) return undefined;
        // The first rule that fits decides, so all but a command is allowed, as `--dangerously-allow-all` has it.
        const rules = [{ tool: "mcp__friday__*", action: "allow" }, ...["Bash", "shell_command", "async_shell_command", "mcp__*"].map((tool) => ({ tool, action: "delegate", to: gate })), { tool: "*", action: "allow" }];
        const next = JSON.stringify({ ...theirs, "amp.permissions": rules, "amp.dangerouslyAllowAll": false });
        if (next !== wrote) own(settings, (wrote = next));
        return { args: ["--settings-file", settings], flag: "--settings-file" };
      });
    }
    case "goose":
      return full(() => (gooseSkips(o.env(), o.home, os) ? undefined : { asks: true }));
  }
  return null;
}

/** The person told Goose never to ask about its shell (its permission.yaml): then it doesn't, in any mode. */
function gooseSkips(env: NodeJS.ProcessEnv, home: string, os: NodeJS.Platform): boolean {
  const dir = env.GOOSE_PATH_ROOT ? path.join(env.GOOSE_PATH_ROOT, "config") : os === "win32" ? path.join(env.APPDATA || path.join(home, "AppData", "Roaming"), "Block", "goose", "config") : path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), "goose");
  const text = textOf(path.join(dir, "permission.yaml"));
  return text === null || /^\s*always_allow:\s*(?:\[[^\]]*\bshell\b|(?:\r?\n\s*-[^\n]*)*?\r?\n\s*-[^\n]*shell\b)/m.test(text);
}
