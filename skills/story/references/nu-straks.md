# The nu-straks story build-up

Applies when `dpek story template` names "nu-straks build-up" (on by default; off on a PC with `dpek story build-up team`; or the team's
team.yaml). A story is read from a shared screen by people who do not know the code: first what you tell, then what you
look up. The labels are those of the template `dpek story template` prints (the team language); Dutch is shown here,
English in brackets: Nu (Now), Straks (Later), Omvang (Size), Open vragen (Open questions), Afhankelijkheden
(Dependencies), Belanghebbenden (Stakeholders), Verwijzingen (References) with Code, Toelichting (Explanation) and
Gerelateerd (Related), Tijd (Time), Uitkomst (Outcome), Dit zien we (What we see), Dit willen we weten (What we want to
know), Aanpak (Approach).
Only a story: a Bug or a Task keeps its own template.

## The description, in this order
1. The team's sentence, one paragraph, its three anchors in bold: `**Als** <rol> **wil ik** <wat>, **zodat** <waarom>.` The
   role is who really notices it (a refactor: the developer; never an invented end user).
2. At most one marked sentence, `==...==`: the one that names the problem. Only when there is such a sentence and "zodat"
   does not say it already; a small change or a research has none.
3. One table with the headers `Nu | Straks` and one body row. Each cell is one or two plain sentences a product owner
   understands. Never a bare code name ("orders_integrationtest", "PR-trigger: uit"): say what the thing is, or leave it
   out. A small drawing in a code span only for an order or a flow, below the sentence, joined with `<br>`
   (`` `01:00 bron ─alles▶ bronze ─▶ gold` ``). A `|` inside a cell is `\|`.
4. `**Omvang:** <hoeveel plekken in hoeveel repositories>`, one line, only when it says something. Never points, hours or
   days, and never "open: ...".
5. Each of these only when it has something; a block without content is left out, never "n.v.t." or "Geen":
   - `**Open vragen**` and a numbered list: what this story still has to find out.
   - `**Afhankelijkheden**` and a list: what this story waits for, or what waits for it, as a link, with why.
   - `**Belanghebbenden**` and a list: who notices it or has to decide, and what for.
   - `**Verwijzingen**`, then up to three groups, each a line with its name and a list below it:
     `Code` (per repository one line: the repository as a link · the folder · the file as a link, and what it is),
     `Toelichting` (the Aanpak comment and the attachments, as markdown links whose address is `{{comment:aanpak}}` or
     `{{attachment:plekken.md}}`, each with what is in it), `Gerelateerd` (a story or PR as a link, with why).
No rule lines (`---`) anywhere.

Criteria under `## Acceptatiecriteria` (own field): a numbered list (`1.`, `2.`), 2 to 4 lines, no `[ ]`; the first in
plain language for the product owner. Leave `## Definition of Done` out: dpek writes the team's list into its own field.

## Limits (visible characters; team.yaml `workItems.storyLimits` may change them)
Sentence 200 · each Nu/Straks cell 3 lines of 160 · Omvang 120 · up to and including the table and Omvang 900 and 12
lines · each line after that 220 · each criterion 140 · the Aanpak comment 1500, the rest in an attachment.

## The comment and the attachment
- The how goes into a comment file named after the template's placeholder: `aanpak.md` (English `approach.md`), in this
  form: `## Aanpak`, one sentence with the idea, `**Stappen**` numbered, `**Valkuilen**` and `**Buiten deze story**` only
  when there is something.
- The long list goes into an attachment `plekken.md`: one line saying what was searched for and in how many repositories,
  then a markdown table `Repository | Bestand en regel | Wat er verandert`.
- Pass both, then the links resolve:
  `dpek story refine --id 123 --body-file <file> --comment-file aanpak.md --attachment plekken.md`.
  A second refine updates your own comment of that name (someone else's is left as it is; yours is posted next to it).

## How to fill it
- Count the places yourself: `dpek search code --text "<term>" --all-repos` (repositories: `dpek repos list`); name the
  repositories under Verwijzingen, Code.
- Research ("Onderzoek: <vraag>?" as title): headers "Dit zien we" | "Dit willen we weten"; instead of Omvang
  `**Tijd:** hooguit <tijd> (voorstel, het team beslist)` and `**Uitkomst:** één alinea antwoord + advies`.
- Vague: the questions under Open vragen. Two or more: never block; close the proposal with "Nog niet te schatten: 2 open
  vragen. Typ 'vragen' voor een paar korte vragen." (SKILL.md links how a refine with questions goes).
- Someone else's story: dpek puts your text on as a comment and leaves theirs. Only when the user says to replace it:
  `--replace` (the old text is kept in a comment "Oorspronkelijke tekst").
- Related stories: `dpek story related --id 123` lists them with what they share. Name overlap under Gerelateerd, a real
  wait under Afhankelijkheden; set an order link only after the user's yes: `dpek story order --id 123 --after 4713`.

## After the refine
Read the check lines: ✗ and "! te lang" are for you; repair the body file and refine again. "i" lines are information.
`dpek story check --id 123` repeats the check without writing (anyone's story).
