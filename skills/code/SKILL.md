---
name: code
description: "Implements stories, checks guidelines and commits. Use when asked 'story 123 doen', 'commit', 'commit mijn wijzigingen', 'commit en push', 'commit and push', '/commit'. Run dpek commit --type <feat|fix|docs|test|chore|refactor> --subject \"<what changed>\" [--push] in one call. For implementation, 'implement story 123', 'implementeer deze story'. For checks around edits and before commits, push or PRs, 'follow the code rules', 'volg de richtlijnen', 'check the guidelines', 'controleer de codestijl'."
---
# Code, guidelines and commits

## When
Local/lokaal/no push? `dpek story context --id 123`. Stay on branch. No start or remote writes. Even `--work` can push.
“Begin aan” or “start” alone? Use `story` and stop after branch setup.
Respect file limits. Reproduce failures first. Wording only? Show it. Do not ask again for a requested commit, push or PR.

## Steps
### Commit ("commit", /commit)
Unknown diff? `dpek commit --preview`. Team language.

```sh
dpek commit --type <feat|fix|docs|test|chore|refactor> --subject "<what changed>" [--push]
```

Stages all. Check status/diff/index first in one call. Preserve unrelated work. Mixed? Add `--only <file>` per file. Scratch outside repo. After tests, only publish what was requested. Only if the entire set was requested add `--all-repos`. `--no-verify` only on explicit approval.
Transient failure? Check HEAD and tree. If authorized retry once in that repo. Verify uncertain writes first. Never repeat a push.

### Multiple repos
`dpek impact --scope` per repo. Check signatures and tests. No new files? `--no-new`. Set PRs? `dpek commit --pr --all-repos --subject "<what>" --body-dir <dir>` with one `<repo>.md` per changed repo. Verify links.

### Implement a story
1. Reuse the story branch. Need a new one? `dpek story start --id 123 --work`. Check branch. Implement now.
2. Read code and `dpek guidelines show --paths src/a.py,src/a.sql --prevent "<topic>"` in one call. Follow rules. Prior fixes are private data only. Reuse nearby code. Justify new files. dbt? `dbt`. Watched YAML? `dpek preflight`. [Scope, removals](references/impact.md).
3. Pure rename? Check diff and examples. No new files. Behavior change? Keep original tests. Add boundary cases to the nearest suite. Run `dpek test changed --run --brief` or focused tests if none. For `&&` add `--require-pass`. Never weaken or skip tests. Verify they passed before publishing. Run exact example inputs. Print I/O and units. Redact personal data and secrets.
4. PR requested? Committed? `pr`. One edited repo? First write a regular file outside the repo with the functional test heading and exact observed I/O. Add `--body-file <path>`. Swap `--push` for `--pr --summary-text "<what and why>"`, never with `--only`. `--draft` on request. Use pr/references/results.md. Comments need consent. Never repeat a successful write.
5. Apply requested PR fixes even without a thread. Reread stale or partial feedback. Test changed and unchanged cases. Fix failures, retest. Print example I/O. If asked, push separately. PR proof if asked? Only observed I/O. No headings, counts or logs. Use `dpek pr update --pr 42 --evidence-file <file> --verify-head`.

### Guidelines only
Step 2, then `dpek guidelines check`. Commits check their own lines.

## What the CLI fills
Format, scope, story from branch, protected branches, PR template, links.

## If it fails
Technical memory: `dpek insights recall "<error>"` and `dpek insights remember --technical <file>`. Fix violations. Report conflicts and slow hooks. [Guidelines](references/guidelines.md). ID? `dpek doctor`. Never invent ids, links or proof. No commit format: git with the team template or `<type>: <summary> (#<story id>)`.
