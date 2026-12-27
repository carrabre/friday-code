import { useEffect, useState, type ReactNode } from "react";
import type { PictureTarget } from "./picture-actions.js";
import { useConfirm, type MenuItem } from "./ui.js";

/**
 * Delete one picture from the chat, and its file (src/picture-delete.ts): asked first, then gone wherever this page shows it. Only a
 * picture the session serves: one attached to a message, or one on the agent's computer.
 */
const OURS = /^\/api\/sessions\/[\w-]+\/(work\/file|files\/[\w-]+)\?/;
const GONE = "friday:picture-gone";
/** Its address without the counter a picture asked for again carries (PictureFrame). */
const bare = (src: string) => src.replace(/&try=\d+$/, "");

/** `item`: the row for its menu; `ui`: the question, drawn beside it. */
export function useDeletePicture(t: PictureTarget, note: (text: string) => void, done?: () => void): { item: MenuItem; ui: ReactNode } {
  const [ask, ui] = useConfirm();
  if (!OURS.test(t.src)) return { item: null, ui: null };
  const what = t.video ? "video" : "picture";
  const src = bare(t.src);
  return {
    item: {
      label: `Delete ${what}…`,
      icon: "trash",
      danger: true,
      // Which file it is comes first, and the rest with it, loaded when asked for (picture-same.ts).
      onSelect: () => void import("./picture-same.js").then((m) => m.askDelete(src, what, t.name, ask, (said, more) => (dispatchEvent(new CustomEvent(GONE, { detail: { src, said } })), note(said), more || done?.()))).catch((e: Error) => note(e.message)),
    },
    ui,
  };
}

/** One that didn't load: every place this page shows it told when it was deleted (deleted-pictures.ts); else `not`, at once for one the session doesn't serve. */
export function askDeleted(src: string, not: () => void): void {
  if (!OURS.test(src)) return not();
  fetch(bare(src), { cache: "no-store", headers: { Range: "bytes=0-0" } }).then(
    (r) => (r.status === 410 ? void dispatchEvent(new CustomEvent(GONE, { detail: { src: bare(src), said: "Deleted." } })) : not()),
    not,
  );
}

/** What came of deleting this picture, now on this page or before it was opened (askDeleted). */
export function usePictureGone(src: string): string | null {
  const [gone, setGone] = useState<{ src: string; said: string } | null>(null);
  useEffect(() => {
    const on = (e: Event) => (e as CustomEvent<{ src: string; said: string }>).detail.src === bare(src) && setGone((e as CustomEvent<{ src: string; said: string }>).detail);
    addEventListener(GONE, on);
    return () => removeEventListener(GONE, on);
  }, [src]);
  return gone?.src === bare(src) ? gone.said : null;
}
