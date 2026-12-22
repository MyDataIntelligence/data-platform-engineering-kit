**dbt in Fabric · Les 2 van 4 · 25 min**

**Vorige les:** In [01 · Maak je project klaar](/Workshops/dbt%20in%20Fabric/01%20Maak%20je%20project%20klaar) heb je het dbt-project geopend en de verbinding met je eigen werkruimte getest. Je werkt verder in dezelfde map en op dezelfde branch.

**In deze les:** Je zet drie fietsritten in een bestand en laat dbt per station tellen hoeveel ritten er waren en hoe lang ze samen duurden.

**Verwacht resultaat:** De tabel `ritten_per_station` heeft twee rijen: Centrum met 2 ritten en 42 minuten, Haven met 1 rit en 18 minuten.

## Vooraf nodig
Je gebruikt het project en de terminal uit les 01. Controleer met `dbt debug` dat de verbinding nog werkt: de uitvoer eindigt met `All checks passed!`.

[Optioneel: download het oefenpakket](solution.zip). Alle code staat ook op deze pagina; gebruik alleen de bestanden die de stappen noemen.

<details open>
<summary><strong>Stap 1 · Maak de invoer</strong></summary>

> **Wat is een seed?** Een seed is een CSV-bestand in je project dat dbt als tabel laadt. Dat past bij een kleine, vaste lijst, zoals de drie ritten hieronder.

1. Maak in de map `seeds` het bestand `ritten.csv`.
2. Plak deze regels in het bestand en sla het op. De eerste regel bevat de kolomnamen.

```csv
rit_id,station,minuten
1,Centrum,12
2,Centrum,30
3,Haven,18
```

> **Verwacht resultaat:** `seeds/ritten.csv` heeft vier regels: de kolomnamen en drie ritten.

</details>

<details>
<summary><strong>Stap 2 · Tel de ritten per station</strong></summary>

1. Maak in de map `models` het bestand `ritten_per_station.sql`.
2. Je wilt per station het aantal ritten en het totaal aan minuten. Welke kolom zet je achter `group by`? Probeer het eerst zelf.

<details>
<summary><strong>Bekijk het antwoord en de SQL</strong></summary>

Je groepeert op `station`: elk station wordt één rij. Plak deze SQL in `models/ritten_per_station.sql`:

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
| --- | --- | --- |
| `config(materialized='table')` | Laat dbt een tabel bouwen. | Zonder deze regel maakt dbt standaard een view. |
| `ref('ritten')` | Verwijst naar de seed uit stap 1. | De naam zonder `.csv`. |
| `group by station` | Maakt één rij per station. | Elke kolom zonder `count` of `sum` hoort hier. |

</details>

<details>
<summary><strong>Waarom ref() en niet de tabelnaam?</strong> · optioneel</summary>

Met `ref()` weet dbt dat het model de seed nodig heeft, en bouwt het ze in de goede volgorde. Typ je de tabelnaam zelf, dan gaat die volgorde verloren. In de [dbt-naslag over ref](https://docs.getdbt.com/reference/dbt-jinja-functions/ref) staan alle vormen, ook voor een model uit een ander project.

</details>

> **Verwacht resultaat:** `models/ritten_per_station.sql` verwijst met `ref('ritten')` naar de seed. Er is nog geen tabel gebouwd.

</details>

<details>
<summary><strong>Stap 3 · Bouw en controleer het resultaat</strong></summary>

> **Let op:** `dbt build` schrijft naar het lakehouse uit je profiel. Controleer in de uitvoer van `dbt debug` dat dat je eigen werkruimte is.

1. Voer in de terminal uit:

```bash
dbt build --select ritten+
```

2. Wacht tot de uitvoer `Completed successfully` meldt. Het plusteken neemt alles mee wat op de seed voortbouwt: hier het model.
3. Open in de portal het lakehouse van je werkruimte en kies **Tables**.

   ![De lijst Tables met de tabellen ritten en ritten_per_station](images/02-01.png =480x)

   <small><em>Staat `ritten_per_station` er niet? Vernieuw de lijst.</em></small>

4. Open `ritten_per_station` en vergelijk de rijen met de tabel hieronder.

| station | aantal_ritten | totaal_minuten |
| --- | --- | --- |
| Centrum | 2 | 42 |
| Haven | 1 | 18 |

![De tabel ritten_per_station met twee rijen: Centrum 2 en 42, Haven 1 en 18](images/02-02.png =800x)

<small><em>Reken na: Centrum is 12 + 30 = 42 minuten. Een geslaagde build alleen laat deze waarden niet zien.</em></small>

> **Verwacht resultaat:** Twee rijen: Centrum met 2 ritten en 42 minuten, Haven met 1 rit en 18 minuten.

</details>

<details>
<summary><strong>Extra oefening (optioneel)</strong></summary>

**Optioneel · 5 min.** Voeg aan `seeds/ritten.csv` een vierde rit toe: `4,Park,25`. Voorspel eerst hoeveel rijen `ritten_per_station` daarna heeft, en bouw dan opnieuw.

<details>
<summary><strong>Toon het antwoord</strong></summary>

Drie rijen. Park is een nieuw station en krijgt een eigen rij met 1 rit en 25 minuten; Centrum en Haven veranderen niet. Haal de regel daarna weer weg en bouw opnieuw, zodat je de volgende les met drie ritten begint.

</details>

</details>

<details>
<summary><strong>Als het misgaat</strong></summary>

| Melding | Controle |
| --- | --- |
| `Compilation Error` met `ritten` | Staat het bestand in `seeds` en heet het `ritten.csv`? In `ref()` staat de naam zonder `.csv`. |
| `Database Error` bij de seed | Staat er een komma tussen de velden, en geen puntkomma? |
| De tabel staat niet in het lakehouse | Vernieuw **Tables** en controleer in de uitvoer van `dbt debug` naar welke werkruimte je schrijft. |

</details>

## Verder
**Je hebt een seed en een model dat erop voortbouwt.** In de volgende les gaan we aan de slag met tests op deze tabel: [03 · Test je data](/Workshops/dbt%20in%20Fabric/03%20Test%20je%20data). Je gebruikt dezelfde seed, hetzelfde model en dezelfde branch.

Naslag: [dbt: seeds](https://docs.getdbt.com/docs/build/seeds) voor wanneer een seed past en wanneer niet · [dbt: build](https://docs.getdbt.com/reference/commands/build) voor wat `build` doet, en in welke volgorde.
