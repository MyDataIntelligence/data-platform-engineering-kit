> Duur: 4 lessen, 100 min · Niveau: start · Laatst getest: 14-12-2026

Je begint met een leeg project en eindigt met een geteste tabel die elke ochtend wordt bijgewerkt. De serie is voor wie SQL kent en dbt nog niet.

## Wat is dbt en waarom gebruiken we het?
Met dbt schrijf je elke bewerking op je data als een kleine `select` in een eigen bestand: een model. In deze serie groeit een lijst van drie fietsritten uit tot een overzicht per station.

- **Herbruikbaar:** een model bouwt met `ref()` voort op een ander model, zonder de SQL te kopiëren.
- **Controleerbaar:** een test meldt het als een station dubbel voorkomt of een waarde ontbreekt.
- **Samen te onderhouden:** SQL en tests staan in Git, dus elke wijziging gaat door een pull request.

## Wat ga je doen?
1. **Voorbereiden:** je opent het project en test de verbinding met je eigen werkruimte.
2. **Bouwen:** je laadt drie ritten en telt ze per station.
3. **Testen:** je legt vast wat een geldige rij is, en ziet een test falen en slagen.
4. **Plannen:** je laat de pipeline de tabel elke ochtend bijwerken.

## Wat heb je nodig?
- Een branch met een eigen werkruimte, en schrijfrechten daarin.
- Een editor met een terminal, en dbt met de adapter van je team. Les 01 controleert beide.
- **Optioneel:** het oefenpakket van de les die je volgt. Alle code staat ook in de lessen.

## Waar begin je?
**[Start bij 01 · Maak je project klaar](/Workshops/dbt%20in%20Fabric/01%20Maak%20je%20project%20klaar).** Daar test je de verbinding met je eigen werkruimte.

::: mermaid
graph LR
  A[Project klaar] --> B[Ritten per station] --> C[Geteste tabel] --> D[Elke ochtend bijgewerkt]
:::

## De route
Per les zie je waar je mee eindigt en wat je daarvan in de volgende les gebruikt.

| Les | Duur | Je eindigt met | Dit gebruik je daarna |
| --- | --- | --- | --- |
| [01 · Maak je project klaar](/Workshops/dbt%20in%20Fabric/01%20Maak%20je%20project%20klaar) | 20 min | `dbt debug` meldt dat alle controles slagen. | **Naar 02:** dezelfde map, terminal en branch. |
| [02 · Bouw je eerste model](/Workshops/dbt%20in%20Fabric/02%20Bouw%20je%20eerste%20model) | 25 min | De tabel `ritten_per_station` heeft twee rijen. | **Naar 03:** de seed en het model krijgen tests. |
| [03 · Test je data](/Workshops/dbt%20in%20Fabric/03%20Test%20je%20data) | 25 min | Drie tests slagen, na één bewust gemaakte fout. | **Naar 04:** de pipeline draait dezelfde build. |
| [04 · Plan de build](/Workshops/dbt%20in%20Fabric/04%20Plan%20de%20build) | 30 min | De pipeline heeft de tabel één keer zelf bijgewerkt. | **Klaar.** Verder met de extra's. |

## Werkwijze
### Van bestand naar tabel

::: mermaid
graph LR
  A[Bestand aanpassen<br/>.sql of .yml] --> B[Pull request<br/>review] --> C[Pipeline<br/>bouwt en test] --> D[Tabel in Fabric]
:::

Je wijzigt alleen bestanden op je eigen branch; de pipeline bouwt en test ze voor de gedeelde omgevingen.

| Onderdeel | Zelf | Pipeline |
| --- | --- | --- |
| Een nieuw model | `.sql` in `models` | bouwt de tabel |
| Een test | regels in `schema.yml` | draait bij elke build |

## Extra's
- [Lineage bekijken](/Workshops/dbt%20in%20Fabric/Lineage%20bekijken): volg in 10 minuten welke modellen een wijziging raakt.

Naslag: [Handleiding](/Workshops/dbt%20in%20Fabric/Handleiding) voor de begrippen, en wat je doet bij een foutmelding.
