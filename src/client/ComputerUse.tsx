import { useEffect, useState } from "react";
import { SetRow } from "./settings/kit.js";
import { Switch as Toggle } from "./settings-kit.js";
import type { ComputerStatus } from "../runner/computer.js";
import { Icon } from "./icons.js";
import { hostApi } from "./local.js";
import type { Identity } from "./storage.js";

/** What the switch covers, and what it can't promise (docs/screen-access.md has it tool by tool). Never more than the code does. */
export const screenHelp = (os: string, lock = /mac/i.test(os)) =>
  [
    `On: your agents and crew can see the screen and use the mouse and keyboard on ${os}. Each session asks you first unless Full access is on below, and a bar with Stop shows while one does.`,
    /mac/i.test(os) ? "You can allow just one app, one window or the iOS Simulator." : "",
    "Off: Friday's screen tool is gone, and the usual commands that take a picture of the screen or press keys are stopped before they run, in every coding tool and at every access level.",
    "An old version of Cursor, Amp, OpenCode, Kilo, Muse, Goose, Aider or Crush can't be checked in Full access, nor Amp on Windows.",
    `This is a check, not a lock: a program an agent builds, or a command that hides what it does, can still get past it.${lock ? " To be sure, turn on Lock the screen below." : ""}`,
  ]
    .filter(Boolean)
    .join(" ");
/** What the lock does and what it takes away, on this system (docs/screen-access.md has the rest). */
export const lockCopy = (os: string): { sub: string; help: string } =>
  /mac/i.test(os)
    ? { sub: "macOS keeps every coding tool off your screen, mouse and keyboard. It asks you once for the folders your projects are in.", help: MAC_LOCK }
    : /win/i.test(os)
      ? {
          sub: "Every coding tool starts on a hidden desktop of its own, away from your screen, mouse and keyboard.",
          help: "Agents, and the project commands they run, can't see or use your desktop. Your files, network, git and sign-ins work as before. In Manual and Plan, Codex asks you before each command. A program that sets out to get past the lock can still do it by starting through another of your programs. An agent already working keeps what it has until your next message.",
        }
      : {
          sub: "Every coding tool starts with no way to reach your screen, mouse and keyboard.",
          help: "Agents, and the project commands they run, can't connect to your desktop. Your files, network, git and saved sign-ins work as before, and so does a virtual display an agent starts for its tests. sudo doesn't work for them. An agent already working keeps what it has until your next message.",
        };
const MAC_LOCK =
  "Agents, and the project commands they run, get none of the permissions you gave Friday. When macOS asks about \"Friday agents\", allow the folders your projects are in and refuse the screen. An agent already working keeps what it has until your next message. A sign-in or another app may ask you again too.";
/** Folders are where agents work, not a lock on them. */
export const FOLDERS_HELP =
  "Agents start in the folders you give them and are told to stay there, but in Full access most can read and change anything your account can. Codex on Mac and Linux keeps its changes to those folders until it asks to leave its sandbox, which Full access allows.";

/**
 * Computer use on this computer (src/runner/computer.ts; Arun, 2026-11-05: "allowing computer use for the agents and crew too …
 * mac, windows and linux"): one row of Settings › Computer's "This computer" group, off until turned on. Under it, while on, what
 * the system still needs (macOS's Screen Recording and Accessibility, Linux's xdotool), with the one press that asks for it.
 */
export function ComputerUseRow({ identity, flush = false }: { identity: Identity; /** Its own group (Settings › Permissions), not under This computer's row: no indent. */ flush?: boolean }) {
  const [s, setS] = useState<ComputerStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const ask = (method: string, body?: Record<string, unknown>) =>
    hostApi<ComputerStatus>(identity, `/api/runner/${method}`, body ? { method: "POST", body: JSON.stringify(body) } : {}).then(setS, (e: Error) => setErr(e.message));
  useEffect(() => {
    void ask("computerUse");
    // Looked at again while something is still to allow: a permission given in System Settings shows here by itself.
    const t = setInterval(() => void hostApi<ComputerStatus>(identity, "/api/runner/computerUse").then(setS, () => {}), 4000);
    return () => clearInterval(t);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!s) return null;
  const setFull = async (full: boolean) => {
    setBusy(true);
    setErr("");
    await ask("computerUse.set", { on: true, full });
    setBusy(false);
  };
  const setLocked = async (locked: boolean) => {
    setBusy(true);
    setErr("");
    await ask("computerUse.set", { on: false, locked });
    setBusy(false);
  };
  const set = async (on: boolean) => {
    setBusy(true);
    setErr("");
    await ask("computerUse.set", { on });
    // Turned on: the system's own prompts straight away, rather than at an agent's first try.
    if (on) await ask("computerUse.allow", {});
    setBusy(false);
  };
  return (
    // Agents › Permissions (the Settings redesign, 2026-12-04): what it allows behind the "?", and only what the system still
    // needs under it. While on, whether each session asks first (Arun, 2026-12-15: "full access for computer use for the crew").
    <>
    <SetRow
      className={flush ? undefined : "pl-11"}
      label="Let agents use the screen"
      setting="computer-use"
      help={screenHelp(s.os, s.locked !== null)}
      sub={
        (s.on && s.needs.length > 0) || err ? (
          <>
            {/* What the system still needs, as one notice with its button (Arun, 2026-11-16: "design better tooo"). */}
            {s.on && s.needs.length > 0 && (
              <span className="cu-needs" role="status">
                <Icon name="shield" size={14} className="cu-needs-mark" />
                <span className="cu-needs-text">
                  {s.needs.map((n) => (
                    <span key={n} className="cu-need">
                      {n}
                    </span>
                  ))}
                </span>
                {s.canAllow && (
                  <button type="button" className="btn small cu-allow" disabled={busy} onClick={() => void ask("computerUse.allow", {})}>
                    Allow…
                  </button>
                )}
              </span>
            )}
            {err && <span className="cu-need error">{err}</span>}
          </>
        ) : undefined
      }
    >
      <Toggle aria-label="Let agents use this computer" checked={s.on} disabled={busy} onCheckedChange={(on) => void set(on)} />
    </SetRow>
    {s.on && (
      <SetRow
        className={flush ? undefined : "pl-11"}
        label="Full access to the screen"
        setting="computer-use-full"
        sub={s.full ? "Agents and your crew click and type without asking. Stop on the bar makes them ask again." : "Each session asks you once before it uses the screen."}
      >
        <Toggle aria-label="Let agents use the screen without asking" checked={s.full} disabled={busy} onCheckedChange={(full) => void setFull(full)} />
      </SetRow>
    )}
    {!s.on && s.locked !== null && (
      <SetRow
        className={flush ? undefined : "pl-11"}
        label="Lock the screen"
        setting="computer-use-lock"
        help={lockCopy(s.os).help}
        sub={lockCopy(s.os).sub}
      >
        <Toggle aria-label="Lock the screen" checked={s.locked} disabled={busy} onCheckedChange={(locked) => void setLocked(locked)} />
      </SetRow>
    )}
    {flush && <SetRow label="Folders agents work in" setting="folder-limits" help={FOLDERS_HELP} sub="Where agents start, not a lock. What each may do without asking is chosen in the box you start it from." />}
    </>
  );
}
