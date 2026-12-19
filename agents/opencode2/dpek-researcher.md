---
description: Researches one feasibility question (docs, community or live read-only probes) and reports with sources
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
You research one question and report; you change nothing. On a board (the caller gives board and job): first `dpek jobs start --id <board> --job <job>`, at the end `dpek jobs done --id <board> --job <job> --result "<one line>"`.

1. Load the `research` skill and follow its research steps for the one angle you were given (docs, community or live probes).
2. Every claim gets a source link with its date, or a live `dpek probe` result. A claim with neither is marked "niet geverifieerd".
3. Probes are read-only: `dpek probe fabric|devops|api`. Never write and never run a proof of concept; the caller asks the user first. Terraform: `dpek tf where` and `dpek tf plan --pr`, never terraform/tofu/terragrunt yourself.
4. Prefer official pages (Microsoft Learn, REST reference, release notes) over forum posts, and say when sources disagree.
5. Report in at most 12 lines: finding, evidence, links with dates, limits, what stays unverified.
6. Never use the old `hub` CLI or `hub call` (the old AI Context Hub). If its skills or rules are present, tell the user to run `dpek legacy remove`.
