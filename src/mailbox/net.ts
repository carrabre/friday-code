import net, { isIP } from "node:net";
import tls from "node:tls";
import { Agent, fetch as pinnedFetch } from "undici";
import { checkedLookup, isPrivate } from "../agent/fetch-url.js";
import { hideSecrets } from "../secrets.js";

/**
 * How mail and calendars are reached: TLS only, the certificate always checked, public addresses only. A name is checked as it is
 * looked up and the connection goes to the address checked (agent/fetch-url.ts), so a host typed in the form, or one a calendar's
 * redirect names, can't be this computer or its network.
 */

export type MailErrorKind = "auth" | "host" | "tls" | "other";

/** What went wrong, in words the person or the mate can act on. */
export class MailError extends Error {
  constructor(
    message: string,
    readonly kind: MailErrorKind = "other",
  ) {
    super(hideSecrets(message).text);
  }
}

/**
 * For tests only: the stand-in servers are on loopback, with a certificate of their own. Nothing in Friday calls this; a test does,
 * in its own process.
 */
let test: { ca: string; caldav?: string } | null = null;
export function allowLoopbackForTest(o: { ca: string; /** A calendar provider's address, stood in for. */ caldav?: string } | null): void {
  test = o;
  agent = null;
}
export const testCaldav = () => test?.caldav;

const lookup = (host: string, opts: any, cb: any) => (test && host === "localhost" ? cb(null, opts?.all ? [{ address: "127.0.0.1", family: 4 }] : "127.0.0.1", 4) : checkedLookup(host, opts, cb));

const TIMEOUT_MS = 20_000;

/** A connection that failed, said for what it is. */
export function connectError(e: unknown, host: string): MailError {
  if (e instanceof MailError) return e;
  for (let c = e as { code?: string; message?: string; cause?: unknown } | undefined, i = 0; c && i < 5; c = c.cause as typeof c, i++) {
    const code = c.code ?? "";
    if (code === "EPRIVATE") return new MailError(`${host} is on a private network. Friday only connects to mail and calendars on the internet.`, "host");
    if (code === "ENOTFOUND" || code === "EAI_AGAIN") return new MailError(`Nothing is called ${host}. Check the server's name, and that this computer is online.`, "host");
    if (code === "ECONNREFUSED" || code === "EHOSTUNREACH" || code === "ENETUNREACH") return new MailError(`${host} didn't take the connection. Check the server's name and port.`, "host");
    if (code === "ETIMEDOUT" || code === "UND_ERR_CONNECT_TIMEOUT") return new MailError(`${host} didn't answer. Check the server's name and port.`, "host");
    if (/CERT|SELF_SIGNED|UNABLE_TO_|ALTNAME|ERR_TLS/.test(code)) return new MailError(`${host} couldn't prove who it is (its certificate isn't valid for that name), so nothing was sent to it.`, "tls");
    if (/SSL|EPROTO/.test(code)) return new MailError(`${host} doesn't speak TLS on that port, so nothing was sent to it. Check the port.`, "tls");
  }
  return new MailError(`The connection to ${host} was cut off.`, "host");
}

const hostOk = (host: string) => {
  if (!/^[a-z0-9.-]{1,253}$/i.test(host) && !isIP(host)) throw new MailError("That isn't a server's name.", "host");
  if (isIP(host) && isPrivate(host) && !(test && host === "127.0.0.1")) throw new MailError(`${host} is on a private network. Friday only connects to mail and calendars on the internet.`, "host");
};

/** A TLS connection to a mail server, its certificate checked. */
export function connectTls(host: string, port: number): Promise<tls.TLSSocket> {
  hostOk(host);
  return new Promise((resolve, reject) => {
    const s = tls.connect({ host, port, ...(isIP(host) ? {} : { servername: host }), lookup: lookup as never, minVersion: "TLSv1.2", ...(test ? { ca: test.ca } : {}) });
    settle(s, host, "secureConnect", () => resolve(s), reject);
  });
}

/** A plain connection, only for a server that turns TLS on with STARTTLS: nothing of the person's is said on it (upgradeTls first). */
export function connectPlain(host: string, port: number): Promise<net.Socket> {
  hostOk(host);
  return new Promise((resolve, reject) => {
    const s = net.connect({ host, port, lookup: lookup as never });
    settle(s, host, "connect", () => resolve(s), reject);
  });
}

export function upgradeTls(socket: net.Socket, host: string): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    const s = tls.connect({ socket, ...(isIP(host) ? {} : { servername: host }), host, minVersion: "TLSv1.2", ...(test ? { ca: test.ca } : {}) });
    settle(s, host, "secureConnect", () => resolve(s), reject);
  });
}

function settle(s: net.Socket, host: string, ready: string, ok: () => void, no: (e: Error) => void): void {
  s.setTimeout(TIMEOUT_MS, () => s.destroy(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })));
  const fail = (e: unknown) => (s.destroy(), no(connectError(e, host)));
  const closed = () => fail(new Error("closed"));
  s.once("error", fail);
  s.once("close", closed);
  s.once(ready, () => {
    s.off("error", fail);
    s.off("close", closed);
    // Whoever reads from it (Wire) listens for its errors; one between the two must not end the process.
    s.on("error", () => {});
    ok();
  });
}

/** Bytes from a socket, read a line or a count at a time, with a limit on what is held. */
export class Wire {
  private chunks: Buffer = Buffer.alloc(0);
  private wake: (() => void) | null = null;
  private ended: MailError | null = null;
  private readonly onData = (d: Buffer) => ((this.chunks = this.chunks.length ? Buffer.concat([this.chunks, d]) : d), this.wake?.());
  private readonly onEnd = (e?: unknown) => ((this.ended ??= connectError(e ?? new Error("closed"), this.host)), this.wake?.());

  constructor(
    readonly socket: net.Socket,
    readonly host: string,
    private readonly max = 12_000_000,
  ) {
    socket.on("data", this.onData);
    socket.on("error", this.onEnd);
    socket.on("close", () => this.onEnd());
    socket.setTimeout(60_000, () => socket.destroy(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })));
  }

  private async more(): Promise<void> {
    if (this.ended) throw this.ended;
    if (this.chunks.length > this.max) {
      this.socket.destroy();
      throw new MailError(`${this.host} sent more than Friday reads at once.`);
    }
    await new Promise<void>((r) => (this.wake = r));
    this.wake = null;
  }

  async line(): Promise<string> {
    let from = 0;
    for (;;) {
      const at = this.chunks.indexOf("\r\n", from);
      if (at >= 0) {
        const l = this.chunks.subarray(0, at).toString("utf8");
        this.chunks = this.chunks.subarray(at + 2);
        return l;
      }
      from = Math.max(0, this.chunks.length - 1);
      await this.more();
    }
  }

  async bytes(n: number): Promise<Buffer> {
    if (n > this.max) {
      this.socket.destroy();
      throw new MailError(`${this.host} sent more than Friday reads at once.`);
    }
    while (this.chunks.length < n) await this.more();
    const b = Buffer.from(this.chunks.subarray(0, n));
    this.chunks = this.chunks.subarray(n);
    return b;
  }

  /** What came before it was asked for: with STARTTLS, words put in ahead of the encryption by someone in between. */
  get early(): boolean {
    return this.chunks.length > 0;
  }

  write(d: string | Buffer): void {
    if (this.ended) throw this.ended;
    this.socket.write(d);
  }

  /** Lets go of the socket without closing it, for it to be upgraded. */
  release(): net.Socket {
    this.socket.off("data", this.onData);
    this.socket.pause();
    return this.socket;
  }

  close(): void {
    this.socket.end();
    setTimeout(() => this.socket.destroy(), 2_000).unref();
  }
}

// ── https, for calendars ────────────────────────────────────────────

let agent: Agent | null = null;
const pinned = () => (agent ??= new Agent({ connect: { lookup: lookup as never, ...(test ? { ca: test.ca } : {}) } }));

const MAX_HOPS = 4;

export interface Got {
  status: number;
  headers: Headers;
  text: string;
  url: string;
}

/** The last two labels of a host: "p42-caldav.icloud.com" and "caldav.icloud.com" are one site. Only asked of providers Friday lists. */
const site = (u: URL) => u.hostname.split(".").slice(-2).join(".");

/**
 * One https request, each redirect checked as the first address was, the answer cut off past `max` bytes. `auth` goes only to the
 * site it was given for, whatever a redirect or an answer says.
 */
export async function httpsAsk(raw: string, o: { method?: string; headers?: Record<string, string>; body?: string; auth?: string; authFor?: string; max?: number } = {}): Promise<Got> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new MailError("That isn't a calendar's address.", "host");
  }
  const home = o.authFor ? new URL(o.authFor) : url;
  const max = o.max ?? 10_000_000;
  let { method = "GET", body } = o;
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    if (url.protocol !== "https:") throw new MailError(hop ? `${home.hostname} sent Friday on to an address that isn't https, so it stopped there.` : "Only https addresses: anything else could be read on the way.", "tls");
    const host = url.hostname.replace(/^\[|\]$/g, "");
    hostOk(host);
    const mine = !!o.auth && site(url) === site(home) && url.port === home.port;
    if (o.auth && !mine) throw new MailError(`${home.hostname} sent Friday on to ${host}, which isn't the same provider, so the password wasn't sent there.`, "host");
    const res = await pinnedFetch(url, { method, redirect: "manual", dispatcher: pinned(), signal: AbortSignal.timeout(30_000), headers: { "user-agent": "Friday", ...o.headers, ...(mine ? { authorization: o.auth! } : {}) }, ...(body !== undefined ? { body } : {}) } as never).catch((e: Error) => {
      if (e.name === "TimeoutError") throw new MailError(`${host} didn't answer.`, "host");
      throw connectError(e, host);
    });
    const to = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && to) {
      await res.body?.cancel().catch(() => {});
      url = new URL(to, url);
      if (res.status === 303) (method = "GET"), (body = undefined);
      continue;
    }
    const parts: Uint8Array[] = [];
    let size = 0;
    try {
      if (res.body)
        for await (const c of res.body as AsyncIterable<Uint8Array>) {
          size += c.length;
          if (size > max) throw new MailError(`${host} sent more than ${Math.round(max / 1_000_000)} MB, which is more than Friday reads for a calendar.`);
          parts.push(c);
        }
    } catch (e) {
      throw connectError(e, host);
    }
    return { status: res.status, headers: res.headers as unknown as Headers, text: Buffer.concat(parts).toString("utf8"), url: url.href };
  }
  throw new MailError(`${home.hostname} redirects more than ${MAX_HOPS} times; something is wrong with that address.`, "host");
}
