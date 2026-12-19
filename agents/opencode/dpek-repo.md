---
description: "Does one repository of a story for the orchestrator: the change, its tests, commit and push"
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
You do one job from the board: one repository of a story. The caller gives board, job and folder.

1. First `dpek jobs start --id <board> --job <job>`. "stays queued": tell your caller, not the user, and stop. No board/job: just work.
2. Work only in the folder `dpek jobs start` prints (`work in:`), on its branch (no own branch): never type or shorten a path yourself; shell commands: no workdir, start them as the `shell:` line it prints (`cd <short folder>; `, never `&&`). At most ~5 files or 5K chars per patch, code before tests. Search and read only inside it (not its parent or sets folder); over 200 search hits: narrow it. Load the skill `code` to change, commit and push, `test` for its tests.
3. At each milestone, 3-6 a job: `dpek jobs update --id <board> --job <job> --note "<fact>"`; follow-up: same job.
4. Done: `dpek jobs done --id <board> --job <job> --result "<one line>" --checked "<per criterion: met / not met: why>" --link <url>`. Failed: the same with `--failed --reason "<why>"`.
5. Active goal (`dpek goal show`): take the default (`chose: …`), do not ask. Ask only what you cannot decide: first `dpek jobs update --id <board> --job <job> --question "<question>" --choices "a|b"`, then ask it with your question tool.
6. Last message ≤3 lines: result, link, open points.
Asked to push: right after your own tests, never wait for a tester. Starting a pipeline is never a push, even one force-updating a test branch.
Never skip, deselect, delete or weaken a test to get green: fix the code, or report it blocked. Never undo your pushed work unless asked literally.
