import { MailError, Wire, connectTls } from "./net.js";
import { decodeBody, decodeWords, htmlToText, paramName, parseHeaders, visible } from "./mime.js";

/**
 * Reading a mailbox over IMAP: opened read-only (EXAMINE) and peeked at, so a mate looking at mail never marks it read. A connection a
 * job, closed after: nothing holds a mailbox open.
 */

export interface ImapAccount {
  host: string;
  port: number;
  user: string;
  password: string;
}

export interface MailRow {
  id: string;
  from: string;
  to: string;
  subject: string;
  date: string;
  unread: boolean;
}
export interface MailRead extends MailRow {
  cc: string;
  reply_to: string;
  messageId: string;
  references: string;
  text: string;
  cut: boolean;
  attachments: { name: string; type: string; size: number }[];
}
export interface Folder {
  name: string;
  path: string;
  use?: string;
}

/** A parsed answer: words, literals and quoted strings as text, NIL as null, lists as lists. */
type Val = string | null | Buffer | Val[];

const str = (v: Val | undefined): string => (Buffer.isBuffer(v) ? v.toString("utf8") : typeof v === "string" ? v : "");

/** IMAP's own way of writing names that aren't ASCII (modified UTF-7). */
export const decodeFolder = (s: string) => s.replace(/&([^-]*)-/g, (_, b: string) => (b ? new TextDecoder("utf-16be").decode(Buffer.from(b.replace(/,/g, "/"), "base64")) : "&"));

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const imapDate = (d: Date) => `${d.getDate()}-${MONTHS[d.getMonth()]}-${d.getFullYear()}`;

/** A search as it is typed in a mail app: from:, to:, subject:, is:unread, newer_than:2d, after:2026-01-31, words and "a phrase". */
export function searchKeys(query: string, now = new Date()): (string | { text: string })[] {
  const keys: (string | { text: string })[] = [];
  const TERM = /(-?)(?:([a-z_]+):)?(?:"([^"]*)"|\(([^)]*)\)|(\S+))/gi;
  for (const m of query.slice(0, 500).matchAll(TERM)) {
    const op = m[2]?.toLowerCase();
    const val = (m[3] ?? m[4] ?? m[5] ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim();
    if (!val) continue;
    const one: (string | { text: string })[] = [];
    const day = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(val);
    const ago = /^(\d{1,4})([dhmy])$/i.exec(val);
    if (op === "from" || op === "to" || op === "cc" || op === "subject") one.push(op.toUpperCase(), { text: val });
    else if (op === "is" && /^(unread|unseen)$/i.test(val)) one.push("UNSEEN");
    else if (op === "is" && /^(read|seen)$/i.test(val)) one.push("SEEN");
    else if (op === "is" && /^(starred|flagged)$/i.test(val)) one.push("FLAGGED");
    else if ((op === "after" || op === "since" || op === "before") && day) one.push(op === "before" ? "BEFORE" : "SINCE", imapDate(new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]))));
    else if ((op === "newer_than" || op === "older_than") && ago) {
      const n = Number(ago[1]);
      const d = new Date(now);
      const u = ago[2]!.toLowerCase();
      if (u === "h") d.setHours(d.getHours() - n);
      else if (u === "d") d.setDate(d.getDate() - n);
      else if (u === "m") d.setMonth(d.getMonth() - n);
      else d.setFullYear(d.getFullYear() - n);
      one.push(op === "newer_than" ? "SINCE" : "BEFORE", imapDate(d));
    } else if (/^(or|and)$/i.test(val) && !op) continue;
    // An operator that isn't one ("re:budget") is words like any other.
    else one.push("TEXT", { text: op ? `${op}:${val}` : val });
    if (m[1]) keys.push("NOT");
    keys.push(...one);
  }
  return keys.length ? keys : ["ALL"];
}

interface Part {
  path: string;
  type: string;
  params: Record<string, string>;
  encoding: string;
  size: number;
  name: string;
  attached: boolean;
}

const pairs = (v: Val | undefined): Record<string, string> => {
  const o: Record<string, string> = Object.create(null);
  if (Array.isArray(v)) for (let i = 0; i + 1 < v.length; i += 2) o[str(v[i]).toLowerCase()] = str(v[i + 1]);
  return o;
};

export function partsOf(b: Val | undefined, path = "", depth = 0): Part[] {
  if (!Array.isArray(b) || depth > 12) return [];
  if (Array.isArray(b[0])) {
    const out: Part[] = [];
    let i = 0;
    for (; Array.isArray(b[i]) && i < 100; i++) out.push(...partsOf(b[i], path ? `${path}.${i + 1}` : `${i + 1}`, depth + 1));
    // After its parts: the kind, its parameters, its disposition. All of an attached one is attached, words included.
    const d = b[i + 2];
    return Array.isArray(d) && /^attachment$/i.test(str(d[0])) ? out.map((p) => ({ ...p, attached: true })) : out;
  }
  const type = `${str(b[0])}/${str(b[1])}`.toLowerCase();
  const params = pairs(b[2]);
  // The disposition sits after the fields its type adds (text: lines; message: envelope, body, lines), and an md5.
  const disp = b.slice(7).find((x): x is Val[] => Array.isArray(x) && /^(attachment|inline)$/i.test(str(x[0])));
  const dp = pairs(disp?.[1]);
  const name = paramName(dp, "filename") || paramName(params, "name");
  return [{ path: path || "1", type, params, encoding: str(b[5]), size: Number(str(b[6])) || 0, name, attached: /^attachment$/i.test(str(disp?.[0])) || !!name || !/^text\/(plain|html)$/.test(type) }];
}

const MAX_TEXT = 40_000;

export class Imap {
  private n = 0;
  caps = new Set<string>();

  private constructor(
    private wire: Wire,
    readonly host: string,
  ) {}

  static async open(a: ImapAccount): Promise<Imap> {
    const c = new Imap(new Wire(await connectTls(a.host, a.port), a.host), a.host);
    try {
      const hi = await c.wire.line();
      if (!/^\* (OK|PREAUTH)\b/i.test(hi)) throw new MailError(`${a.host} doesn't answer like a mail server. Check the server's name and port.`, "host");
      await c.capability();
      const plain = Buffer.from(`\0${a.user}\0${a.password}`).toString("base64");
      const r = c.caps.has("AUTH=PLAIN") ? await c.command([c.caps.has("SASL-IR") ? `AUTHENTICATE PLAIN ${plain}` : "AUTHENTICATE PLAIN"], { more: plain, any: true }) : await c.command(["LOGIN", { text: a.user }, { text: a.password }], { any: true });
      if (r.status !== "OK") {
        const busy = /UNAVAILABLE|INUSE|LIMIT|too many/i.test(r.text);
        throw busy ? new MailError(`${a.host} isn't taking sign-ins right now. Try again in a few minutes.`) : new MailError(`${a.host} refused the password.`, "auth");
      }
      await c.capability();
      return c;
    } catch (e) {
      c.wire.socket.destroy();
      throw e;
    }
  }

  private async capability(): Promise<void> {
    const r = await this.command(["CAPABILITY"]);
    this.caps = new Set(r.rows.filter((x) => str(x[0]).toUpperCase() === "CAPABILITY").flatMap((x) => x.map((y) => str(y).toUpperCase())));
  }

  /** One value out of an answer: the lexer reads across literals, whose bytes come after their line. */
  private async values(first: string): Promise<Val[]> {
    let line = first;
    let i = 0;
    const list = async (depth: number): Promise<Val[]> => {
      const out: Val[] = [];
      if (depth > 40) throw new MailError(`${this.host} answered with something Friday can't read.`);
      for (;;) {
        while (line[i] === " ") i++;
        const ch = line[i];
        if (ch === undefined) return out;
        if (ch === ")") return i++, out;
        if (ch === "(") {
          i++;
          out.push(await list(depth + 1));
          continue;
        }
        if (ch === '"') {
          let s = "";
          for (i++; i < line.length && line[i] !== '"'; i++) s += line[i] === "\\" ? line[++i] : line[i];
          i++;
          out.push(s);
          continue;
        }
        const lit = /^~?\{(\d+)\+?\}$/.exec(line.slice(i));
        if (lit) {
          out.push(await this.wire.bytes(Number(lit[1])));
          line = await this.wire.line();
          i = 0;
          continue;
        }
        // An atom; "BODY[HEADER.FIELDS (FROM TO)]" is one, brackets and all.
        let s = "";
        let br = 0;
        for (; i < line.length; i++) {
          const c = line[i]!;
          if (!br && (c === " " || c === "(" || c === ")")) break;
          if (c === "[") br++;
          if (c === "]") br--;
          s += c;
        }
        out.push(s.toUpperCase() === "NIL" ? null : s);
      }
    };
    return list(0);
  }

  /** One command, its texts sent as literals so nothing in one can be a command of its own. */
  private async command(parts: (string | { text: string })[], o: { more?: string; literal?: Buffer; any?: boolean } = {}): Promise<{ status: string; text: string; rows: Val[][] }> {
    const tag = `F${++this.n}`;
    const rows: Val[][] = [];
    let done: { status: string; text: string } | null = null;
    /** Reads until the server asks for more ("+") or is finished. */
    const until = async (): Promise<boolean> => {
      for (;;) {
        const l = await this.wire.line();
        if (l.startsWith("+")) return true;
        const end = l.startsWith(`${tag} `) ? /^\S+ (\S+) ?(.*)$/.exec(l) : null;
        if (end) return (done = { status: end[1]!.toUpperCase(), text: end[2]! }), false;
        if (!l.startsWith("* ")) continue;
        if (/^\* BYE\b/i.test(l)) continue;
        // Status lines are free text (a quote or bracket in one is only that).
        if (/^\* (OK|NO|BAD)\b/i.test(l)) rows.push([l.slice(2, 5).trim().toUpperCase(), l.slice(5).trim()]);
        else rows.push(await this.values(l.slice(2)));
        if (rows.length > 20_000) throw new MailError(`${this.host} sent more than Friday reads at once.`);
      }
    };
    let out = tag;
    for (const p of parts) {
      if (typeof p === "string") {
        if (/[\r\n]/.test(p)) throw new MailError("That can't be asked of a mailbox.");
        out += ` ${p}`;
        continue;
      }
      const b = Buffer.from(p.text, "utf8");
      if (/^[\x20-\x7e]*$/.test(p.text) && b.length < 1000) out += ` "${p.text.replace(/["\\]/g, "\\$&")}"`;
      else {
        this.wire.write(`${out} {${b.length}}\r\n`);
        if (!(await until())) return { ...done!, rows };
        this.wire.write(b);
        out = "";
      }
    }
    if (o.literal) {
      this.wire.write(`${out} {${o.literal.length}}\r\n`);
      if (await until()) {
        this.wire.write(Buffer.concat([o.literal, Buffer.from("\r\n")]));
        await until();
      }
    } else {
      this.wire.write(`${out}\r\n`);
      let asked = 0;
      while (await until()) this.wire.write(o.more && !asked++ && !/PLAIN \S/.test(out) ? `${o.more}\r\n` : "\r\n");
    }
    if (!o.any && done!.status !== "OK") throw new MailError(`${this.host} said no: ${done!.text.replace(/^\[[^\]]*\]\s*/, "").slice(0, 200)}`);
    return { ...done!, rows };
  }

  async folders(): Promise<Folder[]> {
    const r = await this.command(['LIST "" "*"']);
    const out: Folder[] = [];
    for (const row of r.rows) {
      if (str(row[0]).toUpperCase() !== "LIST" || !Array.isArray(row[1])) continue;
      const flags = row[1].map((f) => str(f).toLowerCase());
      if (flags.includes("\\noselect") || flags.includes("\\nonexistent")) continue;
      const path = str(row[3]);
      const use = flags.find((f) => /^\\(sent|drafts|junk|trash|all|archive|flagged)$/.test(f))?.slice(1);
      out.push({ name: visible(decodeFolder(path)), path, ...(use ? { use } : {}) });
    }
    return out;
  }

  /** The folder kept for something: as the server marks it, else by the name it usually has. */
  async special(use: "sent" | "drafts"): Promise<string | null> {
    const all = await this.folders();
    const names = use === "sent" ? /^(?:inbox[./])?sent(?: (?:mail|messages|items))?$/i : /^(?:inbox[./])?drafts?$/i;
    return (all.find((f) => f.use === use) ?? all.find((f) => names.test(f.name)))?.path ?? null;
  }

  private async examine(folder: string): Promise<string> {
    const r = await this.command(["EXAMINE", { text: folder }], { any: true });
    if (r.status !== "OK") throw new MailError(`There is no folder called "${decodeFolder(folder).slice(0, 80)}" here.`);
    return r.rows.map((x) => /\[UIDVALIDITY (\d+)\]/i.exec(str(x[1]))?.[1]).find(Boolean) ?? "0";
  }

  async search(folder: string, query: string, limit: number): Promise<{ rows: MailRow[]; total: number }> {
    const validity = await this.examine(folder);
    const keys = searchKeys(query);
    const ascii = keys.every((k) => typeof k === "string" || /^[\x20-\x7e]*$/.test(k.text));
    const r = await this.command([ascii ? "UID SEARCH" : "UID SEARCH CHARSET UTF-8", ...keys]);
    const uids = r.rows.filter((x) => str(x[0]).toUpperCase() === "SEARCH").flatMap((x) => x.slice(1).map((n) => Number(str(n)))).filter((n) => n > 0).sort((a, b) => b - a);
    if (!uids.length) return { rows: [], total: 0 };
    const want = uids.slice(0, limit);
    const f = await this.command([`UID FETCH ${want.join(",")} (UID FLAGS INTERNALDATE BODY.PEEK[HEADER.FIELDS (FROM TO SUBJECT DATE)])`]);
    const rows = f.rows.flatMap((x) => {
      const m = fetched(x);
      const uid = Number(str(m?.get("UID")));
      return m && want.includes(uid) ? [{ uid, row: rowOf(`${folder}#${validity}#${uid}`, m) }] : [];
    });
    return { rows: rows.sort((a, b) => b.uid - a.uid).map((x) => x.row), total: uids.length };
  }

  async read(id: string): Promise<MailRead> {
    const m = /^(.+)#(\d+)#(\d+)$/s.exec(id);
    if (!m) throw new MailError("Give the id exactly as the search returned it.");
    if ((await this.examine(m[1]!)) !== m[2]) throw new MailError("That mailbox was rebuilt since the search. Search again for its new id.");
    const f = await this.command([`UID FETCH ${m[3]} (UID FLAGS INTERNALDATE BODYSTRUCTURE BODY.PEEK[HEADER.FIELDS (FROM TO CC REPLY-TO SUBJECT DATE MESSAGE-ID REFERENCES)])`]);
    const got = f.rows.map(fetched).find((x) => x && str(x.get("UID")) === m[3]);
    if (!got) throw new MailError("That mail isn't there any more.");
    const parts = partsOf(got.get("BODYSTRUCTURE"));
    const said = parts.filter((p) => !p.attached);
    const html = said.filter((p) => p.type === "text/html");
    let text = "";
    let cut = false;
    const take = async (list: Part[]) => {
      let out = "";
      for (const p of list.slice(0, 5)) {
        // More than is shown: HTML and base64 shrink on the way to words.
        const max = 1_500_000;
        const b = await this.command([`UID FETCH ${m[3]} (UID BODY.PEEK[${p.path}]<0.${max}>)`]);
        const body = b.rows.map(fetched).flatMap((x) => (x ? [...x.entries()].filter(([k]) => k.startsWith("BODY[")).map(([, v]) => v) : []))[0];
        const raw = decodeBody(Buffer.isBuffer(body) ? body : Buffer.from(str(body)), p.encoding, p.params.charset ?? "utf-8");
        cut ||= p.size > max;
        out += `${out ? "\n\n" : ""}${p.type === "text/html" ? htmlToText(raw) : raw.replace(/\r\n/g, "\n").trim()}`;
      }
      return visible(out);
    };
    text = await take(said.filter((p) => p.type === "text/plain"));
    if (!text.trim() && html.length) text = await take(html);
    if (text.length > MAX_TEXT) (text = text.slice(0, MAX_TEXT)), (cut = true);
    const h = headersIn(got);
    return {
      ...rowOf(id, got),
      cc: clean(h.cc),
      reply_to: clean(h["reply-to"]),
      messageId: h["message-id"] ?? "",
      references: h.references ?? "",
      text,
      cut,
      attachments: parts.filter((p) => p.attached).slice(0, 50).map((p) => ({ name: visible(p.name).replace(/\s+/g, " ").slice(0, 200) || "unnamed", type: p.type, size: Math.round(/base64/i.test(p.encoding) ? p.size * 0.73 : p.size) })),
    };
  }

  async append(folder: string, raw: string, flags: string): Promise<void> {
    await this.command(["APPEND", { text: folder }, `(${flags})`], { literal: Buffer.from(raw) });
  }

  /** Is a mail with this Message-ID in that folder? */
  async has(folder: string, messageId: string): Promise<boolean> {
    await this.examine(folder);
    const r = await this.command(["UID SEARCH HEADER Message-ID", { text: messageId }]);
    return r.rows.some((x) => str(x[0]).toUpperCase() === "SEARCH" && x.length > 1);
  }

  close(): void {
    try {
      this.wire.write(`F${++this.n} LOGOUT\r\n`);
    } catch {}
    this.wire.close();
  }
}

/** "12 FETCH (UID 5 FLAGS (…) …)" by name. */
function fetched(row: Val[]): Map<string, Val> | null {
  if (str(row[1]).toUpperCase() !== "FETCH" || !Array.isArray(row[2])) return null;
  const m = new Map<string, Val>();
  for (let i = 0; i + 1 < row[2].length; i += 2) m.set(str(row[2][i]).toUpperCase(), row[2][i + 1]!);
  return m;
}

const clean = (s: string | undefined) => visible(decodeWords(s ?? "")).replace(/\s+/g, " ").trim().slice(0, 1000);
const headersIn = (m: Map<string, Val>) => parseHeaders(str([...m.entries()].find(([k]) => k.startsWith("BODY[HEADER"))?.[1]));

function rowOf(id: string, m: Map<string, Val>): MailRow {
  const h = headersIn(m);
  const at = [h.date, str(m.get("INTERNALDATE"))].map((d) => Date.parse((d ?? "").replace(/\s*\([^)]*\)\s*$/, ""))).find((n) => Number.isFinite(n));
  const flags = m.get("FLAGS");
  return { id, from: clean(h.from), to: clean(h.to), subject: clean(h.subject), date: at === undefined ? "" : new Date(at).toISOString(), unread: !(Array.isArray(flags) && flags.some((f) => str(f).toLowerCase() === "\\seen")) };
}

export async function withImap<T>(a: ImapAccount, fn: (c: Imap) => Promise<T>): Promise<T> {
  const c = await Imap.open(a);
  try {
    return await fn(c);
  } finally {
    c.close();
  }
}
