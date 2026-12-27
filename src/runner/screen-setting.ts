import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

/** "Let agents use the screen" on this computer (computer.ts), read where a coding tool is started or its command is checked. */
export const screenSettingFile = (): string => path.join(process.env.FRIDAY_STATE_DIR || path.join(homedir(), ".friday"), "computer-use.json");

/** Off until its owner turns it on; a file that can't be read is off. */
export function screenOffNow(): boolean {
  try {
    return (JSON.parse(readFileSync(screenSettingFile(), "utf8")) as { on?: unknown }).on !== true;
  } catch {
    return true;
  }
}

/** "Lock the screen" (with the switch above off): coding tools are started with no way to the screen, mouse and keyboard (apart.ts). */
export function screenLockedNow(): boolean {
  try {
    const j = JSON.parse(readFileSync(screenSettingFile(), "utf8")) as { on?: unknown; locked?: unknown };
    return j.locked === true && j.on !== true;
  } catch {
    return false;
  }
}

/**
 * Codex's own sandbox on Windows starts each command on the person's window station by name, which is what the lock closes, so in the lock
 * it can't start one (read in codex 0.180.0's windows-sandbox-rs/src/desktop.rs, 2026-12-25). True only while the lock is on.
 */
export const codexCantSandbox = (): boolean => process.platform === "win32" && screenLockedNow();
