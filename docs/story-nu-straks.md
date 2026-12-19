# The nu-straks story build-up

A story refined with this build-up has one fixed order, so it can be told from a shared screen: what is above the rule is
what you tell, top to bottom; below it is what you look up. Everything you tell fits on the first screen.

## On by default

The build-up is on from the first install, for every story you create or refine with dpek.

| Situation | What you get |
| --- | --- |
| Nothing set | the build-up |
| team.yaml `workItems.storyTemplate` names the team's own template | the team's template (this PC can still choose the build-up) |
| this PC: `dpek story build-up team` | the team's template, or dpek's old one (writes `"storyBuildUp": "team"` to `<config home>/settings.json`) |
| this PC: `dpek story build-up nu-straks` | the build-up, also over a team template |

`DPEK_STORY_BUILD_UP=nu-straks|team` overrides the setting for one run (a script or CI). `dpek story build-up` says which one is on and where it
comes from; `dpek story template` prints the template (Dutch, or English for an English team: `language` in team.yaml).
When nothing says the language (outside a clone there is no team.yaml), this PC's setting gets the Dutch template and the
source line says so. Only stories get it: a Bug or a Task is refined with its own template, as before.

## The build-up

Description, above the rule (told):

1. The team's sentence: "Als <rol> wil ik <wat>, zodat <waarom>." ("As a <role>, I want <what>, so that <why>."), with an
   incident or number that makes it urgent in brackets at the end.
2. A two-column table: "Nu · <what the example is>" | "Straks · schets, mag anders", one row of 1 to 3 lines of code,
   data or a small flow per cell, each line its own code span joined with `<br>` (`` `a`<br>`b` ``; a `<br>` inside one
   span is split the same way). A `|` inside a cell is written `\|`.
3. `**Omvang:**` on one line: how much · how many kinds · the one open question. Never points, hours or days. The check
   flags points anywhere, and hours or days on the Omvang line or next to "geschat"; the urgency in brackets after the
   sentence and the examples in the table may say "3 dagen" or "elke 2 uur".

Below the rule (looked up): `**Details:**` (links to the Aanpak comment and the attachments), `**Waar:**` (repositories
with what is in each, a workspace, "zoek op <term>"), `**Zie ook:**`, and `**Samen met:**` when other stories overlap.

Acceptance criteria in their own field: 2 to 4 checkboxes, the first in plain language for the product owner. One comment
"Aanpak" (your own, updated in place on every refine; a teammate's comment of that name is left as it is, since only its
author may edit it) and an attachment for everything long. A research ("Onderzoek: ...?") has
"Dit zien we" | "Dit willen we weten" and `**Tijd:**` and `**Uitkomst:**` instead of Omvang; a vague story writes
"Open vraag: ..." where the facts are missing. A part that cannot be filled is left out, never "n.v.t.".

Someone else's story: the short version goes on as a comment "Voorstel" and the author's text stays; `--replace` writes
it and keeps the old description verbatim in a comment "Oorspronkelijke tekst", linked from Details.

## Limits

Counted on the visible text (no markdown marks, link addresses or html tags). Change them per team in team.yaml:

```yaml
workItems:
  storyLimits:
    sentence: 200      # the sentence
    cellLines: 3       # lines per Nu or Straks cell
    cellChars: 70      # characters per line of a cell
    size: 160          # Omvang (or Tijd and Uitkomst together)
    above: 700         # everything above the rule
    aboveLines: 12     # lines above the rule
    below: 180         # each line below the rule
    criterion: 140     # each acceptance criterion
    criteriaMin: 2
    criteriaMax: 4
    approach: 1500     # the Aanpak comment; longer: the rest into an attachment
```

## The check

After every refine with the build-up dpek reads the work item back and prints a line per part: `✓` holds, `✗` differs,
`! te lang: <blok> <n> van <max> tekens` with what to do, `i` for information (related stories, open questions). Nothing
is refused: the agent repairs the text and refines again. `dpek story check --id <n>` runs the same check without
writing, on anyone's story.

A link to a comment is the work item page, where the comments are: Azure DevOps has no address for one comment that dpek
has verified.

## Related stories

`dpek story related --id <n>` reads the team's other stories that are still before the work (the states of category
Proposed in the process: New, Define, Refine, Ready, Approved, ...; done and closed ones never) under the same area path,
and lists the ones that share facts: the same tables, files, repositories (one shared repository alone does not count) or
search terms, the same parent feature, a very similar title, or a Predecessor/Successor link. A shared tag alone does not
count either (teams put the same tag on most stories). A refine puts at most three
in the `Samen met` line ("#4720 raakt dezelfde tabel silver.klant: samen oppakken?"), the rest in the Aanpak comment.
An order is only text until the user agrees; then `dpek story order --id <n> --after <m>` (or `--before <m>`) sets the
real link.
