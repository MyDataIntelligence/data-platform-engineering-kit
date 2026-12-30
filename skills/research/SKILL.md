---
name: research
description: "Checks feasibility and locates Terraform resources. Use when asked what Fabric, Azure DevOps, dbt or CI/CD can do, 'kan ik in Fabric ...', 'kan een pipeline een notebook starten', 'is het mogelijk om', 'werkt X samen met Y', 'zoek uit of', 'hoe zou dat kunnen', 'can I ... from a pipeline', 'is it possible to', '/kan-dit', '/can-it'. Respect source limits. In Terraform, 'where is this defined in Terraform', 'what does this change touch', 'waar staat de state', 'moet er een plan komen'."
---
# Research: is this possible? Where is it in Terraform?

## When
Local sources only, offline or “geen API-aanroepen”? Use only the supplied material. No probes, web, API calls or trial runs.
Check feasibility in Fabric, Azure DevOps, dbt or CI/CD from evidence. Answer brief follow-ups in chat. Save a report for "zoek uit", "onderzoek", /kan-dit or a standalone request. Also locate Terraform definitions. Skip `team.yaml`.

## Steps
### Is this possible ("kan dit?", /kan-dit)
Separate support from live verification. Documented capability? “Ja, volgens <bron>.” List untested access and capacity under risks. Use “Deels” only for partial support, “Onbekend” for missing evidence.
1. Offline, quote the local source and say what remains unverified. Only when allowed, use one or two read-only probes such as `dpek probe api --get <docs url>` (prints the page's main text), `dpek probe fabric capacity --feature <name>`, `dpek probe fabric endpoint workspaces/{workspace}/<path>`, `dpek probe devops feature pipelines`. Link any Learn pages used.
2. Write one temporary `report.md` outside the repo and its research archive using your file-write tool, in the team language with exactly these headings (no template call needed): `# <question>`, `## Verdict` (Ja/Nee/Deels/Onbekend), `## Hoe`, `## Bewijs` (local evidence or probe and YES/NO/UNKNOWN), `## Waar hoort het: Fabric, DevOps/CI-CD of beide?` (`### Fabric`, `### Azure DevOps`, `### Samen`, ending "Advies: ..."; see [where](references/where.md)), `## Bronnen` (link and date), `## Grenzen en risico's`, `## Inschatting inspanning`, `## Open vragen`. Mark what has no source `niet geverifieerd`.
3. Always last: `dpek research save --file report.md`. It checks the headings and prints `saved <path>`. The task is not done before that line; a report only in the chat counts as not done. `--wiki <page>` only when the user asked for the wiki.
4. Answer in the chat with the verdict and the "how" in a few lines and the saved path. A proof of concept is a separate request.

Online example for “Kan een DevOps-pipeline een Fabric-notebook starten?”
```sh
dpek probe api --get https://learn.microsoft.com/fabric/data-engineering/notebook-public-api
dpek research save --file report.md
```
Two calls.

### Terraform ("waar staat dit in Terraform", "wat doet dit plan")
Find and explain, never apply: [terraform](references/terraform.md). Never run `terraform`, `tofu` or `terragrunt` yourself (not even `fmt`) and never read or touch state. Read a plan only through dpek: `dpek tf plan --pr <id>`. Applying happens only in the pipeline, after approval by a person.

## What the CLI fills
Probes use the user's sign-in and print YES, NO or UNKNOWN with the status; a docs page gives its main text. Repository list, clone folder, pipeline names and run state.

## If it fails
A source reports a monthly quota limit? Stop repeating that lookup. Stay within the allowed sources. Mark gaps. Not signed in: `dpek doctor`. UNKNOWN is not NO: report a 403 as open. A missing heading: save names it, add it and save again. Never invent file names, resource names or plan output.

Done is done: no closing question (gokje excepted).
