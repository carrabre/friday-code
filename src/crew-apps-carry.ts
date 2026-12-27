import type { CrewHomeDeps } from "./crew-home.js";
import type { CarriedApp } from "./crew-move.js";
import { carryDrop, carryIn, carryOut, readStore, type Connection } from "./runner/connections.js";

/**
 * The connected apps a crew's mates use, for its move to another computer and back (crew-home.ts): those given to a mate by name,
 * and every one that is on when a mate was never given apps one by one (mate-apps.ts: absent is all of them). Friday's own Email
 * and Calendar (`account`) stay: they point at this Friday, which alone can open their passwords.
 */
export const crewApps: NonNullable<CrewHomeDeps["apps"]> = {
  used: async (mates) => {
    const on = (await readStore()).servers.filter((c) => c.enabled);
    const all = mates.some((m) => !m.apps);
    const given = new Set(mates.flatMap((m) => Object.keys(m.apps ?? {})));
    return on.filter((c) => all || given.has(c.id)).map((c) => ({ id: c.id, name: c.name, ...(c.account ? { stays: true } : {}) }));
  },
  out: async (ids) => (await carryOut(ids)).filter((c) => !c.account) as unknown as CarriedApp[],
  take: (list, o) => carryIn(list as unknown as Connection[], o),
  drop: carryDrop,
};
