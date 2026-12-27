import { randomBytes } from "node:crypto";
import { MailError } from "./net.js";

/**
 * Mail as text: reading what others wrote (encoded headers, charsets, HTML down to words), and composing a plain-text one. Nothing a
 * mate gives can add a header or a second recipient: line breaks and control characters in one are refused, not cleaned.
 */

// ── Reading ─────────────────────────────────────────────────────────

const decodeBytes = (b: Buffer, charset: string): string => {
  try {
    return new TextDecoder(charset.trim().toLowerCase() || "utf-8").decode(b);
  } catch {
    return b.toString("utf8");
  }
};

const unQ = (s: string): Buffer => {
  const out: number[] = [];
  const b = Buffer.from(s, "latin1");
  for (let i = 0; i < b.length; i++) {
    const hex = b[i] === 0x3d ? b.toString("latin1", i + 1, i + 3) : "";
    if (/^[0-9a-f]{2}$/i.test(hex)) out.push(parseInt(hex, 16)), (i += 2);
    else out.push(b[i]!);
  }
  return Buffer.from(out);
};

/** "=?utf-8?B?…?=" words in a header, as what they say. Neighbours in one charset are joined first: a letter may be split across two. */
export function decodeWords(raw: string): string {
  const bytes = (enc: string, text: string) => (/b/i.test(enc) ? Buffer.from(text, "base64") : unQ(text.replace(/_/g, " ")));
  const WORD = /=\?([^?*\s]+)(?:\*[^?]*)?\?([bq])\?([^?]*)\?=/gi;
  let out = "";
  let at = 0;
  let held: { charset: string; b: Buffer } | null = null;
  const flush = () => (held && (out += decodeBytes(held.b, held.charset)), (held = null));
  for (const m of raw.matchAll(WORD)) {
    const between = raw.slice(at, m.index);
    const b = bytes(m[2]!, m[3]!);
    const cs = m[1]!.toLowerCase();
    const h = held as { charset: string; b: Buffer } | null;
    if (h && !between.trim() && h.charset === cs) h.b = Buffer.concat([h.b, b]);
    else {
      flush();
      if (!(h && !between.trim())) out += between;
      held = { charset: cs, b };
    }
    at = m.index + m[0].length;
  }
  flush();
  return (out + raw.slice(at)).replace(/[\r\n\t]+/g, " ");
}

/** A header block, unfolded: names in lower case, the first of each kept. */
export function parseHeaders(raw: string): Record<string, string> {
  const h: Record<string, string> = Object.create(null);
  for (const l of raw.replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/)) {
    const m = /^([!-9;-~]+):\s*(.*)$/.exec(l);
    if (m) h[m[1]!.toLowerCase()] ??= m[2]!;
  }
  return h;
}

export function decodeBody(raw: Buffer, encoding: string, charset: string): string {
  const e = encoding.trim().toLowerCase();
  const b = e === "base64" ? Buffer.from(raw.toString("latin1"), "base64") : e === "quoted-printable" ? unQ(raw.toString("latin1").replace(/[ \t]+(\r?\n)/g, "$1").replace(/=\r?\n/g, "")) : raw;
  return decodeBytes(b, charset || "utf-8");
}

/** A file's name from its parameters: plain, encoded words, or RFC 2231's (filename*=utf-8''…, filename*0*=…). */
export function paramName(p: Record<string, string>, key: string): string {
  const parts: string[] = [];
  let coded = false;
  if (p[`${key}*`] !== undefined) parts.push(p[`${key}*`]!), (coded = true);
  else if (p[key] !== undefined) return decodeWords(p[key]!);
  else
    for (let i = 0; i < 20; i++) {
      const v = p[`${key}*${i}`] ?? p[`${key}*${i}*`];
      if (v === undefined) break;
      coded ||= p[`${key}*${i}*`] !== undefined;
      parts.push(v);
    }
  const s = parts.join("");
  if (!coded) return s;
  const m = /^([^']*)'[^']*'(.*)$/s.exec(s);
  return decodeBytes(Buffer.from((m?.[2] ?? s).replace(/%([0-9a-f]{2})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16))), "latin1"), m?.[1] || "utf-8");
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", copy: "©", reg: "®", trade: "™", hellip: "…", mdash: "—", ndash: "–", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", bull: "•", middot: "·", euro: "€", pound: "£", eacute: "é", zwnj: "", zwj: "", shy: "" };
const entities = (s: string) =>
  s.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,8}));?/gi, (all, d: string, h: string, n: string) => {
    if (n) return ENTITIES[n.toLowerCase()] ?? all;
    const c = d ? Number(d) : parseInt(h, 16);
    return c > 0 && c <= 0x10ffff && !(c >= 0xd800 && c < 0xe000) ? String.fromCodePoint(c) : "";
  });

const VOID = new Set(["br", "hr", "img", "input", "meta", "link", "col", "area", "base", "embed", "source", "track", "wbr"]);
const DROPPED = new Set(["script", "style", "head", "title", "template", "svg", "noscript", "object", "iframe", "select", "textarea"]);
const BLOCK = new Set(["p", "div", "tr", "table", "ul", "ol", "li", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "section", "article", "header", "footer", "pre", "hr", "br"]);
const HIDING = /display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0(?![.\d]*[1-9])|opacity\s*:\s*0(?![.\d]*[1-9])|mso-hide\s*:\s*all|max-height\s*:\s*0(?![.\d]*[1-9])/i;

/**
 * An HTML mail as the words a person would see: what is hidden from them (a preview line, white-on-nothing instructions in a
 * display:none) is left out, since a mate must not act on words its person can't see. A link keeps where it goes.
 */
export function htmlToText(html: string): string {
  const out: string[] = [];
  const open: { tag: string; hidden: boolean; href?: string; at: number }[] = [];
  let hidden = 0;
  const TOKEN = /<!--[\s\S]*?(?:-->|$)|<(\/?)([a-z][a-z0-9:]*)((?:"[^"]*"|'[^']*'|[^'">])*)>|<![^>]*>|<\?[^>]*>|[^<]+|</gi;
  const close = (i: number) => {
    while (open.length > i) {
      const o = open.pop()!;
      if (o.hidden) hidden--;
      else if (o.href && !hidden) {
        const said = out.slice(o.at).join("").trim();
        if (said && !said.includes(o.href) && `mailto:${said}` !== o.href) out.push(` (${o.href})`);
      }
    }
  };
  for (const m of html.matchAll(TOKEN)) {
    const tag = m[2]?.toLowerCase();
    if (!tag) {
      if (!hidden && !/^<[!?]/.test(m[0])) out.push(entities(m[0]).replace(/[\s\u00a0]+/g, " "));
      continue;
    }
    if (!hidden && BLOCK.has(tag)) out.push("\n");
    if (!hidden && (tag === "td" || tag === "th") && !m[1]) out.push(" ");
    if (m[1]) {
      let i = open.length - 1;
      while (i >= 0 && open[i]!.tag !== tag) i--;
      if (i >= 0) close(i);
      continue;
    }
    if (!hidden && tag === "li") out.push("- ");
    if (VOID.has(tag) || /\/\s*$/.test(m[3] ?? "")) continue;
    const attrs = entities(m[3] ?? "");
    const hides = DROPPED.has(tag) || /(^|\s)hidden(\s|=|$)/i.test(attrs.replace(/"[^"]*"|'[^']*'/g, "")) || HIDING.test(/style\s*=\s*("[^"]*"|'[^']*'|\S+)/i.exec(attrs)?.[1] ?? "");
    const href = tag === "a" ? /href\s*=\s*(?:"([^"]*)"|'([^']*)'|(\S+))/i.exec(attrs) : null;
    const to = (href?.[1] ?? href?.[2] ?? href?.[3] ?? "").trim();
    if (hides) hidden++;
    open.push({ tag, hidden: hides, at: out.length, ...(/^(https?|mailto):/i.test(to) ? { href: to.slice(0, 500) } : {}) });
  }
  close(0);
  return tidy(out.join(""));
}

const tidy = (s: string) =>
  s
    .replace(/[ \t]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

/** Characters nobody sees: zero-width ones, direction overrides, tag letters. Words hidden in them would reach the mate alone. */
export const visible = (s: string) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\u{e0000}-\u{e007f}]/gu, "");

// ── Writing ─────────────────────────────────────────────────────────

export const MAX_RECIPIENTS = 50;
const ATOM = "[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+";
const ADDRESS = new RegExp(`^${ATOM}(?:\\.${ATOM})*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\\.)+[A-Za-z0-9-]{2,63}$`);

export interface Person {
  name: string;
  address: string;
}

/** Line breaks and control characters, in anything that becomes a header: refused, since one there is another header or another recipient. */
export function oneLine(s: string, what: string): string {
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(s)) throw new MailError(`The ${what} has a line break or a control character in it, which could add hidden headers. Give it as one plain line.`);
  if (visible(s) !== s) throw new MailError(`The ${what} has invisible characters in it. Give it as plain text.`);
  return s.trim();
}

/** "Ana <ana@…>", "ana@…", or a list of them with commas. Anything not plainly an address is refused rather than guessed at. */
export function parsePeople(v: unknown, what: string): Person[] {
  const given = Array.isArray(v) ? v : v === undefined || v === null || v === "" ? [] : [v];
  const out: Person[] = [];
  for (const g of given) {
    if (typeof g !== "string") throw new MailError(`Give "${what}" as addresses.`);
    for (const part of oneLine(g, `"${what}" line`).match(/(?:"[^"]*"|[^",;])+/g) ?? []) {
      const p = part.trim();
      if (!p) continue;
      const m = /^(.*?)\s*<([^<>]*)>$/.exec(p);
      const address = (m ? m[2]! : p).trim();
      if (!ADDRESS.test(address) || address.length > 254) throw new MailError(`"${p.slice(0, 120)}" in "${what}" isn't an email address.`);
      if ((m?.[1] ?? "").length > 200) throw new MailError(`The name for ${address} in "${what}" is too long.`);
      if (!out.some((o) => o.address.toLowerCase() === address.toLowerCase())) out.push({ name: (m?.[1] ?? "").replace(/^"|"$/g, "").trim(), address });
    }
  }
  return out;
}

export const showPerson = (p: Person) => (p.name ? `${p.name} <${p.address}>` : p.address);

const encodeWord = (s: string): string => {
  if (/^[\x20-\x7e]*$/.test(s) && !s.includes("=?")) return s;
  // 45 bytes to a word (RFC 2047's 75 characters), never splitting a letter.
  const words: string[] = [];
  let cur = "";
  for (const ch of s) {
    if (Buffer.byteLength(cur + ch) > 45) words.push(cur), (cur = "");
    cur += ch;
  }
  words.push(cur);
  return words.map((w) => `=?utf-8?B?${Buffer.from(w).toString("base64")}?=`).join("\r\n ");
};

const person = (p: Person) => {
  if (!p.name) return p.address;
  const plain = /^[\x20-\x7e]*$/.test(p.name) && !p.name.includes("=?");
  return `${plain ? `"${p.name.replace(/["\\]/g, "\\$&")}"` : encodeWord(p.name)} <${p.address}>`;
};

const quotedPrintable = (text: string): string =>
  text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => {
      let out = "";
      let len = 0;
      const b = Buffer.from(line, "utf8");
      b.forEach((c, i) => {
        const last = i === b.length - 1;
        const s = (c >= 33 && c <= 126 && c !== 61) || ((c === 32 || c === 9) && !last) ? String.fromCharCode(c) : `=${c.toString(16).toUpperCase().padStart(2, "0")}`;
        if (len + s.length > 75) (out += "=\r\n"), (len = 0);
        out += s;
        len += s.length;
      });
      return out;
    })
    .join("\r\n");

export interface Outgoing {
  from: Person;
  to: Person[];
  cc: Person[];
  bcc: Person[];
  subject: string;
  body: string;
  /** The Message-ID answered, and the thread it was in. */
  inReplyTo?: string;
  references?: string;
}

const RFC_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const RFC_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const rfcDate = (d: Date) => `${RFC_DAYS[d.getUTCDay()]}, ${d.getUTCDate()} ${RFC_MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()} ${d.toISOString().slice(11, 19)} +0000`;

/** Message-IDs only as they are written: "<a@b>", spaces between. */
const ids = (s: string | undefined) => (s?.match(/<[^<>\s]{1,250}>/g) ?? []).filter((x) => /^[\x21-\x7e]+$/.test(x)).slice(-20);

/** The message as it goes out. Bcc is never in it: those people are only told to the server, except in a draft, which has nowhere else to keep them. */
export function compose(m: Outgoing, o: { draft?: boolean; at?: Date } = {}): { raw: string; id: string } {
  const id = `<${randomBytes(16).toString("hex")}@${m.from.address.split("@")[1]}>`;
  const re = ids(m.inReplyTo).slice(-1);
  const list = (p: Person[]) => p.map(person).join(",\r\n ");
  const head = [
    `From: ${person(m.from)}`,
    ...(m.to.length ? [`To: ${list(m.to)}`] : []),
    ...(m.cc.length ? [`Cc: ${list(m.cc)}`] : []),
    ...(o.draft && m.bcc.length ? [`Bcc: ${list(m.bcc)}`] : []),
    `Subject: ${encodeWord(m.subject)}`,
    `Date: ${rfcDate(o.at ?? new Date())}`,
    `Message-ID: ${id}`,
    ...(re.length ? [`In-Reply-To: ${re[0]}`, `References: ${[...new Set([...ids(m.references), ...re])].join("\r\n ")}`] : []),
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: quoted-printable",
  ];
  return { raw: `${head.join("\r\n")}\r\n\r\n${quotedPrintable(m.body)}\r\n`, id };
}
