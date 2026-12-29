<small>Training 1 · Je eerste tabel in Fabric · Les 2 van 2 · 25 min</small>

In [01 · Maak je project klaar](/Workshops/dbt%20in%20Fabric/01%20Maak%20je%20project%20klaar) heb je de dbt-job geopend en je werkruimte gecontroleerd. Nu zet je drie fietsritten in een bestand en laat je dbt per station tellen hoeveel ritten er waren en hoe lang ze samen duurden.

<div style="border-left:3px solid rgb(46,133,64);padding-left:12px;margin:12px 0;">

**Verwacht resultaat:** De tabel `ritten_per_station` heeft twee rijen: Centrum met 2 ritten en 42 minuten, Haven met 1 rit en 18 minuten.

</div>

## Vooraf nodig

Gebruik dezelfde featurebranch en dbt-job als in les 01. Kies per handeling één route. Werk je in Fabric? Laat de lokale instructies dicht. Bewerk dezelfde bestanden niet tegelijk in beide editors.

<div style="margin:8px 0 12px;">

<details>
<summary><img src="icons/monitor.png" alt="" width="16" height="16" style="vertical-align:middle;"/> Lokaal in VS Code · voorbereiding</summary>

Open een terminal in de map met `dbt_project.yml` en voer `dbt debug` uit. Ga verder als de uitvoer eindigt met `All checks passed!`.

</details>

</div>

[Optioneel: download het oefenpakket](solution.zip). Gebruik alleen de bestanden die de stappen noemen.

<div style="border:1px solid rgba(128,128,128,.32);padding:12px 16px;margin:10px 0;">

<details>
<summary><strong>Opdracht 1 · Maak de invoer</strong></summary>

<div style="margin:14px 0 0 16px;">

In deze opdracht maak je een seed <span title="Een seed is een CSV-bestand in je project dat dbt als tabel laadt. Dat past bij een kleine, vaste lijst, zoals de drie ritten hieronder."><img src="icons/info.png" alt="Uitleg" width="16" height="16" style="vertical-align:middle;"/></span> met drie ritten, die je straks als invoer voor je model gebruikt.

### 1.1 Maak het seedbestand

<div style="margin:12px 0 6px;"><img src="icons/globe.png" alt="" width="16" height="16" style="vertical-align:middle;"/> Fabric</div>

1. Open Explorer in je dbt-job.
2. Ga naar `seeds` → New file.
3. Maak `ritten.csv`.

<div style="margin:8px 0 12px;">

<details>
<summary><img src="icons/monitor.png" alt="" width="16" height="16" style="vertical-align:middle;"/> Lokaal in VS Code · in plaats van Fabric</summary>

Maak `seeds/ritten.csv` en sla het bestand op met Ctrl+S.

</details>

</div>

### 1.2 Vul het bestand met ritten

Plak de regels hieronder in het bestand en kies Save. De eerste regel bevat de kolomnamen.

<code>seeds/ritten.csv</code>

```csv
rit_id,station,minuten
1,Centrum,12
2,Centrum,30
3,Haven,18
```

<div style="border-left:3px solid rgb(46,133,64);padding-left:12px;margin:12px 0;">

**Verwacht resultaat:** `seeds/ritten.csv` heeft vier regels: de kolomnamen en drie ritten.

</div>

</div>

</details>

</div>

<div style="border:1px solid rgba(128,128,128,.32);padding:12px 16px;margin:10px 0;">

<details>
<summary><strong>Opdracht 2 · Tel de ritten per station</strong></summary>

<div style="margin:14px 0 0 16px;">

In deze opdracht lees je met `ref()` <span title="Met ref() verwijs je naar een seed of model in je project. dbt bouwt ze daardoor in de goede volgorde."><img src="icons/info.png" alt="Uitleg" width="16" height="16" style="vertical-align:middle;"/></span> de ritten uit de seed en tel je ze per station.

### 2.1 Maak het model

<div style="margin:12px 0 6px;"><img src="icons/globe.png" alt="" width="16" height="16" style="vertical-align:middle;"/> Fabric</div>

Explorer → `models` → New file → `ritten_per_station.sql`

<div style="margin:8px 0 12px;">

<details>
<summary><img src="icons/monitor.png" alt="" width="16" height="16" style="vertical-align:middle;"/> Lokaal in VS Code · in plaats van Fabric</summary>

`models/ritten_per_station.sql`

</details>

</div>

**Probeer het zelf.** Je wilt per station het aantal ritten en het totaal aan minuten. Welke kolom zet je achter `group by`?

<div style="margin:8px 0 12px;">

<details>
<summary>Bekijk het antwoord en de SQL</summary>

Je groepeert op `station`: elk station wordt één rij.

<code>models/ritten_per_station.sql</code>

```sql
{{ config(materialized='table') }}

select
    station,
    count(*) as aantal_ritten,
    sum(minuten) as totaal_minuten
from {{ ref('ritten') }}
group by station
```

| Onderdeel | Wat doet het? | Waar let je op? |
|---|---|---|
| `config(materialized='table')` | Laat dbt een tabel bouwen. | Zonder deze regel maakt dbt standaard een view. |
| `ref('ritten')` | Verwijst naar de seed uit opdracht 1. | De naam zonder `.csv`. |
| `group by station` | Maakt één rij per station. | Elke kolom zonder `count` of `sum` hoort hier. |

</details>

</div>

<div style="margin:8px 0 12px;">

<details>
<summary><img src="icons/info.png" alt="Uitleg" width="16" height="16" style="vertical-align:middle;"/> Waarom ref() en niet de tabelnaam?</summary>

Met `ref()` weet dbt dat het model de seed nodig heeft. Typ je de tabelnaam zelf, dan gaat die volgorde verloren. In de [dbt-naslag over ref](https://docs.getdbt.com/reference/dbt-jinja-functions/ref) staan alle vormen, ook voor een model uit een ander project.

</details>

</div>

<div style="border-left:3px solid rgb(46,133,64);padding-left:12px;margin:12px 0;">

**Verwacht resultaat:** `models/ritten_per_station.sql` verwijst met `ref('ritten')` naar de seed. Er is nog geen tabel gebouwd.

</div>

</div>

</details>

</div>

<div style="border:1px solid rgba(128,128,128,.32);padding:12px 16px;margin:10px 0;">

<details>
<summary><strong>Opdracht 3 · Bouw en controleer het resultaat</strong></summary>

<div style="margin:14px 0 0 16px;">

In deze opdracht bouw je <span title="Een build is een run waarin dbt je seeds laadt, je modellen bouwt en de tests uitvoert."><img src="icons/info.png" alt="Uitleg" width="16" height="16" style="vertical-align:middle;"/></span> de seed en het model en reken je één station na.

### 3.1 Bouw de tabel

**Let op:** Bouw alleen in je eigen werkruimte.

<div style="margin:12px 0 6px;"><img src="icons/globe.png" alt="" width="16" height="16" style="vertical-align:middle;"/> Fabric</div>

Kies build → Run in je dbt-job en wacht tot de run is geslaagd.

<div style="margin:8px 0 12px;">

<details>
<summary><img src="icons/monitor.png" alt="" width="16" height="16" style="vertical-align:middle;"/> Lokaal in VS Code · in plaats van Fabric</summary>

Het plusteken neemt alles mee wat op de seed voortbouwt.

```bash
dbt build --select ritten+
```

Wacht tot de uitvoer `Completed successfully` meldt.

</details>

</div>

### 3.2 Controleer de rijen

1. Open het lakehouse <span title="Een lakehouse is de plek in Fabric waar je tabellen en bestanden staan."><img src="icons/info.png" alt="Uitleg" width="16" height="16" style="vertical-align:middle;"/></span> van je werkruimte en vernieuw Tables.
2. Open `ritten_per_station`.

<div style="margin:8px 0 12px;">

<details>
<summary><img src="icons/image.png" alt="" width="16" height="16" style="vertical-align:middle;"/> Voorbeeld (optioneel) · De lijst Tables</summary>

![De lijst Tables met de tabellen ritten en ritten_per_station](images/02-01.png =360x)

<small><em>Staat `ritten_per_station` er niet? Vernieuw de lijst.</em></small>

</details>

</div>

<div style="border-left:3px solid rgb(46,133,64);padding-left:12px;margin:12px 0;">

Controle voor beide routes: je ziet één rij per station. Reken na: Centrum is `12 + 30 = 42` minuten.

</div>

| station | aantal_ritten | totaal_minuten |
|---|---:|---:|
| Centrum | 2 | 42 |
| Haven | 1 | 18 |

![De tabel ritten_per_station met twee rijen: Centrum 2 en 42, Haven 1 en 18](images/02-02.png =580x)

<small><em>Een geslaagde build alleen laat deze waarden niet zien.</em></small>

<div style="border-left:3px solid rgb(46,133,64);padding-left:12px;margin:12px 0;">

**Verwacht resultaat:** Twee rijen: Centrum met 2 ritten en 42 minuten, Haven met 1 rit en 18 minuten.

</div>

</div>

</details>

</div>

## Einde van training 1

Je hebt een seed en een model dat erop voortbouwt. Bewaar je branchnaam: training 2 gebruikt dezelfde job.

<div style="border:1px solid rgba(128,128,128,.32);padding:12px 16px;margin:10px 0;">

<details>
<summary><strong>Extra opdracht · Voeg een station toe (optioneel)</strong></summary>

<div style="margin:14px 0 0 16px;">

In deze opdracht voorspel je wat een nieuwe rit met je tabel doet.

> Optioneel · 5 min

Voeg aan `seeds/ritten.csv` een vierde rit toe: `4,Park,25`. Voorspel eerst hoeveel rijen `ritten_per_station` daarna heeft, en bouw dan opnieuw.

### Antwoorden

<details>
<summary><strong>Bekijk het antwoord</strong> · extra opdracht</summary>

Drie rijen. Park is een nieuw station en krijgt een eigen rij met 1 rit en 25 minuten; Centrum en Haven veranderen niet. Haal de regel daarna weer weg en bouw opnieuw, zodat je de volgende les met drie ritten begint.

</details>

</div>

</details>

</div>

## Verder

Je tabel telt de ritten per station. In [03 · Test je data](/Workshops/dbt%20in%20Fabric/03%20Test%20je%20data) maak je in dezelfde job bewust een fout om te zien hoe een test die vindt.
