# Repository instructions

- `cli/` is the npm package `data-platform-engineering-kit` (TypeScript, Node >= 22, no runtime daemon). Run `npm test` in `cli/` after changes.
- `vscode/` is the VS Code extension `FerronHooi.data-platform-engineering-kit` (TypeScript, esbuild): a thin status bar and panel over the CLI. It holds no logic: every read is `dpek <command> --json` (spawned, time-limited, cached), every action is text put in the user's chat (Copilot Chat or opencode). Run `npm ci && npm run typecheck && npm run test:unit` in `vscode/` after changes; package with `npm run package` (output in `build/`, not tracked). Never publish to the Marketplace without an explicit request.
- `skills/` is the generic skill pack: see "Skills: rules and limits" below. Run `npm run lint:skills` in `cli/`.
- Team knowledge never goes into this repository: no organisation, project, repository or person names, no absolute paths. Examples use the synthetic project `ferron-test` / `test-project`.
- Prose for pull requests, stories and comments is passed to the CLI as files (`--body-file`, `--replies-file`), never inline.
- Keep each rule in one place; update existing files instead of duplicating.


## Skills: rules and limits

Why and where every old rule went: `docs/skills-consolidation.md`.

Hard (enforced by `npm run lint:skills` in `cli/`, `cli/src/tools/lintSkills.ts`, and the tests named):
- `skills/<name>/SKILL.md`: front matter `name` equal to the folder, 1-64 lower-case letters, digits and single hyphens; a
  `description` that says what the skill does (third person) and then `Use when ...` with the trigger words, at most 1024
  characters (Agent Skills spec); the sections `## When`, `## Steps`,
  `## What the CLI fills`, `## If it fails`; a body of 200-800 tokens; links that resolve; no absolute paths or real names.
  A page a skill hands out (`assets/`: a template, an example) may link to what is on the wiki it goes to.
- No skill folder named like a folder repositories ignore (`build`, `dist`, `out`, `bin`, `obj`, `target`, `tmp`, ...).
- At most 20 skills; all descriptions together at most 2560 tokens (they are in every session and every subagent, and
  a client drops descriptions when its listing is full: the total is the limit that counts, not the number).
- References are linked from `SKILL.md` only (one level deep, no link from one reference to another); a reference over 100 lines
  starts with a `## Contents` list.
- Agent texts (`agents/*/`): the same body in every format, at most 25 lines; 620 tokens for the main agent `dpek`, 400 for a
  subagent.
- Slash commands (`commands/*/`) are generated from `COMMANDS` in `lintSkills.ts` and name a skill that exists, or run the CLI.
- Every `dpek <command> <sub> --option` in skills, agents, commands, prompts, the team pack and the CLI's own strings names a
  subcommand and options the command table has (`cli/src/lib/commandTable.ts`; `cli/test/texts-commands.test.ts`).
- A skill that leaves the pack: its name goes into `RETIRED_SKILLS` (`cli/src/lib/retiredSkills.ts`; `dpek skills install`
  removes it where dpek put it, `dpek doctor` warns) and into `MOVED` (`cli/test/skills-consolidation.test.ts`: every old
  name, slash command and trigger phrase still leads to a skill).

Guidelines (sources: the Agent Skills specification, agentskills.io; Anthropic's "Skill authoring best practices"; the skill
docs of opencode, GitHub Copilot and Codex):
- The description says what the skill does and when to use it, with the user's trigger words (Dutch and English); the most
  frequent one-command task first.
- One coherent job per skill, and a name that says the job (some clients list names only): a skill that does several
  jobs is split, and a split shortens the descriptions.
- Progressive disclosure: the core and the one-command paths in `SKILL.md`, details in `references/<topic>.md`, linked from
  `SKILL.md` only (one level deep).
- Only what the model does not know already; exact commands for fragile steps, the goal for free ones; one example; one term
  per thing; nothing time-bound.
- Deterministic work belongs in the CLI, not in skill text.
- Where a new wish goes: first a CLI command or option, then a line in an existing skill, then a reference, then an agent
  text. A new skill only when an old one goes, or with the user's explicit consent.
- Subagents carry their steps in their own agent text instead of loading a skill (the target; most still load one skill today).
- Before merging a skill change: `npm run lint:skills`, `npx vitest run test/skills-consolidation.test.ts`, and the benchmark
  cases of that skill (`scripts/aihub-bench` of the extensions repository; it still has the old name there) with Luna at least at the previous score.

## Who uses dpek

- The CLI and the skills are shared with colleagues of the same team, with the same `team.yaml` and templates. The VS Code extensions (Data Platform Engineering Kit, PyCharm Git) are optional; colleagues may not have them.
- Every feature therefore works from the agent alone (opencode, GitHub Copilot, Codex) through the CLI and the skills. A skill or prompt never depends on a `dpek.bar.*` command or anything else from an extension; the extension is only a UI on top of the same CLI commands.
- Nothing personal: no paths of one machine, no user names, no test organisation or project as a default. Language, templates and defaults come from `team.yaml`.
- Onboarding must work on a clean PC: `npm i -g data-platform-engineering-kit`, `dpek skills install`, `dpek init`, `dpek doctor` (see `docs/onboarding.md`).

## Branches and releases

- `main` is the default branch, the integration branch and the released state. There is no `staging` branch. Every change goes in through a pull request to `main`; squash-merge.
- CI (`test`) must be green. When GitHub Actions cannot run, run `npm test` and `npm run lint:skills` in `cli/` (and the `vscode/` checks for a change there) on the head of the pull request yourself, and say in the pull request that you did.
- A release is made from a PC: `node cli/scripts/release-local.mjs` on a clean checkout of `main` (docs/release-local.md). It runs what the release workflow runs (install, build, tests, the skill lint, the packed package installed and started), publishes to `latest`, and puts the tag `vX.Y.Z` and the GitHub release on that commit. The version in `cli/package.json`, the changelog and `docs/releases/<version>.md` are raised in a pull request first.
- The release workflow is the second way: a version tag pushed without a release from a PC publishes from GitHub, and it publishes nothing for a version npm already has. Only a version tag starts it (npm trusted publishing, no token): a push to `main` publishes nothing, so GitHub's minutes go to releases alone. A test version on `next` is made from a PC (`--tag next`).
- Before a release, `node cli/scripts/live-smoke.mjs <organisation> <project> --report-status` runs on `main` against the test organisation; the release from a PC and the workflow both read its `live-smoke` status (`docs/live-smoke.md`). A release without it says so (`--skip-smoke`).
- Feature branches: `<topic>` or `feat/<topic>`, `fix/<topic>`; one topic per pull request; delete after merge.
- No force pushes.

## Speed (the extension must never make the editor slow)

The target machine is a Windows laptop running VS Code in a VM with antivirus: starting a process is expensive there (one `git` call is about three process starts), so the number of processes started per minute is the budget that matters.

- No background work for something the user cannot see: a hidden view does not poll; it is marked stale and reads once when it is shown.
- One read per refresh: never one process per row or per item. Rows of one tree share one cached read, cleared on refresh.
- Every automatic trigger (timer, focus, file watcher) is debounced, skipped while the window is not focused, and backs off after a slow read (`vscode/src/refresher.ts`). Only a manual refresh is never delayed.
- Nothing heavy in `activate()`: no file scans, no process, no network; the first read is delayed.
- Watch narrow globs (`.git/HEAD`, not `**/*`); no synchronous file or process calls on a path that runs more than once.
- A change that adds a timer, a watcher or a spawned process says in the pull request how often it runs, and is checked with "DPEK: Show Performance Report".
