# The form of a workshop

## Contents

- What a workshop is
- From a repository to a series
- The blocks
- The icons
- A tooltip for every difficult concept
- The page of a series
- A lesson, in this order
- An assignment
- Two routes
- The page with extras
- From one lesson to the next
- Text
- Code and downloads
- Images and captions
- References
- What the wiki shows
- Before you call it done

The layout is fixed: the blocks, their styles, the icons and the order below are the same on every page. Copy them from the
template, never make a variant. The labels are Dutch; a team that writes English uses the same form with "Assignment 1 ·",
"In this assignment", "Expected result", "Check:", "Before you start", "Extra assignment", "Answers", "Next".

## What a workshop is

A workshop teaches a colleague one thing of the team's platform by doing it: a first dbt model, a file ingest, a schedule.
It is a tutorial, not a manual:

- The reader has only what a colleague has: the portal, git, the tool itself. Nothing of the author's own tooling is on the page.
- The end result is named first, and every step ends in something the reader sees.
- There are no choices on the main route. What is optional says "optioneel" and folds, a second route folds too.
- It works every time: build what the page describes yourself first. Screenshots and numbers are real, never made up.
- The data is made up, tiny and checkable by hand (three rows, a sum the reader can do), and one example runs through
  all lessons and grows with them.

## From a repository to a series

"Maak een workshop van mijn code" starts with the code, not with the tool's own docs.

1. Read how it goes here: the project file, folders, config files, the pipeline definition, the team's guidelines, what is
   on the wiki. Note the file and line each fact comes from. What you cannot find, ask the user: never fill it in from
   general knowledge.
2. List what a colleague does with this code the first time, in the order they do it: make the first model, describe and
   test it, change a file and open a pull request, set the schedule. One such task is one lesson with one result, 10 to 45
   minutes.
3. Each lesson starts where the one before ended: the same branch, the same job, the same data. The first visible result
   comes in lesson 1 or 2. Theory only as far as the task needs it.
4. More than four lessons: group them in parts of two or three, each ending in a result ("Training 1 · Je eerste tabel").
   Preparation with steps and a wait of its own (a branch, a workspace a pipeline makes) is lesson 00; anything shorter
   goes under "Vooraf nodig" of the first lesson. Another tool or going deeper comes after the basis, marked optional.
5. It fits in six assignments: one page. Otherwise a series: an overview page, the lessons below it, and a guide for what is
   looked up rather than done.
6. Show the user the route before you write the lessons: per lesson its title, its time and what the reader ends with.

## The blocks

The wiki has no style sheet: each block carries its style. These five and no others, with an empty line after every
`<div ...>`, `</summary>` and `</details>` and before every `</div>`, or the wiki shows the Markdown inside as plain text.

| Block | Style | Holds |
|---|---|---|
| Frame | `border:1px solid rgba(128,128,128,.32);padding:12px 16px;margin:10px 0;` | one assignment |
| Indent | `margin:14px 0 0 16px;` | the text inside an assignment |
| Green line | `border-left:3px solid rgb(46,133,64);padding-left:12px;margin:12px 0;` | "**Verwacht resultaat:** ..." or "Controle: ..." |
| Route label | `margin:12px 0 6px;` | on one line: the icon and the name of the route |
| Fold | `margin:8px 0 12px;` | a `<details>` inside an assignment, under "Vooraf nodig" or on the page of a series |

```html
<div style="border:1px solid rgba(128,128,128,.32);padding:12px 16px;margin:10px 0;">

<details>
<summary><strong>Opdracht 1 · Maak de invoer</strong></summary>

<div style="margin:14px 0 0 16px;">

In deze opdracht ...

</div>

</details>

</div>
```

## The icons

`<img src="icons/info.png" alt="Uitleg" width="16" height="16" style="vertical-align:middle;"/>`, with `alt=""` for the
others. dpek puts them on the wiki when it publishes, points each page at them and adds their licence.

These four are the fixed ones of every page:

| Icon | Where |
|---|---|
| `info` | a tooltip, and a fold that explains ("Wat betekenen de velden?") |
| `globe` | the label of the route in the browser: Fabric, Azure DevOps |
| `monitor` | the label or the fold of the local route: VS Code, a terminal |
| `image` | a fold with an example: "Voorbeeld (optioneel) · Het ingevulde bestand" |

An answer, a download and a fold with a bold title have no icon. Never an emoji, on no page and in no title: only line
icons from this set, all in the same grey.

More of the same set, for a page that needs one. Use one only where it helps the reader find something, always with its word
beside it, one icon per line or title, and the same icon for the same thing in the whole series. The fixed places above keep
their icon; a page without any of these is complete.

| Icon | For | Icon | For |
|---|---|---|---|
| `download` | practice files | `clock` | a wait, a duration |
| `warning` | a trap, beside "Let op:" | `check` | a check that is right |
| `tip` | a hint | `question` | a question to the reader |
| `terminal` | a command | `code` | SQL, YAML |
| `database` | a lakehouse, a source | `table` | a table, a model |
| `file` | a file | `folder` | a folder, a project |
| `branch` | a Git branch | `pipeline` | a pipeline, a deployment |
| `run` | start a run | `refresh` | refresh, run again |
| `calendar` | a schedule | `lock` | rights, a sign-in |
| `link` | another page | `search` | look something up |
| `users` | a team | `book` | a manual, further reading |

## A tooltip for every difficult concept

```html
Maak een seed <span title="Een seed is een CSV-bestand in je project dat dbt als tabel laadt."><img src="icons/info.png" alt="Uitleg" width="16" height="16" style="vertical-align:middle;"/></span> met drie ritten.
```

- Read each lesson as a colleague who is new to the tool. Every word they may not know (seed, model, selector, lakehouse,
  featurebranch, commit, artifact, materialisatie) gets a tooltip right behind it, where the lesson uses it first. A
  concept of an earlier lesson that matters again gets one again: the reader may have forgotten it.
- At least one per assignment, usually in its first sentence; more when it has more difficult words, each right behind its
  own word, also behind code: "de selector `cdp_job` (icon)". Two in one paragraph is fine.
- The text says what it is and what it does here, in one or two short sentences, without another unexplained term. Start
  with "Een <begrip> is ...": the slides of a training take the concept from it. No Markdown, no double quote (`"`) in it.
- What the reader needs to do the action stays in the text: a tooltip does not open on a phone or with the keyboard.
- Longer than two sentences, or with a table: a fold with the info icon and a question as its title.

## The page of a series

In this order, no title line (the wiki shows the page's name):

1. Two short paragraphs: what you do with the subject and the example that runs through all lessons; where you start and
   what you can do after that.
2. `<small>Beginner · Basisroute 130 minuten · Geen lokale installatie nodig voor de basisroute</small>`.
3. A link to the first lesson, ` · ` and a link to all lessons.
4. `## Wat ga je leren?`: `| Onderdeel | Wat ga je doen? | Duur |`, one row per part, what is optional says so.
5. `## Wat heb je nodig?`: access, what the reader chooses beforehand, what only the optional route needs. Below it the name
   the reader replaces in all lessons, with one worked example ("Kies bijvoorbeeld `sanne` en vervang `jouwcode` ...").
6. Folds: "Oefenbestanden downloaden · optioneel", "Waarom gebruiken we <onderwerp>?" (info icon; three bullets that start
   with what it gives you), "Wat is het verschil tussen <route> en <route>?" (a table with the icons in its head).
7. `## Direct aan de slag met je eigen <job>?`: links to the manuals, for who skips the workshop.
8. `<small>Laatst getest: 21 december 2026 (wat er getest is)</small>`: what was not tested is said here.

## A lesson, in this order

1. `<small>Training 1 · Je eerste tabel in Fabric · Les 2 van 3 · 15 min</small>`. An optional lesson outside a training:
   the route and the time.
2. Two or three sentences without a label: a link to the previous lesson with what the reader made there, and what they do
   now. A question may do it too ("Stel dat je ... Hoe zie je ...?").
3. The green line with "**Verwacht resultaat:**": what stands at the end, with the value or the count from the checked run.
4. `## Vooraf nodig`: what is used again (the same branch, job, workspace) and how the reader checks it; "Kies per handeling
   één route."; the preparation of the second route in a fold; the optional download.
5. One to six assignments.
6. `## Einde van training 1`, only in the last lesson of a part: what stands now, and a link to the next part.
7. `Extra opdracht · <onderwerp> (optioneel)`: in a frame like the others. `> Optioneel · 5 min`, the task, `### Antwoorden`
   and the answer in a fold. Nothing in view gives it away.
8. `## Verder`: one sentence on what the reader has now, and one with the link to the next lesson and what is used again.

A problem that belongs to one action is said at that action ("Zie je nog oude gegevens? ..."). `Als het misgaat`, a fold with
`| Melding | Controle |`, at most six rows, only for an installation or a connection.

One workshop of one page is the same, with `<small>Beginner · 30 min</small>` on top and `<small>Laatst getest: ...</small>`
at the end.

## An assignment

- A frame with a closed fold (never `<details open>`): the reader sees all assignments and opens one. The title is what you
  do: "Maak je eerste tabel", no slogan, no question.
- The first sentence: "In deze opdracht ..." with what the reader makes and what it is for, and the first tooltip.
- Parts `### 1.1 <wat je doet>`, `### 1.2 ...`: the number of the assignment, then of the part. At most seven actions per
  part, one per line. A path through the interface is `Repos → Files → New file`; labels as the interface spells them;
  file names, values and code in backticks.
- Above a code block the file it goes in: `<code>models/schema.yml</code>`. Below it, when it needs one, a fold with the
  table of its fields.
- "**Let op:**" only for a real trap, before the action it is about.
- "**Probeer het zelf.**" where the reader can work it out: the question in view, then a fold "Bekijk het antwoord en de SQL".
- "Controle: ..." behind a green line halfway: where the reader looks and what is there. "Reken na: 2 × 12,50 + 7,00 = 32,00".
- It ends with the green line "**Verwacht resultaat:**". The last assignment proves the end result: the measured values as
  a table and a screenshot. A green run alone proves nothing.
- A wait is said with its length ("reken op ongeveer 8 minuten").

## Two routes

When the reader can do the same in two places (Fabric and VS Code), one is the main route of the lesson.

- Every action: the route label with its icon and the action below it, then a fold with the icon of the other route and
  "Lokaal in VS Code · in plaats van Fabric" with the same action there. What is the same for both stands outside.
- Never half a route: an action with a second route in one lesson has it in every lesson.
- Say once per lesson that the reader works in one of the two, never in both at the same time.
- One route: no route labels and no such folds.

## The page with extras

"Extra's" (`assets/extras.md`) lets the reader choose what is optional: one frame per choice, its title in the reader's own
words with the time ("Ik wil weten welke modellen mijn wijziging raakt · 10 min"), in it a link, what they do there and a
green line. A page below it has the form of a lesson.

## From one lesson to the next

The reader never wonders where they are. Three places say it, and they agree: "Verder" of a lesson (what you have, what
comes, what you use again), the first sentence of the next one, and the small line on top ("Les 2 van 4"). Say explicitly what stays the same: "Je gebruikt dezelfde job. Maak geen nieuwe aan."
What an earlier lesson explained is linked, not repeated: a link to its heading (the anchor is the heading in lower
case, spaces and punctuation as `-`).

## Text

- The team's language, "je", short active sentences. Titles say what is there: "Model maken", not "Zo gaan we het doen".
- Time everywhere: per series, per part, per lesson, on an optional part ("(optioneel, 3 min)").
- What is optional carries the word, in its heading or summary.
- A table where the reader compares: fields (`| Veld | Wat vul je in? | Waarom of welke keuze? |`), parts of a
  command or a query (`| Onderdeel | Wat doet het? | Waar let je op? |`), two ways side by side.
- Bold is for the labels of the form ("**Let op:**", "**Probeer het zelf.**"), not for words in a sentence.
- Nothing personal: no names, e-mail addresses or ids. A contact is the team's address, an example name is made up.

## Code and downloads

- A command, a query, a config file and its output are text in a code block with its language (`sql`, `yaml`, `csv`,
  `bash`, `powershell`, `text`), whole and ready to copy. Never a picture of code.
- Everything the reader needs is in view or in a fold on the page: nothing only in the download.
- The download is optional and never the only way: everything in it is on the page too, and each step names the file
  it uses ("Gebruik alleen de bestanden die de stappen noemen"). It is linked under "Vooraf nodig" and
  on the page of the series.
- The files hold made-up data and no sign-in: no profile, `.env`, key, id or secret.

## Images and captions

- Which: the end result always; a button or menu that is hard to find; a state the reader must recognise. Not what
  text says better.
- Where: right after the action it shows, inside that list item. Not needed to do the action: in a fold with the image icon,
  "Voorbeeld (optioneel) · <wat het toont>".
- Alt text says what is on it. The line below is the caption, `<small><em>...</em></small>`: what to look at or
  choose, and what has another name in the example than with the reader ("Hier heet de job `..._demo`; kies je eigen").
- A caption is honest about what the picture proves ("De selectie vóór de commit: er is nog niets vastgelegd").
- `=580x` for a screen, `=360x` to `=440x` for a menu or a dialog. Cropped to what the step shows, at most one frame round what to
  click, names covered with a solid box. Never a placeholder picture.

## References

- A link stands where the reader needs it, with a few words on what is there and why go: "de naslag over `ref` voor
  alle vormen, ook voor een model uit een ander project". Never a bare link, never "klik hier".
- The tool's own docs for how the tool behaves; the team's reference pages for how the team uses it.
- "Verder" holds at most three links.

## What the wiki shows

Markdown first. HTML the Azure DevOps wiki shows: `<details>`/`<summary>`, `<br/>` inside a table cell, `<kbd>`,
`<small>`, `<em>`, `<strong>`, `<u>`, `<del>`, `<ins>`, `<sup>`, `<sub>`, `<center>`, `<span style="color:...">` (a
colour name or `rgb()`: a hex code of digits only becomes a work-item link), a `<table>` for image beside text,
`<div>` with a style, `<span title="...">`, `<img>` with a full address (a path to `/.attachments` works only in `![]()`),
`<video>`, and an `<iframe>` only inside `::: video` ... `:::`. Not shown or run: `<script>`, `<style>`, forms, other
iframes, SVG. Mermaid in `::: mermaid` with `graph LR` or `graph TD` (not `flowchart`) and `-->` arrows, at most about
ten nodes. Wiki-only: `[[_TOC_]]`, `[[_TOSP_]]` (the child pages), `- [ ]` task lists. A link to a page with spaces in
its name writes them as `%20`.

## Before you call it done

- You built it yourself, and every number on the page came out of that run.
- The top says what the page is, where the reader comes from, what they do and what they end with.
- Every assignment is closed, in its frame, and ends with the green line; its parts are numbered.
- Every difficult concept has a tooltip where it is first used. Let your eye go over the nouns once more: which one would a
  new colleague ask about?
- Both routes are complete, or there is one.
- Every image has alt text and a caption; every code block has its language and can be copied whole.
- The download, when there is one, holds nothing that is not on the page, and no sign-in.
- "Verder" hands the reader on with a link; the table of the series page has the right time for the part.
- Read the page as the reader: open one assignment. Is it clear what to do, without opening anything else?
