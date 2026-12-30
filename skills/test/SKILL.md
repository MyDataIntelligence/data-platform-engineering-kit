---
name: test
description: "Runs Fabric, Robot, local and deploy tests. Compares JSON exports by key with dpek data compare. Use when checking duplicates, missing keys, nulls, before reporting PR tests or asked 'test dit in Fabric', 'run it in Fabric', 'draai de Robot-tests', 'run the Robot tests', 'moeten de integratietests draaien'. For job/DDL YAML or pre-CD deployment, 'test mijn YAML-wijziging voor ik push', 'draai de CD lokaal', 'zet dit in mijn feature-workspace zonder te wachten op de CD', 'preflight', 'run the deploy job locally', 'check before I push'."
---
# Test and deploy

## When
Choose one unless asked for both. Components together? Run the chain. Never guess paths.
Use existing local checks. One component's output or export? Run its test. Stop at that component. No chain.
Failure? Run that test before edits, even on a clean tree. Fix the cause and rerun. Push if asked with `dpek commit --type fix --subject "<what>" --push`.

## Steps
CD only? `dpek criteria plan --id 123 --only cd`. `dpek pipeline verify --run 123 --step "<task>"` checks HEAD. Restore temporary edits per [preflight](references/preflight.md).
Record input and commit. Omit sensitive data. Keep short, safe output intact with version. Save only requested I/O in a regular file outside the repo. Copy it verbatim. Only for requested PR evidence use `dpek pr update --pr 42 --evidence-file <f>`. Only observed I/O. No headings, counts or logs. Add `--verify-head` after pushing a fix. For `AC-12:` add `--evidence-for AC-12` with one proof line. Omit for plain text. Keep prior proof. Never invent links.

### Preflight
1. Offline: `dpek preflight`. Fix and rerun.
2. Preview CD in the feature workspace (read only): `dpek preflight --plan`.
3. Only on request: `dpek preflight --apply`, then test in the feature workspace. One step: `--step "<name>"`. Preview: `--dry-run`.
Report failed steps with `|` lines. Log: `log:`.

### Fabric
After deployment, only independent items in parallel.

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

### Local
`dpek test changed --run` selects affected tests. For `&&` add `--require-pass` (waits for verified results in the foreground). No selection proves nothing. Fix failures and rerun. Never skip, deselect, delete or weaken tests. Parameters: `--params-file params.json` (Fabric), `--include <tag>` (Robot). PR functional evidence only: `dpek pr tests add --from-fabric-job ws/item/job --checked "<what>" --actual "<real>"` (skill `pr`). Not run: "nog niet uitgevoerd".

[JSON exports](references/data-compare.md) via `dpek data compare --before <old> --after <new> --key <columns> --json`. Read counts even on failure. `nullRegressions` counts columns, `nullRegressionPairs` affected key/column pairs.

## What the CLI fills
Items, workspace, ids, pipeline, branch, steps, sign-in. Lookups: `fabric`. Never ask for Fabric data or credentials.

## If it fails
Merge conflict: nothing pushed; merge the target into your branch. `dpek robot targets` lists targets; `--no-merge` skips the merge. Not signed in: `az login`. Details: [Fabric and Robot](references/fabric-robot.md), [preflight](references/preflight.md).

Rules: direct task, 0 questions. Never ACC or PRD (refused); `--apply` only on the user's request and only on the branch's feature workspace. New Robot tests only for changed or new flows.
