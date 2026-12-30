---
name: fabric
description: "Inspects, runs, diagnoses, edits and commits Fabric items. Use when asked about Microsoft Fabric workspaces, notebooks, pipelines, lakehouses or runs, e.g. 'wat staat er in mijn workspace', 'draai notebook X', 'draai hem en wacht', 'waarom faalde de run', 'mijn notebook is rood', 'zet de parameter op ...', 'commit de workspace naar git', 'what is in my workspace', 'run notebook X and wait', 'why did the run fail', 'change the notebook and rerun', 'wat is er veranderd sinds de laatste groene run', 'why did it fail now', 'welke commit draait in test', 'parameter.yml'. Use shell `dpek fabric ...` (`dpek fabric --help`) even if the skill is unreadable. No connector needed."
---
# Fabric: one command per task

## When
Anything in a Fabric workspace: look, run, explain a failure, change, commit. Names or ids work; without `--workspace` the branch default from `team.yaml` is used; none linked to the branch: the workspace of `fabric.branchWhenNoWorkspaceLinked` (never a reason to skip Fabric).

## Steps
One command, plain text. For a known job, use `dpek fabric status --workspace W --item I --job J` or `logs` for the cause.

| Task | Command |
|---|---|
| What is in a workspace | `dpek fabric items --workspace W` |
| Run and wait, "is hij gelukt?" (several: one call) | `dpek fabric run --workspace W --item A --item B --wait` |
| Why did it fail, "is rood" | `dpek fabric failures --workspace W --item I` |
| Why now, "wat is er veranderd sinds de laatste groene run" | `dpek fabric failures --item I --since-green` (finds the test workspace) |
| Which commit runs in this workspace | `dpek fabric deployed --workspace W` |
| Change a notebook and rerun | `dpek fabric item edit --workspace W --item I --set name=value --run --wait` |
| Commit the workspace to git | `dpek fabric git commit --workspace W --message "<what changed>"` |
| Pull the branch in | `dpek fabric git update --workspace W` |
| Deploy code (find/replace per environment, ids, connections, which items): fabric-cicd first | `dpek fabric cicd --need "<what>"`, then `parameter.yml`/flags; custom code only for a gap it names ([fabric-cicd](references/fabric-cicd.md)) |
| Look up while testing: ids, columns, last error, a variable, notebook code | `dpek fabric items`, `lakehouse columns --lakehouse L --table T`, `jobs --item I --top 3`, `variables --item L`, `item definition --item I --part notebook-content.py` (all `--workspace W`; more: `dpek fabric help look`) |

Example: `dpek fabric item edit --workspace DEV-test-project --item nb_orders --set regio=noord --run --wait`

`run --wait` ends with the result and, on failure, the failed cell, the exception and the likely cause: no `status`, `logs` or `watch` after it. `item edit`: `--set` keeps the quotes; `--replace` needs text that occurs once. Leave double quotes out of the text (PowerShell drops them) or use `--replace-file F --with-file F`. 

## What the CLI fills
Ids, the token, waiting, the root cause, a commit message.

## If it fails
The error gives the one usage line or a "did you mean". ACC/PRD writes are refused without `--allow-env`. 401/403? `dpek fabric auth status`. Compare caller and workspace roles. UI help? Give one field and a safe example, never submit. Not signed in: `az login`. No port 1433: `sql` uses Livy. Else: `dpek fabric help`, [reference](references/fabric-commands.md).

Look it up with dpek yourself (same login). If that fails, quote the error and say what you tried.

Rules: 0 questions; ACC only on the user's explicit ask (one line what happens, then `--allow-env acc`); PRD never: show the command for their own terminal; a delete only after the user's "ga door" for it (`--override`); never create a workspace, identity, role assignment or connection unasked: name it, ask; test in the branch's feature workspace.
