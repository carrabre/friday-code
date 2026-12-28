import { MAIN_LANE, type SessionEvent } from "../types.js";

/**
 * A mate's finished answer read aloud, for a mate it is turned on for (teammates.ts readAloud; Arun, 2026-12-20: talk doesn't talk
 * back, so it is off until asked for). The computer's own voices only (`localService`): a browser's online voices would send the
 * answer to someone else's server. Only what reads as speech: no code, links or tables.
 */

/** What of an answer is said: its sentences, without code, tables, pictures, links' addresses or marks. */
export function spokenText(md: string): string {
  const lines = md
    .replace(/\r\n?/g, "\n")
    // Fenced code, also one the answer never closed.
    .replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t]*\1[ \t]*$|(?![\s\S]))/gm, "\n")
    .replace(/<!--[\s\S]*?-->/g, "")
    .split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    // A table: its header over a row of dashes, and every row after it.
    if (l.includes("|") && /^[\s|:-]*-[\s|:-]*$/.test(lines[i + 1] ?? "") && (lines[i + 1] ?? "").includes("|")) {
      i++;
      while (i + 1 < lines.length && lines[i + 1]!.includes("|")) i++;
      continue;
    }
    // Indented code, a rule, a link's definition, a preview's address on its own.
    if (/^(?: {4}|\t)(?!\s*(?:[-*+]|\d+[.)])\s)/.test(l) || /^\s*([-*_])(?:\s*\1){2,}\s*$/.test(l) || /^\s*\[[^\]]+\]:\s/.test(l) || /^\s*preview:\s/i.test(l)) continue;
    const said = l
      .replace(/^\s*(?:>\s*)*(?:#{1,6}\s+|(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?)?/, "")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/\[([^\]]*)\]\((?:[^()]|\([^)]*\))*\)/g, (_, t: string) => (/^(https?:|www\.)/.test(t) ? "" : t))
      .replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1")
      .replace(/<?\b(?:https?:\/\/|www\.)[^\s>)]+>?/g, "")
      // In backticks: plain words are said ("the `Settings` page"), anything that is code isn't.
      .replace(/(`+)(.+?)\1/g, (_, _t, c: string) => (/^[\p{L}\p{N}]+(?:[ -][\p{L}\p{N}]+)*$/u.test(c.trim()) ? c.trim() : ""))
      .replace(/<\/?[a-z][^>]*>/gi, "")
      .replace(/(\*\*|__|~~)(.+?)\1/g, "$2")
      .replace(/(^|[\s(])[*_]([^*_]+)[*_](?=$|[\s).,;:!?])/g, "$1$2")
      .replace(/\p{Extended_Pictographic}\uFE0F?/gu, "")
      .replace(/\(\s*\)/g, "")
      .replace(/\s+([.,;:!?])/g, "$1")
      .replace(/\s+/g, " ")
      .trim();
    if (!/[\p{L}\p{N}]/u.test(said)) continue;
    // A heading or a bullet has no full stop of its own: a pause between them.
    out.push(/[.!?:;,…。！？]$/.test(said) ? said : `${said}.`);
  }
  return out.join(" ");
}

/** In pieces of a sentence or two: a long one is cut off part way by some engines, and a stop is heard at once. */
export function pieces(text: string, max = 220): string[] {
  const out: string[] = [];
  let cur = "";
  for (const s of text.match(/[^.!?…。！？]+(?:[.!?…。！？]+|$)\s*/g) ?? []) {
    for (const part of s.length > max ? (s.match(new RegExp(`.{1,${max}}(?:\\s|$)|.{1,${max}}`, "g")) ?? []) : [s]) {
      if (cur && cur.length + part.length > max) out.push(cur.trim()), (cur = "");
      cur += part;
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** The answer a lane finished with since `after` (its run ended done), and when; null when there is none. */
export function finishedAnswer(events: readonly SessionEvent[], lane: string, after: number): { seq: number; text: string } | null {
  let end = -1;
  for (let i = events.length - 1; i >= 0 && events[i]!.ts >= after; i--) {
    const e = events[i]!;
    if ((e.lane ?? MAIN_LANE) !== lane) continue;
    if (end < 0) {
      if (e.body.type === "run.started" || e.body.type === "instruction") return null;
      if (e.body.type === "run.ended") {
        if (e.body.outcome !== "done" || e.body.replaces !== undefined) return null;
        end = e.seq;
      }
      continue;
    }
    if (e.body.type === "run.started") return null;
    // Only its last words of the run: what it said beside a step is work, not the answer.
    if (e.body.type === "agent.message") return !e.body.toolCalls.length && e.body.text.trim() ? { seq: end, text: e.body.text } : null;
  }
  // The run began before this page did: its answer may be there too.
  if (end >= 0) {
    const last = events.findLast((e) => e.seq < end && (e.lane ?? MAIN_LANE) === lane && (e.body.type === "agent.message" || e.body.type === "run.started"));
    if (last?.body.type === "agent.message" && !last.body.toolCalls.length && last.body.text.trim()) return { seq: end, text: last.body.text };
  }
  return null;
}

type Voice = Pick<SpeechSynthesisVoice, "lang" | "localService" | "default" | "name">;

/** This computer's own voice for the language, or null: an online one is never used. */
export function ownVoice<V extends Voice>(voices: readonly V[], language: string): V | null {
  const own = voices.filter((v) => v.localService);
  const speaks = own.filter((v) => v.lang.toLowerCase().replace("_", "-").split("-")[0] === language.toLowerCase());
  return speaks.find((v) => v.default) ?? speaks[0] ?? null;
}

type Synth = Pick<SpeechSynthesis, "speak" | "cancel" | "getVoices">;
export interface Reader {
  say(md: string): boolean;
  stop(): void;
  readonly speaking: boolean;
}

/** Reads one answer at a time; `stop` is silence at once, and nothing more of that answer. */
export function reader(synth: Synth, language: () => string, make: (text: string) => SpeechSynthesisUtterance = (t) => new SpeechSynthesisUtterance(t)): Reader {
  let turn = 0;
  let on = false;
  const stop = () => {
    turn++;
    if (on) synth.cancel();
    on = false;
  };
  return {
    get speaking() {
      return on;
    },
    stop,
    say(md) {
      stop();
      const voice = ownVoice(synth.getVoices(), language());
      const parts = pieces(spokenText(md));
      if (!voice || !parts.length) return false;
      const mine = turn;
      on = true;
      const next = (i: number) => {
        if (mine !== turn) return;
        if (i >= parts.length) return void (on = false);
        const u = make(parts[i]!);
        u.voice = voice;
        u.lang = voice.lang;
        u.onend = () => next(i + 1);
        u.onerror = () => mine === turn && (on = false);
        synth.speak(u);
      };
      next(0);
      return true;
    },
  };
}
