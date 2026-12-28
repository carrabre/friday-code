import { accountText } from "./crew-accounts.js";
import { atLimit, badModel, calledOff, carriedSince, openFallbacks, ranOn, signedInText, strandedAt, turnedAway, untold, type LimitWhy, type ToolLook } from "./crew-limits.js";
import { handoffBrief } from "./handoff.js";
import { heldByPerson, runnableQueue } from "./held.js";
import { limitHit, planLimitHit, signedOut } from "./limit-reset.js";
import { pendingFor, type SessionState } from "./session/projection.js";
import type { Hold } from "./team-budget.js";
import { fallbacksOf, type Fallback } from "./teammate-backups.js";
import { backupText, onBackup, type Teammate } from "./teammates.js";
import { ACP_EFFORT_TOOLS, ENGINE_MODEL_INFO, ENGINE_NAMES, ENGINE_TOOLS, MAIN_LANE, type ActorRef, type EngineTool, type EventBody, type SessionEvent } from "./types.js";

/**
 * Moving a crew mate off a tool that has no more to give, and its work with it (crew-limits.ts has the rules), for the open-source
 * edition's crew and the hosted one's.
 *
 * Every move ends the same way (`moveLane`): the lane's tool started again as the new one, and either the turn that stopped told to
 * carry on with the record of what it did, or that record kept for what is queued there next. A change of tool alone left the lane
 * idle (Arun, 2026-12-24: "a model ran out, Friday switched to the fallback, and the agent did not resume the assignment"). Each is
 * done under the mate's lock from the log as it is then, so two places stopping at once, a late answer or a repeat look carries a
 * turn on once.
 */

const FRIDAY: ActorRef = { id: "friday", name: "Friday", kind: "system" };

/** One of a mate's places: its session, its lane there, how its tool is started there, and whether it is in a turn or waits on the person. */
export interface MateLane {
  sid: string;
  lane: string;
  at?: { lane: string; keepAs: string };
  busy: boolean;
}
type Stop = { sid: string; lane: string; endSeq: number };

export interface SwitchDeps<M extends Teammate> {
  get(id: string): Promise<M | null>;
  put(t: M): Promise<unknown>;
  locked<T>(id: string, fn: () => Promise<T>): Promise<T>;
  events(sid: string): Promise<SessionEvent[]>;
  state(sid: string): Promise<SessionState>;
  append(sid: string, by: ActorRef, body: EventBody, lane: string): Promise<unknown>;
  lanes(t: M): Promise<MateLane[]>;
  /** Whether its computer has the tool, signed in; null when it can't say. */
  ready(t: M, tool: EngineTool): Promise<boolean | null>;
  /** The tool's usage windows there, and whether it is paid for by use. */
  usage(t: M, tool: EngineTool): Promise<Pick<ToolLook, "windows" | "metered">>;
  /** What holds it now (team-budget.ts). */
  hold(t: M): Promise<Hold | null>;
  /** The lane's tool started again as `t` says; false when it didn't start. */
  restart(sid: string, t: M, lane: string, at?: { lane: string; keepAs: string }): Promise<boolean>;
  /** Said to it as Friday, starting its turn. */
  tell(sid: string, lane: string, text: string, more: { hop?: number; ownTurn?: true }): Promise<unknown>;
  /** Its turn carried on at `at` (the resume.scheduled event). */
  resume(sid: string, lane: string, at: number): Promise<unknown>;
  hop(state: SessionState, events: SessionEvent[], lane: string): number;
  /** A lane's queue looked at again (bus.wake). */
  wake(sid: string, lane: string): unknown;
}

const HOUR = 3_600_000;
const on = (e: SessionEvent, lane: string) => (e.lane ?? MAIN_LANE) === lane;
/** When a turn its limit stopped goes again: a minute after the reset it named, else in an hour. */
const goesAgain = (resetsAt: number | null, now: number) => (resetsAt && resetsAt > now && resetsAt < now + 8 * 24 * HOUR ? resetsAt + 60_000 : now + HOUR);
const lastEnd = (events: readonly SessionEvent[], lane: string) => events.findLast((e) => on(e, lane) && e.body.type === "run.ended");

export class CrewSwitch<M extends Teammate> {
  constructor(private d: SwitchDeps<M>) {}

  private locked<T>(id: string, fn: (t: M & { tool: EngineTool }) => Promise<T>, none: T): Promise<T> {
    return this.d.locked(id, async () => {
      const t = await this.d.get(id);
      // On the person's own model there is no plan to run out of and nothing to move to.
      return !t || t.tool === "friday" ? none : fn(t as M & { tool: EngineTool });
    });
  }

  /** The fallbacks it may go to now, best first: none of `away`, which turned this turn away as not signed in. */
  private async open(t: M, away?: ReadonlySet<EngineTool>): Promise<Fallback[]> {
    const looks = new Map<EngineTool, ToolLook>();
    await Promise.all(
      fallbacksOf(t).map(async (f) => {
        const [ready, use] = await Promise.all([this.d.ready(t, f.tool).catch(() => null), this.d.usage(t, f.tool).catch(() => ({ windows: [] }) as Pick<ToolLook, "windows" | "metered">)]);
        looks.set(f.tool, { ready, ...use });
      }),
    );
    return openFallbacks(t, (tool) => looks.get(tool), t.budget?.planPct).filter((f) => !away?.has(f.tool));
  }

  /**
   * One lane onto the tool `t` is on now, and its work with it. `said`: in the chat, whatever waits there; a place with nothing
   * waiting moves without a word. False when the tool didn't start. One whose line is there already, its agent never told, is told now.
   */
  private async moveLane(l: MateLane, t: M & { tool: EngineTool }, said = false): Promise<boolean> {
    if (!(await this.d.restart(l.sid, t, l.lane, l.at).catch(() => false))) return false;
    const [events, state] = await Promise.all([this.d.events(l.sid), this.d.state(l.sid)]);
    const end = lastEnd(events, l.lane);
    const err = end?.body.type === "run.ended" && end.body.outcome === "error" ? end.body.error : undefined;
    const unsaid = end ? untold(events, l.lane, end.seq) : null;
    const stopped = end && (signedOut(err) || limitHit(err, end.ts)) && (unsaid || !carriedSince(events, l.lane, end.seq)) && (said || !calledOff(events, l.lane, end.seq)) ? end : undefined;
    // Its queue, the person's or the others', starts by itself once the tool is there.
    const waiting = !stopped && runnableQueue(events, l.lane, pendingFor(state, l.lane)).length > 0;
    const from = (stopped && ranOn(events, l.lane, stopped.seq)) || t.switched?.from || t.tool;
    const brief = handoffBrief(events, l.lane, stopped?.seq ?? Infinity);
    const line = said || !!stopped || waiting;
    const used = t.switched?.used;
    if ((line || brief) && !(stopped && unsaid?.to === t.tool))
      await this.d.append(
        l.sid,
        FRIDAY,
        {
          type: "teammate.switched",
          name: t.name,
          lane: l.lane,
          from: t.switched?.from ?? from,
          to: t.tool,
          until: t.switched?.until ?? null,
          ...(stopped && signedOut(err) ? { signedOut: true as const } : {}),
          ...(!stopped && used !== undefined ? { used } : {}),
          // Kept for its next turn there (team-views.ts backBrief): the queue's own first message starts it, not one more of Friday's.
          ...(!stopped && brief ? { brief } : {}),
          ...(line ? {} : { quiet: true as const }),
        },
        MAIN_LANE,
      );
    if (stopped) await this.d.tell(l.sid, l.lane, backupText(from, t.tool, brief, signedOut(err) ? "signedOut" : "limit"), { hop: this.d.hop(state, events, l.lane) });
    return true;
  }

  /**
   * The mate moved to the first of `to` that starts, `first` lane ahead of its others; those mid-run follow when they end (`follow`).
   * None started: everything as it was. The tool that took it, or null.
   */
  private async go(t: M & { tool: EngineTool }, to: Fallback[], first: MateLane, o: { why: LimitWhy; until: number | null; used?: number }): Promise<EngineTool | null> {
    for (const f of to) {
      const moved = onBackup(t, o.until, Date.now(), f) as (M & { tool: EngineTool }) | null;
      if (!moved) continue;
      const { used: _, ...switched } = moved.switched!;
      const next = { ...moved, switched: { ...switched, ...(o.why === "mark" ? { used: o.used ?? 0 } : {}) } };
      await this.d.put(next);
      if (!(await this.moveLane(first, next, true))) continue;
      for (const l of await this.d.lanes(next)) if (!(l.sid === first.sid && l.lane === first.lane) && !l.busy) await this.moveLane(l, next);
      return next.tool;
    }
    await this.d.put(t);
    await this.d.restart(first.sid, t, first.lane, first.at).catch(() => false);
    return null;
  }

  /** The person asked, at each of these places, whether it goes on with a fallback; one ask for the mate, whichever place it is answered from. */
  private async ask(t: M & { tool: EngineTool }, open: Fallback[], stops: Stop[], o: { why: LimitWhy; until: number | null; used?: number }): Promise<void> {
    const had = t.switchAsk ? [{ sid: t.switchAsk.sid, lane: t.switchAsk.lane, endSeq: t.switchAsk.endSeq }, ...(t.switchAsk.more ?? [])] : [];
    const all = [...had.filter((x) => !stops.some((s) => s.sid === x.sid && s.lane === x.lane)), ...stops];
    const [first, ...more] = all as [Stop, ...Stop[]];
    const to = open[0]!.tool;
    await this.d.put({ ...t, waitUntil: undefined, switchAsk: { to, from: t.tool, ...first, resetsAt: o.until, at: Date.now(), ...(o.why === "limit" ? {} : { why: o.why }), ...(o.used !== undefined ? { used: o.used } : {}), ...(more.length ? { more } : {}) } });
    for (const s of stops) {
      const events = await this.d.events(s.sid);
      const before = events.findLast((e) => e.body.type === "teammate.switchask" && e.body.lane === s.lane);
      // The same wait, asked again after its own tool was tried and was still out: on the list again, no second notification.
      const again = !!before && Date.now() - before.ts < 6 * HOUR && !events.some((e) => e.seq > before.seq && ((e.body.type === "teammate.switchanswered" && e.body.lane === s.lane && e.body.go !== undefined) || (on(e, s.lane) && e.body.type === "instruction" && e.actor.kind === "human")));
      const or = open.slice(1).map((f) => f.tool);
      await this.d.append(s.sid, FRIDAY, { type: "teammate.switchask", mate: t.id, name: t.name, lane: s.lane, from: t.tool, to, ...(or.length ? { or } : {}), until: o.until, why: o.why, ...(o.used !== undefined ? { used: o.used } : {}), ...(again ? { again: true as const } : {}) }, s.lane);
    }
  }

  /** The places its ask still waits at: none of them working, or at work since. */
  private async waitingOf(t: M): Promise<{ lane: MateLane; stop: Stop }[]> {
    const a = t.switchAsk;
    if (!a) return [];
    const lanes = await this.d.lanes(t);
    const out: { lane: MateLane; stop: Stop }[] = [];
    for (const stop of [{ sid: a.sid, lane: a.lane, endSeq: a.endSeq }, ...(a.more ?? [])]) {
      const lane = lanes.find((l) => l.sid === stop.sid && l.lane === stop.lane);
      if (lane && !lane.busy && !carriedSince(await this.d.events(stop.sid).catch(() => []), stop.lane, stop.endSeq)) out.push({ lane, stop });
    }
    return out;
  }

  /** The asks taken off the chats and the list. */
  private async over(a: NonNullable<Teammate["switchAsk"]>, how: { go?: boolean; to?: EngineTool } = {}): Promise<void> {
    for (const s of [{ sid: a.sid, lane: a.lane }, ...(a.more ?? [])]) if ((await this.d.state(s.sid).catch(() => null))?.switchAsks?.[s.lane]) await this.d.append(s.sid, FRIDAY, { type: "teammate.switchanswered", lane: s.lane, ...how }, s.lane);
  }

  /**
   * A turn of it ended because its tool is out of usage or signed out. True when that is settled here: moved and carried on, asked,
   * or set to wait; false leaves it to what usually follows (the board handing its task on, a resume at the reset).
   */
  ranOut(id: string, at: { sid: string; lane: string }, end: SessionEvent, why: "limit" | "signedOut", resetsAt: number | null): Promise<boolean> {
    return this.locked(
      id,
      async (t) => {
        const events = await this.d.events(at.sid);
        // Another of its places stopped a moment before and took this one with it.
        const ran = ranOn(events, at.lane, end.seq) ?? (await this.d.state(at.sid)).engines[at.lane]?.tool;
        if (carriedSince(events, at.lane, end.seq) && !(ran !== t.tool && untold(events, at.lane, end.seq))) return true;
        const l = (await this.d.lanes(t)).find((x) => x.sid === at.sid && x.lane === at.lane);
        if (!l) return false;
        // It moved while this turn was still on the tool before: this lane follows.
        if (ran !== t.tool) return !!ran && this.moveLane(l, t);
        const now = Date.now();
        const how = atLimit(t, why);
        const wait = async () => (await this.d.resume(at.sid, at.lane, goesAgain(resetsAt, now)), true);
        if (how === "wait") return why === "limit" ? wait() : false;
        const open = await this.open(t, turnedAway(events, at.lane, t.tool).by);
        if (!open.length) return false;
        if (how === "move") return !!(await this.go(t, open, l, { why, until: resetsAt }));
        // They said wait: not asked again for its own work until then, only for something new they gave it.
        const start = events.findLast((e) => e.seq < end.seq && on(e, at.lane) && e.body.type === "run.started")?.body;
        const byPerson = start?.type === "run.started" && events.find((e) => e.seq === start.causedBy)?.actor.kind === "human";
        if ((t.waitUntil ?? 0) > now && !byPerson && why === "limit") return wait();
        await this.ask(t, open, [{ ...at, endSeq: end.seq }], { why, until: resetsAt });
        // Never answered: it carries on on its own tool once the limit lifts (crew review, 2026-12-01). Signed out, nothing lifts by
        // itself: it goes on when it is signed in again (sweep).
        return why === "limit" ? wait() : true;
      },
      false,
    );
  }

  /** On a fallback whose model that tool doesn't have: the tool's own default, and the turn again. */
  wrongModel(id: string, at: { sid: string; lane: string }, end: SessionEvent): Promise<boolean> {
    return this.locked(
      id,
      async (t) => {
        const error = end.body.type === "run.ended" ? end.body.error : undefined;
        const routes = ENGINE_MODEL_INFO[t.tool].some((m) => m.id === "auto") ? "auto" : undefined;
        if (!t.switched || !t.model || t.model === routes || !badModel(error)) return false;
        const events = await this.d.events(at.sid);
        const l = (await this.d.lanes(t)).find((x) => x.sid === at.sid && x.lane === at.lane);
        if (!l || carriedSince(events, at.lane, end.seq) || ranOn(events, at.lane, end.seq) !== t.tool) return false;
        // A level picked for that model goes with it, where levels are each model's own.
        const next = { ...t, model: routes, ...(ACP_EFFORT_TOOLS.has(t.tool) ? { effort: undefined } : {}) };
        await this.d.put(next);
        if (!(await this.d.restart(l.sid, next, l.lane, l.at).catch(() => false))) return false;
        const brief = handoffBrief(events, at.lane, end.seq);
        await this.d.tell(at.sid, at.lane, `[Friday] ${ENGINE_NAMES[t.tool]} doesn't have the model you were set to use there, so you are on its default one now. Carry on where you left off and finish it.${brief ? `\n\n${brief}` : ""}`, { hop: this.d.hop(await this.d.state(at.sid), events, at.lane) });
        return true;
      },
      false,
    );
  }

  /**
   * Its plan is at the percent the person has it stop at, with work waiting: moved to a fallback, or the person asked, as they set
   * it. False when it stays where it is until the reset.
   */
  atMark(id: string): Promise<boolean> {
    return this.locked(
      id,
      async (t) => {
        const how = atLimit(t, "mark");
        if (how === "wait" || (how === "ask" && (t.waitUntil ?? 0) > Date.now())) return false;
        const hold = await this.d.hold(t);
        if (hold?.why !== "plan") return false;
        const waiting: (MateLane & { endSeq: number })[] = [];
        for (const l of await this.d.lanes(t)) {
          if (l.busy) continue;
          const [state, events] = await Promise.all([this.d.state(l.sid), this.d.events(l.sid)]);
          if (runnableQueue(events, l.lane, pendingFor(state, l.lane)).length) waiting.push({ ...l, endSeq: state.lastSeq });
        }
        if (how === "ask" && t.switchAsk) {
          const asked = await this.waitingOf(t);
          const more = waiting.filter((w) => !asked.some((x) => x.stop.sid === w.sid && x.stop.lane === w.lane));
          if (!more.length) return true;
          waiting.splice(0, waiting.length, ...more);
        }
        if (!waiting.length) return false;
        const open = await this.open(t);
        if (!open.length) return false;
        const o = { why: "mark" as const, until: hold.look ? null : hold.until, ...(hold.spent !== undefined ? { used: hold.spent } : {}) };
        if (how === "move") return !!(await this.go(t, open, waiting[0]!, o));
        await this.ask(t, open, waiting.map(({ sid, lane, endSeq }) => ({ sid, lane, endSeq })), o);
        return true;
      },
      false,
    );
  }

  /** A lane still on the tool its mate moved off, its turn over: it follows. */
  follow(id: string, at: { sid: string; lane: string }): Promise<boolean> {
    return this.locked(
      id,
      async (t) => {
        const l = (await this.d.lanes(t)).find((x) => x.sid === at.sid && x.lane === at.lane);
        if (!l || l.busy || !this.left(t, (await this.d.state(at.sid)).engines[at.lane]?.tool)) return false;
        return this.moveLane(l, t);
      },
      false,
    );
  }
  /** Whether `tool` is the one its mate moved off for a while. */
  left = (t: Teammate, tool: EngineTool | null | undefined): boolean => !!t.switched && !t.switched.signedOut && !!tool && tool === t.switched.from && tool !== t.tool;

  /** The person's answer: on to its fallback, or another they picked with `pick`; or wait. Null when done, else why not. */
  answer(id: string, go: boolean, pick?: Fallback): Promise<string | null> {
    return this.locked<string | null>(
      id,
      async (t) => {
        const a = t.switchAsk;
        if (!a) return "Nothing waits on that any more.";
        const waiting = await this.waitingOf(t);
        const kept = { ...t, switchAsk: undefined };
        // It went on by itself since (its limit lifted, or the person wrote to it): a switch now would cut that turn off.
        if (!waiting.length) return (await this.d.put(kept), await this.over(a), "Nothing waits on that any more: it carried on.");
        const now = Date.now();
        if (!go) {
          await this.d.put({ ...kept, waitUntil: a.resetsAt && a.resetsAt > now ? a.resetsAt : now + HOUR });
          await this.over(a, { go: false });
          // It waits for its own tool: its turn goes again once the limit lifts. At the mark, its queue starts by itself.
          if (!a.why || a.why === "limit") for (const w of waiting) if (((await this.d.state(w.stop.sid)).resumes[w.stop.lane]?.at ?? 0) <= now) await this.d.resume(w.stop.sid, w.stop.lane, goesAgain(a.resetsAt, now));
          return null;
        }
        const to = pick?.tool ?? a.to;
        if (!(ENGINE_TOOLS as readonly string[]).includes(to) || to === t.tool) return "Pick another tool for it to go on with.";
        // The ask stays: another can be picked, and it still carries on by itself at the reset.
        if ((await this.d.ready(t, to).catch(() => null)) === false) return `${ENGINE_NAMES[to]} isn't ready on this computer.`;
        const o = { why: a.why ?? ("limit" as const), until: a.resetsAt, ...(a.used !== undefined ? { used: a.used } : {}) };
        if (!(await this.go(t, [pick ?? { tool: to }], waiting[0]!.lane, o))) return `${ENGINE_NAMES[to]} didn't start. ${t.name} is back on ${ENGINE_NAMES[t.tool]}.`;
        await this.over(a, { go: true, to });
        return null;
      },
      "Nothing waits on that any more.",
    );
  }

  /** A lane's own ask over because its turn is starting again: dropped from the record, the others kept. */
  resumed(id: string, at: { sid: string; lane: string }): Promise<void> {
    return this.locked(
      id,
      async (t) => {
        const a = t.switchAsk;
        if (!a) return;
        const left = [{ sid: a.sid, lane: a.lane, endSeq: a.endSeq }, ...(a.more ?? [])].filter((s) => !(s.sid === at.sid && s.lane === at.lane));
        const { more: _, ...ask } = a;
        await this.d.put({ ...t, switchAsk: left.length ? { ...ask, ...left[0]!, ...(left.length > 1 ? { more: left.slice(1) } : {}) } : undefined });
        if ((await this.d.state(at.sid)).switchAsks?.[at.lane]) await this.d.append(at.sid, FRIDAY, { type: "teammate.switchanswered", lane: at.lane }, at.lane);
      },
      undefined,
    );
  }

  /**
   * An ask at its mark once the plan has room again: nothing to ask any more, so it goes, and what waited runs on its own tool. Its
   * hours or a budget of its own hold it next: the ask goes once the reset it named has passed. True when it went.
   */
  lifted(id: string): Promise<boolean> {
    return this.locked(
      id,
      async (t) => {
        const a = t.switchAsk;
        if (a?.why !== "mark") return false;
        const hold = await this.d.hold(t);
        if (hold && (hold.why === "plan" || !a.resetsAt || a.resetsAt > Date.now())) return false;
        const waiting = await this.waitingOf(t);
        await this.d.put({ ...t, switchAsk: undefined });
        await this.over(a);
        for (const w of waiting) void this.d.wake(w.stop.sid, w.stop.lane);
        return true;
      },
      false,
    );
  }

  /**
   * The minute's look at one mate: an ask nothing waits on any more taken away, work held at its mark moved once a fallback has
   * room, and a lane that stopped with nothing set to carry it on (Friday closed between a move and its start; its tool changed by
   * hand; signed out, and signed in again) carried on. `soon`: just after the person changed its tool, without the minute's grace.
   *
   * Signed in as far as its tool says, a turn that was turned away is tried once more, then only once the tool was seen signed out and
   * in again, or the person writes: a tool can say so with a sign-in its provider takes no turn of.
   */
  async sweep(id: string, o: { soon?: boolean } = {}): Promise<void> {
    await this.lifted(id);
    await this.locked(
      id,
      async (t) => {
        const a = t.switchAsk;
        if (!a) return;
        // The tool it asked about isn't the one it is on, it is signed in again, or it is at work again.
        const back = a.why === "signedOut" && t.outSeen === t.tool && (await this.d.ready(t, t.tool).catch(() => null)) === true;
        if (!back && a.from === t.tool && (await this.waitingOf(t)).length) return;
        await this.d.put({ ...t, switchAsk: undefined });
        await this.over(a);
      },
      undefined,
    );
    await this.atMark(id).catch(() => false);
    const t = await this.d.get(id);
    if (!t || t.tool === "friday") return;
    const now = Date.now();
    const own = t.tool as EngineTool;
    let look: Promise<boolean | null> | undefined;
    const signedIn = () => (look ??= this.d.ready(t, own).catch(() => null));
    /** Whether this sign-in was used to try again, or was seen gone. */
    let seen: "out" | "in" | null = null;
    for (const l of await this.d.lanes(t)) {
      if (l.busy) continue;
      const events = await this.d.events(l.sid).catch(() => [] as SessionEvent[]);
      if (heldByPerson(events, l.lane)) continue;
      const last = lastEnd(events, l.lane);
      const moved = !!last && ((ran) => !!ran && ran !== t.tool)(ranOn(events, l.lane, last.seq));
      const s = strandedAt(events, l.lane, now, { moved, ...(o.soon ? { soon: true } : {}) });
      if (!s) continue;
      const error = s.end.body.type === "run.ended" ? s.end.body.error : undefined;
      if (moved) {
        await this.locked(id, async (cur) => (cur.tool === t.tool && strandedAt(await this.d.events(l.sid), l.lane, now, { moved, soon: true })?.end.seq === s.end.seq ? this.moveLane(l, cur) : false), false);
        continue;
      }
      // Put on another of the person's accounts, and not told.
      const account = untold(events, l.lane, s.end.seq)?.account;
      if (account) {
        await this.d.tell(l.sid, l.lane, accountText(own, "its own sign-in", account, handoffBrief(events, l.lane, s.end.seq)), { hop: 1, ownTurn: true });
        continue;
      }
      if (s.why === "signedOut") {
        const is = await signedIn();
        if (is === false) seen = "out";
        if (is === true && (t.outSeen === own || !turnedAway(events, l.lane, own).retried)) {
          if ((await this.d.tell(l.sid, l.lane, signedInText(own), { hop: 1, ownTurn: true })) !== false) seen = "in";
          continue;
        }
        // Asked about this stop already, and the person said wait: not asked again.
        if (events.some((e) => e.seq > s.end.seq && e.body.type === "teammate.switchask" && e.body.lane === l.lane)) continue;
      }
      const hit = s.why === "limit" ? (planLimitHit(error, s.end.ts) ?? limitHit(error, s.end.ts)) : null;
      // Its limit over already: its own tool, now. Else as when it stopped.
      if (hit?.resetsAt && hit.resetsAt > s.end.ts && hit.resetsAt <= now) await this.d.resume(l.sid, l.lane, now);
      else if (!(await this.ranOut(id, l, s.end, s.why, hit?.resetsAt ?? null)) && s.why === "limit") await this.d.resume(l.sid, l.lane, goesAgain(hit?.resetsAt ?? null, now));
    }
    if (t.switchAsk?.why === "signedOut" && (await signedIn()) === false) seen = "out";
    const outSeen = seen === "out" ? own : seen === "in" ? undefined : t.outSeen;
    if (outSeen !== t.outSeen) await this.locked(id, async (cur) => void (await this.d.put({ ...cur, outSeen })), undefined);
  }
}

/**
 * Whether a lane's turn waits because its mate is leaving the tool it is on (EngineHub.teamPaused): at its mark with a fallback
 * allowed, or moved already with this lane still to follow. The move starts the lane's tool again, so it is made beside this, never
 * in it; when nothing comes of it the lane is looked at again, and its budget or the person's message decides as before.
 */
export class MarkGate<M extends Teammate> {
  /** Moves being tried, and until when one that found nowhere to go isn't tried again (the minute's sweep looks too). */
  private trying = new Set<string>();
  private rest = new Map<string, number>();
  constructor(
    private crew: CrewSwitch<M>,
    private d: { state(sid: string): Promise<SessionState>; hold(t: M): Promise<Hold | null>; paused(t: M): Promise<boolean>; wake(sid: string, lane: string): unknown; failed(e: Error): void },
  ) {}

  /** `person`: the person's own message is in it. `running`: its turn is going on. */
  async leaving(t: M, sid: string, lane: string, person: boolean, running: boolean): Promise<boolean> {
    const key = `${t.id} ${sid} ${lane}`;
    if ((this.rest.get(key) ?? 0) > Date.now()) return false;
    const behind = this.crew.left(t, (await this.d.state(sid)).engines[lane]?.tool);
    if (!behind) {
      if (!t.budget?.planPct) return false;
      const how = atLimit(t, "mark");
      // Set to wait, or asked and answered so: the budget's own hold. The person's own message runs where it is unless it may move.
      if (how === "wait" || (person && how === "ask") || (t.waitUntil ?? 0) > Date.now()) return false;
      const asked = !!t.switchAsk && [t.switchAsk, ...(t.switchAsk.more ?? [])].some((x) => x.sid === sid && x.lane === lane);
      if (asked && t.switchAsk!.why !== "mark") return true;
      if ((await this.d.hold(t))?.why !== "plan") {
        // Nobody answered, and the plan has room again.
        if (t.switchAsk?.why === "mark") void this.crew.lifted(t.id).catch((e: Error) => this.d.failed(e));
        return false;
      }
      if (asked) return true;
    }
    // Mid-run: the turn it is on is done, and the run ends here; the move is made as its queue is looked at next. The person's
    // message into a run goes on where it is.
    if (running) return !person;
    if (await this.d.paused(t)) return false;
    if (this.trying.has(key)) return true;
    this.trying.add(key);
    void (behind ? this.crew.follow(t.id, { sid, lane }) : this.crew.atMark(t.id))
      .catch((e: Error) => (this.d.failed(e), false))
      .then((went) => {
        this.trying.delete(key);
        if (went) return this.rest.delete(key);
        this.rest.set(key, Date.now() + 60_000);
        void this.d.wake(sid, lane);
      });
    return true;
  }
}
