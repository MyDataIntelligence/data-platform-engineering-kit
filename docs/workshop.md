# Workshops for the wiki

The reader of a workshop has no dpek: the page uses only the Fabric portal, git, dbt and SQL, and `check` refuses a
`dpek` command on it. dpek is the author's tool.

`/workshop` (any chat) makes a hands-on workshop for the team's Azure DevOps wiki: one thing of the platform learned by
doing it, such as a dbt model or a file ingest, in one form, with screenshots of what was really built and the
measured result. The agent writes it with the `workshop` skill; `dpek workshop` does the parts that must be the same
every time.

## The skill, with or without dpek

`skills/workshop/` holds everything an agent needs to write a workshop in the form: the rules (`references/form.md`),
the templates and a finished lesson and overview page to follow (`assets/`, Dutch and English), and how dpek builds,
checks and publishes one (`references/build.md`, `references/session.md`). The folder stands on its own: copied into the
skills folder of any client, it works without the dpek CLI too. The agent then writes the pages as Markdown files and
checks the form by hand. dpek reads its templates and examples from that same folder, so there is one source.

The form comes from how a team writes its lessons: assignments in a frame that open one at a time, a green line with the
expected result, an info icon with an explanation behind every difficult concept, a second route in a fold, code on the page
beside the download, and a handover from one lesson to the next.

## How it goes

1. `dpek workshop start --title "<verb + result>"`: a work folder in `<config home>/workshops/<slug>` (never in the
   repository) with `page.md` from the template in the team language, `example.md` (a finished page in the form, to
   follow), `images/`, and the prefix `ws_<slug>_` that every Fabric item of this workshop gets. With
   `workshop.examples` in team.yaml (wiki pages in the team's own form, as links or paths) the answer names them with the
   `dpek wiki read` command for each: the agent reads them before it writes. Nothing of a team's wiki is in dpek.
2. The agent builds it in the workspace of your feature branch, only there, with synthetic practice data, and measures
   the result with dpek. It pushes only to that feature branch (when the workshop teaches a push), never to main or
   staging; it never merges a real pull request, deploys nothing beyond the workshop's items, and deletes only those,
   after your yes.
3. `dpek workshop shots --id <slug>`: the workshop's items in that workspace, each with its portal link and a file name.
   The agent opens them in the browser **you** are signed in with (it never signs in itself): OpenCode Browse, which
   drives your own Chrome with your sign-in, or the browser of the client. It takes the screenshots and
   covers the workspace name, the tenant and personal names. Without a browser it writes the workshop without screenshots
   and says so.
   Each screenshot is planned first in the register (`dpek workshop shot`, `dpek workshop register`): its step, where
   it comes from, and its status (gepland, gemaakt, geplaatst, gecontroleerd, or tekst / geblokkeerd with a reason).
4. `dpek workshop check --id <slug>`: the form. A ✗ line stops the publish: what would be broken, unfinished or unsafe
   on the wiki, such as a part of the template that is not filled in or an image that is not in the register. A ! line
   is where the page differs from the form; it does not stop the publish, and the agent fixes it or says why it stays.
5. `dpek workshop publish --id <slug> [--parent /Workshops] [--wiki W]`: the diff, and the names the images will get.
   `--publish` uploads the images to the wiki's `.attachments`, writes the page `/Workshops/<title>`, and adds or updates
   its row in the index page `/Workshops` (made when it is not there). Each write goes through `dpek wiki update` and
   `dpek wiki attach`, with their rules: a page the agent picked itself is written after your yes (`--confirmed`).
   A page that is already live is first fetched with `dpek workshop pull --id <slug>` (the old `page.md` stays as
   `page.md.bak`). Publish stops when the live page changed since the last publish or pull; `--overwrite` skips that.
6. The agent opens the live page at 1280 px and at 360-390 px wide and marks each image `gecontroleerd`.
7. `dpek workshop cleanup --id <slug>` lists the Fabric items with the prefix; `--yes` deletes them through
   `dpek fabric item delete`, after your yes.

## One workshop or a series

A topic that does not fit in 6 assignments becomes a series: `dpek workshop series --title "<series>"` makes the overview page
`/Workshops/<series>` with a table of its parts and their time. Each lesson, `dpek workshop
start --series <slug> --title "<lesson>"`, is `/Workshops/<series>/NN <lesson>` (`--nr 00` for a lesson that is only the
preparation); its publish waits until the series page is live. A series page from before that has a route with a row per
lesson (Les, Duur, Je eindigt met, Dit gebruik je daarna): there a lesson's publish still adds its row, with its time and
expected result, and leaves the last column to the author. `dpek workshop start --series <slug> --extras` adds the page
to choose what is optional from. `dpek workshop start --series <slug> --guide` adds the reference page `Handleiding` (terms, how
the parts connect, management, problems). All items of a series share one prefix, so `cleanup` removes them together.

## Check a series

```sh
dpek workshop check --series practice --json
dpek workshop check --series practice --like 01
dpek workshop check --series practice --live --wiki team.wiki --json
```

The local check covers the overview, all known lessons, the guide and extras. It continues when a draft is missing.
It lists gaps in lesson numbering, validation errors, remarks and screenshot registers. The register records what
the author marked as made, placed, checked or blocked. Read open items even if the form passes.

Choose a model lesson with `--like 01`. DPEK compares collapsed assignments, tooltips, expected outcomes, images
and filled answers in the local Markdown. If every assignment has an element in the example, each assignment needs
it. Otherwise DPEK checks for it once per lesson. The check allows different wording, subjects and assignment counts.
An unreadable example or a structural gap is reported. Verify the actual lesson content separately.

The live check also reads the wiki tree once and one page per local work folder. It flags pages without a folder.
`source` compares local Markdown with the last pull or publish. `live` compares wiki text with its own baseline
because publishing replaces paths. An older folder can lack a baseline. Preserve local edits before pulling.
Missing lessons, gaps, local errors or an incomplete live comparison give a nonzero exit after the report.
The check never uploads files, replays a command, or verifies a browser rendering.

## Testing again

`dpek workshop record --id <slug> --step <N|result> --run "<command>" --expect "<count or status>"` runs a command of the
workshop and keeps it with what its output must hold (1.204, 1,204 and 1204 are the same number). `dpek workshop retest --id
<slug>` lists them; `--yes` runs them again in your folder, stops at the first that fails, and keeps today as the day it was
tested only when all hold: in "Laatst getest" of a page that has that line (one workshop of one page), else with the work
folder. A lesson shows no date of its own; the page of its series does. The commands run in your own shell: read the list first. `dpek workshop stale [--days 90]` names the
published pages that need a look. All of it is in the work folder of the author (`steps.json`), so on the author's PC.

## A lesson from a pull request

`dpek workshop start --pr <N|url> --title "<what the reader does with it>"` starts a lesson with the facts of that change
(`change.json`, from `dpek learn change`). The lesson teaches what a colleague does differently now, not the diff.

## A classroom session

`dpek workshop session --series <slug> [--start 09:30] [--pause 15] [--slack 15] [--draft]` turns a series into a session. The
first run makes `session.json` in `<work folder>/session/`, where the agent writes a question, its answer and what the
facilitator says per lesson; the next run checks it and makes:

- **The PowerPoint** (ordinary text boxes, so you can change it). The wiki is the workshop; the slides present it. The title;
  the programme with times; the structure of the workshop (start page, lesson, assignment, extra assignment, answer and
  solution, each at its place on the page, with links); the way of working as one row of boxes; then three slides a lesson:
  key concepts, the assignment (steps in order, a real screenshot, end result, extra assignment, link) and the discussion
  (question, solution, next lesson); and the end of the workshop. The answers and where it gets stuck are in the notes.
  The key concepts come from the tooltips of a lesson that name one ("Een seed is een ..."), at most five; the assignment
  slide has the assignments of the page with their last screenshot.
- **The run sheet**: the times, from the time of each lesson, with explanation, discussion, a break after 75 minutes and slack.
- **The invitation**: what to check beforehand, from Vooraf nodig. dpek sends nothing.

**Keywords only.** A line on a slide has at most 6 words and no full stop, a question at most 9: the command refuses more. The
sentences of the wiki, the answers and what the facilitator says are in the notes below the slide. A number that is not on
the lesson's page is refused. The pictures are the lesson's own screenshots, from `images/` in the
work folder or else from the wiki; a lesson without one is named.

**The team's own style**: `workshop.slides` in team.yaml (a path in the repository), or `--template <file>`, names a .pptx or
.potx. Its master, logo, background, fonts and colours are kept, its example slides are left out, and the slides use its
"Title Only" layout, and its title slide for the first and the last. A light main colour (yellow) is used for areas with dark
letters, never for letters. It must be widescreen (16:9).

**The practice files of a lesson**: the files as they are after it, in `solution/` of its work folder, and the link
`[Optioneel: download het oefenpakket](solution.zip)` under "Vooraf nodig". `publish` uploads them as one zip whose name
follows the files. A file with a sign-in (`profiles.yml`, `.env`, a key) is refused, and `check` says when a file of the
download is not named on the page: everything in it is on the page too, as a code block. The slide links to the lesson
page, where the download is.

## About the team's way

A series is about how the team uses a tool, not about the tool. A page of a series may have a section "Werkwijze": a Mermaid
row under a title of its own (`A[Bestand aanpassen<br/>.sql of .yml] --> B[Pull request] --> ...`), from what you change to
what the pipeline makes of it. It is a slide as it is.

## Crop, frame and cover

`dpek workshop mark --id <slug> --shot <id> [--mask x,y,w,h]... [--box x,y,w,h] [--crop x,y,w,h]` works on any PNG
(browser, editor, terminal): a solid black box over each name (the pixels are replaced, nothing is blurred), one orange
frame round what the reader clicks, and the crop. It always starts from `<id>.orig.png`, which stays on this PC. In the
browser the agent can also outline and black out with CSS before the capture; OpenCode Browse takes a screenshot of one
element but covers nothing by itself: what is on the page is in the image.

## The wiki's HTML

`check` refuses `<script>`, `<style>`, forms, SVG and an `<iframe>` outside `::: video`, and says when a colour of digits
only (`#000000`) would become a work-item link. What the wiki shows follows its Markdown guidance
(https://learn.microsoft.com/azure/devops/project/wiki/markdown-guidance); the list is in the skill reference.

## Taking over pages that are already on the wiki

`--page <wiki path>` on `series` and `start` takes over an existing page: its path stays, so links from elsewhere keep
working. Then `dpek workshop pull --id <slug>` and rewrite from the live text. Publish stops when the new text drops a
heading (the wiki's anchor), an `<a id>` anchor or a link of the live page; `--allow-removed` passes after your yes.
`dpek workshop register` ends with the report: made, placed live, checked live, text on purpose, blocked, and what is open.

## The form

A page has no title line: the wiki shows the page's name. The layout is fixed: five HTML blocks with their style (frame,
indent, green line, route label, fold) and four icons (info, globe, monitor, image), the same on every page. More icons
of the same set are there for a page that needs one. A lesson, from
top to bottom:

| Part | Holds |
| --- | --- |
| `<small><training> · Les 2 van 3 · 15 min</small>` | where the reader is and how long it takes |
| Two or three sentences | what the reader made in the previous lesson, with a link, and what they do now |
| Green line: `**Verwacht resultaat:**` | what stands at the end, with the value or the count from the checked run |
| `## Vooraf nodig` | what is used again or needed, the preparation of the second route in a fold, the optional download |
| `Opdracht 1` .. `Opdracht 6` | each a closed fold in a frame. "In deze opdracht ...", parts `### 1.1`, at most 7 actions each; the route label with its icon and the other route in a fold; ends with a green line |
| `## Einde van training 1` | only in the last lesson of a part |
| `Extra opdracht · ... (optioneel)` | a frame with one task, its answer in a fold under "Antwoorden" |
| `## Verder` | what the reader has now, and the next lesson with its link, at most 3 links |

**Tooltips.** Every difficult concept has an info icon with one or two sentences, right behind the word where a lesson first
uses it. `check` says when an assignment has none.

The page of a series: what you do and with which example, a small line with level and time, the link to the first lesson, "Wat
ga je leren?" (a table with the time per part), "Wat heb je nodig?", folds with the downloads, why we use it and how the routes
differ, the manuals for who skips the workshop, and `<small>Laatst getest: ...</small>`. One workshop of one page has
level and time on top and that last line at the end.

**The icons.** In a work folder a page says `icons/info.png`. `publish` uploads each icon once per series and points every page at
it; `pull` turns the addresses back. Icons that a page already has on the wiki, also under a team's own name, are kept. They
are Lucide icons (ISC, partly MIT), all in one grey; an emoji is refused. A new one is a section in
`skills/workshop/assets/icons.md` (name, use, a 64 x 64 PNG as base64) and a row in the table of `references/form.md`; the licence ends every page that shows one, as a comment.

Under each image stands its caption, `<small><em>...</em></small>`: what to look at, and what has another name in the
example than with the reader. A command and its output are text in a code block with its language.

300 to 3000 words and 2 to 24 images are said when a page is outside them, never refused: the reader has one assignment open
at a time. An image is a PNG in `images/`, about 1000 px wide and under 250 KB, with alt text of at most 155 characters
that says what you see, shown at `=580x` (a screen) or `=360x` to `=440x` (a menu). A picture of an editor or terminal window
(that window only, no user paths or connection strings) only where the reader must recognise it. Real output shown again in a
clean window is registered as replayed (`dpek workshop shot --replayed`) with the run it came from. Mermaid in `::: mermaid`
with `graph LR|TD` (the wiki does not show `flowchart`). A handmade diagram keeps its editable source next to the PNG. A
generated illustration only on the page of a series, as an idea, never as proof, with no text, numbers, logos or screens in it.

The rules in full, and how to cut a repository into lessons: `skills/workshop/references/form.md`. The form follows
Diátaxis for tutorials (https://diataxis.fr/tutorials/) and for reference (the guide), Google's guidance on images
(https://developers.google.com/style/images) and GitHub's on screenshots
(https://docs.github.com/en/contributing/writing-for-github-docs/creating-screenshots).

### Pages in an older form

Until 1.4.0 a step was a fold "Stap N" with the first one open, under a bold line on top; until 1.1.2 a `## Stap N:` heading
between fixed sections. Both are still read by publish, the slides and a retest, and `check` checks them as it did then, so
they pass as before. A new page is written in the form above.

## Limits

- A tooltip opens on hover: not on a phone or with the keyboard. What the reader needs for an action is therefore in the text.
- The portal links of a notebook follow the form dpek uses elsewhere; those of other item types follow the same pattern
  and are marked as not verified, with the workspace list as the link that always works.
- Whether an upload with a name that is already in `.attachments` replaces it is not verified: publish a changed
  screenshot under a new file name to be sure.
- The screenshots need a browser the agent can drive with your sign-in: [OpenCode Browse](https://opencode.ai/product/browse)
  (opencode, Claude Code, Codex, VS Code with Copilot; see below), else Claude Code's Chrome extension or its own browser, or VS
  Code's browser tools with the signed-in tab shared with the agent. Never a browser profile with a saved session
  file: that file signs in as you for whoever reads it.

## The browser: OpenCode Browse

Workshops and demos take their screenshots through OpenCode Browse: an extension in your own Chrome (or Edge) and a small program
beside it. dpek does not install it. Once, on your PC:

1. Add the extension OpenCode Browse from the Chrome Web Store.
2. Run `npm i -g @opencode/browse` and then `browse install`: it adds the MCP server to the agents you choose and pairs the
   extension. (The extension's own page offers an install script that does the same.)
3. Restart the agent. `browse status` says what is missing.

The agent works in tabs it opens itself. To let it use a tab of yours: the extension's button on that tab; the same button takes
it back. At a sign-in the agent hands the tab to you, and goes on after your click on Continue.

The extension can read and control the pages of an agent's tabs with your sign-in. On a PC of your employer: ask first whether that is
allowed. It writes files only in the temp folder, so the agent copies a screenshot to the workshop from there.
