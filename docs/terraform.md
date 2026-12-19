# Terraform met dpek

dpek laat je zien wat een Terraform-wijziging gaat doen, in gewoon Nederlands, vóór je een PR goedkeurt. Wat verdwijnt of
vervangen wordt staat altijd bovenaan. dpek past zelf nooit iets toe: toepassen doet alleen de pipeline, na goedkeuring
door een mens.

De regels in dpek stoppen ongelukken, geen opzet. De echte grens is dat jouw eigen account niet mag schrijven; dat regelt
je team, niet dpek.

## Wat dpek doet

| Commando | Wat het doet | Login nodig |
|---|---|---|
| `dpek tf where` | Waar de Terraform van deze repo staat: mappen, `required_version`, providers uit de lock file, de state per omgeving (opslagaccount, container, key), de omgevingen en de pipeline die toepast. | Nee, alleen bestanden |
| `dpek tf where <naam>` | Waar een resource, module, groep of service principal voorkomt, in deze repo en in de andere clones op je pc. | Nee, alleen bestanden |
| `dpek tf whoami` | Wie er met az is ingelogd, welke subscription de repo noemt, of er een schrijfrol is gevonden, en wat dpek niet kan nakijken. | Je eigen az-login (alleen lezen van je rollen) |
| `dpek tf plan --pr <id>` | Het plan dat de PR-build al maakte, uit het log van die build. Eerst LET OP (wat verdwijnt of vervangen wordt, en elke wijziging aan toegang en identiteit), daarna de rest als aantallen. | Je gewone Azure DevOps-login, geen Azure |
| `dpek tf explain <adres>` | Eén regel uit de laatste samenvatting uitgelegd: wat het teken betekent, waarom, het gevolg, en één vraag voor de review. | Nee |

Voorbeeld:

```
$ dpek tf plan --pr 412
Plan uit de PR-build (run 20261218.3, stage Plan dev)
Gepland door: de pipeline (zijn service connection), niet door jou
Build is van dezelfde commit als de PR: ja

Nieuw 2 · Aangepast 0 · Vervangen 1 · Verwijderd 1
Terraform zelf: Plan: 3 to add, 0 to change, 2 to destroy.

LET OP
 -  azuread_group_member.eng["sp-fabric-dev"]  verwijderd
    Dit lid verliest toegang via de groep.
-/+ azurerm_role_assignment.fabric_contrib     vervangen
    Eerst weg, dan nieuw: toegang valt even weg. Reden: principal_id wijzigt (nieuwe waarde nog niet bekend).

Rest: 2 nieuw (resource group, storage container)

Na merge plant de pipeline opnieuw; het kan dan anders zijn.
```

Meer plannen in één build (een per omgeving): elk krijgt een eigen blok `== <stage> (stap <naam>) ==`.

Is de build van een oudere commit dan de PR, dan zegt dpek "VEROUDERD" en geeft het geen samenvatting. Herkent dpek het
formaat van het log niet, of klopt de eigen telling niet met de regel `Plan: ...` van Terraform, dan geeft het ook geen
samenvatting, alleen de reden.

### Wat er uit het log komt, en wat nooit

Het log gaat eerst door dezelfde `redact()` als de andere logs van dpek. Daarna rekent dpek in code uit: het adres, de
actie (nieuw, aangepast, vervangen, verwijderd, gelezen), de reden ("forces replacement"), de namen van attributen, en
waarden uit een korte lijst: naam, locatie, sku, rolnaam, scope, object-id en type. Een waarde die nog niet bekend is heet
"nog niet bekend". Nooit: state, outputs, waarden van variabelen, geheimen of ruwe regels uit het log.

Eén keer gezegd, niet verborgen: object-id's, namen van subscriptions, scopes en sleutels uit lijsten (soms e-mailadressen)
gaan wel naar het model van je agent. Of jouw organisatie dat toestaat: vraag het (zie de checklist).

## Wat dpek nooit doet

- Zelf `terraform`, `tofu` of `terragrunt` draaien, ook niet `fmt`. In opencode staat dit in de weigerlijst van elke agent,
  op het woord (dus ook met een pad ervoor, `terraform.cmd`, `Start-Process` of een container); lezen (`cat`, `rg`,
  `git grep`, `dpek`) mag wel. In de andere clients staat het in de regeltekst; voor VS Code Copilot zie
  docs/agents.md (`chat.tools.terminal.autoApprove`: laat VS Code het je vragen).
- `apply`, `destroy`, `import`, `state` en dergelijke: die bestaan niet in `dpek tf`. `dpek tf apply` zegt: "Dit commando
  bestaat niet, bewust. Toepassen gebeurt alleen in de pipeline, na goedkeuring."
- Een geheim maken of tonen. Geweigerd voor de agent: `az ad sp create-for-rbac`, `az ad app credential reset`,
  `az ad sp credential reset`, `az keyvault secret show|set|download`, `az storage account keys`,
  `az account get-access-token`, `az storage blob download|upload|lease`, `az account set`. Eerst vragen:
  `az role assignment`, `az role definition`, `az ad group member`, `az ad app permission`, `az keyvault set-policy|purge`,
  `az rest`, `az deployment ... create`, `az resource create|update`, `aztfexport`, en de omwegen om dpek heen:
  `az repos pr update --status completed` (ook met `=`), `az pipelines run`, `az pipelines build queue`, `az devops invoke`.
- State, plan-bestanden, `.terraform/`, `crash.log` committen. `dpek commit` laat een nieuwe `*.tfstate*`, `*.tfplan`,
  `tfplan` (zoals `-out=tfplan`), een plan-achtige naam naast `*.tf` (`plan.out`, `dev.plan`), elk zip-bestand met een
  Terraform-plan erin, `crash.log` en een nieuwe (niet getrackte) `terraform.tfvars` of `*.auto.tfvars` weg; een commit waar toch state of een
  plan-bestand in zit stopt, zonder uitzondering.
- Een PR afronden in een Terraform-repo als agent. Mergen is toepassen: alleen een mens rondt hier een PR af, ook niet met
  auto-complete (`dpek pr complete`, `--auto`, `/finish`, `story run`).
- Een pipeline met een apply- of destroy-stap starten zonder jouw ja, elke keer opnieuw. De agent vraagt het en voegt pas
  daarna `--allow-apply` toe; opencode vraagt het je dan zelf nog een keer. Kan dpek niet alles van de pipeline lezen (een
  template uit een andere repo, een scriptbestand dat er niet is, een pipeline van een repo zonder clone op je pc), dan telt
  hij als een pipeline die kan toepassen.
- Parameters meegeven aan een Terraform-pipeline (zoals `action: destroy`).
- In een review een wijziging aan pipeline-YAML van een infra-repo licht nemen: die staat altijd onder "HOOG RISICO", met
  wat er gebeurt (weggehaalde `environment:`, `-auto-approve`, een andere service connection, een destroy-stap).
- Over een account zeggen dat het alleen kan lezen. `dpek tf whoami` zegt hoogstens "geen schrijfrol gevonden (niet
  volledig gecontroleerd)": PIM, groepen in groepen, Entra-rollen, eigenaarschap van apps en groepen, Fabric en Azure
  DevOps kijkt dpek niet na. Een rol beoordeelt dpek op zijn rechten (write, delete, action); kan hij die niet lezen, dan
  op de naam, en dat staat er dan bij.

## Checklist: wat je zelf regelt of vraagt aan team of IT

- [ ] Sta je permanent op Contributor of Owner, of via PIM? Vraag: standaard alleen Reader, schrijfrollen alleen tijdelijk via
      PIM. Dit is de enige maatregel die echt werkt.
- [ ] Welke subscriptions en welke Terraform-repo's vallen onder jou? Welke zijn dev, acc, prd?
- [ ] Mag je de Terraform-state lezen met je eigen account, per repo? State bevat geheimen; sommige teams zeggen terecht nee.
      Dan blijft het bij het plan uit de PR-build.
- [ ] Is het opslagaccount met de state bereikbaar vanaf je pc (firewall, private endpoint)?
- [ ] Gebruikt de state Entra-login of een account key? Met een key bestaat "alleen lezen" niet.
- [ ] Hebben de PR-builds een plan-stap? Zo niet, vraag erom; zonder die stap werkt `dpek tf plan --pr` niet.
- [ ] Staat er op de omgeving én op de service connection een goedkeuring en een branch-controle (alleen main)? dpek leest
      dit nu nog niet uit.
- [ ] Staan versiebeheer en soft delete aan op het state-account? Dat is het vangnet als er toch iets misgaat.
- [ ] Mag terraform op de werk-pc, en welke versie? Blokkeert de proxy registry.terraform.io?
- [ ] Is er een sandbox-subscription om te oefenen? Zonder sandbox oefen je nergens met apply.
- [ ] Later: een aparte identiteit zonder schrijfrechten voor plannen. Welke rollen die minimaal nodig heeft: niet nagekeken.
- [ ] Mag je object-id's en namen van subscriptions delen met de modellen van je agent?

## Leerpad eerste week

Elke dag eindigt met `/check`. Vaste volgorde bij uitleg: (1) wat verdwijnt of wordt vervangen, (2) toegang en identiteit,
(3) de rest als aantallen. `/leer` en `/check` kennen die volgorde: bij een wijziging met *.tf-bestanden noemen ze het
plan-commando en, bij een identiteits-PR, de vaste vragen hieronder.

- **Dag 1: wat is Terraform.** HashiCorp "Get Started - Azure", les 1 t/m 5. Alleen uitvoeren in een sandbox. Geen sandbox:
  alleen lezen, niets toepassen.
- **Dag 2: één echte repo lezen.** Variabelen, outputs, state op afstand. `dpek tf where` in één repo: welke mappen, welke
  state, welke pipeline.
- **Dag 3: een plan lezen.** De tekens `+ ~ -/+ +/- - <=`, "forces replacement", "(known after apply)", waarom state
  geheimen bevat. Drie echte PR-plannen met `dpek tf plan --pr` en `/leer`; één regel dieper met `dpek tf explain`.
- **Dag 4: modules en versies.** `?ref=`, de lock file, waarom een losse versie gevaarlijk is. De pipeline van begin tot
  eind: plan-stage, goedkeuring, apply-stage.
- **Dag 5: identiteit.** App-registratie = het paspoort-ontwerp; service principal = de persoon in jullie tenant; geheim of
  federatie = hoe hij bewijst wie hij is. Groepen, role assignments, hoe de service connection inlogt. `dpek tf whoami`.
  Eén kleine eigen PR, pas goedgekeurd na `/check`.

Vaste vragen van `/check` bij een identiteits-PR: Wie krijgt toegang (een groep, geen persoon)? Waartoe (de kleinste
scope)? Welke rol? Wie verliest toegang, al is het een minuut? Komt er een nieuw geheim, en waar staat het na apply? Welke
omgeving?

## Eerlijke grenzen

- Regels zijn geen slot. Met je eigen `az login` kan een agent ook zonder het woord terraform iets wijzigen (PowerShell, een
  script, een hernoemde exe, een token). De regels vangen ongelukken; alleen een account zonder schrijfrol houdt echt iets
  tegen.
- `dpek tf plan --pr` leest een log. Dat formaat is niet stabiel; bij twijfel geeft dpek geen samenvatting, alleen de reden.
  Meerdere verschillende plannen in één stap (terragrunt run-all, een lus) geven ook geen samenvatting. Een plan-stap die
  mislukte, werd overgeslagen of niet gelezen is, staat onder "Niet gelezen".
- "LET OP" kent acht soorten toegang en identiteit plus een bredere lijst (elk `azuread_*`-type, federated credentials,
  permission grants, rol-definities, managed identities, key vault-geheimen, service connections). Een type daarbuiten kan
  nog steeds toegang geven.
- De pipeline plant na merge meestal opnieuw: wat je beoordeelde is dan niet per se wat wordt toegepast.
- Nog niet in deze versie: lokaal plannen (`--env`), `dpek tf fmt` en `dpek tf check`, drift, Terragrunt-specifieke
  dingen, HCP Terraform, namen bij object-id's.
