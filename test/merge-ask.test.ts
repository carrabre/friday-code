// Which asks a merge answers (merge-ask.ts): only those that ask whether to merge, and nothing else.
import assert from "node:assert/strict";
import test from "node:test";
import { asksOnlyToMerge, onlyMerges } from "../src/merge-ask.js";

test("only a question that asks whether to merge is answered by the merge", () => {
  for (const q of [
    "Should I merge the PR?",
    "Shall I merge PR #12 now?",
    "Can I merge this pull request?",
    "Merge PR #12?",
    "Merge #12 into main?",
    "OK to merge PR 12?",
    "Is it okay to land the PR?",
    "Ready to merge PR #12?",
    "Do you want me to merge the pull request?",
    "Would you like me to squash and merge **PR #12** into `main`?",
    "Should I go ahead and merge PR #12?",
    "The PR is ready. Should I merge it?",
    "PR #12 is approved and green. Merge it now?",
    "The PR is open. All checks pass. Should I merge it?",
    "Should I merge https://github.com/a/b/pull/12?",
  ])
    assert.equal(asksOnlyToMerge(q), true, q);
});

test("anything more, or anything else, stays with the person", () => {
  for (const q of [
    "After you merge the PR, should I delete the staging database?",
    "The PR is ready to merge. Which database should I use for the next step?",
    "Should I also migrate the old rows?",
    "Should I merge the PR and deploy it?",
    "Should I merge the PR, then publish 2.0?",
    "Should I merge PR #12 and PR #13?",
    "Should I merge the PR or close it?",
    "Should I merge the PR? And which region should I deploy to?",
    "Should I merge the PR? A) Merge now B) Rebase first",
    "Which branch should I merge the PR into?",
    "Should I merge the PR into release-2?",
    "Should I merge main into the PR?",
    "Should I squash or rebase when I merge the PR?",
    "Should I delete the branch once PR #12 is merged?",
    "Should I merge the two config files?",
    "Should I merge the users tables?",
    "Should I merge it?",
    "Two files conflict. Should I merge it?",
    "When the PR lands, who should I tell?",
    "Can you review the PR?",
    "Should I open a pull request?",
    "Is the PR ready for review, or should I add tests first?",
    "I still have to run the migration. Should I merge the PR?",
    "Should I land the PR before the migration runs?",
    "Go on?",
    "Is the merge what broke the build?",
    "",
  ])
    assert.equal(asksOnlyToMerge(q), false, q);
});

test("a command that merges and does nothing else", () => {
  for (const c of ["gh pr merge", "gh pr merge 12 --squash", "gh pr merge --squash --delete-branch 12", "gh pr merge https://github.com/a/b/pull/12 -s -d"]) assert.equal(onlyMerges(c), true, c);
  for (const c of [
    "gh pr merge 12 && npm publish",
    "gh pr merge 12; ./deploy.sh",
    "gh pr merge 12 | tee log",
    "gh pr merge 12\nnpm publish",
    "gh pr merge 12 --repo a/other",
    "gh pr merge $(cat pr)",
    "gh pr edit 12 --title x",
    "gh pr review 12 --approve",
    "git push origin main",
    "git merge next",
    "npm publish",
  ])
    assert.equal(onlyMerges(c), false, c);
});
