# Workshops for the wiki

The reader of a workshop has no dpek: the page uses only the Fabric portal, git, dbt and SQL, and `check` refuses a
`dpek` command on it. dpek is the author's tool.

`/workshop` (any chat) makes a hands-on workshop for the team's Azure DevOps wiki: one thing of the platform learned by
doing it, such as a dbt model or a file ingest, in one fixed form, with screenshots of what was really built and the
measured result. The agent writes it with the `explain` skill (its reference `workshop.md`); `dpek workshop` does the
parts that must be the same every time.

## How it goes

1. `dpek workshop start --title "<verb + result>"`: a work folder in `<config home>/workshops/<slug>` (never in the
   repository) with `page.md` from the template in the team language, `images/`, and the prefix `ws_<slug>_` that every
   Fabric item of this workshop gets.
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
4. `dpek workshop check --id <slug>`: the form. A ✗ line stops the publish; so does an image that is not in the register.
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

A topic that does not fit in 6 steps becomes a series: `dpek workshop series --title "<series>"` makes the overview page
`/Workshops/<series>` with a route table (Les, Duur, Je eindigt met). Each lesson, `dpek workshop start --series <slug>
--title "<lesson>"`, is `/Workshops/<series>/NN <lesson>`; a lesson's publish adds its row to the route, and waits until
the series page is live. `dpek workshop start --series <slug> --guide` adds the reference page `Handleiding` (terms, how
the parts connect, management, problems). All items of a series share one prefix, so `cleanup` removes them together.

## Testing again

`dpek workshop record --id <slug> --step <N|result> --run "<command>" --expect "<count or status>"` runs a command of the
workshop and keeps it with what its output must hold (1.204, 1,204 and 1204 are the same number). `dpek workshop retest --id
<slug>` lists them; `--yes` runs them again in your folder, stops at the first that fails, and puts today in "Laatst getest"
only when all hold. The commands run in your own shell: read the list first. `dpek workshop stale [--days 90]` names the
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

**The solution of a lesson**: the files as they are after it, in `solution/` of its work folder, and the link
`[Download de uitwerking](solution.zip)` on the page. `publish` uploads them as one zip whose name follows the files. A file
with a sign-in (`profiles.yml`, `.env`, a key) is refused. The slide links to the lesson page, where the download is.

## About the team's way

A series is about how the team uses a tool, not about the tool. Its overview page has "Werkwijze": a Mermaid row under a title
of its own (`A[Bestand aanpassen<br/>.sql of .yml] --> B[Pull request] --> ...`), from what you change to what the pipeline
makes of it, taken from the repository and the pipeline YAML. It is a slide as it is. A table below it (Onderdeel, Zelf,
Pipeline) has the detail. `check` says when the row is missing.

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

| Section | Holds |
| --- | --- |
| `# Workshop: <verb + result>` | at most 60 characters; below it `> Duur · Niveau · Laatst getest` |
| Op deze pagina ga je ... | one sentence below the meta line: what you do on this page |
| Wat je bouwt | 2-3 sentences and a screenshot of the end result |
| Wat je leert | 3-5 things, each a verb you can check |
| Vooraf nodig | rights, tools, a branch with its own workspace; each checked with one command |
| Begrippen | the idea, 2 to 5 key concepts in a table (Begrip, Wat het is, In deze les), and one hard part explained when there is one; at most 200 words |
| Stap 1..6 | at most 7 actions each, one per line, the UI label in bold; `> **Let op:**` for a trap; each step ends with `> **Verwacht resultaat:**` |
| Resultaat | the measured values as a table (a table sample, an SQL query), then a screenshot of them: a green pipeline alone proves nothing |
| Extra oefening | one task, the answer in `<details>` with a blank line after `</summary>` and after `</details>` |
| Als het misgaat | a table message, cause, fix: at most 5 rows |
| Opruimen | what the reader removes and how, in the portal or with git, dbt or SQL; what stays for the next lesson |
| Verder | in a series first "In de volgende les gaan we aan de slag met ..." with the link; at most 3 links |

600 to 1200 words and 4 to 8 images are said when a page is outside them, never refused. An image is a PNG in `images/`,
about 1000 px wide and under 250 KB, with alt text of at most 155 characters that says what you see, shown at
`=480x` (a detail) or `=800x` (a full screen). A command and its output are text in a code block; a picture of an editor or terminal window (that window only, no user paths or connection strings) only where the reader must recognise it, with the same text below it. Real output shown again in a clean window is registered as replayed (`dpek workshop shot --replayed`) with the run it came from. Image
and text side by side only when checked at 1280 px and 360-390 px. Mermaid in `::: mermaid` with `graph LR|TD` (the wiki
does not show `flowchart`). A handmade diagram keeps its editable source next to the PNG. A generated illustration only
on a series overview, as an idea, never as proof, with no text, numbers, logos or screens in it.

The form follows Diátaxis for tutorials (https://diataxis.fr/tutorials/) and for reference (the guide), Google's guidance on images
(https://developers.google.com/style/images) and GitHub's on screenshots
(https://docs.github.com/en/contributing/writing-for-github-docs/creating-screenshots).

## Limits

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
