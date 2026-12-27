import { useState } from "react";
import type { ConnectionView } from "../runner/connections.js";
import { MAIL_PRESETS, NO_OUTLOOK, isOutlook, providerFor, type CalendarProvider, type MailProvider } from "../mailbox/presets.js";
import { Button } from "@/components/ui/button";
import { hostApi } from "./local.js";
import { openOutside } from "./openOutside.js";
import type { Identity } from "./storage.js";
import { MenuButton, Segmented } from "./ui.js";

/**
 * Email and Calendar in the app directory (mailbox/service.ts): the accounts connected, and the form for one more. Any mailbox with an
 * app password, and any calendar by its private link, or iCloud's and Fastmail's with an app password. Checked as it is connected.
 */

const PROVIDERS: [MailProvider, string][] = [["gmail", "Gmail or Google Workspace"], ["icloud", "iCloud"], ["fastmail", "Fastmail"], ["yahoo", "Yahoo"], ["other", "Other"]];
const GOOGLE_CALENDARS = "https://calendar.google.com/calendar/r/settings";

export function MailboxSheet({ identity, kind, servers, onChanged }: { identity: Identity; kind: "email" | "calendar"; servers: ConnectionView[]; onChanged: () => Promise<ConnectionView[]> }) {
  const mine = servers.filter((s) => s.catalog === kind);
  const [adding, setAdding] = useState(!mine.length);
  /** The account whose password is being given again. */
  const [redo, setRedo] = useState<ConnectionView | null>(null);
  const done = async () => {
    await onChanged();
    setAdding(false);
    setRedo(null);
  };
  return (
    <>
      {mine.length > 0 && (
        <ul className="mdir-box mbox-list" aria-label={kind === "email" ? "Connected mailboxes" : "Connected calendars"}>
          {mine.map((s) => (
            <AccountRow key={s.id} identity={identity} server={s} onChanged={onChanged} onRedo={() => (setAdding(false), setRedo(s))} />
          ))}
        </ul>
      )}
      {redo ? (
        <Form key={redo.id} identity={identity} kind={kind} again={redo} onDone={done} onCancel={() => setRedo(null)} />
      ) : adding || !mine.length ? (
        <Form key="new" identity={identity} kind={kind} onDone={done} {...(mine.length ? { onCancel: () => setAdding(false) } : {})} />
      ) : (
        <Button variant="outline" size="sm" className="mbox-add" onClick={() => setAdding(true)}>
          Add another
        </Button>
      )}
      <p className="mdir-foot">Your coding tools get it from their next turn, a crew mate only once you give it to them. {kind === "email" ? "Nothing is sent" : "Nothing is added or changed"} without your yes. {kind === "email" ? "The password" : "What opens it"} stays on this computer.</p>
    </>
  );
}

/** One account: whose, how it is, and what can be done with it. */
function AccountRow({ identity, server, onChanged, onRedo }: { identity: Identity; server: ConnectionView; onChanged: () => Promise<ConnectionView[]>; onRedo: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [sure, setSure] = useState(false);
  const name = server.account ?? server.name;
  const st = server.status;
  const out = !!st && !st.ok;
  const run = async (path: string, body: Record<string, unknown>) => {
    setBusy(true);
    setErr("");
    try {
      await hostApi(identity, path, { method: "POST", body: JSON.stringify({ id: server.id, ...body }) });
      await onChanged();
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy(false);
  };
  return (
    <li>
      <div className="mdir-box-row">
        <span className="mbox-who" title={name}>
          {name}
        </span>
        <span className={`mdir-how ${out ? "signin" : server.enabled ? "on" : "off"}`}>
          {(out || server.enabled) && <i aria-hidden="true" />}
          {busy ? "Checking…" : out ? (st.kind === "auth" ? "Sign in again" : "Didn't answer") : server.enabled ? "Connected" : "Off"}
        </span>
        <MenuButton
          label={`More for ${name}`}
          end
          items={() => [
            { label: "Test again", icon: "refresh", onSelect: () => void run("/api/runner/connections.test", {}) },
            { label: "Connect again", icon: "pencil", onSelect: onRedo },
            { label: server.enabled ? "Turn off" : "Turn on", icon: server.enabled ? "pause" : "play", onSelect: () => void run("/api/runner/connections.update", { enabled: !server.enabled }) },
            { label: "Disconnect", icon: "x", danger: true, onSelect: () => setSure(true) },
          ]}
        />
      </div>
      {out && st.error && !sure && <p className="mdir-why mbox-why">{st.error}</p>}
      {sure && (
        <div className="mdir-confirm mbox-why" role="group" aria-label={`Disconnect ${name}?`}>
          <div className="mdir-confirm-text">
            <b>Disconnect {name}?</b>
            <span>Its password is deleted from this computer.</span>
          </div>
          <div className="mdir-confirm-acts">
            <Button variant="outline" size="sm" disabled={busy} onClick={() => setSure(false)}>
              Keep
            </Button>
            <Button variant="destructive" size="sm" disabled={busy} onClick={() => void run("/api/mailbox/disconnect", {})}>
              Disconnect
            </Button>
          </div>
        </div>
      )}
      {err && (
        <p className="mdir-state bad mbox-why" role="alert">
          {err}
        </p>
      )}
    </li>
  );
}

function Form({ identity, kind, again, onDone, onCancel }: { identity: Identity; kind: "email" | "calendar"; again?: ConnectionView; onDone: () => Promise<void>; onCancel?: () => void }) {
  const [address, setAddress] = useState(again?.account?.includes("@") ? again.account : "");
  const [password, setPassword] = useState("");
  const [picked, setPicked] = useState<MailProvider | null>(null);
  const [cal, setCal] = useState<CalendarProvider>("link");
  const [url, setUrl] = useState("");
  const [servers, setServers] = useState({ imapHost: "", imapPort: "993", smtpHost: "", smtpPort: "465" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const domain = /@[^@\s]+\.[^@\s]{2,}$/.test(address.trim());
  const outlook = kind === "email" && isOutlook(address);
  const provider = kind === "email" ? (picked ?? providerFor(address) ?? "other") : cal === "link" ? "other" : cal;
  const preset = provider === "other" ? null : MAIL_PRESETS[provider];
  const link = kind === "calendar" && cal === "link";
  const ready = link ? !!url.trim() : !!address.trim() && !!password.trim() && !outlook && (kind === "calendar" || !!preset || (!!servers.imapHost.trim() && !!servers.smtpHost.trim()));
  const connect = async () => {
    setBusy(true);
    setErr("");
    try {
      await hostApi(identity, "/api/mailbox/connect", { method: "POST", body: JSON.stringify({ kind, ...(again ? { id: again.id } : {}), ...(link ? { provider: "link", url } : { provider, address, password, ...(kind === "email" && !preset ? servers : {}) }) }) });
      setPassword("");
      await onDone();
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy(false);
  };
  const field = (k: keyof typeof servers, label: string, hint = "") => (
    <label className="mdir-field">
      <span>{label}</span>
      <input value={servers[k]} spellCheck={false} autoCapitalize="none" inputMode={k.endsWith("Port") ? "numeric" : undefined} placeholder={hint} onChange={(e) => setServers((s) => ({ ...s, [k]: e.target.value }))} />
    </label>
  );
  return (
    <form
      className="mdir-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready && !busy) void connect();
      }}
    >
      {kind === "calendar" && <Segmented<CalendarProvider> className="mbox-seg" value={cal} options={[["link", "Private link"], ["icloud", "iCloud"], ["fastmail", "Fastmail"]]} onChange={(v) => (setCal(v), setErr(""))} />}
      {link ? (
        <>
          <label className="mdir-field">
            <span>Private address</span>
            <input type="password" value={url} autoComplete="off" spellCheck={false} placeholder="https://…/basic.ics" onChange={(e) => setUrl(e.target.value)} />
          </label>
          <p className="mdir-note">
            In{" "}
            <button type="button" className="link-btn" onClick={() => void openOutside(GOOGLE_CALENDARS)}>
              Google Calendar's settings
            </button>
            , pick your calendar and copy "Secret address in iCal format". A link can be read, not added to.
          </p>
        </>
      ) : (
        <>
          <label className="mdir-field">
            <span>{kind === "email" ? "Email address" : cal === "icloud" ? "Apple Account email" : "Fastmail address"}</span>
            <input type="email" value={address} autoComplete="off" spellCheck={false} placeholder="you@example.com" onChange={(e) => setAddress(e.target.value)} />
          </label>
          {outlook ? (
            <p className="mdir-why" role="status">
              {NO_OUTLOOK}
            </p>
          ) : (
            <>
              {kind === "email" && domain && (
                <div className="mdir-field">
                  <span>Provider</span>
                  <MenuButton label="Provider" className="menu-pill mbox-pill" text={PROVIDERS.find(([p]) => p === provider)![1]} items={() => PROVIDERS.map(([p, label]) => ({ label, checked: p === provider, onSelect: () => setPicked(p) }))} />
                </div>
              )}
              <label className="mdir-field">
                <span>App password</span>
                <input type="password" value={password} autoComplete="off" onChange={(e) => setPassword(e.target.value)} />
              </label>
              {preset ? (
                <p className="mdir-note">
                  Not your usual password.{" "}
                  <button type="button" className="link-btn" onClick={() => void openOutside(preset.passwordAt)}>
                    Make one at {preset.name === "Gmail" ? "Google" : preset.name === "iCloud" ? "Apple" : preset.name}
                  </button>
                  . {preset.hint}
                </p>
              ) : (
                <>
                  {domain && (
                    <div className="mbox-servers">
                      {field("imapHost", "IMAP server", "imap.example.com")}
                      {field("imapPort", "Port")}
                      {field("smtpHost", "SMTP server", "smtp.example.com")}
                      {field("smtpPort", "Port")}
                    </div>
                  )}
                  <p className="mdir-note">Not Outlook or Hotmail: Microsoft no longer takes app passwords for mail.</p>
                </>
              )}
            </>
          )}
        </>
      )}
      {err && (
        <p className="mdir-state bad" role="alert">
          {err}
        </p>
      )}
      <span className="mdir-manage-acts">
        <Button type="submit" size="sm" disabled={busy || !ready}>
          {busy ? "Checking…" : again ? "Connect again" : "Connect"}
        </Button>
        {onCancel && (
          <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
        )}
      </span>
    </form>
  );
}
