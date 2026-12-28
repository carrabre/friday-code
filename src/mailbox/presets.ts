/**
 * Where each mail and calendar provider is reached, and where a person makes an app password there. Read by the server and by the
 * form (client/Mailbox.tsx): no Node here. Hosts and ports are each provider's own help page's (checked 2026-12-26).
 */

export type MailProvider = "gmail" | "icloud" | "fastmail" | "yahoo" | "other";
export type CalendarProvider = "link" | "icloud" | "fastmail";

export interface MailPreset {
  name: string;
  imap: { host: string; port: number };
  smtp: { host: string; port: number };
  /** Where its app passwords are made, and what that asks of the person first. */
  passwordAt: string;
  hint: string;
}

export const MAIL_PRESETS: Record<Exclude<MailProvider, "other">, MailPreset> = {
  gmail: { name: "Gmail", imap: { host: "imap.gmail.com", port: 993 }, smtp: { host: "smtp.gmail.com", port: 465 }, passwordAt: "https://myaccount.google.com/apppasswords", hint: "Google asks for 2-Step Verification to be on first." },
  icloud: { name: "iCloud", imap: { host: "imap.mail.me.com", port: 993 }, smtp: { host: "smtp.mail.me.com", port: 587 }, passwordAt: "https://account.apple.com/account/manage", hint: "Under Sign-In and Security, App-Specific Passwords." },
  fastmail: { name: "Fastmail", imap: { host: "imap.fastmail.com", port: 993 }, smtp: { host: "smtp.fastmail.com", port: 465 }, passwordAt: "https://app.fastmail.com/settings/security", hint: "Under Connected apps & API tokens. Basic plans have none." },
  yahoo: { name: "Yahoo", imap: { host: "imap.mail.yahoo.com", port: 993 }, smtp: { host: "smtp.mail.yahoo.com", port: 465 }, passwordAt: "https://login.yahoo.com/account/security", hint: "Under Generate app password." },
};

export const CALENDAR_PRESETS: Record<Exclude<CalendarProvider, "link">, { name: string; url: string }> = {
  icloud: { name: "iCloud", url: "https://caldav.icloud.com/" },
  fastmail: { name: "Fastmail", url: "https://caldav.fastmail.com/" },
};

/** A provider's own country endings (yahoo.co.uk), and not a company's address that begins the same (outlook.acme.com). */
const ENDS = "(?:com|[a-z]{2,3}|com?\\.[a-z]{2})";
const DOMAINS: [RegExp, Exclude<MailProvider, "other">][] = [
  [/^(gmail|googlemail)\.com$/, "gmail"],
  [/^(icloud|me|mac)\.com$/, "icloud"],
  [new RegExp(`^fastmail\\.${ENDS}$`), "fastmail"],
  [new RegExp(`^(yahoo\\.${ENDS}|ymail\\.com|rocketmail\\.com)$`), "yahoo"],
];
const OUTLOOK = new RegExp(`^((outlook|hotmail|live)\\.${ENDS}|msn\\.com)$`);

const domainOf = (address: string) => address.trim().toLowerCase().split("@")[1] ?? "";

/** The provider an address belongs to, by its domain; null when that can't be told (a domain of one's own). */
export function providerFor(address: string): Exclude<MailProvider, "other"> | null {
  const d = domainOf(address);
  return DOMAINS.find(([re]) => re.test(d))?.[1] ?? null;
}

/** Microsoft turned app passwords off for mail: said before anyone types one. */
export const isOutlook = (address: string) => OUTLOOK.test(domainOf(address));
export const NO_OUTLOOK = "Outlook and Hotmail can't be connected: Microsoft no longer takes app passwords for mail.";
