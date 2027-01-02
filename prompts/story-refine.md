---
title: Refine with Agent
slash: /story-refine
goal: Beschrijving, criteria en taken volgens het teamtemplate.
reads: De story, de lege secties van het template.
produces: Een voorstel per deel; de gebruiker kiest wat wordt toegepast.
---
# Refine with Agent
Verfijn {{story.type}} #{{story.id}} {{story.title}}. Schrijf niets naar Azure DevOps.

## Doe
Gaat de story over Azure Pipelines? Gebruik de skill `pipeline`. Controleer aanroepende YAML, templates, triggers en refs met `dpek pipeline refs --file <yaml>` en `dpek pipeline advise --file <yaml>`. Leg per relevant voordeel de keerzijde en de verificatie uit. Valideer de gevraagde wijziging. Houd overige adviezen apart.

1. `dpek stories refine-ask --id {{story.id}}`: het antwoord heeft `proposalFile`, de gaten en de huidige secties. Lees de
   story niet opnieuw.
2. Schrijf per deel dat je wilt veranderen een `## <kop>` uit het teamtemplate, en `## Tasks` met een regel `- <taak>` per
   nieuwe taak. Houd de feiten van de huidige tekst; laat delen weg die je niet zou veranderen.
3. Acceptatiecriteria krijgen per criterium `Hoe getest:` en `Bewijs:` eronder.
   Noemt `dpek story template` de "nu-straks build-up": volg die opbouw en haar grenzen (de zin eerst, Nu | Straks, één
   regel Omvang, dan de streep), criteria van één regel zonder `Hoe getest:`.
4. Toon per deel het voorstel naast de huidige tekst, in het {{language}}, en stop. Toepassen doet de gebruiker: in de
   story-browser, of hier door de delen te noemen; dan voer je uit
   `dpek stories refine-apply --id {{story.id}} --rev {{story.rev}} --parts <description,criteria,tasks,...>`.

Wil de gebruiker het per regel beoordelen (Refine-pagina, of een bericht "Refine story {{story.id}}: ..."): `dpek refine ask --id {{story.id}}` zegt de vorm, daarna `dpek refine write --id {{story.id}} --file <bestand>`; geen voorstelbestand.

## Grenzen
{{limits}}
