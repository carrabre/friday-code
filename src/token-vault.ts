import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

/**
 * Tokens for the tools a workspace connects (MCP sign-ins and pasted keys, the Slack bot) are kept encrypted.
 *
 * They live in Redis, and Redis is copied: snapshots, the append-only file, backups, a provider's support tooling. Each of
 * those copies would otherwise hold every workspace's live GitHub, Slack or Linear access in plain text. With this, a copy
 * of the data is not a copy of the keys: those stay in the server's environment. It does not help against someone who
 * controls the running server, who has both.
 *
 * AES-256-GCM, a fresh 96-bit nonce per value, and the value's place (its Redis key and field) as associated data, so a
 * sealed token moved to another workspace or connection fails to open instead of working there. Stored as
 * `enc:v1:<key id>:<nonce>:<ciphertext>:<tag>`, base64url.
 *
 * Keys: TOKEN_ENCRYPTION_KEYS="id:base64,id:base64" (the first seals, every one opens, which is how a key is rotated), or
 * TOKEN_ENCRYPTION_KEY=base64 alone (id "k1"). Each is 32 random bytes: `openssl rand -base64 32`. With neither, a key is
 * derived from SESSION_SECRET with HKDF under its own label, so this works the day it ships with no new setting; a
 * dedicated key is better, because then a leaked SESSION_SECRET alone does not open the tokens.
 *
 * Values written before this existed are read as they are and sealed the next time they are written, and
 * `scripts/encrypt-tokens.ts` seals them all at once. A value that will not open (wrong key, tampered, moved) reads as
 * missing: the connection asks to be connected again rather than the server failing.
 */

const PREFIX = "enc:v1:";

export interface VaultKey {
  id: string;
  key: Buffer;
}

export class TokenVault {
  readonly derived: boolean;
  private keys: VaultKey[];

  constructor(keys: VaultKey[], derived = false) {
    if (!keys.length) throw new Error("A token vault needs at least one key.");
    for (const k of keys) {
      if (k.key.length !== 32) throw new Error(`Token encryption key "${k.id}" must be 32 bytes (openssl rand -base64 32).`);
      if (!/^[A-Za-z0-9_-]{1,16}$/.test(k.id)) throw new Error(`Token encryption key id "${k.id}" must be 1-16 letters, digits, - or _.`);
    }
    this.keys = keys;
    this.derived = derived;
  }

  get currentId(): string {
    return this.keys[0]!.id;
  }

  /** Sealed for `where` (the value's Redis key and field). Already sealed values are left as they are. */
  seal(plain: string, where: string): string {
    if (isSealed(plain)) return plain;
    const { id, key } = this.keys[0]!;
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", key, iv);
    c.setAAD(Buffer.from(where));
    const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
    return `${PREFIX}${id}:${iv.toString("base64url")}:${ct.toString("base64url")}:${c.getAuthTag().toString("base64url")}`;
  }

  /** The plain value; a value from before encryption as it is; null when it will not open. Never throws. */
  open(stored: string | null | undefined, where: string): string | null {
    if (stored == null) return null;
    if (!isSealed(stored)) return stored;
    const [id, iv, ct, tag] = stored.slice(PREFIX.length).split(":");
    const k = this.keys.find((x) => x.id === id);
    if (!k || !iv || ct === undefined || !tag) return null;
    try {
      const d = createDecipheriv("aes-256-gcm", k.key, Buffer.from(iv, "base64url"));
      d.setAAD(Buffer.from(where));
      d.setAuthTag(Buffer.from(tag, "base64url"));
      return Buffer.concat([d.update(Buffer.from(ct, "base64url")), d.final()]).toString("utf8");
    } catch {
      return null;
    }
  }

  /** True when the value is sealed with a key other than the current one, so a rotation should re-seal it. */
  stale(stored: string): boolean {
    return isSealed(stored) && !stored.startsWith(`${PREFIX}${this.currentId}:`);
  }
}

export const isSealed = (v: string): boolean => v.startsWith(PREFIX);

/** The vault this server uses: the configured keys, else one derived from the session secret. */
export function vaultFromEnv(env: NodeJS.ProcessEnv, sessionSecret: string): TokenVault {
  const list = env.TOKEN_ENCRYPTION_KEYS?.trim();
  const one = env.TOKEN_ENCRYPTION_KEY?.trim();
  const configured: VaultKey[] = list
    ? list.split(",").map((pair) => {
        const at = pair.indexOf(":");
        if (at < 1) throw new Error('TOKEN_ENCRYPTION_KEYS is "id:base64key,id:base64key", newest first.');
        return { id: pair.slice(0, at).trim(), key: Buffer.from(pair.slice(at + 1).trim(), "base64") };
      })
    : one
      ? [{ id: "k1", key: Buffer.from(one, "base64") }]
      : [];
  // The derived key still opens what it sealed, so setting a key after values were sealed without one loses nothing: they
  // are re-sealed with the new key on their next write, or by `npm run tokens:encrypt -- --apply`.
  const derived = derivedKey(sessionSecret);
  if (!configured.length) return new TokenVault([derived], true);
  return new TokenVault([...configured, ...(configured.some((k) => k.id === derived.id) ? [] : [derived])]);
}

/** A key derived from the session secret, under a label used for nothing else. */
function derivedKey(sessionSecret: string): VaultKey {
  return { id: "s1", key: Buffer.from(hkdfSync("sha256", sessionSecret, "friday-token-vault", "connected-tool tokens v1", 32)) };
}

export function derivedVault(sessionSecret: string): TokenVault {
  return new TokenVault([derivedKey(sessionSecret)], true);
}
