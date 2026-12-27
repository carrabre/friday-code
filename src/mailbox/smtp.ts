import { MailError, Wire, connectPlain, connectTls, upgradeTls } from "./net.js";

/** Sending one mail over SMTP: TLS from the first byte (465), or turned on before the password is said (587). Never without it. */

export interface SmtpAccount {
  host: string;
  port: number;
  user: string;
  password: string;
}

interface Said {
  code: number;
  text: string;
  lines: string[];
}

class Smtp {
  private constructor(private wire: Wire) {}

  private async read(): Promise<Said> {
    const lines: string[] = [];
    for (;;) {
      const l = await this.wire.line();
      const m = /^(\d{3})([ -]?)(.*)$/.exec(l);
      if (!m || lines.length > 200) throw new MailError(`${this.wire.host} doesn't answer like a mail server. Check the server's name and port.`, "host");
      lines.push(m[3]!);
      if (m[2] !== "-") return { code: Number(m[1]), text: lines.join(" ").slice(0, 300), lines };
    }
  }

  private async say(line: string): Promise<Said> {
    this.wire.write(`${line}\r\n`);
    return this.read();
  }

  private async hello(): Promise<string[]> {
    // Not this computer's own name: every server the mail passes would keep it.
    const r = await this.say("EHLO friday.local");
    if (r.code !== 250) throw new MailError(`${this.wire.host} wouldn't talk to Friday: ${r.text}`, "host");
    return r.lines.map((l) => l.toUpperCase());
  }

  static async open(a: SmtpAccount): Promise<Smtp> {
    const implicit = a.port === 465;
    const s = new Smtp(new Wire(implicit ? await connectTls(a.host, a.port) : await connectPlain(a.host, a.port), a.host));
    try {
      const hi = await s.read();
      if (hi.code !== 220) throw new MailError(`${a.host} wouldn't take a connection: ${hi.text}`, "host");
      let can = await s.hello();
      if (!implicit) {
        if (!can.includes("STARTTLS")) throw new MailError(`${a.host} doesn't offer TLS on port ${a.port}, so the password wasn't sent. Try port 465.`, "tls");
        const r = await s.say("STARTTLS");
        // Anything already waiting here was put in unencrypted, by whoever is in between: not a word of it is read as the server's.
        if (r.code !== 220 || s.wire.early) throw new MailError(`${a.host} couldn't turn TLS on, so the password wasn't sent.`, "tls");
        s.wire = new Wire(await upgradeTls(s.wire.release(), a.host), a.host);
        can = await s.hello();
      }
      const auth = can.find((l) => /^AUTH[ =]/.test(l)) ?? "";
      let r: Said;
      if (/\bPLAIN\b/.test(auth) || !/\bLOGIN\b/.test(auth)) r = await s.say(`AUTH PLAIN ${Buffer.from(`\0${a.user}\0${a.password}`).toString("base64")}`);
      else {
        r = await s.say("AUTH LOGIN");
        if (r.code === 334) r = await s.say(Buffer.from(a.user).toString("base64"));
        if (r.code === 334) r = await s.say(Buffer.from(a.password).toString("base64"));
      }
      if (r.code === 535 || r.code === 534 || r.code === 530 || r.code === 538) throw new MailError(`${a.host} refused the password for sending.`, "auth");
      if (r.code !== 235) throw new MailError(`${a.host} wouldn't sign in for sending: ${r.text}`, r.code >= 500 ? "auth" : "other");
      return s;
    } catch (e) {
      s.wire.socket.destroy();
      throw e;
    }
  }

  /** To everyone or to no one: one address refused, and nothing is sent. */
  async send(from: string, to: string[], raw: string): Promise<void> {
    const r = await this.say(`MAIL FROM:<${from}>`);
    if (r.code !== 250) throw new MailError(`${this.wire.host} won't send from ${from}: ${r.text}. Nothing was sent.`);
    for (const t of to) {
      const q = await this.say(`RCPT TO:<${t}>`);
      if (q.code !== 250 && q.code !== 251) {
        await this.say("RSET").catch(() => {});
        throw new MailError(`${this.wire.host} refused the address ${t}: ${q.text}. Nothing was sent to anyone.`);
      }
    }
    const d = await this.say("DATA");
    if (d.code !== 354) throw new MailError(`${this.wire.host} wouldn't take the mail: ${d.text}. Nothing was sent.`);
    const body = raw.replace(/\r\n|\r|\n/g, "\r\n").replace(/^\./gm, "..");
    let end: Said;
    try {
      this.wire.write(`${body.endsWith("\r\n") ? body : `${body}\r\n`}.\r\n`);
      end = await this.read();
    } catch {
      throw new MailError(`The connection to ${this.wire.host} dropped right after the mail was handed over, so it may have been sent. Look in Sent before trying again.`);
    }
    if (end.code !== 250) throw new MailError(`${this.wire.host} refused the mail: ${end.text}. Nothing was sent.`);
  }

  close(): void {
    try {
      this.wire.write("QUIT\r\n");
    } catch {}
    this.wire.close();
  }
}

/** Signs in and out again: is this password good for sending? */
export async function checkSmtp(a: SmtpAccount): Promise<void> {
  (await Smtp.open(a)).close();
}

export async function sendMail(a: SmtpAccount, from: string, to: string[], raw: string): Promise<void> {
  const s = await Smtp.open(a);
  try {
    await s.send(from, to, raw);
  } finally {
    s.close();
  }
}
