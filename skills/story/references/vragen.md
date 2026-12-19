# Refine with questions ("vragen")

## Contents
- Start · Round 0 · The rounds · Research · Exit · How to ask · The end

The goal is a story the TEAM understands: every question is one the team will ask in the refinement or while building,
asked now so the story answers it ("Het team gaat vragen: ..."). Never a test of the user, never a trick, no devil's
advocate, no counter-question. Neutral words; a recommended option only when a fact supports it.

## Start
"/refine 123 vragen", "refine 123 met vragen", "stel vragen", "interactief". "/refine 123" alone stays a full proposal with
one yes; "direct" means no questions. Never start it yourself. A normal refine that ends with 2+ open questions closes
with: "Nog niet te schatten: 2 open vragen. Typ 'vragen' voor een paar korte vragen." A later "/refine 123 vragen" asks
only what is still an Open vraag; "meer vragen" asks at most 3 more.

## Round 0, silent
`dpek story refine-facts --id 123 --json`: the class (A refactor or code move, B table or model, C orchestration or
schedule, D report or semantic model, E research or vague), the blocks `known` / `guess` / `open` with their source, what
the code search found, related stories (`nearSame`), `triggers`, `openQuestions`, the `budget` with its rounds, and
`lookups`. Run the `agent` lookups that fit the class (Fabric row and duplicate count on the likely key, dbt lineage,
pipelines); a `failed` or `skipped` lookup is a gap: name it, never guess its fact. Only `guess` and `open` blocks get a
question. Print `summary` as the one line before question 1.

## The rounds, in this order (a round whose blocks are known is skipped; `budget.max` is the hard maximum)
1. Klopt dit (always): "Dit vond ik: <plekken · soorten · repos>, gezocht op <term> in <repos>. Klopt dat?" Klopt [preview
   the Omvang and Waar lines] | Er mist iets (typ waar) | Te ruim, niet alles hoort erbij | Weet ik nog niet. Only with a
   `nearSame` story: "#398 lijkt hetzelfde. Wat doen we?" Is hetzelfde: daar verder | Deze is een deel ervan | Anders.
   Nothing searched or found (no term, 0 places): never a count. Ask instead "Het team gaat vragen waar dit zit. Welke
   tabel, notebook of repo?" (own text) | Weet ik nog niet -> "Open vraag: waar zit het? (vraag: <auteur>)".
2. Waarom (0-2). `author.mine` false and a vague or missing zodat: "Deze story komt van <naam>. Weet jij wat die bedoelt?"
   Ja | Nee, moet ik navragen (an Open vraag; the rest of the round drops). Zodat vague or missing: "Het team gaat vragen
   waarom dit nu moet. Wanneer ging het de laatste keer mis, en wat kostte dat?" (own text). Role only when nothing gives
   it: "Wie merkt het als dit blijft zoals het is?"
3. Techniek (0-3, only the family of the class, at most one follow-up; every question needs a trigger in the facts):
   - A: "Waar komt de ene plek?" (the plausible homes, each with its Straks line as preview); `environments`: "Is de
     waarde per omgeving anders (dev, test, prod)?"
   - B: "Wat is één rij straks?" (real candidate grains, one example row); a duplicate count above 0: "<klant_id 1042>
     staat 2 keer in bronze. Hoeveel rijen staan er straks in silver?"; `write`: "Als de run twee keer draait, wat staat
     er dan?"; `incremental`: "Een rij van eergisteren komt vandaag binnen. Telt hij mee?"; `history`: "Moet de oude
     data ook om?"; readers from lineage: "Deze <n> lezen de tabel. Welke moeten mee in deze story?" [several; one not
     ticked becomes its own story under Samen met].
   - C: "Wat moet klaar zijn voordat dit draait?" (the real flow with a `[ ?? ]` gap); `external`: "De bron is leeg of
     te laat. Wat doet de run?"
   - D: "Mag er in <rapport> iets te merken zijn?"
   - Any class with `inPlace`: "Gaat het mis na de release, hoe zijn we terug?"
   Never a question whose answer changes nothing in the story.
4. Wat hoort erbij (0-1): "Wat doen we bewust NIET in deze story?" [several] what was found, with counts.
5. Bewijs (0-1): "Wat laat je het team zien om te bewijzen dat het werkt?" 2 or 3 ready sets of 2-4 criteria as preview.
   Class A: "Wat moet na afloop precies hetzelfde zijn?" More than 4 criteria: "Welke moeten echt in deze story?"
6. Grootte en volgorde (0-2, only with a trigger in `budget.rounds`): large: "Dit is groot. Hoe knippen we?" per soort |
   eerst één als proef | niet knippen | eerst onderzoek; an overlap: "#482 raakt dezelfde 8 bestanden. Wie eerst?" (the
   order link, `dpek story order`, only after the final yes).

## Research (class E)
Rounds 3-6 become: "Welke vraag moet na afloop met ja of nee beantwoord zijn?", "Hoeveel tijd mag het hooguit kosten?",
"Wat ligt er als het af is?". They fill Dit willen we weten, Tijd and Uitkomst. The budget of 5 keeps these 3: round 1
asks 1, round 2 at most 1 (`most` in `budget.rounds`).

## Exit (not counted)
Two "Weet ik nog niet" on blocks above the rule: "<n> dingen weten we nog niet. Hoe verder?" with the real count.
"Moet ik navragen": "Dit moet je eerst navragen bij <naam>. Hoe verder?" Options for both: Zo laten staan met open
vragen | Er een onderzoek van maken | Toch doorgaan.

## How to ask
- Header: number and round, "3 · Techniek · nog hooguit 3"; the announced count only goes down.
- Every option shows as preview the exact line it becomes in the story. "Weet ik nog niet" is always an option and
  becomes "Open vraag: ... (vraag: <rol>)".
- The question tool per client: opencode several questions as tabs in one call where a
  round allows it; a tool with at most 4 questions or options: spread them; no question tool: a numbered list.
- Rounds 1-3: one question per call, so each answer steers the next. Rounds 4-6 may be combined.

## The end
One read-back in the nu-straks build-up (sentence, Nu | Straks, Omvang, rule, Details, Waar, Zie ook, Samen met, the
criteria, the Aanpak in short); the open questions numbered with their block and whom to ask; a criterion that depends on
an open question gets "(na open vraag)"; the lines "Niet gevraagd (budget op): ..." and "Overgeslagen (geen aanleiding):
..."; an answer you shortened marked "(ingekort)"; the verdict as `dpek story check` prints it ("Open vragen: 1 · klaar
om te schatten" / "Open vragen: 2 · nog niet te schatten"). Then the one yes: Toepassen | Eerst aanpassen | Niet
toepassen, bewaar als voorstel. Toepassen is the normal `dpek story refine`; after it the link and the open questions,
no closing question.
