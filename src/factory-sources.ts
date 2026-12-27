/**
 * The Factory's found work (spec 36): issues with the chosen label, checks failing on main, Linear issues given to the person, and what
 * found-work.ts finds in the code. Looking only reads, through what Friday already has connected; nothing here adds anything.
 *
 * Who wrote it goes with it. An issue by somebody without write access is `outside`, and its words, like any issue's, are only ever
 * quoted to an agent (factory-run.ts brief). What Friday found itself is asked for in Friday's own words, naming the place to look.
 */
import type { GithubLook } from "./automations.js";
import { letsIn, type FactoryItem, type FactoryLimits, type FactoryLine, type FoundWork, type SourceKind } from "./factory-model.js";
import { ciFindings, type FoundItem } from "./found-work.js";

export interface SourceDeps {
  host: <T>(method: string, params: Record<string, unknown>) => Promise<T>;
  /** owner/name on GitHub, or "". */
  slug: (folder: string) => Promise<string>;
  /** Linear, when it is connected; null when it isn't. */
  linear: () => { gql<T>(query: string, variables: Record<string, unknown>): Promise<T>; person?: string; folderOf(key: string): Promise<string | undefined> } | null;
}

const one = (s: string, n: number) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};
const sameFolder = (a: string, b: string): boolean => {
  const n = (s: string) => s.replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "linux" ? n(a) === n(b) : n(a).toLowerCase() === n(b).toLowerCase();
};

/** Open issues with the label, newest first. No label chosen takes none: every issue in the repo is never what was meant. */
export function issueWork(slug: string, look: Pick<GithubLook, "issues">, label: string, outside: FactoryLimits["outside"]): FoundWork[] {
  const want = label.trim().toLowerCase();
  if (!want) return [];
  return look.issues
    .filter((i) => i.labels.some((l) => l.toLowerCase() === want) && (i.trusted === true || outside === "ask"))
    .map((i) => ({
      id: `issue-${slug.toLowerCase()}#${i.number}`,
      title: one(i.title, 200) || `Issue ${i.number}`,
      ask: i.body.trim() || i.title,
      // Not knowing who wrote it is the same as somebody outside.
      source: { kind: "issue" as const, label: `#${i.number}`, url: i.url, ...(i.author ? { by: i.author } : {}), ...(i.trusted === true ? {} : { outside: true as const }) },
      why: `Labelled ${label.trim()}`,
    }));
}

/**
 * What Friday found itself, asked for in its own words: no text from the file or the run is in them. A workflow has one id and the audit
 * has one, however they fail this time: broken after flaky, or one more advisory, is the same work.
 */
export function foundWork(f: FoundItem): FoundWork | null {
  const at = (kind: SourceKind, label: string, ask: string, id = f.id): FoundWork => ({ id: `${kind}-${id}`, title: one(f.title, 200), ask, source: { kind, label, ...(f.url ? { url: f.url } : {}) }, why: one(f.why, 200) });
  const run = f.url && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/actions\/runs\/\d+/.test(f.url) ? ` The latest run: ${f.url}.` : "";
  switch (f.kind) {
    case "broken":
      return at("checks", "Checks", `A workflow has been failing on the main branch.${run} Read the failed run's log with gh (gh run view --log-failed), find the cause and fix it. Run the same checks here until they pass. If the cause is outside the code (a secret, a service that is down), change nothing and say so.`, f.workflow);
    case "flaky":
      return at("checks", "Checks", `A workflow fails now and then on the main branch without a change that explains it.${run} Read the failed runs' logs with gh, find which test or step fails and why only sometimes, and fix the cause rather than adding retries. Run it several times to show it holds.`, f.workflow);
    case "advisory":
      return at("packages", "npm audit", "npm audit reports high or critical vulnerabilities with a fix that needs no major version. Update only those packages, never with --force and never across a major version. Check the lockfile changed only as expected, then run the build and the tests. If something breaks, stop and say what.", "npm-audit");
    case "todo": {
      const where = /^(.+?):(\d+) · /.exec(f.why);
      return where ? at("code", "TODO", `There is an old TODO at ${one(where[1]!, 300)}, line ${where[2]}. Read it and the code around it and decide what it needs. If it is small and clear, do it, with a test, and take the TODO out. If it needs a decision, change nothing and say what the choices are.`) : null;
    }
    default:
      return null;
  }
}

const LINEAR_QUERY = `query FactoryIssues($id: ID!, $after: String) { issues(first: 50, after: $after, orderBy: createdAt, filter: { assignee: { id: { eq: $id } }, state: { type: { in: ["backlog", "unstarted"] } } }) { nodes { identifier title description url creator { name } } pageInfo { hasNextPage endCursor } } }`;
const LINEAR_KEY = /^[A-Z][A-Z0-9]{0,9}-\d{1,7}$/;
/** Pages of Linear issues read in one look. */
const LINEAR_PAGES = 10;
type LinearRows = { issues?: { nodes?: { identifier?: string; title?: string; description?: string | null; url?: string; creator?: { name?: string } | null }[]; pageInfo?: { hasNextPage?: boolean; endCursor?: string | null } } };

const LINEAR_BODY = 8000;
/** What a Linear issue asks. One that is longer says so: what was left out may be the very thing it needs. */
const linearAsk = (i: { title?: string; description?: string | null; url?: string }, key: string): string => {
  const text = String(i.description ?? "").trim();
  return text.length > LINEAR_BODY ? `${text.slice(0, LINEAR_BODY).trimEnd()}\n\n(The issue is longer than this and was cut here. Read the rest at ${i.url ?? key})` : text || String(i.title ?? key);
};

export interface Looked { found: FoundWork[]; /** What couldn't be looked at, in plain words. */ missed: string[] }

/** One look through what Limits lets in, for one project. A source that isn't connected gives nothing; one that fails says so. */
export async function lookFor(d: SourceDeps, folder: string, limits: FactoryLimits): Promise<Looked> {
  const missed: string[] = [];
  const s = limits.sources;
  const slug = await d.slug(folder).catch(() => "");
  const part = async (name: string, on: boolean, fn: () => Promise<FoundWork[]>): Promise<FoundWork[]> => {
    if (!on) return [];
    return fn().catch((e: Error) => (missed.push(`${name}: ${one(e.message || "couldn't be read", 160)}`), []));
  };
  const watch = async (event: string): Promise<GithubLook> => {
    const r = await d.host<GithubLook | { error: string }>("gh.watch", { repo: slug, event, factory: { label: s.issue.label.trim() } });
    if ("error" in r) throw new Error(r.error);
    return r;
  };
  const [issues, checks, linear, code] = await Promise.all([
    part("GitHub issues", s.issue.on && !!slug && !!s.issue.label.trim(), async () => issueWork(slug, await watch("issue"), s.issue.label, limits.outside)),
    part("Checks", s.checks && !!slug, async () => {
      const look = await watch("run");
      const runs = look.runs.map((r) => ({ workflowName: r.name, conclusion: r.conclusion, url: r.url }));
      return ciFindings(runs, { repo: slug, folder, branch: look.defaultBranch || "main" }).flatMap((f) => foundWork(f) ?? []);
    }),
    part("Linear", s.linear, async () => {
      const api = d.linear();
      // Without the person's own id there is nobody whose issues they are.
      if (!api?.person) return [];
      // Every page: the taken ones stay in the list until they are started there, so one page can fill up with them. By when they were
      // made, which doesn't move an issue between pages as it is read.
      const rows: NonNullable<NonNullable<LinearRows["issues"]>["nodes"]> = [];
      let after: string | undefined;
      for (let n = 0; n < LINEAR_PAGES; n++) {
        const got = await api.gql<LinearRows>(LINEAR_QUERY, { id: api.person, ...(after ? { after } : {}) }).catch((e: Error) => {
          if (!n) throw e;
          // What was read is kept: a look only ever adds work, so an issue missing from it is found by the next one.
          missed.push(`Linear: only the first ${rows.length} issues were read. ${one(e.message || "", 160)}`.trim());
          return null;
        });
        rows.push(...(got?.issues?.nodes ?? []));
        const page = got?.issues?.pageInfo;
        if (!page?.hasNextPage || !page.endCursor || page.endCursor === after) break;
        after = page.endCursor;
      }
      // Asked once a team: each answer is a request to Linear, and the folder is set by team.
      const folders = new Map<string, string | undefined>();
      const out: FoundWork[] = [];
      for (const i of rows) {
        const key = String(i.identifier ?? "");
        if (!LINEAR_KEY.test(key)) continue;
        // Its team's folder, as set for Linear in Friday. One with none set belongs to no project here.
        const team = key.split("-")[0]!;
        if (!folders.has(team)) await api.folderOf(key).then((f) => folders.set(team, f), () => {});
        const at = folders.get(team);
        if (!at || !sameFolder(at, folder)) continue;
        out.push({ id: `linear-${key}`, title: one(String(i.title ?? key), 200), ask: linearAsk(i, key), source: { kind: "linear", label: key, ...(i.url?.startsWith("https://linear.app/") ? { url: i.url } : {}), ...(i.creator?.name ? { by: one(i.creator.name, 80) } : {}) }, why: "Given to you in Linear" });
      }
      return out;
    }),
    part("The code", s.code, async () => {
      const r = await d.host<{ items?: FoundItem[] }>("today.find", { folder });
      return (r.items ?? []).filter((f) => sameFolder(f.folder, folder) && (f.kind === "advisory" || f.kind === "todo")).flatMap((f) => foundWork(f) ?? []);
    }),
  ]);
  // Sentry has no list Friday can read yet: only one issue somebody pastes. It gives nothing rather than something made up.
  const seen = new Set<string>();
  return { found: [...checks, ...issues, ...linear, ...code].filter((f) => !seen.has(f.id) && !!seen.add(f.id)), missed };
}

/** An issue that waited, as it is now: `gone` says why it isn't wanted any more, and the rest is its words today. */
export interface Again { gone?: string; title?: string; ask?: string }
/**
 * What waited is asked about again before it begins, so nothing is built that was settled, withdrawn or rewritten meanwhile. `label`: the
 * one it was taken by. Not being able to ask is no reason to drop it.
 */
export async function lookAgain(d: SourceDeps, folder: string, source: FactoryItem["source"], label = ""): Promise<Again> {
  try {
    if (source.kind === "issue") {
      const m = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/(\d{1,10})$/.exec(source.url ?? "");
      if (!m || m[1]!.toLowerCase() !== (await d.slug(folder)).toLowerCase()) return {};
      const x = await d.host<{ open?: boolean; title?: string; body?: string; labels?: string[] }>("gh.issue", { repo: m[1], number: Number(m[2]) });
      if (x.open === false) return { gone: "Its issue was closed before this began." };
      if (label && x.labels && !x.labels.some((l) => l.toLowerCase() === label.toLowerCase())) return { gone: `Its issue lost the label "${label}" before this began.` };
      return x.title === undefined ? {} : { title: one(x.title, 200) || `Issue ${m[2]}`, ask: x.body?.trim() || x.title };
    }
    if (source.kind === "linear" && LINEAR_KEY.test(source.label)) {
      const api = d.linear();
      const got = (await api?.gql<{ issue?: { state?: { type?: string }; assignee?: { id?: string } | null; title?: string; description?: string | null; url?: string } }>("query FactoryIssue($id: String!) { issue(id: $id) { state { type } assignee { id } title description url } }", { id: source.label }))?.issue;
      if (["completed", "canceled"].includes(got?.state?.type ?? "")) return { gone: "Its issue was closed before this began." };
      if (got && "assignee" in got && api?.person && got.assignee?.id !== api.person) return { gone: "Its issue isn't yours any more, so this didn't begin." };
      return got?.title ? { title: one(got.title, 200), ask: linearAsk(got, source.label) } : {};
    }
  } catch {}
  return {};
}

/** The line that takes it by itself: the first one that is on and lists its source, when Limits lets that source in. */
export const lineFor = (lines: readonly FactoryLine[], l: FactoryLimits, k: SourceKind): FactoryLine | undefined => (k !== "you" && letsIn(l, k) ? lines.find((x) => !x.off && x.takes.includes(k)) : undefined);
