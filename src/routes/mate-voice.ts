import type http from "node:http";
import { json, readJson } from "../http-util.js";
import type { TeammateStore } from "../teammates.js";

/**
 * "Read answers aloud" on a mate (client/read-aloud.ts), off unless the person turns it on:
 *
 *   POST /api/teammates/:id/read-aloud  { on }
 *
 * Returns whether it answered.
 */
export async function mateVoiceRoutes(teammates: Pick<TeammateStore, "update">, req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<boolean> {
  const id = /^\/api\/teammates\/([\w-]{4,40})\/read-aloud$/.exec(url.pathname)?.[1];
  if (!id) return false;
  if (req.method !== "POST") return (json(res, 405, { error: "Not allowed" }), true);
  const on = ((await readJson(req)) as { on?: unknown }).on;
  if (typeof on !== "boolean") return (json(res, 400, { error: "on is true or false." }), true);
  const next = await teammates.update(id, (cur) => ({ ...cur, readAloud: on || undefined }));
  json(res, next ? 200 : 404, next ? { readAloud: !!next.readAloud } : { error: "That teammate isn't in your crew any more." });
  return true;
}
