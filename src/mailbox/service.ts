import { randomBytes } from "node:crypto";
import { addConnection, patchConnection, readStore, removeConnection, retestConnection, setOwnAccounts, type Connection } from "../runner/connections.js";
import { calendarsOf, davEvent, davEvents, putEvent, type DavAccount, type DavEvent } from "./caldav.js";
import { eventsIn, type CalEvent, type EventDraft } from "./ics.js";
import { withImap, type Folder, type Imap, type ImapAccount, type MailRead, type MailRow } from "./imap.js";
import { compose, parsePeople, type Outgoing } from "./mime.js";
import { MailError, httpsAsk, testCaldav } from "./net.js";
import { CALENDAR_PRESETS, MAIL_PRESETS, NO_OUTLOOK, isOutlook, providerFor, type CalendarProvider, type MailProvider } from "./presets.js";
import { checkSmtp, sendMail, type SmtpAccount } from "./smtp.js";
import { MailboxStore, hashOf, hide, newBearer, type MailboxAccount } from "./store.js";

/**
 * Email and Calendar, as Friday's own apps (Arun, 2026-12-26: "crew mates should work like a hired assistant"): Google's own servers
 * answer only its preview projects, so these reach any mailbox with an app password, and a calendar by its private link or CalDAV.
 *
 * Each account is a connection like any other (runner/connections.ts), to an address of this Friday's (routes.ts), so everything
 * that gives apps to a crew mate, at a level, gives these. What only reads or drafts is there (tools.ts). Sending a mail and putting an
 * event are Friday's own tools (outgoing.ts), which always ask the person.
 */

export interface AccountView {
  id: string;
  kind: "email" | "calendar";
  address: string;
  provider: string;
  /** A calendar that can only be read. */
  readOnly?: boolean;
}

export type UpcomingEvent = { id: string; title: string; start: number; end: number; allDay: boolean; location?: string; attendees?: string[]; link?: string };

const str = (v: unknown, max = 500) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const MAX_ACCOUNTS = 20;
const LINK_TTL_MS = 2 * 60_000;
/** A link to a calendar takes this much and no more: ten years of meetings are a few MB. */
const LINK_MAX = 10_000_000;

const HOW_REFUSED: Partial<Record<string, string>> = {
  gmail: "Google refused that. It takes an app password here, not your usual one.",
  icloud: "Apple refused that. It takes an app-specific password here, not your usual one.",
  fastmail: "Fastmail refused that. It takes an app password here, with access to what you're connecting.",
  yahoo: "Yahoo refused that. It takes an app password here, not your usual one.",
};

export class Mailbox {
  private links = new Map<string, { at: number; text: Promise<string> }>();

  constructor(
    readonly store: MailboxStore,
    private readonly selfUrl: () => string,
  ) {}

  /** Once this Friday listens: its accounts' connections come to the port it has now, and their secrets are hidden from here on. */
  async start(): Promise<void> {
    setOwnAccounts({
      removed: (id) => this.store.remove(id),
      problem: async (id) => {
        const a = await this.store.get(id);
        if (!a) return { error: "It isn't connected to this Friday any more. Connect it again.", kind: "auth" };
        return this.check(a).then(
          () => null,
          (e: Error) => ({ error: e.message, kind: e instanceof MailError && e.kind === "auth" ? ("auth" as const) : ("start" as const) }),
        );
      },
    });
    await this.store.hideAll();
    const kept = (await readStore()).servers;
    for (const a of await this.store.list()) {
      const c = kept.find((x) => x.id === a.id);
      if (c && c.url !== this.urlOf(a.id)) await patchConnection(a.id, { url: this.urlOf(a.id) });
    }
  }

  private urlOf = (id: string) => `${this.selfUrl()}/api/mailbox/mcp/${id}`;

  /** The accounts connected here: whose connection is still there (a removed one's password goes with it). */
  async accounts(): Promise<MailboxAccount[]> {
    const here = new Set((await readStore()).servers.map((c) => c.id));
    return (await this.store.list()).filter((a) => here.has(a.id));
  }

  view = (a: MailboxAccount): AccountView => ({ id: a.id, kind: a.kind, address: a.address, provider: a.provider, ...(a.kind === "calendar" && !writable(a) ? { readOnly: true } : {}) });

  // ── Connecting ────────────────────────────────────────────────────

  /** Checked with the provider first, then kept: nothing that doesn't open is. Given again, the same account takes the new password. */
  async connect(b: Record<string, unknown>): Promise<{ account: AccountView; server: Connection }> {
    const kind = b.kind === "calendar" ? "calendar" : "email";
    const made = kind === "email" ? await this.openMail(b) : await this.openCalendar(b);
    const list = await this.accounts();
    const had = list.find((a) => a.kind === kind && (a.id === b.id || (a.address.toLowerCase() === made.account.address.toLowerCase() && a.provider === made.account.provider)));
    if (!had && list.length >= MAX_ACCOUNTS) throw new MailError(`${MAX_ACCOUNTS} accounts are connected already. Disconnect one first.`);
    const id = had?.id ?? randomBytes(6).toString("hex");
    const bearer = newBearer();
    hide({ address: made.account.address }, bearer);
    this.links.delete(id);
    const kept = await this.store.put({ ...made.account, id, kind, bearer: hashOf(bearer), at: had?.at ?? Date.now() }, made.secret);
    const headers = { Authorization: `Bearer ${bearer}` };
    try {
      if (had) {
        await patchConnection(id, { url: this.urlOf(id), headers });
        return { account: this.view(kept), server: await retestConnection(id) };
      }
      const server = await addConnection({ name: kind, transport: "http", url: this.urlOf(id), headers, needs: [], catalog: kind }, undefined, { id, account: kept.address });
      return { account: this.view(kept), server };
    } catch (e) {
      if (!had) await this.store.remove(id);
      throw e;
    }
  }

  private async openMail(b: Record<string, unknown>): Promise<{ account: Pick<MailboxAccount, "address" | "provider" | "imap" | "smtp">; secret: string }> {
    const address = parsePeople(str(b.address, 254), "address")[0]?.address;
    if (!address) throw new MailError("Type the email address.");
    if (isOutlook(address)) throw new MailError(NO_OUTLOOK);
    const asked = str(b.provider, 20);
    const provider = (asked === "other" || asked in MAIL_PRESETS ? asked : (providerFor(address) ?? "other")) as MailProvider;
    const preset = provider === "other" ? null : MAIL_PRESETS[provider];
    const at = (host: unknown, port: unknown, usual: number) => ({ host: str(host, 253).toLowerCase(), port: Number(port) || usual });
    const imap = preset?.imap ?? at(b.imapHost, b.imapPort, 993);
    const smtp = preset?.smtp ?? at(b.smtpHost, b.smtpPort, 465);
    if (!imap.host || !smtp.host) throw new MailError("Friday doesn't know that provider. Type its IMAP and SMTP servers, from its help page.");
    for (const p of [imap.port, smtp.port]) if (!Number.isInteger(p) || p < 1 || p > 65_535) throw new MailError("That isn't a port.");
    const password = passwordOf(b.password, provider);
    // iCloud takes the part before the @ for reading, and the whole address for some accounts: whichever opens.
    const users = provider === "icloud" ? [address.split("@")[0]!, address] : [address];
    let user = "";
    let refused: Error | null = null;
    for (const u of users) {
      try {
        await withImap({ ...imap, user: u, password }, async () => {});
        user = u;
        break;
      } catch (e) {
        if (!(e instanceof MailError) || e.kind !== "auth") throw e;
        refused = e;
      }
    }
    if (!user) throw new MailError(HOW_REFUSED[provider] ?? refused!.message, "auth");
    await checkSmtp({ ...smtp, user: address, password }).catch((e: Error) => {
      throw new MailError(`Reading works, but sending doesn't. ${e.message}`, e instanceof MailError ? e.kind : "other");
    });
    return { account: { address, provider, imap: { ...imap, user }, smtp: { ...smtp, user: address } }, secret: password };
  }

  private async openCalendar(b: Record<string, unknown>): Promise<{ account: Pick<MailboxAccount, "address" | "provider" | "dav">; secret: string }> {
    const provider = (["link", "icloud", "fastmail"].includes(String(b.provider)) ? b.provider : "link") as CalendarProvider;
    if (provider === "link") {
      const url = str(b.url, 2000).replace(/^webcals?:/i, "https:");
      if (!/^https:\/\//i.test(url)) throw new MailError("Paste the calendar's private address: it starts with https.");
      hide({ address: "" }, url);
      const text = await this.fetchLink(url);
      eventsIn(text, Date.now(), Date.now() + 86_400_000);
      const named = /^X-WR-CALNAME[^:\r\n]*:(.+)$/im.exec(text)?.[1]?.replace(/\\(.)/g, "$1").trim().slice(0, 80);
      return { account: { address: named || new URL(url).hostname, provider }, secret: url };
    }
    const address = parsePeople(str(b.address, 254), "address")[0]?.address;
    if (!address) throw new MailError("Type the address you sign in with.");
    const password = passwordOf(b.password, provider);
    const url = testCaldav() ?? CALENDAR_PRESETS[provider].url;
    const calendars = await calendarsOf({ url, user: address, password }).catch((e: Error) => {
      throw e instanceof MailError && e.kind === "auth" ? new MailError(HOW_REFUSED[provider]!, "auth") : e;
    });
    return { account: { address, provider, dav: { url, calendars } }, secret: password };
  }

  async disconnect(id: string): Promise<void> {
    await removeConnection(id);
    await this.store.remove(id);
    this.links.delete(id);
  }

  // ── Using one ─────────────────────────────────────────────────────

  private secretOf(a: MailboxAccount): string {
    const s = this.store.open(a);
    if (s === null) throw new MailError(`${a.address}'s password can't be opened on this computer any more.`, "auth");
    return s;
  }
  private imapOf = (a: MailboxAccount): ImapAccount => ({ ...a.imap!, password: this.secretOf(a) });
  private smtpOf = (a: MailboxAccount): SmtpAccount => ({ ...a.smtp!, password: this.secretOf(a) });
  private davOf = (a: MailboxAccount): DavAccount => ({ url: a.dav!.url, user: a.address, password: this.secretOf(a) });

  /** Whether it still opens. */
  private async check(a: MailboxAccount): Promise<void> {
    if (a.kind === "email") await withImap(this.imapOf(a), async () => {});
    else if (a.dav) await calendarsOf(this.davOf(a));
    else {
      this.links.delete(a.id);
      await this.linkText(a);
    }
  }

  /** Something done with an account; a password refused marks its connection signed out, which is what a mate and the page go by. */
  async using<T>(a: MailboxAccount, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof MailError && e.kind === "auth") {
        await patchConnection(a.id, { status: { ok: false, at: Date.now(), kind: "auth", error: e.message } }).catch(() => {});
        throw new MailError(`${e.message} ${a.address} is signed out: ask for it with Friday's request_app, or ask the person to connect it again on the Plugins page.`, "auth");
      }
      throw e;
    }
  }

  private mail = <T>(a: MailboxAccount, fn: (c: Imap) => Promise<T>) => this.using(a, () => withImap(this.imapOf(a), fn));

  folders = (a: MailboxAccount): Promise<Folder[]> => this.mail(a, (c) => c.folders());
  search = (a: MailboxAccount, query: string, folder: string, limit: number): Promise<{ rows: MailRow[]; total: number }> => this.mail(a, async (c) => c.search(folder ? await folderNamed(c, folder) : "INBOX", query, limit));
  read = (a: MailboxAccount, id: string): Promise<MailRead> => this.mail(a, (c) => c.read(id));

  saveDraft = (a: MailboxAccount, m: Outgoing): Promise<void> =>
    this.mail(a, async (c) => {
      const to = await c.special("drafts");
      if (!to) throw new MailError(`${a.address} has no Drafts folder.`);
      await c.append(to, compose(m, { draft: true }).raw, "\\Draft \\Seen");
    });

  /** Sent, and kept in Sent where the provider doesn't do that by itself. What it returns is said to the mate. */
  async send(a: MailboxAccount, m: Outgoing): Promise<string> {
    const { raw, id } = compose(m);
    await this.using(a, () => sendMail(this.smtpOf(a), a.address, [...m.to, ...m.cc, ...m.bcc].map((p) => p.address), raw));
    if (a.provider === "gmail") return "Sent.";
    const kept = await withImap(this.imapOf(a), async (c) => {
      const sent = await c.special("sent");
      if (!sent) return false;
      if (!(await c.has(sent, id))) await c.append(sent, raw, "\\Seen");
      return true;
    }).catch(() => false);
    return kept ? "Sent." : "Sent. A copy couldn't be kept in the Sent folder.";
  }

  private async fetchLink(url: string): Promise<string> {
    const r = await httpsAsk(url, { max: LINK_MAX, headers: { accept: "text/calendar, */*;q=0.1" } });
    if (r.status === 401 || r.status === 403 || r.status === 404 || r.status === 410) throw new MailError(`That calendar's address doesn't work (${r.status}). Copy its private address again.`, "auth");
    if (r.status !== 200) throw new MailError(`The calendar answered ${r.status}. Try again in a few minutes.`);
    return r.text;
  }
  private linkText(a: MailboxAccount): Promise<string> {
    const had = this.links.get(a.id);
    if (had && Date.now() - had.at < LINK_TTL_MS) return had.text;
    const text = Promise.resolve().then(() => this.fetchLink(this.secretOf(a)));
    this.links.set(a.id, { at: Date.now(), text });
    text.catch(() => this.links.get(a.id)?.text === text && this.links.delete(a.id));
    return text;
  }

  events = (a: MailboxAccount, from: number, to: number): Promise<(CalEvent & { calendar?: string })[]> =>
    this.using(a, async () => (a.dav ? davEvents(this.davOf(a), a.dav.calendars, from, to) : eventsIn(await this.linkText(a), from, to)));

  event = (a: MailboxAccount, href: string): Promise<DavEvent> => this.using(a, () => davEvent(this.davOf(a), href));
  putEvent = (a: MailboxAccount, to: { calendar: string } | DavEvent, d: EventDraft): Promise<void> => this.using(a, () => putEvent(this.davOf(a), to, d));

  /** Every calendar's events in a span of time. One that can't be read is left out: this never fails for the others. */
  async upcoming(fromMs: number, toMs: number): Promise<UpcomingEvent[]> {
    const cals = (await this.accounts()).filter((a) => a.kind === "calendar");
    const got = await Promise.all(cals.map((a) => this.events(a, fromMs, toMs).catch(() => [])));
    return got
      .flat()
      .sort((a, b) => a.start - b.start)
      .map(({ id, title, start, end, allDay, location, attendees, link }) => ({ id, title, start, end, allDay, ...(location ? { location } : {}), ...(attendees ? { attendees } : {}), ...(link ? { link } : {}) }));
  }
}

/** Google and Yahoo show theirs in groups of four, with spaces that aren't part of it. */
function passwordOf(v: unknown, provider: string): string {
  const raw = typeof v === "string" ? v.trim().slice(0, 500) : "";
  const p = provider === "other" ? raw : raw.replace(/\s+/g, "");
  if (!p) throw new MailError("Paste the app password.");
  if (/[\u0000-\u001f\u007f]/.test(p)) throw new MailError("That password has a line break in it. Paste it as one line.");
  return p;
}

export const writable = (a: MailboxAccount) => !!a.dav?.calendars.some((c) => c.writable);

/** A folder by what a mate calls it: its name, its path, or what it is for. */
async function folderNamed(c: Imap, asked: string): Promise<string> {
  const want = asked.trim().toLowerCase();
  if (want === "inbox") return "INBOX";
  const all = await c.folders();
  const f = all.find((x) => x.name.toLowerCase() === want || x.path.toLowerCase() === want) ?? all.find((x) => x.use === want.replace(/^spam$/, "junk").replace(/ mail$/, "")) ?? all.find((x) => x.name.toLowerCase().split(/[/.]/).pop() === want);
  if (!f) throw new MailError(`There is no folder called "${asked.slice(0, 80)}". There are: ${all.slice(0, 40).map((x) => x.name).join(", ")}.`);
  return f.path;
}
