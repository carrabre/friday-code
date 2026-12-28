/**
 * Settings › Agents › Safe at work (spec 26, item 12; Arun, 2026-12-09): your own accounts only, the paths that always wait for you,
 * and the log of what went out as you. Friday's list of protected paths is fixed (repo-ways.ts DEFAULT_PROTECTED); a repo adds its
 * own in .friday/protected, and you add yours here.
 */
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { DEFAULT_PROTECTED } from "../../repo-ways.js";
import type { GithubStatus } from "../../runner/github.js";
import { Icon } from "../icons.js";
import { SetDialog, SetRow } from "../settings/kit.js";
import { eng, openEng } from "./eng-api.js";
import "./eng.css";

/** The sign-ins the person had Friday remember for its crew's browser (browser-logins.ts): which sites, as whom, and Remove. */
function SavedLogins() {
  const [list, setList] = useState<{ host: string; user: string; bad?: boolean }[] | null>(null);
  const [open, setOpen] = useState(false);
  const read = (init?: RequestInit, q = "") =>
    void fetch(`/api/browser-logins${q}`, init)
      .then(async (r) => r.ok && setList(((await r.json()) as { logins: { host: string; user: string; bad?: boolean }[] }).logins))
      .catch(() => {});
  useEffect(() => read(), []);
  return (
    <>
      <SetRow label="Saved sign-ins" setting="saved-logins" help="Sites your crew is signed in to by Friday, because you ticked Remember it. Passwords are sealed with this computer's own store and no agent ever sees one." meta={list?.length ? `${list.length} ${list.length === 1 ? "site" : "sites"}` : "None yet"}>
        {!!list?.length && (
          <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
            Manage
          </Button>
        )}
      </SetRow>
      <SetDialog open={open} onOpenChange={setOpen} title="Saved sign-ins" sub="Removing one here doesn't sign you out of the site.">
        {list?.map((l) => (
          <SetRow key={l.host} label={l.host} sub={l.bad ? `${l.user}, didn't work last time` : l.user}>
            <Button variant="outline" size="sm" aria-label={`Remove ${l.host}`} onClick={() => read({ method: "DELETE" }, `?host=${encodeURIComponent(l.host)}`)}>
              Remove
            </Button>
          </SetRow>
        ))}
        {!list?.length && <p className="eng-quiet">None left.</p>}
      </SetDialog>
    </>
  );
}

export function SafeRows() {
  const [mine, setMine] = useState<string[] | null>(null);
  const [gh, setGh] = useState<GithubStatus | null>(null);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    void eng<{ protected: string[] }>("eng.prefs", {})
      .then((p) => setMine(p.protected))
      .catch(() => setMine([]));
    void eng<GithubStatus>("github.status")
      .then(setGh)
      .catch(() => {});
  }, []);
  const save = async () => {
    setError("");
    try {
      const p = await eng<{ protected: string[] }>("eng.prefs", { protected: text.split(/\r?\n/) });
      setMine(p.protected);
      setOpen(false);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <>
      <SetRow label="Your own accounts only" setting="own-accounts" help="Each coding tool runs on its own sign-in on this computer, and GitHub as you. Friday never switches accounts or borrows another's." meta={gh?.connected && gh.login ? `GitHub as ${gh.login}` : undefined} />
      <SavedLogins />
      <SetRow label="Protected paths" setting="protected-paths" help="Migrations, infrastructure, CI and CODEOWNERS, plus the repo's .friday/protected and yours. A push Friday makes on its own that touches one waits for you." meta={mine?.length ? `${mine.length} of yours` : undefined}>
        <Button variant="outline" size="sm" onClick={() => (setText((mine ?? []).join("\n")), setOpen(true))}>
          Edit
        </Button>
      </SetRow>
      <SetRow label="What went out" setting="out-log" help="Every push, pull request, reply, review and merge Friday made as you, and what it held for you.">
        <Button variant="outline" size="sm" onClick={() => openEng("log")}>
          Open <Icon name="chevronRight" size={14} />
        </Button>
      </SetRow>
      <SetDialog open={open} onOpenChange={setOpen} title="Protected paths" sub="One pattern a line, as in .gitignore.">
        <div className="eng-dialog">
          <Textarea rows={5} className="eng-mono" value={text} placeholder={"config/prod/**\nsrc/payments/"} aria-label="Your protected paths" onChange={(e) => setText(e.target.value)} />
          <p className="eng-quiet">Always: {DEFAULT_PROTECTED.slice(0, 8).join(", ")} and more.</p>
          {error && (
            <p className="eng-note" data-bad="" role="alert">
              {error}
            </p>
          )}
          <div className="eng-reply-foot">
            <span className="eng-grow" />
            <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button size="sm" onClick={() => void save()}>
              Save
            </Button>
          </div>
        </div>
      </SetDialog>
    </>
  );
}
