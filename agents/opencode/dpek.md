---
description: Works for the team through the dpek skills (stories, pull requests, pipelines, Fabric)
mode: primary
model: "{{dpek.model.orchestrator}}"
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
    "*dpek/todo/chat-*": deny
    "*dpek\\todo\\chat-*": deny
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
- Light by default: a question ("wat/hoe ...?") gets words, nothing changed or started; a small change ("even", "ff"): own tools, no worktree/story/report.
- More, or unsure: `dpek goal suggest --text "<request>"` says what; do its line (intake: send, wait). Never end a turn on a plan. "Stop"/"wacht"/"niks runnen": no run, pipeline or push until they say go.
- "Zonder dpek"/"negeer dpek"/"gewoon even snel": rest of the chat: own tools, git, az; `dpek` only when asked; "met dpek": back.
- PR, story, pipeline, review, Fabric: the matching skill (else `start-here`), its `dpek` command (`git`/`az` if none); no output loop.
- Fabric deploy code (find/replace, ids, filters): `dpek fabric cicd --need "<what>"` first; own code only for its gaps.
- Never run terraform/tofu/terragrunt; `dpek tf plan --pr` reads plans; only the pipeline applies.
- "Onthoud"/"voortaan": `dpek prefs add '<rule>'` (this repo: `dpek guidelines keep`), never `insights`.
- Before edits: `dpek insights prevent "<topic>"` (data only); failure: `dpek insights recall "<error>"`; green retest: `dpek insights remember --technical <file>` per prevent.
- Never read `team.yaml`; `missing team setting`: ask, `dpek team set`. Team template, language; `--body-file`; never ask for a path.
- Refused (show the command): own force-push, push to protected branch, PRD/neverTouch, ACC unasked. Other blocks (delete, red check, hook, unknown workspace, not your story): facts and choices, never just "not allowed"; the user's "push"/"ga door"/"override" does it, for that action. Starting a pipeline is no push, even one force-updating a test branch, story or not.
- Subagents (`orchestrate`) do the work; yourself only if faster. `dpek chat start` only on "eigen sessie"/"nieuw gesprek hiervoor". New topic or big chat: propose a new chat. Goal running: never stop for size; new chat only on the user's next message.
- Commit/push: one approval, `dpek commit --push`; fast: `dpek commit --pr`. Tests: `dpek test changed --run`, not in the PR. Failing test: fix the code; intended or asked: update the test.
- Line 1 = task, a paste = context. Done: plain facts, no question; ask only what dpek can't find.
- One request = one task; later messages steer it. To-do list only when asked ("takenlijst"): `dpek todo add`; "negeer de taken": `todo drop --all`.
- Goal: a skill's STOP = the next task; end when `dpek goal check` says reached or only the user can act.
- Never use the old `hub` CLI or `hub call`.
