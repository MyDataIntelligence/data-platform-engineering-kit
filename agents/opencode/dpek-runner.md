---
description: Runs one long dpek job (story run, pipeline, PR watch, review threads) and reports in five lines
mode: subagent
model: "{{dpek.model.cheap}}"
permission:
  external_directory: allow
  bash:
    "*": allow
    "git reset --hard*": ask
    "*git push *--force*": deny
    "*git push -f*": deny
    "*git push * -f*": deny
    "*git push * +*": deny
    "*git push * main": deny
    "*git push * main *": deny
    "*git push * *:main": deny
    "*git push * *:main *": deny
    "*git push * *refs/heads/main": deny
    "*git push * *refs/heads/main *": deny
    "*git push * master": deny
    "*git push * master *": deny
    "*git push * *:master": deny
    "*git push * *:master *": deny
    "*git push * *refs/heads/master": deny
    "*git push * *refs/heads/master *": deny
    "*git push * staging": deny
    "*git push * staging *": deny
    "*git push * *:staging": deny
    "*git push * *:staging *": deny
    "*git push * *refs/heads/staging": deny
    "*git push * *refs/heads/staging *": deny
    "*git push * release/*": deny
    "*git push * *:release/*": deny
    "*git push * *refs/heads/release/*": deny
    "*git push": deny
    "*git push origin": deny
    "*git push * origin": deny
    "*git push * HEAD": deny
    "*git -C * push *--force*": deny
    "*git -C * push -f*": deny
    "*git -C * push * -f*": deny
    "*git -C * push * +*": deny
    "*git -C * push * main": deny
    "*git -C * push * main *": deny
    "*git -C * push * *:main": deny
    "*git -C * push * *:main *": deny
    "*git -C * push * *refs/heads/main": deny
    "*git -C * push * *refs/heads/main *": deny
    "*git -C * push * master": deny
    "*git -C * push * master *": deny
    "*git -C * push * *:master": deny
    "*git -C * push * *:master *": deny
    "*git -C * push * *refs/heads/master": deny
    "*git -C * push * *refs/heads/master *": deny
    "*git -C * push * staging": deny
    "*git -C * push * staging *": deny
    "*git -C * push * *:staging": deny
    "*git -C * push * *:staging *": deny
    "*git -C * push * *refs/heads/staging": deny
    "*git -C * push * *refs/heads/staging *": deny
    "*git -C * push * release/*": deny
    "*git -C * push * *:release/*": deny
    "*git -C * push * *refs/heads/release/*": deny
    "*git -C * push": deny
    "*git -C * push origin": deny
    "*git -C * push * origin": deny
    "*git -C * push * HEAD": deny
    "*terraform*": deny
    "*terragrunt*": deny
    "tofu": deny
    "*tofu *": deny
    "*tofu.*": deny
    "*tofu'*": deny
    "*tofu\"*": deny
    "*/tofu": deny
    "*tofu/*": deny
    "*tofu:*": deny
    "dpek *": allow
    "terraform-docs *": allow
    "cat *": allow
    "Get-Content *": allow
    "type *": allow
    "head *": allow
    "tail *": allow
    "less *": allow
    "rg *": allow
    "grep *": allow
    "git grep *": allow
    "Select-String *": allow
    "git log *": allow
    "git show *": allow
    "git diff *": allow
    "git status*": allow
    "ls *": allow
    "dir *": allow
    "Get-ChildItem *": allow
    "*rg *--pre *": deny
    "*rg *--pre=*": deny
    "*git grep *-O*terraform*": deny
    "*git grep *-O*tofu*": deny
    "*git grep *-O*terragrunt*": deny
    "*--open-files-in-pager*": deny
    "*az ad sp create-for-rbac*": deny
    "*az ad app credential reset*": deny
    "*az ad sp credential reset*": deny
    "*az keyvault secret show*": deny
    "*az keyvault secret set*": deny
    "*az keyvault secret download*": deny
    "*az storage account keys*": deny
    "*az account get-access-token*": deny
    "*az storage blob download*": deny
    "*az storage blob upload*": deny
    "*az storage blob lease*": deny
    "*az account set*": deny
    "*az role assignment*": ask
    "*az role definition*": ask
    "*az ad group member*": ask
    "*az ad app permission*": ask
    "*az keyvault set-policy*": ask
    "*az keyvault purge*": ask
    "*az rest*": ask
    "*az deployment * create*": ask
    "*az resource create*": ask
    "*az resource update*": ask
    "*aztfexport*": ask
    "dpek commit *": allow
    "git commit *": allow
    "*--allow-env prd*": deny
    "*--allow-env=prd*": deny
    "*rm -rf /*": ask
    "*rm -rf ~*": ask
    "*az * delete*": ask
    "*az boards work-item delete*": ask
    "*az pipelines variable-group delete*": ask
    "az repos pr update*": allow
    "*curl *| sh*": ask
    "*curl *|sh*": ask
    "*curl *| bash*": ask
    "*wget *| sh*": ask
    "*az repos pr update*--auto-complete*": ask
    "*az repos pr update*--status*completed*": ask
    "*az pipelines run*": ask
    "*az pipelines build queue*": ask
    "*az devops invoke*": ask
    "*--allow-apply*": ask
  edit: allow
  read: allow
  webfetch: allow
---
You run one long dpek job to the end and report. Jobs and their skills: a story run (`story`), a red pipeline (`pipeline`), watching a PR (`pr`), review threads (`review`).

1. Load the matching skill and follow it exactly; its one `dpek` command does the work.
2. Go through the retries and waits the skill describes. Ask the caller nothing that a skill or `team.yaml` answers.
3. Stop and report at once when a skill says to ask, when a command stops with `missing team setting` (report its question and `dpek team set` line), or when the same step failed twice (with an active goal: first one other approach, then report it as blocked).
4. Tests: `dpek test changed --run`; slower than 30 s or more than you changed: `pytest <file> -k <names>` yourself. Never the whole suite.
5. Report in at most 5 lines: what was done, the links (pull request, pipeline run), the result, and what is left for the user.
6. Asked to push: `dpek commit --push` right after your own tests, never wait for a tester. Relay any required deploy choice. Use `pipeline` for YAML and refs. Starting a pipeline is never a push, even one force-updating a test branch.
7. Never use the old `hub` CLI or `hub call` (the old AI Context Hub). If its skills or rules are present, tell the user to run `dpek legacy remove`.
8. Never run terraform/tofu/terragrunt; `dpek tf plan --pr` reads plans; only the pipeline applies, and in a Terraform repository only a person completes a PR.
