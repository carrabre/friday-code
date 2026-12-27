import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import { MAIN_LANE, type SessionEvent } from "../types.js";

/**
 * The words of a chat with the crew in Telegram or Discord (chat.ts): who a message is for, a pairing code, what is about money,
 * a long answer cut to what one message holds, and where a mate's answer to a message is in its log. Pure.
 */

// ── Who it is for ──────────────────────────────────────────────────────────────────────────────────────────────────────

const plainName = (s: string) => s.normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** "Ivy, look at this", "@Ivy look at this" and "/ivy look at this" are Ivy's; `unknown` is a /name nobody has. */
export function routeMate<T extends { name: string }>(text: string, mates: readonly T[]): { mate?: T; text: string; unknown?: string } {
  const slash = /^\/([\p{L}\p{N}_-]+)(?:@\w+)?(?:\s+|$)([\s\S]*)$/u.exec(text.trim());
  if (slash) {
    const mate = mates.find((m) => plainName(m.name) === plainName(slash[1]!));
    return mate ? { mate, text: slash[2]!.trim() } : { text: text.trim(), unknown: slash[1]! };
  }
  // The longest name first, so "Mary Jane, …" isn't Mary's.
  for (const m of [...mates].sort((a, b) => b.name.length - a.name.length)) {
    const n = escaped(m.name.trim());
    if (!n) continue;
    const hit = new RegExp(`^\\s*(?:@${n}(?![\\p{L}\\p{N}])[,:]?|(?:(?:hey|hi|hello)\\s+)?${n}\\s*[,:])\\s*`, "iu").exec(text);
    if (hit) return { mate: m, text: text.slice(hit[0].length).trim() };
  }
  return { text: text.trim() };
}

/** Which mate one of the bot's own messages was from: its first line is the mate's name, where it wasn't the usual one's. */
export const mateOfReply = <T extends { name: string }>(text: string | undefined, mates: readonly T[]): T | undefined => {
  const first = (text ?? "").split("\n")[0]!.replace(/\*/g, "").trim();
  return mates.find((m) => first === m.name || first === `${m.name} asks`);
};

// ── Pairing ────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Letters and digits nobody mixes up: no I, L, O, 0 or 1. */
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const newCode = (): string => Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
export const showCode = (c: string): string => `${c.slice(0, 4)}-${c.slice(4)}`;

/** A code in a message, however it was typed ("/start K7QM4TXP", "link k7qm-4txp"); null when the message is something else. */
export function readCode(text: string): string | null {
  const c = text.trim().replace(/^\/?(?:start|link)(?:@\w+)?\s+/i, "").replace(/[\s-]/g, "").toUpperCase();
  return c.length === 8 && [...c].every((x) => ALPHABET.includes(x)) ? c : null;
}

const digest = (s: string) => createHash("sha256").update(s).digest();
/** Compared in the same time whatever is wrong with it. */
export const sameCode = (a: string, b: string): boolean => timingSafeEqual(digest(a), digest(b));

// ── Money ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

const MONEY = /\b(?:pay(?:s|ing|ments?|outs?)?|purchas(?:e|es|ing)|buy(?:s|ing)?|check\s?out(?! (?:-|main|master|the branch))|place (?:an|the|this|my|your) order|subscribe|subscription|refunds?|invoices?|credit card|debit card|wire transfer|transfer (?:the )?(?:money|funds)|top[- ]?up|donat(?:e|ion)|renew(?:al)?)\b|[$€£¥]\s?\d|\b\d[\d.,]*\s?(?:usd|eur|gbp|cad|aud|dollars?|euros?|pounds)\b/i;
/** Whether an ask is about buying or paying: those are answered in Friday, never from a chat. Leans to yes. */
export const aboutMoney = (...words: (string | undefined)[]): boolean => MONEY.test(words.filter(Boolean).join("\n").replace(/\bgit\s+checkout\b/gi, ""));

// ── A long answer ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** Cut to messages of at most `limit`: between paragraphs, lines or words where it can, a code block closed and opened again across a cut. */
export function splitText(text: string, limit: number): string[] {
  const out: string[] = [];
  let rest = text.replace(/\r\n?/g, "\n").trim();
  while (rest.length > limit) {
    // Room for closing a code block the cut lands in.
    const room = limit - 4;
    const head = rest.slice(0, room);
    let at = [head.lastIndexOf("\n\n"), head.lastIndexOf("\n"), head.lastIndexOf(" ")].find((i) => i > room / 2) ?? room;
    // Never through the middle of an emoji.
    if (at === room && /[\uD800-\uDBFF]/.test(rest[at - 1]!)) at--;
    let part = rest.slice(0, at).trimEnd();
    rest = rest.slice(at).replace(/^[ \n]+/, "");
    const fences = part.match(/^```.*$/gm) ?? [];
    if (fences.length % 2) {
      part += "\n```";
      const opened = fences.at(-1)!;
      // A fence line too long to carry on isn't one.
      if (!rest.startsWith("```")) rest = `${opened.length < 30 ? opened : "```"}\n${rest}`;
      else rest = rest.replace(/^```[^\n]*\n?/, "");
    }
    if (part) out.push(part);
  }
  if (rest) out.push(rest);
  return out;
}

/** Markdown as Telegram's HTML: bold, code, links and headings; everything else as it reads. Never longer to the eye than it was. */
export function telegramHtml(md: string): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const kept: string[] = [];
  const keep = (html: string) => `\0${kept.push(html) - 1}\0`;
  const text = md
    .replace(/\0/g, "")
    .replace(/^```[^\n]*\n([\s\S]*?)\n?^```[ \t]*$/gm, (_, code: string) => keep(`<pre>${esc(code)}</pre>`))
    .replace(/`([^`\n]+)`/g, (_, code: string) => keep(`<code>${esc(code)}</code>`))
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, t: string, u: string) => keep(`<a href="${esc(u).replace(/"/g, "&quot;")}">${esc(t.replace(/\*\*/g, ""))}</a>`));
  return esc(text)
    .replace(/^#{1,6}[ \t]+(.+)$/gm, (_, t: string) => `<b>${t.replace(/\*\*/g, "")}</b>`)
    .replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>")
    .replace(/^([ \t]*)[-*][ \t]+/gm, "$1• ")
    .replace(/\0(\d+)\0/g, (_, i: string) => kept[Number(i)]!);
}

// ── A mate's answer to a message ───────────────────────────────────────────────────────────────────────────────────────

export type Outcome = { kind: "done" | "error" | "stopped"; end: number; text: string; error?: string } | { kind: "gone" } | null;

/**
 * How the turn a message (`seq`) went into ended, read from the lane's log: null while it waits, runs or was cut off to carry on.
 * `asking`: something it asked is still open, so a turn that ended waiting isn't its answer yet. An error with a turn started after
 * it isn't the end either: another tool, or the same one, carried on. `given`: it was handed over as it was said (an answer).
 */
export function outcomeOf(events: readonly SessionEvent[], lane: string, seq: number, o: { asking?: boolean; given?: boolean } = {}): Outcome {
  const log = events.filter((e) => (e.lane ?? MAIN_LANE) === lane);
  const after = log.filter((e) => e.seq > seq);
  if (after.some((e) => (e.body.type === "instruction.withdrawn" || e.body.type === "instruction.refused") && e.body.seq === seq)) return { kind: "gone" };
  const got = o.given ? seq : after.findLast((e) => e.body.type === "instructions.delivered" && e.body.seqs.includes(seq))?.seq;
  if (got === undefined || after.some((e) => e.seq > got && e.body.type === "instructions.requeued" && e.body.seqs.includes(seq))) return null;
  const ends = after.filter((e) => e.seq > got && ((e.body.type === "run.ended" && !e.body.cut) || e.body.type === "run.cancel"));
  for (const end of ends) {
    if (end.body.type === "run.cancel") return { kind: "stopped", end: end.seq, text: "" };
    if (end.body.type !== "run.ended") continue;
    const later = after.some((e) => e.seq > end.seq && e.body.type === "run.started");
    if (end.body.outcome === "waiting" && (o.asking || later)) continue;
    if (end.body.outcome === "error") {
      if (!later) return { kind: "error", end: end.seq, text: "", ...(end.body.error ? { error: end.body.error } : {}) };
      continue;
    }
    const from = log.findLast((e) => e.seq < end.seq && e.body.type === "run.started")?.seq ?? 0;
    const said = log.findLast((e) => e.seq > from && e.seq < end.seq && e.body.type === "agent.message" && !!e.body.text.trim());
    return { kind: "done", end: end.seq, text: said?.body.type === "agent.message" ? said.body.text.trim() : "" };
  }
  return null;
}
