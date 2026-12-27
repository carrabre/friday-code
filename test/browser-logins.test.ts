// The person's login typed into a mate's page (Arun, 2026-12-26, wave 2): only on that very site, never tried twice when it was wrong,
// kept only sealed, and never in anything a mate is handed. The page's own side runs in a real browser: e2e/local-login-card.spec.ts.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, afterEach, beforeEach, test } from "node:test";

process.env.FRIDAY_HOME = mkdtempSync(path.join(tmpdir(), "friday-logins-"));
const L = await import("../src/browser-logins.js");
const { browserCall, setBrowserDriver } = await import("../src/browser-driver.js");
const { forgetScreen, screensIn, SIGN_IN_MARK } = await import("../src/browser-screen.js");
const { setVault } = await import("../src/local/vault.js");
import type { PageForSignIn } from "../src/browser-screen.js";
import type { SignInEnd } from "../src/browser-logins.js";

const alive = setInterval(() => {}, 60_000);
after(() => clearInterval(alive));
const rot = (t: string) => [...t].reverse().join("");
beforeEach(() => setVault({ seal: (t) => Buffer.from(rot(t)).toString("base64"), open: (s) => rot(Buffer.from(s, "base64").toString()) }));
afterEach(() => {
  setVault(null);
  setBrowserDriver(null);
  forgetScreen("s1");
  for (const l of L.savedLogins()) L.forgetLogin(l.host);
});

const me = { user: "demo@example.com", password: "correct horse 9" };
const pace = { look: 5, wait: 200, settle: 40 };
const LOGIN: PageForSignIn = { url: "https://shop.example/login", password: true };
/** A page whose looks come one after another, the last one staying. */
const pageOf = (did: string[], looks: PageForSignIn[]) => {
  let i = 0;
  const ran: string[] = [];
  return { ran, page: { url: () => (looks[Math.max(0, i - 1)] ?? looks[0]!).url, loading: () => false, look: async () => looks[Math.min(i++, looks.length - 1)]!, run: async (s: string) => (ran.push(s), did.shift() ?? "none") } };
};

test("a password goes to https, or this computer, and nowhere else", () => {
  assert.equal(L.loginHost("https://accounts.example.com/login"), "accounts.example.com");
  assert.equal(L.loginHost("http://127.0.0.1:4100/login"), "127.0.0.1:4100");
  assert.equal(L.loginHost("http://example.com/login"), null);
  assert.equal(L.loginHost("http://localhost.evil.example/login"), null);
  assert.equal(L.loginHost("file:///etc/hosts"), null);
});

test("signing in: one page, two pages, wrong, a code, another site, nothing to fill", async () => {
  const home: PageForSignIn = { url: "https://shop.example/home", password: false };
  assert.deepEqual(await L.signInOn(pageOf(["password"], [LOGIN, home, home]).page, "shop.example", me, pace), { end: "in" });
  const two = pageOf(["user", "password"], [{ url: "https://shop.example/login", password: false }, LOGIN, home, home]);
  assert.deepEqual(await L.signInOn(two.page, "shop.example", me, pace), { end: "in" });
  assert.equal(two.ran.length, 2);
  const wrong = pageOf(["password", "password"], [LOGIN]);
  assert.deepEqual(await L.signInOn(wrong.page, "shop.example", me, pace), { end: "still" });
  assert.equal(wrong.ran.length, 1, "a wrong password is sent once");
  assert.deepEqual(await L.signInOn(pageOf(["password"], [LOGIN, { url: "https://shop.example/two-factor", password: false }]).page, "shop.example", me, pace), { end: "more", kind: "code" });
  assert.deepEqual(await L.signInOn(pageOf(["user"], [{ url: "https://shop.example/login", password: false }, { url: "https://login.other.example/", password: true }]).page, "shop.example", me, pace), { end: "moved" });
  const elsewhere = pageOf(["password"], [{ url: "https://evil.example/login", password: true }]);
  assert.deepEqual(await L.signInOn(elsewhere.page, "shop.example", me, pace), { end: "moved" });
  assert.equal(elsewhere.ran.length, 0, "never typed on another site");
  assert.deepEqual(await L.signInOn(pageOf(["none"], [LOGIN]).page, "shop.example", me, pace), { end: "none" });
});

test("kept sealed or not at all, and never listed with its password", () => {
  assert.equal(L.rememberLogin("shop.example", me), true);
  const file = path.join(process.env.FRIDAY_HOME!, "browser-logins.json");
  assert.ok(!readFileSync(file, "utf8").includes(me.password));
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.ok(!JSON.stringify(L.savedLogins()).includes(me.password));
  assert.deepEqual(L.loginFor("shop.example"), me);
  assert.equal(L.loginFor("www.shop.example"), null, "that very site only");
  setVault(null);
  assert.equal(L.loginFor("shop.example"), null, "not opened without the store");
  assert.equal(L.rememberLogin("other.example", me), false);
  setVault({ seal: () => { throw new Error("locked"); }, open: () => "" });
  assert.equal(L.rememberLogin("other.example", me), false, "a store that fails keeps nothing in plain text");
  assert.equal(L.savedLogins().length, 1);
});

test("what was typed is taken out of what a mate reads", () => {
  assert.equal(L.hideTyped(`now on https://shop.example/?p=${encodeURIComponent(me.password)} “${me.password}”`), "now on https://shop.example/?p=[password hidden] “[password hidden]”");
});

test("a saved login signs the mate in without asking; a wrong one asks, and isn't tried again", async () => {
  L.rememberLogin("shop.example", me);
  let end: SignInEnd = { end: "in" };
  const tried: string[] = [];
  setBrowserDriver({
    act: async () => ({ output: "", signIn: LOGIN.url, signInKind: "signin" }),
    where: () => ({ url: "https://shop.example/home" }),
    signIn: async (_s, _l, host) => (tried.push(host), end),
  });
  const go = () => browserCall("s1", { action: "type", ref: 1, text: "x" }, undefined, "ivy");
  const ok = await go();
  assert.match(ok.output, /^Friday signed in to shop\.example with the login the person saved/);
  assert.ok(!ok.output.includes(me.password) && !ok.output.includes(me.user));
  assert.equal(screensIn("s1").ivy?.signin, undefined, "nothing asked");
  end = { end: "still" };
  assert.ok((await go()).output.startsWith(SIGN_IN_MARK));
  assert.match(screensIn("s1").ivy?.signin?.said ?? "", /saved sign-in didn't work/);
  forgetScreen("s1");
  await go();
  assert.equal(tried.length, 2, "one that didn't work waits for a new one");
  // A code after the right password is the person's, and the login stays good.
  L.rememberLogin("shop.example", me);
  end = { end: "more", kind: "code" };
  forgetScreen("s1");
  await go();
  assert.equal(screensIn("s1").ivy?.signin?.kind, "code");
  assert.deepEqual(L.loginFor("shop.example"), me);
});
