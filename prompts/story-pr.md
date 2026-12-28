---
title: Create / Update Pull Request
slash: /story-pr
goal: Een pull request volgens het teamtemplate, met de criteriatabel.
reads: De commits, het teamtemplate, de criteria en hun teststatus.
produces: Een PR (of concept) naar de doel-branch, zonder technische ruis.
---
# Create / Update Pull Request
Maak of werk de pull request bij voor story #{{story.id}} {{story.title}} van {{branch}} naar {{target}}.

## Doe
1. Schrijf alleen de koppen van het teamtemplate, kort en voor de reviewer, in het {{pr.language}}. Geen unit-testaantallen,
   geen omgevingsproblemen, geen interne afstemming.
2. Commits niet met `dpek commit` gemaakt: eerst `dpek guidelines check` en los op wat het noemt; wat overblijft komt als open punt in de PR, in één gewone zin. Dan `dpek pr create --body-file <bestand>` (bestaat de PR al, dan werkt hetzelfde commando hem bij). De sectie
   Acceptatiecriteria en "N/M bewezen" maakt dpek zelf.
3. Zijn niet alle criteria bewezen, dan stopt dpek met de keuzes: eerst testen (/story-test-fabric {{story.id}}), als
   concept (`--draft`) of toch (`--anyway`).{{#if draft}} Ik koos: als concept; gebruik `--draft`.{{/if}}{{#if anyway}} Ik koos: toch maken; gebruik `--anyway`.{{/if}}{{#if askChoice}} Leg de keuze aan mij voor; kies niet zelf `--anyway`.{{/if}}
4. Zet elk resultaat via dpek in de PR, niet alleen in de chat. Per test WAT je controleerde en de ECHTE uitkomst
   (aantallen rijen vóór/na, gecontroleerde kolommen en waarden, afwijkingen, welk criterium) — "geslaagd + link" alleen
   is niet genoeg: `dpek pr tests add --from-fabric-job <ws>/<item>/<job> --checked "<wat>" --expected "<verwacht>"
   --actual "<werkelijk>" --criterion <n>` (of `--from-run <id>`, `--link <url> --name <test>`).
   Voeg alleen op mijn uitdrukkelijke verzoek om een aparte reactie `--details-file q.md --yes-comment` toe.
   Dat plaatst de query en de uitkomst als gesloten reactie en zet de link in de PR. `fabric run --wait` geeft de feiten
   (rijen, duur). Data vóór/na met `dpek pr data-diff --write`. Het blok van een branch-template
   (bijvoorbeeld "Release metadata") blijft onderaan; dat doet dpek.
5. Meld de PR-link en hoeveel criteria bewezen zijn.

## Grenzen
{{limits}}
