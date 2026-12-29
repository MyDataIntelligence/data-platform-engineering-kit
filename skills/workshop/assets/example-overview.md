Met dbt schrijf je elke bewerking op je data als een kleine query in een eigen bestand. In deze workshop begin je met drie fietsritten en maak je stap voor stap een getest overzicht per station.

Je begint in Microsoft Fabric. Daarna kun je de tabel elke ochtend laten bijwerken of lokaal verder werken in VS Code.

<small>Beginner · Basisroute 70 minuten · Geen lokale installatie nodig voor de basisroute</small>

[Start met les 01 · Maak je project klaar](/Workshops/dbt%20in%20Fabric/01%20Maak%20je%20project%20klaar) · [Bekijk alle workshops](/Workshops)

## Wat ga je leren?

| Onderdeel | Wat ga je doen? | Duur |
|---|---|---:|
| Training 1 · Je eerste tabel | Open je dbt-job en tel drie ritten per station. | 45 min |
| Training 2 · Tests | Laat een test falen, herstel de fout en zie de test slagen. | 25 min |
| Training 3 · Planning (optioneel) | Laat de pipeline de tabel elke ochtend bijwerken. | 30 min |

## Wat heb je nodig?

- Toegang tot de repository van je team en tot Fabric.
- Een eigen featurebranch met een werkruimte. <span title="Een featurebranch is een aparte versie van de projectbestanden waarin je je eigen wijzigingen bewaart."><img src="icons/info.png" alt="Uitleg" width="16" height="16" style="vertical-align:middle;"/></span>
- Alleen voor de lokale route: VS Code, en dbt met de adapter van je team.

<div style="margin:8px 0 12px;">

<details>
<summary><img src="icons/info.png" alt="Uitleg" width="16" height="16" style="vertical-align:middle;"/> Waarom gebruiken we dbt?</summary>

Een dbt-model is een SQL-query die één stap in de verwerking van je gegevens beschrijft. Zo gebruik je de losse ritten om een overzicht per station te maken.

- Herbruikbaar: met `ref()` bouw je verder op een ander model zonder de SQL te kopiëren.
- Controleerbaar: een test meldt het als een station dubbel voorkomt of een waarde ontbreekt.
- Samen te onderhouden: SQL en tests staan in Git, dus je ziet elke wijziging terug.

</details>

</div>

<div style="margin:8px 0 12px;">

<details>
<summary>Wat is het verschil tussen Fabric en VS Code?</summary>

Werk je in beide editors? Commit eerst in Fabric en haal die commit op in VS Code voordat je verdergaat.

| | <img src="icons/globe.png" alt="" width="16" height="16" style="vertical-align:middle;"/> Fabric | <img src="icons/monitor.png" alt="" width="16" height="16" style="vertical-align:middle;"/> VS Code |
|---|---|---|
| Bewerken | In de dbt-job | In de lokale Git-map |
| Uitvoeren | build → Run | `dbt build` in de terminal |
| Delen | Commit via Bronbeheer | Commit en push via Source Control |

</details>

</div>

## Direct aan de slag met je eigen job?

Wil je een dbt-job maken zonder de workshop te volgen? Ga dan direct naar de handleiding.

- [Een dbt-job aanmaken en instellen](/Workshops/dbt%20in%20Fabric/Handleiding)

<small>Laatst getest: 14 december 2026</small>
