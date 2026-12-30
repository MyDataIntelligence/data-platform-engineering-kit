# Story commands: what the CLI fills, failures, examples

## Create
- Example: "maak een story voor CSV-export" -> `dpek story template`, then the file filled in with the template's headings and
  `dpek story create --title "CSV-export van het rapport" --body-file story.md`.
- The CLI fills work item type, area and iteration, parent link and tags from `team.yaml` (`workItems`). Sections you leave out
  become the team's empty text.
- Missing field or template error: run `dpek doctor`, fix the file, retry once. Never invent a work item id or link.
- Then stop: starting or building the story is a separate request.

## Refine
- Example: "verfijn 123 en zet het er meteen in" is `dpek story show --id 123`, write `refined.md`,
  `dpek story refine --id 123 --body-file refined.md`: two calls.
- The CLI fills the template of the item's type (story, Bug or Task), the field that holds its text (a Bug keeps it in Repro
  steps, not Description), the history comment and links. Sections left out of `refined.md` stay as they are. `--id 123` and a
  bare `123` both work. The line says when the built-in template was used; if the team just added one in Azure DevOps, run again
  with `--refresh-template`.
- Write markdown, never html: the CLI makes the html Azure DevOps shows (code blocks with their indentation, `code`, lists,
  tables, links), also for `dpek workitem comment` and `workitem update` of a text field.
- One command for a whole refinement: `dpek story refine --id 123 --body-file refined.md --title "<t>" --attachment
  design.md --comment-file inventory.md`. In the text `{{attachment:design.md}}` and `{{comment:inventory}}` become their
  links; a placeholder without its file writes nothing. The lines that follow check what is stored (title, code blocks,
  acceptance criteria field, attachments, placeholders): fix every `✗`. A comment to change later: `dpek workitem
  comment-update --id 123 --comment-id <id> --text-file <file>` (the id is in the output), never a second comment.
- Unknown id or no access: run `dpek doctor`, report the error text. Write in the template language. Do not change code while
  refining. Local git uses your own tools.

## Start
- Example: "start 123 in repo-a and repo-b" is `dpek story start --id 123 --repos repo-a,repo-b`, then one line of result and stop.
- Do not read `team.yaml` or the templates yourself: the CLI applies them. The CLI fills the branch name from `team.yaml`
  (`branches.feature`), the base branch, the push, the link between story and branch, and the story state. Without
  `workItems.states` the state comes from the process (first "in progress" state). A wrong state name fails before anything is
  created. A branch that already exists is reused. Its base differs from the target (commits ahead of it): one question (a new
  branch from the target / keep it), and nothing else until the answer; never a second worktree beside it.
- Report the error text in one line. Not signed in: `dpek doctor`. A dirty checkout is not switched: say so. Never invent ids.
  One command, 0 questions; done is done, no closing question.

## Finish
- Example: "rond 123 af" after the merge is `dpek story finish --id 123`; add `--repos repo-a,repo-b` for several repositories.
- The CLI deletes only merged local and remote branches, removes their clean worktrees, and sets the story to the finished state
  of `team.yaml` (`workItems.states.finished`, default Done) when everything is merged. Policies stay required; auto-complete
  merges when they pass. Another state: `dpek workitem state --id 123 --to Resolved`.
- A branch is kept with the reason (not merged, uncommitted changes, extra commits): show it and do not force anything. No
  questions.

## Preview a refinement
For a preview, first read `dpek story show --id 123 --json`. Keep the revision and the full starting text locally.
Prepare the draft and run `dpek story refine --id 123 --body-file refined.md --rev 4 --dry-run` with the proposed title,
attachment and comment flags. Present the entire draft in template order. Show which text goes into which field,
which comment is added or updated, every attachment and what stays unchanged. Include the project, item link and
open decisions. A proposal comment on someone else's story leaves the original fields alone.
Replace 4 with the reviewed revision. Keep `--rev` when applying. It checks the starting revision. Comments, fields and
attachments are separate writes. A short approval covers just that proposal. Re-read affected comments before applying.
If the revision, destinations or content changed, show the differences first. Read the stored fields and comments
back after the write. A partial write needs inspection before a retry. Never publish a preview or treat it as a receipt.
