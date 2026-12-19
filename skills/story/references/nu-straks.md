# The nu-straks story build-up

Applies when `dpek story template` names "nu-straks build-up" (on by default; off on a PC with `dpek story build-up team`; or the team's
team.yaml). A story is told from a shared screen: what is above the rule is what the presenter tells, top to bottom;
below it is what you look up. The labels are those of the template `dpek story template` prints (the team language);
Dutch is shown here, English in brackets: Nu (Now), Straks (Later), Omvang (Size), Waar (Where), Zie ook (See also),
Tijd (Time), Uitkomst (Outcome), Open vraag (Open question), Dit zien we (What we see), Dit willen we weten (What we
want to know), Aanpak (Approach), Open vragen (Open questions).
Only a story: a Bug or a Task keeps its own template.

## The description, in this order
1. The team's sentence first, one paragraph: "Als <rol> wil ik <wat>, zodat <waarom>." The role is who really notices it
   (a refactor: the developer, "CDP developer"; never an invented end user). Urgency in brackets at the end:
   "(in oktober: 2 notebooks)". No "Waarom nu" and no "Niet" block.
2. One table, two columns: "Nu · <wat dit voorbeeld is>" | "Straks · schets, mag anders"; one body row, per cell 1 to 3
   lines, each line its own code span, joined with `<br>`: `` `regel 1`<br>`regel 2` ``. A `|` inside a cell is `\|`
   (a data row: `` `klant_id \| naam` ``). Code changes: 1-2 lines of code; data: one row with its column names; a flow:
   a small drawing (`01:00 bronze ─ok▶ silver ─ok▶ gold`).
3. `**Omvang:** <hoeveel> · <n> soorten (<soort> <aantal>, ...) · open: <het ene dat we niet weten>`. One line; never
   points, hours or days; testing goes into the criteria.
4. `---`, then one line each: `**Details:**` links to the Aanpak comment and the attachments, written as markdown links
   whose address is `{{comment:aanpak}}` or `{{attachment:plekken.txt}}` (text: "Aanpak (comment)", "plekken.txt
   (bijlage, alle 23)"); `**Waar:**` repositories first with what is in each, then a workspace, then "zoek op `<term>`";
   `**Zie ook:**` a story or PR as a link · vraag <wie>. Data Platform Engineering Kit adds `**Samen met:**` itself when other stories overlap.

Criteria under `## Acceptatiecriteria` (own field): 2 to 4 checkboxes of one line, the first in plain language for the
product owner, one "Tests groen en één nachtrun in de testomgeving".

## Limits (visible characters; team.yaml `workItems.storyLimits` may change them)
Sentence 200 · each Nu/Straks cell 3 lines of 70 · Omvang 160 · above the rule 700 and 12 lines · each line below 180 ·
each criterion 140 · the Aanpak comment 1500, the rest in an attachment. Stay inside them while writing.

## How to fill it
- Count the places yourself: `dpek search code --text "<term>" --all-repos` (repositories: `dpek repos list`); name the
  repositories searched under Waar with their counts.
- The how goes into a comment file named after the template's placeholder: `aanpak.md` with `## Aanpak` for
  `{{comment:aanpak}}` (English: `approach.md` with `## Approach` for `{{comment:approach}}`), numbered steps, "Nieuw bestand (voorstel)", "Standaard", "Valkuilen",
  "Buiten scope" only when needed, "Na de refinement: geschat op <X>. Het team zei: ...". The long list (repo, file, line)
  into an attachment. Pass both, then the Details links resolve:
  `dpek story refine --id 123 --body-file <file> --comment-file aanpak.md --attachment plekken.txt`.
  A second refine updates your own comment of that name (someone else's is left as it is; yours is posted next to it).
- Empty is gone: a block you cannot fill is left out, never "n.v.t." or "-". A required part you do not know: "Open vraag:
  ..." in its place.
- Research ("Onderzoek: <vraag>?" as title): headers "Dit zien we · <teller>" | "Dit willen we weten"; instead of Omvang
  `**Tijd:** hooguit <tijd> (voorstel, het team beslist) · al bekend: ...` and `**Uitkomst:** één alinea antwoord + advies
  (<opties>); 'we weten het niet' telt ook`. "Buiten scope: het oplossen" in the comment.
- Vague: "Open vraag: ..." after "zodat" and in the Straks cell; `**Omvang:** nog niet te schatten: <n> open vragen ·
  voorstel: eerst een onderzoek van hooguit <tijd>`; the questions in `open-vragen.md` (`## Open vragen`; English `open-questions.md`), linked from
  Details. Two or more: never block; close the proposal with "Nog niet te schatten: 2 open vragen. Typ 'vragen' voor een
  paar korte vragen." (SKILL.md links how a refine with questions goes).
- Someone else's story: dpek puts your text on as a comment and leaves theirs. Only when the user says to replace it:
  `--replace` (the old text is kept in a comment "Oorspronkelijke tekst", linked from Details).
- Related stories: `dpek story related --id 123` lists them with what they share. Name overlap and order; set a real
  order link only after the user's yes: `dpek story order --id 123 --after 4713`.

## After the refine
Read the check lines: ✗ and "! te lang" are for you; repair the body file and refine again. "i" lines are information.
`dpek story check --id 123` repeats the check without writing (anyone's story).
