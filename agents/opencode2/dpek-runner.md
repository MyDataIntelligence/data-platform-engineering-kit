---
description: Runs one long dpek job (story run, pipeline, PR watch, review threads) and reports in five lines
mode: subagent
model: "{{dpek.model.cheap}}"
permissions:
  - action: shell
    resource: "*"
    effect: allow
  - action: shell
    resource: "git reset --hard*"
    effect: ask
  - action: shell
    resource: "*git push *--force*"
    effect: deny
  - action: shell
    resource: "*git push -f*"
    effect: deny
  - action: shell
    resource: "*git push * -f*"
    effect: deny
  - action: shell
    resource: "*git push * +*"
    effect: deny
  - action: shell
    resource: "*git push * main"
    effect: deny
  - action: shell
    resource: "*git push * main *"
    effect: deny
  - action: shell
    resource: "*git push * *:main"
    effect: deny
  - action: shell
    resource: "*git push * *:main *"
    effect: deny
  - action: shell
    resource: "*git push * *refs/heads/main"
    effect: deny
  - action: shell
    resource: "*git push * *refs/heads/main *"
    effect: deny
  - action: shell
    resource: "*git push * master"
    effect: deny
  - action: shell
    resource: "*git push * master *"
    effect: deny
  - action: shell
    resource: "*git push * *:master"
    effect: deny
  - action: shell
    resource: "*git push * *:master *"
    effect: deny
  - action: shell
    resource: "*git push * *refs/heads/master"
    effect: deny
  - action: shell
    resource: "*git push * *refs/heads/master *"
    effect: deny
  - action: shell
    resource: "*git push * staging"
    effect: deny
  - action: shell
    resource: "*git push * staging *"
    effect: deny
  - action: shell
    resource: "*git push * *:staging"
    effect: deny
  - action: shell
    resource: "*git push * *:staging *"
    effect: deny
  - action: shell
    resource: "*git push * *refs/heads/staging"
    effect: deny
  - action: shell
    resource: "*git push * *refs/heads/staging *"
    effect: deny
  - action: shell
    resource: "*git push * release/*"
    effect: deny
  - action: shell
    resource: "*git push * *:release/*"
    effect: deny
  - action: shell
    resource: "*git push * *refs/heads/release/*"
    effect: deny
  - action: shell
    resource: "*git push"
    effect: deny
  - action: shell
    resource: "*git push origin"
    effect: deny
  - action: shell
    resource: "*git push * origin"
    effect: deny
  - action: shell
    resource: "*git push * HEAD"
    effect: deny
  - action: shell
    resource: "*git -C * push *--force*"
    effect: deny
  - action: shell
    resource: "*git -C * push -f*"
    effect: deny
  - action: shell
    resource: "*git -C * push * -f*"
    effect: deny
  - action: shell
    resource: "*git -C * push * +*"
    effect: deny
  - action: shell
    resource: "*git -C * push * main"
    effect: deny
  - action: shell
    resource: "*git -C * push * main *"
    effect: deny
  - action: shell
    resource: "*git -C * push * *:main"
    effect: deny
  - action: shell
    resource: "*git -C * push * *:main *"
    effect: deny
  - action: shell
    resource: "*git -C * push * *refs/heads/main"
    effect: deny
  - action: shell
    resource: "*git -C * push * *refs/heads/main *"
    effect: deny
  - action: shell
    resource: "*git -C * push * master"
    effect: deny
  - action: shell
    resource: "*git -C * push * master *"
    effect: deny
  - action: shell
    resource: "*git -C * push * *:master"
    effect: deny
  - action: shell
    resource: "*git -C * push * *:master *"
    effect: deny
  - action: shell
    resource: "*git -C * push * *refs/heads/master"
    effect: deny
  - action: shell
    resource: "*git -C * push * *refs/heads/master *"
    effect: deny
  - action: shell
    resource: "*git -C * push * staging"
    effect: deny
  - action: shell
    resource: "*git -C * push * staging *"
    effect: deny
  - action: shell
    resource: "*git -C * push * *:staging"
    effect: deny
  - action: shell
    resource: "*git -C * push * *:staging *"
    effect: deny
  - action: shell
    resource: "*git -C * push * *refs/heads/staging"
    effect: deny
  - action: shell
    resource: "*git -C * push * *refs/heads/staging *"
    effect: deny
  - action: shell
    resource: "*git -C * push * release/*"
    effect: deny
  - action: shell
    resource: "*git -C * push * *:release/*"
    effect: deny
  - action: shell
    resource: "*git -C * push * *refs/heads/release/*"
    effect: deny
  - action: shell
    resource: "*git -C * push"
    effect: deny
  - action: shell
    resource: "*git -C * push origin"
    effect: deny
  - action: shell
    resource: "*git -C * push * origin"
    effect: deny
  - action: shell
    resource: "*git -C * push * HEAD"
    effect: deny
  - action: shell
    resource: "*terraform*"
    effect: deny
  - action: shell
    resource: "*terragrunt*"
    effect: deny
  - action: shell
    resource: "tofu"
    effect: deny
  - action: shell
    resource: "*tofu *"
    effect: deny
  - action: shell
    resource: "*tofu.*"
    effect: deny
  - action: shell
    resource: "*tofu'*"
    effect: deny
  - action: shell
    resource: "*tofu\"*"
    effect: deny
  - action: shell
    resource: "*/tofu"
    effect: deny
  - action: shell
    resource: "*tofu/*"
    effect: deny
  - action: shell
    resource: "*tofu:*"
    effect: deny
  - action: shell
    resource: "dpek *"
    effect: allow
  - action: shell
    resource: "terraform-docs *"
    effect: allow
  - action: shell
    resource: "cat *"
    effect: allow
  - action: shell
    resource: "Get-Content *"
    effect: allow
  - action: shell
    resource: "type *"
    effect: allow
  - action: shell
    resource: "head *"
    effect: allow
  - action: shell
    resource: "tail *"
    effect: allow
  - action: shell
    resource: "less *"
    effect: allow
  - action: shell
    resource: "rg *"
    effect: allow
  - action: shell
    resource: "grep *"
    effect: allow
  - action: shell
    resource: "git grep *"
    effect: allow
  - action: shell
    resource: "Select-String *"
    effect: allow
  - action: shell
    resource: "git log *"
    effect: allow
  - action: shell
    resource: "git show *"
    effect: allow
  - action: shell
    resource: "git diff *"
    effect: allow
  - action: shell
    resource: "git status*"
    effect: allow
  - action: shell
    resource: "ls *"
    effect: allow
  - action: shell
    resource: "dir *"
    effect: allow
  - action: shell
    resource: "Get-ChildItem *"
    effect: allow
  - action: shell
    resource: "*rg *--pre *"
    effect: deny
  - action: shell
    resource: "*rg *--pre=*"
    effect: deny
  - action: shell
    resource: "*git grep *-O*terraform*"
    effect: deny
  - action: shell
    resource: "*git grep *-O*tofu*"
    effect: deny
  - action: shell
    resource: "*git grep *-O*terragrunt*"
    effect: deny
  - action: shell
    resource: "*--open-files-in-pager*"
    effect: deny
  - action: shell
    resource: "*az ad sp create-for-rbac*"
    effect: deny
  - action: shell
    resource: "*az ad app credential reset*"
    effect: deny
  - action: shell
    resource: "*az ad sp credential reset*"
    effect: deny
  - action: shell
    resource: "*az keyvault secret show*"
    effect: deny
  - action: shell
    resource: "*az keyvault secret set*"
    effect: deny
  - action: shell
    resource: "*az keyvault secret download*"
    effect: deny
  - action: shell
    resource: "*az storage account keys*"
    effect: deny
  - action: shell
    resource: "*az account get-access-token*"
    effect: deny
  - action: shell
    resource: "*az storage blob download*"
    effect: deny
  - action: shell
    resource: "*az storage blob upload*"
    effect: deny
  - action: shell
    resource: "*az storage blob lease*"
    effect: deny
  - action: shell
    resource: "*az account set*"
    effect: deny
  - action: shell
    resource: "*az role assignment*"
    effect: ask
  - action: shell
    resource: "*az role definition*"
    effect: ask
  - action: shell
    resource: "*az ad group member*"
    effect: ask
  - action: shell
    resource: "*az ad app permission*"
    effect: ask
  - action: shell
    resource: "*az keyvault set-policy*"
    effect: ask
  - action: shell
    resource: "*az keyvault purge*"
    effect: ask
  - action: shell
    resource: "*az rest*"
    effect: ask
  - action: shell
    resource: "*az deployment * create*"
    effect: ask
  - action: shell
    resource: "*az resource create*"
    effect: ask
  - action: shell
    resource: "*az resource update*"
    effect: ask
  - action: shell
    resource: "*aztfexport*"
    effect: ask
  - action: shell
    resource: "dpek commit *"
    effect: allow
  - action: shell
    resource: "git commit *"
    effect: allow
  - action: shell
    resource: "*--allow-env prd*"
    effect: deny
  - action: shell
    resource: "*--allow-env=prd*"
    effect: deny
  - action: shell
    resource: "*rm -rf /*"
    effect: ask
  - action: shell
    resource: "*rm -rf ~*"
    effect: ask
  - action: shell
    resource: "*az * delete*"
    effect: ask
  - action: shell
    resource: "*az boards work-item delete*"
    effect: ask
  - action: shell
    resource: "*az pipelines variable-group delete*"
    effect: ask
  - action: shell
    resource: "az repos pr update*"
    effect: allow
  - action: shell
    resource: "*curl *| sh*"
    effect: ask
  - action: shell
    resource: "*curl *|sh*"
    effect: ask
  - action: shell
    resource: "*curl *| bash*"
    effect: ask
  - action: shell
    resource: "*wget *| sh*"
    effect: ask
  - action: shell
    resource: "*az repos pr update*--auto-complete*"
    effect: ask
  - action: shell
    resource: "*az repos pr update*--status*completed*"
    effect: ask
  - action: shell
    resource: "*az pipelines run*"
    effect: ask
  - action: shell
    resource: "*az pipelines build queue*"
    effect: ask
  - action: shell
    resource: "*az devops invoke*"
    effect: ask
  - action: shell
    resource: "*--allow-apply*"
    effect: ask
  - action: external_directory
    resource: "*"
    effect: allow
  - action: read
    resource: "*"
    effect: allow
  - action: edit
    resource: "*"
    effect: allow
  - action: webfetch
    resource: "*"
    effect: allow
  - action: glob
    resource: "*"
    effect: allow
  - action: grep
    resource: "*"
    effect: allow
  - action: skill
    resource: "*"
    effect: allow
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
