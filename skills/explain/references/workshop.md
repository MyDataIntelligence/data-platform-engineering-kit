# A workshop for the wiki (/workshop)

A workshop teaches a colleague one thing of the team's platform by doing it: a dbt model, a file ingest, a pipeline.
It is a tutorial: the end result is shown first, every step ends in something the reader sees, there are no choices,
and it must work every time. You build what it describes yourself first, so the screenshots and the numbers are real.

1. `dpek workshop start --title "<verb + result>"` makes the work folder (outside the repository) with `page.md` from the
   team's template, `images/`, and the prefix every Fabric item of this workshop gets (`ws_<slug>_`).
2. Build it, in the workspace of the current feature branch, only there: `dpek fabric item create --name <prefix><name> ...`,
   `dpek fabric run --item <prefix><name> --wait`, dbt or code as the workshop teaches it. Never an ACC or production
   workspace. Write down each command you run: they become the steps.
3. Measure the result with dpek (`fabric jobs`, `lakehouse tables`, `sql --query "SELECT COUNT(*) ..."`). Those numbers
   go under the checks and under Result, as they came out.
4. `dpek workshop shots --id <slug>` lists the items with their portal links. Open each in the browser the user is
   signed in with (never sign in yourself): Playwright through its Chrome extension (the user's own Chrome, its sign-in),
   the Chrome extension of the client, or VS Code's browser tools. Wait until it has loaded, take the screenshot cropped
   to what the step shows (Playwright: the element, not the whole page), and save it as the file it names. Cover the workspace name, the tenant and personal names with a solid box. 4 to 8
   images: the end result always, and a step whose button or menu is hard to find; a command or its output is text in a
   code block, never a picture. No browser: write it without screenshots and say so.
5. Write `page.md` in the team language, in the template's order: What you build (with the result screenshot), What you
   learn, Before you start, Step 1..6 (at most 7 actions each, one per line, each step ending in `**Check:**`), Result,
   If it goes wrong (at most 5 rows), Clean up, Next (at most 3 links). 600 to 1200 words. Alt text says what you see.
6. `dpek workshop check --id <slug>`: fix every ✗ line, then check again.
7. `dpek workshop publish --id <slug>` uploads the images and shows the diff of `/Workshops/<title>`. The user asked for
   it: publish in the same turn with `--publish`, which also adds the row to the `/Workshops` index page.
8. Ask the user whether the Fabric items may go: `dpek workshop cleanup --id <slug>` lists them, `--yes` after their yes.

Never invent a step, a number or a screenshot: what you did not run is left out.
