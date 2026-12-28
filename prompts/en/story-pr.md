---
title: Create / Update Pull Request
slash: /story-pr
goal: A pull request by the team template, with the criteria table.
reads: The commits, the team template, the criteria and their status.
produces: A PR (or draft) to the target branch, without technical noise.
---
# Create / Update Pull Request
Create or update the pull request for story #{{story.id}} {{story.title}} from {{branch}} to {{target}}.

## Do
1. Write only the team template's headings, short and for the reviewer, in {{pr.language}}. No unit-test counts, no
   environment problems, no internal coordination.
2. Commits not made with `dpek commit`: first `dpek guidelines check` and fix what it lists; what stays goes in the PR as an open point, in one plain sentence. Then `dpek pr create --body-file <file>` (when the PR exists the same command updates it). Data Platform Engineering Kit writes the section
   Acceptance criteria and "N/M proven" itself.
3. Not all criteria proven: dpek stops with the choices: test first (/story-test-fabric {{story.id}}), as a draft
   (`--draft`) or anyway (`--anyway`).{{#if draft}} I chose: as a draft; use `--draft`.{{/if}}{{#if anyway}} I chose: create anyway; use `--anyway`.{{/if}}{{#if askChoice}} Put the choice to me; never pick `--anyway` yourself.{{/if}}
4. Put every result into the PR through dpek, not only into the chat. Per test WHAT you checked and the REAL outcome
   (rows before/after, checked columns and values, deviations, which criterion) — "passed + link" alone is not enough:
   `dpek pr tests add --from-fabric-job <ws>/<item>/<job> --checked "<what>" --expected "<expected>" --actual "<actual>"
   --criterion <n>` (or `--from-run <id>`, `--link <url> --name <test>`).
   Only if I explicitly request a separate comment, add `--details-file q.md --yes-comment` to post the query and
   its outcome as a closed comment linked from the PR. `fabric run --wait` gives the facts (rows, duration). Data
   before/after with `dpek pr data-diff --write`. A branch template's block
   (e.g. "Release metadata") stays last; dpek keeps it there.
5. Report the PR link and how many criteria are proven.

## Limits
{{limits}}
