// A commit named in the chat, pressed (AnswerParts AskChip; Arun, 2026-12-10: "everything needs to be dynamic in the coding
// sessions"): what it changed, read from the agent's folder (the runner's `show`, as the Git panel's history reads it).
import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { DiffFile } from "../types.js";
import { DiffView } from "./DiffView.js";
import { readRepo } from "./git-flow.js";
import { patchLines } from "./patchLines.js";

/** A commit as the runner answers it: `rest`, the files past the 80 it sends; `dir`, the other folder it was found in; `missing`, in none. */
export interface CommitRead {
  files: DiffFile[];
  rest?: { files: number; add: number; del: number };
  dir?: string;
  missing?: boolean;
}
const count = (n: number) => `${n.toLocaleString()} file${n === 1 ? "" : "s"}`;

/** The line under the commit's name. */
export function commitLine(got: CommitRead | "reading" | { failed: string }): string {
  if (got === "reading") return "Reading what it changed…";
  if ("failed" in got) return "Couldn't read this commit.";
  if (got.missing) return "This commit isn't in any folder this agent works in.";
  if (!got.files.length) return "No file changes in this commit.";
  const past = got.rest?.files ?? 0;
  const where = got.dir ? ` in ${got.dir.split(/[\\/]/).filter(Boolean).pop()}` : "";
  return `${count(got.files.length + past)} changed${where}${past ? `, the first ${got.files.length} shown` : ""}`;
}

/** What the card says of a file beside its name: what happened to it, and that its diff stops early when it does. */
export const fileStatus = (f: Pick<DiffFile, "status" | "truncated">) => (f.truncated ? `${f.status} · cut short` : f.status);

export function CommitPeek({ sid, invite, lane, commit, onClose }: { sid: string; invite: string; lane: string; commit: string; onClose: () => void }) {
  const [got, setGot] = useState<CommitRead | "reading" | { failed: string }>("reading");
  const [again, setAgain] = useState(0);
  useEffect(() => {
    let stale = false;
    setGot("reading");
    let why = "";
    // No folder named: the runner looks in the agent's own and then the others it works in (runner.ts showAnywhere).
    void readRepo<CommitRead>({ sid, invite, lane, dir: "" }, "show", `&ref=${encodeURIComponent(commit)}`, (e) => (why = e)).then((r) => !stale && setGot(r?.files ? r : { failed: why }));
    return () => void (stale = true);
  }, [sid, invite, lane, commit, again]);
  const read = got !== "reading" && "files" in got ? got : null;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="commit-peek">
        <DialogHeader>
          <DialogTitle>Commit {commit.slice(0, 9)}</DialogTitle>
          <DialogDescription>{commitLine(got)}</DialogDescription>
        </DialogHeader>
        {got !== "reading" && "failed" in got && (
          <p className="commit-peek-more muted small" role="alert">
            {got.failed && `${got.failed} `}
            <button type="button" className="link-btn" onClick={() => setAgain((n) => n + 1)}>
              Try again
            </button>
          </p>
        )}
        {!!read?.files.length && (
          <div className="commit-peek-files">
            {read.files.map((f) => (
              <DiffView key={f.path} path={f.path} status={fileStatus(f)} total={f} lines={patchLines(f.patch)} defaultOpen={read.files.length <= 3} maxHeight={320} />
            ))}
            {!!read.rest?.files && (
              <p className="commit-peek-more muted small">
                {read.rest.files.toLocaleString()} more file{read.rest.files === 1 ? "" : "s"} not shown, +{read.rest.add.toLocaleString()} −{read.rest.del.toLocaleString()}
              </p>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
