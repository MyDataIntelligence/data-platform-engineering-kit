# A workshop for the wiki (/workshop)

## Contents

- The team's way, not the tool
- One workshop or a series
- Steps
- The page: story line and form
- Images: which, how, and the register
- Crop, frame, cover
- Diagrams and illustrations
- The wiki's HTML
- An existing workshop: take it over
- Publish, check live, clean up
- A lesson from a pull request
- Test it again, find old ones
- A classroom session (slides, run sheet, invitation)

A workshop teaches a colleague one thing of the team's platform by doing it: a dbt model, a file ingest, a pipeline.
The reader has no dpek: every step, check and clean-up on the page uses what the reader has (the Fabric portal, git,
dbt, SQL); `dpek workshop` is only how you build and publish it, and `check` refuses a dpek command on the page.
It is a tutorial: the end result is shown first, every step ends in something the reader sees, there are no choices,
and it must work every time. You build what it describes yourself first, so the screenshots and the numbers are real.

## The team's way, not the tool

A workshop shows how this team uses the tool, not the tool in general: that is in its own docs. Readers know a little of it.

1. Read first how it goes here: the repository (project file, folders, YAML files, macros), the pipeline YAML, `dpek
   guidelines show`, the wiki. Name the file and line each fact comes from; what you cannot find, ask the user. Never fill
   it in from general knowledge.
2. The overview page has "Werkwijze": a Mermaid row from what you change to what the pipeline makes of it, 3 to 5 boxes
   (`A[Bestand aanpassen<br/>.sql of .yml] --> B[Pull request]`), under a title that says what it shows ("Van bestand naar
   tabel"), and a table with the detail. The row is a slide.
3. The lessons follow the work of a colleague: make the first model, fill in the YAML, change a file and open the pull
   request, set the schedule. One lesson is one such task, in the team's own folders and names, with synthetic data.
4. Theory only as far as the task needs it.
5. Titles say what is there: "Model maken", "Planning instellen". No "Zo gaan we het doen", no question, no slogan.

## One workshop or a series

One page when it fits in 6 steps. More (dbt from model to test to docs, an ingest from file to table to report): a series.
`dpek workshop series --title "<the series>"` makes the overview page (the route); then each lesson
`dpek workshop start --series <slug> --title "<lesson>"` (numbered 01, 02, ...) and at most one
`dpek workshop start --series <slug> --guide` (the reference: terms, how the parts connect, management, problems).
A lesson is one page with one result; the next lesson starts where it ended. Preparation (rights, tools, a workspace) is
not a lesson of its own: it goes under Vooraf nodig of lesson 01.

## Steps

1. `dpek workshop start --title "<verb + result>"` (or a lesson, above) makes the work folder outside the repository with
   `page.md` from the team's template, `images/`, the register and the prefix of its Fabric items (`ws_<slug>_`).
2. Build it in the workspace of the current feature branch, only there: `dpek fabric item create --name <prefix><name> ...`,
   `dpek fabric run --item <prefix><name> --wait`, dbt or code as the workshop teaches it, with synthetic practice data.
   Never an ACC or production workspace. A push only to the workshop's own feature branch (when the workshop teaches
   it), never to main or staging; never a merge of a real pull request; no deploy beyond the items with the prefix;
   delete only what the workshop made, with `cleanup` after the user's yes. Write down each command you run: they
   become the steps.
3. Measure the result with dpek (`fabric jobs`, `lakehouse tables`, `sql --query "SELECT COUNT(*) ..."`). Those numbers
   go under the expected results and under Result, as they came out. A green pipeline alone proves nothing about the data.
   Keep each proof: `dpek workshop record --id <slug> --step 2 --run "<command>" --expect "<count or status>"` (`--step
   result` for the end result). It runs the command and refuses what does not hold; `check` names a number nobody proved.
4. Plan the screenshots in the register before you take them (below), then take them, then write `page.md`.
5. `dpek workshop check --id <slug>`: fix every ✗ line, then check again.
6. Publish and check live (last section).

## The page: story line and form

- Below the meta line: "Op deze pagina ga je ..." (what the reader does and ends with, in one sentence).
- Begrippen, before step 1 of every lesson: the idea in one or two sentences, 2 to 5 key concepts the
  assignment needs (seed, model, macro; what it is in one sentence, and where the reader meets it), and only when something
  is hard one `###` part of at most 80 words with a small example. Check each definition against the tool's own docs. At
  most 200 words: more goes in the guide.
- Each step: a bold UI label for what to click, one action per line (at most 7), the image right after the line it shows,
  `> **Let op:**` only for a real trap, and always `> **Verwacht resultaat:**` (what the reader sees, with the number).
- Result: the measured values as a table (a table sample and an SQL query with their outcome), then a screenshot of
  those values. Extra oefening: one task, the answer in `<details><summary>Toon het antwoord</summary>`, a blank line
  after `</summary>` and after `</details>`, and nothing in the visible part that gives the answer away.
- Solution (every lesson of a series): put the files as they are after the lesson in `solution/` of the work folder, no
  `profiles.yml` or `.env`, and link to `solution.zip` ("Download de uitwerking") under Als het misgaat, with where they go and
  the command to run. Publish uploads them as one zip; who is not done in time goes on with it.
- Verder starts with "In de volgende les gaan we aan de slag met ...:" and a link to the next lesson in a series; the last lesson
  points to the guide. 600 to 1200 words per page. Alt text says what you see.

## Images: which, how, and the register

- Which: the end result always, a button or menu that is hard to find, a state the reader must recognise. A command or its
  output is text in a code block; a picture of an editor or terminal window only where the reader must recognise it,
  and then the same text in a code block below it. 4 to 8 per page.
- Register: `dpek workshop shot --id <slug> --shot 02-03 --step "Stap 3" --evidence "<source, workspace, run>"` for each
  planned image (`images/02-03.png`). It moves to gemaakt when the file is there, to geplaatst on publish;
  `--status tekst --reason "..."` when text says it better, `--status geblokkeerd --reason "<why; the best real
  alternative>"` when it cannot be made or masked; never a placeholder image. `dpek workshop register --id <slug>` shows
  them all, with the report line you give the user at the end (made, placed live, checked live, text, blocked, open).
- How: `dpek workshop shots --id <slug>` lists the items with portal links. Open each in the browser the user is signed in
  with, through OpenCode Browse (MCP server `browse`; the same tools in the shell: `browse <tool>`): `navigate` opens a tab in
  the background and gives its id, `snapshot` gives the refs, `screenshot` the image. A sign-in page: never sign in yourself,
  also when you have the password; `handoff` the tab and wait. Close your tabs when done. Not connected: `status` says what the
  user must do. Not installed: never install it unasked; use the client's own Chrome extension or VS Code's browser tools. No
  browser at all: write it without screenshots (`--status tekst`) and say so.
- Editor or terminal: capture that one window, never the whole desktop (the client's screenshot tool; on Windows
  PowerShell with PrintWindow), with no user paths, user names or connection strings in view. Real output shown again
  in a clean window to keep those out is registered with `--replayed --evidence "<the run it came from>"`, never as a
  live capture.
- Size: `![alt](images/02-03.png =480x)` for a detail, `=800x` for a full screen. Image and text side by side (an HTML
  table) only when you checked it at 1280 px and at 360-390 px wide; otherwise one below the other.

## Crop, frame, cover

- Browser: 1280 px wide (`emulate` with `viewport`, only in a tab you opened), the page loaded and still (no spinner, no hover
  menu open), then a `screenshot` of the element the step is about (`ref` or `selector`, `scale: "css"`), never the whole page.
  Its `path` must be in a private folder inside the temp folder: save it there, then copy it to `images/`. Before it you may
  outline the target in the page with CSS through `eval` (`outline:3px solid #e8590c; outline-offset:2px`) and black out names
  (`background:#000;color:transparent`), and undo it after. Browse masks nothing in an image by itself.
- Afterwards, any capture (browser, editor, terminal): `dpek workshop mark --id <slug> --shot <id> --mask x,y,w,h ...
  --box x,y,w,h --crop x,y,w,h` (pixels of the capture). `--mask` is a solid black box, gone from the pixels; `--box` is
  the one orange frame round what the reader clicks; `--crop` keeps only what the step shows. It starts from
  `<id>.orig.png` each time, so you can redo it; that original stays on this PC and is never referenced or uploaded.
- Cover: the workspace name, the tenant, e-mail addresses, personal names and anything of another team. Then look at the
  image yourself: anything still readable that should not be: mark again, or `--status geblokkeerd`.
- At most one frame per image, no arrows or text drawn on it: the step's text says what to do.

## Diagrams and illustrations

- Mermaid in `::: mermaid` blocks: `graph LR` or `graph TD` (not `flowchart`), `-->` arrows, short labels, at most ~10
  nodes. Call an explanatory diagram so: it is not a lineage capture.
- A handmade diagram (draw.io, Excalidraw): keep the editable source next to the PNG in `images/`, export PNG.
- A generated illustration: only on the overview page of a series, as a picture of the idea, never as proof of a step;
  no text, numbers, logos or screens in it, and the alt text says it is an illustration.

## The wiki's HTML

Markdown first. HTML the wiki shows: `<details>`/`<summary>` (blank line after `</summary>` and after `</details>`),
`<br/>` inside a table cell, `<kbd>` for keys, `<span style="color:...">` or `<font color="...">` for a colour (a name or
`rgb()`, or escape `\#` in a hex code), `<u>`, `<del>`, `<ins>`, `<sup>`, `<sub>`, `<small>`, `<center>`, a `<table>` for
image beside text, `<video src="..." controls>`, and an `<iframe>` only inside `::: video` ... `:::`. Not shown or run:
`<script>`, `<style>`, forms, other iframes, SVG: `check` refuses them. Wiki-only: `[[_TOC_]]` (first one only, upper
case), `[[_TOSP_]]` (the child pages), `$...$` maths, `- [ ]` task lists. A heading's anchor is its text in lower case,
spaces and punctuation as `-`: `## Stap 2: Draai het` is `#stap-2-draai-het`.

## An existing workshop: take it over

Pages already on the wiki keep their paths (links from elsewhere use them): `dpek workshop series --title "<series>"
--page <its page>`, and per lesson `dpek workshop start --series <slug> --nr NN --title "<lesson>" --page <its page>`, then
`dpek workshop pull --id <slug>` and rewrite from that live text, never from an old export. Keep headings, anchors, links
and exercise numbers: publish stops when the new text drops one; a renamed heading keeps its old anchor as
`<a id="..."></a>`, and `--allow-removed` only after the user's yes.

## Publish, check live, clean up

1. `dpek workshop pull --id <slug>` before you change a page that is already live: you work from the live text, and
   publish stops when the page changed on the wiki since (`--overwrite` only after the user's yes).
2. `dpek workshop publish --id <slug>` uploads the images and shows the diff. The user asked for it: publish in the same
   turn with `--publish`, which adds the row to the `/Workshops` index, or for a lesson the row to the route of its series
   (the series page goes first).
3. Open the live page at 1280 px and at 360-390 px: images load, steps in order, Mermaid draws, answers open and close
   with Enter and Space, code copies, old and new links work, nothing runs off the side. Then `dpek workshop shot --id <slug> --shot <id> --status gecontroleerd` for each image you saw.
4. Ask the user whether the Fabric items may go: `dpek workshop cleanup --id <slug>` lists them, `--yes` after their yes.

## A lesson from a pull request

"Maak een les van PR 42": `dpek workshop start --pr 42 --title "<what the reader does with it>"` (`--series <slug>` for a
lesson) keeps the facts in `change.json`. Teach the one thing a colleague does differently now, not the diff: a new macro is
a lesson, a renamed variable is not. Nothing to learn in it: say so and make no page. Build it yourself as in Steps.

## Test it again, find old ones

- `dpek workshop stale`: the published pages tested long ago, with another dbt version, or changed outside dpek.
- `dpek workshop retest --id <slug>` lists the recorded commands; read them, then `--yes` runs them in this folder, on the
  feature branch. All hold: the date on the page is today's, publish it. One fails: the date stays; correct the page and its
  pictures from what you see now, never the expectation alone. Never type the date by hand.

## A classroom session

"Maak de presentatie voor de workshop", "dia's", "PowerPoint", "ik geef deze workshop als training": `dpek workshop session
--series <slug> --start 09:30`. `dpek workshop list` has the slug. The series is on the wiki but not in that list: take it over
first (An existing workshop: take it over), never write the slides by hand. It reads the wiki; it publishes and commits nothing.

1. The lessons are live first: the slides take their text, pictures and links from the wiki (`--draft`: from the work folders).
2. The first run makes `session.json`. Slides hold keywords in the right order, never a sentence: at most 6 words a line, no
   full stop, no "je"/"wij", no slogan ("CSV → tabel", "schema.yml invullen", "PR openen"). The sentences of the wiki go to
   the notes by themselves; `answer` and `say` are notes too. No number that is not on the page.
3. The wiki is the workshop; the slides only present it and point the way, so nothing is on a slide that is not on the
   wiki. The same command again makes the PowerPoint (title, programme, structure of the workshop, way of working, then
   three slides a lesson: key concepts, assignment, discussion), the run sheet and the invitation. In the team's own style when team.yaml `workshop.slides` or `--template <file>` names their
   PowerPoint; the user has one and it is not set: ask for the file, never imitate a house style.
4. Look at every slide, fix each `!` line, and give the user the three files. The answers are in the notes and the run
   sheet: never put those on the wiki, and never send the invitation yourself.

Never invent a step, a number or a screenshot: what you did not run is left out.
