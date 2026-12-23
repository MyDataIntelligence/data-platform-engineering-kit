---
name: dbt
description: "Builds, tests and explains dbt models with dpek. Use when the repo is a dbt project (dbt_project.yml) and the user wants models built, tested, checked or explained: 'draai dbt', 'run the dbt tests', 'waarom faalt deze dbt test', 'wat raakt deze model-wijziging', 'maak yaml voor dit model', 'dbt impact'."
---
# dbt

## When
A `dbt_project.yml` is in the repository. Local dbt runs through `dpek dbt`; Fabric writes go through `dpek fabric dbt run --workspace <ws>`.

## Steps
For a targeted YAML edit, use step 4 directly. No intake or model run.

1. Orient: `dpek dbt detect` (project, adapter, versions, last run). Setup problems: `dpek dbt check`.
2. Run only what changed: `dpek test changed --run`, or by hand:

```sh
dpek dbt impact --base main
dpek dbt build --select "stg_orders+ mart_orders"
dpek dbt test --select state:modified+ --state prod-state --defer
```

3. A failure: `dpek dbt failures` shows the failed test, its compiled SQL and the first 5 failing rows. Fix the cause (model, data, or an expectation that is really wrong); never delete or loosen a test to get green.
4. Models need YAML: `dpek dbt yaml check`, then `dpek dbt yaml scaffold <model> --write` (add `--unit-test` for models with real logic) and fill in the TODO descriptions.
5. In a PR with dbt changes: `dpek dbt impact --write` puts the affected models, tests and exposures in the PR.

Fabric target (adapter `fabric` or `fabricspark`): `dpek dbt build` refuses; use `dpek fabric dbt run --workspace <your DEV or FEATURE workspace> --command build --select "stg_orders+"`. Reads (`test`, `compile`, `show`, `ls`) work locally.

## What the CLI fills
Project folder, profile target, `--project-dir`, `.env`, the selector words for the changed models. Do not ask for them.

## If it fails
`capacity is full` (HTTP 430): `dpek fabric spark sessions --workspace <ws>`, stop an idle one, run again. No dbt found: install dbt in the project `.venv`. Errors and selectors: [dbt reference](references/dbt.md).

Rules: never print profile secrets; never run against ACC or PRD; a model change without its tests run is "nog niet uitgevoerd" in the PR. `dpek dbt check` says dbt or `profiles.yml` is missing: that fact in the PR, no retry or extra subagent.
