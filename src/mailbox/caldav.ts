import { randomUUID } from "node:crypto";
import { MailError, httpsAsk, type Got } from "./net.js";
import { changeEvent, buildEvent, eventsIn, readOne, type CalEvent, type EventDraft } from "./ics.js";
import { visible } from "./mime.js";

/**
 * Calendars over CalDAV (iCloud, Fastmail): finding a person's calendars from the provider's one address, reading a span of time, and
 * putting an event. The password goes to the provider's own hosts and nowhere an answer points to (net.ts httpsAsk).
 */

export interface DavAccount {
  url: string;
  user: string;
  password: string;
}
export interface DavCalendar {
  href: string;
  name: string;
  writable: boolean;
}

const entity = (s: string) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>|&(?:#(\d+)|#x([0-9a-f]+)|(lt|gt|amp|quot|apos));/gi, (_, c?: string, d?: string, h?: string, n?: string) => (c !== undefined ? c : d || h ? String.fromCodePoint(Math.min(0x10ffff, d ? Number(d) : parseInt(h!, 16))) : { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" }[n!.toLowerCase()]!));

/** What is inside each element of a name, whatever prefix the server gives it. */
function inside(xml: string, name: string): string[] {
  const out: string[] = [];
  const re = new RegExp(`<((?:[\\w.-]+:)?${name})(?:\\s[^<>]*?)?(?:/>|>([\\s\\S]*?)</\\1\\s*>)`, "gi");
  for (const m of xml.matchAll(re)) out.push(m[2] ?? "");
  return out;
}
const hrefIn = (xml: string | undefined) => (xml === undefined ? undefined : entity(inside(xml, "href")[0] ?? "").trim() || undefined);
const responses = (xml: string) =>
  inside(xml, "response").map((r) => ({
    href: hrefIn(r) ?? "",
    // Only what the server found: a 404 block names the properties it hasn't got.
    props: inside(r, "propstat").filter((p) => /\s2\d\d\s/.test(inside(p, "status")[0] ?? " 200 ")).join(""),
  }));

const escapeXml = (s: string) => s.replace(/[<>&"]/g, (c) => `&#${c.charCodeAt(0)};`);
const auth = (a: DavAccount) => `Basic ${Buffer.from(`${a.user}:${a.password}`).toString("base64")}`;

async function ask(a: DavAccount, url: string, method: string, body?: string, headers: Record<string, string> = {}): Promise<Got> {
  const r = await httpsAsk(url, { method, auth: auth(a), authFor: a.url, headers: { ...(body !== undefined && !headers["content-type"] ? { "content-type": "application/xml; charset=utf-8" } : {}), ...headers }, ...(body !== undefined ? { body } : {}) });
  const host = new URL(a.url).hostname;
  if (r.status === 401) throw new MailError(`${host} refused the password.`, "auth");
  if (r.status === 429 || r.status === 503) throw new MailError(`${host} is asking for a pause. Try again in a few minutes.`);
  return r;
}

const find = (a: DavAccount, url: string, depth: string, props: string) =>
  ask(a, url, "PROPFIND", `<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop>${props}</d:prop></d:propfind>`, { depth });

/** The person's calendars that hold events, from the provider's address: who they are there, where theirs are kept, and which. */
export async function calendarsOf(a: DavAccount): Promise<DavCalendar[]> {
  const host = new URL(a.url).hostname;
  const lost = new MailError(`${host} answered, but Friday found no calendars there.`, "host");
  let me: string | undefined;
  for (const at of [a.url, new URL("/.well-known/caldav", a.url).href]) {
    const r = await find(a, at, "0", "<d:current-user-principal/>");
    const to = r.status === 207 ? hrefIn(inside(responses(r.text).map((x) => x.props).join(""), "current-user-principal")[0]) : undefined;
    if (to) {
      me = new URL(to, r.url).href;
      break;
    }
  }
  if (!me) throw lost;
  const h = await find(a, me, "0", "<c:calendar-home-set/>");
  const home = hrefIn(inside(responses(h.text).map((x) => x.props).join(""), "calendar-home-set")[0]);
  if (!home) throw lost;
  const at = new URL(home, h.url).href;
  const l = await find(a, at, "1", "<d:resourcetype/><d:displayname/><c:supported-calendar-component-set/><d:current-user-privilege-set/>");
  const out = responses(l.text).flatMap((x) => {
    const kind = inside(x.props, "resourcetype")[0] ?? "";
    const holds = inside(x.props, "supported-calendar-component-set")[0];
    if (!/<(?:[\w.-]+:)?calendar[\s/>]/i.test(kind) || (holds && !/name=["']VEVENT["']/i.test(holds))) return [];
    const may = inside(x.props, "current-user-privilege-set")[0];
    return [{ href: new URL(x.href, l.url).href, name: visible(entity(inside(x.props, "displayname")[0] ?? "")).trim().slice(0, 100) || "Calendar", writable: !may || /<(?:[\w.-]+:)?(?:all|write|write-content|bind)[\s/>]/i.test(may) }];
  });
  if (!out.length) throw lost;
  return out;
}

const stamp = (ms: number) => `${new Date(ms).toISOString().slice(0, 19).replace(/[-:]/g, "")}Z`;

export async function davEvents(a: DavAccount, calendars: DavCalendar[], from: number, to: number): Promise<(CalEvent & { calendar: string })[]> {
  const got = await Promise.all(
    calendars.map(async (c) => {
      const r = await ask(a, c.href, "REPORT", `<?xml version="1.0" encoding="utf-8"?><c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range start="${escapeXml(stamp(from))}" end="${escapeXml(stamp(to))}"/></c:comp-filter></c:comp-filter></c:filter></c:calendar-query>`, { depth: "1" });
      if (r.status !== 207) throw new MailError(`${new URL(a.url).hostname} couldn't list "${c.name}" (it answered ${r.status}).`);
      return responses(r.text).flatMap((x) => {
        const ics = entity(inside(x.props, "calendar-data")[0] ?? "");
        if (!ics.trim()) return [];
        try {
          return eventsIn(ics, from, to).map((e) => ({ ...e, href: new URL(x.href, r.url).href, calendar: c.name }));
        } catch {
          return [];
        }
      });
    }),
  );
  return got.flat().sort((p, q) => p.start - q.start);
}

export interface DavEvent {
  href: string;
  etag: string;
  ics: string;
  draft: EventDraft;
  attendees: string[];
}

export async function davEvent(a: DavAccount, href: string): Promise<DavEvent> {
  const r = await ask(a, href, "GET");
  if (r.status !== 200) throw new MailError("That event isn't there any more. List the events again.");
  const etag = r.headers.get("etag");
  if (!etag) throw new MailError(`${new URL(a.url).hostname} gives no way to change an event without losing what others changed. Change it in the calendar itself.`);
  return { href, etag, ics: r.text, ...readOne(r.text) };
}

/** Puts a new event, or the changed one if nobody changed it meanwhile. */
export async function putEvent(a: DavAccount, to: { calendar: string } | DavEvent, d: EventDraft): Promise<void> {
  const uid = randomUUID();
  const fresh = "calendar" in to;
  const url = fresh ? new URL(`${uid}.ics`, to.calendar.endsWith("/") ? to.calendar : `${to.calendar}/`).href : to.href;
  const r = await ask(a, url, "PUT", fresh ? buildEvent(d, uid) : changeEvent(to.ics, d), { "content-type": "text/calendar; charset=utf-8", ...(fresh ? { "if-none-match": "*" } : { "if-match": to.etag }) });
  if (r.status === 412) throw new MailError("Someone changed that event in the meantime, so it was left as it is. Look at it again first.");
  if (r.status === 403) throw new MailError("That calendar can only be read.");
  if (r.status < 200 || r.status >= 300) throw new MailError(`${new URL(a.url).hostname} didn't take the event (it answered ${r.status}).`);
}
