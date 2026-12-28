/**
 * A command line as the shell reads it: its commands, their words with the quotes taken off, what it runs first and puts in place, and
 * its here-documents. For the go-ahead list (guardrails.ts) and the screen check (screen-commands.ts). Each goes through the text once,
 * so a long or odd line costs no more than its length. Quotes follow POSIX, with two leanings for Windows paths: a backslash outside
 * quotes is kept unless what follows is a space, a quote or a shell's own sign, and between double quotes unless it is one the shell
 * would take (`\"`, `\\`, `\$`, a backtick).
 */

/** Where the quote opened at `i` closes, or -1. `ansi`: `$'…'`, where a backslash escapes. */
function closes(s: string, i: number, ansi: boolean): number {
  if (!ansi) return s.indexOf("'", i + 1);
  for (let n = i + 1; n < s.length; n++) {
    if (s[n] === "\\") n++;
    else if (s[n] === "'") return n;
  }
  return -1;
}
/** `closes`, giving up for the rest of a text once one has no end: looked for from every quote, that would be its length squared. */
function closer(s: string): (i: number) => number {
  const none = [false, false];
  return (i) => {
    const ansi = s[i - 1] === "$" && s[i - 2] !== "\\";
    if (none[+ansi]) return -1;
    const e = closes(s, i, ansi);
    if (e < 0) none[+ansi] = true;
    return e;
  };
}
const eol = (s: string, i: number) => (s.indexOf("\n", i) + 1 || s.length + 1) - 1;
/** A `#` here starts a comment: where a word would start. */
const comment = (s: string, i: number) => s[i] === "#" && (i === 0 || /[\s;&|(]/.test(s[i - 1]!));

const ANSI: Record<string, string> = { n: "\n", t: "\t", r: "\r", a: "\x07", b: "\b", e: "\x1b", E: "\x1b", f: "\f", v: "\v" };
const unansi = (s: string) =>
  s.replace(/\\(?:x([0-9a-fA-F]{1,2})|u([0-9a-fA-F]{1,4})|U([0-9a-fA-F]{1,8})|([0-7]{1,3})|([\s\S]))/g, (_all, x?: string, u?: string, U?: string, o?: string, c?: string) => {
    if (c !== undefined) return ANSI[c] ?? (/["'\\?]/.test(c) ? c : `\\${c}`);
    const code = o ? parseInt(o, 8) : parseInt((x ?? u ?? U)!, 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });

/** The words of a simple command, quotes taken off, a leading `sudo`, `env X=…`, `command` or `time` left in for the rules to see. */
export function words(s: string): string[] {
  const out: string[] = [];
  const close = closer(s);
  let cur = null as string | null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (/\s/.test(c)) {
      if (cur !== null) out.push(cur);
      cur = null;
    } else if (c === "\\" && i + 1 < s.length && /[\s"';&|<>()]/.test(s[i + 1]!)) {
      cur = (cur ?? "") + (s[++i] === "\n" ? "" : s[i]!);
    } else if (c === "'") {
      const e = close(i);
      // Never closed: the shell runs nothing of it. Read on as two words, so nothing is hidden.
      if (e < 0) {
        if (cur !== null) out.push(cur);
        cur = null;
        continue;
      }
      const ansi: boolean = s[i - 1] === "$" && (cur ?? "").endsWith("$");
      cur = ansi ? cur!.slice(0, -1) + unansi(s.slice(i + 1, e)) : (cur ?? "") + s.slice(i + 1, e);
      i = e;
    } else if (c === '"') {
      cur ??= "";
      for (i++; i < s.length && s[i] !== '"'; i++) {
        if (s[i] === "\\" && /["\\$`\n]/.test(s[i + 1] ?? "")) cur += s[++i] === "\n" ? "" : s[i];
        else cur += s[i];
      }
    } else cur = (cur ?? "") + c;
  }
  if (cur !== null) out.push(cur);
  return out;
}
/** Words put back as a line, each whole. */
export const asLine = (ws: string[]) => ws.map((x) => (/^[\w@%+=:,./~*?-]+$/.test(x) ? x : `'${x.replace(/'/g, "'\\''")}'`)).join(" ");

/** Splits a command line into its simple commands, at ; & && || | and newlines, outside quotes and comments. Good enough to read intent. */
export function pieces(cmd: string): string[] {
  const out: string[] = [];
  const close = closer(cmd);
  let cur = "";
  const cut = () => (out.push(cur.trim()), (cur = ""));
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i]!;
    const next = cmd[i + 1];
    if (comment(cmd, i)) {
      i = eol(cmd, i) - 1;
      continue;
    }
    // `\;` is a word of find's; one ending a Windows path (`cd C:\x\;`) is not.
    if (c === "\\" && next !== undefined && (/["'\\]/.test(next) || (next === ";" && /\s/.test(cmd[i - 1] ?? "")))) {
      cur += c + next;
      i++;
    } else if (c === "'") {
      const e = close(i);
      cur += e < 0 ? c : cmd.slice(i, e + 1);
      if (e >= 0) i = e;
    } else if (c === '"') {
      const from = i;
      for (i++; i < cmd.length && cmd[i] !== '"'; i++) if (cmd[i] === "\\") i++;
      cur += cmd.slice(from, i + 1);
    } else if (c === ";" || c === "\n" || c === "|") {
      cut();
      if (c === "|" && next === "|") i++;
    } else if (c === "&" && next === "&") {
      cut();
      i++;
      // One `&` sends a command to the background and starts the next; in `2>&1` and `&>` it is part of where output goes.
    } else if (c === "&" && next !== ">" && !/[<>]/.test(cmd[i - 1] ?? "")) {
      cut();
    } else cur += c;
  }
  cut();
  return out.filter((s) => s && s !== "|");
}

export interface HereDoc {
  /** What stands before it on its own command (`cat > run.sh `) and after it on its line (` | sh`). */
  head: string;
  tail: string;
  body: string;
  /** Its word was quoted: the shell reads nothing in the body. */
  quoted: boolean;
  /** From the `<<` to the end of its last line. */
  all: string;
}
/** The line with each here-document in it replaced by what `f` says. One inside quotes is left for whoever reads that quoted script. */
export function mapHeredocs(cmd: string, f: (d: HereDoc) => string): string {
  if (!cmd.includes("<<")) return cmd;
  const close = closer(cmd);
  /** Lines of one word, each a possible end, in order. */
  const ends = new Map<string, number[]>();
  for (let at = 0; at <= cmd.length; at = eol(cmd, at) + 1) {
    const w = cmd.slice(at, eol(cmd, at)).trim();
    if (/^[\w-]+$/.test(w)) ends.get(w)?.push(at) ?? ends.set(w, [at]);
  }
  const TAG = /<<-?[ \t]*(?:(['"])([\w-]+)\1|(\\?)([\w-]+))/y;
  const stack: boolean[] = [];
  let dq = false;
  let out = "";
  let from = 0;
  for (let i = 0; i < cmd.length; ) {
    const c = cmd[i]!;
    if (c === "\\") i += 2;
    else if (c === '"') (dq = !dq), i++;
    else if (c === "$" && cmd[i + 1] === "(") stack.push(dq), (dq = false), (i += 2);
    else if (dq) i++;
    else if (c === "'") i = close(i) + 1 || i + 1;
    else if (c === "(") stack.push(false), i++;
    else if (c === ")") (dq = stack.pop() ?? false), i++;
    else if (comment(cmd, i)) i = eol(cmd, i);
    else if (c === "<" && cmd[i + 1] === "<") {
      TAG.lastIndex = i;
      const m = cmd[i + 2] === "<" ? null : TAG.exec(cmd);
      const line = eol(cmd, i);
      const list = m ? ends.get((m[2] ?? m[4])!) : undefined;
      while (list?.length && list[0]! <= line) list.shift();
      const last = list?.[0];
      if (!m || last === undefined) {
        i += cmd[i + 2] === "<" ? 3 : 2;
        continue;
      }
      const stop = eol(cmd, last);
      const head = /[^\n;&|(`]*$/.exec(cmd.slice(Math.max(from, i - 1000), i))![0];
      out += cmd.slice(from, i) + f({ head, tail: cmd.slice(i + m[0].length, line), body: cmd.slice(line + 1, Math.max(line + 1, last - 1)), quoted: !!(m[1] || m[3]), all: cmd.slice(i, stop) });
      from = i = stop;
    } else i++;
  }
  return out + cmd.slice(from);
}

/**
 * What a line has the shell run first and put in its place: `$(…)`, backticks and `<(…)`, each with those inside it taken out. Not what
 * sits where the shell reads nothing: between single quotes, and in a here-document whose word is quoted (a note written to a file may
 * well say `npm publish`). An unquoted here-document is read as the shell reads it, quotes and all.
 */
export function substitutions(cmd: string): string[] {
  const read: string[] = [];
  const main = mapHeredocs(cmd, (d) => {
    if (!d.quoted) read.push(d.body);
    return ` ${d.tail}`;
  });
  return [main, ...read].flatMap((t, n) => inside(t, n > 0)).filter((x) => x.trim());
}
/** `doc`: a here-document's text, where quotes are only characters. */
function inside(s: string, doc: boolean): string[] {
  if (!/[$<>]\(|`/.test(s)) return [];
  const close = closer(s);
  const out: string[] = [];
  type Frame = { end: string; dq: boolean; parens: number; buf: string; doc: boolean };
  const open = (end: string, d = false): Frame => ({ end, dq: false, parens: 0, buf: "", doc: d });
  const stack = [open("", doc)];
  const done = () => {
    out.push(stack.pop()!.buf);
    stack.at(-1)!.buf += " _ ";
  };
  for (let i = 0; i < s.length; i++) {
    const f = stack.at(-1)!;
    const c = s[i]!;
    const code = !f.dq && !f.doc;
    if (c === "\\") f.buf += c + (s[++i] ?? "");
    else if (c === "'" && code) {
      const e = close(i);
      f.buf += e < 0 ? c : s.slice(i, e + 1);
      if (e >= 0) i = e;
    } else if (code && comment(s, i)) i = (f.end === "`" && s.slice(i, eol(s, i)).includes("`") ? s.indexOf("`", i) : eol(s, i)) - 1;
    else if (c === "`") f.end === "`" ? done() : stack.push(open("`"));
    else if (c === "$" && s[i + 1] === "(" && s[i + 2] === "(") {
      // Arithmetic: nothing runs, but what is inside it may.
      f.buf += "$((";
      if (code) f.parens += 2;
      i += 2;
    } else if (s[i + 1] === "(" && (c === "$" || (code && (c === "<" || c === ">")))) stack.push(open(")")), i++;
    else if (c === ")" && code && f.end === ")" && !f.parens) done();
    else {
      if (c === '"' && !f.doc) f.dq = !f.dq;
      else if (c === "(" && code) f.parens++;
      else if (c === ")" && code && f.parens) f.parens--;
      f.buf += c;
    }
  }
  // One never closed is an error to the shell; judged all the same, in case it was this that misread it.
  while (stack.length > 1) done();
  return out;
}
