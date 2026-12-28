import type http from "node:http";
import path from "node:path";
import type { FileStore } from "../files.js";
import { json, readJson, str } from "../http-util.js";
import type { Room, TeammateStore, TeammateView } from "../teammates.js";
import type { ChannelBridge } from "./bridge.js";
import { ChatAgent, type ChatDeps, type ChatMate, type ChatSide } from "./chat.js";
import type { ChannelsConfig } from "./config.js";
import { Discord } from "./discord.js";
import { Telegram } from "./telegram.js";
import { vaultFromEnv } from "../token-vault.js";

/** Telegram and Discord mounted beside Slack and Linear: made, started, and their part of Settings › Apps answered. */
export interface ChatApps {
  telegram: ChatAgent;
  discord: ChatAgent;
  /** True when the request was one of these apps' and is answered. A change is taken from Friday's own page only. */
  http(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<boolean>;
  stop(): void;
}

export function chatApps(o: {
  config: ChannelsConfig;
  bridge: ChannelBridge;
  store: ChatDeps["store"];
  /** This Friday's own secret, kept in its home: what the bots' tokens are sealed under. */
  secret: string;
  files: FileStore;
  teammates: TeammateStore | null;
  views(sid: string): Promise<TeammateView[]>;
  away?: ChatDeps["away"];
}): ChatApps | null {
  const { teammates } = o;
  // Only a computer with a crew on it has anyone to talk to.
  if (!teammates) return null;
  const mate = (t: { id: string; name: string }, lane: string): ChatMate => ({ id: t.id, name: t.name, lane });
  const deps: ChatDeps = {
    config: o.config,
    bridge: o.bridge,
    ...(o.away ? { away: o.away } : {}),
    store: o.store,
    vault: vaultFromEnv(process.env, o.secret),
    file: (side) => path.join(path.dirname(o.config.file), `${side}-chat.json`),
    crew: async () => {
      const sid = await teammates.team();
      return sid ? { sid, mates: (await teammates.list()).map((t) => mate(t, t.lane)) } : null;
    },
    mateAt: async (sid, lane) => {
      const list = await teammates.list();
      if (sid === (await teammates.team())) return ((t) => (t ? mate(t, lane) : null))(list.find((t) => t.lane === lane));
      const room = (await teammates.rooms()).find((r: Room) => r.sid === sid);
      const t = list.find((x) => room?.lanes[x.id] === lane);
      return t ? mate(t, lane) : null;
    },
    waits: async (m) => {
      if (await teammates.paused()) return `Your crew is paused. ${m.name} starts on this once you resume it in Friday.`;
      const sid = await teammates.team();
      const v = sid ? (await o.views(sid)).find((x) => x.id === m.id) : undefined;
      if (v?.problem) return `${m.name} can't start yet. ${v.problem}`;
      if (v?.hold) return `${m.name} is off until ${v.hold.until ? new Date(v.hold.until).toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" }) : "you change its budget or hours"}, and gets to this then.`;
      return "";
    },
    keepFile: async (sid, f) => ((x) => ({ id: x.id, name: x.name, type: x.type, size: x.size }))(await o.files.save(sid, { ...f, uploadedBy: "local" })),
  };
  const sides = { telegram: new ChatAgent("telegram", new Telegram(), deps), discord: new ChatAgent("discord", new Discord(), deps) };
  for (const a of Object.values(sides)) (o.bridge.add(a), a.start());
  return {
    ...sides,
    async http(req, res, url) {
      const [, side, act] = /^\/api\/channels\/(telegram|discord)(?:\/(connect|disconnect|link|remove))?$/.exec(url.pathname) ?? [];
      if (!side) return false;
      const a = sides[side as ChatSide];
      const post = req.method === "POST";
      if (!post && (req.method !== "GET" || act)) return (json(res, 404, { error: "Not found." }), true);
      if (post && req.headers.origin === undefined && req.headers["x-friday-local"] !== "1") return (json(res, 403, { error: "From Friday's own page only." }), true);
      try {
        if (post) {
          const body = await readJson(req);
          const what = body.what === "group" ? "group" : "person";
          if (act === "connect") await a.connect(str(body.token, 300));
          else if (act === "disconnect") await a.disconnect();
          else if (act === "link") a.link(what);
          else if (act === "remove") await a.remove(what, str(body.id, 80));
          else await a.setMate(str(body.mate, 80));
        }
        json(res, 200, { [side]: await a.status() });
      } catch (e) {
        json(res, 400, { error: (e as Error).message });
      }
      return true;
    },
    stop: () => Object.values(sides).forEach((a) => a.stop()),
  };
}
