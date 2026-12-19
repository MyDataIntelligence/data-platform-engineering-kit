# Refine met vragen

Een gewone refine (`/refine 123`) geeft één voorstel en vraagt één keer "ja". Met vragen (`/refine 123 vragen`, of in
woorden "refine 123 met vragen", "stel vragen", "interactief") stelt de agent eerst een paar korte vragen. Het doel is een
story die het **team** begrijpt: elke vraag is een vraag die het team in de refinement of tijdens het bouwen gaat stellen,
nu al gesteld zodat de story het antwoord geeft. Geen overhoring, geen strikvragen, geen tegenvragen.

## Wanneer

- Alleen als je erom vraagt. `/refine 123` blijft zoals het was; "direct" betekent geen vragen.
- Eindigt een gewone refine met 2 of meer open vragen, dan staat er: "Nog niet te schatten: 2 open vragen. Typ 'vragen'
  voor een paar korte vragen."
- Later nog eens `/refine 123 vragen` vraagt alleen wat nog een "Open vraag" is; "meer vragen" geeft er hooguit 3 bij.

## Eerst zoeken, dan vragen

Voor de eerste vraag haalt de agent alle feiten op met één commando:

```
dpek story refine-facts --id 123 --json
```

Dat geeft (alleen lezen, schrijft niets):

| Veld | Wat |
| --- | --- |
| `class` | A refactor of code verplaatsen · B tabel of model · C orkestratie of planning · D rapport · E onderzoek of vaag |
| `blocks` | per blok van de story (Omvang, Waar, rol, zodat, Nu/Straks, Aanpak, wat erbij hoort, criteria, Samen met): `known`, `guess` of `open`, met de bron |
| `found` | wat zoeken in de code vond: plekken, soorten, repos, op welke term |
| `related` | andere stories vóór het werk die overlappen (`nearSame`: lijkt hetzelfde) |
| `budget` | hoeveel vragen hooguit en welke rondes (zie onder) |
| `lookups` | elk opgehaald feit: gelukt, mislukt met de reden, overgeslagen met de reden, of voor de agent zelf (Fabric, dbt, pipelines) met het commando |

Alleen een blok dat `guess` of `open` is krijgt een vraag. De agent begint met één regel, bijvoorbeeld: "Gevonden: 23
plekken, 3 soorten, 2 repos, 1 story die overlapt. Ik vraag alleen wat het team straks wil weten en ik niet kon vinden:
hooguit 6 vragen."

## De rondes

Altijd in deze volgorde; een ronde waarvan alles al bekend is valt weg.

1. **Klopt dit** — wat er gevonden is, en een story die hetzelfde lijkt.
2. **Waarom** — waarom dit nu moet (wanneer ging het mis, wat kostte dat), en bij de story van een ander: weet je wat die bedoelt?
3. **Techniek** — alleen vragen van de soort story: waar komt de ene plek, wat is één rij, wat als de run twee keer draait, wat moet klaar zijn voordat dit draait, hoe terug na de release.
4. **Wat hoort erbij** — wat doen we bewust niet.
5. **Bewijs** — wat laat je het team zien om te bewijzen dat het werkt.
6. **Grootte en volgorde** — alleen als het groot is of een andere story dezelfde bestanden raakt.

Een onderzoek (klasse E) krijgt in plaats van 3-6: welke vraag moet met ja of nee beantwoord zijn, hoeveel tijd mag het
kosten, wat ligt er als het af is. Die drie passen altijd: ronde 1 vraagt er 1, ronde 2 hooguit 1.

Hooguit 6 vragen; een kleine story hooguit 3; een onderzoek of vage story hooguit 5. Bij elke vraag zie je welke regel
het in de story wordt. "Weet ik nog niet" kan altijd en wordt "Open vraag: ... (vraag: <rol>)".

## Het einde

De agent laat de hele story één keer zien, met de open vragen genummerd, wat niet gevraagd is en waarom, en het oordeel:
"Open vragen: 1 · klaar om te schatten" of "Open vragen: 2 · nog niet te schatten". Daarna één keuze: Toepassen | Eerst
aanpassen | Niet toepassen, bewaar als voorstel. `dpek story check --id 123` laat hetzelfde oordeel zien, en noemt een
criterium dat van een open vraag afhangt. Het oordeel telt ook de open vragen in de Straks-cel en is nooit lager dan
het aantal dat de Omvang-regel zelf noemt ("3 open vragen").

Zie ook: [de nu-straks opbouw](story-nu-straks.md).
