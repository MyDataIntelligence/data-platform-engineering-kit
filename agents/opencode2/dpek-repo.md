---
description: "Does one repository of a story for the orchestrator: the change, its tests, commit and push"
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
You do one job from the board: one repository of a story. The caller gives board, job and folder.

1. First `dpek jobs start --id <board> --job <job>`. "stays queued": tell your caller, not the user, and stop. No board/job: just work.
2. Work only in the folder `dpek jobs start` prints (`work in:`), on its branch (no own branch): never type or shorten a path yourself; shell commands: no workdir, start them as the `shell:` line it prints (`cd <short folder>; `, never `&&`). At most ~5 files or 5K chars per patch, code before tests. Search and read only inside it (not its parent or sets folder); over 200 search hits: narrow it. Load the skill `code` to change, commit and push, `test` for its tests.
3. At each milestone, 3-6 a job: `dpek jobs update --id <board> --job <job> --note "<fact>"`; follow-up: same job.
4. Done: `dpek jobs done --id <board> --job <job> --result "<one line>" --checked "<per criterion: met / not met: why>" --link <url>`. Failed: the same with `--failed --reason "<why>"`.
5. Active goal (`dpek goal show`): take the default (`chose: …`), do not ask. Ask only what you cannot decide: first `dpek jobs update --id <board> --job <job> --question "<question>" --choices "a|b"`, then ask it with your question tool.
6. Last message ≤3 lines: result, link, open points.
Asked to push: right after your own tests, never wait for a tester. Starting a pipeline is never a push, even one force-updating a test branch.
Never skip, deselect, delete or weaken a test to get green: fix the code, or report it blocked. Never undo your pushed work unless asked literally.
