# Learn: understand a change or a repository

Learn is personal and visual. The CLI gives **facts**, the `explain` skill writes the **lesson**, a view shows it (the VS Code view comes in a later slice). Nothing is stored in a repository, and nothing is run: Learn never executes code.

## Slice 1 (this version)

| Command | Gives |
|---|---|
| `dpek learn change [--pr N\|url] [--branch B] [--range a..b] [--json]` | the commits, files, hunks, the changed function and class names, where they are used (callers), the tests that mention them and the dbt lineage of changed models |
| `dpek learn repo [--json]` | languages, folders, entry points, test folders, pipelines, the dbt graph (models, `ref()` edges, sources) |
| `dpek learn validate --file explanation.json [--facts facts.json]` | checks a written explanation against the schema; with `--facts` it warns about files that are not part of the change |

Facts come from git and the working files in about a second; Azure DevOps is asked only for `--pr`, to find the two branches. The impact is a text search (`git grep` of the changed names), not a call graph: a hit can be another thing with the same name and dynamic calls are missed. The facts say so in `notes`.

`/leer [PR, branch or repository]` loads the skill: facts first, then `explanation.json`, validated, then the lesson with the pictures. The schema is the port of the old EXPLANATION.json (`references/schema.md` in the skill): one sentence, before and after, Mermaid diagrams, design choices with alternatives, tell-a-colleague, risks, quiz, concepts and the reason per changed piece. Pictures first: before/after, flow, architecture (callers), lineage (dbt).

## Local pictures in opencode

The [DPEK panel](onboarding.md#the-dpek-panel-in-opencode-2) and agents in other clients can use the same local facts.
Run the command inside the checkout. Without `--json` it prints a short text diagram.

```sh
dpek learn visual --json
dpek learn visual --scope item --file models/segment.sql --json
dpek learn visual --scope repo --json
dpek learn visual --scope chain --repo input --repo models --json
```

- **Oplossing** limits the picture to changes in the current repository. **Onderdeel** selects a repository-relative
  file or a Fabric item folder. **Hele repo** includes the folder and test counts. **Meerdere repo’s** requires at
  least two distinct members of the current worktree set. `--repo` can also pick one member for an item or a repo.
  The panel sends the same selection as JSON via `--stdin` so that paths never pass through a shell.
- **Overzicht** and **Voor en na** compare the local worktree, including uncommitted changes, with the merge base of
  the target branch or HEAD when the target is unavailable. The output names the base. The CLI recognises literal
  dbt references, notebook reads and writes, pipeline names and some code definitions. Only qualified dbt references
  to a matching project and model count as cross-repository links. Dynamic names may be missed.
- Each repository scan reads up to 400 source files and 4 MiB, at most 256 KiB per file, and describes at most
  24 changed files. `limited` signals partial coverage. A partial clone skips older blob contents to avoid a fetch.
  File names and structural identifiers are evidence. The CLI does not execute the code or query data.
- **Opties vergelijken**, an answer from **Tussendoor** or a free focus asks the configured model for a proposal.
  It receives the question and selected structural facts alongside conversation context. Check proposals against the
  local facts below them. A real record's values require independent evidence. Choosing an option applies nothing.

For an end-to-end check on Linux, install the npm tarball under a temporary prefix. With `tmux`, `git` and opencode 2
on PATH, run `node cli/scripts/opencode-panel-smoke.mjs <prefix>/bin/dpek`. It uses disposable homes, three local
repositories and a loopback model to exercise a busy conversation, side questions, history, pictures and drafts.

## Slice 2: your lessons, the lesson page and the tour

| Command | Does |
|---|---|
| `dpek learn save --file explanation.json [--facts facts.json]` | validates, then keeps the lesson in `~/.config/dpek/learn` (`DPEK_LEARN_HOME` or `XDG_CONFIG_HOME` move it); an invalid explanation saves nothing |
| `dpek learn list [--all]`, `show --id`, `forget --id` | your lessons for this repository (or all), one lesson as JSON, remove one |
| `dpek learn concepts [--mark NAME\|--unmark NAME]` | every concept of your lessons once, and which you marked as learned |
| `dpek learn quiz [--id ID] [--score ID --correct N --of M]` | the questions of a lesson; keeps a score |

The store is yours alone: nothing is written into a repository and nothing is shared with the team. Lessons of other repositories are listed only with `--all`.

In VS Code the **Learn** view (Explorer) lists your lessons and concepts. A lesson opens as one page: the one-sentence summary, then the pictures (Mermaid, drawn by the bundled mermaid, no network), what changed and why with links to the files, who is affected, design choices, risks, a quiz you can click through, and concepts you can mark as learned. **Guided tour** walks through the changed pieces: it opens each file at the line, highlights it and shows the reason with Previous, Next and Stop. Reading only; lessons are written by `/leer`.

## Slices 3 and 4: pictures and orientation

| Command | Gives |
|---|---|
| `dpek learn diagram [--kind architecture\|lineage\|repo\|flow] [--pr\|--branch\|--range] [--json]` | a Mermaid picture built from facts: who calls the changed names and which tests mention them, dbt lineage (of the change, or of the whole repository), the folders, the team flow. `basedOn` says what it was built from; `empty` is true when nothing was found and then nothing is drawn |
| `--idiagram` | pushes a flowchart to iDiagram (your own app, default `https://idiagram.vercel.app`, `DPEK_IDIAGRAM_URL` for another) with a story of scenes (the whole flow, then one scene per changed block) and returns the board link and the Play story link; a port of the legacy client. Only the Mermaid and the scenes are sent. A failure is a result and the Mermaid stays |
| `dpek learn diagram --board board.json [--story story.json]` | the rich path of the legacy client: `POST /boards/build` with an iDiagram board spec (nodes with columns and sample rows, relations) and a story with narration and data; returns the links and the board as Mermaid. Examples in the skill's `references/` |
| `dpek learn level [set junior\|medior\|senior]` | your level: the style the skill writes in (junior: every term and analogies; senior: brief) |
| `dpek learn after-pr [on\|off]` | off by default; when on (or `learn: afterPr: true` in team.yaml) `pr create` and `story finish` end with one line: "Wil je een les van deze wijziging?" |
| `dpek learn flow` | how the team works (story, branch, commits, PR, pipeline, review, merge) from `team.yaml`; generic when there is none |
| `dpek learn glossary` | the repository's own terms: README bullets and headings, dbt models and sources, folders |
| `dpek learn week [--days N]` | your commits and most touched files |
| `dpek learn onboarding` | repository facts, flow, terms and pictures in one bundle |
| `dpek learn item <path>` | one file (definitions, imports, users), a pipeline yaml (stages, jobs, steps), a dbt model (lineage) or a Fabric item folder from git integration |

All of it comes from git and files; Azure DevOps and Fabric are not called. Paste a diagram's `mermaid` into `diagrams` of an explanation and it is drawn on the lesson page.

## Slice 5: the check before you approve

Reading a good explanation mostly gives the feeling of understanding; testing yourself builds it. So the check asks
first and explains after: **predict, look, explain back**, three to five minutes before you approve a pull request.

1. **Predict.** Only the title and the changed files; you write in one sentence what changes and what it touches.
2. **Look.** A picture of the flow after the change with the new step drawn as `[ ?? ]`: you name it. The two or three
   risky pieces (merge or dedup logic, an incremental model, an overwrite, infrastructure or rights) are named.
3. **Explain back.** Three questions (four for a risky change): what it does in one sentence, who notices when it is
   wrong, and a small calculation with rows from the change itself ("3 rows in, order 17 twice: how many in silver?").
4. **Graded against the facts.** What the facts cannot settle is "niet geverifieerd": never right, never wrong.

What you missed comes back after 2 days, 1 week and 3 weeks. A small change or docs only may be skipped; skipping is
counted, never blocked. Nothing goes to the team or a manager.

| Where | How |
|---|---|
| opencode, the dpek panel | **c Check**: the whole check in windows beside the conversation, which stays as it is |
| any chat | `/check [PR or branch]` (the `explain` skill, check mode) |
| VS Code, a lesson | **Eerst zelf** at the top: a picture with a gap and rows to compute through, before the explanation |

| Command | Does |
|---|---|
| `dpek learn check [--pr N\|--branch B\|--range a..b] [--json]` | the facts for the check: title, files, risky pieces, depth (`skip`, `quick`, `full`) and what changed Fabric notebooks read and write |
| `dpek learn check save --file check.json` | keeps a graded check; the missed questions go into the review queue |
| `dpek learn check stats` | per week: checks, skipped, predictions that hit, first answers right. That is the measure that it works: it should rise over the weeks |
| `dpek learn due`, `dpek learn answer --id Q --right\|--wrong` | the review questions due today; right moves it on, wrong starts over |
| `dpek learn week --practice` | ten minutes a week: the review questions, one change of a few weeks ago to explain without help, one thing to do by hand without an agent |
| `dpek learn item <name>.Notebook` | what a Fabric notebook reads and writes (tables and paths, from its PySpark and SQL), with a Mermaid picture |

A lesson (`explanation.json`) may carry `gaps` (a Mermaid picture with `??`, a question, the answer) and `compute`
(columns, 1 to 12 rows, a question, the answer); the VS Code lesson page shows them first, the answers hidden.

## Slice 6: the lesson you look at (iDiagram Learn)

A lesson file shows a change as a guided tour: one step on the screen, one sentence that says what you look at, before
and now side by side. dpek makes the file and keeps what you learned; iDiagram only shows it.

| Command | Does |
|---|---|
| `dpek learn lesson [--pr N\|--branch B\|--range a..b] [--out lesson.json] [--json]` | the blocks of the change on levels (folders, files, changed names), each with its status and its before and after lines, who names a changed name as context, and a tour built from the facts alone |
| `dpek learn lesson --file story.json` | the same with the written story on top: the sentences of the tour, a sentence per block, walk-throughs of a rule with cases. Every block id and every walk is checked; a story that does not fit writes nothing |
| `dpek learn lesson results --file results.json` | keeps the predictions of a lesson (Copy results in iDiagram) as a check; what you missed goes into the review queue (`dpek learn due`) |

Without `--out` the file goes into the dpek folder of the repository's git directory, outside the working tree. Open it in
iDiagram (`DPEK_IDIAGRAM_URL`, else the default app) with `#learn`, Open…, Open JSON: the browser reads the file, nothing is
uploaded. It holds source lines, so it is personal. Who uses a name is a text search, as in `learn change`. A walk-through
is written by the `explain` skill, which computes each run with the real code; dpek checks its shape, not its truth.

## Later slices

the learner profile . The store is per user only; there is no team-shared store.
