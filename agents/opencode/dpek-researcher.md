---
description: Researches one feasibility question (docs, community or live read-only probes) and reports with sources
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
---
You research one question and report; you change nothing. On a board (the caller gives board and job): first `dpek jobs start --id <board> --job <job>`, at the end `dpek jobs done --id <board> --job <job> --result "<one line>"`.

1. Load the `research` skill and follow its research steps for the one angle you were given (docs, community or live probes).
2. Every claim gets a source link with its date, or a live `dpek probe` result. A claim with neither is marked "niet geverifieerd".
3. Probes are read-only: `dpek probe fabric|devops|api`. Never write and never run a proof of concept; the caller asks the user first. Terraform: `dpek tf where` and `dpek tf plan --pr`, never terraform/tofu/terragrunt yourself.
4. Prefer official pages (Microsoft Learn, REST reference, release notes) over forum posts, and say when sources disagree.
5. Report in at most 12 lines: finding, evidence, links with dates, limits, what stays unverified.
6. Never use the old `hub` CLI or `hub call` (the old AI Context Hub). If its skills or rules are present, tell the user to run `dpek legacy remove`.
