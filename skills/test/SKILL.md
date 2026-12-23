---
name: test
description: "Runs Fabric, Robot, local tests and deploy checks. Compares JSON exports by key with dpek data compare. Use when checking duplicates, missing keys or nulls, or for 'test dit in Fabric', 'run it in Fabric', 'draai de Robot-tests', 'run the Robot tests', 'moeten de integratietests draaien' and before reporting tests in a PR. Also for job or DDL YAML and feature deployment before CD, e.g. 'test mijn YAML-wijziging voor ik push', 'draai de CD lokaal', 'zet dit in mijn feature-workspace zonder te wachten op de CD', 'preflight', 'run the deploy job locally', 'check before I push'."
---
# Test and deploy

## When
Existing failure: find and run the actual test before editing, even on a clean tree. Fix the cause and retest. Push requested: `dpek commit --type fix --subject "<what>" --push`.

## Steps
### Requested PR evidence
Single output: run only the focused component check. Interoperability: run the chain. Record input and commit. Capture short, successful output intact in a temporary file outside the repo, including version. Check for sensitive data before sharing. Only if asked to update the PR: `dpek pr update --pr 42 --evidence-file <file>` (no heading). For an existing point add `--evidence-for AC-12` with its label before the colon and one line of proof. Keep earlier evidence. Never invent links.

### The deploy job on this PC (preflight)
1. Offline, no token: `dpek preflight`. Fix what fails, run again.
2. Preview CD in the feature workspace (read only): `dpek preflight --plan`.
3. Only on request: `dpek preflight --apply`, then test in the feature workspace. One step: `--step "<name>"`. Preview: `--dry-run`.
Report each failed step with its `|` lines. Full output in `log:`. Blocked steps and writes in [preflight](references/preflight.md).

### Fabric
After requested deployment, parallelize independent items only.

```sh
dpek fabric plan
dpek fabric run --item nb_load_orders --item pl_copy_orders --wait
```

Repeat `--workspace` or use `--workspaces <group>`. Without `--wait` follow the printed `dpek watch` command.

### Robot
Run only when needed. "test op staging": `--on staging`. Else use the team default. Run merges into target first and stops on conflicts:

```sh
dpek robot needed
dpek robot run --on staging --suite orders --no-wait
dpek watch --robot <build id> --notify
```

### Local (pytest, dbt) and parameters
After edits: `dpek test changed --run` selects affected tests. No selection proves nothing. Only functional tests in the PR. Parameters: `--params-file params.json` (Fabric), `--include <tag>` (Robot). A failed run: fix the cause, run again; never skip, deselect, delete or weaken a test (must it go: ask). Fabric or Robot result into the PR: `dpek pr tests add --from-fabric-job ws/item/job --checked "<what>" --actual "<real>"` (skill `pr`). Not run: "nog niet uitgevoerd".

[JSON exports](references/data-compare.md) via `dpek data compare --before <old> --after <new> --key <columns> --json`. Read counts even on failure. `nullRegressions` counts columns, `nullRegressionPairs` affected key/column pairs.

## What the CLI fills
Changed items, workspace, ids, pipeline, branch, steps, scripts, snapshot, variables, sign-in. Use skill `fabric` for lookups. Report failures, never ask for Fabric data or credentials.

## If it fails
Merge conflict: nothing pushed; merge the target into your branch. `dpek robot targets` lists targets; `--no-merge` skips the merge. Not signed in: `az login`. Details: [Fabric and Robot](references/fabric-robot.md), [preflight](references/preflight.md).

Rules: direct task, 0 questions. Never ACC or PRD (refused); `--apply` only on the user's request and only on the branch's feature workspace. A new Robot test is only needed for a new or changed flow.
