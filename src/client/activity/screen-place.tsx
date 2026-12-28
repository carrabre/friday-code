import { useEffect, useState } from "react";
import { COMPUTER_ITEM, type PlaceOption } from "../../screen-place.js";
import { hostApi } from "../local.js";
import { MenuButton, type MenuItem } from "../ui.js";
import type { Ctx } from "./fold.js";

/**
 * On the card that asks to use the screen (runner.ts computerAsk): what the yes covers, everything or one app or window
 * (src/screen-place.ts). The names of the person's windows go from their computer to this page alone, never into the session.
 * `commit` tells their computer what was picked, before the yes goes: false when it couldn't, and then nothing is allowed.
 */
export function useScreenPlace(ctx: Ctx, lane: string, items: readonly string[], on: boolean): { row: React.ReactNode; commit: () => Promise<boolean> } {
  const mine = on && items[0] === COMPUTER_ITEM && !!ctx.identity && ctx.state.engines[lane]?.hostId === ctx.me.id;
  const [places, setPlaces] = useState<PlaceOption[] | null>(null);
  const [picked, setPicked] = useState<PlaceOption | null>(null);
  const q = `sid=${encodeURIComponent(ctx.sid)}&lane=${encodeURIComponent(lane)}`;
  const load = () => {
    if (!mine) return;
    void hostApi<{ can: boolean; places: PlaceOption[] }>(ctx.identity!, `/api/runner/computerUse.places?${q}`).then((r) => setPlaces(r.can ? r.places : null), () => setPlaces(null));
  };
  useEffect(load, [mine, q]); // eslint-disable-line react-hooks/exhaustive-deps
  const row =
    mine && places ? (
      <div className="apv-place">
        <span>May use</span>
        <MenuButton
          className="menu-pill"
          label="What it may see and use"
          text={picked?.label ?? "Everything on the screen"}
          width={300}
          maxHeight={340}
          onOpenChange={(open) => void (open && load())}
          items={() => [
            { label: "Everything on the screen", checked: !picked, onSelect: () => setPicked(null) },
            { heading: "Only" },
            ...places.map((p): MenuItem => ({ label: p.label, ...(p.detail ? { sub: p.detail } : {}), checked: picked?.id === p.id, onSelect: () => setPicked(p) })),
          ]}
        />
      </div>
    ) : null;
  const commit = async () => {
    if (!mine || !places) return true;
    try {
      await hostApi(ctx.identity!, "/api/runner/computerUse.place", { method: "POST", body: JSON.stringify({ sid: ctx.sid, lane, id: picked?.id ?? "" }) });
      return true;
    } catch (e) {
      ctx.notify((e as Error).message || "Couldn't set what it may use, so nothing was allowed.");
      load();
      setPicked(null);
      return false;
    }
  };
  return { row, commit };
}
