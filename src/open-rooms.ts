import type { Room } from "./teammates.js";

/**
 * The rooms there are to open, for every page and the phone alike (Joseph, 2026-12-25: "rooms appear on the phone that are not on
 * the desktop, with model and instructions missing"). One whose session was deleted is taken off the crew's list, so it stops
 * counting too; one whose history can't be found is only left out, since it may come back with its archive.
 */
export async function openRooms(rooms: Room[], at: { buried: (sid: string) => Promise<boolean>; exists: (sid: string) => Promise<boolean>; drop: (r: Room) => Promise<void> }): Promise<Room[]> {
  const kept = await Promise.all(
    rooms.map(async (r) => {
      // A read that fails says nothing about the room: it stays.
      if (await at.buried(r.sid).catch(() => false)) return (await at.drop(r).catch(() => {}), null);
      return (await at.exists(r.sid).catch(() => true)) ? r : null;
    }),
  );
  return kept.filter((r): r is Room => !!r);
}

/**
 * The rooms as an asker is given them. A crew mate's threads are kept as rooms of one (Room.thread), and the desktop lists them on
 * the crew mate's own page. A phone app from before 2026-12-25 can't tell them apart and listed each as a room, so it gets none;
 * one that can says so (`threads=1`).
 */
export const roomsFor = <R extends { thread?: string }>(rooms: R[], phone: boolean, knowsThreads: boolean): R[] => (phone && !knowsThreads ? rooms.filter((r) => !r.thread) : rooms);
