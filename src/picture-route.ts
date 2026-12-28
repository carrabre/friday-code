import { readFile, realpath, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import type http from "node:http";
import path from "node:path";
import { json } from "./http-util.js";
import { deletePicture, fileHash } from "./picture-delete.js";
import { inside, shotsDir, shownFile, workPath, workType } from "./work-files.js";

/**
 * Deleting a picture from the chat, in two requests to its own address (app.ts work route). The address may be only a name, looked up
 * among the session's folders each time, so Delete first asks which file it is, and then deletes that file and no other.
 */

/**
 * Where a file is, for the person asked about it: the folders to it in the session's own, or the one it is in outside them; none said
 * when a program named it. `copy`: Friday's own copy of a picture a step gave back.
 */
export async function placeOf(file: string, roots: readonly string[]): Promise<{ folder: string; copy: boolean }> {
  const shots = await realpath(shotsDir()).catch(() => shotsDir());
  if (inside(shots, file)) return { folder: "", copy: true };
  for (const r of roots) {
    const base = await realpath(r).catch(() => null);
    if (base && inside(base, file)) return { folder: path.relative(base, path.dirname(file)).split(path.sep).join("/"), copy: false };
  }
  const dir = path.basename(path.dirname(file));
  return { folder: /^\p{L}[\p{L} '&_.-]*$/u.test(dir) ? dir : "", copy: false };
}

/** Which file this is: its bytes, with its full path and their hash. A video's path and hash only. */
export async function serveStamped(res: http.ServerResponse, file: string, roots: string[], byName: string): Promise<void> {
  const type = workType(file);
  const video = type.startsWith("video/");
  let hash: string;
  let body = Buffer.alloc(0) as Buffer;
  try {
    if (video) hash = await fileHash(file);
    else hash = createHash("sha256").update((body = await readFile(file))).digest("hex");
  } catch {
    return json(res, 404, { error: "That file isn't there any more." });
  }
  // Found only as the newest of its name further in (work-files.ts findWork).
  let loose = !!byName;
  for (const r of byName ? roots : []) if ((await workPath(r, byName)) === file) loose = false;
  const { folder, copy } = await placeOf(file, roots);
  res.writeHead(200, { "Content-Type": type, "Content-Length": body.length, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'", "X-Friday-File": encodeURIComponent(file), "X-Friday-Hash": hash, ...(loose ? { "X-Friday-Loose": "1" } : {}), ...(folder ? { "X-Friday-Folder": encodeURIComponent(folder) } : {}), ...(copy ? { "X-Friday-Copy": "1" } : {}) });
  res.end(body);
}

/** Deletes `file`, one this session shows, while it still holds what was shown. `found`: what the address finds now. */
export async function deleteShown(res: http.ServerResponse, d: { file: string; hash: string; found: string | null; roots: string[]; bodies: string[]; named: (p: string) => boolean | Promise<boolean>; /** Told what went, by full path (deleted-pictures.ts). */ gone: (files: string[]) => Promise<void> }): Promise<void> {
  if (d.file && !/^(image|video)\//.test(workType(d.file))) return json(res, 400, { error: "Only a picture or video can be deleted here." });
  const no = () => json(res, 409, { error: "That picture has changed or moved since it was shown, so nothing was deleted. Open the chat again to see what is there now." });
  if (!d.file || !/^[0-9a-f]{64}$/.test(d.hash)) return no();
  // Its full path with no link on the way, as it was given: not a link put there since.
  if (d.file !== d.found && (await shownFile(d.file, d.roots, d.named)) !== d.file) return no();
  if (!(await stat(d.file).catch(() => null))?.isFile()) return no();
  const r = await deletePicture(d.file, d.hash, d.bodies, d.roots).catch(() => undefined);
  if (r === undefined) return json(res, 500, { error: "It couldn't be deleted." });
  if (!r) return no();
  await d.gone(r.gone).catch((e) => console.error("[pictures]", e));
  return json(res, 200, { ok: true, left: r.left });
}
