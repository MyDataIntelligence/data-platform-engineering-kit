---
name: research
description: "Researches with live probes whether something is possible, and finds infrastructure in Terraform. Use when the user asks whether something is possible or how it could work in Fabric, Azure DevOps, dbt or CI/CD, even without the word 'kan-dit': 'kan ik in Fabric ...', 'kan een pipeline een notebook starten', 'is het mogelijk om', 'werkt X samen met Y', 'zoek uit of', 'hoe zou dat kunnen', 'can I ... from a pipeline', 'is it possible to', '/kan-dit', '/can-it'. Research with dpek probes and keep a report; never answer from memory. Also when the question is about Terraform or infrastructure code: 'where is this defined in Terraform', 'what does this change touch', 'waar staat de state', 'moet er een plan komen'."
---
# Research: is this possible? Where is it in Terraform?

## When
A question about what Fabric, Azure DevOps, dbt or CI/CD can do: research it with the CLI, never from memory. A yes/no question in the conversation: one probe, answer in the chat; the report and `research save` only for "zoek uit", "onderzoek", /kan-dit or a question that is the whole request. Or where something is defined in Terraform. Do not read `team.yaml`.

## Steps
### Is this possible ("kan dit?", /kan-dit)
1. If limited to supplied sources, use those alone. Otherwise probe read-only with one or two commands: `dpek probe api --get <docs url>` (prints the page's main text), `dpek probe fabric capacity --feature <name>`, `dpek probe fabric endpoint workspaces/{workspace}/<path>`, `dpek probe devops feature pipelines`. Add Microsoft Learn sources with a link.
2. Write one temporary `report.md` outside the repo and its research archive using your file-write tool, in the team language with exactly these headings (no template call needed): `# <question>`, `## Verdict` (Ja/Nee/Deels), `## Hoe`, `## Bewijs` (probe command and YES/NO/UNKNOWN), `## Waar hoort het: Fabric, DevOps/CI-CD of beide?` (`### Fabric`, `### Azure DevOps`, `### Samen`, ending "Advies: ..."; see [where](references/where.md)), `## Bronnen` (link and date), `## Grenzen en risico's`, `## Inschatting inspanning`, `## Open vragen`. Mark what has no source `niet geverifieerd`.
3. Always last: `dpek research save --file report.md`. It checks the headings and prints `saved <path>`. The task is not done before that line; a report only in the chat counts as not done. `--wiki <page>` only when the user asked for the wiki.
4. Answer in the chat with the verdict and the "how" in a few lines and the saved path. A proof of concept is a separate request.

Example: "Kan een DevOps-pipeline een Fabric-notebook starten?"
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
Not signed in: `dpek doctor`. UNKNOWN is not NO: report a 403 as open. A missing heading: save names it, add it and save again. Never invent file names, resource names or plan output.

Done is done: no closing question (gokje excepted).
