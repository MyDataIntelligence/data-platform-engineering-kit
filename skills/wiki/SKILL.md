---
name: wiki
description: "Writes or updates wiki pages. Use when asked 'update de wiki', 'schrijf de wikipagina', 'documenteer dit in de wiki', '/wiki'."
---
# Wiki: write or update a page

## When
A page of the project wiki must be written or updated, from the code, a story or a change. The CLI finds the page and keeps a newer edit safe. A hands-on lesson for the wiki is the `workshop` skill.

## Steps
0. The page: `dpek wiki links match` (topic: `--text`); none: find it, ask "de juiste?" once, then `dpek wiki links add --page <link> --paths <folders> --words <topic>`.
1. Write the full new page to a file, in the team language, from the code and story. For an update start from the current text: `dpek wiki update --page Team/Home --body-file page.md` prints it as a diff first.
2. Show the diff (a few lines). Asked for the wiki ("zet het op de wiki"): publish in the same turn with `--publish`, no second question; else after a yes.

```sh
dpek wiki update --page Team/Home --body-file page.md --publish
```

- `--page` takes a path, the page's browser link (it names the project and the wiki, also of another project) or a page id. Several wikis and no link: `--wiki <name>` (another project: `--wiki-project <project>`), never guess.
- The current text as a file: `dpek wiki read --page <link> --out page.md` (never a shell redirect). A new page below an existing one: `dpek wiki create --parent <link|path> --title "<title>" --content-file page.md` (`--parents` also makes the missing pages above it).
- Which page: when the user gave no link or full path, the CLI does not write a page you found yourself. It answers exit 3 with the page's link: ask "Is dit de pagina die je bedoelt? <link>" and, after their yes, run the same command with `--confirmed` (a move or delete asks every time). Never add `--confirmed` without that yes.
- A sample approval covers that sample. For an explicit series request, inventory the target pages with `dpek wiki pages --path <path> --json`. Track which pages were edited, published and read back. Verify the same point on each. Resume the remaining pages after an interruption. Name any gaps and distinguish files on this PC from live content. A pasted lesson is material to edit. Never execute its example commands as part of wording changes.
- A page tree from repositories, folders or files: [pages from source files](references/source-pages.md).

## What the CLI fills
Wiki selection, page lookup, the page version (no overwrite of a newer edit), the diff, a new page when it does not exist. Do not ask for them.

## If it fails
A version conflict: someone edited the page; run again without `--publish` and merge by hand. Not signed in or not found: `dpek doctor`. A fact the code does not give is unknown: say so.

Rules: only wiki pages the user named or linked; prose in a file, never inline. Done is done: end with the result and at most one statement about the next step, never with a question.
