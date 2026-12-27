import { MailError } from "./net.js";
import { visible } from "./mime.js";

/**
 * Calendar files (RFC 5545): reading events out of one with repeats and time zones worked out, and writing a plain one.
 *
 * Times are worked in "floating" milliseconds: the wall clock's reading as if it were UTC. A repeat steps through those (every Monday
 * at 9 is at 9 on the wall, summer or winter) and only then becomes a real moment, by its zone's offset on that day.
 */

export interface CalEvent {
  id: string;
  title: string;
  /** Moments. An all-day event runs from this computer's midnight to midnight. */
  start: number;
  end: number;
  allDay: boolean;
  location?: string;
  notes?: string;
  attendees?: string[];
  link?: string;
  repeats?: boolean;
  /** Where a CalDAV server keeps it. */
  href?: string;
}

const DAY = 86_400_000;
export const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

// ── Zones ───────────────────────────────────────────────────────────

const formats = new Map<string, Intl.DateTimeFormat | null>();
function formatFor(zone: string): Intl.DateTimeFormat | null {
  let f = formats.get(zone);
  if (f === undefined) {
    try {
      f = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", era: "short" });
    } catch {
      f = null;
    }
    if (formats.size > 500) formats.clear();
    formats.set(zone, f);
  }
  return f;
}
export const knownZone = (zone: string) => !!formatFor(zone);

/** What a zone's clocks read at a moment, as floating time. */
export function wallAt(ms: number, zone: string): number {
  const p: Record<string, string> = {};
  for (const x of formatFor(zone)!.formatToParts(ms)) p[x.type] = x.value;
  return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
}

/** A wall-clock time as a moment. One that never happens (clocks jump over it) is read by the offset before the jump; one that happens twice is the first. */
function resolve(wall: number, offset: (ms: number) => number): number {
  const before = offset(wall - DAY);
  const after = offset(wall + DAY);
  const ok = [wall - before, wall - after].filter((t) => wall - t === offset(t));
  return ok.length ? Math.min(...ok) : wall - before;
}
export const momentOf = (wall: number, zone: string) => resolve(wall, (ms) => wallAt(ms, zone) - Math.floor(ms / 1000) * 1000);

/** Outlook writes Windows' names for zones; the ones most calendars carry. */
const WINDOWS: Record<string, string> = {
  "Eastern Standard Time": "America/New_York", "Central Standard Time": "America/Chicago", "Mountain Standard Time": "America/Denver", "US Mountain Standard Time": "America/Phoenix", "Pacific Standard Time": "America/Los_Angeles", "Alaskan Standard Time": "America/Anchorage", "Hawaiian Standard Time": "Pacific/Honolulu", "Atlantic Standard Time": "America/Halifax", "E. South America Standard Time": "America/Sao_Paulo",
  "GMT Standard Time": "Europe/London", "Greenwich Standard Time": "Atlantic/Reykjavik", "W. Europe Standard Time": "Europe/Berlin", "Romance Standard Time": "Europe/Paris", "Central Europe Standard Time": "Europe/Budapest", "Central European Standard Time": "Europe/Warsaw", "GTB Standard Time": "Europe/Bucharest", "FLE Standard Time": "Europe/Kiev", "E. Europe Standard Time": "Europe/Chisinau", "Turkey Standard Time": "Europe/Istanbul", "Russian Standard Time": "Europe/Moscow", "Israel Standard Time": "Asia/Jerusalem", "South Africa Standard Time": "Africa/Johannesburg", "Egypt Standard Time": "Africa/Cairo",
  "Arab Standard Time": "Asia/Riyadh", "Arabian Standard Time": "Asia/Dubai", "Pakistan Standard Time": "Asia/Karachi", "India Standard Time": "Asia/Kolkata", "SE Asia Standard Time": "Asia/Bangkok", "China Standard Time": "Asia/Shanghai", "Singapore Standard Time": "Asia/Singapore", "Taipei Standard Time": "Asia/Taipei", "Tokyo Standard Time": "Asia/Tokyo", "Korea Standard Time": "Asia/Seoul", "AUS Eastern Standard Time": "Australia/Sydney", "E. Australia Standard Time": "Australia/Brisbane", "Cen. Australia Standard Time": "Australia/Adelaide", "W. Australia Standard Time": "Australia/Perth", "New Zealand Standard Time": "Pacific/Auckland",
};

// ── The file ────────────────────────────────────────────────────────

interface Prop {
  name: string;
  params: Record<string, string>;
  value: string;
}
interface Comp {
  name: string;
  props: Prop[];
  kids: Comp[];
}

const unfold = (ics: string) => ics.replace(/\r\n?/g, "\n").replace(/\n[ \t]/g, "").split("\n");

function propOf(line: string): Prop | null {
  const m = /^([A-Za-z0-9-]+)((?:;[A-Za-z0-9-]+=(?:"[^"]*"|[^":;,]*)(?:,(?:"[^"]*"|[^":;,]*))*)*):(.*)$/s.exec(line);
  if (!m) return null;
  const params: Record<string, string> = Object.create(null);
  for (const p of m[2]!.matchAll(/;([A-Za-z0-9-]+)=((?:"[^"]*"|[^":;])*)/g)) params[p[1]!.toUpperCase()] = p[2]!.replace(/"/g, "");
  return { name: m[1]!.toUpperCase(), params, value: m[3]! };
}

function parse(ics: string): Comp {
  const root: Comp = { name: "", props: [], kids: [] };
  const stack = [root];
  for (const line of unfold(ics)) {
    const p = line ? propOf(line) : null;
    if (!p) continue;
    if (p.name === "BEGIN") {
      const c: Comp = { name: p.value.trim().toUpperCase(), props: [], kids: [] };
      stack.at(-1)!.kids.push(c);
      if (stack.length > 20) throw new MailError("That calendar file is broken.");
      stack.push(c);
    } else if (p.name === "END") {
      if (stack.length > 1) stack.pop();
    } else stack.at(-1)!.props.push(p);
  }
  return root;
}

const prop = (c: Comp, name: string) => c.props.find((p) => p.name === name);
const untext = (s: string) => visible(s.replace(/\\([\\;,nN])/g, (_, c: string) => (c === "n" || c === "N" ? "\n" : c))).trim();

/** "20260308T090000Z", "20260308T090000" or "20260308". */
function wallOf(v: string): { wall: number; utc: boolean; date: boolean } | null {
  const m = /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)?(Z)?)?$/.exec(v.trim());
  if (!m) return null;
  return { wall: Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0), Number(m[6] ?? 0)), utc: !!m[7], date: m[4] === undefined };
}

function durationOf(v: string): number {
  const m = /^([+-]?)P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(v.trim());
  if (!m) return 0;
  const n = (i: number) => Number(m[i] ?? 0);
  return (m[1] === "-" ? -1 : 1) * (n(2) * 7 * DAY + n(3) * DAY + n(4) * 3_600_000 + n(5) * 60_000 + n(6) * 1000);
}

// ── Repeats ─────────────────────────────────────────────────────────

const WEEKDAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
const midnight = (w: number) => Math.floor(w / DAY) * DAY;
const nums = (v: string | undefined) => (v ? v.split(",").map(Number).filter(Number.isInteger) : null);

/**
 * A rule's times, on the wall, in order. `from` lets a rule without a COUNT start near what is asked, rather than at the beginning
 * of a meeting that is ten years old. A rule Friday can't work out gives null: the caller shows the one date it is sure of.
 */
function* repeat(rule: string, start: number, from: number): Generator<number, void> {
  const r: Record<string, string> = Object.create(null);
  for (const p of rule.toUpperCase().split(";")) r[p.split("=")[0]!.trim()] = p.split("=")[1]?.trim() ?? "";
  const every = Math.max(1, Number(r.INTERVAL) || 1);
  const months = nums(r.BYMONTH);
  const monthdays = nums(r.BYMONTHDAY);
  const setpos = nums(r.BYSETPOS);
  const days = r.BYDAY ? r.BYDAY.split(",").flatMap((d) => (/^([+-]?\d+)?(SU|MO|TU|WE|TH|FR|SA)$/.test(d) ? [{ n: Number(/^[+-]?\d+/.exec(d)?.[0] ?? 0), day: WEEKDAYS.indexOf(d.slice(-2)) }] : [])) : null;
  const wkst = Math.max(0, WEEKDAYS.indexOf(r.WKST || "MO"));
  const s = new Date(start);
  const [Y, M, D] = [s.getUTCFullYear(), s.getUTCMonth(), s.getUTCDate()];
  const jump = !r.COUNT;
  const dow = (d: number) => new Date(d).getUTCDay();
  /** Which days of [first, last] a BYDAY names: all of them, or the nth from either end. */
  const byday = (first: number, last: number): number[] =>
    days!.flatMap(({ n, day }) => {
      const all: number[] = [];
      for (let d = first + ((day - dow(first) + 7) % 7) * DAY; d <= last; d += 7 * DAY) all.push(d);
      return n ? [n > 0 ? all[n - 1] : all[all.length + n]].filter((x) => x !== undefined) : all;
    });
  const inMonth = (y: number, m: number): number[] => {
    const first = Date.UTC(y, m, 1);
    const last = Date.UTC(y, m + 1, 0);
    const len = new Date(last).getUTCDate();
    const md = monthdays?.map((d) => (d > 0 ? d : len + 1 + d)).filter((d) => d >= 1 && d <= len).map((d) => first + (d - 1) * DAY);
    if (md && days) return md.filter((d) => days.some((x) => x.day === dow(d)));
    if (md) return md;
    if (days) return byday(first, last);
    return D <= len ? [first + (D - 1) * DAY] : [];
  };
  const okMonth = (d: number) => !months || months.includes(new Date(d).getUTCMonth() + 1);

  let period: (k: number) => number[];
  let k = 0;
  const near = (n: number) => (jump ? Math.max(0, Math.floor(n / every) - 1) : 0);
  if (r.FREQ === "DAILY") {
    k = near((from - start) / DAY);
    period = (i) => {
      const d = midnight(start) + i * every * DAY;
      const date = new Date(d);
      const len = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
      return okMonth(d) && (!days || days.some((x) => x.day === dow(d))) && (!monthdays || monthdays.some((x) => (x > 0 ? x : len + 1 + x) === date.getUTCDate())) ? [d] : [];
    };
  } else if (r.FREQ === "WEEKLY") {
    const week = midnight(start) - ((dow(start) - wkst + 7) % 7) * DAY;
    k = near((from - week) / (7 * DAY));
    period = (i) => (days ?? [{ day: dow(start) }]).map((x) => week + i * every * 7 * DAY + ((x.day - wkst + 7) % 7) * DAY).filter(okMonth);
  } else if (r.FREQ === "MONTHLY") {
    const f = new Date(Math.max(from, start));
    k = near((f.getUTCFullYear() - Y) * 12 + f.getUTCMonth() - M);
    period = (i) => {
      const at = M + i * every;
      return okMonth(Date.UTC(Y, at, 1)) ? inMonth(Y + Math.floor(at / 12), at % 12) : [];
    };
  } else if (r.FREQ === "YEARLY" && !r.BYWEEKNO && !r.BYYEARDAY) {
    k = near(new Date(Math.max(from, start)).getUTCFullYear() - Y);
    period = (i) => {
      const y = Y + i * every;
      if (months) return months.flatMap((m) => inMonth(y, m - 1));
      if (days && !monthdays) return byday(Date.UTC(y, 0, 1), Date.UTC(y, 11, 31));
      return monthdays ? [...Array(12).keys()].flatMap((m) => inMonth(y, m)) : inMonth(y, M);
    };
  } else {
    // By the hour, or by numbered weeks: only the date it is sure of.
    yield start;
    return;
  }
  // The first is always one, whatever the rule says of it.
  // "BYHOUR=9,17" is twice on each of its days. By the minute or second isn't a meeting: only the date it is sure of.
  const at = (k: string, own: number) => nums(r[k]) ?? [own];
  if (["BYHOUR", "BYMINUTE", "BYSECOND"].reduce((n, k) => n * (nums(r[k])?.length ?? 1), 1) > 100) return void (yield start);
  const times = at("BYHOUR", s.getUTCHours()).flatMap((h) => at("BYMINUTE", s.getUTCMinutes()).flatMap((m) => at("BYSECOND", s.getUTCSeconds()).map((x) => (h * 60 + m) * 60_000 + x * 1000)));
  let left = r.COUNT ? Number(r.COUNT) || 1 : Infinity;
  if (left-- > 0) yield start;
  let empty = 0;
  for (; left > 0 && empty < 5_000; k++) {
    let set = [...new Set(period(k).flatMap((d) => times.map((t) => d + t)))].sort((a, b) => a - b);
    if (setpos) set = setpos.map((n) => (n > 0 ? set[n - 1] : set[set.length + n])).filter((x) => x !== undefined).sort((a, b) => a - b);
    empty = set.length ? 0 : empty + 1;
    for (const d of set) {
      if (d <= start) continue;
      if (left-- <= 0) return;
      yield d;
    }
  }
}

// ── Events in a span of time ────────────────────────────────────────

const MAX_EVENTS = 2_000;
const MAX_STEPS = 60_000;

/** Every event, repeats worked out, that is on at some time from `from` up to `to`. */
export function eventsIn(ics: string, from: number, to: number, local = localZone()): CalEvent[] {
  if (!/BEGIN:VCALENDAR/i.test(ics.slice(0, 5_000))) throw new MailError("That address answers, but not with a calendar.", "host");
  const cals = parse(ics).kids.filter((c) => c.name === "VCALENDAR");
  const zones = new Map<string, Comp>();
  for (const c of cals) for (const z of c.kids) if (z.name === "VTIMEZONE") zones.set(prop(z, "TZID")?.value.trim() ?? "", z);

  const turns = new Map<string, { at: number; off: number }[]>();
  /** A zone nobody but this file knows, by the file's own rules for it. */
  const offsetByFile = (id: string, z: Comp) => (ms: number) => {
    let list = turns.get(id);
    if (!list) {
      list = [];
      const off = (v: string | undefined) => {
        const m = /^([+-])(\d\d)(\d\d)(\d\d)?$/.exec(v?.trim() ?? "");
        return m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 3_600_000 + Number(m[3]) * 60_000 + Number(m[4] ?? 0) * 1000) : 0;
      };
      for (const o of z.kids) {
        const s = wallOf(prop(o, "DTSTART")?.value ?? "");
        if (!s) continue;
        const [was, is] = [off(prop(o, "TZOFFSETFROM")?.value), off(prop(o, "TZOFFSETTO")?.value)];
        list.push({ at: s.wall - was, off: is });
        const rule = prop(o, "RRULE")?.value;
        const until = rule ? wallOf(/UNTIL=([^;]+)/i.exec(rule)?.[1] ?? "")?.wall ?? Infinity : 0;
        let n = 0;
        if (rule)
          for (const w of repeat(rule, s.wall, s.wall)) {
            if (w - was > Math.min(until, to + 400 * DAY) || n++ > 1_000) break;
            list.push({ at: w - was, off: is });
          }
      }
      list.sort((a, b) => a.at - b.at);
      turns.set(id, list);
    }
    return (list.filter((t) => t.at <= ms).at(-1) ?? list[0])?.off ?? 0;
  };
  const zoneOf = (id: string | undefined): ((wall: number) => number) => {
    if (!id) return (w) => momentOf(w, local);
    const z = zones.get(id);
    const name = [id, z && prop(z, "X-LIC-LOCATION")?.value.trim(), WINDOWS[id], /[A-Za-z_]+\/[A-Za-z_/+-]+$/.exec(id)?.[0], /(?:^|\/)([A-Z][A-Za-z]+\/[A-Za-z_+-]+)$/.exec(id)?.[1]].find((n) => n && knownZone(n));
    if (name) return (w) => momentOf(w, name);
    if (z) return (w) => resolve(w, offsetByFile(id, z));
    return (w) => momentOf(w, local);
  };
  const momentsOf = (p: Prop) =>
    p.value.split(",").flatMap((v) => {
      const w = wallOf(v.split("/")[0]!);
      return w ? [{ ...w, ms: w.utc ? w.wall : zoneOf(w.date ? undefined : p.params.TZID)(w.wall) }] : [];
    });

  const all = cals.flatMap((c) => c.kids).filter((c) => c.name === "VEVENT");
  // A repeat moved or cancelled on its own: the rule's time for it is skipped.
  const moved = new Map<string, Set<number>>();
  for (const e of all) {
    const rid = prop(e, "RECURRENCE-ID");
    const uid = prop(e, "UID")?.value ?? "";
    if (rid) for (const m of momentsOf(rid)) (moved.get(uid) ?? moved.set(uid, new Set()).get(uid)!).add(m.ms);
  }

  const out: CalEvent[] = [];
  let steps = 0;
  for (const e of all) {
    const ds = prop(e, "DTSTART");
    const s = ds && momentsOf(ds)[0];
    if (!s || /^CANCELLED$/i.test(prop(e, "STATUS")?.value.trim() ?? "")) continue;
    const uid = prop(e, "UID")?.value.trim() || `${s.ms}`;
    const own = !!prop(e, "RECURRENCE-ID");
    const de = prop(e, "DTEND");
    const en = de && momentsOf(de)[0];
    const lasts = Math.max(0, en ? (s.date ? en.wall - s.wall : en.ms - s.ms) : prop(e, "DURATION") ? durationOf(prop(e, "DURATION")!.value) : s.date ? DAY : 0);
    const toMoment = s.utc ? (w: number) => w : zoneOf(s.date ? undefined : ds.params.TZID);
    const rules = own ? [] : e.props.filter((p) => p.name === "RRULE");
    const extra = own ? [] : e.props.filter((p) => p.name === "RDATE").flatMap(momentsOf);
    const not = own ? [] : e.props.filter((p) => p.name === "EXDATE").flatMap(momentsOf);
    const skip = new Set(not.filter((x) => !x.date || s.date).map((x) => x.ms));
    const skipDays = new Set(s.date ? [] : not.filter((x) => x.date).map((x) => x.wall));
    const seen = new Set<number>();
    const put = (wall: number, ms: number) => {
      if (seen.has(ms) || skip.has(ms) || skipDays.has(midnight(wall)) || (!own && moved.get(uid)?.has(ms))) return;
      seen.add(ms);
      const end = s.date ? toMoment(wall + Math.max(DAY, lasts)) : ms + lasts;
      if (ms >= to || (end <= from && !(end === ms && ms >= from)) || out.length >= MAX_EVENTS) return;
      out.push(eventOf(e, uid, ms, end, s.date, rules.length + extra.length > 0 || own));
    };
    if (!rules.length) put(s.wall, s.ms);
    for (const rule of rules) {
      const u = wallOf(/UNTIL=([^;]+)/i.exec(rule.value)?.[1] ?? "");
      // A day either side: the wall clock and the moment are never further apart.
      for (const wall of repeat(rule.value, s.wall, from - lasts - DAY)) {
        if (wall > to + DAY || ++steps > MAX_STEPS) break;
        const ms = toMoment(wall);
        if (u && (u.date ? midnight(wall) > u.wall : (u.utc ? ms : wall) > u.wall)) break;
        put(wall, ms);
      }
    }
    for (const x of extra) put(x.wall, x.ms);
  }
  return out.sort((a, b) => a.start - b.start || a.title.localeCompare(b.title));
}

function eventOf(e: Comp, uid: string, start: number, end: number, allDay: boolean, repeats: boolean): CalEvent {
  const t = (n: string) => untext(prop(e, n)?.value ?? "");
  const [location, notes] = [t("LOCATION").slice(0, 500), t("DESCRIPTION").slice(0, 4_000)];
  const attendees = e.props
    .filter((p) => p.name === "ATTENDEE")
    .slice(0, 100)
    .map((p) => {
      const at = p.value.replace(/^mailto:/i, "").trim();
      const cn = p.params.CN?.trim();
      return untext(cn && cn !== at ? `${cn} <${at}>` : at).replace(/\s+/g, " ");
    });
  const url = [t("X-GOOGLE-CONFERENCE"), prop(e, "CONFERENCE")?.value ?? "", t("URL"), /https:\/\/[^\s<>"]*(?:zoom\.us|meet\.google\.com|teams\.(?:microsoft|live)\.com|webex\.com)[^\s<>"]*/.exec(`${location}\n${notes}`)?.[0] ?? ""].find((u) => /^https?:\/\/\S+$/.test(u));
  return { id: repeats ? `${uid}@${start}` : uid, title: t("SUMMARY").replace(/\s+/g, " ").slice(0, 500) || "Busy", start, end, allDay, ...(location ? { location } : {}), ...(notes ? { notes } : {}), ...(attendees.length ? { attendees } : {}), ...(url ? { link: url } : {}), ...(repeats ? { repeats } : {}) };
}

// ── Writing one ─────────────────────────────────────────────────────

export interface EventDraft {
  title: string;
  allDay: boolean;
  /** Moments; for an all-day event, floating midnights, the end the day after the last. */
  start: number;
  end: number;
  location: string;
  notes: string;
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");
const stamp = (ms: number, date = false) => {
  const d = new Date(ms);
  const day = `${pad(d.getUTCFullYear(), 4)}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
  return date ? day : `${day}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
};
const text = (s: string) => s.replace(/\r\n?/g, "\n").replace(/[\\;,]/g, "\\$&").replace(/\n/g, "\\n");

function fold(line: string): string {
  let out = "";
  let len = 0;
  for (const ch of line) {
    const n = Buffer.byteLength(ch);
    if (len + n > 74) (out += "\r\n "), (len = 1);
    out += ch;
    len += n;
  }
  return out;
}

const linesOf = (d: EventDraft) => [
  `SUMMARY:${text(d.title)}`,
  d.allDay ? `DTSTART;VALUE=DATE:${stamp(d.start, true)}` : `DTSTART:${stamp(d.start)}`,
  d.allDay ? `DTEND;VALUE=DATE:${stamp(d.end, true)}` : `DTEND:${stamp(d.end)}`,
  ...(d.location ? [`LOCATION:${text(d.location)}`] : []),
  ...(d.notes ? [`DESCRIPTION:${text(d.notes)}`] : []),
];

export const buildEvent = (d: EventDraft, uid: string, now = Date.now()) =>
  ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Friday//Calendar//EN", "BEGIN:VEVENT", `UID:${uid}`, `DTSTAMP:${stamp(now)}`, ...linesOf(d), "END:VEVENT", "END:VCALENDAR", ""].map(fold).join("\r\n");

/** An event as it is now, for a change to start from. One that repeats is refused: a change there is a question of which ones. */
export function readOne(ics: string, local = localZone()): { draft: EventDraft; attendees: string[] } {
  const events = parse(ics).kids.flatMap((c) => c.kids).filter((c) => c.name === "VEVENT");
  const e = events[0];
  if (!e) throw new MailError("That event isn't there any more.");
  if (events.length > 1 || e.props.some((p) => /^(RRULE|RDATE|RECURRENCE-ID)$/.test(p.name))) throw new MailError("That event repeats. Friday doesn't change repeating events: change it in the calendar itself.");
  const [ev] = eventsIn(ics, -8e15, 8e15, local);
  if (!ev) throw new MailError("That event was cancelled.");
  const wall = (p: string) => wallOf(prop(e, p)?.value ?? "")?.wall;
  const start = ev.allDay ? wall("DTSTART")! : ev.start;
  const lasts = durationOf(prop(e, "DURATION")?.value ?? "");
  const full = (n: string) => untext(prop(e, n)?.value ?? "");
  return { draft: { title: ev.title, allDay: ev.allDay, start, end: ev.allDay ? Math.max(start + DAY, wall("DTEND") ?? start + lasts) : ev.end, location: full("LOCATION"), notes: full("DESCRIPTION") }, attendees: ev.attendees ?? [] };
}

/** The same event with new words and times; its alarms, guests and everything else as they were. */
export function changeEvent(ics: string, d: EventDraft, now = Date.now()): string {
  const out: string[] = [];
  const stack: string[] = [];
  let seq = 0;
  for (const line of unfold(ics)) {
    if (!line) continue;
    const p = propOf(line);
    if (p?.name === "BEGIN") stack.push(p.value.trim().toUpperCase());
    const inEvent = stack.at(-1) === "VEVENT";
    if (inEvent && p?.name === "SEQUENCE") seq = Number(p.value) || 0;
    if (inEvent && p?.name === "END") out.push(...linesOf(d), `DTSTAMP:${stamp(now)}`, `LAST-MODIFIED:${stamp(now)}`, `SEQUENCE:${seq + 1}`);
    if (!(inEvent && p && /^(SUMMARY|DTSTART|DTEND|DURATION|LOCATION|DESCRIPTION|DTSTAMP|LAST-MODIFIED|SEQUENCE)$/.test(p.name))) out.push(line);
    if (p?.name === "END") stack.pop();
  }
  return `${out.map(fold).join("\r\n")}\r\n`;
}

/** "2026-03-08", "2026-03-08T09:00", "2026-03-08T09:00-05:00" or with a Z, as a mate gives it. */
export function parseWhen(v: unknown, zone: string, what: string): { ms: number; date: boolean } {
  const m = typeof v === "string" ? /^(\d{4})-(\d\d)-(\d\d)(?:[T ](\d\d):(\d\d)(?::(\d\d)(?:\.\d+)?)?\s*(Z|[+-]\d\d:?\d\d)?)?$/i.exec(v.trim()) : null;
  const n = (i: number) => Number(m?.[i] ?? 0);
  const wall = m ? Date.UTC(n(1), n(2) - 1, n(3), n(4), n(5), n(6)) : NaN;
  if (!m || new Date(wall).getUTCDate() !== n(3) || n(4) > 23 || n(5) > 59) throw new MailError(`Give "${what}" as 2026-01-31T09:00, or 2026-01-31 for a whole day.`);
  if (m[4] === undefined) return { ms: wall, date: true };
  if (!m[7]) return { ms: momentOf(wall, zone), date: false };
  const off = /z/i.test(m[7]) ? 0 : (m[7][0] === "-" ? -1 : 1) * (Number(m[7].slice(1, 3)) * 60 + Number(m[7].slice(-2))) * 60_000;
  return { ms: wall - off, date: false };
}
