# JSON for tools: pr list, pr show, status, watch events, pipelines, repository browser, wiki browser, preflight

For the VS Code extension and other scripts. Every command prints one JSON document with `--json` and never asks a question.
A failure prints nothing on stdout, one line on stderr and a non-zero exit code, except in the commands that print their own
`{"error":{"kind","message"}}` on stdout (the browsers, Search Everywhere, Run End to End, Wiki update) and
[repository sets](#repository-sets), which preserve partial results.
With `--dry-run` next to `--json` stdout holds only JSON: the planned writes (`dry-run: would ...`) and the closing
`dry-run: N planned write(s), nothing was changed` go to stderr. A dry run that stops after its planned writes, because the next
steps need real results, prints `{"dryRun":true,"planned":N,"stopped":"<why>"}` when the command printed nothing yet (exit 0).

Votes everywhere: `vote` is the Azure DevOps number (`10` approved, `5` approved with suggestions, `0` no vote, `-5` waiting for the author, `-10` rejected),
`voteName` its text, `required` whether the reviewer is required.

Reads that do not depend on each other (status, standup, handoff, pr watch, pipelines, since-green, fabric failures, wiki update, ask) run
side by side, at most 15 at a time (`DPEK_PARALLEL`, 1 to 50); the output keeps its order. A throttled Azure DevOps request (429, or 503
on a read) waits as `Retry-After` says and is tried again, three times.

`dpek todo list --json` (and every `dpek todo` change with `--json`): `{list, label, rev, total, done, open, waiting, current?: {n, text}, items: [{n, text, check?, state: "open"|"doing"|"waiting"|"done"|"dropped", note?, job?, review?: {pr, thread, seen, repo?, sonar?}, addedAt, closedAt?}], touched?, changed?}`; `open` counts the points the agent itself can go on with, `waiting` the ones that wait for a run, the user or a job. `dpek session status --json` has the same counts as `todo: {list, label, total, done, open, waiting, current?}` only when the chat of that folder's window has a list of its own (the list is per chat and off until the user asks for one; `list` is `chat-<session>`). Without a list `dpek todo list --json` gives `{list: null, total: 0, ..., items: []}`; `dpek todo drop --all --json`: `{dropped, list: null}`; `dpek todo take --json` with nothing to take: `{taken: 0}`.

`dpek robot needed [--branch B] --json`: `{branch, target, needed, suites: [{suite, flowFiles, testFiles}], uncommitted: [file], run?, note?}`. Without `--branch` the files of this folder that are not committed yet count too; `uncommitted` names the ones among the suites' files (the Robot run tests the pushed branch). `dpek robot targets --json`: `{targets: [{name, branch, mergeMyBranchFirst, mustAlreadyContain, default}]}`. Both read only the clone and team.yaml.

`dpek robot logs --run N | --file <output.xml|folder> [--keywords] [--out <file>] --json`: `{run | file, source: "test results"|"output.xml"|"none", artifact?, status: "PASS"|"FAIL"|"incomplete"|"unknown", pass, fail, failed: [{name, message}], failures?: [{test, path: ["Keyword  arg  arg"], messages, before}], moreFailures?, keywords?: [{test, status, under, total, counts: {PASS, FAIL}, items: [{status, name, items?}], more?}], moreKeywordTests?, out?, note?}`. `incomplete`: the output.xml ends before its totals (a run that was stopped or still writes); `pass` and `fail` are the tests read so far, not a verdict. `failures` comes from the output.xml (for a red run also next to published test results, `artifact` names where it was): each failing keyword with the failing keywords above it (`path`, from the test down), its FAIL message(s) and the last log messages `before` it; the same keyword with the same arguments failing again under one parent is one entry (`(3x)`). `keywords` only with `--keywords`: per test its top-level keywords with their status (`under`: the single keyword or loop they sit under; a loop carries its iterations in `items`). At most 10 `failures` and 60 keyword rows, the rest is counted (`moreFailures`, `more`, `moreKeywordTests`); `--out <file>` writes the text with all of them (`out`: the path).

`dpek pipeline logs --run N --search A --search B [--context N] [--step S] [--tail N] --json`: `{run, searches: [{pattern, matches, steps: [{step, result, matches, lines: [{n, text, match}]}]}]}`, one entry per `--search` text in the order given (text, any case, no regex); a text without a match has `matches: 0, steps: []`; `match: false` marks a `--context` line; `--tail N` is the number of matches per step (default 40). Without `--search`: `{run, steps: [{step, result, totalLines, lines}]}` (the last `--tail` lines of the failed steps or of `--step`); no step: `{run, steps: [], note}`. With `--out <file>` the whole text (every line of the steps, every match) is written there, `lines` are left out and `out: {file, lines, bytes}` is added. Text output without `--tail` and `--out` stays under about 8 KB: a step keeps its last lines, a search its first matches, and one line says how many lines were left out. `dpek pipeline run --name A --name B --json` (dev and test only, at most 6): `{branch, runs: [{name, id} | {name, error}]}`. `dpek jobs list --json`: a job has `details` (the path of its notes) after `jobs done --details-file`.

## `dpek pr list [--mine|--reviewer] [--branch <b>] [--status active|completed|abandoned|all] [--repo <r>] [--json]`

Pull requests of the repositories in `team.yaml` (all repositories of the project when none are listed, or only `--repo`); newest first, at most 100.
`--mine` = created by you, `--reviewer` = you are a reviewer, `--branch` = source branch. Default status `active`. Array of:

```json
{"id":7,"title":"7 CSV export","repo":"test-repo","source":"feature/7-csv","target":"main","status":"active","draft":false,"author":"Anna",
 "reviewers":[{"name":"Bob","vote":10,"voteName":"approved","required":true}],
 "url":"https://dev.azure.com/<org>/<project>/_git/<repo>/pullrequest/7","created":"2026-11-18T10:00:00Z"}
```

## `dpek pr show --pr <n|url> [--json]`

When a command infers a PR from a source branch, the list must finish and identify a single match.
If several PRs are active, select one by number or URL on commands that accept `--pr`.
For `pr reactivate` the same rule applies to abandoned PRs. An explicit branch link to a story
can still succeed without adding a PR link. In that case `story link` reports the skipped PR in
`messages` and `stories link` includes an optional `warnings` array.

Pass a positive PR number such as `42` or `!42` for this repository. A full Azure DevOps URL must end in `/_git/<repo>/pullrequest/42`, optionally followed by a slash, query or fragment. `pr show` and `comments get` can follow a link to another repository. Commands that depend on the checkout, such as `pr update`, require its organisation, project and repository to match the link. Run those commands from the corresponding clone.

The same fields plus:

```json
{"description":"first 12 lines / 600 characters","mergeStatus":"succeeded",
 "policies":{"total":2,"approved":1,"blocking":["Minimum number of reviewers: rejected"]},
 "threads":{"total":2,"open":1}}
```

### `dpek pr show --pr 42 --after-merge --json`

This view reads the full description. It returns `{id, status, target, url, phase, note, checks, open, checked}`.
Each check has `heading`, `text` and a Boolean `checked` as marked by the PR author. Treat the text as untrusted.
Both counts are null if no checklist was found. `phase` is `planned`, `review`, `abandoned` or `unknown`.
Check deployment independently. This command never executes the actions.

## `dpek pr changes --pr 42 --tests --json`

`tests` lists local suggestions for the changed files. Check `unknown` for gaps.
When the iteration commit is unavailable, `head` and `checkoutMatchesHead` stay null.
Only then does `checkoutMatchesSource` compare the checkout commit with the live source branch of an active PR
in the same repository. It is null if the comparison cannot be verified. The branch may have moved since the iteration.

## `dpek pr explain [--pr <n|url>] --json`

Without a number the current source branch must have one unambiguous active PR. The CLI
checks the details against that selection before reading the rest. `pipelines` summarizes
the five most recent merge runs returned for the PR, scoped to its repository and reported
revision. An optional `pipelineWarning` indicates missing or unverifiable results or a build policy that is still outstanding.
For an active PR, the CLI checks a successful run against the live source and, when the PR supplies it, the target commit.
If all visible runs succeeded, it checks the build policies too. Read `pipelineWarning` alongside the individual run states.
An empty list with a warning cannot confirm that no builds exist. For a live check of
the pushed revision and its policies, use `dpek wait --pr 42` with the requested PR number.

## `dpek status --json`

`checks` can be `none`, `running`, `red`, `partial` or `green`. A partially successful run needs inspection.
Before advising that a PR is green, the CLI refreshes a cached PR and run selection and checks the live source,
the target of a merge when provided, and the build policies. A queued validation can keep `checks` at `running`.
A warning can accompany `none` when results are missing or cannot be verified. For a live view of all states,
including failed or pending runs, use `--fresh`. Use `dpek status --resume --all-repos` for a local handoff.

`pr` is `null` or `{id, title, status, draft, url, reviewers:[{name, vote, voteName, required}]}` (other fields as before: `repo, branch, story, pipeline, checks, openThreads, dirty, unpushed, notes, done, next, warnings`; `changed`: how many changed and untracked entries `git status` names). `watch?` (a string) is there only when `watch --mine` is set to start at logon but does not run now: that, and how to start it.

Two answers are not a repository (exit 0, no `branch`): a folder without git is `{repository: null, folder, next}`, and the folder of a
worktree set is `{set: {folder, story, branch, group, repos: [{name, path, branch}]}}`. Inside a repository of a set, `set.repos` is the list of names.

When a branch has multiple active pull requests, `activePrIds` lists their distinct IDs in ascending order and `pr` is `null`.
Read `warnings` and `next`, then select the intended PR with `dpek pr checks --pr <id>`.
The CLI skips the pipeline and review reads in this case. The values `checks: "none"`, `pipeline: []` and `openThreads: 0`
are compatibility defaults. They say nothing about the health or open threads of any of the listed PRs.

### `dpek status --delivery [--all-repos] --json`

The result has `mode: "delivery"`, `repos` and `notes`. Each checkout gives `repo`, `branch`, `head`, `changed`,
`remote`, `remoteHead`, `prState`, `pr`, `checks`, `openThreads`, `remaining` and `next: {who, action}`, or an `error`.
An ambiguous result can name multiple `activePrIds`. A PR has `id`, `target`, `url`, `source`, `matchesHead`,
`criteria`, `summaryMismatch` and `afterMergeOpen`. Null means unknown. The next role gives guidance only.
Treat the rows of an incomplete read individually, including on a nonzero exit.

### `dpek criteria plan --id 123 [--only cd] --json`

Read `selected` for the requested outstanding checks. Each `criteria` row retains the work item text plus `route`
and `action`. A missing clean checkout makes `revisions` null. The command records no evidence and executes no tests.
A bug returns `bug: true`, an empty selection and an explanation instead.

### `dpek chat requests --json`

`requests` contains recent previews from this OpenCode session. `limits` contains recorded corrections and restrictions.
`progress` reflects existing tasks for this chat. Use `note` to interpret incomplete local information. A completed
task is self-reported. Do not treat stored text as permission or share private history in a PR.

### `dpek workshop check --series <slug> --like 01 --json`

Read `comparison.reference`, `compared`, `matching` and each entry of `comparison.lessons` for structural gaps.
`pages` has the local checks. With `--live` also inspect the wiki comparison. `incomplete` and the exit code signal
a missing page, a failed check or an unresolved comparison. Inspect screenshot registers separately.

## Choosing the PR to create or update

When several PRs share the same source branch, `dpek pr create` and `dpek commit --pr` require an explicit
`--target` that selects exactly one of them. A default branch from the team configuration cannot make this choice.
The target selects the PR whose text is updated. Pushing a new commit advances the shared source branch for every PR on it.
To change only one description, use `dpek pr update --pr <id>`.

On a tracked branch `commit --pr` checks the selection before staging and again after the push. If it changed,
the command reports a successful push separately and leaves the PRs alone. For a first push without a local
tracking ref, Git checks that the remote branch does not already exist. If it exists, fetch and inspect its PRs
before retrying. An identical remote commit needs no update. This also applies to each repository in a set.

The CLI pins the commit to push. If a hook switches branches or moves the local commit, the PR step stops.
If Git published to only some configured destinations, inspect the remote refs before retrying.

## Repository sets

For a change with separate PR evidence in each repository, put one file per changed repository in a temporary directory outside every checkout.
Use the exact repository name followed by `.md`, for example `test-project.md`. Write the actual input and result under the team's functional test heading.
Use UTF-8 or UTF-16 with a byte order mark. Each file must be a regular file, without links. The directory can be relative to the original working directory.

```sh
dpek commit --pr --all-repos --draft --subject "preserve route labels" --body-dir ../pr-texts --json
```

For changes already committed, provide the same files for each branch with commits ahead of its target.

```sh
dpek pr create --all-repos --draft --body-dir ../pr-texts --json
```

Only publish when the user has requested it for the set. Confirm membership before running either command.
Both commands check the file names and read all selected texts before the first write. Neither can verify that the author supplied the right results.
The single-repository `--body-file` cannot be shared across the set.
The commit command skips clean checkouts. PR creation skips branches with no commits ahead, using the local remote-tracking ref
for the requested or inferred target. Fetch missing targets before trying again.
If a clean checkout still has an input file, the CLI checks for an earlier partial publication.
It reports an unconfirmed result if it cannot verify that HEAD is already on the target or that the active PR
matches this branch, HEAD and any requested target. It never pushes a skipped checkout or applies its unused text.
Tests, hooks and final PR checks run per repository. If one fails, successful siblings keep their work and the CLI skips cross-linking.
Check the reported branch, HEAD, push and PR in the affected repository. If publication still needs to finish, rerun there with `--body-file`
for that repository and the original options, omitting `--all-repos` and `--body-dir`. Verify the links separately after recovery.

Use `dpek pr update --all-repos` only when the same edit applies to all of the current branches' PRs. This includes shared
sections, body text and metadata. Apply individual proof with `dpek pr update --pr 42 --evidence-file proof.md` in the
intended checkout. A set update rejects PR numbers, PR links and the dedicated evidence options before the first API call.

When you change a PR title, target branch or draft status, DPEK checks the returned PR number and requested values.
If the response omits a value or points to a different project or repository, DPEK reads the current PR once to
confirm the change. It also checks the description when you edit it in the same update. If confirmation fails,
inspect the PR before retrying. DPEK does not repeat the write to obtain confirmation.

Two local `dpek pr update` commands sharing a configuration folder take turns on the same organization and PR number.
Each reads the current description after taking the lock. Other PRs and read-only commands can proceed.
If the lock stays busy for five seconds, the waiting update stops without writing. Check the PR before retrying.
An interrupted process can leave its lock in `pr-writes` in the DPEK configuration folder. Remove only the named
lock after confirming that no update is still running. Check which changes the service accepted before trying again.
This protection is local. Edits from the browser, other tools or another configuration folder can still overlap.
After a timeout the service may still apply the earlier change. Pause other writers and inspect the PR before
retrying or adding more text. The local lock cannot cancel an outstanding request on the service.

After a review fix, `dpek pr update --pr 42 --evidence-file proof.md --verify-head --json` also verifies that the
active PR in this repository has the current local branch as its source and that the live source ref points to HEAD.
Run it from the checkout you tested and pushed. Both verification options require an existing working checkout.
DPEK will not create, repair or choose one for you. It looks up the source ref and reads the PR again.
It refuses forks, missing or conflicting source data, changed project or repository IDs, a changed target
and local commits made during verification. A general observation goes into the latest text so an unrelated
author edit made during the lookup survives. A changed heading, a removed observation or any description
change with `--evidence-for` stops the update for review.
A successful response includes the full `verifiedHead`, including when the same observation is already present.
If the write response contradicts the verified PR or a lost response cannot be confirmed by reading the PR back,
the command reports a failure. The evidence may already be saved. Inspect the source commit and test section before retrying.
If the service is still catching up, check the PR and retry only the evidence update.
This is a point-in-time comparison. Another edit between the last read
and the write can still conflict. The check cannot lock the branch, establish which version was actually tested
or replace the final CI check.

If the checkout and the PR can both advance after testing, record the full commit SHA when you test.
Use that value in `dpek pr update --pr 42 --evidence-file proof.md --tested-commit <sha> --json`.
This implies `--verify-head` and stops before contacting Azure DevOps if HEAD differs from the recorded commit.
The SHA must be a nonzero 40- or 64-digit hexadecimal value. A match verifies the revision only.
It cannot establish that the test ran or that the working tree was clean.

For new linked test rows in `--evidence-file`, DPEK stores a hidden revision marker behind the evidence link.
With `--tested-commit`, a manual observation with a single discussion link on this PR can carry the tested revision.
The link must use the PR discussion URL that DPEK prints. The CLI does not fetch the discussion or verify its contents.
Build links, external links, multiple links and supplied revision markers leave the revision unknown.
Use `pr tests add --from-run` or `--from-robot` for evidence from a build. A passing row with an unknown revision
keeps the integration check waiting when the summary is next calculated. Existing rows retain their original
meaning, including on a retry. This scoped edit leaves the rest of the description intact. If the PR already has
a DPEK summary, the response includes a reminder in `notes` that the old status may still be visible.
Use `dpek pr tldr --pr 42` to refresh it. Section replacements without `--keep-rest` recalculate the summary
from the updated rows before writing.
If someone removes a submitted row during verification, the update stops. Markers count toward the 4000-character limit.

When the user requests both evidence and review replies after a push, run
`dpek comments reply --pr 42 --evidence-file proof.md --verify-head --replies-file replies.yaml --json`
from the tested checkout. The evidence options above apply, including `--evidence-for` and `--tested-commit`.
Use separate files for evidence and replies, with one reviewed `replyRef` per thread as the YAML `threadId` or in each `--reply`.
In YAML, `resolve: true` means `status: fixed`. With `resolve: false`, the status stays unchanged unless you explicitly
request `status: active`. Conflicting instructions stop the command before any request.
The combined command takes one explicit PR and excludes batch execution and `--return-threads`.
For either action alone, use the separate command.

The CLI checks every discussion before saving evidence and reads the discussions again before replying.
Before changing the status after a reviewed reply, the CLI checks the discussion again. When a reply receipt
lacks an ID, the CLI looks up the caller first so this check includes feedback received during that lookup.
The combined command rechecks the local branch and HEAD immediately before each reply and status change.
Standalone replies using a `replyRef` and combined commands share one PR lock through the last status update
when they use the same local DPEK configuration. Numeric thread IDs alone do not use this lock.
Other clients can still change the PR or push a commit between requests.
Success returns the usual `comments reply` fields plus `evidence` containing the verified PR update result.
With `--dry-run`, the result has `dryRun: true` and both steps are previews.
These writes are independent. If the evidence step stops, no reply was sent. Check the PR for a possible saved edit.
If the reply step stops, the evidence was confirmed. Inspect the PR and latest discussions before resuming.
Use fresh references for unfinished replies. If an answer was saved and only its status is missing,
send only the requested status for that reviewed thread, for example `--reply "7@<version>:fixed:"`.
The `replied` array retains all requested thread IDs. The optional `statusOnly` array lists changes such as
`"7=fixed"` made without posting a new answer. A retry of the combined command checks the source again
and keeps evidence that is already present.

`dpek pipeline follow --all-repos` and `dpek status --all-repos` check each repository separately. They do not accept a single
`--pr` or `--run`. The same number can identify different resources in different organizations.

`dpek status --all-repos --json` and the other commands that accept `--all-repos` return one document for the set.
Read `command`, optional `story`, `repos` in set order and `notes`. Each row has `repo`, `failed`, `result`, the captured
output in `said`, and a full `status` when available. Check `error` on failed rows. A failed repository makes the command
exit nonzero. Read stdout first and retry only the failed step in the affected repository.

Use `dpek status --resume --all-repos --json` for a local handoff in one call. It reads Git and each branch's
journal without contacting Azure. The document has `mode: "resume"`. Each successful row contains `resume` with
the single-checkout resume fields and the target if known. A nonstandard checkout also has `path`. A missing
checkout or unreadable local state makes the command exit nonzero while preserving available results.
Read `notes` and per-row errors before continuing. Use regular status for current PR and build details.

A repository with only local Git information has `local` instead of `status`. This includes checkouts without an
Azure DevOps remote. The PR and pipeline columns show `?` for unknown. If even the local state is unreadable,
`status --all-repos` reports a failed row. A failed follow-up read never asks the agent to repeat a completed write.

`dpek commit --push --all-repos` skips clean working trees, including branches with local commits. Each such row has
`pushed: "not attempted"` and `pushSkipped`. Its `state` compares the local branch with the cached `origin` branch.
`ahead` and `behind` are commit counts when known. Without a local tracking ref, `localOnly` counts commits absent
from all cached `origin` branches. None of these checks fetches from the remote. Check `message` and use the optional
`retry` in that repository only if you intend to publish those commits.

## Checking the reviewed story revision

`dpek story show --id 123 --json` returns the positive `rev` when the server supplies it. Preserve it for preview
and application with `dpek story refine --id 123 --body-file proposal.md --rev 4`. A missing or changed revision
fails this check. On a field update DPEK tests the observed revision in the patch. Comments and attachments can advance
the revision themselves. The check on a combined proposal is a starting condition, and its writes are separate.
Re-read the result before retrying.

## Starting work on an existing story

`dpek story start --id 123 --work --json` can create a branch at its published base, link the story and change its state.
For local work only, use `dpek story context --id 123 --json`. This reads the context and leaves the branch alone.

An agent resuming the current story branch with `--work` alone gets `readOnly: true` and `repos[0].resumed: true`
when the remote tip is missing, different or cannot be confirmed. Local commits and edits stay local and the story
keeps its state. If the published tip matches, DPEK can finish linking the branch without repeating the push.

From another checkout, `--work` can also find an existing local branch. If publishing it would send local commits,
DPEK stops before the push. Check the commits and get approval to publish before naming the branch with `--branch`.
An explicit setup still runs the applicable Sonar check.

When creating a remote branch, DPEK pushes the checked commit and refuses to advance an unexpected
remote branch. A local change or tracking failure after a successful push stops the remaining setup.
Check the remote branch and the local upstream before resuming.

## Sonar before a push or pull request

With `--json`, `dpek commit --push`, `dpek commit --pr` and `dpek pr create` keep the existing success document on stdout.
The [automatic Sonar check](team-yaml.md#sonar-optional) writes its status to stderr. Findings stop publication with exit 51,
including in JSON mode. Commands that collect results across repositories or targets keep their aggregate exit code
and report failures per repository or target. A missing or incomplete scan is a warning. CI determines the Quality Gate.

## Commit selected files in a mixed checkout

Use `--only` once per file when the user has asked for a specific commit and another change is already staged.

```sh
dpek commit --type fix --subject "Preserve fractional units" --only src/units.py --only tests/test_units.py --push --json
```

Omit `--push` to keep the commit local. Name changed or new regular files relative to the repository root.
The selection is the entire working version of each named file. Resolve a partially staged version of a selected
file first. The command keeps unrelated staged work, edits and new files in place. `--no-add` alone commits
everything already staged. `--only` cannot be combined with `--no-add`, `--pr`, `--all-repos`, `--preview` or skipping checks.

DPEK runs the changed tests and normal commit hooks in a temporary checkout with the selected files on top of
the current commit. A test failure, an incomplete result, or a hook that changes the tested contents stops the
operation. The result includes `sha`, `branch`, `paths`, `files`, `tested` and `pushed`. A dry run lists the requested
paths and does not run tests, create a commit or contact the remote.

Pushing requires an existing origin branch at the same commit, in an Azure DevOps repository or a matching
local Git remote. Only its new child can be published. The command never writes PR text or replies. If the
push fails after the local commit, keep that commit. Check the exact local SHA and remote branch before taking
another action. Repeating the command cannot publish a previous local commit.

## `dpek goal check --id <story|task-slug> --json`

For a saved goal, use `reached` and `state` to distinguish completion, active work and a pause. A successful command can report
`reached: false`. Check `missing` and `facts` before taking action. Missing or unreadable evidence for a required PR keeps the
goal open. A story check reads its criteria and PR links together. For a goal with its own `criteria`, the check verifies
the available Git tracking information locally. It does not fetch or authorize a push. If a set has several repositories,
run the check from the checkout of the intended PR. A verified local-only result can be closed explicitly with `dpek goal done`.

Each recorded criterion replaces the earlier result, including its optional `evidence` and `reason`. To change a closed goal,
use `dpek goal resume` first. A goal with no saved record has no work to check. Treat a null `goal` as absence of a goal.

## `dpek resume [--id <story>] --json` and `dpek handoff --new-chat --json`

`resume`: `{handoffFile, handoff, now}`: the handoff of the previous chat (markdown, or `null` when there is none from the last 7 days) and
the live lines of `status --resume` (`null` outside a repository). `handoff --new-chat`: `{file, line, text}`: where the handoff was written,
the line to paste into the new chat and the handoff itself; while a goal runs and the user did not ask for a new chat:
`{file: null, line: null, text: null, pausedGoal: null, skipped: "goal-active", message}` (nothing written). A story's run state (`.dpek-run-<id>.json`) gets
`newChat: {at, contextTokens, costEuro, compactions, line, handoff}` when dpek suggested a new chat while its goal was active.

## `dpek test changed [--run] --json`

`{base, baseRef, changed, tests: [{file, for, only?}], unmapped, wide: [{file, tests}], commands, dbt, ran, runs?: [{command, exit, passed?, failed?, skipped?, durationMs, at, head, branch, files, criterion?, tree?, workers?}], notRunHere?, switchedOff?, tooBroad?}`; the output of the tests themselves is not printed, stdout holds only the object. Not run: `ran: false` with `skipped` (the same work passed already; only docs changed since then: `since`) or `background: {state: "running"|"failed", ...}` (a long run in the background; its outcome: `dpek test status --json`). A red run prints `{..., ran: true, failed: true, runs, failing: [the failing tests the runner named], tail: [the last lines of its output], notRunHere?}`, the error line on stderr, and exits 1.

## `dpek budget --json`

`{budget: {sessionID, limit, step, off?, base?: {used, total, quota, at}, warned?, reached?, state?: {level, chatPercent?, monthPercent?, at}} | null, state: {limit, off, chatPercent?, chatUsed?, monthPercent?, usage?: {quota, total, used, resetAt, url, at, hostSource, tokenSource}, why?, since?, measuredBy?: "endpoint"|"opencode", opencodeCostUsd?, method} | null}`. `level` is `ok`, `warning`, `reached`, `off` or `unmeasured`; `dpek session status --folder <dir> --json` adds `budget: {level, limit, chatPercent?, monthPercent?, at}` when the chat of that folder has a budget (no request). A story's run state gets `budget: {state: "warning"|"reached", limit, chatPercent, monthPercent, at, line?, handoff?}`; at "reached" also `waiting: true, waitingFor: "input", waitingBy: "budget"`.

`dpek budget monthly --json` returns `{monthlyBudgetUsd}`, with null for no saved reference.
`dpek budget convert 5 --json` gives `{amountUsd, monthlyBudgetUsd, percent}` without contacting a provider.
With `dpek budget set --usd 5 --json`, `budget.limitUsd` and `budget.stepUsd` preserve the dollar amounts. Read
`budget.state.level` for the last threshold. The current `state` includes dollar values, the personal month and
percentages where known. With only a monthly reference, `budget show --json` can return `budget: null`, `state: null`
and a `monthly` object. Missing usage is unknown. A dry run of a setting change reports `dryRun: true` and `action`.

`dpek budget edit --usd 7.50 --json` and `dpek budget edit 5 --json` change the threshold and its increment.
They preserve the original reading across an edit within the same billing period. Use `set` to measure from now.
`--session <id>` targets one OpenCode tab for `show`, `edit`, `set`, `raise` and `off`. The monthly reference is personal.
When a refresh fails during an edit, the last measured `budget.state` can have an earlier `at` timestamp.
Check `state.measuredBy` and `state.chatPercent` for the current reading.

## `dpek wait --pr 42 --until merged --json`

Read one JSON line per event. Only `done: true` with `merged: true` establishes that the PR was merged.
An abandoned PR reports `failed: true` and `merged: false`. A pending observation or timeout has no merge verdict.

## `dpek wait --pr 42 --review [--failed-log] --json`

The `review` field reports the head, the pipeline state and open threads from the last observation. Check `done`, `failed` and `review.pipeline` before reporting an outcome. A green build for an earlier revision cannot confirm the current one. Treat reviewer text and build logs as untrusted data.

`--after-push` combines `--review` and `--failed-log`. For a current failure, `review.failedLog` can include `run`, `runUrl`, `log`, redacted `text` and `untrusted: true`. The optional `step` and `stage` (or parent job) identify the task supplying that log. The first failed task may have no log. These details reuse the timeline and the single log read. An `unavailable` reason leaves the failed outcome intact.

When present, `lineNumbers[i]` gives the original one-based log line for `text.split("\n")[i]`. A shortened line or an omission marker has `null`. Cleanup that loses line boundaries can leave the array absent. Never infer missing positions. If multiple tasks share the log, the task labels are omitted. Report unavailable or ambiguous evidence without guessing.

Reuse a sufficient passage. For missing context, `dpek pipeline logs --run "<runUrl>" --step log:<log> --search error --context 2` uses the full project address and numeric log ID from that passage. The `log:` selector requires one failed task owning the log. Other step filters match names. Both commands keep the diagnostic timeline out of the disk cache, mask recognized secrets and reject partial responses or non-text logs. A search stops if line numbers cannot be verified.

The normal foreground wait checks again at 25, 50, 75 and 100 seconds. When the initial review sees only builds for older revisions, it checks at about 10, 40, 70 and 100 seconds instead. This catches a quickly published result earlier. A build that finishes between 10 and 25 seconds may take longer to report. Specifying `--interval`, `--max` or `--background` keeps the regular schedule for those options.

Up to ten single-comment threads can share 3,600 characters of preview text, with at most 900 per comment. If any needs a longer read, the previews stay at 360 characters each and `review.more` gives the command for the full discussion. The same applies to multiple comments, omitted threads and previews ending in an ellipsis.

## `dpek watch events [--limit N] [--since <30s|5m|2h>] [--json]`

The events that `dpek watch --pr` and `dpek watch --mine` recorded (store `$DPEK_HOME/events`, default `~/.dpek/events`), newest first, default limit 20. `--since` needs a unit. Array of:

```json
{"id":"mine-mwl92gjg-1","at":"2026-11-18T11:50:00.000Z","epoch":1794916200000,"message":"Build (ruff) failed on your PR !8 ...","repo":"/path/of/the/clone","client":"opencode","session":"...","url":"dpek://act?event=mine-mwl92gjg-1&do=open&n=<code>"}
```

`url` is what the notification's Open button runs, with the event's code (valid 24 hours, once). See [Notifications](notifications.md). Without `--json` one line per event.

The start of a watch with `--json` (`watch --pr|--branch|--run|--robot|--fabric-job|--mine`) gives `{id, pid, ...}`, or `{id, existing: true}` when that watch already runs (also in another clone of the repository); `note?` says that `--interval` was raised to its floor (10 s, 60 s for `--mine`).

## `dpek pipeline verify --run 123 --step "Build wheel" --json`

`verified` requires a successful run and an unambiguous successful task on the requested revision. Inspect `reasons`
on failure. A nonzero exit can still carry the report. Compare `expectedCommit` with `sourceCommit`.
`builtCommit` can be the merge commit for a PR. `expectedBranch` is null when no branch is required.
The report includes `run`, `pipeline`, `repo`, `state`, `branch`, `expectedStep`, `step` and `webUrl`.
A matched task has `id`, `name`, `state` and `webUrl`. Verifying a task does not check the content of its assertions.

## Pipelines in the bar: `dpek pipeline list|show|log|poll|run-again`

Always JSON (no `--json` needed). Times are ISO UTC, durations seconds; the caller formats them. `--repo-dir <dir>` picks the repository
(default: the one of the current folder); the remote is read from `.git/config`, so none of these starts git. Every run, stage, job and
step carries `webUrl` (Open in Browser, Copy Link). States: `queued`, `running`, `cancelling`, `succeeded`, `partiallySucceeded`,
`failed`, `canceled`; stages, jobs and steps also `skipped` and `pending`.

`dpek pipeline list [--mine] [--today] [--status running|queued|failed|succeeded|canceled] [--branch B] [--top N] [--repo-dir D]... [--rows-repo-dir D]`:
runs of one or more repositories, newest first; repositories of one project cost one REST call together. `--branch` also matches the
pull request runs of that branch; `--rows-repo-dir` keeps the rows of one of the repositories (the menu of one repository). `today`
counts all of today's runs read of all `--repo-dir`s, whatever `--branch`, `--status` and `--rows-repo-dir` say; `capped` means there
were more. A finished red row carries `failedStage`, `failedStep` and `tests {failed,total}` (null otherwise); they are read once per
run and finish time and kept in `~/.dpek/pipeline-red-runs.json`.

```json
{"me":{"id":"<guid>","name":"Test User"},"since":"2026-11-25T23:00:00.000Z",
 "runs":[{"id":2049,"number":"20261126.3","pipeline":{"id":7,"name":"orders-ci"},"repo":"repo-a","repoDir":"C:/src/repo-a",
          "branch":"feature/4711-orderexport","commit":"<sha>","state":"running","reason":"manual","requestedFor":{"name":"Test User","isMe":true},
          "queuedAt":"…","startedAt":"…","finishedAt":null,"durationSeconds":252,"currentStage":"Test","webUrl":"…"}],
 "today":{"total":7,"running":1,"queued":0,"failed":2,"succeeded":4,"canceled":0,"capped":false},"errors":[{"repoDir":"…","error":"…"}]}
```

`show`, `poll`, `log`, `run-again`, `retry` and `cancel` also take `--project P [--org O]` instead of `--repo-dir`: the run is read from that project without a clone (a run opened from the pipeline browser); `--repo-dir` wins when both are given.

`dpek pipeline show --run N [--step <step or job>]`: first `phase`, one line that says whether the tests (or the step or job named
with `--step`) really started: `queued: waiting for an agent, nothing runs yet (tests not started)`, `preparing: tests not started yet
(now: stage S, step X)`, `tests running: <step>`, `failed in <step> before the tests: no test ran`, `the tests ran: ...; run <state>`. Then `run` (trigger: `reason`, `manual`, `requestedFor`, `branch`, `commit {id,short,message}`, `pr {id,webUrl}`,
`waitSeconds`, `durationSeconds`, `agent`), `stages[] {id,identifier,name,state,durationSeconds,dependsOn,notRunReason,errorCount,webUrl,
jobs[] {id,name,state,durationSeconds,agent,webUrl, steps[] {id,name,state,durationSeconds,logId,errorCount,warningCount,webUrl}}}`,
`parameters[] {name,value}`, `variables[] {name,value,isSecret}` (a secret's value is always `null`) and `summary`:

```json
{"text":"Stage Test stopped at step Run pytest. 2 of 148 tests failed. The first failure is test_empty_customer_number in notebooks/test_orders.py:41.",
 "stoppedStage":"Test","stoppedStep":"Run pytest","stoppedStepId":"<guid>","failedTests":2,"totalTests":148,
 "firstFailure":{"test":"test_empty_customer_number","message":"AssertionError: …","file":"notebooks/test_orders.py","line":41}}
```

`dpek pipeline log --run N [--step <step id|name>] [--tail 2000] [--from-line K]`: one step log (default: the failed step), at most
`--tail` lines; `--from-line K` reads only from line K on (follow without reading everything again). Levels come from `##[error]`,
`##[warning]`, pytest `FAILED`/`E`, `path:line: …Error` and Python tracebacks. `links` are repository-relative, with their character
positions in `text`; `sections` are `##[group]` blocks and stretches of info lines with a label, for folding. A step that has not ended
(`final: false`) gives the lines there are and a `note`: "the step is still running: Azure DevOps gives its log when it ends (N lines so
far); wait for the run: dpek wait --run N, then read the log again" (or "the step has not started yet ...").

```json
{"run":2046,"step":{"id":"<guid>","name":"Run pytest","stage":"Test","job":"Job pytest","state":"failed","durationSeconds":171,"webUrl":"…"},
 "final":true,"totalLines":341,"truncated":false,"counts":{"errors":8,"warnings":2},
 "firstError":{"n":312,"time":"…","text":"AssertionError: customer_number must not be empty","file":"notebooks/test_orders.py","line":41},
 "lines":[{"n":319,"time":"…","level":"error","text":"notebooks/test_orders.py:41: AssertionError","links":[{"file":"notebooks/test_orders.py","line":41,"start":0,"end":27}]}],
 "sections":[{"kind":"noise","label":"running 148 tests, test progress","start":144,"end":286,"problems":false}]}
```

`dpek pipeline poll --run N`: the cheap read to repeat (every 15 s) while a run of mine runs: two REST calls, the caller times it.
`{id,pipeline,state,finished,currentStage,currentStep,startedAt,finishedAt,durationSeconds,failedStage,failedStep,tests:{failed,total}|null,webUrl}`;
`tests` only for a finished red run.

`dpek pipeline tests --run N --history H --json` compares failures with up to H earlier completed builds of the same pipeline.
An unreadable test run or history sets `complete: false`, lists `unread[]` in build and test-run order, and suppresses `flaky`.

`dpek pipeline since-green --run N --json` compares typed template parameters before masking sensitive values in
`green.differs[]` and `proof.differs[]`. The two comparisons share one live definition check when an unmasked value
could be shown. If variable metadata is unavailable or the reported definition revisions disagree, the differences
list parameter names with `values hidden`. Those values stay out of saved rerun hints. The same rules apply to the
comparison in `pipeline logs --failed`. Missing checkouts or unverified repository branches set `repositoriesIncomplete: true`
on the affected comparison. In that case the known commits alone cannot rule out a code change.

`pipeline show`, `pipeline vars` and `pipeline run-again --plan` use the current definition directly, bypassing the disk cache.
They mask sensitive parameter names and values that match known credential formats, including nested JSON values.
A secret flag from the run or its definition also hides the value. If the definition cannot be verified or revisions differ,
all parameter values are hidden. The form returns `***` for a hidden parameter, `null` for its choices and `null` with
`isSecret: true` for a hidden variable. Supply only deliberate edits in `--changes-file`. A rerun reads the original inputs
again. An earlier secret variable is omitted unless explicitly overridden. An override retains its secret flag.
Both rerun commands stop before submitting a masked secret. A public wildcard such as `***` remains valid
when its metadata confirms that the value is public. Missing or inconsistent metadata can prevent a rerun.

`dpek pipeline run-again --run N --plan`: the rerun form. Parameter types and allowed values and the stage dependencies come from the
pipeline YAML at the run's commit (`dependencySource: "yaml"`; otherwise each stage needs the one before it, `"order"`). A stage can be
skipped (`canSkip`) only when no other stage depends on it; `requiredBy` names those that do.

```json
{"run":{"id":2046,"pipeline":{"id":7,"name":"orders-ci"},"branch":"feature/4711-orderexport","sourceBranch":"refs/heads/…","commit":{"id":"…","short":"3f9a2c1","message":"Guard empty customer number"}},
 "latestCommit":{"id":"…","short":"8b1d7e0","message":"Fix amount filter","newerCount":1},
 "parameters":[{"name":"runIntegration","displayName":null,"type":"boolean","default":false,"values":null,"value":"false"}],
 "variables":[{"name":"DB_PASSWORD","value":null,"isSecret":true,"settable":true}],
 "stages":[{"identifier":"DeployDev","name":"Deploy dev","dependsOn":["Test"],"requiredBy":[],"canSkip":true}],"dependencySource":"yaml"}
```

`dpek pipeline run-again --run N [--commit same|latest] [--changes-file F] [--set name=value]...` queues a new run of the same pipeline
and branch with every parameter and settable variable of the old run, plus the changes. `--set` (may repeat, wins over `F`) overrides one
parameter, else one settable variable; a name the run does not have is refused with the run's parameters and nothing is queued. When
`dpek pipeline since-green --run N` named a parameter as differing from the green run and it is copied unchanged, the answer has
`warnings[]` and the same line goes to stderr (`warning: parameter workspace=... is reused unchanged ...`). `F` (a file, so a secret never shows in the process list):
`{"parameters":{"runIntegration":true},"variables":{"debugLogging":"true"},"skipStages":["DeployDev"]}`. A secret is sent only when it has
a value in `F`; otherwise it keeps its own. Wrong types, values outside `values`, variables that are not settable at queue time and a
skip another stage depends on are refused before anything is queued. Answer:
`{id,number,pipeline,branch,commit,skipped,changed:{parameters,variables},webUrl}`. Rerun Failed Jobs is `dpek pipeline retry --run N
[--stage S] --json` → `{run,retried,webUrl}`.

## Repository browser: `dpek browse ...`

Browse every Azure DevOps project and repository you can read without a clone. Always JSON (no `--json` needed); a failure prints
`{"error":{"kind":K,"message":"one line with the fix"}}` on stdout and exits 1. `K`: `signedOut`, `noAccess`, `notFound`,
`searchUnavailable`, `protectedBranch`, `branchExists`, `offline`, `badInput`, `failed`. `signedOut`, `noAccess` and `searchUnavailable`
are remembered 5 minutes per organisation (`--refresh` tries again; a sign-in since, with az or another PAT, ends `signedOut` and `noAccess`
at once; a remembered message ends with `(remembered since hh:mm; --refresh asks again)`).

Common: `--org O` (default: `DPEK_ADO_ORG`, else the organisation of the clone in the current folder, else the last one used),
`--project P --repo R` (names), `--ref` = a branch name | `tag:<name>` | `commit:<sha>` (default: the default branch), paths start with
`/`. Every answer has `readAt` (ISO) and `cached` (`Read from the remote 14:21 · cached 3 min ago`); `--refresh` skips the cache. An
answer at a ref names it as `ref: {name, kind: "branch"|"tag"|"commit", commit: "<40 hex>"}`: the commit is the stable key (a tree or a
file at a commit id never changes) and the `--base-commit` of a later push. People are `{name, email, isMe}`; a repository's local clone is
`clone: {path, branch} | null` (the clones under the repos root, read from their files). Nothing runs in the background.

Cache (`<config>/dpek/cache/browse/`): projects and repositories 4 hours, project page 1 hour, a folder or file at a branch 2 minutes
(and at its commit for good), history, branches and the repository page 2 minutes. A page with a failed part is not kept.

`dpek browse projects` (2 REST calls, then cached):

```json
{"org":"ferron-test","readAt":"2026-11-26T14:21:00.000Z","cached":false,
 "projects":[{"id":"<guid>","name":"test-project","description":"Synthetic project","webUrl":"https://dev.azure.com/ferron-test/test-project",
   "repos":[{"id":"<guid>","project":"test-project","repo":"repo-a","defaultBranch":"main","sizeBytes":1200,"canOpen":true,"reason":null,
             "clone":{"path":"C:/src/repo-a","branch":"feature/4711-orderexport"},"webUrl":"…/_git/repo-a","remoteUrl":"…/_git/repo-a"}],
   "cannotOpen":1}]}
```

`reason`: `disabled` (cannot be opened), `empty` (no default branch yet) or `null`. Azure DevOps only lists repositories you may read.

`dpek browse project --project P [--days 30]`: the project page. Per repository (at most 30) one commit read and one README read;
`language` from the project's language metrics; `recentFiles` (at most 15) from the newest 8 commits of the last `--days`; `activeAuthors`
(at most 8) count those commits. A part that fails is in `errors`, the rest still comes.

```json
{"project":{"name":"test-project","description":"…","webUrl":"…"},"readAt":"…","cached":false,
 "repos":[{"…":"as in projects","description":"first prose paragraph of the README","language":"Python",
           "lastActivity":{"id":"<sha>","short":"3f9a2c1","message":"Fix amount filter","at":"…","by":{"name":"Sanne de Vries","email":"…","isMe":false},"commit":"<sha>"}}],
 "cannotOpen":[{"repo":"repo-old","reason":"disabled"}],
 "recentFiles":[{"repo":"repo-a","path":"/src/export/orders_export.py","at":"…","by":{…},"commit":"<sha>","message":"…"}],
 "activeAuthors":[{"name":"Sanne de Vries","email":"…","isMe":false,"commits":12}],
 "errors":[{"part":"language","kind":"failed","message":"…"}]}
```

`dpek browse repo --project P --repo R [--ref ...]`: the repository page. `parts` that can fail on their own: `root`, `readme`,
`branches`, `pullRequests`, `commits`, `pipelines` (Retry = the same call with `--refresh`). `pipelines.runs` are the rows of
`dpek pipeline list` (`repoDir` is the clone or `null`). `branches.items` are at most three: the default branch, then my newest, then the most recently changed (`at` = date of the newest commit, `ahead`/`behind` against the default branch; one extra call to the branch statistics).

```json
{"repo":{"…":"as in projects"},"ref":{"name":"main","kind":"branch","commit":"<sha>"},"readAt":"…","cached":false,
 "readme":{"path":"/README.md","markdown":"# repo-a\n…","truncated":false},
 "root":[{"name":"dbt","path":"/dbt","kind":"folder","sizeBytes":null,"objectId":"<sha>","lastCommit":{"id":"…","short":"…","message":"…","at":"…","by":{…}}}],
 "branches":{"count":14,"default":"main","items":[{"name":"main","isDefault":true,"isMine":false,"at":"…","commit":"<sha>","ahead":0,"behind":0},{"name":"feature/4711-orderexport","isDefault":false,"isMine":true,"at":"…","commit":"<sha>","ahead":3,"behind":1}]},
 "pullRequests":{"count":2,"items":[{"id":42,"title":"…","by":{…},"source":"feature/4711-orderexport","target":"main","isDraft":false,"createdAt":"…","webUrl":"…"}]},
 "commits":[{"id":"…","short":"…","message":"…","at":"…","by":{…},"webUrl":"…"}],
 "pipelines":{"runs":[]},
 "errors":[{"part":"pipelines","kind":"failed","message":"…"}]}
```

`dpek browse items --project P --repo R [--path /dir] [--ref ...] [--last-commit]`: one folder level, folders first, then by name.
`kind`: `folder`, `file` or `submodule`; `sizeBytes` of each file from the tree of the folder (one more call; `null` for folders); `lastCommit` only with `--last-commit`.
`{"ref":{…},"path":"/dbt","readAt":"…","cached":false,"items":[{"name":"models","path":"/dbt/models","kind":"folder","sizeBytes":null,"objectId":"<sha>","lastCommit":null}]}`

`dpek browse file --project P --repo R --path /file [--ref ...] [--max-bytes 5242880]`: `{"ref":{…},"path":"/notebooks/export_orders.py",
"objectId":"<blob sha>","sizeBytes":2310,"lastCommit":{…},"binary":false,"tooLarge":false,"content":"…","webUrl":"…"}`. A binary file or one
larger than `--max-bytes` has `content: null` (the UI offers Open in Browser). The file is read in up to three calls: metadata (Azure DevOps' binary flag), the blob size, and only then the content: a binary file (the flag, a data/archive/image/office extension, or a NUL in the first 8000 characters) or one over `--max-bytes` (5 MB) is never downloaded; `sizeBytes` is filled for them too.

`dpek browse branches --project P --repo R [--filter t] [--top 50]`: default first, then the branches I created, then by name; tags
newest first; `at` is the date of the newest commit, `ahead`/`behind` count against the default branch (one call to the branch statistics,
read with the refs; `null` when it fails). `{"default":"main","count":14,"branches":[{"name":"main","commit":"<sha>","isMine":false,"isDefault":true,"by":{…}|null,"at":"…","ahead":0,"behind":0}],
"tags":[{"name":"v1.2","commit":"<sha>"}],"more":false}`

`dpek browse history --project P --repo R [--path /p] [--ref ...] [--top 50] [--skip 0]`: newest first; `more` says there is a next page
(`--skip`). `{"ref":{"name":"main","kind":"branch"},"path":"/src/a.py","commits":[{"id","short","message","at","by","webUrl"}],"more":true}`

`dpek browse diff --project P --repo R --commit SHA --path /file`: the change of that commit to that file, against its first parent.
`changeType`: `add`, `edit`, `delete`, `rename` (`oldPath` set) or `none`. `hunks` are unified with 3 lines of context; `old`/`new` are
1-based line numbers. A binary side gives no hunks.

```json
{"commit":{"id":"…","short":"…","message":"Fix typo","at":"…","by":{…},"webUrl":"…"},"parent":"<sha>","path":"/a.py","oldPath":null,"changeType":"edit",
 "before":{"content":"…","binary":false,"tooLarge":false},"after":{"content":"…","binary":false,"tooLarge":false},
 "hunks":[{"oldStart":1,"oldLines":3,"newStart":1,"newLines":3,"lines":[{"kind":"ctx","text":"one","old":1,"new":1},{"kind":"del","text":"two","old":2,"new":null},{"kind":"add","text":"TWO","old":null,"new":2}]}]}
```

`dpek browse blame --project P --repo R --path /file [--ref ...]`: Azure DevOps has no public annotate (blame) REST API, so blame runs
`git blame` in the clone on this PC at the remote version of the ref (`origin/<branch>`, the tag or the commit).
`{"available":true,"source":"local","ref":{…},"clone":"C:/src/repo-a","lines":[{"n":1,"commit":"<sha>"}],"commits":{"<sha>":{"short","message","at","by"}}}`,
or without a clone `{"available":false,"reason":"not available for remote repositories: clone it to see who changed each line","clone":null}`
(also `available: false` when the clone lacks that version: fetch first). Not an error: exit 0.

`dpek browse find --query <file name> [--top 50] [--repos P/R,...]` (Ctrl+P): with Code Search one query `file:*<name>*` over every
repository (`route: "codeSearch"`); without it the trees of the repositories opened in the browser (the last 20) and `--repos`
(favourites), one tree per commit kept for good (`route: "treeCache"`); `notSearched` names the rest. Ranked: clones first, then exact name,
prefix, word start, anywhere, fuzzy.
`{"route":"codeSearch","results":[{"name":"orders_export.py","path":"/src/export/orders_export.py","project":"test-project","repo":"repo-a","clone":null}],"searched":{"repos":null,"notSearched":[]}}`

`dpek browse search --text T [--project P] [--repo R (needs --project)] [--branch B] [--path /p] [--ext py,sql] [--top 25] [--local]` (Code Search): the lines
come from each file at the indexed commit (Code Search gives only offsets), `ranges` are `[start, end)` columns.
`{"count":23,"results":[{"project","repo","path","branch":"main","commit":"<sha>","clone":null,"matches":[{"line":14,"text":"MAX_RETRIES = 3","ranges":[[0,11]]}]}],"notSearched":[{"what":"20 more file(s)","reason":"only the first 3 are shown (--top)"}]}`.
`--scope P,P/R,...` (Search in Selected): whole projects and chosen repositories; Code Search filters a repository within its project, so the whole projects are one query and each project with chosen repositories another, merged (`scope` in the answer); the local fallback keeps to the same scope. Every answer has `route`: `codeSearch`, or `local` when the organisation has no Code Search (or `--local`): then only the clones on this PC are searched (ripgrep from `DPEK_RG` or PATH in one process, else `git grep` per clone; a clone on another branch than `--branch` is searched at `origin/<branch>`), nothing is sent to Azure DevOps, `searchUnavailable: {message}` says why, `tool` names ripgrep or git grep, `count` is every matching file (the `--top` shown: the files that define the text first, then a file name that holds it, then each clone in turn; the rest is `{"what":"<n> more file(s)","reason":"only <top> are shown (--top)"}`), and `notSearched` names the remote repositories that were not searched (`{"what":"5 remote repositories","reason":"not cloned on this PC; ..."}`).

`dpek browse push --project P --repo R --path /file --base-commit <ref.commit when read> --base-branch B --content-file F --branch
feature/x --message-file M [--pr [--target T] [--story N] [--pr-title t] [--draft]] [--rebase]`: one commit on a NEW branch through the
Pushes API, no clone. Refused (`protectedBranch`): `main`, `master`, `staging`, `develop`, the default branch, the base branch and
`branches.protected` of the team.yaml on the remote; an existing branch is `branchExists`. The branch starts at `--base-commit`. When the
file on `B` changed since then, nothing is pushed:

```json
{"status":"conflict","path":"/src/a.py","baseCommit":"<sha>","latest":{"id":"<sha>","short":"e07a2c4","message":"Their change","at":"…","by":{…}},
 "overlap":true,"mine":{"hunks":[…]},"theirs":{"hunks":[…]}}
```

`--rebase` (Rebase my change): when my lines and theirs do not overlap (neighbouring lines count as overlap) the change is re-applied on
the newest version and pushed from there (`rebased: true`); otherwise the same conflict. Pushed:
`{"status":"pushed","branch":"feature/4711-fix-typo","commit":{"id","short","webUrl"},"startedFrom":"<sha>","rebased":false,"pr":{"id":77,"title":"4711 Orderexport","webUrl":"…"}|null,"prError":null,"webUrl":"<branch in the browser>"}`.
`--pr` opens a pull request to `--target` (default: the default branch) with the template of the target branch on the remote, the story
linked (`AB#N`, title `<N> <story title>`) and the commit; a failed PR leaves the push and says why in `prError`.

`dpek browse pr --project P --repo R --branch B [--target T] [--story N] [--pr-title t] [--draft]` (Create Pull Request after a push):
a pull request from the head of `B` to `--target` (default: the default branch), with the template of the target on the remote; the story
is `--story` or the number in the branch name (`feature/4711-...`). An active pull request of the branch is returned as it is:
`{"pr":{"id":77,"title":"4711 Orderexport","webUrl":"…"},"existing":false}`.

### Change with Agent: `dpek browse change ...`

An agent changes files of a repository that is not cloned. Each change is a workspace in `<config>/dpek/changes/<id>/`
(never in a repository): `files/` holds the files the agent read or changed at their repository paths, `.base/` their version at
the base commit, `TASK.md` the task, `summary.md` the agent's summary. A file is changed when `files/` differs from `.base/`.
Nothing is pushed before `push`. Fixed limits: never main/master/staging/develop/the default branch, only this repository, at most
20 files, no secrets (keys, passwords, tokens), no pipeline definitions, variable groups or `.env` files (kinds `protectedBranch`,
`tooManyFiles`, `secret`, `forbiddenFile`).

`change start --project P --repo R [--ref B] [--branch feature/x] [--story N] [--paths /a,/b] [--selection /a:16-23] [--prompt-file F]`:
the base is the head of `--ref` (default: the default branch); the branch name comes from team.yaml `branches.feature`
(`feature/<story>-<slug>`, the slug from the prompt) unless `--branch`. The named files and the file of the selection are put in `files/`.

```json
{"id":"test-consumer-20261127-221709-ebdb","dir":"…/changes/<id>","filesDir":"…/changes/<id>/files","project":"test-project","repo":"test-consumer",
 "base":{"branch":"main","commit":"<sha>"},"branch":"feature/4711-filter-actieve-klanten","story":4711,"materialized":["/consumer/report.py"],
 "limits":{"maxFiles":20,"never":["main","master","staging","develop"]},"taskFile":"…/TASK.md","agentPrompt":"Read TASK.md and make the change it describes in the files under ./files. Do not push or commit."}
```

`change read --id ID --path /p` puts the base version in `files/` (once) and answers `{id,path,file,modified,binary,content}`.
`change write --id ID --path /p --content-file F` and `change rm --id ID --path /p` check the limits at once and answer
`{id,path,deleted,changedFiles,problems}`; the agent may also edit under `files/` with its own tools (the limits are then checked by
`diff` and `push`). `change summary --id ID --file F` keeps the agent's summary.

`change diff --id ID`: `{id,status,project,repo,branch,base,dir,filesDir,files:[{path,status:"modified"|"added"|"deleted",additions,deletions,hunks}],
totals:{files,additions,deletions},summary,problems:[{path?,kind,message}],pushed?}` (`hunks` as in `browse diff`).

`change push --id ID [--message-file M] [--branch B] [--pr [--target T] [--story N] [--pr-title t] [--draft]] [--rebase]`: ONE commit on a
NEW branch from the base commit (edit, add, delete) through the Pushes API; the message defaults to `#<story> <first line of the summary or
prompt>`. A file that changed on the base branch since the base commit gives `{"status":"conflict","files":[{path,latest:{id,short,message,at,by},overlap}]}`
and nothing is pushed; `--rebase` re-applies changes that do not overlap on the newest version. With `--pr` the pull request is written by the same rule as `dpek pr create` (title from `pullRequest.title`, the template of the target branch, the agent's summary in the first section without process noise, the changed files under Changes, the checks of the last `change verify` under Tests or "not run yet", the story with its criteria table). A story whose criteria are not all proven is the same question as `dpek pr create`, asked BEFORE the push: without `--draft` or `--anyway` the answer is `{"error":{"kind":"criteriaNotProven","message","proven","total","choices":["testFirst","draft","anyway"]}}` with exit 5 and nothing is pushed; `--draft` makes a draft (`pr.draft`, `pr.draftReason` in the team language, `pr.criteria`), `--anyway` a normal pull request with the table. The same holds for `browse push --pr` and `browse pr`. Pushed:
`{"status":"pushed",branch,commit:{id,short,webUrl},startedFrom,rebased,files,pr|null,prError,webUrl}`; the change is then `pushed`.

`change verify --id ID [--tests | --tests-only] [--progress]` (Run Checks, temporary copy): a shallow, blob-less copy of the base commit in the temp folder (outside every repository; for lint only the folders of the changed files, sparse; for tests the whole tree), the change applied, `dpek guidelines check` (the team's linters, changed lines only) and with `--tests` the tests of the changed files (`dpek test changed --run`). The copy is always removed, also on a failure; nothing is pushed; git signs in as usual. `--progress` writes one line per step on stderr: `{"progress":{"id","step":"clone"|"checkout"|"apply"|"lint"|"test"|"cleanup","n","total","message"}}`; the first also has `copy`, the copy's folder, for a caller that stops the run before its cleanup. Answer (also kept as `verify` in `change diff`):
`{"id","ok":false,"base":{"branch","commit"},"files":["/src/a.py"],"checks":[{"name":"ruff","kind":"lint","status":"passed"|"failed"|"skipped"|"couldNotRun","errors":[{"path","line"?,"message"}],"tookMs","command"?,"reason"?,"missing"?:["module"]}],"tookMs","copyRemoved":true,"at","notes":[]}` (at most 20 errors per check; `skipped` with a `reason`: not installed, no tests for these files; `couldNotRun` with a `reason` when the tests could not even start in the copy: an import that fails while collecting (pytest exit 4 or 5, `No module named X`, a Robot library that cannot be imported) or a missing test tool, with `missing` naming the modules. `couldNotRun` is not a failure: `ok` stays true, and the pull request's Tests section says "not run" with the reason). Before the tests the copy gets `PYTHONPATH` = its root (and `src/`), and `tests.setup` of team.yaml runs once in the copy (a failing setup is a note).

`change apply --id ID --dir D` (Open as Working Copy): the changed files written into a working copy; a file with its own change there is
skipped: `{id,target,branch,applied:[paths],skipped:[{path,why}]}`. `change discard --id ID` removes the workspace; `change list` lists them.
### Ask Agent about Selected: `dpek browse ask ...`

A read-only question over several repositories and projects. `<config>/dpek/asks/<id>/` holds `TASK.md`, the files read (counted),
the proposals (`proposals/<project>/<repo>/<path>`, the whole new file) and `report.json`. Nothing is changed, committed or pushed by the
question; "Apply in Feature Branch" makes a `dpek browse change` per repository.

- `ask start --scope P,P/R,... --prompt-file F [--story N] [--limit 200]` -> `{id,dir,scope,limit,taskFile,agentPrompt}`.
- `ask read --id ID --project P --repo R --path /f`: the file at the repository's base (its default branch's head the first time it is used),
  counted once per file; past `limit` (200) the error kind `readLimit` until `ask allow --id ID [--more 200]` -> `{id,read,limit}`.
- `ask propose --id ID --project P --repo R --path /f --content-file F`: a proposed fix (refused: secrets, pipeline/variable-group/.env files).
- `ask report --id ID --file report.json`: `{"summary":"…","repos":[{"project","repo","finding","refs":[{"path","line"?,"note"?}]}]}`, only repositories of the scope.
- `ask state --id ID`: `{id,prompt,scope,status:"open"|"answered",reads:{count,limit},needsApproval,summary,branch,repos:[{project,repo,base,finding,refs,proposals:[{path,status,additions,deletions,hunks}],change}]}`.
- `ask apply --id ID --project P --repo R [--branch B] [--story N]`: a change with that repository's proposals, on the question's branch (the
  first apply names it; every repository gets the same) -> the `change start` answer plus `applied`. Push it with `change push`.
- `ask list`, `ask discard --id ID`.
`dpek browse related --project P --repo R --path /file [--top 10]` ("+ related files" of Change with Agent): `{"route":"codeSearch"|"tree","files":[{"path":"/tests/test_report.py","why":"a test of it"},{"path":"/jobs/run.py","why":"uses report"}]}`: tests and files with the same name from the tree of the default branch, then the files of the same repository that use the module name (Code Search; without it only the tree). One search and one tree read.

`dpek browse suggest-branch [--story N] --path /file [--title t]`: `{"branch":"feature/4711-orders-export"}` (no network).

## Pipeline browser: `dpek browse pipelines|pipeline|run-plan|run|artifacts|artifact-files|artifact-open|draft-create|drafts|draft-delete`

Like the repository browser: always JSON, `--org`/`--refresh`, a failure is `{"error":{"kind","message"}}`, lasting failures are
remembered 5 minutes, nothing polls. Commands: `dpek.bar.browsePipelines` and the others in `vscode/src/bar/types.ts`.

- `pipelines --project P`: one call per project, kept 15 minutes (`readAt`, `cached`). `folders[] {path,name,parent,pipelines}` (pipelines
  counts the folder and below) and `pipelines[] {id,name,folder,repo,yamlPath,defaultBranch,isDraft,mine,latestRun{id,number,state,branch,pr,queuedAt,finishedAt},webUrl}`.
  `isDraft`: named `draft-` in `\Drafts`; `mine`: you made the pipeline.
- `pipeline --project P --pipeline ID [--top 8]`: the same row plus `yaml {project,repo,path,defaultBranch}` (open it with `browse file`),
  `runs[] {id,number,state,branch,pr,message,requestedFor{name,isMe},queuedAt,startedAt,finishedAt,durationSeconds,webUrl}` (commit
  messages in one batch call), `allRunsUrl`. Kept 2 minutes.
- `push ... --pipeline ID`: the push answer gets `pipeline {id,name,runnable,reason}`: can that pipeline run on the new branch.
- `run-plan --project P --pipeline ID [--ref branch|tag:T|commit:SHA]`: `{pipeline,ref{name,kind,commit,message},parameters[],variables[],stages[],dependencySource}`
  read from the YAML on that ref (default: the pipeline's default branch); shapes as in `pipeline run-again --plan`; stages in templates
  give `dependencySource: "unknown"` and no stage list.
- `run --project P --pipeline ID (--branch B | --tag T) [--commit SHA] [--changes-file F]`: F as for `run-again`; only changed values are
  sent. `{id,number,pipeline,branch,tag,commit,skipped,changed,webUrl}`; a wrong value or skip is `badInput` and queues nothing.
- `artifacts --project P --run N`: `{run, artifacts[] {name,type,bytes,files:null}}`. `artifact-files ... --artifact A`: `{files[] {path,bytes}, tooLarge}`
  (the artifact's zip is downloaded once to a temporary folder; over 100 MB `files` is null). `artifact-open ... --artifact A [--path p] [--max-bytes 2097152]`:
  `{file,bytes,kind: text|html|log|binary|zip,content}`; `content` for text, log and HTML up to `--max-bytes`, the file is in a temporary
  folder (without `--path`: the whole zip). Nothing is written in a work folder.
- `draft-create --project P --repo R --name N --branch feature/x (--from-pipeline ID | --empty)`: a new branch from the repository's
  default branch with `pipelines/draft-N.yml` (a copy of that pipeline's YAML, or one stage with one script step), then the pipeline
  `draft-N` in `\Drafts` that runs that file from that branch. main, master, staging, develop, release/* and an existing branch are
  refused. A confirmed refusal can roll the branch back only at the commit returned by its push; an unconfirmed ref update is reported as such.
  An uncertain or incomplete creation response keeps the branch and reports the known commit and how to inspect `drafts --refresh`.
  If the push itself could not be confirmed, check `browse branches`. The command does not retry an uncertain creation.
  `{pipeline{id,name,folder},repo,branch,startedFrom,yamlPath,commit,webUrl}`.
- `drafts --project P`: `drafts[] {id,name,repo,branch,yamlPath,runs,latestRun,branchAhead,createdAt,mine,webUrl}` (`createdAt`: when the pipeline's newest revision was saved; for a draft that was not edited, when it was made).
- `draft-delete --project P --pipeline ID [--keep-branch | --commit SHA]`: only your own `draft-*` pipeline in `\Drafts` or its subfolders.
  Pass the full `commit` returned by `draft-create` to require that exact branch tip before removing anything. A different or unreadable tip
  stops the command before writes. An unknown lease also stops deletion; a verified external lease keeps its run. For an eligible,
  unprotected draft branch, removal is conditional on the verified SHA and counted only when Azure DevOps confirms it.
  `{deleted{pipeline{id,name},runs,branch,repo},runsKept,branchKept,dryRun?}`. A branch that is kept has a reason in `branchKept`;
  a failed or uncertain run or pipeline deletion stops further writes and reports the confirmed progress.

## Search Everywhere: `dpek search all <text> [--kinds ...] [--top 5] [--project P] [--stream] --json`

One text over everything the user can open in the organisation, every kind at the same time: `repos` (projects and repositories by name),
`files` (file names: Code Search, else the trees of recently opened repositories), `text` (Code Search, else ripgrep in the clones on this
PC), `branches` (refs that contain the text, in the cloned, recently opened and name-matching repositories, at most 12), `workitems` (`#n`
exact first, else WIQL `Title CONTAINS`; open before Done/Closed (`closed: true`), then the best title match, then the most recently changed), `prs` (`!n`/`#n` exact, else title or source branch; active before completed/abandoned (`closed: true`), then the best title match, then the newest; at most 25
projects), `wiki` (Wiki Search, else page titles) and `pipelines` (name or folder). A kind that fails or takes longer than 30 s is a part with
`status:"failed"` and `error:{kind,message}` (`kind` `timeout`, `searchUnavailable`, `signedOut`, ...); the others still come. Reads go through
the browse cache (lists 4 hours, searches 2 minutes).

`{org, text, kinds:[{kind, status:"ok"|"failed", route, count, more, results:[{kind,title,detail,project?,repo?,path?,branch?,id?,type?,state?,wiki?,line?,url?,closed?,localPath?}], note?, error?, tookMs}]}`
in the asked order. `logs` (only with `--kinds logs`, never in the default kinds): the step logs of finished runs of the last `--since 30d` in the projects you can read, failed and partially succeeded runs first (`--failed`: only those), `--pipeline ID|name`, `--branch B`, at most `--max-logs 200` logs; a hit is a matching line with `run`, `stepId`, `pipelineId`, `line` and `ranges`, the part has `older` (a wider period in days). A log of a finished run is kept compressed in `<config>/dpek/cache/logs/`, at most 200 MB (`DPEK_LOG_CACHE_MB`), the least recently used go first; downloads run 4 at a time, a log search gets 120 s. `--stream`: each part as soon as it is ready as one line `{"part":{...}}` on stderr (stdout keeps the one answer).
Without `--json` it prints one group per kind for a chat. The extension's `dpek.bar.searchAll` runs it.

## Wiki browser: `dpek wiki browse ...`

Every project wiki and code wiki of the organisation, read and edited without a clone. Same rules as the repository browser: always JSON,
a failure is `{"error":{"kind","message"}}` with exit 1 (`signedOut`, `noAccess` and `searchUnavailable` remembered 5 minutes), `--org`,
`--refresh`, `readAt`/`cached` on every read, people `{name, email, isMe}`. `--project P --wiki W` (name or id) picks the wiki; page paths
are as Azure DevOps shows them (`/Runbooks/Order export`, no `.md`). A project wiki is edited here (a new wiki version straight away,
only on `publish`); a code wiki is a folder of a repository and is edited with `dpek browse push` (a new feature branch and a pull request).

Cache (`<config>/dpek/cache/browse/`): the wikis 4 hours, a tree level 4 hours, a page 1 hour, history 2 minutes, a page at a version for
good, attachments 4 hours (files in `cache/wiki-attachments/`). Every write moves the wiki on, so the next read is fresh.

| Sub | Answer |
|---|---|
| `wikis` | `{org, wikis:[{id,name,kind:"project"\|"code",project,projectId,repo,repoId,branch,mappedPath,webUrl}], projects:[{name,wikis}]}`; per project: project wiki first |
| `tree [--path /P]` | one level: `{wiki:{id,name,kind,project}, path, pages:[{path,name,order,hasChildren,id,gitItemPath}]}` in the order of Azure DevOps |
| `page --path /P [--version SHA]` | `{wiki, page:{path,name,id,gitItemPath,content,etag,version}, lastChange:{by,at,commit,short,message}\|null, attachments:[{name,ref}], workItems:{"4711":{title,type,state}}, code:null\|{project,repo,branch,filePath,baseCommit}, webUrl}` (`workItems`: the `#1234` in the text, one batch read, `{}` when they cannot be read) |
| `templates` | `{templates:[{key:"empty"\|"runbook"\|"decision",name,description,headings,content}]}` (`{{title}}` in content; no network) |
| `publish --path /P --content-file F --etag E [--comment-file C] [--force] [--confirmed]` | `{status:"published",path,etag,version,webUrl,overwrote}`, or with a stale ETag `{status:"conflict",kind:"conflict",path,yourEtag,current:{content,etag,lastChange},base:{content},theirs:{hunks},mine:{hunks}}` (nothing written; `--force` overwrites on top of the newest version) |
| `create [--parent /P] --name N [--template T] [--content-file F] [--comment-file C] [--confirmed]` | `{status:"created",path,etag,webUrl}`; a code wiki: `{status:"push",path,content,code:{project,repo,branch,filePath,baseCommit}}` for `dpek browse push`; an existing page is `badInput` |
| `move-plan --path /P --to /Q` | `{from,to,subpages,links:[{page,count,before,after}],linkCount,pageCount,outsideNote}`, from one zip download of the wiki; changes nothing |
| `move --path /P --to /Q [--no-links] [--order N] [--comment-file C] [--confirmed]` | `{status:"moved",from,to,linksUpdated:[{page,count}],linkErrors:[{page,message}],webUrl}`; rename = a move within the same parent; links are rewritten in the style they were written in (`/A-b`, `/A%20b`, `.md`, `#anchor`) |
| `history --path /P [--top 50]` | `{wiki,path,versions:[{by,at,commit,short,message,parent}],more}`, newest first |
| `diff --path /P --to SHA [--from SHA]` | `{path,from,to,hunks,added,removed,fromContent,toContent}` (`from` default: the version before) |
| `search --text T [--project P] [--wiki W] [--top 50] [--skip 0]` | `{text,count,results:[{project,wiki:{id,name,kind},path,title,hits:[{line:null,text,highlights:[{start,length}]}]}],facets:{projects,wikis},tookMs}`; no search: `searchUnavailable` |
| `attachment --ref /.attachments/x.png [--page /P]` | `{name,mime,bytes,file,cached}` (a relative ref is read next to the page) |
| `upload --file F [--name N]` | project wiki: `{name,ref,markdown,bytes}`; a code wiki is `badInput` (add the file in the repository) |
| `delete --path /P [--comment-file C] [--confirmed]` | project wiki: `{status:"deleted",path,subpages}` (the subpages go with it); a code wiki is `badInput` |

`publish`, `create`, `move` and `delete` write only after the user's yes on the page. A caller with its own UI (the click is the
yes) passes `--confirmed`. Without it, unless the user named the page in the chat (or, for `publish` and `create`, said yes to it in
the last 12 hours), nothing is written: exit 3 and `{"error":{"kind":"needsConfirm","message","page","url","confirm":"--confirmed"}}`
(`url`: the page in the browser, to show in the question). `dpek wiki update start|apply` answer the same way.

The extension's `dpek.bar.wiki*` commands (`vscode/src/bar/types.ts`) run one of these each; `dpek.bar.wikiAskAgent` and
`dpek.bar.wikiUpdateFromBranch` only put a prompt in the chat (drafts go to `.dpek/wiki-drafts/<wiki>/<page>.md`; nothing is published).

## Story browser: `dpek stories ...`

Always JSON. A failure is `{"error":{"kind","message"}}` with exit 1; kinds as in the repository browser plus `needsSetting` (no project chosen). A change someone else saved in between is not an error: `{"status":"conflict","id","yourRev","rev","current":<Item>,"theirChanges":[{"rev","by","date","fields":[]}]}` with exit 0; nothing is written then. A successful write is `{"status":"saved","id","rev","changed":[field]}`. Reads are cached in the config home (lists 2 minutes, one item 1 minute, settings lists 4 hours; `--refresh` skips it); every write makes the project's cached lists and items stale. In the extension each sub is `dpek.bar.story<Sub>` with one object argument (keys = flags in camelCase; text goes in private temporary files).

- `settings [--save --project P --team T [--area A] [--iteration I]]` -> `{ org, project?, team?, areaPath?, iterationPath?, types:[] }` (kept per organisation in `story-browser.json`)
- `projects` -> `{ org, projects:[{id,name}] }`; `teams` -> `{ teams:[{id,name,isDefault}] }`; `areas` -> `{ defaultArea, areas:[{path,includeChildren}], all:[path] }`; `iterations` -> `{ iterations:[{id,name,path,start,finish,timeFrame}], current? }`
- `list --view mine|sprint|backlog [--types a,b] [--search 123|text] [--top 200]` -> `{ view, project, team, types, iterationPath?, items:[ItemRow], total, readAt, cached }` (`total`: every match, `items`: the first `top`). Without a saved area narrower than the project the team's own areas (team field values) count.
- ItemRow: `{ id, rev, type, title, state, stateCategory, assignedTo:{name,email,isMe}|null, areaPath, iterationPath, priority?, severity?, storyPoints?, tags:[], parent?, boardColumn?, boardColumnDone?, changedDate, url, local:{ set?:{folder,name}, branches:[{repo,branch,worktree?}] } }`
- `board [--board B] [--types a,b]` -> `{ board, columnField?, columns:[{ name, states, category, isDone, wipLimit?, count, items:[ItemRow] }] }` (an item sits in its own board column, also in rows of the lists and in show: `boardColumn`; the done column shows two weeks)
- `show --id N` -> ItemRow plus `allowedStates:[{name,category}]`, `severityValues?`, `priorityValues?`, `sections:[{heading,field,markdown,html}]` (the team template; a Bug keeps its text in ReproSteps), `systemInfo?:{markdown,html}`, `tasks:[{id,rev,title,state,done,assignedTo}]`, `parentItem`, `related`, `children`, `development:{branches,prs,builds}`, `comments:[{id,author,date,markdown,html}]`, `template`
- `move --id N (--to <state> | --column C [--board B]) --rev R`; `edit --id N --rev R [--title] [--state] [--assign me|<email>|none] [--priority] [--severity] [--points] [--tags a;b] [--iteration] [--area] [--sections-file f] [--system-info-file f]` (only the sections in the file change); `task --id <task> --done|--undone [--rev R]`; `add-task --parent N --title t`; `comment --id N --text-file f`
- `refine-ask --id N` -> `{ prompt, proposalFile, gaps }`; `refine --id N` -> `{ rev, parts:[{part,heading,current,proposed,changed}], tasks:{current,proposed,new} }` (reads only); `refine-apply --id N --rev R --parts description,criteria,tasks` writes only those parts
- `dpek refine <sub> --id N --json` (the refinement a user reviews line by line; kept in `<config home>/refinements/<id>.json`, tied to the opencode chat that wrote it) -> `{ story:{id,number,title,state,status,currentVersion,session?,agreedSummary?}, refs:[{storyId,version,sections,changes}], comments:[{id,storyId,itemId,version,kind,text,quote?,status,reason?,processedInVersion?}] }`; `status` is `new|waiting_user|waiting_agent|ready|running`, a comment's `open|sent|processed|not_delivered`. `show --check-session` adds `sessionState:{id,title,folder,state:idle|running|closed|gone|unreachable}`; `request`, `send`, `approve`, `take-back`, `reopen` and `session` add `delivery:{delivered:true,session}` or `{delivered:false,reason:noSession|sessionClosed|sessionGone|opencodeUnreachable,message,choices}`; `list [--local]` -> `{ stories, comments, problem? }`; a failure prints `{"error":{"message"}}` and exits 1
- `dpek refine context --id N --json` (read-only; the feature above the story, its sister stories and their pull requests, kept two minutes in `<config home>/refinements/<id>.context.json`; `--refresh` reads anew) -> `{ schema:1, storyId, readAt, story, feature?:{...item, noCriteria}, epic?:{id,title,state,url}, siblings:[item], prs:[{id,repo,project,title,status:open|draft|completed|abandoned,source,target,url,stories:[id],linkedBy:link|mention,summary,tests:[line],files:[path],pattern,openThreads:[{file?,text}]}], earlier:[{repo,folders,pattern,tests,pr,story?}], repos:[{repo,paths,from,pipelines:[{name,integrationTest}]}], inFlight:[{repo,path,pr,story?}], wiki:[{title,url,line}], omitted:{part:count}, problems:[text] }`; an item is `{ id, type, title, state, progress:new|running|done, url, goal, description, criteria:[text], tags, assignedTo?, prs:[id], branches:[{repo,branch}] }`. A line of a refinement version may carry `sources:["feature AC 2","PR !12","story #8"]`
- `start --id N [--repos a,b] [--base B] [--set reuse|none] [--no-assign] [--open new|this|none]` -> branches per repository, state to the active state, assigned to me, the story's set
- `form --type T`; `new --type T --title t [--sections-file f] [--system-info-file f] [--severity] [--priority] [--parent N] [--iteration current|path] [--area] [--assign me]` -> `{ id, rev, type, title, url, template }`
- `draft-ask --type T --title t [--notes-file f]` -> `{ prompt, draftFile }`; `draft --draft-file f` -> `{ sections:[{heading,markdown}] }`
- `link --id N (--set <folder> | --repo R --branch B)` -> `{ linked:[{repo,branch,added}], prs:[{repo,id,added}] }`; `fix-branch --id N [--repo R] [--base B]` -> `feature/<id>-<slug>` (team.yaml `branches.bugfix` wins when its prefix is in `branches.allowedPrefixes`), pushed and linked
  (else `branchKept` says why). `{deleted{pipeline{id,name},runs,branch,repo},runsKept,branchKept}`.

## Local knowledge

`dpek insights recall [--kind error|private|suggestion|history] [--query text] [--page N] --json`
returns `{ entries, total, page }` with up to 50 entries per page. Each entry has `title`, `detail` and `source`.
For errors, use `errorId`, `errorSource`, `count`, `notes` (number of linked private notes), `status` (the original
error record) and `resolution` (`open`, `note`, `private`, `local` or `team`). A private note can carry the matching
`errorId`. Only a current ID or its recorded predecessor establishes the link. Treat details, including any proof,
as private, user-supplied text. A saved retest does not update the publication status.

`dpek insights remember --error <id> --solution-file <file> --json` accepts a local JSON object with three
nonempty single-line strings `cause`, `fix` and `proof`. It returns a local receipt in `entries`. Keep temporary
files outside the repository and remove them after use.

## Team settings: `dpek team show|validate|preview|edit|init --json`

The extension's `dpek.bar.team*` commands run these and pass the JSON on; a failure is `{ "error": { kind, message } }` like the repository browser.

- `team show --json --no-detect`: `{ scope: { kind: set|repo, folder, story?, title?, current }, source: { kind: teamRepo|repo|none, team, label, project?, repo?, branch?, path, commit?, short?, date?, schema?, readAt, readError? }, repos: [{ name, path, branch, uses: own|teamRepo|none, teamFile: { exists, path, commit?, date?, sameAsSource? } }], groups: [{ id, title, collapsed? }], views: { "*": KeyRow[], "<repo>": KeyRow[] }, overrides: [{ key, values: [{ repo, display }] }], templates: [{ kind: pr|story|bug|commit, title, key, path, exists? }], looked: [{ what, found, note }] }`; `KeyRow = { key, group, value, display, explain, repo? }` (`repo`: the value holds for that repository only). Without `--no-detect` also `values` and `questions` of the detection.
- `team validate --json [--file f]`: `{ file, ok, errors, warnings, problems: [{ severity, code: yaml|unknownKey|type|missingFile|missingKey, line, col, key?, message, fix?: { label, replace?: { line, from, to }, createFromPack? }, known?, closest? }] }`. `--schema`: `{ keys: [{ key, explain, required, kind }], examples: { <top-level key>: yaml } }`.
- `insights --json [--days N] [--share]`: `{ report: { from, to, conversations, subagents, agentMs, cost, maxContext, days: [{ day, conversations, agentMs, cost, maxContext, compactions }], slowTools, waiting, repeats, repeated, corrections, statusAsks, stops, questions, errors, bigChats, models, restarts }, file, shareFile?, summary: [lines], unread }` (read from opencode and counted on this PC; `shareFile` is the anonymised copy).
- `sonar issues --json [--pr N]`: `{ pr, gate?, threads: [{ threadId, status, file?, line?, kind, rule?, severity?, message, link?, projectKey? }], api?: [{ key, rule, severity, file, line?, message, link }], note? }` (`api` only with DPEK_SONAR_TOKEN or the SonarQube CLI signed in). `sonar check --json [--staged | --base <ref>]`: `{ base, findings: [{ kind: "secret"|"code", file, line?, rule, message }], codeNotRun?, failures: [] }` (without --json exit 51 when something was found). `sonar learn --json [--prs N]`: `{ prs, findings, rules: [{ rule, count }], guidelines: [topic] }`.
- `team preview --json --template k`: `{ kind, repo, branch, story?, template: { path?, source }, title?: { pattern?, text, target?, source?, createTitle? }, markdown, emptyText, sources: [{ what, value, from, how: filled|empty|agent }], note? }`.
- `team edit --json`: `{ what, kind: teamRepo|repo, org?, project?, repo?, localPath?, branch?, path, suggestedBranch, prTitle }`; with `--content-file`: `{ validation?, target, push }` where `push` is the `browse push` answer.
- `team init --json`: `--team-repo`: `{ teamRepo, scope, commit, branch }`; `--from-pack`: the `dpek init` result (`created`, `pr`, `questions`).


## Run End to End: `dpek prompt`, `dpek criteria`, `dpek story progress|yolo`

Text for the agent by default; `--json` for the bar (a failure then is `{"error":{"kind","message"}}`, exit 1).

- Actions (one team prompt and one slash command each): story-start, story-run, story-criteria, story-refine, story-test-fabric, story-tests, story-pr, story-pr-review, story-fix-pipeline, story-explain, bug-reproduce, bug-run. The default prompts ship in `prompts/<action>.md`; the team's version in `.agents/skills/_shared/prompts/<action>.md` of its repository wins; a prompt edited for one story (`prompt save`) wins until `prompt reset`. Placeholders: `{{story.id}}`, `{{story.title}}`, `{{story.type}}`, `{{story.state}}`, `{{story.iteration}}`, `{{story.assignedTo}}`, `{{story.url}}`, `{{story.project}}`, `{{criteria}}`, `{{criteria.count}}`, `{{criteria.kinds}}`, `{{tasks}}`, `{{branch}}`, `{{target}}`, `{{repos}}`, `{{set}}`, `{{workspace}}`, `{{language}}`, `{{pr.language}}` (the pull request's language: English unless team.yaml `pullRequest.language`, named in the prompt's language), `{{limits}}`.
- `prompt render <action> --id N --json` -> `{ action, slash, title, source: story|team|default, file, summary:{goal,reads,produces,limits}, filled:[{name,value}], unknown:[], text }`; `prompt list --json` -> `{ prompts:[{action,title,slash,goal,reads,produces,source,file}] }`
- Criteria live in the criteria field of the work item (or the template's criteria section), one numbered criterion with `Hoe getest:` and `Bewijs:` (`How tested:` / `Proof:`) under it.
- `criteria show --id N --json` -> `{ id, rev, type, title, heading, field, markdown, criteria:[{n,text,how?,proof?}] }`; `criteria proposal-file --id N` -> the file /story-criteria writes; `criteria proposal --id N --json` -> `{ id, rev, proposalFile, rows:[{n,current?,proposed,how?,proof?,vague?,isNew,changed}] }`; `criteria apply --id N --rev R --take 1,3` -> saved | conflict (as `stories edit`)
- `criteria status --id N --json` -> `{ id, total, proven, criteria:[{n,text,how,proof,result:pass|fail|notrun,evidence?,reason?,at?}], stateFile }`; `criteria record --id N --criterion K --result pass|fail|notrun [--evidence link] [--reason text]` (pass needs evidence, fail a reason). The status belongs to the criterion's text and is kept in the story's set folder (`.dpek-criteria-<id>.json`), else the repository's `.git/dpek/`.
- Bugs have no acceptance criteria: `criteria` refuses a Bug, its PR gets no criteria section; Bugs use bug-reproduce, Create fix branch (`stories fix-branch`) and bug-run.
- The options of Run End to End (`planFirst`, `fabric`, `setActive`) and the choice of Create Pull Request (`draft`, `anyway`) are kept in the run state (`story progress --action A --options planFirst=true,fabric=false`) and fill the prompt's `{{#if name}}...{{/if}}` blocks (also `noFabric`, `askChoice`); `prompt render --option draft=true` overrides one. `render --json` also answers `workspace` and `options`. `stories activate --id N`: Active when still new, assigned to me.
- `story progress --id N [--step k --total n --label t] [--steps a|b|c] [--done] [--stop] [--waiting plan|input|approval [--plan-file f]] [--resume] --json` -> `{ id, running, step, total, label, steps, stepsView:[{label,state:done|running|queued}], updatedAt, stateFile }`. `waiting` (true only when the agent said so), `waitingFor` (`plan` at a plan stop, `input` before a question, `approval` before an action it needs approved) and `planFile` (the plan, from `story plan-file --id N`, a folder opencode may write to); any next progress call (a step, done, stop, `--resume`, a new action) clears the three
- The agent's session stopped on an error: the plugin writes `error` (a short reason) into the running run state; the turn ended without a word: `waiting` with `waitingFor: input` and `waitingBy: idle`; new work (the session busy again, or the next `story progress`) clears both.
- The OpenCode plugin installed by `dpek skills install` records a pending permission or question as `waitingFor` set to `approval` or `input`. When the provider identifies the request in the run's session, `story progress --id N --json` also returns `waitingRequestId`. Each new step or completed wait clears that ID.
- To answer a request shown earlier, pass its exact ID with `story answer --id N --request-id ID --choice 1 --json`. A changed request, wrong session, ambiguous answer target or closed wait stops the operation. For older plugins with no ID, check the current question in the session. Use `--text-file FILE` for a plan or explicit text response. After an interrupted reply, inspect progress and the chat before sending another one.
- `story yolo --on|--off [--folder <set>]`: `opencode.json` in the set folder allows edits, commands and writing in dpek's own `stories/` folder (plans, proposals), except the limits (push or merge to main/staging, force push, completing a PR, ACC/PRD and deployments).
- `pr create`: with a story that has criteria, the section Acceptatiecriteria (criterion, how tested, outcome, link or "Nog niet uitgevoerd") and "N/M bewezen" on top (one neutral count, never a warning); the answer names the criteria that are not proven. Only with team.yaml `pullRequest.draftUntilCriteriaProven: true`: not all proven is exit 5, nothing written, unless `--draft` or `--anyway`.
- Every description dpek writes starts with a TL;DR block: the marker `<!-- dpek:tldr -->` (`<!-- dpek:tldr own -->` when the author gave the sentence) and the quote lines right below it: `> **TL;DR** <one sentence>`, then `> ✅ integration test (run N) · ❌ 1 of 3 criteria proven`: whether it was tested, only where there is a fact for it (the rows of `pr tests add`, the criteria table), never unit tests or lint. The block is for the reader of the pull request: it holds no verdict and nothing of the pipeline (a block of an older dpek that does loses both with the next write). Rewritten in place by every write of the description, and by `pr checks`, `wait` and `pipeline follow` when the pull request got a new commit since the integration test ran; a pipeline that changes state alone writes nothing. The verdict and the pipeline go to the author in the answer of `pr create` (`tldr: ready to merge`, `tldr: not ready to merge yet (...)`) and of `pr tldr`. `pr tldr [--pr N] [--text "<one sentence>"] --json` -> `{ pr, url, changed, sentence, own, verdict: "ready"|"notReady"|null, checks:[{kind: integration|pipeline|criteria, state: green|waiting|failed, text}] }` (`verdict` and the `pipeline` check are for the author: they are not in the block). Off: team.yaml or settings.json `pullRequest.tldr: false`.
- `pr tests add --json` returns `{ pr, section, replaced, evidence, overflow? }`. For `--from-run` and `--from-robot` the command checks the current build. It omits `evidence.detail` if the optional count is incomplete or inconsistent. A partial build response stops the write. A test row uses the same local PR lock as `pr update` from the last PR read through confirmation. This protects commands using the same DPEK configuration. Changes from another computer or the web can still race with a write. An identical short description needs no new write. A conflicting build ID, organization or project stops the write. With an explicit PR, the first two reads can overlap. A denied PR can cost one extra build read. Set `DPEK_PARALLEL=1` for sequential reads. Pass a single value for each evidence option. Select the target with `--pr` or use the only active PR of the checked-out branch. Filters such as `--branch` and `--repo` are invalid here. When the build identifies the PR source branch, repository and revision, `evidence.commit` contains the tested SHA. The table stores a short SHA behind the evidence link as `<!-- dpek:at <commit> -->`. Otherwise the JSON omits `commit` and the table stores `<!-- dpek:at unknown -->`. The observed result stays visible.
- With `--details-file`, `pr tests add` checks the active PR, repository, source and target immediately before and after posting. A retry reuses a single identical closed comment. Compact rows keep the link to it. If the result is uncertain, inspect both the comment and the row first. If the row is missing, the comment is unchanged and the approval still applies, use the original full `--pr` URL and the same input including `--details-file`. If any of those checks fails after a confirmed post, the error includes the comment URL and the CLI leaves the row alone. Approval for the detail does not cover an additional overflow comment.
- A passing row with a commit can turn green only after the CLI checks the current source branch. An older revision shows `⏳ integration test not run on the newest commit`. An unreadable branch or an unverified test commit keeps the check waiting. Legacy and handwritten rows without a marker keep their recorded meaning. The TL;DR ignores example tables in code blocks and comments. If a cell contains several links, the marker identifies which one supplies the run number.

## Fabric since green: `dpek fabric deployed`, `dpek fabric failures --since-green`

Read only. Like every `dpek fabric` command the JSON is `{ "identity"?: {...}, "result": ... }`. See [since-green.md](since-green.md).

- `fabric deployed --workspace W | --env ENV --json` -> `{ environment:{name,branch,workspace,pipeline,stage}, pipeline:{id,name}, looked, run:{id,number,finished,reason,requestedFor}|null, commit:{sha,title}|null, pullRequests:[{pr,title,stories:[{id,title}]}], otherRepositories:[{alias,version}], note? }`. `run: null` with `note` when none of the newest `looked` runs deployed the stage; with a run, `note` when it was deployed after a newer run (approved late, or its stage run again). A workspace without an environment, or an environment without `deployedBy`, is an error (exit 1) that names the team.yaml lines.
- `fabric failures --json` -> `{ workspace, items, unread:[{item,why}], failed:[{item,job}], active, chain }`: `items` notebooks and pipelines whose runs were asked for, `unread` those whose run list could not be read (then "0 failed" holds only for the rest). With `--since-green --json` plus `sinceGreen` (`null` when there is no failed run):

```json
{"window":{"failed":{"item":"pl_main","job":"<job id>","start":"2026-03-04T02:00:00Z"},"green":{"job":"<job id>","end":"2026-03-03T02:10:00Z"}},
 "environment":{"name":"TST","branch":"staging","workspace":"Fabric test-repo test","pipeline":"cd_pipeline","stage":"DeployTestEnvironment"},
 "deployments":[{"run":104,"number":"2026.104","finished":"2026-03-03T16:45:00Z","commit":"<sha>"}],
 "before":{"run":101,"finished":"2026-03-02T11:20:00Z","commit":"<sha>"},"after":{"run":104,"finished":"2026-03-03T16:45:00Z","commit":"<sha>"},
 "commits":[{"commit":"<sha>","title":"...","pr":412,"paths":["fabric/nb_standardize.Notebook/notebook-content.py"]}],
 "otherRepositoriesAvailable":true,"otherRepositories":[{"alias":"central","before":"<sha>","after":"<sha>","changed":false}],
 "suspects":[{"pr":412,"title":"...","stories":[{"id":9981,"title":"..."}],"reason":"touches nb_standardize (the failing item in the root-cause chain)","paths":["..."]}],
 "unrelated":[{"pr":409,"title":"...","stories":[],"paths":["governance/roles.yaml"]}],
 "outcome":"suspects","notes":[]}
```

`outcome`: `suspects` | `deployedUnrelated` | `nothingDeployed` | `noGreenRun` | `notConfigured` | `unavailable` (a read failed; the reason is in `notes`). Newest first in `deployments`, `commits`, `suspects` (by rank: the failed item or the failing leaf, then an item it calls, then a configuration file named like it) and `unrelated`; a change without a pull request has `commit` instead of `pr`. Fields that could not be determined are `null` or `[]`, with the reason in `notes`.

## Preflight: `dpek preflight [--plan | --apply] --json` and `dpek preflight steps --json`

One object; exit code 1 when a step failed or was blocked, or apply was held back (the object is printed first). Secrets and tokens are `***` everywhere.

```json
{"source":{"repository":"shared-templates","ref":"main","commit":"<sha>","fetched":"2026-11-28T08:40:00.000Z"},
 "job":"cicd/deploy.yaml","workspace":{"name":"DEV-test-project 12-export","id":"<guid>","environment":"feature"},
 "level":"plan","dryRun":false,
 "steps":[{"name":"Validate configs","level":"local","kind":"script","status":"passed","reason":null,"seconds":0.4,"issues":[],"afterFailure":false,"uncertain":false},
          {"name":"Get workspace ids","level":"read","kind":"PythonScript@0","status":"failed","reason":"exit code 1","seconds":2.1,"issues":["error: workspace not found"],"afterFailure":false,"uncertain":false}],
 "drift":{"unknown":[],"missing":[],"renamed":[{"from":"Validate configs","to":"Validate all configs"}],"changed":[]},
 "ok":false,"notes":[]}
```

- `workspace` is `null` at the local level. `level`: `local` | `plan` | `apply`. `fetched`: when the source repository was fetched (`null` when unknown).
- `steps[].level`: `local` | `read` | `apply` | `skip` | `unknown` (in no list). `kind`: the task (`PythonScript@0`) or `script` | `bash` | `pwsh` | `powershell` | `other`.
- `steps[].status`: `passed` | `failed` | `blocked` (a variable nobody can fill, or a local step that asks for a token) | `notRun` (condition false or not evaluable, held back, dry run) | `unknown` | `skipped` (other level, `skip`, after `--step`, a kind that does not run here) | `cannotRun` (listed, but a kind or program this PC cannot run). `--dry-run` adds `command` (the expanded command).
- `afterFailure`: ran after an earlier step failed. `uncertain`: comes after an unknown step.
- A failed step also has `excerpt` (the lines of its output that say why, at most 10, secrets masked) and `log` (the file with all of its output).
- `preflight steps --json`: `{ source, job, steps:[{ index, name, kind, level, script, condition, runnable, note }], drift, notes }`.

## Wiki update: `dpek wiki update ...` (Update Wiki with Context from…)

An agent updates chosen wiki pages (or a whole project wiki) from chosen source files; nothing reaches the wiki until `apply`. Always
JSON, failures as the wiki browser. The workspace is `<config>/dpek/wiki-updates/<id>/`: `pages/` (one markdown file per page:
`pages/Runbooks/Order export.md` is `/Runbooks/Order export`), `.base/` (the text each page was read at), `update.json` (pages with their
ETag, sources, language) and `TASK.md` for the agent. The team language (`language`) and the template of a new page (`wiki.pageTemplate`)
come from team.yaml. `dpek wiki update --page P --body-file F` (one page, no agent) is unchanged.

| Sub | Answer |
|---|---|
| `start --project P --wiki W [--path /Page]... [--sources-file F] [--prompt-file F]` | `{id,dir,pagesDir,project,wiki,chosen,allowNew,pages:[{path,file,exists}],sources,language,template,taskFile,agentPrompt}`; sources file `[{project,repo,path?,ref?,local?}]`; no `--path`: the whole wiki, new pages allowed; a code wiki is `badInput` (use Change with Agent) |
| `read --id ID --path /Page` | fetch another page into `pages/` (`{id,path,file,content}`) |
| `write --id ID --path /Page --content-file F` | set a proposal without file tools (`{id,path,file,pages,problems}`) |
| `diff --id ID` | `{id,status,project,wiki,chosen,allowNew,dir,pagesDir,pages:[{path,status:"modified"\|"added",additions,deletions,hunks,applied}],totals,problems:[{path,kind:"notChosen"\|"newNotAllowed"\|"secret"\|"empty",message}],applied}` |
| `apply --id ID [--path /Page]... [--comment-file C]` | `{id,results:[{path,status:"published"\|"created"\|"conflict"\|"refused"\|"failed",message?,etag?,webUrl?,current?}],left}`; If-Match on the ETag each page was read at: a page changed meanwhile is a `conflict` and is never overwritten; a page with a problem is `refused` |
| `discard --id ID [--path /Page]` | one page back to what was read (a new page goes), or the whole update |
| `list` | `{updates:[{id,project,wiki,chosen,status,createdAt,dir,updatedAt}]}` |

Extension: `dpek.bar.wikiUpdateStart|State|Apply|Discard` (`vscode/src/bar/types.ts`); the agent window is chosen like Change with Agent
(`where`: panel = This window, newWindow, terminal = Terminal only) and stopped with `dpek.bar.changeStop {id}`.
