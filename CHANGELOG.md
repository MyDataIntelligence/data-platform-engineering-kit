# Changelog

One `## <version>` heading per release, one bullet per change. `dpek update` shows the bullets between the old and the new version.

## 1.8.3

- Local feature deployment expects the workspace name `<repository> <branch label>`, without `Fabric` in front. A workspace with the old name is refused. Run `dpek deploy doctor` after updating, then review and accept the plan again: an earlier approval no longer applies.
- A local deployment supports more steps of the feature job: the workspace tag, dbt package sync, local dbt profiles and the Environment wheel from the saved snapshot. It reads the initial deployment marker and stops before any write when that deployment is unfinished.
- Use `--skip-lakehouse <name>` when a feature workspace omits a Lakehouse on purpose. Pass it to each preview, doctor, accept and local deploy command. DPEK refuses the skip when a deployed definition still needs that Lakehouse.
- Connection, Lakehouse and SQL endpoint IDs are compared with the live workspace before a write. The Copy job connection is looked up as `copyjob_conn_<repository>_test`.
- Publishing can reach the Power BI endpoints that `fabric-cicd` uses. Writes stay limited to the verified workspace, and a transport failure now names its cause.
- `dpek` can verify a GitHub origin before a push. Fetch and push must point to the same repository.
- `dpek test changed` runs Vitest from the nearest package with its own configuration, so a monorepo package keeps its timeouts and setup.

## 1.8.2

- `dpek comments reply` can record test evidence and answer a review in one call when the user requests both. Use `--tested-commit` with the revision you tested. If the second step stops, check what the first step saved before resuming.
- Starting a story reads linked pull requests once when their projects are clear. Ambiguous links keep the broader search.
- Failed build diagnostics can show the run link, step and source lines from a log the CLI already read. The bundled agents use a supplied log or an adequate result from `wait` before asking for the same information again.
- After a push, `wait` can show a short complete review discussion with its reply reference in text mode. Longer discussions keep the follow-up command.
- The shared cache skips incomplete responses so a partial list cannot replace the complete one.
- Short commands load the multi-repository handler only when needed. A smaller execution bundle also reduces startup time. The combined change saved 11 ms on average across six commands with a previously populated compile cache.
- `team show --json` explains when to open a repository. `insights improve --json` can list suggestions in an empty read-only profile. Applying a change or saving a completed measurement still requires write access.

## 1.8.1

- `dpek pr tests add` now shares the local PR lock with `dpek pr update` even without a separate comment. Commands with the same configuration keep both contributions. Edits made elsewhere can still race with a local write.
- Repeating a test that leaves a short PR description unchanged skips the write. A partial build stops the update. A confirmed build with incomplete or inconsistent test counts appears without a total.
- A pipeline start rejects unsupported options before queueing work. Use `pipeline run-again --run 123 --plan` to inspect a run. Repeated deployment choices stop a commit or PR push. Approval advice keeps the offline setting.
- Pipeline references and advice agree on paths from subdirectories. CI previews respect disabled steps, retain other known checks when an input is missing and label estimates in incomplete deployment plans.

## 1.8.0

- Preview a feature deployment with `dpek deploy --dry-run`. Inspect the YAML, revisions, checks and writes. Run supported validators locally, or publish a saved snapshot to an existing Git-connected feature workspace after confirmation.
- Choose local, online or cancel before a deployment push. Local adds one `[skip ci]` marker, which can suppress ordinary CI for the whole push, and deploys the verified pushed commit from this PC. Online watches for the triggered run without queuing a duplicate.
- Select another pipeline and run supported CI checks in an isolated checkout. The report lists any work that still depends on Azure DevOps or configuration review.
- Inspect the current branch and template refs with `dpek pipeline refs`. Preview a temporary selection, review an exact YAML edit or see which revisions an Azure run actually used.
- Get file-specific pipeline advice from `dpek pipeline advise`, story context, validation, checks and review. Failure logs can suggest the next check.
- Follow deployment steps, read filtered logs and prepare a diagnosis or fix in OpenCode 2 and VS Code 1.2.0. Closing the editor leaves a running job intact.
- Update the bundled YAML parser and the Fabric SQL driver to versions that address known hangs or crashes while handling input. The CLI still requires Node.js 22 or later.

## 1.7.7

- `dpek pr changes --pr 42 --files-only` lists the changed paths and revision without generating a patch. Review and change summaries now include changes from later pages.
- `dpek pr changes --pr 42 --tests` suggests local tests for those paths and warns about a different checkout or incomplete coverage. It never runs tests or writes to the PR.
- An empty or conflicting PR target and ambiguous publication switches stop the command before a write. A completed or stopped story run no longer supplies its draft or publish choice to the next prompt.
- When a group of repositories needs a choice about missing evidence, the CLI returns exit 5 and identifies the affected repositories. Completed work stays in place.
- Reading PR feedback can load details and discussion threads together. `DPEK_PARALLEL=1` keeps the requests sequential.
- When repositories have no new PR work, text output skips unused story details.

## 1.7.6

- Review comments on different files can load two source files at a time. The order stays the same. Set `DPEK_PARALLEL=1` for sequential reads.
- `dpek hook` and `dpek hooks` now show shorter help specific to the requested action, including the preview option for installation and removal.

## 1.7.5

- Starting or finishing a story across projects, creating a pull request and checking delivery now take fewer repeated Azure DevOps requests.
- Review comments on identical file paths in different repositories now show the code from the correct repository. Repeated references to the same PR share one read.
- `dpek pr create` stops before publishing when all changes are local and the branch has no commits ahead of the known target.
- Status, test selection and guideline checks preserve the Git index when Git refreshes file timestamps.

## 1.7.4

- Show functional PR tests as a table of scenarios, observed results and evidence. Link Azure pipeline logs and distinguish a scenario verdict from the full run.
- Stop an OpenCode conversation with **Stop** or `/dpek-stop`. Resume it explicitly with **Hervat**. Keep the history and leave other conversations alone.
- On handover, stop the original session, its subagents, background jobs and linked watches before sending the summary. Reopen the successor from the original chat and review estimated costs.
- End automatic pipeline watches with the turn. Late results no longer wake an idle conversation.
- Read the live OpenCode session cost during budget checks and retries when Copilot reports requests instead of AI credits. Keep the configured hard limit.

## 1.7.3

- Retry an unavailable budget reading without changing the limit. Keep recent OpenCode cost estimates separate per chat when switching tabs.
- Start a blank chat or continue with a handover directly above the prompt. Confirm before continuing without a conversation summary.
- Search saved preferences and current project rules in OpenCode. Filter by scope, review pending proposals and check when a preference applies with `/dpek-voorkeuren`.
- Inspect AGENTS.md sources and listed or loaded skills in the last observed OpenCode context. Toggle automatic project instructions and skills per checkout with `/dpek-context`.

## 1.7.2

- Review preferences from your own messages in the OpenCode sidebar before saving them for yourself, a command or the project. New chat and handover show remaining suggestions.

## 1.7.1

- OpenCode checks the configured chat limit before each model request, including subagents and autopilot. A reached limit stops the chat until you change it via `/dpek-budget`.
- See the available action when a chat stops. Review a single OpenCode permission or see which exception a blocked DPEK command offers.

## 1.7.0

- Mijn kennis shows each error's linked private notes, cause, fix and recorded retest. Find a failure by solution text or save a private solution from the selected error with VS Code extension 1.1.1.
- OpenCode 2 shows the current task, next step, criteria and budget. Click the run, PR or story to open it. Start a blank tab with `/dpek-nieuw` or carry a summary into the next chat with `/dpek-verder`.
- Click the budget or use `/dpek-budget` to change it. `dpek budget edit --usd 5` keeps the first reading. Separate tabs in one directory retain their own limits.
- A sidebar refresh reads PR checks and open threads once and leaves the PR description unchanged.
- `dpek budget monthly 100` saves a personal monthly USD amount. `dpek budget convert 5` shows its share locally. `dpek budget set --usd 5` tracks this chat in dollars, with the percentage, source and warnings. Percentage limits still use the Copilot allowance.
- `dpek chat requests` brings together recent requests, corrections and existing task progress in the current OpenCode chat. A completion note is a claim to verify.
- `dpek pipeline verify --run 123 --step "Build wheel"` checks the run, exact task, parent jobs and source commit. A missing, ambiguous or skipped step leaves evidence open.
- `dpek impact --scope` lists existing, new and deleted paths, marks documentation and accepts explicit limits with `--no-new`, `--no-docs`, `--only`, `--keep` and `--max-files`. Add `--references` to look for YAML references to removed paths.
- `dpek pr show --pr 42 --after-merge` reads the author's checklist, including completed PRs.
- `dpek story show --json` includes the revision when available. `dpek story refine --rev N` checks the reviewed starting revision before applying the proposal.
- The existing skills guide one field at a time, compare callers on permission failures and check the baseline after temporary tests.
- `dpek goal suggest` keeps discussion, confirmation and scoped requests separate. A short approval retains the limits of the previous proposal. The minimal option encourages reuse of code and tests.
- `dpek criteria plan --id 123 --only cd` selects outstanding checks by test method without starting a run.
- `dpek status --delivery --all-repos` compares each checkout to its live branch and PR, shows checks, threads and conflicting evidence counts, and suggests who can act next.
- `dpek pr comment --file src/orders.py` can target a changed file or a specific line with `--line`. The CLI verifies the source revision, checks for a matching thread, and refuses an uncertain location.
- `dpek wait --pr 42 --pr 43 --until merged` follows completion in one process. It distinguishes a merge from abandonment without updating the PRs.
- `dpek chat list --here` gives the folder and reopen commands. Story context and recall accept work item links, and PR show accepts `--id`.
- `dpek workshop check --series <slug>` checks the whole local series and its screenshot registers. Add `--like 01` to compare the lesson structure to a chosen example and `--live` to compare the wiki tree and saved page text.
- `dpek update` offers the stable release to a release candidate when available. Only `-next.N` builds follow the next channel.
- Story and PR guidance reuses observed results for unchanged code. Review guidance checks the edit before testing and keeps unrelated files out of a scoped commit.
- `dpek guidelines show` recommends extending the nearest suitable test suite and preserving its existing assertions.
- A failed `dpek data compare` now explains when several keys in one column have a higher share of nulls. The message shows both the number of affected columns and the number of key and column pairs.
- Shorter agent instructions and skill descriptions cover starting a story, local edits, review requests and build monitoring.
- `dpek pr update` loads title formatting alongside the PR reads. A missing evidence label now explains when to add a general observation instead.
- After npm accepts a release, verification allows up to fifteen minutes for the exact version and archive to appear. Only missing reads are retried.

## 1.6.1

- An agent resuming work on the current story branch keeps unpublished commits local. When the exact commit is already on origin, DPEK can finish linking the branch without pushing again.
- `dpek story start --work` checks for local commits even when it discovers the branch from a different checkout. Review those commits before explicitly requesting publication.
- The story context explains how to verify examples and add observed results to a requested pull request. Empty test selections and missing PR body files now include a recovery step.
- Following a build reports new review and Sonar feedback. Editing code or posting replies needs a request to address that feedback.

## 1.6.0

- DPEK automatically checks the committed change against the target branch with the SonarQube CLI before pushing code or opening a pull request. The same check applies when an agent or subagent runs the command.
- Sonar findings stop publication and show what to fix. Team exceptions apply to code findings only. The staged secret check still runs before a commit.
- DPEK reports missing or incomplete analysis in Sonar projects. The SonarCloud Quality Gate still runs in CI.
- On Windows, `dpek team edit --repo` and the background watcher now use native paths for local repositories.

## 1.5.0

- Workshops have a new fixed layout: every assignment in a frame that opens on a click, a green line with the expected result, numbered parts, and a fold for a second route such as VS Code beside Fabric. Templates and finished examples come in Dutch and English.
- Every difficult concept gets an info icon with a short explanation. `dpek workshop check` names an assignment without one. The icons are grey line icons; an emoji on a page is refused.
- Besides the four fixed icons there are 22 more to choose from, such as `database`, `branch`, `pipeline`, `clock` and `warning`.
- `dpek workshop publish` puts the icons on the wiki once per series and points each page at them. `dpek workshop pull` keeps the icons a page already has, also under a team's own name.
- `dpek workshop check` also checks the frames, unclosed blocks, unknown icons and empty tooltips. Pages in the two earlier forms pass as before.
- `dpek workshop start --series <slug> --extras` makes a page where the reader chooses what is optional.
- The page of a new series has a table with the time per part. Publishing a lesson leaves that page alone; a series page with a route per lesson still gets its row.
- `dpek wiki attach --json` returns the address of the file for an `<img>` tag. `--keep` accepts a file that is already there.
- `dpek story start --id 123 --work` adds likely paths, the test runner and the PR template section to the story and its criteria.
- `dpek commit --only <file>` tests and commits only the named files and leaves other staged work alone.
- `dpek test changed --run --brief` shortens passing output. `--require-pass` gives later shell steps a success only after a confirmed test result. A changed file without a matching test gets a suggestion for a focused example.
- An earlier local test pass counts only for the exact work it tested.
- `dpek wait --pr 42 --after-push` shows open review points and the log of a failed build, and checks sooner for the build of the pushed revision.
- Review summaries give a reply reference. Used with `dpek comments reply`, it stops a reply when the discussion changed since it was read.
- An agent needs `--yes-comment` before it posts an extra PR comment beside the description.
- Edits to stories, PRs and links check the current revision, keep changes someone else made in the meantime and confirm the result before reporting success. Local agents that share a configuration folder edit a PR one at a time.
- Pushing for a PR checks that the Git destination is the repository of that PR.
- Pipeline output masks secret parameters. Unreadable test runs and policy checks are reported as incomplete, never as green.
- Fabric commands read less and point to the job history after a lost response, so the same job is not started twice.
- Goals, acceptance criteria and draft cleanup stop on evidence or deletions that cannot be confirmed.
- Restarting or compacting an agent session keeps the last work step for the next one.
- Guidelines shown earlier in a conversation are not repeated for files they cover in the same way.

## 1.4.0

- Publish separate PR descriptions and test evidence for each repository with `dpek commit --pr --all-repos --body-dir <dir>` or `dpek pr create --all-repos --body-dir <dir>`. A partial failure identifies what was done and where to resume.
- `dpek status --resume --all-repos` stays local across a repository set. Worktree lists include nonstandard checkout paths.
- Updating PR metadata skips the build policy read when the summary is current and the description stays unchanged.
- Before reporting green, `dpek status` verifies successful builds against the live source, the available target revision and the PR build policies. A partially successful run is reported as `partial`.
- If several PRs share a branch, status shows all their numbers. Waiting or editing by branch stops on a conflicting selection. An explicit target can select a unique PR for creation or update.
- PR creation checks the branch and commit across Git hooks. A changed checkout stops publication of the PR. A partial push to multiple destinations is reported separately.
- `dpek pr update --pr 42 --evidence-file proof.md --verify-head` checks the live source branch against the local commit before attaching review evidence. An unchanged section no longer triggers another write.
- `dpek comments reply` recognizes your latest replies after signature removal or a line-ending change, including several replies on one thread. A retry can finish an interrupted status change without replaying earlier statuses on confirmed answers or hiding later feedback from the to-do list. Matching text triggers at most one identity lookup for the batch. Invalid thread numbers, empty replies after signature removal and unverified matches stop before the first write.
- `dpek pr explain` checks the build revision and repository. Pipeline links keep their project, including when two projects have the same run number.
- `dpek pipeline runs` flags incomplete history when the repository of a run is unknown. If no run can be verified, it asks for a run ID. Automatic failure diagnosis leaves the count of consecutive failures unknown when history is incomplete.
- Automatic checks after supported shell commands only observe the current checkout. They leave the PR description alone and no longer report an older successful build as the current result.
- `pipeline since-green` and `pipeline logs --failed` reuse complete file lists across comparisons and read independent evidence in parallel. Review and wait commands also avoid repeated reads.
- The CLI resumes interrupted agent refreshes, reports missing managed skills on a clean profile and gives command-specific help for invalid arguments.
- The source repository includes reproducible local benchmarks for story creation, multi-repository PRs, background checks and pipeline diagnosis. Agent trials can record CLI output and the first model step separately.

## 1.3.1

- `dpek goal suggest` refuses a package that the kind of task does not offer, such as the shortest route to a pull request for finding a cause, and names the packages it does offer. Before, this gave a goal without criteria.
- An unknown `--kind` or `--package` value is reported as an ordinary error with the valid values, no longer as an unexpected error.

## 1.3.0

- After a successful retest, error messages now point to `dpek insights remember` for a private fix. Use `dpek errors learn` to share the fix with the branch's pull request.
- The test skill now points to `dpek data compare` for comparing JSON exports by key, including missing keys, duplicates and nulls.
- Check a saved iDiagram lesson with `dpek learn lesson validate --file lesson.json`. This checks structure and references offline. Passing a whole lesson instead of a story overlay now explains how to check the file.
- When a team requires proof for a PR, the agent asks for a choice in chat. Cancelling a prompt or leaving it unanswered gives no permission to publish.
- Starting several `dpek watch` commands at once keeps each PR and pipeline under observation, even if two starts pick the same watch ID.
- Read repository rules and relevant local fixes together with `dpek guidelines show --paths src/orders.py --prevent "order export"`. An empty `test changed` selection now explains how to investigate a failure on a clean branch.
- Guideline checks now respect each rule’s file scope, even when the display limit hides the rule. A linked repository guideline replaces the corresponding built-in topic only for the files it covers. Use `guidelines show --full` for the longer explanations.
- The default story template command with `--draft-file` chooses another name if a draft already exists. The CLI checks the physical folder before offering a draft path.
- Reinstalling skills outside the team checkout retains protected paths. OpenCode keeps its installed format when the executable is unavailable. A failed format migration keeps the previous agents. The installer skips linked files and directories in the managed tree, preserves global permission choices and leaves settings untouched in dry runs. Uninstall removes only recorded, unchanged grants for the current profile.
- Start a story with `dpek story start --id 1234 --context` to read its implementation context and criteria in the same call. `dpek story template --draft-file` returns the headings and a draft path. `dpek story show --id 1234 --draft-file` also provides a fresh path for a refinement.
- Inspect changes with `dpek commit --preview`. After the user asks to publish, `dpek commit --pr` accepts `--draft` and `--body-file` together and can reuse the tested commit on a push retry. A lost create response triggers a read-only check for the matching PR. A failed repository or an uncertain create response stops automatic cross-linking for the set.
- After a rejected push, `dpek commit --pr` can report local test results recorded for the exact tree on the same clean branch. It distinguishes these records from a new test run.
- When a team requires proof for story PRs, unreadable criteria stop publication pending verification or an explicit choice. The question uses the team's language. Both `dpek pr create` and `dpek commit --pr` take `--draft` or `--anyway` after the user chooses.
- `dpek pr update --keep-rest` preserves the text outside the requested section. Updates avoid redundant writes and retain evidence when the description overflows into comments.
- PR details and checks reuse the PR's project identifier and read policy results and review threads in parallel. Refreshing only the description skips pipeline lookups that cannot affect the text. Build verdicts still use live checks.
- `dpek pr update --evidence-file result.md` adds a functional observation to the existing test section. Add `--evidence-for AC-12` to put it on the line for an existing criterion. A full labelled line must match exactly. Separate tests or criteria can use the same evidence link without overwriting each other.
- `dpek wait --pr 42 --review` reports build status and open feedback together. A full PR link works outside a checkout. Add `--failed-log` for a short excerpt from the current failed run. A stale build cannot establish success for a newer push. `dpek comments get --pr 42 --context` includes the linked stories.
- `dpek criteria record --id 1234 --results-file results.yaml` validates all supplied results before saving them in one work item update. JSON arrays work too.
- OpenCode loads shorter skill descriptions while retaining the complete instructions on demand. Set `DPEK_OPENCODE_FULL_DESCRIPTIONS=1` when installing skills to keep full descriptions.
- Compare data with less repeated output, look up previous visual examples without scanning unrelated files and detect partial Git clones across Git versions. `dpek team validate --fix-typos` can correct unambiguous team setting names.
- The source repository includes an offline CLI benchmark and an opt-in agent benchmark for short conversations, failing builds and review feedback after a green build.

## 1.2.1

- The questions before a task are shorter. Question 1 has three choices instead of seven: **Gewoon doen** (the agent does it at once: no form, no goal, no pull request unless you ask), **Bouwen tot een PR** and **Uitzoeken**; **Hervatten** comes first after earlier work. Without a story on the branch "Gewoon doen" is the advice, with a story building is.
- Question 2 is one choice of a package instead of a form with six tabs: Standaard, Snel, Grondig or "Zelf kiezen", which opens the form as it was (finding a cause: Standaard, Ook oplossen, Zelf kiezen). `dpek goal suggest` takes `--package <standard|quick|thorough|fix>` and `--form`.
- Skip the questions in your own words: "gewoon doen", "vrij: ..." or "vrije keuze" in the request, or the new slash command `/vrij <what to do>`, and the agent does it at once. "zonder vragen" asks nothing and takes the advice, like "direct".
- "direct" follows the new advice: for a request without a story and without words that ask for a pull request, the agent does the request and makes no pull request. Name the pull request in the request to get one.

## 1.2.0

- A workshop is written the way a team writes its own lessons: no title line, one bold line with the part, the lesson and its time, where the reader comes from and what they end with, steps that fold with only the first one open, a caption under each image, all code on the page beside an optional download, and a handover to the next lesson. `dpek workshop start` puts a finished example beside the template (`example.md`). `dpek workshop check` refuses only what would be broken, unfinished or unsafe on the wiki; where a page differs from the form it says so in a `!` line. A page from before this form is still read by publish, the slides and a retest, and passes its check as before.
- `workshop.examples` in team.yaml names wiki pages in your team's own form (links or paths): `dpek workshop start` lists them, with the command to read each, so the agent reads how your team writes before it starts. Nothing of a team's wiki is in dpek.
- `explain` did six jobs and is split. New skills: `wiki`, `workshop`, `interne-review` (finished stories for the team, live in Fabric), `sprint-review` (finished stories for users, as a PowerPoint) and `powerpoint`. New slash commands `/interne-review`, `/sprint-review` and `/powerpoint`; `/wiki`, `/workshop`, `/demo` and `/presentatie` keep working. The pack may hold 20 skills (15 before) and 2560 tokens of descriptions.
- The `workshop` skill stands on its own: `skills/workshop/` holds the rules of the form, the templates and a finished lesson and overview page. Copied into the skills folder of any client it writes a workshop in the form without the dpek CLI.

## 1.1.2

- "Onthoud dit" or "voortaan zo" is kept as a personal preference (`dpek prefs add`), so it shows in `/voorkeuren`. The agent could store it as a technical solution before, where no later chat applied it. For one repository it becomes a rule there (`dpek guidelines keep`).

## 1.1.1

- `/presentatie`: a PowerPoint of a workshop or of finished stories. An agent now also finds it by itself when you say "maak een presentatie", "slides" or "PowerPoint"; before, it could say that dpek has no such skill and build a loose file.

## 1.1.0

- DPEK notices repeated requests about style and personal guidelines across chats. After two different chats it asks whether to remember a choice. Open `/voorkeuren` or `dpek prefs profile` to see, edit or forget it.
- Give each CLI or slash command its own defaults. Try `dpek prefs add "Use a table." --for pipeline` to keep tables for pipeline while other commands follow your general style. Team rules, templates and the current request take priority.
- OpenCode 2 and VS Code show pending suggestions and active preferences. Choose to save, use once or dismiss. The local profile works across repositories. Automatic learning of recognised styles is optional.

## 1.0.9

- Click **Browse** in the opencode sidebar or type `/browse` to have the agent inspect a shared page and explain how it works. Add a URL or question to focus the inspection. The command uses OpenCode Browse or the client's browser tools. You handle sign-in.

## 1.0.8

- opencode, `/dpek`: the panel is grouped into the work, side questions, pictures and the rest. `v` asks your own question while the agent works, and you can go on asking, compare options and put one as an editable draft in the chat; you send it yourself. The sidebar keeps the most important question or failure visible when folded, and counts changed files and unpushed commits apart.
- opencode, `/dpek`, `l`: a picture of the solution, one part, a repository or several repositories: an overview, before and after, or alternatives. `dpek learn visual` gives the local facts below it.
- Workshops and demos take their screenshots through OpenCode Browse, in your own signed-in Chrome, instead of Playwright. The agent never signs in: it hands the tab to you. Without Browse it uses the browser of the client. How to set it up once: docs/workshop.md.

## 1.0.7

- `/regels` and `dpek guidelines keep`: a principle you decided, architecture included, goes into `.github/guidelines/<topic>.md` of the repository, with the next commit. A rule that is there already, or says the opposite of one, is named first. Principles only: a rule about one file is refused, and a topic keeps at most 8 (the next one is merged).
- `dpek guidelines review`: what is worth a question, in one go: a rule that no longer fits the code (with the new text after a move), a correction you gave in several chats. Nothing changes without your answer; a no is never asked again.
- After a pull request is made or updated: a summary of the guidelines in the chat of at most 5 lines (how many hold for the changed files, per topic what is not followed, what waits for you), and one question whether to apply them.
- The rules are visible: a line in opencode's sidebar (how many, read by the agent or not, what waits for you), and `dpek guidelines status --line` for the status line of Claude Code.
- `dpek init`: a folder with many files is one line in the pull request text.

## 1.0.6

- `/wens` and `dpek wish`: say how dpek should be different and it works that way at once on your PC. `dpek wish build` adds an instruction to a skill or makes a slash command of your own, in every client; an update of dpek keeps it.
- `dpek wish share` and `dpek wish team`: one list of wishes on the team's wiki (team.yaml `wishes.wikiPage`), with how many people ask for each.
- `dpek wish export`: one markdown file with your wishes, or the ones chosen from the team's list, to have them put into dpek for good; it also lists what dpek saw by itself, as proposals. `dpek wish done` then takes the local version away.
- `dpek wish mode on`: developer mode, off by default. A remark about dpek gets the question "only now, from now on for me, or in the kit for everyone".
- `dpek demo` and `/demo`: show finished stories. `dpek demo start --story 123` or `--sprint current` reads the story (its Nu | Straks table, what it brings), the criteria, the pull requests and the Fabric items they changed, each with its portal link.
- `dpek demo slides`: the sprint review, for users. Per story now and later, 1 to 3 real screenshots, and what it means for you, in the team's own PowerPoint. A technical word, a code name, a number without a source, or "available" while the pull request is still open is refused. What only the team notices is one line on one slide.
- `dpek demo live`: the team review, live in Fabric. The links to open in order (the Fabric item, the outcome of its last run, the build, the folder in the repository, a website), what you tell and point at, the choice behind it and the question for the team, in the chat and as a page to keep open beside Fabric, with the screenshots in reserve.
- `dpek demo shots`: the screenshots to take, each with its link, what to capture and the file. The agent takes them in the browser you are signed in with; one image under two names is refused.

## 1.0.5

- Workshops: a picture of an editor or terminal window is allowed where the reader must recognise it, with the same text in a code block below it. Real output shown again in a clean window (to keep user paths and connection details out of view) is registered as such: `dpek workshop shot --replayed --evidence "<the run>"`, and the report counts it. Preparation belongs under Vooraf nodig of lesson 01, not in a lesson of its own.
- `dpek workshop session --series <slug>`: a classroom session from the lessons on the wiki. A PowerPoint with the wiki's pictures and links (programme, structure of the workshop, way of working, and per lesson the key concepts, the assignment and the discussion), the facilitator's notes and answers under the slides, a run sheet with times, and the invitation with what to check beforehand.
- The slides hold keywords only, in the right order, below a descriptive title: a line of more than six words is refused, and the sentences of the wiki go to the notes.
- The slides are made in the team's own PowerPoint when `workshop.slides` in team.yaml (or `--template`) names it: its master, logo, fonts and colours stay.
- A series is about how the team uses the tool: its overview page has "Werkwijze" (a row from what you change to what the pipeline makes of it), which is a slide of the session too, and the skill reads the team's own repository and pipeline first.
- Every workshop page has "Begrippen" before its steps: two to five key concepts, and the hard part explained. `check` refuses a page without it.
- A lesson can carry its solution: the files in `solution/`, the link `[Download de uitwerking](solution.zip)` on the page; `publish` uploads them as one zip, and refuses a file with a sign-in.
- `dpek workshop record` and `retest`: the commands of a workshop with what their output must hold; run again, and only when all hold the page says it was tested today. `check` names a number under Resultaat that no recorded command proves. `dpek workshop stale` names the published pages tested long ago, with another dbt version, or changed outside dpek.
- `dpek workshop start --pr <N|url>`: a lesson about a merged change, with its facts in the work folder.
- `dpek wiki read --out <file> --json` gives the page's address too.
- The reader of a workshop has no dpek: `check` refuses a `dpek` command on the page (in a code block too), and the template asks for steps, checks and clean up in the Fabric portal or with git, dbt or SQL.
- `dpek workshop mark`: on any screenshot, a solid black box over each name, one orange frame round what the reader clicks, and the crop; it starts from the original each time, which stays on the PC. Works for browser, editor and terminal captures alike (no image library needed).
- `dpek workshop check` knows the wiki's HTML: it refuses `<script>`, `<style>`, forms, SVG and an iframe outside `::: video`, warns about a colour of digits only (it becomes a work-item link) and about a page that points at an uncovered original.
- The repository is public and the release workflow runs only on a version tag.

## 1.0.4

- Workshop series (`dpek workshop series`, `dpek workshop start --series <slug>` and `--guide`): an overview page with the route, numbered lessons below it that each add their row to the route, and one guide (terms, how the parts connect, management, problems). The items of a series share one prefix.
- A register of screenshots (`dpek workshop shot`, `dpek workshop register`): each image planned with its step, its evidence and its status (gepland, gemaakt, geplaatst, gecontroleerd; tekst or geblokkeerd with a reason). `check` refuses an image that is not in it.
- The form of a workshop step: the UI label in bold, `> **Let op:**` for a trap and `> **Verwacht resultaat:**` at the end (`**Controle:**` still passes). Every page opens with "Op deze pagina ga je ..." and a lesson ends with the link to the next one. An extra exercise with its answer in `<details>`.
- `dpek workshop pull` takes the live page into the work folder; `publish` stops when the live page changed since the last publish or pull (`--overwrite`). Image sizes (`=480x`) and titles survive the upload; `check` names Mermaid the wiki does not show (`flowchart`, `---->`) and a `<details>` answer without its blank line.
- Taking over a workshop that is on the wiki already: `--page <wiki path>` on `series` and `start` keeps its path, and `publish` stops when the new text drops a heading, an anchor or a link of the live page (`--allow-removed`). `register` and `publish` end with the report of the screenshots: made, placed live, checked live, text, blocked, open.
- `check` asks for the sentence "Op deze pagina ga je ...", the measured values under Resultaat as a table, a blank line after `</details>`; it says when an image in a step has no width, when something follows the expected result, and when a lesson lacks the step to the next one. The template puts the table first and the screenshot of those values below it.
- Workshop screenshots with Playwright through its Chrome extension, in the user's own signed-in Chrome.
- CI stays within GitHub's free minutes: no nightly Windows suite and no second run after a merge.

## 1.0.3

- Workshops for the wiki (`/workshop`, `dpek workshop start|list|shots|check|publish|cleanup`): a hands-on workshop in one fixed form (what you build, what you learn, before you start, at most six steps that each end in a check, the result with its numbers, if it goes wrong, clean up, next). The agent builds it in the branch's Fabric workspace under a prefix, takes the screenshots in the user's own signed-in browser, and `publish` uploads the images, writes the page under `/Workshops` and its row in the index page. `check` refuses a page that is not in the form yet.
- The release is made from a PC (`node cli/scripts/release-local.mjs`), and every change goes to `main`.

## 1.0.2

- The TL;DR on top of a pull request is for its reader: one sentence with the result, and below it whether it was tested (the recorded integration test, the criteria). "Ready to merge" and the state of the pipeline are no longer written into it; the answer of `dpek pr create` and `dpek pr tldr` says them to the author, and the pull request shows its own checks. A block of an older version loses both with the next write. A pipeline that changes state no longer rewrites the description.
- Stories, a new form of the nu-straks build-up: the sentence with Als, wil ik and zodat in bold, at most one marked sentence that names the problem (`==...==`), a Nu | Straks table with lines and plain sentences, and after that only the blocks that have something: Omvang, Open vragen, Afhankelijkheden, Belanghebbenden and Verwijzingen (Code, Toelichting, Gerelateerd). No rule lines, no "Details: Geen extra bijlage", no code name without what it is. `dpek story check` checks this form.
- Acceptance criteria are a numbered list, and every new story gets the team's Definition of Done in the field of its own (team.yaml `workItems.definitionOfDone`; without it two default lines). A type without such a field gets none, and the answer says so.
- Templates for the Aanpak comment and for the attachment with all places (a markdown table) ship with dpek, next to the story template.
- `dpek story create` uses the project of your saved stories board before the repository's, and names the project and area the story landed in. `dpek workitem move --id N --to <project>` moves a work item to the board it belongs on.
- The main agent directs and subagents do the work by default; it does something itself only when that is faster, and says which.
- dpek works where git has `safe.bareRepository=explicit` (a hardening some machines set): a bare main clone and its worktrees are named with `--git-dir`, and configuration in the environment that does not touch a key no longer sends dpek back to running git for it.

## 1.0.1

- A lesson to look at (`dpek learn lesson`): a change as a guided tour for iDiagram Learn. The command builds the blocks from the facts (folders, files and changed names on levels, each with its status and its before and after lines, new and removed names told apart) and a plain tour; `--file story.json` puts the written story on top (the sentences of the tour, a sentence per block, walk-throughs of a rule) and refuses one that does not fit. The file is read in the browser and not uploaded.
- `dpek learn lesson results --file results.json` keeps the predictions of a lesson as a check; what you missed comes back with `dpek learn due`.
- The `explain` skill writes the story of a lesson (`references/tour.md`); `/leer rondleiding` asks for one.
- opencode panel: a row Visualiseer with l Wijziging, which sends `/leer rondleiding` to the chat.

## 1.0.0

Data Platform Engineering Kit: skills, one CLI and guardrails that let the AI agent you already use (opencode, Claude Code, Codex, GitHub Copilot) develop your data platform the way your team does. The first release under this name: it is aihub 2.0.69 with a new name, a new npm package (`data-platform-engineering-kit`), a new command (`dpek`) and its own folders. The history up to aihub 2.0.69 lives in the repository MyDataIntelligence/aihub.

- Story plan, run, resume and proof (`dpek story plan|run|resume|proof --id N`): the plan before the first edit, a run the agent can pick up again, and a proof that checks the criteria and the builds of the linked pull requests against the current commits. Only what makes the analysis unreliable blocks the proof (a missing worktree, a repository that cannot be analysed, no merge base); advice such as "no targeted test identified" is a note. A linked pull request that was merged at an earlier commit, is of another branch (a cherry-pick) or of a repository outside the analysis is named, not counted; a pull request of another project is read through its own project. `dpek story run` refuses while a run is going or waits for a plan, a question or an approval, and names `dpek story resume`.
- Changed from aihub: a passed criterion counts for the commit it was tested on. `dpek criteria record --result pass` refuses on uncommitted changes or a missing worktree ("commit first"). After every new commit, and after a change to how a criterion is tested, the criteria read "Not run yet: run again, new commit" in the pull request's criteria table, in the criteria check of `dpek pr create` and in the goal of a run. Results recorded with aihub name no commit and no longer count: record them again.
- Change impact (`dpek impact`) combines repository diffs, Fabric items and dbt manifests; `blocking` holds what must be fixed first, `unknown` the advice. A dbt docs block, a prompt, a skill and `constraints.txt` are not documentation: changing or removing one is never "low risk".
- Data compare (`dpek data compare`) checks two local exports: lost and duplicate keys, a key that lost its value (more rows with the same share of nulls is growth), history and reruns. A baseline that repeats a key is refused, a closed key without a current row (a soft delete) is allowed, timestamps without a time zone are read as UTC, and nulls in the start and watermark columns are counted instead of stopping the comparison.
- Prevent (`dpek prevent`) proposes regression tests from the errors and lessons saved on this PC. A file name every project has (`notebook-content`, `__init__`, `conftest`, `dbt_project`) only matches with its folder, the paths of a story's repositories are kept apart, and `--story N` on a branch that is not the story's leaves that branch's changes out.
- Stories: create, refine, start, finish and run a story end to end. Refine with questions (`/refine 123 vragen`), the nu-straks build-up for stories told from a shared screen, checks on the build-up, related stories and their order.
- Pull requests: created from the team's template with a TL;DR on top that only says what is proven (integration test, pipeline, criteria), updates per section, review threads read and answered, pre-review of someone else's pull request, cherry-picks and releases across branches and repositories.
- Nothing dpek writes says that an AI wrote it: closing lines such as "Generated with ..." and `Co-Authored-By` trailers of a model are taken off stories, comments, pull requests and commit messages.
- Pipelines: follow, diagnose and fix a red run, write and validate pipeline YAML, and preflight: the team's deploy job steps on your PC before a push.
- Microsoft Fabric: workspaces, notebooks, pipelines and lakehouses looked at, run, explained and committed; what changed since the last green run; never-touch workspaces refused in the CLI and in the agent's shell.
- dbt: build, test and explain models, the impact of a change, YAML for a model, dbt on Fabric.
- Terraform, reading only: where it is and which pipeline applies it, who is signed in, the plan of a pull request in plain words. The agent never runs terraform and never applies.
- Notifications you see: `watch --mine --notify` with Windows toasts in three levels and buttons that act once, Teams and your phone through a webhook, `dpek://` links back to the chat a notification belongs to.
- Worktree sets: one story or branch in several repositories, in one folder with one workspace file; branches per story, parked and cleaned up.
- Learning: explain a change, a pull request or the repository with pictures, a check before you approve, lessons kept on your PC, and the gokje: one guess about a consequence of the last choice.
- In the clients: skills, slash commands and the `dpek` agents for opencode, GitHub Copilot, Codex and Claude Code; in opencode the sidebar, the panel and the plugins; the VS Code extension `FerronHooi.data-platform-engineering-kit` (status bar, panel, Story Inbox, review threads in the editor).
- Coming from aihub, a hard switch: no `aihub` command and no settings are taken over. `dpek skills install` and `dpek doctor` say when aihub is still installed; `dpek legacy remove --yes` takes away aihub's own unchanged files in every client, its hooks, its logon watcher, the `aihub://` link handler, its notification identity, the 3.x VS Code extension and the npm package `@ferronhooi/aihub`. The old settings stay where they were (`~/.config/aihub`, `~/.aihub`). What is not on a PC keeps working: a pull request opened with aihub (its TL;DR, test rows and own title are read and rewritten with dpek's markers), the team's known-errors wiki pages, `<!-- aihub:optional -->` in a PR template, a Fabric test workspace `aihub-test-dev-*` and a test notebook `AIHub E2E ...`; `dpek init` replaces the aihub block in the team's AGENTS.md. In a repository `dpek legacy remove` also takes away an `--into-repo` install and project hooks of aihub (files git tracks only with `--tracked`), and the rule of aihub's game.
