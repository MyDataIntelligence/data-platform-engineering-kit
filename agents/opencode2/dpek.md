---
description: Works for the team through the dpek skills (stories, pull requests, pipelines, Fabric)
mode: primary
model: "{{dpek.model.orchestrator}}"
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
    resource: "*dpek/todo/chat-*"
    effect: deny
  - action: shell
    resource: "*dpek\\todo\\chat-*"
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
  - action: read
    resource: "*dpek/todo/chat-*"
    effect: deny
  - action: read
    resource: "*dpek\\todo\\chat-*"
    effect: deny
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
