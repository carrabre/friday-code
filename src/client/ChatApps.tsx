import { useEffect, useState, type ReactNode } from "react";
import { Note, SettingsRow } from "@/components/dass";
import type { ChatStatus } from "../channels/chat.js";
import { api } from "./api.js";
import { DiscordMark, TelegramMark } from "./BrandMarks.js";
import { CopyValue, H, open, usePost } from "./SettingsChannels.js";
import { Button, Input } from "./settings-kit.js";
import { SetDialog, SetRow, Status } from "./settings/kit.js";
import type { Identity } from "./storage.js";
import { MenuButton, Picker } from "./ui.js";

/**
 * Settings › Apps › Telegram and Discord: a bot of the person's own that their crew answers through (channels/chat.ts). One dialog
 * each: paste the bot's token, say the code to it, and from then who may talk to it, with Remove. A stranger's code never links,
 * and the token is never read back here.
 */

type Side = "telegram" | "discord";
type Bot = NonNullable<ChatStatus["bot"]>;

const APPS: Record<Side, { name: string; mark: ReactNode; sub: string; make: { label: string; hint: string; button: string; url: string }; token: string; link(b: Bot): { hint: string; button: string; url(code: string): string }; group: string; groupHow(b: Bot, code: string): { hint: string; say: string }; groupHint: string }> = {
  telegram: {
    name: "Telegram",
    mark: <TelegramMark size={18} />,
    sub: "Talk to your crew mates from your phone, through a bot of your own.",
    make: { label: "1. Make a bot", hint: "Send /newbot to BotFather and give it a name. It answers with a token.", button: "Open BotFather", url: "https://t.me/BotFather" },
    token: "From BotFather's message, like 123456:ABC…",
    link: (b) => ({ hint: "Open the bot and press Start, or send it this code.", button: "Open the bot", url: (code) => `https://t.me/${encodeURIComponent(b.username ?? "")}?start=${code.replace(/\W/g, "")}` }),
    group: "group",
    groupHow: (b, code) => ({ hint: "Add the bot to the group, then send this there.", say: `/link@${b.username ?? "bot"} ${code}` }),
    groupHint: "Only linked people are answered there. Start with / and a mate's name, or reply to the bot.",
  },
  discord: {
    name: "Discord",
    mark: <DiscordMark size={18} />,
    sub: "Talk to your crew mates in Discord, through a bot of your own.",
    make: { label: "1. Make a bot", hint: "Press New Application, name it, then open Bot and press Reset Token.", button: "Open Discord", url: "https://discord.com/developers/applications" },
    token: "From the Bot page, after Reset Token",
    link: (b) => ({
      hint: "Add the bot to a server you're in, then send it this code as a direct message.",
      button: "Add to a server",
      // See channels, send messages, read the history: 1024 + 2048 + 65536.
      url: () => `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(b.id)}&scope=bot&permissions=68608`,
    }),
    group: "channel",
    groupHow: (b, code) => ({ hint: `In the channel, mention the bot with this: @${b.username ?? b.name}, then the words below.`, say: `link ${code}` }),
    groupHint: "Only linked people are answered there, when they mention the bot.",
  },
};

export function ChatApps({ identity }: { identity: Identity }) {
  return (
    <>
      <ChatRow identity={identity} side="telegram" />
      <ChatRow identity={identity} side="discord" />
    </>
  );
}

function ChatRow({ identity, side }: { identity: Identity; side: Side }) {
  const app = APPS[side];
  const [status, setStatus] = useState<ChatStatus | null>(null);
  const [token, setToken] = useState("");
  const [shown, setShown] = useState(false);
  const { busy, err, post, setErr } = usePost(identity);
  const at = `/api/channels/${side}`;
  // No crew here, or a Friday without this: no row.
  const load = () =>
    api<Record<Side, ChatStatus>>(identity, at, { headers: H })
      .then((r) => setStatus(r[side]))
      .catch(() => {});
  const act = (path: string, body: Record<string, unknown> = {}) => post(at + path, body).then((r) => (r?.[side] && setStatus(r[side] as ChatStatus), !!r));
  useEffect(() => {
    void load();
  }, []);
  // Someone sends the code, or the line comes back: seen here by itself while the dialog is open or it's connecting.
  const watching = !!status?.connected && (shown || status.state === "connecting");
  useEffect(() => {
    if (!watching) return;
    const t = setInterval(() => void load(), 1500);
    return () => clearInterval(t);
  }, [watching]);
  if (!status) return null;

  const { bot, code, people, groups } = status;
  const linked = people.length > 0;
  const say = !status.connected
    ? ({ tone: "neutral", text: "Not connected" } as const)
    : status.state === "off"
      ? ({ tone: "bad", text: "Disconnected" } as const)
      : status.state === "connecting"
        ? ({ tone: "warn", text: "Connecting" } as const)
        : linked
          ? ({ tone: "ok", text: "Connected" } as const)
          : ({ tone: "warn", text: "Waiting for your code" } as const);
  const show = (on: boolean) => (setShown(on), setErr(""), on || setToken(""));
  const connect = () => void act("/connect", { token: token.trim() }).then((ok) => ok && setToken(""));

  const tokenRow = (label: string) => (
    <SettingsRow label={label} hint={app.token} htmlFor={`${side}-token`} stack onSubmit={connect}>
      <div className="flex flex-wrap items-center gap-2">
        <Input id={`${side}-token`} type="password" aria-label={`${app.name} bot token`} value={token} onChange={(e) => (setToken(e.target.value), setErr(""))} className="h-8 w-[300px] max-sm:w-full" autoComplete="off" />
        <Button size="sm" type="submit" disabled={busy || !token.trim()}>
          {busy ? "Checking…" : "Connect"}
        </Button>
      </div>
      {err && <Note ok={false}>{err}</Note>}
    </SettingsRow>
  );
  const how = bot && app.link(bot);
  const group = bot && code?.for === "group" ? app.groupHow(bot, code.code) : null;

  return (
    <>
      <SetRow label={app.name} setting={side} icon={<span className="set-brand">{app.mark}</span>} meta={bot ? `@${bot.username ?? bot.name}` : undefined}>
        <Status tone={say.tone}>{say.text}</Status>
        <Button variant="outline" size="sm" onClick={() => show(true)}>
          {status.connected ? "Manage" : "Connect"}
        </Button>
        {status.connected && <MenuButton label={`${app.name}: more`} end compact items={() => [{ label: "Disconnect", icon: "logout", danger: true, onSelect: () => void act("/disconnect") }]} />}
      </SetRow>
      <SetDialog open={shown} onOpenChange={show} title={status.connected ? app.name : `Connect ${app.name}`} sub={bot ? `Your crew answers as @${bot.username ?? bot.name}.` : app.sub}>
        {!status.connected || !bot || !how ? (
          <div className="set-card2">
            <SettingsRow label={app.make.label} hint={app.make.hint}>
              <Button size="sm" variant="secondary" onClick={() => open(app.make.url)}>
                {app.make.button}
              </Button>
            </SettingsRow>
            {tokenRow("2. Paste its token")}
          </div>
        ) : (
          <>
            {(status.error || status.state === "off") && (
              <div className="set-card2">
                <SettingsRow label="Problem" hint={status.error ?? "The connection is closed."} />
                {status.state === "off" && tokenRow("Paste a new token")}
              </div>
            )}
            <div className="set-card2">
              {code?.for === "person" ? (
                <>
                  <SettingsRow label={linked ? "Link another person" : "Link yourself"} hint={how.hint}>
                    <Button size="sm" variant="secondary" onClick={() => open(how.url(code.code))}>
                      {how.button}
                    </Button>
                  </SettingsRow>
                  <CopyValue label="Code" value={code.code} />
                  <SettingsRow label="Waiting for it" hint={<Left until={code.until} />} />
                </>
              ) : (
                !linked && (
                  <SettingsRow label="Link yourself" hint={status.spent ? "Too many wrong codes were sent, so the last one was dropped." : "The last code ran out. Nobody is linked yet."}>
                    <Button size="sm" disabled={busy} onClick={() => void act("/link", { what: "person" })}>
                      New code
                    </Button>
                  </SettingsRow>
                )
              )}
              {people.map((p) => (
                <SettingsRow key={p.id} label={p.name} hint={p.username ? `@${p.username}` : undefined}>
                  <Button variant="ghost" size="sm" aria-label={`Remove ${p.name}`} disabled={busy} onClick={() => void act("/remove", { what: "person", id: p.id })}>
                    Remove
                  </Button>
                </SettingsRow>
              ))}
              {groups.map((g) => (
                <SettingsRow key={g.id} label={g.name} hint={app.groupHint}>
                  <Button variant="ghost" size="sm" aria-label={`Remove ${g.name}`} disabled={busy} onClick={() => void act("/remove", { what: "group", id: g.id })}>
                    Remove
                  </Button>
                </SettingsRow>
              ))}
              {group && code && (
                <>
                  <SettingsRow label={`Link a ${app.group}`} hint={group.hint} />
                  <CopyValue label="Send" value={group.say} />
                  <SettingsRow label="Waiting for it" hint={<Left until={code.until} />} />
                </>
              )}
              {linked && !code && (
                <SettingsRow label="Link more" hint={status.spent ? "Too many wrong codes were sent, so the last one was dropped." : undefined}>
                  <Button size="sm" variant="secondary" disabled={busy} onClick={() => void act("/link", { what: "person" })}>
                    A person
                  </Button>
                  <Button size="sm" variant="secondary" disabled={busy} onClick={() => void act("/link", { what: "group" })}>
                    A {app.group}
                  </Button>
                </SettingsRow>
              )}
            </div>
            {status.mates.length > 1 && (
              <div className="set-card2">
                <SettingsRow label="Who answers" hint="Start a message with another mate's name to reach them.">
                  <Picker label="Who answers" className="int-pick" value={status.mate ?? ""} options={status.mates.map((m) => ({ value: m.id, label: m.name }))} disabled={busy} onChange={(mate) => void act("", { mate })} />
                </SettingsRow>
              </div>
            )}
            {err && status.state !== "off" && <Note ok={false}>{err}</Note>}
          </>
        )}
        <p className="set-dialog-foot">Works while Friday is open on this computer. The token stays here, and anyone you haven't linked gets no answer. Payments are only approved in Friday.</p>
      </SetDialog>
    </>
  );
}

/** How long a code has left, counted down. */
function Left({ until }: { until: number }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const s = Math.max(0, Math.round((until - Date.now()) / 1000));
  return <>The code works once, for {s >= 60 ? `${Math.ceil(s / 60)} more minute${s > 60 ? "s" : ""}` : `${s} more seconds`}.</>;
}
