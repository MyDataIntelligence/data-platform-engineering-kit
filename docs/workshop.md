# Workshops for the wiki

`/workshop` (any chat) makes a hands-on workshop for the team's Azure DevOps wiki: one thing of the platform learned by
doing it, such as a dbt model or a file ingest, in one fixed form, with screenshots of what was really built and the
measured result. The agent writes it with the `explain` skill (its reference `workshop.md`); `dpek workshop` does the
parts that must be the same every time.

## How it goes

1. `dpek workshop start --title "<verb + result>"`: a work folder in `<config home>/workshops/<slug>` (never in the
   repository) with `page.md` from the template in the team language, `images/`, and the prefix `ws_<slug>_` that every
   Fabric item of this workshop gets.
2. The agent builds it in the workspace of your feature branch, only there, and measures the result with dpek.
3. `dpek workshop shots --id <slug>`: the workshop's items in that workspace, each with its portal link and a file name.
   The agent opens them in the browser **you** are signed in with (it never signs in itself): Playwright through its
   Chrome extension, which drives your own Chrome with your sign-in, or the browser of the client. It takes the screenshots and
   covers the workspace name, the tenant and personal names. Without a browser it writes the workshop without screenshots
   and says so.
4. `dpek workshop check --id <slug>`: the form. A ✗ line stops the publish.
5. `dpek workshop publish --id <slug> [--parent /Workshops] [--wiki W]`: the diff, and the names the images will get.
   `--publish` uploads the images to the wiki's `.attachments`, writes the page `/Workshops/<title>`, and adds or updates
   its row in the index page `/Workshops` (made when it is not there). Each write goes through `dpek wiki update` and
   `dpek wiki attach`, with their rules: a page the agent picked itself is written after your yes (`--confirmed`).
6. `dpek workshop cleanup --id <slug>` lists the Fabric items with the prefix; `--yes` deletes them through
   `dpek fabric item delete`, after your yes.

## The form

| Section | Holds |
| --- | --- |
| `# Workshop: <verb + result>` | at most 60 characters; below it `> Duur · Niveau · Laatst getest` |
| Wat je bouwt | 2-3 sentences and a screenshot of the end result |
| Wat je leert | 3-5 things, each a verb you can check |
| Vooraf nodig | rights, tools, a branch with its own workspace; each checked with one command |
| Stap 1..6 | at most 7 actions each, one per line; each step ends with `**Controle:**` |
| Resultaat | a screenshot and the measured facts (rows, run status) |
| Als het misgaat | a table message, cause, fix: at most 5 rows |
| Opruimen | the exact commands |
| Verder | at most 3 links |

600 to 1200 words and 4 to 8 images are said when a page is outside them, never refused. An image is a PNG in `images/`,
about 1000 px wide and under 250 KB, with alt text of at most 155 characters that says what you see. A command and its
output are text in a code block, never a picture.

The form follows Diátaxis for tutorials (https://diataxis.fr/tutorials/), Google's guidance on images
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
