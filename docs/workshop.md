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
   The agent opens them in the browser **you** are signed in with (it never signs in itself): Playwright through its
   Chrome extension, which drives your own Chrome with your sign-in, or the browser of the client. It takes the screenshots and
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

## Crop, frame and cover

`dpek workshop mark --id <slug> --shot <id> [--mask x,y,w,h]... [--box x,y,w,h] [--crop x,y,w,h]` works on any PNG
(browser, editor, terminal): a solid black box over each name (the pixels are replaced, nothing is blurred), one orange
frame round what the reader clicks, and the crop. It always starts from `<id>.orig.png`, which stays on this PC. In the
browser the agent can also outline and black out with CSS before the capture; the Playwright MCP tool itself takes an
element screenshot but has no mask option (a Playwright script does: `mask`, `maskColor`, `style`).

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
- The screenshots need a browser the agent can drive with your sign-in: Playwright through its Chrome extension (every
  client that has the Playwright MCP server, opencode and Codex too), Claude Code's Chrome extension or its own browser,
  or VS Code's browser tools with the signed-in tab shared with the agent. Never a browser profile with a saved session
  file: that file signs in as you for whoever reads it.
