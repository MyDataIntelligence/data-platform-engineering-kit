# The form of a workshop

## Contents

- What a workshop is
- From a repository to a series
- The overview page
- A lesson, in this order
- Steps that fold
- From one lesson to the next
- Text
- Code and downloads
- Images and captions
- References
- What the wiki shows
- Before you call it done

The labels below are Dutch; a team that writes English uses the same form with English labels ("Step 1 ·", "In this
lesson", "Expected result", "Before you start", "Next").

## What a workshop is

A workshop teaches a colleague one thing of the team's platform by doing it: a first dbt model, a file ingest, a schedule.
It is a tutorial, not a manual:

- The reader has only what a colleague has: the portal, git, the tool itself. Nothing of the author's own tooling is on the page.
- The end result is named first, and every step ends in something the reader sees.
- There are no choices on the main route. What is optional says "optioneel" and folds.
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
5. It fits in six steps: one page. Otherwise a series: an overview page, the lessons below it, and a guide for what is
   looked up rather than done.
6. Show the user the route before you write the lessons: per lesson its title, its time and what the reader ends with.

## The overview page

In this order, no title line (the wiki shows the page's name):

1. `> Duur: ... · Niveau: ... · Laatst getest: ...`. Times are without waiting for a deployment; say so when there is one.
2. Two sentences: where the reader starts, where they end, and who the series is for.
3. `## Wat is <onderwerp> en waarom gebruiken we het?`: what it is in plain words, with the example that runs through the
   lessons, then two to four bullets that start with one bold word for what it gives you.
4. `## Wat ga je doen?`: a numbered list, each line a bold part and one sentence.
5. `## Wat heb je nodig?`: rights and tools; what is needed only later says for which lesson; the download as optional.
6. `## Waar begin je?`: a bold link to the first lesson, and a Mermaid row of the results (a dotted arrow for what is
   optional).
7. `## De route`: `| Les | Duur | Je eindigt met | Dit gebruik je daarna |`, one row per lesson. The last column starts
   with "**Naar 03:**" and names what the reader takes along. A series in parts has one table per part, under a `###`
   heading with one bold sentence on what the part builds on ("Begin hier.", "Verder met je job uit deel 1.").
8. `## Werkwijze`: how the team works with it, as one Mermaid row from what you change to what the pipeline makes of it,
   and a table with the detail.
9. `## Extra's` and a line "Naslag:": each link with a few words on what is there.

## A lesson, in this order

1. `**<serie of deel> · Les 2 van 4 · 25 min**`: one bold line, no title line.
2. `**Vorige les:**` a link to it and what the reader made there and uses now. Not in the first lesson. A short scenario
   does the same job: start from what the reader has and ask the question this lesson answers ("Stel dat je ... Hoe zorg
   je dat ...?").
3. `**In deze les:**` what the reader does, in one or two sentences.
4. `**Verwacht resultaat:**` what stands at the end, with the value or the count from the run you checked.
5. `## Vooraf nodig`: what is used again from the lesson before, or which rights and tools; each one something the
   reader can check. Then the optional download.
6. Three to six steps that fold.
7. `Extra oefening (optioneel)`: one task with its time, the answer in a fold inside it. Nothing in view gives it away.
8. `Als het misgaat`: a fold with `| Melding | Controle |`, at most six rows. A problem that belongs to one action is
   said at that action instead ("> **Zie je nog oude gegevens?** ...").
9. `## Verder`: one bold sentence on what the reader has now, the next lesson with its link and what is used again, and
   "Naslag:" with at most three links. The last lesson links to the overview.

One workshop of one page is the same, with the line `> Duur: ... · Niveau: ... · Laatst getest: ...` instead of 1 and 2,
and "**In deze workshop:**".

## Steps that fold

```html
<details open>
<summary><strong>Stap 1 · Maak de invoer</strong></summary>

...

</details>
```

- Step 1 is open (`<details open>`), every next step closed (`<details>`). An empty line after `</summary>` and after
  `</details>`, or the wiki shows the text wrongly.
- The title is an assignment ("Maak de invoer", "Bouw en controleer het resultaat"): no slogan, no question.
- At most seven numbered actions, one per line. A label of the interface is bold and spelled as the interface spells
  it; a path through menus is `**Repos → Files**`; file names, values and code are in backticks.
- A new concept is explained where the reader first needs it, in one to three sentences: `> **Wat is een seed?** ...`.
  Two to five in a lesson; check each against the tool's own docs.
- `> **Let op:**` only for a real trap, before the action it is about.
- Each step ends with `> **Verwacht resultaat:**`: what the reader sees now, the value or the status as text.
- The last step proves the result: the measured values as a table, a screenshot of them, and how to check one by hand
  ("Reken na: 12 + 30 = 42"). A green run alone proves nothing.
- Where the reader can work it out, ask first and fold the answer: "Probeer het eerst zelf", then
  `<summary><strong>Bekijk het antwoord en de SQL</strong></summary>`.
- What is not needed to finish the step (fields, options, background) goes in a fold inside the step, its title a
  question and "· optioneel": the main route stays short.
- A wait is said with its length ("reken op ongeveer 8 minuten").
- A name the reader replaces (their own code in a file name, say): say once what to replace, and show one worked
  example.

## From one lesson to the next

The reader never wonders where they are. Four places say it, and they agree: "Verder" of a lesson (what you have, what
comes, what you use again), "Vorige les" of the next one, the column "Dit gebruik je daarna" of the route, and the bold
line on top ("Les 2 van 4"). Say explicitly what stays the same: "Je gebruikt dezelfde job. Maak geen nieuwe aan."
What an earlier lesson explained is linked, not repeated: a link to its heading (the anchor is the heading in lower
case, spaces and punctuation as `-`).

## Text

- The team's language, "je", short active sentences. Titles say what is there: "Model maken", not "Zo gaan we het doen".
- Time everywhere: per series, per part, per lesson, on an optional part ("optioneel, ± 3 min").
- What is optional carries the word, in its heading or summary.
- A table where the reader compares: fields (`| Veld | Wat vul je in? | Waarom of welke keuze? |`), parts of a
  command or a query (`| Onderdeel | Wat doet het? | Waar let je op? |`), two ways side by side.
- Bold starts for what the reader looks for: "**Reken na:**", "**Controle:**", "**Volgorde:**".
- Nothing personal: no names, e-mail addresses or ids. A contact is the team's address, an example name is made up.

## Code and downloads

- A command, a query, a config file and its output are text in a code block with its language (`sql`, `yaml`, `csv`,
  `bash`, `powershell`, `text`), whole and ready to copy. Never a picture of code.
- The line above the block says which file it goes in. After a block that needs it comes the table of its fields.
- The download is optional and never the only way: everything in it is on the page too, and each step names the file
  it uses ("Gebruik alleen de bestanden die de stappen noemen"). It is linked under "Vooraf nodig" and on the overview.
- The files hold made-up data and no sign-in: no profile, `.env`, key, id or secret.

## Images and captions

- Which: the end result always; a button or menu that is hard to find; a state the reader must recognise. Not what
  text says better.
- Where: right after the action it shows, inside that list item.
- Alt text says what is on it. The line below is the caption, `<small><em>...</em></small>`: what to look at or
  choose, and what has another name in the example than with the reader ("Hier heet de job `..._demo`; kies je eigen").
- A caption is honest about what the picture proves ("De selectie vóór de commit: er is nog niets vastgelegd").
- `=480x` for a detail, `=800x` for a full screen. Cropped to what the step shows, at most one frame round what to
  click, names covered with a solid box. Never a placeholder picture.

## References

- A link stands where the reader needs it, with a few words on what is there and why go: "de naslag over `ref` voor
  alle vormen, ook voor een model uit een ander project". Never a bare link, never "klik hier".
- The tool's own docs for how the tool behaves; the team's reference pages for how the team uses it.
- "Naslag:" at the end of a page: at most three, the ones this lesson leans on.

## What the wiki shows

Markdown first. HTML the Azure DevOps wiki shows: `<details>`/`<summary>`, `<br/>` inside a table cell, `<kbd>`,
`<small>`, `<em>`, `<strong>`, `<u>`, `<del>`, `<ins>`, `<sup>`, `<sub>`, `<center>`, `<span style="color:...">` (a
colour name or `rgb()`: a hex code of digits only becomes a work-item link), a `<table>` for image beside text,
`<video>`, and an `<iframe>` only inside `::: video` ... `:::`. Not shown or run: `<script>`, `<style>`, forms, other
iframes, SVG. Mermaid in `::: mermaid` with `graph LR` or `graph TD` (not `flowchart`) and `-->` arrows, at most about
ten nodes. Wiki-only: `[[_TOC_]]`, `[[_TOSP_]]` (the child pages), `- [ ]` task lists. A link to a page with spaces in
its name writes them as `%20`.

## Before you call it done

- You built it yourself, and every number on the page came out of that run.
- The top says what the page is, where the reader comes from, what they do and what they end with.
- Step 1 is open, the others closed; each ends with what the reader sees.
- Every image has alt text and a caption; every code block has its language and can be copied whole.
- The download, when there is one, holds nothing that is not on the page, and no sign-in.
- "Verder" hands the reader on with a link; the route of the overview has the lesson's row, all four columns.
- Read the page as the reader: only the first step open. Is it clear what to do, without opening anything else?
