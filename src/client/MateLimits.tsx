import { useState } from "react";
import { Button } from "@/components/ui/button";
import { atLimit, type AtLimit } from "../crew-limits.js";
import type { SessionState } from "../session/projection.js";
import { ENGINE_NAMES, type EngineTool } from "../types.js";
import { api } from "./api.js";
import { EngineMark } from "./BrandMarks.js";
import { Choice } from "./settings-kit.js";
import type { Identity } from "./storage.js";
import { refreshTeam, type Team } from "./Teammates.js";
import { timeOf } from "./team-status.js";
import { MenuButton, type MenuItem } from "./ui.js";

/**
 * What a crew mate does when its coding tool has no more to give (crew-limits.ts): the choice in its Settings, and the ask itself in
 * the chat or room it stopped in.
 */

type Mate = Team["teammates"][number];

const DOES: Record<AtLimit, string> = {
  move: "It carries on with the first fallback that has room, and goes back when its own tool resets.",
  ask: "It asks you in its chat, in Needs you and on your phone. With no answer, it waits for the reset.",
  wait: "It stops, and picks the same task up again when its tool resets.",
};

/** At its limit, or at the percent it is set to stop at: move, ask, or wait. */
export function AtLimitChoice({ m, onChange }: { m: Mate; onChange: (v: AtLimit) => void }) {
  const own = (m.switched?.from ?? m.tool) as EngineTool;
  const pct = m.budget?.planPct;
  const now = atLimit(m, pct ? "mark" : "limit");
  // Never picked: out of usage it moves, but its own mark waits for a fallback to be named.
  const unsaid = !m.onLimit && pct && now === "wait";
  return (
    <div className="mfb-at">
      <span className="mfb-toggle-text">
        <b>{pct ? `When ${ENGINE_NAMES[own]} is ${pct}% used, or runs out` : `When ${ENGINE_NAMES[own]} runs out of usage`}</b>
        <span>{unsaid ? `At ${pct}% it waits, since you haven't picked a fallback. Out of usage, it moves.` : DOES[now]}</span>
      </span>
      <Choice<AtLimit>
        label={`When ${ENGINE_NAMES[own]} runs out`}
        value={now}
        onChange={onChange}
        options={[
          ["move", "Use a fallback"],
          ["ask", "Ask me"],
          ["wait", "Wait"],
        ]}
      />
      <small className="mfb-at-note">This is about {ENGINE_NAMES[own]} only. To stop all of {m.name}'s work, pause it.</small>
    </div>
  );
}

/** A switch that waits on you, where the crew mate stopped: carry on with a fallback, pick another, or wait for its own tool. */
export function SwitchAskCard({ identity, ask, room }: { identity: Identity; ask: NonNullable<SessionState["switchAsks"]>[string]; room?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const answer = (go: boolean, to?: EngineTool) => {
    setBusy(true);
    setErr("");
    void api(identity, `/api/teammates/${ask.mate}/switch`, { method: "POST", body: JSON.stringify({ go, ...(to ? { to } : {}) }), headers: { "Content-Type": "application/json" } })
      .then(() => refreshTeam(identity))
      .catch((e: Error) => setErr(e.message || "That didn't work. Try again."))
      .finally(() => setBusy(false));
  };
  const from = ENGINE_NAMES[ask.from];
  const back = ask.until && ask.until > Date.now() ? timeOf(ask.until, Date.now()) : null;
  const what = ask.why === "mark" ? `is at ${ask.used ?? 0}% of its plan` : ask.why === "signedOut" ? "isn't signed in" : "is out of usage";
  return (
    <div className="mt-ask" role="group" aria-label={`${ask.name} needs a coding tool`}>
      <p>
        <b>
          {room ? `${ask.name}: ` : ""}
          {from} {what}
          {back ? ` until ${back}` : ""}.
        </b>{" "}
        Carry on with {ENGINE_NAMES[ask.to]}, or wait for {from}?
      </p>
      <div className="mt-ask-acts">
        <Button size="sm" disabled={busy} onClick={() => answer(true)}>
          Use {ENGINE_NAMES[ask.to]}
        </Button>
        {!!ask.or?.length && (
          <MenuButton className="mt-ask-or" text="Another" label="Use another fallback" compact items={() => ask.or!.map((t): MenuItem => ({ label: ENGINE_NAMES[t], mark: <EngineMark tool={t} size={15} />, onSelect: () => answer(true, t) }))} />
        )}
        <Button size="sm" variant="outline" disabled={busy} onClick={() => answer(false)}>
          Wait
        </Button>
      </div>
      {err && (
        <p className="msd-err" role="alert">
          {err}
        </p>
      )}
    </div>
  );
}
