import { lazy, Suspense } from "react";
import { steersLane } from "../agent-state.js";
import type { SessionState } from "../session/projection.js";
import type { Identity } from "./storage.js";
import { useTeamNow } from "./Teammates.js";

const SwitchAskLazy = lazy(() => import("./MateLimits.js").then((m) => ({ default: m.SwitchAskCard })));
/** The crew mates waiting on a yes to go on with a fallback (MateLimits.tsx), at the foot of the chat or room they stopped in. */
export function MateSwitchCards({ identity, state, me, lane, room }: { identity: Identity; state: SessionState; me: string; /** One lane's chat, or null for the whole room. */ lane: string | null; room?: boolean }) {
  // Only its keeper answers: in a shared room, somebody else's mate asks them.
  const shown = Object.entries(state.switchAsks ?? {}).filter(([l]) => (lane === null || l === lane) && steersLane(state, me, l));
  // Stopped in a room, it asks in its own chat too: the one answer settles both.
  const team = useTeamNow();
  const own = team?.teammates.find((m) => m.lane === lane && state.id === team?.sid);
  const a = own?.switchAsk;
  if (own && a && !shown.length) shown.push([own.lane, { seq: a.endSeq, mate: own.id, name: own.name, from: a.from, to: a.to, until: a.resetsAt, why: a.why ?? "limit", ...(a.used !== undefined ? { used: a.used } : {}) }]);
  if (!shown.length) return null;
  return (
    <Suspense fallback={null}>
      {shown.map(([l, ask]) => (
        <SwitchAskLazy key={`${l}-${ask.seq}`} identity={identity} ask={ask} room={room} />
      ))}
    </Suspense>
  );
}
