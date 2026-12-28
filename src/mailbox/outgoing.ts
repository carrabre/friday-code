import { randomBytes } from "node:crypto";
import type { MeshResult, MeshToolDef } from "../agent-mesh.js";
import type { EngineMode } from "../types.js";
import { within, type MateApps } from "../mate-apps.js";
import { readStore } from "../runner/connections.js";
import { hideSecrets } from "../secrets.js";
import type { DavEvent } from "./caldav.js";
import { localZone, momentOf, parseWhen, type EventDraft } from "./ics.js";
import { MAX_RECIPIENTS, showPerson, visible, type Outgoing } from "./mime.js";
import { MailError } from "./net.js";
import { writable, type Mailbox } from "./service.js";
import type { MailboxAccount } from "./store.js";
import { MAIL_FIELDS, mailFrom, problemOf, sayWhen, zoneOf } from "./tools.js";

/**
 * What goes out from the person's own accounts: a mail, or an event put on their calendar. Always asked, whatever a mate is trusted
 * with (the card's `hostsOwn`: only the person's own press says yes; no rule, no night list and no Full access does). The card has the
 * whole of it, every recipient and every word, and a yes does exactly what the card said: it is kept here under a pass, never taken
 * from the mate again.
 */

const obj = (properties: Record<string, unknown>, required: string[]) => ({ type: "object", properties, required, additionalProperties: false });
const account = { type: "string", description: "Which address, when more than one is connected." };

export const SEND_EMAIL: MeshToolDef = {
  name: "send_email",
  description: "Send a mail from the person's own address. They see every recipient and the whole text first, and it goes only on their yes.",
  inputSchema: obj({ account, ...MAIL_FIELDS }, ["to", "body"]),
  annotations: { destructiveHint: true, openWorldHint: true },
};
export const SAVE_EVENT: MeshToolDef = {
  name: "save_event",
  description: "Add an event to the person's calendar, or change one (id, from list_events, with only what changes). They see it first, and it is saved only on their yes. No invitations are added.",
  inputSchema: obj(
    {
      account,
      id: { type: "string", description: "The event to change. Leave out to add one." },
      title: { type: "string" },
      start: { type: "string", description: "2026-01-31T09:00, or 2026-01-31 for a whole day." },
      end: { type: "string", description: "Same form. An hour after the start if left out; for whole days, the last day." },
      time_zone: { type: "string", description: "For times without one, such as Europe/Paris. This computer's if left out." },
      location: { type: "string" },
      notes: { type: "string" },
      calendar: { type: "string", description: "Which of the account's calendars, by name." },
    },
    [],
  ),
  annotations: { destructiveHint: true, openWorldHint: true },
};

/** Longer than a card waits (mate-rules.ts EXPIRE_MS), so a yes late in the half hour still sends. */
const PASS_MS = 40 * 60_000;
/** An item on a card holds 4,000 characters (engine/hub.ts): a longer mail is shown whole, over several. */
const ITEM = 3_800;
/** And a card this many items (engine/hub.ts). */
const PIECES = 8;
const DAY = 86_400_000;

export interface OutgoingDeps {
  box: Mailbox;
  /** The apps of the crew mate on a lane; "every" for a coding session's own agent; null when it can't be told, which is a no. */
  appsOf: (sid: string, lane: string) => Promise<MateApps | "every" | null>;
}

/** What a lane may use: a crew mate the accounts it was given, a coding session's agent every one, and a lane in a crew's place that can't be told whose it is, none. */
export function appsOnLane(d: { placeOf: (sid: string, lane: string) => Promise<{ id: string } | null | undefined>; teammates: { get: (id: string) => Promise<{ apps?: MateApps } | null>; sessions: () => Promise<string[]> } }): OutgoingDeps["appsOf"] {
  return async (sid, lane) => {
    const place = await d.placeOf(sid, lane);
    const t = place && (await d.teammates.get(place.id));
    if (place || (await d.teammates.sessions()).includes(sid)) return t ? (t.apps ?? "every") : null;
    return "every";
  };
}

export function outgoingTools(d: OutgoingDeps) {
  const passes = new Map<string, { sid: string; lane: string; at: number; go: () => Promise<string> }>();

  /** The accounts of a kind this lane may send from: on, and given to its mate at Act. */
  const allowed = async (sid: string, lane: string, kind: MailboxAccount["kind"]): Promise<{ use: MailboxAccount[]; below: MailboxAccount[] }> => {
    const [all, apps, conns] = await Promise.all([d.box.accounts(), d.appsOf(sid, lane), readStore()]);
    const on = all.filter((a) => a.kind === kind && conns.servers.some((c) => c.id === a.id && c.enabled) && apps !== null && (apps === "every" || apps[a.id]));
    const act = (a: MailboxAccount) => apps === "every" || within("act", (apps as MateApps)[a.id]!.level);
    return { use: on.filter(act), below: on.filter((a) => !act(a)) };
  };

  const pick = async (sid: string, lane: string, kind: MailboxAccount["kind"], asked: unknown): Promise<MailboxAccount> => {
    const { use, below } = await allowed(sid, lane, kind);
    const what = kind === "email" ? "Email" : "Calendar";
    if (!use.length) throw new MailError(below.length ? `You have ${what} (${below.map((a) => a.address).join(", ")}) below Act, so you can't ${kind === "email" ? "send from it: save a draft, or ask" : "change it: ask"} for Act with request_app.` : `You have no ${what} account. Ask for ${what} with request_app.`);
    const want = typeof asked === "string" ? asked.trim().toLowerCase() : "";
    const a = want ? use.find((x) => x.id === want || x.address.toLowerCase() === want) : use.length === 1 ? use[0] : undefined;
    if (!a) throw new MailError(`Say which account: ${use.map((x) => x.address).join(", ")}.`);
    return a;
  };

  /** Put to the person: all of it, on a card only they can say yes to. */
  const ask = (sid: string, lane: string, shown: string, why: string, go: () => Promise<string>): MeshResult => {
    // The card is kept in the session's log, where anything like a key is blanked: they'd be saying yes to words they can't see.
    if (hideSecrets(shown).text !== shown) throw new MailError("There is what looks like a password or a key in that, which Friday doesn't send. Take it out, or ask the person to send it themselves.");
    // A card holds so many pieces and drops the rest: they'd be saying yes to words that aren't on it.
    let pieces = split(shown);
    if (pieces.length > PIECES) pieces = split(shown, false);
    if (pieces.length > PIECES) throw new MailError(`That is too long for the person to read before it goes: up to ${(PIECES * ITEM).toLocaleString("en-US")} characters. Make it shorter, or send it in parts.`);
    const now = Date.now();
    for (const [k, p] of passes) if (now - p.at > PASS_MS) passes.delete(k);
    const pass = randomBytes(24).toString("hex");
    passes.set(pass, { sid, lane, at: now, go });
    const [item, ...more] = pieces;
    return { output: "That waits for the person's yes, and Friday couldn't ask them from here, so it wasn't done. Tell them what you were about to do.", isError: true, goAhead: { tag: "outside", item: item!, ...(more.length ? { more } : {}), hostsOwn: true, why, pass } };
  };

  const sendEmail = async (sid: string, lane: string, args: Record<string, unknown>): Promise<MeshResult> => {
    const a = await pick(sid, lane, "email", args.account);
    const m = await mailFrom(d.box, a, args);
    const n = m.to.length + m.cc.length + m.bcc.length;
    if (!m.to.length) throw new MailError('Say who it goes to, in "to".');
    if (n > MAX_RECIPIENTS) throw new MailError(`That goes to ${n} people. Friday sends to ${MAX_RECIPIENTS} at most.`);
    if (!m.body.trim()) throw new MailError("The mail is empty.");
    return ask(sid, lane, mailShown(m), "Goes out from your own address, and can't be taken back.", () => d.box.send(a, m));
  };

  const saveEvent = async (sid: string, lane: string, args: Record<string, unknown>): Promise<MeshResult> => {
    const a = await pick(sid, lane, "calendar", args.account);
    if (!a.dav || !writable(a)) throw new MailError(`${a.address} can only be read here. To add events, the person connects the calendar with an app password (iCloud or Fastmail).`);
    const zone = zoneOf(args.time_zone);
    const had = typeof args.id === "string" && args.id.trim() ? await existing(a, args.id.trim()) : null;
    const draft = draftFrom(args, zone, had?.draft);
    const open = a.dav.calendars.filter((c) => c.writable);
    const named = typeof args.calendar === "string" ? args.calendar.trim().toLowerCase() : "";
    const cal = had ? a.dav.calendars.find((c) => had.href.startsWith(c.href)) : named ? open.find((c) => c.name.toLowerCase() === named) : open[0];
    if (!cal) throw new MailError(`There is no calendar called that to write to. There are: ${open.map((c) => c.name).join(", ")}.`);
    if (had && !cal.writable) throw new MailError(`"${cal.name}" can only be read.`);
    const was = had?.draft;
    const when = (e: EventDraft) => `${sayWhen(e.allDay ? { ...e, start: momentOf(e.start, zone), end: momentOf(e.end, zone) } : e, zone)}${e.allDay ? "" : ` (${zone})`}`;
    const row = (k: string, now: string, before?: string) => (before !== undefined && before !== now ? [`${k}: ${now || "(none)"}`, `  was: ${before || "(none)"}`] : now ? [`${k}: ${now}`] : []);
    const shown = [
      `${had ? "Change this event" : "Add this event"}`,
      `Calendar: ${cal.name} (${a.address})`,
      ...row("Title", draft.title, was?.title),
      ...row("When", when(draft), was && when(was)),
      ...(zone !== localZone() && !draft.allDay ? [`Your time: ${sayWhen(draft, localZone())} (${localZone()})`] : []),
      ...row("Where", draft.location, was?.location),
      ...row("Notes", draft.notes, was?.notes),
      ...(had?.attendees.length ? [`Guests: ${had.attendees.join(", ")}`, "Your calendar may email them about the change."] : []),
    ].join("\n");
    return ask(sid, lane, shown, had ? "Changes your own calendar." : "Goes on your own calendar.", async () => {
      await d.box.putEvent(a, had ?? { calendar: cal.href }, draft);
      return had ? "Changed." : `Added to ${cal.name}.`;
    });
  };

  /** An event by the id list_events gave: only one in this account's own calendars. */
  const existing = async (a: MailboxAccount, id: string): Promise<DavEvent> => {
    if (/@-?\d+$/.test(id)) throw new MailError("That event repeats. Friday doesn't change repeating events: ask the person to change it in the calendar itself.");
    const at = a.dav!.calendars.flatMap((c) => {
      try {
        const u = new URL(id, c.href);
        return u.href.startsWith(c.href.endsWith("/") ? c.href : `${c.href}/`) && !u.search && !u.hash ? [u.href] : [];
      } catch {
        return [];
      }
    })[0];
    if (!at) throw new MailError("Give the id exactly as list_events returned it.");
    return d.box.event(a, at);
  };

  return {
    /** Offered while there is an account it could be for. */
    async listing(sid: string): Promise<MeshToolDef[]> {
      void sid;
      const all = await d.box.accounts();
      return [...(all.some((a) => a.kind === "email") ? [SEND_EMAIL] : []), ...(all.some((a) => a.kind === "calendar" && writable(a)) ? [SAVE_EVENT] : [])];
    },
    async call(sid: string, lane: string, name: string, args: Record<string, unknown>, mode: EngineMode): Promise<MeshResult> {
      try {
        if (mode === "plan") return { output: `Plan mode: nothing is sent or saved. Say in your plan what you would ${name === "send_email" ? "send" : "put on the calendar"}.`, isError: true };
        if (args.__pass !== undefined) {
          const p = typeof args.__pass === "string" ? passes.get(args.__pass) : undefined;
          if (p) passes.delete(args.__pass as string);
          if (!p || p.sid !== sid || p.lane !== lane || Date.now() - p.at > PASS_MS) return { output: "That yes was used already or is too old, so nothing was done. Ask again.", isError: true };
          return { output: await p.go() };
        }
        return name === "send_email" ? await sendEmail(sid, lane, args) : await saveEvent(sid, lane, args);
      } catch (e) {
        return { output: problemOf(e), isError: true };
      }
    },
  };
}

function mailShown(m: Outgoing): string {
  const line = (k: string, p: Outgoing["to"]) => (p.length ? [`${k}: ${p.map(showPerson).join(", ")}`] : []);
  return ["Send this email", `From: ${m.from.address}`, ...line("To", m.to), ...line("Cc", m.cc), ...line("Bcc", m.bcc), `Subject: ${m.subject || "(none)"}`, "", m.body.trimEnd()].join("\n");
}

/** Whole, in as many pieces as a card's items need, each cut at a line where there is one. */
/** Cut at a line's end where one is near (`lines`), or as full as each piece can be. */
function split(t: string, lines = true): string[] {
  const out: string[] = [];
  while (t.length > ITEM) {
    const nl = t.lastIndexOf("\n", ITEM);
    let at = lines && nl > ITEM / 2 ? nl + 1 : ITEM;
    if (/[\ud800-\udbff]/.test(t[at - 1]!)) at--;
    out.push(t.slice(0, at));
    t = t.slice(at);
  }
  return [...out, t];
}

function draftFrom(args: Record<string, unknown>, zone: string, was?: EventDraft): EventDraft {
  const text = (k: string, max: number) => {
    const v = args[k];
    if (v === undefined || v === null) return undefined;
    if (typeof v !== "string") throw new MailError(`Give "${k}" as text.`);
    if (v.length > max) throw new MailError(`That ${k} is longer than ${max} characters.`);
    return visible(v.replace(/\r\n?/g, "\n")).trim();
  };
  const title = (text("title", 500) ?? was?.title ?? "").replace(/\s+/g, " ");
  if (!title) throw new MailError("Give the event a title.");
  const start = args.start ? parseWhen(args.start, zone, "start") : null;
  const end = args.end ? parseWhen(args.end, zone, "end") : null;
  if (!start && !was) throw new MailError("Say when it starts.");
  const allDay = start ? start.date : end ? end.date : was!.allDay;
  if ((end && end.date !== allDay) || (!start && allDay !== was!.allDay)) throw new MailError("Give both start and end as times, or both as days.");
  const from = start?.ms ?? was!.start;
  // Moved, it lasts as long as it did.
  const lasts = was && was.allDay === allDay ? was.end - was.start : allDay ? DAY : 3_600_000;
  const to = end ? end.ms + (allDay ? DAY : 0) : args.start || !was ? from + lasts : was.end;
  if (to <= from) throw new MailError("It has to end after it starts.");
  return { title, allDay, start: from, end: to, location: text("location", 500) ?? was?.location ?? "", notes: text("notes", 8_000) ?? was?.notes ?? "" };
}
