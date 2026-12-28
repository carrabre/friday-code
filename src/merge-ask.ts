/**
 * Whether an ask is only about merging this pull request, so that it is answered by the merge itself (outdated-asks.ts). Read
 * strictly: the whole of it has to fit, so one with anything more in it ("After you merge the PR, should I delete the staging
 * database?") is not one of these and stays with the person. One missed is dismissed in a press; one taken off wrongly leaves its
 * agent waiting for an answer nobody knows it needs.
 */

const PR = String.raw`(?:(?:the|this|my|our|your) )?(?:(?:pr|pull request)(?: ?#?\d+)?|#\d+|https?:\/\/\S+\/(?:pull|merge_requests)\/\d+)`;
const LEAD = String.raw`(?:(?:should|shall|can|may|could) (?:i|we)|(?:do|would) you (?:want|like) me to|want me to|(?:is it )?(?:ok|okay|all right|fine|good|safe) to|(?:are you |is it )?ready to)`;
const WHETHER = new RegExp(String.raw`^(?:(?:ok|okay|so|now),? )?(?:${LEAD} )?(?:(?:now|just) )?(?:go ahead and )?(?:squash and )?(?:merge|land) (${PR}|it|this)(?: (?:in|now|(?:in)?to (?:main|master)))*\?$`, "i");
/** How the pull request stands, said ahead of the question. */
const STANDS = new RegExp(String.raw`^(?:${PR} (?:is|looks) (?:now )?(?:ready|open|up|green|approved|good|ready to merge|approved and green|green and approved)|(?:all )?(?:the )?(?:checks|tests) (?:are |all |have )?(?:pass|passed|passing|green))[.!]$`, "i");
const NAMES_PR = new RegExp(PR, "i");

export function asksOnlyToMerge(text: string): boolean {
  const said = text.replace(/[*_`]/g, "").replace(/\s+/g, " ").trim();
  const parts = said.split(/(?<=[.!?]) /);
  const asked = WHETHER.exec(parts.pop() ?? "");
  return !!asked && parts.every((p) => STANDS.test(p)) && (NAMES_PR.test(asked[1]!) || parts.some((p) => NAMES_PR.test(p)));
}

const MERGE_COMMAND = /^\s*gh\s+pr\s+merge(?:\s+(?:#?\d+|https?:\/\/[^\s;&|<>$()"'`]+\/pull\/\d+|--(?:squash|merge|rebase|auto|admin|delete-branch)|-[smrd]))*\s*$/;
/** The same for a command to run: `gh pr merge` alone, and nothing run after it. */
export const onlyMerges = (command: string): boolean => MERGE_COMMAND.test(command);

/** The pull requests named by number. */
export const prNumbers = (text: string): string[] => [...text.matchAll(/(?:#|\/pull\/|\/merge_requests\/|\b(?:pr|pull request)\s+(?:merge\s+)?(?:-\S+\s+)*)(\d+)\b/gi)].map((m) => m[1]!);

/** Something still to come once it is merged, in what the agent was asked or in its own words. */
const MORE = /\b(?:then|after|afterwards|once|when|whenever|next|until|before|also|later|finally|deploy\w*|releas\w*|publish\w*|announc\w*|roll ?out|migrat\w*|notify|tell|email|post|close|delete|remove|clean|update|start|continue|carry on|let me know|report)\b/i;
export const saysMore = (text: string): boolean => MORE.test(text);
