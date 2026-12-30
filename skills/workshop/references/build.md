# Build, check and publish a workshop with dpek

## Contents

- The work folder
- One workshop or a series
- Build it yourself
- Screenshots: the register and how to take them
- Crop, frame, cover
- Diagrams and illustrations
- Practice files to download
- Check
- Publish, check live, clean up
- An existing workshop: take it over
- A lesson from a pull request
- Test it again, find old ones

`dpek workshop` does the parts that must be the same every time. The reader has no dpek: nothing below goes on the page,
and `check` refuses a dpek command there. What the page looks like is in the form reference; this is how you make it.

## The work folder

`dpek workshop start --title "<verb + result>"` makes a folder outside the repository with:

- `page.md`: the template of the form. Replace or remove every `<...>`.
- `example.md`: a finished lesson in the form (for a series: a finished overview page). Follow its build-up and tone,
  never its content.
- `images/`, the register of screenshots, and the prefix of its Fabric items (`ws_<slug>_`).

When team.yaml has `workshop.examples`, the answer also names the team's own pages in the form: run the
`dpek wiki read --page "<link>" --out "<file>"` lines it prints and read those pages before you write. They are how this
team writes; where they and `example.md` differ, the team's pages win.

## One workshop or a series

When the user picks a model lesson, finish that lesson first. Approval of a sample covers only that sample. For an
explicit series request, list the targets and check each lesson against the chosen example with
`dpek workshop check --series <slug> --like 01`. Add `--live` to compare published content. Report local, published
and unchecked pages separately. Verify meaning, screenshots, links and working steps yourself. Matching structure alone
does not show that they work. Never publish other pages solely because an example was accepted.

One page when it fits in 6 assignments. More: `dpek workshop series --title "<the series>"` makes the overview page; then each
lesson `dpek workshop start --series <slug> --title "<lesson>"` (numbered 01, 02, ...; a lesson that is only the
preparation: `--nr 00`), and at most one `dpek workshop start --series <slug> --guide` (terms, how the parts connect,
management, problems) and one `--extras` (the page to choose what is optional from).

The page of the series has a table of its parts with their time: keep it right by hand. A series from before that has a
route with a row per lesson: there a publish still puts the lesson in, and leaves the column "Dit gebruik je daarna" alone.

The icons: write `icons/<name>.png` (the names are in the form reference). The first publish of a series uploads them, every next
page uses the same files. Icons a taken-over page already has on the wiki are kept.

## Build it yourself

1. Build in the workspace of the current feature branch, only there: `dpek fabric item create --name <prefix><name> ...`,
   `dpek fabric run --item <prefix><name> --wait`, dbt or code as the workshop teaches it, with made-up practice data.
   Never an ACC or production workspace. A push only to the workshop's own feature branch (when the workshop teaches
   it), never to main or staging; never a merge of a real pull request; no deploy beyond the items with the prefix;
   delete only what the workshop made, with `cleanup` after the user's yes. Write down each command you run: they
   become the steps.
2. Measure the result with dpek (`fabric jobs`, `lakehouse tables`, `sql --query "SELECT COUNT(*) ..."`). Those numbers
   go into "Verwacht resultaat", on top of the page and in the last step, as they came out. A green pipeline alone
   proves nothing about the data.
3. Keep each proof: `dpek workshop record --id <slug> --step 2 --run "<command>" --expect "<count or status>"` (`--step
   result` for the end result). It runs the command and refuses what does not hold. `check` names a number of the
   expected result on top that no recorded command proves.

## Screenshots: the register and how to take them

- Plan each image before you take it: `dpek workshop shot --id <slug> --shot 02-03 --step "Opdracht 3" --evidence "<source,
  workspace, run>"` (`images/02-03.png`). It moves to gemaakt when the file is there, to geplaatst on publish;
  `--status tekst --reason "..."` when text says it better, `--status geblokkeerd --reason "<why; the best real
  alternative>"` when it cannot be made or masked; never a placeholder image. `dpek workshop register --id <slug>` shows
  them all, with the report line you give the user at the end (made, placed live, checked live, text, blocked, open).
- How: `dpek workshop shots --id <slug>` lists the items with portal links. Open each in the browser the user is signed
  in with, through OpenCode Browse (MCP server `browse`; the same tools in the shell: `browse <tool>`): `navigate` opens a
  tab in the background and gives its id, `snapshot` gives the refs, `screenshot` the image. A sign-in page: never sign in
  yourself, also when you have the password; `handoff` the tab and wait. Close your tabs when done. Not connected:
  `status` says what the user must do. Not installed: never install it unasked; use the client's own Chrome extension or
  VS Code's browser tools. No browser at all: write it without screenshots (`--status tekst`) and say so.
- Editor or terminal: capture that one window, never the whole desktop (the client's screenshot tool; on Windows
  PowerShell with PrintWindow), with no user paths, user names or connection strings in view. Real output shown again
  in a clean window to keep those out is registered with `--replayed --evidence "<the run it came from>"`, never as a
  live capture.
- Image and text side by side (an HTML table) only when you checked it at 1280 px and at 360-390 px wide; otherwise one
  below the other.

## Crop, frame, cover

- Browser: 1280 px wide (`emulate` with `viewport`, only in a tab you opened), the page loaded and still (no spinner, no
  hover menu open), then a `screenshot` of the element the step is about (`ref` or `selector`, `scale: "css"`), never the
  whole page. Its `path` must be in a private folder inside the temp folder: save it there, then copy it to `images/`.
  Before it you may outline the target in the page with CSS through `eval` (`outline:3px solid #e8590c;
  outline-offset:2px`) and black out names (`background:#000;color:transparent`), and undo it after. Browse masks nothing
  in an image by itself.
- Afterwards, any capture (browser, editor, terminal): `dpek workshop mark --id <slug> --shot <id> --mask x,y,w,h ...
  --box x,y,w,h --crop x,y,w,h` (pixels of the capture). `--mask` is a solid black box, gone from the pixels; `--box` is
  the one orange frame round what the reader clicks; `--crop` keeps only what the step shows. It starts from
  `<id>.orig.png` each time, so you can redo it; that original stays on this PC and is never referenced or uploaded.
- Cover: the workspace name, the tenant, e-mail addresses, personal names and anything of another team. Then look at the
  image yourself: anything still readable that should not be: mark again, or `--status geblokkeerd`.
- At most one frame per image, no arrows or text drawn on it: the step's text and the caption say what to do.

## Diagrams and illustrations

- An explanatory diagram is called so: it is not a lineage capture.
- A handmade diagram (draw.io, Excalidraw): keep the editable source next to the PNG in `images/`, export PNG.
- A generated illustration: only on the overview page of a series, as a picture of the idea, never as proof of a step;
  no text, numbers, logos or screens in it, and the alt text says it is an illustration.

## Practice files to download

Put the files of a lesson in `solution/` of its work folder, as they are after the lesson: a file with a sign-in
(`profiles.yml`, `.env`, a key) is refused. Link them under "Vooraf nodig", as the template does: the text
"Optioneel: download het oefenpakket" with `solution.zip` as its target. Publish uploads them as one zip whose name
follows the files and points the link at it. `check` says when a file of
the download is not named on the page: everything in it is on the page too, as a code block at the step that uses it.

## Check

`dpek workshop check --id <slug>` gives one line per thing it looked at.

- ✗: the page would be broken, unfinished or unsafe on the wiki: a `<...>` left, an image that is missing or not in the
  register, a fold or a `<div>` the wiki shows wrongly, an unknown icon, a dpek command for the reader. Publish refuses it. Fix every one.
- !: the page differs from the form: no small line on top, an assignment that is open, outside its frame,
  without a tooltip or without an expected result, a block with a style of its own, an image without a caption, no link to the next lesson. Fix each one too; one that must stay: tell the user
  why in one line.
- A page in an older form ("Stap N" in a fold, or a `## Stap N:` heading) is checked as it was then. Rewrite it in the form
  when you change more than a detail.

## Publish, check live, clean up

1. `dpek workshop pull --id <slug>` before you change a page that is already live: you work from the live text, and
   publish stops when the page changed on the wiki since (`--overwrite` only after the user's yes).
2. `dpek workshop publish --id <slug>` uploads the images and shows the diff. The user asked for it: publish in the same
   turn with `--publish`, which adds the row to the `/Workshops` index (the page of a series goes before its
   lessons).
3. Open the live page at 1280 px and at 360-390 px: images and icons load, every assignment is closed, a tooltip shows on hover, each fold opens
   and closes with Enter and Space, Mermaid draws, code copies, old and new links work, nothing runs off the side. Then
   `dpek workshop shot --id <slug> --shot <id> --status gecontroleerd` for each image you saw.
4. Ask the user whether the Fabric items may go: `dpek workshop cleanup --id <slug>` lists them, `--yes` after their yes.

## An existing workshop: take it over

Pages already on the wiki keep their paths (links from elsewhere use them): `dpek workshop series --title "<series>"
--page <its page>`, and per lesson `dpek workshop start --series <slug> --nr NN --title "<lesson>" --page <its page>`,
then `dpek workshop pull --id <slug>` and rewrite from that live text, never from an old export. Keep headings, anchors,
links and exercise numbers: publish stops when the new text drops one; a renamed heading keeps its old anchor as
`<a id="..."></a>`, and `--allow-removed` only after the user's yes.

## A lesson from a pull request

"Maak een les van PR 42": `dpek workshop start --pr 42 --title "<what the reader does with it>"` (`--series <slug>` for
a lesson) keeps the facts in `change.json`. Teach the one thing a colleague does differently now, not the diff: a new
macro is a lesson, a renamed variable is not. Nothing to learn in it: say so and make no page. Build it yourself as above.

## Test it again, find old ones

- `dpek workshop stale`: the published pages tested long ago, with another dbt version, or changed outside dpek.
- `dpek workshop retest --id <slug>` lists the recorded commands; read them, then `--yes` runs them in this folder, on
  the feature branch. All hold: dpek keeps today as the day it was tested. One workshop of one page shows that date in
  its line on top: publish it. A lesson shows no date: the page of its series does, so put the day of its oldest lesson
  there, with what was tested when that was not everything. One fails: the date stays; correct the page and its
  pictures from what you see now, never the expectation alone.
