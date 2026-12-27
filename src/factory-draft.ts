/**
 * A workflow made from a sentence (Arun, 2026-12-26: "all people to create their own work flows and stuff so easily"): the person's own
 * words, or what they want different about one they have, turned into steps by a coding tool on their own account. What it answers is only
 * ever a draft: it is made safe here, shown on the map, and nothing runs or is kept until the person saves it.
 *
 * The model picks steps and writes what each does. It never says what may merge, never writes a question or a merge step, and can't put
 * a command in that isn't a plain run of the project's own tools: those are this file's.
 */
import { allSteps, cleanLine, finish, isAgentStep, isJudge, lineProblems, newStep, SOURCES_READ, STEP_KINDS, STEP_START, TRIES_MAX, type FactoryLine, type FactoryStep, type FactoryStepKind } from "./factory-model.js";
import type { EngineTool } from "./types.js";

export interface DraftIn {
  /** The person's own words. */
  say: string;
  /** The one they want changed; absent makes a new one. */
  line?: FactoryLine;
  /** The project's own scripts (package.json), which a command step may run. */
  scripts: string[];
  /** Who makes, and who judges: never the same one where there are two. */
  tools: { maker: EngineTool; judge: EngineTool };
  known: readonly EngineTool[];
  newId: () => string;
}

const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const SAYS: Partial<Record<FactoryStepKind, string>> = {
  plan: "writes a plan and changes nothing; the person says yes to it first",
  reproduce: "shows a bug in the running app before it is fixed",
  code: "changes the project's files",
  test: "writes tests",
  walk: "uses the changed app as a person would; ends in pass or fail",
  review: "reads the change with fresh eyes; ends in pass or fail",
  security: "looks for what the change opens up; ends in pass or fail",
  command: "runs one command; it passes or fails",
  ask: "stops and asks the person something",
  custom: "anything else an agent does: finding, measuring, comparing, writing",
};
/** The end of a line, which this file keeps as it is: the model is never asked about merging. */
const isEnd = (s: FactoryStep): boolean => s.kind === "branch" || s.kind === "merge" || s.kind === "ask";
function tailOf(steps: readonly FactoryStep[]): number {
  let n = steps.length;
  while (n > 0 && isEnd(steps[n - 1]!)) n--;
  return n;
}

export function draftPrompt(o: Pick<DraftIn, "say" | "line" | "scripts">): string {
  const had = o.line && {
    name: o.line.name, icon: o.line.icon, finds: o.line.takes,
    when: o.line.every ? { day: typeof o.line.every.day === "number" ? DAYS[o.line.every.day] : o.line.every.day, hour: o.line.every.hour, ask: o.line.every.ask } : null,
    steps: o.line.steps.slice(0, tailOf(o.line.steps)).map((s, i, all) => ({ id: s.id, kind: s.kind, title: s.title, does: s.does, ...(isJudge(s.kind) ? { backTo: s.back ? all.findIndex((x) => x.id === s.back) : null } : {}), ...(s.askAfter ? { asks: true } : {}), ...(isJudge(s.kind) ? { tries: s.tries ?? 3 } : {}) })),
  };
  return [
    had ? "A person has a workflow that coding agents follow in their project, step by step. Change it the way they ask, and nothing else about it." : "A person describes a workflow for coding agents to follow in their project, step by step. Lay it out.",
    "",
    "Answer with one JSON object and nothing around it:",
    `{"name": string, "icon": "bug"|"bolt"|"reload"|"line", "finds": string[], "when": null | {"day": "day"|"weekday"|${DAYS.map((d) => `"${d}"`).join("|")}, "hour": 0-23, "ask": string}, "steps": [{${had ? `"id": string, ` : ""}"kind": string, "title": string, "does": string, "backTo": number|null, "asks": boolean, "tries": number|null, "proof": string[]}]}`,
    "",
    "The kinds of step:",
    ...Object.entries(SAYS).map(([k, v]) => `- ${k}: ${v}`),
    "",
    "Rules:",
    "- name: two to four plain words, like \"Write missing tests\". No jargon.",
    "- title: two or three plain words starting with a verb, like \"Find the gap\".",
    "- does: what the agent is told, one to three short sentences, as you would say it to a person. Keep every detail they gave. Add no demands of your own.",
    "- As few steps as do it well, usually two to four. Something that changes files is followed by a step that ends in pass or fail, unless they said not to check.",
    "- backTo: for a step that ends in pass or fail, the place in the list (from 0) of the earlier step that puts it right. null for all others.",
    "- asks: true only when they want to say yes after that step. true for plan unless they said otherwise.",
    "- tries: for a step that ends in pass or fail, how many times it is put right before the person is asked, 1 to 5, only if they say. Otherwise null.",
    "- proof: from \"test\" (a test that ran), \"clip\" (a recording of the page). Only when they ask to see one.",
    `- command: does is the command alone, with no words around it, and only one of the project's own scripts${o.scripts.length ? `: ${o.scripts.map((s) => `"npm run ${s}"`).join(", ")}` : ", and none are known, so use none"}.`,
    "- finds: where work comes from by itself, only if they say so: \"issue\" (GitHub issues), \"checks\" (failing checks), \"linear\" (Linear), \"packages\" (package updates), \"code\" (TODOs in the code). Otherwise [].",
    "- when: only if they say how often. ask is then what to do each time, in full. hour is 9 unless they say.",
    "- Never add a step about merging, a pull request, a commit or a branch: that is decided elsewhere.",
    ...(had ? ["- Give back the whole workflow. A step you keep keeps its id and its words; a new one has id \"\".", "", "The workflow now, as data:", JSON.stringify(had)] : []),
    "",
    had ? "What they want different, in their words:" : "What they want, in their words:",
    o.say,
  ].join("\n");
}

const RUNNERS = /^(npm|pnpm|yarn|bun)( run)? ([\w:.-]+)$/;
const PLAIN = /^(cargo|go|pytest|make|mvn|gradle|dotnet|mix|rake|swift|deno|tox|just) [\w@.:/= -]{0,120}$|^pytest$/;
/** A command the draft may hold: a script this project really has, or another toolchain's plain run. Nothing a shell would read into. */
const mayRun = (cmd: string, scripts: readonly string[]): boolean => {
  const m = RUNNERS.exec(cmd);
  return m ? scripts.includes(m[3]!) : PLAIN.test(cmd) && !cmd.includes("..");
};

type Raw = Record<string, unknown>;
const obj = (v: unknown): Raw => (v && typeof v === "object" && !Array.isArray(v) ? (v as Raw) : {});
const str = (v: unknown): string => (typeof v === "string" ? v.replace(/\u0000/g, "").trim() : "");

/** The answer as a line that would run, or null when it isn't one. */
export function readDraft(text: string, o: DraftIn): FactoryLine | null {
  let r: Raw;
  try {
    r = obj(JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)));
  } catch {
    return null;
  }
  const cut = o.line ? tailOf(o.line.steps) : 0;
  const had = new Map(o.line?.steps.slice(0, cut).map((s) => [s.id, s]) ?? []);
  const tail = o.line?.steps.slice(cut) ?? [];
  const used = new Set(allSteps(tail).map((s) => s.id));
  const steps: FactoryStep[] = [];
  /** Where each of the answer's steps ended up: one that was left out moves none of the others' ways back. */
  const at: (FactoryStep | undefined)[] = [];
  const back: [made: FactoryStep, to: unknown, kept: boolean][] = [];
  for (const x of (Array.isArray(r.steps) ? r.steps : []).slice(0, 12).map(obj)) {
    let kind = STEP_KINDS.includes(x.kind as FactoryStepKind) ? (x.kind as FactoryStepKind) : "custom";
    const was = had.get(str(x.id));
    let does = str(x.does), title = str(x.title).slice(0, 60);
    if (kind === "branch" || kind === "merge" || (!does && !title)) {
      at.push(undefined);
      continue;
    }
    if (kind === "command") does = does.replace(/^run:? +/i, "").replace(/^[`"'](.*)[`"']$/, "$1");
    // One they wrote themselves stays as they wrote it.
    if (kind === "command" && !(was?.kind === "command" && was.does === does) && !mayRun(does, o.scripts)) (kind = "custom"), (does = `Run this and say how it went: ${does || title}`);
    const id = was && !used.has(was.id) ? was.id : o.newId();
    used.add(id);
    title ||= STEP_START[kind].title;
    for (let n = 2, t = title; steps.some((s) => s.title === title); n++) title = `${t} ${n}`;
    const proof = Array.isArray(x.proof) ? x.proof : [];
    const kept = !!was && was.kind === kind && was.id === id;
    const made: FactoryStep = kept
      // What they set on it themselves (its tool, account, model, proof) stays theirs.
      ? { ...was, title, does: does || was.does }
      : newStep(kind, id, {
          title,
          does: does || STEP_START[kind].does,
          ...(isAgentStep(kind) ? { tool: isJudge(kind) ? o.tools.judge : o.tools.maker } : {}),
          proof: proof.includes("test") || proof.includes("clip") ? { test: proof.includes("test"), clip: proof.includes("clip"), themes: false } : undefined,
        });
    // Asked after a step stays asked, unless the answer says it isn't any more.
    if (kind === "ask") delete made.askAfter;
    else if (x.asks === true || (kind === "plan" && x.asks !== false)) made.askAfter = true;
    else if (x.asks === false) delete made.askAfter;
    if (isJudge(kind)) back.push([made, x.backTo, kept]);
    if (isJudge(kind) && typeof x.tries === "number") made.tries = Math.min(TRIES_MAX, Math.max(1, Math.round(x.tries)));
    steps.push(made);
    at.push(made);
  }
  for (const [s, to, kept] of back) {
    const before = steps.slice(0, steps.indexOf(s)).filter((x) => isAgentStep(x.kind) && !isJudge(x.kind));
    const named = typeof to === "number" ? at[to] : undefined;
    // One that sends nothing back and asks the person instead goes on doing so.
    if (kept && !s.back && !(named && before.includes(named))) continue;
    const goes = named && before.includes(named) ? named : (before.find((x) => kept && x.id === s.back) ?? before.findLast((x) => x.kind === "code" || x.kind === "custom" || x.kind === "test") ?? undefined);
    if (goes) s.back = goes.id;
    else delete s.back;
  }
  if (!steps.some((s) => isAgentStep(s.kind))) return null;
  // Whatever was left out of the answer, how it ends is as it was, or as every new one ends: by the person's Rules.
  const ends = tail.length ? tail : o.line ? [] : steps.some((s) => ["code", "test", "custom"].includes(s.kind)) ? finish(o.newId) : [];
  const w = obj(r.when), day = str(w.day).toLowerCase();
  const every = day && (DAYS.includes(day) || day === "day" || day === "weekday") ? { day: DAYS.includes(day) ? DAYS.indexOf(day) : day, hour: w.hour, ask: str(w.ask) || o.line?.every?.ask || o.say } : undefined;
  const line = cleanLine(
    {
      ...(o.line ?? {}),
      id: o.line?.id ?? o.newId(),
      name: str(r.name).slice(0, 60) || o.line?.name || "New workflow",
      icon: r.icon,
      takes: Array.isArray(r.finds) ? SOURCES_READ.filter((k) => k !== "you" && (r.finds as unknown[]).includes(k)) : (o.line?.takes ?? []),
      steps: [...steps, ...ends],
      every,
    },
    o.known, o.newId, o.line?.updated ?? 0,
  );
  return lineProblems(line).length ? null : line;
}
