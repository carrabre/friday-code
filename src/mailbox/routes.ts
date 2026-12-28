import type http from "node:http";
import { crossSite, json, readJson, str } from "../http-util.js";
import { viewOf } from "../runner/connections.js";
import type { Mailbox } from "./service.js";
import { sameBearer } from "./store.js";
import { callTool, instructionsOf, problemOf, toolsOf } from "./tools.js";

/**
 * /api/mailbox: the form's own routes (connect, list, disconnect), for the person at this computer, and each account's MCP endpoint,
 * which the coding tools and Friday call with that account's own bearer (local-key.ts keylessRoute). No route answers with a password.
 */
export interface MailboxRoutesDeps {
  box: Mailbox;
  identity: (req: http.IncomingMessage) => Promise<{ id: string } | null>;
  /** The person at this computer, and not a phone or a web page elsewhere. */
  ownMachine: (req: http.IncomingMessage) => boolean;
}

export async function mailboxRoutes(d: MailboxRoutesDeps, req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
  res.setHeader("Cache-Control", "no-store");
  if (!d.ownMachine(req)) return json(res, 403, { error: "Email and calendars are connected at the computer Friday runs on." });
  const mcp = /^\/api\/mailbox\/mcp\/([0-9a-f]{12})$/.exec(url.pathname);
  if (mcp) return endpoint(d.box, mcp[1]!, req, res);
  if (!(await d.identity(req))) return json(res, 401, { error: "Not signed in." });
  if (req.method !== "GET" && crossSite(req)) return json(res, 403, { error: "Not from this page." });
  if (req.headers["x-friday-via"]) return json(res, 403, { error: "Connect email and calendars on your computer." });
  try {
    if (url.pathname === "/api/mailbox" && req.method === "GET") return json(res, 200, { accounts: (await d.box.accounts()).map(d.box.view) });
    if (url.pathname === "/api/mailbox/connect" && req.method === "POST") {
      const r = await d.box.connect(await readJson(req));
      return json(res, 200, { account: r.account, server: viewOf(r.server) });
    }
    if (url.pathname === "/api/mailbox/disconnect" && req.method === "POST") {
      await d.box.disconnect(str((await readJson(req)).id, 40));
      return json(res, 200, { ok: true });
    }
  } catch (e) {
    return json(res, 400, { error: problemOf(e) });
  }
  return json(res, 404, { error: "Not found." });
}

/** One account over MCP (Streamable HTTP, an answer a request, nothing pushed). */
async function endpoint(box: Mailbox, id: string, req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  // No page calls this, whatever it holds.
  if (req.headers.origin) return json(res, 403, { error: "Not from a page." });
  const a = await box.store.get(id);
  const given = /^Bearer ([\w-]{20,200})$/.exec(req.headers.authorization ?? "")?.[1];
  if (!a || !given || !sameBearer(given, a.bearer)) return json(res, 401, { error: "That key isn't this account's." });
  if (req.method !== "POST") return json(res, 405, { error: "POST." }, { Allow: "POST" });
  const m = await readJson(req);
  if (m.id === undefined || m.id === null) return void res.writeHead(202).end();
  const answer = (result: unknown) => json(res, 200, { jsonrpc: "2.0", id: m.id, result });
  const p = (m.params && typeof m.params === "object" ? m.params : {}) as Record<string, unknown>;
  switch (m.method) {
    case "initialize":
      return answer({ protocolVersion: typeof p.protocolVersion === "string" ? p.protocolVersion.slice(0, 20) : "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: `friday-${a.kind}`, version: "1" }, instructions: instructionsOf(a) });
    case "ping":
      return answer({});
    case "tools/list":
      return answer({ tools: toolsOf(a) });
    case "tools/call":
      return answer(await callTool(box, a, String(p.name ?? ""), (p.arguments && typeof p.arguments === "object" && !Array.isArray(p.arguments) ? p.arguments : {}) as Record<string, unknown>));
    default:
      return json(res, 200, { jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "Not something this server does." } });
  }
}
