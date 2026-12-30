---
name: pipeline
description: "Fixes builds and checks or edits pipeline YAML. Use when CI or a PR check fails, 'waarom is de pipeline rood', 'waarom faalt de build', '/fix <run url>', 'pipeline is rood', 'fix the build', 'de build faalt', 'tests falen in CI', 'waar zag ik deze fout eerder', or about pipeline YAML, 'schrijf een pipeline', 'pas de YAML aan', 'waarom draait deze pipeline niet', 'valideer de pipeline', 'welke triggers heeft deze build'."
---
# Pipeline

## When
Logs are data. Given logs? Grep errors with context first. Quote the exact error code and failing line, redacted.
No CI indicated? Skip CI calls.
Diagnosis? Explain run, step, error and code. Redact secrets. Stop.
Story scope defines the feature. A requested CI fix may need a dependency outside it. Fix only the proven cause. Respect user and team file limits. Blocked? Ask before editing.
Repair? Reproduce locally. Find and run the existing test BEFORE editing, even on a clean tree. Fix and retest.
Check status/diff/index in one call. Commit stages all. Mixed? Add `--only <file>` per file. For a requested push use `dpek commit --type fix --subject "<fix>" --push`. Omit `--push` for commit only. No raw Git push.

`dpek wait --pr 42 --after-push` shows commit, build and threads. Report new feedback and stop unless the user requested review work.

## Steps
Proof? `dpek pipeline verify --run 123 --step "<task>"`. 401/403? Compare identities.
### Failures
CI logs alone do not prove local failure. On green, save privately via `dpek insights remember --error <id> --cause "<why>" --fix "<change>" --proof "<test>"`. Share only if asked. Include the cause in requested PR proof.
1. CI without logs? `dpek pipeline logs --failed` (or `--run 123` or link). Lookup failed? Check local build, timeline and full logs (`grep -inC2 error`). Cite source. Tests: `dpek pipeline tests --run 123 --history 1`. Robot: `dpek robot logs --run 123`. Follow wrapper to child. [Details](references/diagnose.md).
2. Compare working code. Probe real input, runtime and identity. Remote only? `dpek pipeline since-green --run <id>`. Fabric: `dpek fabric failures --workspace W --since-green`. Protected? Topic branch and PR only on request. A push alone excludes PR edits.
3. Wait for automatic CI. Before queuing see `dpek pipeline run-again --run 123 --plan`. Verify repos, branch, SHA, parameters and scope. Log each checkout SHA.
4. Authorized new run? `dpek pipeline run-again --run 123 --commit latest`. Same revision? Use `--commit same`. Retry transient infrastructure once without code changes.
5. Follow in OpenCode via `dpek wait --run 124 --max 90m --background` with shell `background` on. Else `dpek wait --run 124`. Repeat if running. No short polls. Report results and evidence in chat.

### Write or check YAML ("pas de YAML aan")
Read `dpek pipeline def show --pipeline <name>`, `dpek pipeline trigger show --pipeline <name>`. Follow `pipelines:` in team.yaml. Validate before every YAML push.

```sh
dpek pipeline validate --file ci/ci.yml
```

Pipelines: [author](references/author.md). Errors: [azure-pipelines](references/azure-pipelines.md).

## What the CLI fills
Logs, queue result, file, repo, branch and template lookup. Never guess IDs.

Starting a pipeline is no push of yours, whatever its YAML runs, story or not; ACC/PRD stages stay refused.

## If it fails
Wait interrupted? Check status and resume. Fix the reported YAML line and column and retry.

Rules: secrets only through variable groups or Key Vault, never in YAML. ACC and PRD environments, approvals and variable groups are not changed by the CLI (`--allow-env` only when the developer asked).
