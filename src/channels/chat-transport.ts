import { MAX_FILE_BYTES } from "../files.js";

/** What Telegram and Discord each do for a chat with the crew (chat.ts): read messages, send them, and nothing about what they mean. */

export interface FileRef {
  /** Telegram's file id, or Discord's address of it. */
  at: string;
  name: string;
  type: string;
  size?: number;
}

export interface Incoming {
  /** The app's own id for it: the same message read twice is one. */
  id: string;
  chat: string;
  /** The message in the chat, to answer under. */
  msg: string;
  /** A direct chat with the bot, not a group or a channel. */
  direct: boolean;
  chatName: string;
  from: { id: string; name: string; username?: string };
  /** In a group: written to the bot (a mention, a command, a reply to it). */
  toBot: boolean;
  /** What the person wrote themselves. */
  text: string;
  /** What they forwarded, quoted or replied to: somebody else's words, or old ones. Never the person speaking. */
  data: { from: string; text: string }[];
  /** The bot's own message this replies to. */
  replyTo?: string;
  files: FileRef[];
}

export interface Press {
  from: string;
  chat: string;
  msg: string;
  data: string;
}

export interface Button {
  label: string;
  data: string;
  tone?: "yes" | "no";
}

export interface ChatHost {
  message(m: Incoming): Promise<void>;
  press(p: Press): Promise<void>;
  /** Where reading had got to, kept on disk: Telegram's offset, Discord's last message in each chat. */
  position(): Record<string, string>;
  moved(at: Record<string, string>): Promise<void>;
  /** The chats to look in for what came while Friday was closed (Discord). */
  chats(): { id: string; direct: boolean }[];
  state(s: "off" | "connecting" | "on", error?: string): void;
}

export interface ChatTransport {
  /** The most one message holds. */
  readonly limit: number;
  /** How long its "typing" shows, in ms. */
  readonly typingFor: number;
  /** The token looked up with the app itself: whose bot it is. Throws, in words, when it isn't one. */
  check(token: string): Promise<{ id: string; name: string; username?: string }>;
  start(token: string, bot: { id: string; username?: string }, host: ChatHost): void;
  stop(): void;
  /** `once`: the same key sent twice is one message, where the app can tell. */
  send(chat: string, text: string, o: { buttons?: Button[]; replyTo?: string; once?: string }): Promise<string>;
  /** A sent message's words changed, its buttons gone. */
  edit(chat: string, msg: string, text: string): Promise<void>;
  typing(chat: string): Promise<void>;
  file(f: FileRef): Promise<Buffer>;
  /** A channel's name, where its messages don't say it. */
  title?(chat: string): Promise<string>;
}

/**
 * What went wrong, in words of our own: a token is in Telegram's addresses, so nothing the network says about a call is passed on.
 * auth: the token is no good. retry: try again later. gone: this message won't ever go.
 */
export class ChatError extends Error {
  constructor(
    message: string,
    readonly kind: "auth" | "retry" | "gone" | "busy",
    readonly after = 0,
  ) {
    super(message);
  }
}

/** The app's own address, or a stand-in's on this computer for tests: a token is never sent anywhere else. */
export function chatBase(real: string, stand: string | undefined): string {
  if (!stand) return real;
  try {
    const u = new URL(stand);
    if (u.protocol === "http:" && u.hostname === "127.0.0.1") return stand.replace(/\/+$/, "");
  } catch {
    // Not an address.
  }
  return real;
}

export const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((r) => {
    if (signal?.aborted) return r();
    const done = () => (clearTimeout(t), signal?.removeEventListener("abort", done), r());
    const t = setTimeout(done, ms);
    t.unref?.();
    signal?.addEventListener("abort", done);
  });

/** Longer and longer between tries, never past a minute. */
export const backoff = (n: number): number => Math.min(60_000, 1000 * 2 ** Math.min(n, 6)) * (0.75 + Math.random() / 2);

/** A file read up to Friday's limit and no further, whatever size it said it was. */
export async function readCapped(r: Response, max = MAX_FILE_BYTES): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const c of r.body as unknown as AsyncIterable<Uint8Array>) {
    size += c.length;
    if (size > max) throw new ChatError("It is too big.", "gone");
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}
