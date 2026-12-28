/**
 * Signing a crew mate's page in for the person (Arun, 2026-12-26, crew mates on par with Grok Bot, wave 2): the sign-in card takes
 * the email and password, Friday types them into that very site's page and presses its button, and the mate carries on. The mate
 * never sees them: they go from the card to the page, never into an event, a log, an answer or a prompt.
 *
 * "Remember it" keeps one login for each site, sealed with the system's own store (vault.ts), and only where there is one. From then
 * on a mate that meets that site's sign-in is signed in without asking. A saved login that stopped working isn't tried again until
 * the person gives a new one, so an account is never locked by Friday trying.
 *
 * Here: what is kept, the script that fills a page (run by local/desktop-browser.ts), and the walk through one or two pages of a
 * sign-in, apart from Electron so it is tested against real pages.
 */
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { handOverKind, type HandOverKind, type PageForSignIn } from "./browser-screen.js";
import { hasVault, isSealed, seal, unseal } from "./local/vault.js";
import { fridayHome } from "./own-home.js";

export interface Login {
  user: string;
  password: string;
}

// ── What is kept ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

interface Kept {
  host: string;
  user: string;
  /** The password, sealed for this computer and this person. */
  sealed: string;
  at: number;
  used?: number;
  /** It didn't get in the last time: not tried again until replaced. */
  bad?: number;
}
export interface SavedLogin {
  host: string;
  user: string;
  used?: number;
  bad?: boolean;
}

const file = () => path.join(fridayHome(), "browser-logins.json");
function all(): Kept[] {
  try {
    const v = JSON.parse(readFileSync(file(), "utf8")) as unknown;
    return Array.isArray(v) ? v.filter((x): x is Kept => !!x && typeof x.host === "string" && typeof x.user === "string" && typeof x.sealed === "string") : [];
  } catch {
    return [];
  }
}
function keep(list: Kept[]): void {
  mkdirSync(path.dirname(file()), { recursive: true });
  const tmp = `${file()}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(list), { mode: 0o600 });
  renameSync(tmp, file());
  try {
    chmodSync(file(), 0o600);
  } catch {
    // Windows: the person's own folder holds it.
  }
}

/** A login is kept only where the system's store can seal it. */
export const canRemember = (): boolean => hasVault();
/** What Settings lists: never a password. */
export const savedLogins = (): SavedLogin[] => all().map((k) => ({ host: k.host, user: k.user, ...(k.used ? { used: k.used } : {}), ...(k.bad ? { bad: true } : {}) }));

export function rememberLogin(host: string, l: Login, now = Date.now()): boolean {
  if (!canRemember()) return false;
  const sealed = seal(l.password);
  // A store that didn't seal it: not kept at all, rather than kept in plain text.
  if (!isSealed(sealed) || sealed === l.password) return false;
  keep([...all().filter((k) => k.host !== host), { host, user: l.user, sealed, at: now, used: now }]);
  return true;
}
export function forgetLogin(host: string): boolean {
  const was = all();
  const next = was.filter((k) => k.host !== host);
  if (next.length === was.length) return false;
  keep(next);
  return true;
}
/** The login to use on a site by itself, or null: none, one that stopped working, or one this computer can't open. */
export function loginFor(host: string): Login | null {
  const k = all().find((x) => x.host === host && !x.bad);
  const password = k && isSealed(k.sealed) ? unseal(k.sealed) : null;
  return k && password ? { user: k.user, password } : null;
}
export function loginUsed(host: string, ok: boolean, now = Date.now()): void {
  const was = all();
  if (!was.some((k) => k.host === host)) return;
  keep(was.map((k) => (k.host !== host ? k : ok ? { ...k, used: now, bad: undefined } : { ...k, bad: now }) as Kept));
}

/** The site of a page, exactly, port and all; null for one a password is never typed into: not https, unless on this computer. */
export function loginHost(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol === "https:" || (u.protocol === "http:" && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname))) return u.host;
  } catch {
    // Not an address.
  }
  return null;
}

// ── Never read back ────────────────────────────────────────────────────────────────────────────────────────────────────────────

const typed = new Set<string>();
/** What was typed, taken out of anything a mate is handed: a page that shows the password, or puts it in its address. */
export function hideTyped(text: string): string {
  for (const p of typed) for (const form of new Set([p, encodeURIComponent(p), encodeURIComponent(p).replace(/%20/g, "+")])) if (text.includes(form)) text = text.split(form).join("[password hidden]");
  return text;
}

// ── The page ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** What the script did: moved (another site now), none (nothing to fill, or a page for making an account), else what it filled. */
export type Filled = "moved" | "none" | "user" | "password";

/**
 * Fills what a sign-in page shows and presses its button. The site is checked in the same run as the typing, so a page that goes
 * elsewhere meanwhile is never typed into. Only the page itself, never a frame in it, and never a form sent in the clear.
 */
export const fillScript = (host: string, l: Login): string => `(async (host, user, pass) => {
  if (window.top !== window || location.host !== host) return "moved";
  const seen = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 1 && r.height > 1 && s.visibility !== "hidden" && s.display !== "none" && !el.disabled && !el.readOnly; };
  const says = (el) => [el.autocomplete, el.name, el.id, el.placeholder, el.getAttribute("aria-label"), ...[...(el.labels || [])].map((x) => x.innerText)].filter(Boolean).join(" ").toLowerCase();
  const pws = [...document.querySelectorAll("input[type=password]")].filter(seen);
  if (pws.length > 1 || pws.some((p) => /new-password/i.test(p.autocomplete))) return "none";
  const pw = pws[0] || null;
  const scope = (pw && pw.form) || document;
  const texts = [...scope.querySelectorAll("input")].filter((el) => seen(el) && /^(text|email|tel|)$/i.test(el.type) && !/search|one-time|otp|captcha|coupon/.test(says(el)));
  const before = pw ? texts.filter((el) => el.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING) : texts;
  const named = before.filter((el) => el.type === "email" || /user|e-?mail|log-?in|phone|identifier|account|member/.test(says(el)));
  const name = named[named.length - 1] || (pw || before.length === 1 ? before[before.length - 1] : null) || null;
  if (!pw && !name) return "none";
  const form = (pw || name).form;
  if (form && location.protocol === "https:" && !/^https:/i.test(new URL(form.getAttribute("action") || location.href, location.href).href)) return "none";
  const put = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  const fill = (el, v) => {
    el.focus();
    put.call(el, v);
    el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };
  if (name && user) fill(name, user);
  if (pw) { pw.setAttribute("data-friday-secret", ""); fill(pw, pass); }
  await new Promise((r) => setTimeout(r, 250));
  if (location.host !== host) return "moved";
  const text = (b) => (b.innerText || b.value || b.getAttribute("aria-label") || "").replace(/\\s+/g, " ").trim();
  const other = /google|apple|facebook|github|microsoft|sso|passkey|forgot|reset|create|sign ?up|register|show|hide/i;
  const go = /^(sign|log) ?-?in\\b|^(continue|next|submit|enter|go)$/i;
  const all = [...(form || document).querySelectorAll("button, input[type=submit], [role=button]")].filter((b) => seen(b) && !other.test(text(b)));
  const button = all.find((b) => go.test(text(b))) || all.find((b) => b.type === "submit") || null;
  // Pressed after this has answered: the page may go at once, and the answer with it.
  setTimeout(() => {
    if (location.host !== host) return;
    if (button) button.click();
    else if (form) form.requestSubmit ? form.requestSubmit() : form.submit();
    else (pw || name).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
  }, 0);
  return pw ? "password" : "user";
})(${JSON.stringify(host)}, ${JSON.stringify(l.user)}, ${JSON.stringify(l.password)})`;

/** A page being signed in on, as the desktop app drives it. */
export interface SignInPage {
  url(): string;
  loading(): boolean;
  /** The page as a sign-in check reads it; null while it can't be read. */
  look(): Promise<PageForSignIn | null>;
  /** Runs the script in the page, in a world of its own. */
  run(script: string): Promise<unknown>;
}

/**
 * How it went. in: signed in. more: the site wants something else of the person now (`kind`, a code or a robot check). still: the
 * sign-in is still showing, so it was most likely not accepted. moved: it goes on at another site. none: nothing here Friday can fill.
 */
export type SignInEnd = { end: "in" | "still" | "moved" | "none" } | { end: "more"; kind: HandOverKind };

const nap = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Signs in on the page at `host`: one page with both, or the name first and the password on the next. */
export async function signInOn(page: SignInPage, host: string, l: Login, pace = { look: 400, wait: 12_000, settle: 4_000 }): Promise<SignInEnd> {
  if (l.password.length >= 4) typed.add(l.password);
  let sent = false;
  for (let step = 0; step < 3; step++) {
    if (loginHost(page.url()) !== host) return { end: "moved" };
    const did = (await page.run(fillScript(host, l)).catch(() => "none")) as Filled;
    if (did === "moved" || did === "none") return { end: did };
    if (did === "password") sent = true;
    const from = Date.now();
    let clear = 0;
    let next = false;
    while (Date.now() - from < pace.wait) {
      await nap(pace.look);
      const p = page.loading() ? null : await page.look().catch(() => null);
      if (!p) {
        clear = 0;
        continue;
      }
      const kind = handOverKind(p);
      if (kind === null) {
        // Twice in a row: between two pages there is a moment that asks for nothing.
        if (++clear < 2) continue;
        return sent ? { end: "in" } : { end: "none" };
      }
      clear = 0;
      if (kind !== "signin") return { end: "more", kind };
      if (loginHost(p.url) !== host) return { end: "moved" };
      if (!sent && p.password) {
        next = true;
        break;
      }
      if (sent && p.password && Date.now() - from > pace.settle) return { end: "still" };
    }
    if (!next) return { end: "still" };
  }
  return { end: "still" };
}

/** Why the card is still up, said on it. */
export const SIGN_IN_TROUBLE = (end: SignInEnd["end"], host: string): string =>
  end === "still" ? `${host} still shows its sign-in. Check the email and password, or take over.` : end === "moved" ? "This sign-in goes on at another site. Take over to finish it." : "Friday can't fill in this page. Take over to sign in.";
