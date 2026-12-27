import type { useConfirm } from "./ui.js";

/**
 * Which file a picture on the page is, as Delete is pressed (picture-gone.tsx). Its address may be only a name, which finds another file
 * once that one moves; so what is there now is fetched, with its full path and hash (app.ts, `stamp`), and has to be what is on screen.
 */
type Proof = { file: string; hash: string; folder?: string; copy?: true };
/** Its address without the counter a picture asked for again carries (PictureFrame). */
export const bare = (src: string) => src.replace(/&try=\d+$/, "");
const CHANGED = "has changed or moved since it was shown, so nothing was deleted. Open the chat again to see what is there now.";

interface Page {
  get(url: string): Promise<Response>;
  /** Every place this page shows it. */
  shown(src: string): unknown[];
  /** Its picture, point by point: two of one file are the same. */
  pixels(of: unknown): Promise<string>;
}

async function pixels(of: unknown): Promise<string> {
  let img = of as HTMLImageElement;
  let url = "";
  if (of instanceof Blob) {
    img = new Image();
    img.src = url = URL.createObjectURL(of);
  }
  try {
    await img.decode();
    const w = img.naturalWidth || 300;
    const h = img.naturalHeight || 150;
    const by = Math.min(1, Math.sqrt(8_000_000 / (w * h)));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(w * by));
    c.height = Math.max(1, Math.round(h * by));
    const x = c.getContext("2d", { willReadFrequently: true })!;
    x.drawImage(img, 0, 0, c.width, c.height);
    const { data } = x.getImageData(0, 0, c.width, c.height);
    // Two running sums, each point's place counted: no secure page is needed, as crypto.subtle would.
    let a = 5381;
    let b = 52711;
    for (const p of new Uint32Array(data.buffer)) {
      a = Math.imul(a, 33) ^ p;
      b = Math.imul(b, 65599) + p;
    }
    return `${w}x${h} ${a >>> 0} ${b >>> 0}`;
  } finally {
    if (url) URL.revokeObjectURL(url);
  }
}
const PAGE: Page = {
  get: (url) => fetch(url, { cache: "no-store" }),
  shown: (src) => [...document.images].filter((i) => i.complete && i.naturalWidth && bare(i.getAttribute("src") ?? "") === src),
  pixels,
};

export async function proofOf(src: string, video: boolean, page: Page = PAGE): Promise<Proof> {
  const what = video ? "video" : "picture";
  const res = await page.get(`${src}&stamp=1`);
  const file = decodeURIComponent(res.headers.get("x-friday-file") ?? "");
  const hash = res.headers.get("x-friday-hash") ?? "";
  if (!res.ok || !file || !hash) throw new Error(`That ${what} isn't there any more, so nothing was deleted.`);
  const at = decodeURIComponent(res.headers.get("x-friday-folder") ?? "");
  const proof: Proof = { file, hash, ...(at ? { folder: at } : {}), ...(res.headers.get("x-friday-copy") ? { copy: true as const } : {}) };
  if (video) {
    if (res.headers.get("x-friday-loose")) throw new Error("Friday can't tell for certain which file this video is, so nothing was deleted. Delete it in its folder.");
    return proof;
  }
  const now = await page.pixels(await res.blob()).catch(() => "");
  const shown = await Promise.all(page.shown(src).map((x) => page.pixels(x).catch(() => "?")));
  if (!now || !shown.length || shown.some((x) => x !== now)) throw new Error(`That ${what} ${CHANGED}`);
  return proof;
}

/**
 * What the question says goes: the file by its own name, and the folder it is in, never the whole path (the request itself has that,
 * and its hash). Friday's own copy of one an agent read is named by the picture it is of: that one's file stays. One a program named
 * ("tool-63b6f08b….png") is just "this picture".
 */
export function whatGoes(proof: Proof | null, name: string, what: "video" | "picture"): string {
  if (!proof) return "Deletes it from this session.";
  const base = (p: string) => p.split(/[\\/]/).pop() ?? "";
  const plain = (n: string) => (/\.[a-z0-9]{2,4}$/i.test(n) && !/[0-9a-f]{10}/i.test(n.replace(/-/g, "")) ? n : "");
  if (proof.copy) return ((n) => (n ? `Deletes Friday's copy of ${n}.` : `Deletes this ${what}.`))(plain(base(name.replace(/^Read /, ""))));
  const file = plain(base(proof.file));
  return `Deletes ${file || `this ${what}`}${proof.folder ? ` from ${proof.folder}` : ""}.`;
}

/** Asks, saying which it is (`name`: what the page calls it), then deletes that very file. `gone`: what to say, and whether there is more for the person to see to. */
export async function askDelete(src: string, what: "video" | "picture", name: string, ask: ReturnType<typeof useConfirm>[0], gone: (said: string, more: boolean) => void): Promise<void> {
  // One attached to a message has an address of its own, for good.
  const proof = src.includes("/work/file?") ? await proofOf(src, what === "video") : null;
  ask({
    title: `Delete this ${what}?`,
    body: `${whatGoes(proof, name, what)} You can't undo this. The coding tool may have sent it to its AI service already, and can still have it in its own history.`,
    action: "Delete",
    onConfirm: async () => {
      const res = await fetch(proof ? `${src}&file=${encodeURIComponent(proof.file)}&hash=${proof.hash}` : src, { method: "DELETE" });
      const r = (await res.json().catch(() => ({}))) as { error?: string; left?: string[] };
      if (!res.ok) throw new Error(r.error || `The ${what} couldn't be deleted.`);
      // The browser's own copy goes too: asked for afresh, the answer that it is gone takes its place.
      void fetch(src, { cache: "reload" }).catch(() => undefined);
      // The same picture saved elsewhere too: said where, and left for them to decide.
      gone(r.left?.length ? `Deleted. The same ${what} is also saved at ${r.left.join(", ")}` : "Deleted.", !!r.left?.length);
    },
  });
}
