---
name: workshop
description: "Makes hands-on wiki workshops from repo work in team format. Use when asked 'maak een workshop', 'maak een les van PR 42', '/workshop'."
---
# Workshop: a hands-on lesson for the wiki

## When
Teach one platform task by doing it, e.g. a model, file ingest or schedule. Write one page or a series with overview and lessons. The form is fixed: read [the form](references/form.md) first, every time.

## Steps
1. Read the code before the tool's docs and cut it into lessons (the form, "From a repository to a series"). Show the user the route first: per lesson its title, its time and what the reader ends with.
2. Start from the template and keep the example beside it: follow its build-up, never its content. Templates: [lesson](assets/lesson.md), [overview](assets/overview.md), [extras](assets/extras.md), [guide](assets/guide.md). Finished: [a lesson](assets/example-lesson.md), [an overview](assets/example-overview.md). English: the same names with `.en.md`. A first line `<!-- dpek ... -->` in such a file is the mark of an install, not part of the page.
3. Build what the page describes yourself, with made-up data, in the workspace of your own feature branch: never a shared or production one. Note each command and what it gave: they become the steps and the numbers.
4. Write the page. Keep the HTML blocks and icons of the template exactly; replace or remove every `<...>`. Every difficult concept gets a tooltip where it is first used. No title line: the wiki shows the page's name.
5. Check "Before you call it done". Publish only when asked. Run `dpek workshop check --series <slug>`. Add `--like 01` for a chosen model lesson, `--live` for wiki. Report gaps and shots made, placed and checked separately.

### With dpek
The same steps as commands, in [build and publish](references/build.md). `dpek workshop start --title "<verb + result>"` gives the work folder with `page.md` (the template) and `example.md`; a series: `dpek workshop series --title "<series>"`, then `dpek workshop start --series <slug> --title "<lesson>"`. `dpek workshop check --id <slug>`: fix every ✗ line, and every ! line or say in one line why it stays. `dpek workshop publish --id <slug> --publish`. Giving it as a training (slides, run sheet, invitation): [session](references/session.md).

### Without dpek
Write each page as a Markdown file beside an `images/` folder and tell the user which wiki page each file is. Icons: [icons](assets/icons.md). A screenshot you cannot take: keep the step as text and say so, never a placeholder. You check the form by hand.

## What the CLI fills
With dpek: the work folder outside the repository, the template and the example, the register of screenshots, the check of the form, the upload of images, icons and practice files, the day of a retest. Without dpek nothing is filled: say what you did not check.

## If it fails
`dpek workshop check` names each line to fix. No Fabric workspace for the branch: `dpek fabric branch-workspace`. A page that is on the wiki already: `dpek workshop pull --id <slug>` first, never overwrite it. Not signed in: `dpek doctor`.

Rules: the reader has no dpek, so no dpek command on the page. Never invent a step, a number or a screenshot: what you did not run is left out.
