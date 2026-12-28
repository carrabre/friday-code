/** Where the Factory's found work is read (runner/found-work.ts findIn, runner/git.ts repoWatch), as the Factory asks: against real git and a stand-in gh. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { lookAgain, type SourceDeps } from "../src/factory-sources.js";
import { ciFindings, readBlames, type FoundItem } from "../src/found-work.js";
import type { GithubLook } from "../src/automations.js";
import { callHost } from "../src/runner/local-api.js";

const host = <T>(method: string, params: Record<string, unknown>) => callHost(method, params, { user: { id: "u", name: "Ada" }, runners: null as never, server: "http://localhost:0" } as never) as Promise<T>;

const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), "friday-finds-")));
const pathWas = process.env.PATH;
after(() => {
  process.env.PATH = pathWas;
  rmSync(dir, { recursive: true, force: true });
});

test("every old TODO in the project's own folder is found, oldest first", async () => {
  const repo = path.join(dir, "shop");
  mkdirSync(repo);
  const git = (args: string[], at?: string) => execFileSync("git", args, { cwd: repo, stdio: "pipe", env: { ...process.env, ...(at ? { GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at } : {}) } });
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.name", "Ada"]);
  git(["config", "user.email", "ada@example.com"]);
  // The oldest is in the last file, past the 25 lines Today asks about; CRLF, as Windows writes it.
  writeFileSync(path.join(repo, "z.js"), "// TODO: the oldest\r\nlet z;\r\n");
  git(["add", "."]);
  git(["commit", "-q", "-m", "one"], "2025-01-01T00:00:00Z");
  writeFileSync(path.join(repo, "a b.js"), Array.from({ length: 30 }, (_, i) => `// TODO: thing ${i}\n`).join("let x;\n"));
  git(["add", "."]);
  git(["commit", "-q", "-m", "two"], "2025-02-01T00:00:00Z");
  const { items } = await host<{ items: FoundItem[] }>("today.find", { folder: repo });
  assert.equal(items.length, 31);
  assert.equal(items[0]!.title, "TODO: the oldest");
  assert.ok(items.every((f) => f.folder === repo && f.kind === "todo"));
  assert.ok(items.some((f) => f.why.startsWith("a b.js:59 · ")), "each at its own line");
});

test("readBlames: a line's own text never passes for a header", () => {
  const sha = "a".repeat(40);
  const one = (n: number, mail: string) => `${sha} 1 ${n} 1\nauthor-mail <${mail}>\nauthor-time 17\n\t${sha} 1 9 1\n`;
  assert.deepEqual([...readBlames(one(3, "a@x") + one(7, "b@x"))].map(([n, b]) => [n, b.authorMail]), [[3, "<a@x>"], [7, "<b@x>"]]);
});

// A script on the path stands in for gh; Windows only runs an .exe that way.
const gh = { skip: process.platform === "win32" };
const put = (f: string, v: unknown) => writeFileSync(path.join(dir, f), JSON.stringify(v));
const log = (): string[][] => readFileSync(path.join(dir, "gh.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as string[]);
if (!gh.skip) {
  const bin = path.join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(path.join(dir, "gh.mjs"), `import { appendFileSync, existsSync, readFileSync } from "node:fs";
const a = process.argv.slice(2), dir = ${JSON.stringify(dir)};
const read = (f) => (existsSync(dir + "/" + f) ? JSON.parse(readFileSync(dir + "/" + f, "utf8")) : []);
const flag = (n) => a[a.indexOf(n) + 1];
appendFileSync(dir + "/gh.log", JSON.stringify(a) + "\\n");
if (a[1] === "user") console.log("ada");
else if (a[0] === "api") {
  const who = read("who.json");
  if (who === "down") { process.stderr.write("HTTP 502"); process.exit(1); }
  const page = Number(/&page=(\\d+)/.exec(a[1])?.[1] ?? 1);
  console.log(JSON.stringify(who.slice((page - 1) * 100, page * 100)));
} else if (a[0] === "issue" && a[1] === "view") {
  const s = read("states.json")[a[2]];
  if (!s) { process.stderr.write("HTTP 502"); process.exit(1); }
  console.log(JSON.stringify({ state: s }));
} else if (a[0] === "repo") console.log("main");
else if (a[0] === "issue") console.log(JSON.stringify(read("issues.json").filter((i) => !a.includes("--label") || i.labels.some((l) => l.name === flag("--label"))).slice(0, Number(flag("--limit")))));
else console.log(JSON.stringify(read("runs.json").slice(0, Number(flag("--limit")))));
`);
  writeFileSync(path.join(bin, "gh"), `#!/bin/sh\nexec "${process.execPath}" "${path.join(dir, "gh.mjs")}" "$@"\n`);
  chmodSync(path.join(bin, "gh"), 0o755);
  process.env.PATH = `${bin}${path.delimiter}${pathWas}`;
}
const issue = (number: number, label: string, body = "x") => ({ number, title: `I${number}`, url: `https://github.com/o/r/issues/${number}`, labels: [{ name: label }], author: { login: "sam" }, body });
const look = async (event: string, label?: string) => {
  const r = await host<GithubLook | { error: string }>("gh.watch", { repo: "o/r", event, ...(label === undefined ? {} : { factory: { label } }) });
  if ("error" in r) throw new Error(r.error);
  return r;
};

test("an issue with the label is found behind any number without it, its author known past a page of pull requests", gh, async () => {
  put("issues.json", [...Array.from({ length: 60 }, (_, i) => issue(200 - i, "docs")), issue(3, "help me")]);
  put("who.json", [...Array.from({ length: 100 }, (_, i) => ({ number: 900 - i, a: "NONE" })), { number: 3, a: "MEMBER" }]);
  assert.deepEqual((await look("issue", "help me")).issues.map((i) => [i.number, i.trusted]), [[3, true]]);
  assert.ok(log().some((a) => a[1]?.includes("&labels=help%20me&page=2")));
  assert.equal((await look("issue")).issues.length, 30, "an automation's look stays as short as it was");
});

test("a long issue is cut with a word on it and its link; a short one is whole", gh, async () => {
  put("issues.json", [issue(1, "bug", "y".repeat(20_000)), issue(2, "bug", "z".repeat(9000))]);
  put("who.json", [{ number: 1, a: "NONE" }, { number: 2, a: "OWNER" }]);
  const [long, short] = (await look("issue", "bug")).issues;
  assert.ok(long!.body.startsWith("y".repeat(12_000)) && long!.body.length < 12_300);
  assert.match(long!.body, /was cut here\. Read the rest at https:\/\/github\.com\/o\/r\/issues\/1\)$/);
  assert.equal(short!.body.length, 9000);
});

test("not being told who may write here fails the look, and nobody is taken for a stranger", gh, async () => {
  put("issues.json", [issue(1, "bug")]);
  put("who.json", "down");
  assert.deepEqual(await host("gh.watch", { repo: "o/r", event: "issue", factory: { label: "bug" } }), { error: "HTTP 502" });
});

test("eight workflows a push: one that keeps failing is seen as broken", gh, async () => {
  put("runs.json", Array.from({ length: 80 }, (_, i) => ({ databaseId: i, name: `w${i % 8}`, conclusion: i % 8 === 5 ? "failure" : "success", headSha: "s", url: "" })));
  const broken = async (label?: string) => ciFindings((await look("run", label)).runs.map((r) => ({ workflowName: r.name, conclusion: r.conclusion })), { repo: "o/r", folder: "/p", branch: "main" }).map((f) => f.title);
  assert.deepEqual(await broken("bug"), ["w5 is failing on main"]);
  assert.deepEqual(await broken(), [], "an automation's look stays as short as it was");
});

const deps = (over: Partial<SourceDeps> = {}): SourceDeps => ({ host, slug: async () => "O/r", linear: () => null, ...over });
const stillOpen = async (...a: Parameters<typeof lookAgain>) => !(await lookAgain(...a)).gone;
const from = (url: string) => ({ kind: "issue" as const, label: "#1", url });

test("an issue closed while it waited is no longer open; one GitHub can't be asked about still is", gh, async () => {
  put("states.json", { 1: "OPEN", 2: "CLOSED" });
  const open = (n: number) => stillOpen(deps(), "/p", from(`https://github.com/o/r/issues/${n}`));
  assert.deepEqual([await open(1), await open(2), await open(3)], [true, false, true]);
});

test("only this project's own issue is asked about, by a link that is exactly one", async () => {
  const asked: unknown[] = [];
  const d = deps({ host: async <T,>(_m: string, p: Record<string, unknown>) => (asked.push(p), { open: false } as T) });
  for (const url of ["https://github.com/else/r/issues/2", "https://github.com/o/r/pull/2", "https://github.com/o/r/issues/2?x", "https://evil.example/https://github.com/o/r/issues/2", ""]) assert.equal(await stillOpen(d, "/p", from(url)), true, url);
  assert.equal(await stillOpen(d, "/p", { kind: "code", label: "TODO" }), true);
  assert.deepEqual(asked, []);
  assert.equal(await stillOpen(d, "/p", from("https://github.com/o/r/issues/2")), false);
  assert.deepEqual(asked, [{ repo: "o/r", number: 2 }]);
});

test("one that was withdrawn is let go, and one that was rewritten begins with its words as they are now", async () => {
  const say = (x: object) => deps({ host: async <T,>() => ({ open: true, ...x }) as T });
  const url = from("https://github.com/o/r/issues/2");
  assert.deepEqual(await lookAgain(say({ title: "New  words", body: " Do this instead ", labels: ["Bug"] }), "/p", url, "bug"), { title: "New words", ask: "Do this instead" });
  assert.match((await lookAgain(say({ title: "t", body: "", labels: ["later"] }), "/p", url, "bug")).gone!, /lost the label "bug"/);
  assert.deepEqual(await lookAgain(say({ title: "t", body: "", labels: ["later"] }), "/p", url), { title: "t", ask: "t" }, "one the person chose themselves needs no label");
  const linear = (issue: object) => lookAgain(deps({ linear: () => ({ person: "me", gql: async <T,>() => ({ issue }) as T, folderOf: async () => "/p" }) }), "/p", { kind: "linear", label: "ENG-1", url: "https://linear.app/x/ENG-1" });
  assert.match((await linear({ state: { type: "unstarted" }, assignee: { id: "you" }, title: "t" })).gone!, /isn't yours any more/);
  const long = await linear({ state: { type: "unstarted" }, assignee: { id: "me" }, title: "t", description: "y".repeat(9000), url: "https://linear.app/x/ENG-1" });
  assert.match(long.ask!, /cut here\. Read the rest at https:\/\/linear\.app/);
});

test("what somebody's fork ran says nothing of main", gh, async () => {
  put("runs.json", [{ databaseId: 1, name: "ci", conclusion: "failure", headSha: "a", url: "", event: "pull_request" }, { databaseId: 2, name: "ci", conclusion: "success", headSha: "b", url: "", event: "push" }]);
  assert.deepEqual((await look("run", "bug")).runs.map((r) => r.sha), ["b"]);
});

test("a Linear issue is closed only when Linear says completed or canceled", async () => {
  const at = (type: string | Error) => stillOpen(deps({ linear: () => ({ gql: async <T,>() => { if (type instanceof Error) throw type; return { issue: { state: { type } } } as T; }, folderOf: async () => "/p" }) }), "/p", { kind: "linear", label: "ENG-1" });
  assert.deepEqual([await at("completed"), await at("canceled"), await at("started"), await at(new Error("offline"))], [false, false, true, true]);
  assert.equal(await stillOpen(deps(), "/p", { kind: "linear", label: "ENG-1" }), true, "Linear not connected");
});
