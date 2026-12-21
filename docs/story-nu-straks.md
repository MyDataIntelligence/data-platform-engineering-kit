# The nu-straks story build-up

A story refined with this build-up has one fixed order, so people who do not know the code can read it from a shared
screen: first what you tell (the sentence, the problem, now and later), then what you look up. Each block comes only when
it has something to say, and there are no rule lines.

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

Description, in this order:

1. The team's sentence, with its three anchors in bold: "**Als** <rol> **wil ik** <wat>, **zodat** <waarom>."
   ("**As a** <role>, **I want** <what>, **so that** <why>.")
2. At most one marked sentence (`==...==`, the yellow of the editor's highlighter): the one that names the problem. Left
   out when "zodat" says it already, and on a small change or a research.
3. A table with the headers "Nu" | "Straks" and one body row, with visible lines. Each cell is a plain sentence or two.
   A code name without what it is does not belong there; a small drawing only for an order or a flow.
4. `**Omvang:**` on one line, how many places in how many repositories, only when it says something. Never points, hours
   or days, and no open question on this line.
5. Only when there is something to put in them:
   - **Open vragen**: a numbered list of what this story still has to find out.
   - **Afhankelijkheden**: what this story waits for, or what waits for it.
   - **Belanghebbenden**: who notices it or has to decide.
   - **Verwijzingen**, in up to three groups: **Code** (repository, folder, file, and what it is), **Toelichting** (the
     Aanpak comment and the attachments, as links, with what is in each) and **Gerelateerd** (stories and pull requests,
     with why).

Fields of their own, both a numbered list:

- **Acceptance criteria**: 2 to 4 lines, the first in plain language for the product owner. No `[ ]`.
- **Definition of Done**: the same list on every new story. dpek writes it into the field of the work item type whose
  reference name says Definition of Done (a custom field in most processes); a field of another name is set with
  `workItems.sectionFields`. A type without such a field gets no Definition of Done, and the answer of `story create`
  says so; it is never written into the description.

```yaml
workItems:
  definitionOfDone:                # the team's own list; without it: the two lines below, in the team language
    - Integratietest geslaagd
    - Met de stakeholder gecommuniceerd dat het af is
```

The how goes into one comment "Aanpak" (your own, updated in place on every refine; a teammate's comment of that name is
left as it is, since only its author may edit it): one sentence with the idea, numbered steps, and pitfalls and what is
outside the story only when there is something. Everything long goes into an attachment: a markdown file with one table,
repository | file and line | what changes. dpek ships a template for the story, the comment and the attachment
(`story-nu-straks.md`, `story-aanpak.md`, `story-plekken.md` in the team pack, each with an `.en` variant).

A research ("Onderzoek: ...?") has "Dit zien we" | "Dit willen we weten" and `**Tijd:**` and `**Uitkomst:**` instead of
Omvang.

Someone else's story: the short version goes on as a comment "Voorstel" and the author's text stays; `--replace` writes
it and keeps the old description verbatim in a comment "Oorspronkelijke tekst".

## Limits

Counted on the visible text (no markdown marks, link addresses or html tags). Change them per team in team.yaml:

```yaml
workItems:
  storyLimits:
    sentence: 200      # the sentence
    cellLines: 3       # lines per Nu or Straks cell
    cellChars: 160     # characters per line of a cell
    size: 120          # Omvang (or Tijd and Uitkomst together)
    above: 900         # what is told: the sentence, the marked problem, the table and Omvang
    aboveLines: 12     # its lines
    below: 220         # each line after that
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
under Verwijzingen, Gerelateerd ("#4720 raakt dezelfde tabel silver.klant: samen oppakken?"), the rest in the Aanpak comment.
An order is only text until the user agrees; then `dpek story order --id <n> --after <m>` (or `--before <m>`) sets the
real link.
