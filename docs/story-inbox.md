# Story inbox and personal knowledge

In VS Code, run **DPEK: Story Inbox** from the command palette. Pick a story to inspect evidence or prepare the next step in chat. The list shows local worktree sets and recorded checks. Use live criteria and PR checks before review. No hidden polling.

- `dpek insights inbox` ranks local records by next action. A clean checkout at recording time supplies the Git revisions. A different revision in any participating repository invalidates earlier evidence. Legacy records without revisions have unknown freshness. A local revision cannot establish what ran in Fabric.
- `dpek insights recall "order mapping"` searches personal Markdown, work errors and journal history for the current repository or set. A regular insights report also adds repeated messages from distinct conversations as proposed guidelines. Review suggestions before accepting them.
- `dpek insights remember --from solution.md --error 0123456789` stores a private copy. Use the actual ID from the error log or omit the option for a general lesson. Record the symptom, cause, fix and how you verified it. The next matching failure points to your local solution without printing its contents.
- **Remember Markdown Privately** stores the saved file under the local configuration folder in `insights/private-notes`. Delete the copy there to forget it. These files are local plaintext. Exclude credentials.
- **Search Local Knowledge** opens a record and can prepare a team guideline or wiki draft using only a summary you enter. Review and publish separately. The existing errors publication settings are independent of this notebook.

## Verified fixes

Open **Mijn kennis** in the status bar to browse records, filter by type and search across pages. The agent defaults now request recall on a failure and a local receipt only after a successful retest. With no logged error ID, for example:

```sh
dpek insights remember --query "Missing order_date" --cause "Old schema" --fix "Refresh the mapping" --proof "Order export test passed"
dpek insights recall --query "order_date" --kind private --page 1
```

Record only verified results. This is agent guidance, not an independent verification of the stated outcome. Existing team and story overrides can change the prompt.

## Prevent repeat failures

Before planning, run `dpek insights prevent --query "warehouse schema mapping"`. The CLI splits identifiers and ranks word overlap with earlier solutions, giving extra weight to symptom matches. It shows at most three distinct matches. Check the current code and turn each relevant risk into a specific preflight check or regression test. Old notes with a fix and verification remain searchable. Story context only includes a count and matching query terms. Keep the local evidence out of shared output.

After a green retest run `dpek insights remember --technical <file>` from the affected repository. Use a private JSON file outside the checkout, remove it afterwards and include only safe excerpts. An optional `--error <id>` links an existing error. Example:

```json
{
  "symptom": "Wrong warehouse column after mapping",
  "files": "mapping.ts resolveField",
  "cause": "Source name reused on target",
  "failed": "Retry left the same name",
  "fix": "Use the target field",
  "why": "Names differ across schemas",
  "before": "return source.name",
  "after": "return target.name",
  "prevent": "Test different source and target names",
  "proof": "mapping test passed with distinct names"
}
```

Optional string fields are `tags`, `story` and `commit`. The CLI reads repository and branch, can infer a numeric story from the branch and resolves an explicitly supplied Git hash. It never assumes HEAD contains the fix. The agent supplies the code and proof. The CLI does not independently execute the test. Review the saved Markdown via Mijn kennis.

## Verbetervoorstellen

Open **Mijn kennis → Verbetervoorstellen** of gebruik `dpek insights improve`. Dit leest lokale registraties zonder een externe dienst aan te roepen. Bij drie registraties of twee bekende stories met dezelfde fout in de afgelopen 30 dagen verschijnt een voorstel. Dezelfde runreferentie per bron, repository en fout telt één keer. Zonder referentie telt het tijdstip. Een geverifieerde technische notitie met een preventieve controle krijgt voorrang. De onderbouwing toont maximaal tien recente voorbeelden.

Het meest recente lokale gespreksrapport levert ook voorstellen bij herhaling in minstens twee gesprekken. Maak het rapport met `dpek insights`. Gebruik desgewenst `dpek insights weekly on`. De rapportage deelt de lokale onderbouwing niet. Herhaling is een aanwijzing en kan ook een normale terugkerende taak zijn.

- Bekijk en redigeer de samenvatting vóór je deze aan de chat geeft. De storyactie vraagt de agent eerst om een concept en bevestiging. Implementeren vraagt de agent om de wijziging te testen. Er is geen automatische push.
- Gebruik `dpek insights improve --ignore <id>` om een voorstel op deze pc te negeren. Met `dpek insights improve --restore <id>` verwijder je de keuze of de meting.
- Na invoering en verificatie start `dpek insights improve --applied <id>` een meting voor een terugkerende fout. Vergelijk 14 dagen vóór en na invoering. De eerste uitlezing na 14 dagen legt de nameting vast. Lees deze binnen 90 dagen uit voordat de loggegevens verlopen.
- De telling gaat over geregistreerde fouten. Minder werk, ontbrekende registraties of uitgeschakelde logging beïnvloeden de uitkomst. Een daling bewijst op zichzelf geen effect. Gespreksvoorstellen krijgen geen foutmeting.
