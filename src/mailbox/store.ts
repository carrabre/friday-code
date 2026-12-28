import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Redis } from "ioredis";
import { ownSecret } from "../secrets.js";
import type { TokenVault } from "../token-vault.js";
import type { DavCalendar } from "./caldav.js";
import type { CalendarProvider, MailProvider } from "./presets.js";

/**
 * The mail and calendar accounts connected here. What opens one (its app password, or a calendar's private link) is kept sealed
 * (token-vault.ts) for its own place, never read back out to a page, and told to secrets.ts so it is hidden wherever text is kept.
 */

export interface MailboxAccount {
  /** Its connection's id too (runner/connections.ts): what a crew mate is given. */
  id: string;
  kind: "email" | "calendar";
  address: string;
  provider: MailProvider | CalendarProvider;
  imap?: { host: string; port: number; user: string };
  smtp?: { host: string; port: number; user: string };
  /** CalDAV: where to start, and the calendars found there. None for one read from its private link. */
  dav?: { url: string; calendars: DavCalendar[] };
  /** What its own MCP endpoint is called with, hashed. */
  bearer: string;
  secret: string;
  at: number;
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export class MailboxStore {
  private readonly key: string;
  constructor(
    private readonly redis: Pick<Redis, "hget" | "hset" | "hgetall" | "hdel">,
    prefix: string,
    private readonly vault: TokenVault,
  ) {
    this.key = `${prefix}mailbox:accounts`;
  }

  private read(raw: string | null | undefined): MailboxAccount | null {
    try {
      const a = JSON.parse(raw ?? "") as MailboxAccount;
      return a && typeof a.id === "string" && (a.kind === "email" || a.kind === "calendar") ? a : null;
    } catch {
      return null;
    }
  }

  async list(): Promise<MailboxAccount[]> {
    return Object.values(await this.redis.hgetall(this.key))
      .flatMap((r) => this.read(r) ?? [])
      .sort((a, b) => a.at - b.at);
  }

  async get(id: string): Promise<MailboxAccount | null> {
    return this.read(await this.redis.hget(this.key, id));
  }

  /** Kept, with its secret sealed for this account alone, and hidden from here on wherever text goes. */
  async put(a: Omit<MailboxAccount, "secret">, secret: string): Promise<MailboxAccount> {
    hide(a, secret);
    const kept = { ...a, secret: this.vault.seal(secret, `${this.key}:${a.id}`) };
    await this.redis.hset(this.key, a.id, JSON.stringify(kept));
    return kept;
  }

  /** What opens it, or null when it can't be opened here any more. */
  open(a: MailboxAccount): string | null {
    return this.vault.open(a.secret, `${this.key}:${a.id}`);
  }

  async remove(id: string): Promise<void> {
    await this.redis.hdel(this.key, id);
  }

  /** At start: every secret kept is told to secrets.ts again. */
  async hideAll(): Promise<void> {
    for (const a of await this.list()) {
      const s = this.open(a);
      if (s) hide(a, s);
    }
  }
}

/** A password in each form it goes out in; a link's own private part as well as the whole of it. */
export function hide(a: Pick<MailboxAccount, "address" | "imap" | "smtp" | "dav">, secret: string): void {
  const forms = [secret, encodeURIComponent(secret), Buffer.from(secret).toString("base64")];
  if (/^https:/i.test(secret)) {
    const u = new URL(secret);
    forms.push(`webcal${secret.slice(5)}`);
    // A short one ("/calendar") is an ordinary word, which hidden would be blanked out of everything Friday says.
    if ((u.pathname + u.search).length >= 24) forms.push(u.pathname + u.search);
  } else
    for (const user of new Set([a.address, a.imap?.user, a.smtp?.user])) if (user) forms.push(Buffer.from(`\0${user}\0${secret}`).toString("base64"), Buffer.from(`${user}:${secret}`).toString("base64"));
  for (const f of forms) ownSecret(f, 8);
}

export const newBearer = () => randomBytes(32).toString("base64url");
export const hashOf = sha;
export const sameBearer = (given: string, kept: string) => timingSafeEqual(Buffer.from(sha(given)), Buffer.from(kept.padEnd(64).slice(0, 64)));
