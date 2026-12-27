import type { Redis } from "ioredis";
import { vaultFromEnv } from "../token-vault.js";
import { Mailbox, type UpcomingEvent } from "./service.js";
import { MailboxStore } from "./store.js";

export type { UpcomingEvent } from "./service.js";

/** The one mailbox of this Friday, for the rest of it to ask: what is on, and which addresses are connected. */
let here: Mailbox | null = null;

export function openMailbox(o: { redis: Redis; prefix: string; secret: string; selfUrl: () => string }): Mailbox {
  return (here = new Mailbox(new MailboxStore(o.redis, o.prefix, vaultFromEnv(process.env, o.secret)), o.selfUrl));
}

/** Events on every connected calendar between two moments (start and end in ms), soonest first. Empty with none connected; never throws. */
export async function upcomingEvents(fromMs: number, toMs: number): Promise<UpcomingEvent[]> {
  return (await here?.upcoming(fromMs, toMs).catch(() => [])) ?? [];
}

/** The email addresses connected here. */
export async function mailAccounts(): Promise<{ id: string; address: string }[]> {
  const all = (await here?.accounts().catch(() => [])) ?? [];
  return all.filter((a) => a.kind === "email").map(({ id, address }) => ({ id, address }));
}
