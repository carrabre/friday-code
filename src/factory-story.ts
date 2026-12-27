/**
 * An item in plain words (spec 36): what was wrong, what is different now and what shows it works, for somebody who has never read its
 * code. The agents write it in the steps they run anyway, a marked line each, read strictly: what isn't there is left out, never made up.
 */
import { isJudge, type FactoryStep, type ItemStory, type Piece } from "./factory-model.js";

/** Words with nothing in them that calls somebody, links away, closes something or draws anything. */
export const plain = (s: string): string =>
  s.replace(/[\u0000-\u0009\u000b-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, " ").replace(/https?:\/\/\S+/g, "").replace(/<[^>\n]*>?|!?\[|\]/g, "").replace(/@(?=\w)/g, "").replace(/(^|\s)[\w./-]*#(\d+)/g, "$1$2").replace(/\b(GH-)(\d+)/gi, "$2");

const LONGEST = 160;
const MARKED = /^(PROBLEM|FIX|TRIED|LOOKED|PLAN|PIECE|ASK|AFTER): (\S.*)$/;
export const isStoryLine = (l: string): boolean => /^(PROBLEM|FIX|TRIED|LOOKED|PLAN|PIECE|ASK|AFTER)\s*:/.test(bare(l));
const bare = (l: string): string => l.trim().replace(/^(?:[-*]\s+)?[*_`]*/, "").replace(/^([A-Z]+):[*_`]+\s*/, "$1: ").replace(/[*_`]+$/, "");
const clean = (s: string): string => {
  const t = plain(s).replace(/[*_`]+/g, "").replace(/\s+/g, " ").trim();
  return /\p{L}/u.test(t) ? (t.length > LONGEST ? `${t.slice(0, LONGEST - 1).trimEnd()}…` : t) : "";
};

const marked = (text: string): { is: string; says: string }[] =>
  text.split(/\r\n|\r|\n/).flatMap((l) => {
    const m = MARKED.exec(bare(l));
    return m ? [{ is: m[1]!, says: m[2]! }] : [];
  });

export const PIECES_MAX = 12;
/** What a plan step proposed: its sentences, and its pieces; null when there are some that can't be read, which is never "none". */
export function readPlan(text: string): { plan: string[]; pieces: Piece[] | null } {
  const rows = marked(text);
  const plan = [...new Set(rows.filter((r) => r.is === "PLAN").map((r) => clean(r.says)).filter(Boolean))].slice(0, 10);
  // One that is there in other clothes ("### Piece 1: Lists") is there: read as none, a yes would make it all as one.
  if (text.split(/\r\n|\r|\n/).some((l) => !MARKED.test(bare(l)) && (/^[\W\d_]*piece\b[^:]{0,12}:/i.test(l) || /^(PIECE|ASK|AFTER)\s*:/.test(bare(l))))) return { plan, pieces: null };
  const parts = rows.filter((r) => r.is === "PIECE" || r.is === "ASK" || r.is === "AFTER");
  const pieces: Piece[] = [];
  for (let i = 0; i < parts.length; i += 3) {
    const [a, b, c] = parts.slice(i, i + 3);
    if (a?.is !== "PIECE" || b?.is !== "ASK" || c?.is !== "AFTER" || pieces.length === PIECES_MAX) return { plan, pieces: null };
    const title = clean(a.says).slice(0, 80);
    const ask = b.says.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, " ").trim().slice(0, 4000);
    const says = c.says.trim().replace(/\.$/, "");
    if (!title || !ask || !/^(none|\d{1,2}(\s*,\s*\d{1,2})*)$/i.test(says)) return { plan, pieces: null };
    const after = /^none$/i.test(says) ? [] : [...new Set(says.split(",").map((n) => Number(n) - 1))].sort((x, y) => x - y);
    // Only ones before it: two that wait for each other would wait for ever.
    if (after.some((n) => n < 0 || n >= pieces.length)) return { plan, pieces: null };
    pieces.push({ title, ask, after });
  }
  // One piece is the whole.
  return { plan, pieces: pieces.length > 1 ? pieces : [] };
}
export const PLAN_ASK = [
  "End with the plan for the person who asked, who may never have read the code. Two to six lines, each starting with \"PLAN: \", one short sentence each on what it will do for the person using it: no file names, no code words.",
  `Only if it is big, split it into two to ${PIECES_MAX} pieces that each work and can be merged alone, in the order to make them. For each, exactly these three lines:\nPIECE: its name in a few words\nASK: all that whoever makes it needs to know, on one line: they see nothing else you wrote\nAFTER: the numbers of the earlier pieces that must be in first, like 1, 2, or none`,
].join("\n");

export interface Told { problem?: string; fix?: string; tried: string[]; looked: string[] }
/** The marked lines of an answer. One that should be said once and is said twice says nothing. */
export function readStory(text: string): Told {
  const rows = marked(text);
  const all = (is: string) => rows.filter((r) => r.is === is).map((r) => (is === "LOOKED" ? r.says.trim() : clean(r.says))).filter(Boolean);
  const [problem, fix] = [all("PROBLEM"), all("FIX")];
  return {
    ...(problem.length === 1 ? { problem: problem[0]! } : {}),
    ...(fix.length === 1 ? { fix: fix[0]! } : {}),
    tried: [...new Set(all("TRIED"))].slice(0, 5),
    looked: [...new Set(all("LOOKED").filter((x) => /^[\w-]{1,60}$/.test(x)))].slice(0, 10),
  };
}

const PLAIN = "in one short sentence for somebody who has never read the code: no file names, no code words";
/** What a step is asked to add for it, or "". */
export function storyAsk(step: Pick<FactoryStep, "kind">, kept: boolean): string {
  if (step.kind === "reproduce") return `If you showed it, also write one line that starts with "PROBLEM: " and says what goes wrong, ${PLAIN}.`;
  if (step.kind === "plan") return `Write one line that starts with "PROBLEM: " and says what is wanted, ${PLAIN}.\n${PLAN_ASK}`;
  if (step.kind === "code") return `Also write one line that starts with "FIX: " and says what is different now for the person using it, ${PLAIN}.`;
  if (!isJudge(step.kind)) return "";
  return `Above that line, for each thing you really tried and saw work, up to five, write a line that starts with "TRIED: " and says it ${PLAIN}.${kept ? ' For each check above that you looked at and that holds, write a line with "LOOKED: " and its id.' : ""}`;
}

type Check = ItemStory["checks"][number];
/** Checks added, the same one once; what Friday saw itself first. */
export function addChecks(was: readonly Check[], more: readonly Check[]): Check[] {
  const out = [...was];
  for (const c of more) if (!out.some((x) => x.text === c.text)) out.push(c);
  return [...out.filter((c) => c.seen), ...out.filter((c) => !c.seen)].slice(0, 12);
}
/** Nothing told is no story. */
export const storyOf = (s: ItemStory): ItemStory | undefined => (s.problem || s.fix || s.checks.length ? s : undefined);
