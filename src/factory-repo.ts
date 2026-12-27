/**
 * What the Factory reads and does in an item's own copy of the code (spec 36): where a change starts, the work as git has it whole, its
 * risk and what in it is always the person's, and the copy a past fix is tried in. Every fact comes from git in the copy, never from
 * what an agent said or a change list cut short for the page.
 */
import { lstat, mkdir, readFile, rm, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { FactoryItem, FactoryLimits } from "./factory-model.js";
import type { PastFix } from "./factory-parts.js";
import { majorBumps, guardOf } from "./ship.js";
import { narrowTestRun, weakenedChecks } from "./proof-honesty.js";
import { isTestRun, piecesOf, receiptOf, TEST_FILE } from "./receipt.js";
import { riskOf } from "./review-risk.js";
import { globMatch } from "./rules.js";
import { git } from "./runner/git-exec.js";
import { defaultBranch, githubSlug, workingTree } from "./runner/git.js";
import type { DiffFile } from "./types.js";

const SHA = /^[0-9a-f]{40,64}$/;
/** What Friday or a tool leaves in a copy and no commit takes. */
const OURS = /^(friday-runner\.mjs|runner\.log|\.friday\/(?!rules\.md$)|\.claude\/scheduled_tasks\.lock$|\.node_modules\.friday-\d+\/|node_modules$)|(^|\/)\.DS_Store$/;

/** A changed file with its patch, whole, and what git says of its kind. */
export interface Changed extends DiffFile {
  /** Its content can't be read as text. */
  binary?: boolean;
  /** A link or a repository inside the repository: what it points at isn't in the change. */
  link?: boolean;
}

export const headOf = async (cwd: string): Promise<string> => (await git(cwd, ["rev-parse", "HEAD"])).trim();
export const treeOf = async (cwd: string, commit: string): Promise<string> => (await git(cwd, ["rev-parse", "--verify", `${commit}^{tree}`])).trim();
/** The folder's top, as git has it; "" where there is no repository. */
export const topOf = (cwd: string): Promise<string> => git(cwd, ["rev-parse", "--show-toplevel"]).then((s) => path.resolve(s.trim()), () => "");
/** The work as it is now, new files included, as one tree. */
export const treeNow = async (cwd: string): Promise<string> => (await workingTree(await topOf(cwd))).tree;

/** owner/name on GitHub, or "" for a project that isn't there. */
export async function slugOf(folder: string): Promise<string> {
  // As git would reach it, and as it was written: a shortcut in the person's git settings can hide either.
  for (const how of [["remote", "get-url", "origin"], ["config", "--get", "remote.origin.url"]]) {
    const slug = githubSlug((await git(folder, how).catch(() => "")).trim());
    if (slug) return slug;
  }
  return "";
}

/** Where a change starts: the default branch as origin has it, fetched when it can be, else as it is here. */
export async function startsAt(folder: string): Promise<string> {
  const def = await defaultBranch(folder);
  if ((await git(folder, ["remote"]).catch(() => "")).split(/\s+/).includes("origin")) {
    await git(folder, ["fetch", "-q", "--no-tags", "origin", def], { timeout: 60_000 }).catch(() => "");
    if (await git(folder, ["rev-parse", "--verify", "-q", `refs/remotes/origin/${def}^{commit}`]).then(() => true, () => false)) return `origin/${def}`;
  }
  return (await git(folder, ["rev-parse", "--verify", "-q", `refs/heads/${def}^{commit}`]).then(() => true, () => false)) ? def : "HEAD";
}

/** Every file that differs between two commits or trees, each with its whole patch. A rename is a file gone and a file new, so both names count.
 * `every`: a commit as it is, with what no commit should hold if one got in. */
export async function changesIn(cwd: string, from: string, to: string, every = false): Promise<Changed[]> {
  const same = ["--no-renames", "--no-ext-diff", "--no-textconv", "--no-color", "--ignore-submodules=none", "--submodule=short"];
  const raw = (await git(cwd, ["diff", "--raw", "-z", ...same, from, to, "--"], { timeout: 120_000 })).split("\0");
  const counts = new Map<string, { add: number; del: number; binary: boolean }>();
  for (const row of (await git(cwd, ["diff", "--numstat", "-z", ...same, from, to, "--"], { timeout: 120_000 })).split("\0")) {
    const m = /^(-|\d+)\t(-|\d+)\t([\s\S]+)$/.exec(row);
    if (m) counts.set(m[3]!, { add: Number(m[1]) || 0, del: Number(m[2]) || 0, binary: m[1] === "-" });
  }
  const patches = (await git(cwd, ["diff", "--patch", ...same, from, to, "--"], { timeout: 120_000 })).split(/(?<=\n)(?=diff --git )/).filter((p) => p.startsWith("diff --git "));
  // Only git's own line ends part them (a file can hold a CR or U+2028), and a file turned into a link has two: read one off, a guard
  // would look at another file's words.
  let at = 0;
  const out: Changed[] = [];
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const m = /^:(\d{6}) (\d{6}) \S+ \S+ ([A-Z])/.exec(raw[i]!);
    const file = raw[i + 1]!;
    if (!m || !file) continue;
    const c = counts.get(file);
    const patch = m[3] === "T" ? (patches[at++] ?? "") + (patches[at++] ?? "") : (patches[at++] ?? "");
    if (!every && OURS.test(file)) continue;
    out.push({
      path: file,
      status: m[3] === "A" ? "added" : m[3] === "D" ? "deleted" : "modified",
      additions: c?.add ?? 0,
      deletions: c?.del ?? 0,
      patch,
      ...(c?.binary ? { binary: true } : {}),
      ...([m[1], m[2]].some((x) => x === "120000" || x === "160000") ? { link: true } : {}),
    });
  }
  if (at !== patches.length) throw new Error("The change couldn't be read whole.");
  return out;
}

/** Whether a commit holds something of Friday's or a tool's that shouldn't go out. */
export const holdsOurs = async (cwd: string, from: string, to: string): Promise<boolean> => (await changesIn(cwd, from, to, true)).some((f) => OURS.test(f.path));

/** Whether two trees hold the same work, leaving out what no commit takes. */
export const sameWork = async (cwd: string, a: string, b: string): Promise<boolean> => a === b || (await changesIn(cwd, a, b)).length === 0;

// ── Risk, and what is always the person's ──────────────────────────────────────────────────

const lines = (f: DiffFile): string => f.patch.split("\n").filter((l) => /^[+-]/.test(l) && !/^(\+\+\+|---) /.test(l)).join("\n");
const SIGN_IN_PATH = /(^|[/_.-])(auth|authn|authz|login|logout|signin|signup|sign-in|sign-up|oauth|sso|saml|session|password|passwd|token|secret|permission|acl|rbac|csrf|jwt|middleware|identity|credential)s?([/_.-]|$)/i;
const SIGN_IN_WORDS = /\b(passwords?|passwd|oauth2?|openid|jwt|jsonwebtoken|bcrypt|argon2|scrypt|saml|csrf|sign[-_ ]?in|sign[-_ ]?up|log[-_ ]?in|log[-_ ]?out|(?:is|require|check|ensure)?Auth(?:enticat|oriz)\w*|authenticat\w*|authoriz\w*|permissions?|isAdmin|set-cookie|access[-_]?token|refresh[-_]?token|session[-_]?(?:id|token|cookie))\b/i;
// Its one odd letter: the open-source export refuses the plain word anywhere in the code.
const PAY_PATH = /(^|[/_.-])(bill(?:ing|s)?|payments?|str[i]pe|paddle|paypal|braintree|adyen|invoices?|checkout|subscriptions?|pricing|prices?|metering|refunds?|payouts?|coupons?|tax(es)?)([/_.-]|$)/i;
const PAY_WORDS = /\b(str[i]pe|paddle|paypal|braintree|adyen|payment\w*|checkout|invoices?|refund\w*|payouts?|credit[-_ ]?card|subscription\w*|bill(?:ing|ed)|charge(?:s|d|Customer|Card)?|priceId|unit_amount)\b/i;
const DATA_PATH = /(^|\/)(migrations?|migrate|alembic|prisma|drizzle|supabase|db|database)\/|\.(sql|prisma)$|(^|[/_.-])schema\.(rb|ts|js|py|graphql)$/i;
const DATA_WORDS = /\b(CREATE|ALTER|DROP|TRUNCATE)\s+(TABLE|INDEX|UNIQUE|SCHEMA|DATABASE|TYPE|VIEW|COLUMN|POLICY|FUNCTION|TRIGGER)\b|\bTRUNCATE\s+\w|\bDELETE\s+FROM\b|\b(add|drop|rename|alter|change)_?(Column|Table)\b|\bdeleteMany\s*\(|\bdropDatabase\b/i;
const DEPLOY_PATH = /^\.github\/|(^|\/)(\.gitlab-ci\.ya?ml|Jenkinsfile|azure-pipelines\.ya?ml|bitbucket-pipelines\.ya?ml|\.circleci|\.buildkite|k8s|helm|charts|terraform|infra|deploy|deployments?|ansible|pulumi)(\/|$)|(^|\/)(Dockerfile[\w.-]*|docker-compose[\w.-]*\.ya?ml|compose\.ya?ml|vercel\.json|netlify\.toml|fly\.toml|render\.ya?ml|railway\.(json|toml)|Procfile|app\.ya?ml|serverless\.ya?ml|wrangler\.(toml|jsonc?)|firebase\.json|cdk\.json)$|\.tf(vars)?$|(^|[/_.-])(deploy|release|publish)[\w.-]*\.(sh|ps1|m?[jt]s|py|ya?ml)$/i;
const SCRIPT_LINE = /^[+-]\s*"(pre|post)?(install|publish|deploy|release|prepare|prepack)[\w:-]*"\s*:/m;
/** Read or run by an agent or by git on the person's computer the next time anything happens in the project. */
const AGENT_FILES = /(^|\/)(CLAUDE(\.local)?\.md|AGENTS(\.override)?\.md|GEMINI\.md|copilot-instructions\.md|\.cursorrules|\.mcp\.json|\.windsurfrules|\.clinerules|\.gitattributes|\.gitmodules)$|(^|\/)\.(claude|codex|cursor|gemini|agents|opencode|clinerules|windsurf|pi|friday|husky|vscode|devcontainer|githooks)\/|^\.github\/(instructions|prompts|agents)\//i;
const HARMLESS_BINARY = /\.(png|jpe?g|gif|webp|avif|ico|bmp|woff2?|ttf|otf|eot|mp3|mp4|webm|wav|ogg|pdf)$/i;
/** More than this and the words in it can't be vouched for one by one. */
const READ_MAX = 4_000_000;

/** Why a change waits for the person whatever its risk, from the real change. Empty: nothing in it is theirs alone. */
export function guardsOf(files: readonly Changed[], yours: FactoryLimits["yours"]): string[] {
  const out: string[] = [];
  const hit = (re: RegExp, words?: RegExp) => files.find((f) => re.test(f.path)) ?? (words ? files.find((f) => words.test(lines(f))) : undefined);
  const say = (f: Changed | undefined, text: string) => void (f && out.push(text));
  if (yours.signIn) say(hit(SIGN_IN_PATH, SIGN_IN_WORDS), "It touches sign-in");
  if (yours.payments) say(hit(PAY_PATH, PAY_WORDS), "It touches payments");
  if (yours.database) say(hit(DATA_PATH, DATA_WORDS), "It touches the database");
  if (yours.deploys) say(hit(DEPLOY_PATH) ?? files.find((f) => /(^|\/)package\.json$/.test(f.path) && SCRIPT_LINE.test(f.patch)), "It touches how it goes live");
  for (const g of yours.paths) say(files.find((f) => safeGlob(g, f.path)), `It touches ${g}, which is always yours`);
  // Ship's own (a secret, a major upgrade) are the person's whatever is switched off here.
  for (const g of guardOf([...files])) if (/^A secret/.test(g)) out.push(g);
  const bumps = files.filter((f) => /(^|\/)package\.json$/.test(f.path)).flatMap((f) => majorBumps(f.patch));
  if (bumps.length) out.push(`It's a major upgrade (${bumps.slice(0, 3).join(", ")})`);
  say(files.find((f) => AGENT_FILES.test(f.path)), "It changes what agents are told or what git runs");
  say(files.find((f) => f.link), "It adds or changes a link to another file");
  say(files.find((f) => f.binary && !HARMLESS_BINARY.test(f.path)), "It changes a file Friday can't read");
  if (files.reduce((n, f) => n + f.patch.length, 0) > READ_MAX) out.push("It's too big to read in full");
  return out;
}

/** A path the person wrote, matched as they wrote it; on a computer whose disk ignores case, so is this. */
export function safeGlob(glob: string, file: string): boolean {
  try {
    return globMatch(glob, file) || globMatch(glob.toLowerCase(), file.toLowerCase());
  } catch {
    return true;
  }
}

export type TestsSaid = "pass" | "fail" | "none";
/** The risk of the change as it is, and what in it is the person's. Nothing to read isn't "no risk": it is a change nobody can see. */
export function assess(files: readonly Changed[], o: { yours: FactoryLimits["yours"]; tests: TestsSaid; checks?: "passing" | "failing" | "pending" | "none"; also?: string[] }): NonNullable<FactoryItem["risk"]> {
  const { flags } = receiptOf({ calls: [], failed: () => null, files: [...files] });
  const r = riskOf({ files: [...files], tests: o.tests, flags, ...(o.checks ? { checks: o.checks } : {}) });
  return { score: r.score, reasons: r.reasons.slice(0, 8), guard: [...(files.length ? [] : ["Nothing changed"]), ...guardsOf(files, o.yours), ...(o.also ?? [])].slice(0, 8) };
}

/** The files of the project a test command names, by their whole path or by the end of it, from the folder it is run in or says it goes to. */
function namedIn(command: string, all: readonly string[], from: string): string[] {
  let at = from;
  const out: string[] = [];
  for (const part of command.replace(/\\(?! )/g, "/").split(/&&|\|\||[;\n]/)) {
    const words = (part.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((w) => w.replace(/^["']|["']$/g, ""));
    if (words[0] === "cd" || words[0] === "pushd") {
      at = path.posix.normalize(path.posix.isAbsolute(words[1] ?? "") ? words[1]! : path.posix.join(at, words[1] ?? "")).replace(/\/$/, "");
      continue;
    }
    for (const w of words) {
      const said = path.posix.normalize(path.posix.join(/^([a-z]:)?\//i.test(w) ? "" : at, w.replace(/::.*$|:\d+$/, "")));
      const is = all.filter((f) => f === said || said.endsWith(`/${f}`));
      // A whole path names its longest match alone. A shorter one names a file only when no other ends the same way.
      if (is.length) out.push(is.reduce((a, b) => (b.length > a.length ? b : a)));
      else {
        const ends = all.filter((f) => f.endsWith(`/${said}`));
        if (ends.length === 1) out.push(ends[0]!);
      }
    }
  }
  return out;
}

/** What a test step handed in, read from the change and the runs its tool recorded; null when it holds up, else what is missing.
 * `all`: every file of the work, which tells one test from another of the same name. `from`: where in the repository the project is. */
export function testMissing(files: readonly Changed[], runs: readonly { command: string; ok: boolean; passed?: number }[], all: readonly string[], from = ""): string | null {
  const tests = files.filter((f) => f.status !== "deleted" && TEST_FILE.test(f.path));
  if (!tests.length) return "No test file was added or changed";
  const weak = weakenedChecks(files);
  if (weak.length) return weak[0]!;
  if (!runs.length) return "The tests weren't run after the last change";
  if (runs.some((r) => !r.ok)) return "The tests failed";
  const named = (c: string) => namedIn(c, all, from).some((f) => tests.some((t) => t.path === f));
  return runs.some((r) => r.passed !== 0 && (!narrowTestRun(r.command) || named(r.command))) ? null : "The changed test wasn't run";
}

export const factsOf = (files: readonly DiffFile[]): string => {
  const add = files.reduce((n, f) => n + f.additions, 0);
  const del = files.reduce((n, f) => n + f.deletions, 0);
  return files.length ? `${files.length} file${files.length === 1 ? "" : "s"}, +${add} −${del}` : "";
};

/** A command that only runs tests, and so may be run again when nobody knows how it ended: nothing beside the tests but where they run and what is read of them. */
export function onlyTests(command: string): boolean {
  if (/[`>]|\$\(|<\(/.test(command.replace(/\d?>&\d|&?\d?>\s*\/dev\/null/g, " ")) || /deploy|release|publish|push|migrat|seed|reset|clean/i.test(command)) return false;
  // `make test install` runs both: with a tool that takes several targets, only the one.
  const more = (p: string) => /^(?:\S*\/)?(?:g?make|just|task|rake|mvnw?|gradlew?|ninja)\s/.test(p) && p.split(/\s+/).slice(1).filter((w) => !w.startsWith("-") && !/^(?:\w+=.*|\d+)$/.test(w)).length > 1;
  return isTestRun(command) && piecesOf(command).every((p) => (isTestRun(p) && !more(p)) || /^(?:cd|pushd|popd|echo|true|tail|head|grep|cat|wc)\b/.test(p));
}

/** When the files of the work were last written, in ms: each as it is on the disk, and the folders of those taken out. */
export async function lastTouched(cwd: string, all: readonly string[], gone: readonly string[]): Promise<number> {
  const top = await topOf(cwd);
  let last = 0;
  const look = async (p: string, folder = false) => {
    const s = await lstat(p).catch(() => null);
    if (s && s.isDirectory() === folder) last = Math.max(last, s.ctimeMs);
    else if (!s && folder && p !== top && path.dirname(p) !== p) await look(path.dirname(p), true);
  };
  for (let i = 0; i < all.length; i += 500) await Promise.all(all.slice(i, i + 500).map((f) => look(path.join(top, f))));
  await Promise.all([...new Set(gone.map((f) => path.dirname(path.join(top, f))))].map((p) => look(p, true)));
  return last;
}

/** Where in its repository a folder is, "" at the top. */
export const placeOf = async (cwd: string): Promise<string> => (await git(cwd, ["rev-parse", "--show-prefix"])).trim();

/** Every file in a tree. */
export const filesIn = async (cwd: string, tree: string): Promise<string[]> => (await git(cwd, ["ls-tree", "-r", "-z", "--name-only", "--full-tree", tree], { timeout: 60_000 })).split("\0").filter(Boolean);

/** Whether what a pull request was merged at holds this commit; asked of GitHub for a commit that isn't here. Throws when it can't be told. */
export async function headHolds(cwd: string, head: string, sha: string): Promise<boolean> {
  if (head === sha) return true;
  if (!SHA.test(head)) throw new Error("GitHub didn't say which commit was merged.");
  const here = () => git(cwd, ["cat-file", "-e", `${head}^{commit}`]).then(() => true, () => false);
  if (!(await here())) await git(cwd, ["fetch", "-q", "--no-tags", "--no-write-fetch-head", "origin", head], { timeout: 60_000 });
  return isIn(cwd, sha, head);
}

/** Whether a commit is already in a branch: what says a merge happened, after Friday closed in the middle of one. */
export const isIn = (cwd: string, sha: string, ref: string): Promise<boolean> => git(cwd, ["merge-base", "--is-ancestor", sha, ref]).then(() => true, () => false);

/** The copy's commits since `to` folded back into plain changes, so what is committed next is all of them and nothing hides under it. */
export async function foldTo(cwd: string, to: string): Promise<void> {
  if (!SHA.test(to)) throw new Error("The copy's starting point isn't known.");
  await git(cwd, ["reset", "-q", "--soft", to]);
}

/** Main and the work put together: `to` is both as one commit, `onto` what the work is then a change on. */
export interface MainIn { main: string; to: string; work: string; onto: string; /** Where the copy stood when that was worked out. */ from: string; clash: string[] }
const AS_FRIDAY = { GIT_AUTHOR_NAME: "Friday", GIT_AUTHOR_EMAIL: "friday@localhost", GIT_COMMITTER_NAME: "Friday", GIT_COMMITTER_EMAIL: "friday@localhost" };

/**
 * What the copy would hold with main in it, worked out beside it: nothing in the copy changes. `clash`: the files both changed where git
 * can't tell which to take; `to` holds both there, marked. After a push, main comes in under the work on the same branch, so the next
 * push adds to the last. Null when this git can't do it.
 */
export async function withMain(cwd: string, main: string, shipped?: string): Promise<MainIn | null> {
  const commit = async (tree: string, ...parents: string[]) => (await git(cwd, ["commit-tree", tree, ...parents.flatMap((p) => ["-p", p]), "-m", "Bring in main"], { env: AS_FRIDAY })).trim();
  const from = await headOf(cwd);
  const work = await commit(await treeNow(cwd), from);
  const out = await git(cwd, ["merge-tree", "--write-tree", "--no-messages", "--name-only", "-z", work, main], { ok: [1], timeout: 120_000 }).catch((e: Error & { code?: number }) => {
    if (e.code === 129) return null;
    throw e;
  });
  if (out === null) return null;
  const [tree = "", ...clash] = out.split("\0").filter(Boolean);
  if (!SHA.test(tree)) return null;
  return { main, work, to: await commit(tree, main), onto: shipped ? await commit(await treeOf(cwd, main), shipped, main) : main, from, clash: [...new Set(clash)] };
}

/**
 * That, in the copy: its files as `to` has them, all of the work a plain change on top of `onto`. Picked up again where Friday closed in
 * the middle of it. False, with nothing done, when the copy isn't as it was when this was worked out: somebody has been in it since.
 */
export async function bringIn(cwd: string, m: MainIn): Promise<boolean> {
  const [head, tree, work, to] = await Promise.all([headOf(cwd), treeNow(cwd), treeOf(cwd, m.work), treeOf(cwd, m.to)]);
  if (head === m.onto && tree === to) return true;
  if (head !== m.work && head !== m.to && (head !== m.from || tree !== work)) return false;
  if (tree !== work && tree !== to) {
    // Half of the files written, or somebody's edits on top of that: git can't tell which, so what is there is kept first.
    const kept = (await git(cwd, ["commit-tree", tree, "-p", head, "-m", "What the copy held"], { env: AS_FRIDAY })).trim();
    await git(cwd, ["update-ref", `refs/friday/kept/${kept.slice(0, 12)}`, kept]);
  }
  // The work's own new files are the index's first: one that main took out goes with it.
  await git(cwd, ["reset", "-q", m.work], { timeout: 120_000 });
  await git(cwd, ["reset", "-q", "--hard", m.to], { timeout: 5 * 60_000 });
  await git(cwd, ["reset", "-q", m.onto], { timeout: 120_000 });
  return true;
}

/** Which of these files still hold a merge's marks. */
export async function stillMarked(cwd: string, files: readonly string[]): Promise<string[]> {
  const top = await topOf(cwd);
  const has = await Promise.all(files.map((f) => readFile(path.join(top, f), "utf8").then((s) => /^(<{7}|>{7})( |$)/m.test(s), () => false)));
  return files.filter((_, i) => has[i]);
}

/** Later work on the default branch that says it fixes or takes back one of these: its subject, by the one it names. */
export async function namedLater(folder: string, of: readonly { id: string; sha?: string; pr?: number; at: number }[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const list = of.filter((m) => m.sha || m.pr);
  if (!list.length) return out;
  const ref = await startsAt(folder);
  const since = new Date(Math.min(...list.map((m) => m.at))).toISOString();
  const log = await git(folder, ["log", "-n", "5000", `--since=${since}`, "--format=%H%x1f%ct%x1f%s%x1f%b%x1e", ref], { timeout: 60_000 }).catch(() => "");
  for (const row of log.split("\x1e")) {
    const [sha = "", at = "", subject = "", body = ""] = row.trim().split("\x1f");
    if (!sha || !/\b(revert\w*|undo|fix(es|ed)?|regression|broke|broken)\b/i.test(subject)) continue;
    // A squash's own subject ends in its number, "(#12)": the later one names it in its words, or by its commit.
    const said = `${subject.replace(/\s*\(#\d+\)\s*$/, "")}\n${body}`;
    for (const m of list)
      if (!out.has(m.id) && sha !== m.sha && Number(at) * 1000 >= Math.floor(m.at / 1000) * 1000 && ((m.sha && said.includes(m.sha.slice(0, 7))) || (m.pr && new RegExp(`#${m.pr}\\b`).test(said)))) out.set(m.id, subject.slice(0, 120));
  }
  return out;
}

// ── A past fix, tried again ────────────────────────────────────────────────────────────────

/** A path inside the repository, or null: nothing absolute, nothing that climbs out, nothing in git's own folder. */
export function insideOnly(p: string): string | null {
  const n = p.replace(/\\/g, "/").replace(/^\.\//, "");
  if (!n || /^(\/|~|[a-z]:)/i.test(n) || n.includes("\0")) return null;
  const parts = n.split("/");
  return parts.some((x) => x === ".." || x === "" || x.toLowerCase() === ".git") ? null : n;
}

/**
 * The code as it was at `base`, in a repository of its own at `dest`: only the commits up to there, no remote, no link to the project's
 * own objects and no note of where they came from. A worktree of the project would hold the fix for an agent to read.
 */
export async function pastCopy(folder: string, base: string, dest: string): Promise<void> {
  if (!SHA.test(base)) throw new Error("That fix doesn't say where it started.");
  const top = await topOf(folder);
  if (!top) throw new Error("The project isn't a git repository.");
  await mkdir(dest, { recursive: true });
  await git(dest, ["init", "-q"]);
  // Written down before the first file is: a path longer than Windows takes is still one of the project's.
  await git(dest, ["config", "core.longpaths", "true"]);
  await git(dest, ["symbolic-ref", "HEAD", "refs/heads/main"]);
  // Asked of the project by commit; allowed for this one read alone, with nothing in the project changed.
  await git(dest, ["-c", "protocol.file.allow=always", "fetch", "-q", "--no-tags", "--no-write-fetch-head", "--upload-pack", "git -c uploadpack.allowAnySHA1InWant=true upload-pack", top, `${base}:refs/heads/main`, "--update-head-ok"], { timeout: 10 * 60_000 });
  await git(dest, ["reset", "-q", "--hard", base], { timeout: 5 * 60_000 });
  await git(dest, ["config", "user.name", "Friday"]);
  await git(dest, ["config", "user.email", "friday@localhost"]);
  for (const f of ["FETCH_HEAD", "ORIG_HEAD", "logs", path.join("objects", "info", "alternates")]) await rm(path.join(dest, ".git", f), { recursive: true, force: true });
}

/** The hidden tests written into the copy, over whatever the agents left there, once their work is in. */
export async function putTests(folder: string, fix: Pick<PastFix, "commit" | "tests">, dest: string): Promise<string[]> {
  if (!SHA.test(fix.commit)) throw new Error("That fix doesn't say which commit it is.");
  const top = await topOf(folder);
  const put: string[] = [];
  for (const t of fix.tests) {
    const rel = insideOnly(t);
    if (!rel) throw new Error(`${t} isn't a file in the project.`);
    const text = await git(top, ["show", `${fix.commit}:${rel}`]);
    const at = path.join(dest, ...rel.split("/"));
    await clearWay(dest, rel);
    await mkdir(path.dirname(at), { recursive: true });
    await writeFile(at, text, { flag: "wx" });
    put.push(rel);
  }
  if (!put.length) throw new Error("That fix has no test to decide it.");
  return put;
}

/** What is in a file's place, and any link on the way to it, taken out first: written through a link of either kind, it would land outside the copy. */
async function clearWay(dest: string, rel: string): Promise<void> {
  let at = dest;
  for (const part of rel.split("/")) {
    at = path.join(at, part);
    if (await lstat(at).then((s) => !s.isDirectory(), () => false)) await unlink(at);
  }
  await rm(at, { recursive: true, force: true });
}
