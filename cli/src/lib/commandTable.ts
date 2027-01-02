/**
 * The table of dpek's commands (fabric has its own, commands/fabric-help.ts): per command the subcommands its dispatcher
 * accepts, the usage text their lines come from, and an example. `--help`, the "did you mean" of a wrong subcommand and the
 * check of every `dpek ...` line in the skills and texts (lintSkills.ts) read it; test/help.test.ts holds it to the dispatchers.
 *
 * A usage text is lines that start with "dpek <command>", with indented continuation lines; alternatives on one line are
 * separated by " | " (outside brackets). Below a line "dpek <command> [<word>] <sub> ...", the lines indented by two spaces
 * that start with a subcommand are rows of their own ("  list --view mine"). A continuation line that starts with "[" holds
 * more flags of its line. A line "dpek <command> <a|b> [flags]" below the rows of a and b holds flags only those two share.
 */

/** The subcommands each dispatcher accepts; [] when the command takes flags (and positionals) only. */
export const SUBS: Record<string, string[]> = {
  pr: ["create", "update", "tldr", "template", "fill", "show", "explain", "status", "checks", "requeue", "impact", "changes", "threads", "list", "comment", "tests", "copy", "data-diff", "abandon", "reactivate", "publish", "draft", "reviewers", "vote", "labels", "workitems", "iterations", "autocomplete", "complete"],
  comments: ["get", "reply", "threads"],
  init: [],
  skills: ["install", "update", "diff", "uninstall"],
  doctor: [],
  speed: ["check", "fix"],
  dbt: ["detect", "check", "build", "run", "test", "compile", "seed", "snapshot", "show", "ls", "deps", "debug", "parse", "retry", "freshness", "docs", "run-operation", "failures", "lineage", "impact", "yaml"],
  robot: ["needed", "run", "targets", "logs", "local", "result"],
  "cherry-pick": [],
  branch: ["update", "switch", "cleanup"],
  pipeline: ["advise", "refs", "follow", "status", "runs", "logs", "run", "rerun", "retry", "list", "show", "verify", "log", "poll", "run-again", "since-green", "def", "validate", "expand", "cancel", "artifacts", "env", "approvals", "securefiles", "connections", "timeline", "tests", "coverage", "vars", "compare", "schedule", "trigger", "authorize", "permissions"],
  batch: [],
  work: [],
  impact: [], prevent: [], data: ["compare"],
  story: ["plan", "run", "resume", "proof", "show", "create", "refine", "template", "check", "refine-facts", "related", "order", "build-up", "draft-file", "start", "link", "finish", "progress", "plan-file", "yolo", "answer", "context", "recall", "search", "branches", "open"],
  worktree: ["create", "list", "remove", "look-in", "when-exists", "open", "rename", "link-story", "add", "drop", "repair", "branches", "groups", "cleanup"],
  recent: ["forget"],
  review: ["show", "prepare", "post"],
  wiki: ["list", "pages", "read", "create", "update", "move", "delete", "attach", "history", "create-wiki", "browse", "links"],
  release: ["plan", "run"],
  workitem: ["state", "create", "get", "update", "move", "comment", "comment-update", "comments", "history", "link", "unlink", "tag", "untag", "attach", "attachments", "types", "delete", "restore"],
  evidence: ["add"],
  port: [],
  crossrepo: ["status", "impact", "link-prs", "test-resources"],
  note: ["add", "list"],
  guidelines: ["show", "check", "lint", "init", "keep", "drop", "review", "status"],
  status: [],
  bar: [],
  token: ["refresh"],
  goal: ["suggest", "set", "show", "check", "done", "pause", "resume", "clear", "criterion"],
  wait: [],
  hook: ["stop", "start", "prompt", "watch"],
  hooks: ["install", "remove", "status"],
  sidebar: [],
  session: ["status", "answer"],
  task: ["show"],
  watch: ["list", "stop", "events", "config", "quiet", "status", "teams"],
  update: [],
  explain: [],
  repos: ["list", "local", "prefer", "ado", "clone", "references"],
  browse: ["projects", "project", "repo", "items", "file", "branches", "history", "diff", "blame", "find", "search", "push", "related", "pr", "suggest-branch", "change", "ask", "pipelines", "pipeline", "run-plan", "run", "artifacts", "artifact-files", "artifact-open", "draft-create", "drafts", "draft-delete"],
  stories: ["settings", "projects", "teams", "areas", "iterations", "list", "board", "show", "activate", "move", "edit", "task", "add-task", "comment", "refine-ask", "refine", "refine-apply", "start", "form", "new", "draft-ask", "draft", "link", "fix-branch"],
  prompt: ["render", "list", "save", "reset"],
  criteria: ["show", "status", "plan", "record", "proposal-file", "proposal", "apply"],
  open: ["vscode"],
  commit: [],
  boards: ["query", "sprint", "capacity", "areas", "iterations", "show", "backlog", "tags", "get", "update", "comment", "comments", "history", "link", "unlink", "tag", "untag", "attach", "attachments", "types", "delete", "restore"],
  testplan: ["plans", "suites", "cases", "points", "outcome", "runs", "results", "create-plan", "create-suite", "create-case"],
  artifacts: ["feeds", "packages", "versions"],
  devops: ["projects", "teams", "dashboards", "subscriptions", "pools", "permissions"],
  search: ["code", "wiki", "items", "all"],
  repo: ["show", "branch", "tag", "tree", "file", "commits", "commit", "diff", "pushes", "status", "forks"],
  policy: ["types", "list", "show", "create", "update", "delete"],
  library: ["list", "show", "create", "set", "unset", "delete", "usage", "authorize", "diff"],
  test: ["changed", "status", "skip-here", "background-run"],
  deploy: ["ci", "inspect", "pipelines", "doctor", "accept", "validate", "status", "history", "logs", "cancel", "retry", "investigate"],
  preflight: ["steps", "accept"],
  legacy: ["remove"],
  fix: ["known", "remember"],
  errors: ["list", "search", "show", "learn", "publish", "status", "wiki", "approve", "sync", "forget"],
  team: ["setup", "set", "show", "validate", "preview", "edit", "init", "learn"],
  probe: ["fabric", "devops", "api"],
  research: ["template", "save"],
  workshop: ["start", "series", "list", "shot", "mark", "register", "shots", "check", "pull", "publish", "record", "retest", "stale", "session", "cleanup"],
  demo: ["start", "list", "items", "shots", "mark", "check", "slides", "live"],
  learn: ["change", "repo", "validate", "save", "list", "show", "forget", "concepts", "quiz", "diagram", "visual", "level", "after-pr", "flow", "glossary", "week", "onboarding", "item", "check", "lesson", "due", "answer", "gokje"],
  standup: [],
  handoff: [],
  resume: [],
  budget: ["show", "check", "monthly", "convert", "set", "edit", "raise", "off"],
  jobs: ["add", "start", "update", "done", "answer", "card", "list", "clear"],
  chat: ["start", "send", "status", "result", "wait", "open", "list", "requests"],
  chats: ["close-idle", "list"],
  todo: ["add", "list", "show", "done", "wait", "drop", "take", "next", "start", "clear"],
  insights: ["show", "weekly", "inbox", "remember", "recall", "prevent", "improve", "effect"],
  report: [],
  prefs: ["context", "scan", "profile", "mode", "learn", "list", "accept", "once", "reject", "add", "edit", "remove", "reset", "share"],
  wish: ["add", "build", "list", "share", "team", "export", "done", "drop", "mode"],
  sonar: ["check", "issues", "learn", "setup"],
  refine: ["ask", "write", "show", "list", "context", "comment", "verdict", "answer", "request", "send", "take-back", "approve", "reopen", "session"],
  tf: ["where", "whoami", "plan", "explain"],
};

type Load = () => Promise<string>;
const join = (...parts: (string | string[])[]) => parts.map((p) => (Array.isArray(p) ? p.join("\n") : p)).join("\n");

/** The usage text per command. */
export const USAGES: Record<string, Load> = {
  pr: async () =>
    join(
      (await import("../commands/pr.js")).PR_USAGE,
      (await import("../commands/pr-list.js")).PR_LIST_USAGE,
      (await import("../commands/pr-admin.js")).USAGE,
      "dpek pr checks|requeue [--pr <n|url>] [--policy build] [--json]   (no --pr: the open PR of the current branch; a full link: a PR of any repository; checks also names template fields that are still empty)",
      "dpek pr explain|status [--pr <n|url>] [--json]   (pr status = pr explain; a full link: a PR of any repository)",
      "dpek pr complete --pr <n|url> [--auto] [--squash] [--keep-branch] [--json] (deletes the source branch on origin, and the local branch when nothing is lost)",
    ),
  comments: async () =>
    'dpek comments get [--pr <url|N>] [--include-resolved] [--context] [--json]   (--context: with the threads, read the linked work items of the PR: title, description, scope and criteria)\n    --context and --json include the reply reference for the current discussion.\ndpek comments reply [--pr <url|N>] --reply "<threadId>:<status>:<text>" [--reply ...] | reply [--pr <url|N>] --replies-file replies.yaml\n    status: fixed|wontFix|closed|active; replies.yaml is a list of {threadId, text, status}.\n    Use the reply reference (threadId@version) shown by wait or comments get in place of threadId to stop on changed feedback.\n    --return-threads --json gives the changed threads back. --pr <full link>: the PR of the repository the link names, from any folder.\ndpek comments reply --pr <N|url> --evidence-file f.md [--evidence-for <label>] (--verify-head | --tested-commit <sha>) (--reply "<threadId@version>:<status>:<text>" ... | --replies-file replies.yaml) [--json]\n    From the pushed checkout, only when both actions are requested. Use one reviewed reference per thread. Evidence is saved first. On error inspect both steps before resuming.\ndpek comments threads [--pr <N|repo:N> ...]\n    for editors: every thread (also resolved) as JSON, positions tracked to the latest iteration, outdated, suggestions; one call for several pull requests.',
  init: async () => "dpek init [--repo .] [--no-pr] [--language nl|en] [--into-repo] [--no-instructions] [--no-agents-md] [--yes-comment]\n    No team.yaml yet: runs dpek team setup first. Then proposes the team pack as a pull request (--no-pr: only writes the files).",
  skills: async () => (await import("../commands/skills.js")).USAGE,
  doctor: async () => "dpek doctor [--json] [--fix] [--offline]   (sign-in and whether the organisation accepts it, remote, team.yaml, templates, skills per client; --offline skips the one request to the organisation; --fix puts back the dpek command a half-done npm update took off the PATH on Windows)\ndpek doctor --perf [--json] [--paths a,b] | --perf --apply <id> [--elevate] [--dry-run] | --perf --undo <id>",
  speed: async () => "dpek speed check [--json] [--repo <path>]   (only reads: process starts, git fetch processes, antivirus, Dev Drive)\ndpek speed fix [--defender] [--yes] | dpek speed fix --undo [--yes]   (without --yes: shows what would change)",
  dbt: async () => (await import("../commands/dbt.js")).DBT_USAGE,
  robot: async () =>
    "dpek robot needed [--branch B] [--target T] [--json] | run [--on <target>] [--no-merge] [--pipeline P] [--suite S] [--no-wait] | targets [--json]\ndpek robot logs --run <id|link> | --file <output.xml|folder> [--keywords] [--out <file>] [--json]\n    the failed tests, each with the path to its failing keyword, the FAIL message and the log lines before it; --keywords: the top-level keywords of every test with their status; at most 10 failures and 60 keywords, --out writes them all\ndpek robot local [--json] [--command --file f --test t --env e] | result [--since <epoch ms>] [--dir d] [--json]",
  "cherry-pick": async () => 'dpek cherry-pick --from <pr N|url|commit sha,...|story id> --to <branch> [--to <branch>...|--to-group <name>] [--summary-text "<1-2 sentences>"] [--pr|--no-pr|--direct] [--yes-comment]',
  branch: async () => (await import("../commands/branch.js")).USAGE.replace(/^usage: /, ""),
  pipeline: async () =>
    join("dpek pipeline refs --run id [--json] | refs --file path [--branches] [--set alias=branch] [--no-fetch] [--write --expect hash] [--preview --definition id] [--json]\ndpek pipeline advise --file path [--json] | advise --all [--json]\n    For refs and advise, --file paths start at the repository root. Use ./ for the current directory.\n", "dpek pipeline follow [--branch B] [--pr <n>] [--run <id|link>] [--definition D] [--timeout 30m] (one line per change until the run ends; text, no --json: list, show or poll give JSON) | status|runs [--name P] [--branch B] [--pr <n>] [--run <id|link>] [--json] | logs --run N [--failed] [--step S] [--search T]... [--context N] [--tail N] [--out F] [--json] (--search may repeat: one section per text, one read of the run; --context: lines around a match; over 8 KB the rest is cut and counted: --out F writes it all, --tail N prints N lines per step) | run --name P [--branch B] [--params-file f] [--allow-apply] [--repo-ref alias=branch]... [--expect-refs hash] [--json] | rerun [--run <id|link>] [--allow-apply] (after a pushed fix: the new run, followed in the background) | retry --run <id|link> [--allow-apply] | since-green --run <id|link> [--target <branch>] [--json] (the failed run against the last green run of its pipeline: the commits and pull requests in between, the ones the error names first) | list [--mine] [--today] [--status running|queued|failed|succeeded|canceled] [--branch B] [--top N] [--repo-dir D]... [--rows-repo-dir D] | verify --run <id|link> --step <exact task name or id> [--commit HEAD|sha] [--branch B] [--json] (compare against local HEAD and branch by default, full source SHA for an explicit revision) | show --run N [--step <step or job that is the test>] (its first field `phase` says whether the tests really started: queued, preparing, tests running, failed in <step> before the tests) | log --run N [--step id|name] [--tail N] [--from-line K] (a step that still runs: the lines there are and a `note`) | poll --run N | run-again --run <id|link> [--plan] [--commit same|latest] [--changes-file F] [--set name=value]... [--allow-apply] (--allow-apply: an agent, after the user's yes for this one start of a pipeline with a Terraform apply or destroy step; an agent never passes parameters to a Terraform pipeline) (--set overrides a parameter or settable variable of the copied run; an unknown name is refused with the run's parameters) (list/show/log/poll/run-again always print JSON)", (await import("../commands/pipeline-admin.js")).USAGE),
  browse: async () => (await import("../commands/browse.js")).BROWSE_USAGE,
  stories: async () => (await import("../commands/stories.js")).STORIES_USAGE.replace(/^usage: /, ""),
  prompt: async () => (await import("../commands/e2e.js")).PROMPT_USAGE.replace(/^usage: /, ""),
  criteria: async () => (await import("../commands/e2e.js")).CRITERIA_USAGE.replace(/^usage: /, ""),
  batch: async () => 'dpek batch --select "<query>" --run "<dpek subcommand with {target}>" [--parallel N] [--json] | --retry-failed <id>',
  work: async () => "dpek work [--json]   (my open stories, PRs and runs in one view)",
  impact: async () => (await import("../commands/impact.js")).IMPACT_USAGE,
  prevent: async () => (await import("../commands/prevent.js")).PREVENT_USAGE,
  data: async () => (await import("../commands/data.js")).DATA_USAGE,
  story: async () =>
    join(
      ...(await import("../commands/autopilot.js")).STORY_AUTOPILOT_USAGE,
      "dpek story show --id <n> [--draft-file] [--json]   (also return a fresh refinement path outside the worktree) | create --title \"<title>\" --body-file story.md [--type T] [--parent N] [--project P] | refine --id <n> --body-file story.md [--rev N] [--title \"<t>\"] [--attachment <file>]... [--comment-file <file>]... [--replace] | template",
      "dpek story refine with --attachment/--comment-file: {{attachment:<file name>}} and {{comment:<name without extension>}} in the text become their links; a check of the stored work item follows",
      "dpek story refine with the nu-straks build-up: a comment with the same heading is updated in place; someone else's story gets the text as a comment, --replace writes it and keeps the old text in a comment",
      "dpek story check --id <n> [--json]   (the nu-straks build-up read back: a line per part, what is too long, related stories; writes nothing, works on anyone's story)",
      "dpek story refine-facts --id <n> [--json]   (round 0 of a refine with questions in one call: the class A-E, the blocks of the build-up known/guess/open with their source, a code search on the story's term, related stories, the budget of questions, every lookup and why it failed; writes nothing)",
      "dpek story related --id <n> [--json]   (the team's stories before the work that share tables, files, repositories or terms with it; writes nothing)",
      "dpek story order --id <n> --after <m>|--before <m> [--json]   (sets the Predecessor/Successor link; only after the user's yes)",
      "dpek story build-up [nu-straks|team] [--json]   (the nu-straks story build-up for the stories you refine on this PC; team: what team.yaml says)",
      "dpek story template [--draft-file [--name story.md]] [--json]   (headings and optionally the draft path in one call, never replaces an existing draft)",
      "dpek story draft-file [--name story.md]   (where to write the body file: dpek's stories folder, never the repository; --project P: the project of the stories, default team.yaml workItems.project or the repository's)",
      "dpek story start --id <story> [--repos a,b] [--base <branch>] [--branch <name>] [--checkout | --no-checkout] [--no-state] [--dry-run] [--json] [--context | --work]   (Start can push and link a branch and update the story. Preview with --dry-run. --context adds criteria and relevant files. --work adds compact context, test and PR guidance. For agents, --work alone resumes the current unpublished story branch locally. Publishing local commits with --work requires explicit --branch. Neither edits code nor opens a PR.)",
      "dpek story link --id <story> [--branch <name>] [--dry-run] [--json]   (the branch you are on, or --branch, and its open pull request)",
      "dpek story finish --id <story> [--repos a,b] [--no-state] [--dry-run] [--json]",
      "dpek story progress --id <story> [--step k --total n --label t] [--steps a|b|c] [--done] [--stop] [--waiting plan|input|approval [--plan-file f]] [--resume] [--json]",
      "dpek story plan-file --id <story>   (where the plan of a run goes)",
      "dpek story yolo --on|--off [--folder <set>]   (opencode may do everything in the set folder except crossing the limits)",
      "dpek story answer --id <story> [--choice <n> | --text-file <file>] [--request-id <id from story progress --json>] [--json]   (answers what the run waits for in its own opencode chat)",
      "dpek story context --id <n|url> [--repos a,b] [--top 15] [--json]",
      'dpek story recall --id <n|url> [--json] | search "<words>" [--json]',
      "dpek story branches [--id <story>] [--json]",
      "dpek story branches link --id <story> [--branch a,b] [--repo <name>] [--current]",
      "dpek story branches unlink --id <story> --branch <b> [--repo <name>]",
      "dpek story branches mark --branch <b> --status current|old|parked [--label <text>]",
      "dpek story branches remove --branch <b> [--delete-branch]",
      "dpek story branches place [--move all|<path>]",
      "dpek story open --id <story> [--mode worktree|switch] [--window new|this|none] [--json]",
    ),
  worktree: async () =>
    "dpek worktree create|list|remove --story <id> [--repos a,b] [--branch-for b=<branch>] [--root <folder>] | remove --branch <b> | --folder <set folder> | list --all [--refresh] [--json] (every set and repository on this PC) | look-in [add <folder>|remove <folder>|reset] | when-exists [ask|move|reuse|recreate] (what to do when the branch has a worktree elsewhere already; for you, not the team) | open --group <name>|--repos a,b --branch <b> [--from <target>] [--story <id>] [--branch-for b=<branch>,c=<branch>] [--from-for b=<target>] [--mode worktree|switch] [--root <folder>] [--window new|this|none] [--new-set [--title '<task>' [--instructions-file f]]] [--existing move|reuse|recreate [--discard-local-work]] | rename --folder <set> --name '<name>' | link-story --folder <set> --id <story> | add --repos d [--branch <b>] | drop --repos d | repair | branches --group <name>|--repos a,b | groups list [--json] | groups save <name> --repos a,b [--team] | groups remove <name> | cleanup [--json] [--repos a,b] [--remove p1,p2 [--delete-branch]] (branches whose PR is done: dpek branch cleanup)",
  recent: async () => "dpek recent [--json] | recent forget <path>",
  review: async () => "dpek review show|prepare [--pr <n|url>] [--max-files N] [--max-diff-lines N] [--json] (no --pr: the open PR of the current branch) | post --pr <n> [--pick 1,3,5] [--findings-file f] | post --pr <n> --comments-file <file.yaml>",
  wiki: async () => {
    const m = await import("../commands/wiki.js");
    // the wiki flags are those of the page subcommands (wiki.ts flags()): links, browse and the update flow refuse them
    const [usage, every] = m.USAGE.split(/\nevery subcommand: /);
    const pages = SUBS.wiki.filter((s) => s !== "browse" && s !== "links");
    return join(usage, `dpek wiki <${pages.join("|")}> [--wiki <name>] [--wiki-project <project>] [--project P] [--org O]`, every ? `    ${every}` : "", m.LINKS_USAGE, (await import("../commands/wiki-update.js")).WIKI_UPDATE_USAGE);
  },
  release: async () => "dpek release plan --stories a,b|--prs a,b --target <branch> [--also-cherry-pick-to b,c] | plan --from DEV --to ACC [--target <branch>] [--out plan.yaml] [--notes-out notes.md] [--json] | run --plan-file <file> [--yes-comment]",
  workitem: async () => join("dpek workitem state --id <n> --to <state> | create --type Bug|Task --title <t> --body-file <f> [--parent <n>]", (await import("../commands/workitem-admin.js")).USAGE),
  evidence: async () => "dpek evidence add --pr <n> --file <image> [--caption <text>] [--yes-comment]",
  port: async () => "dpek port --from-repo <A> --from <pr N|commit sha,...|story id> --to-repo <B> [--to-branch T] [--path-map 'src=>dst' | --map <name>] [--pr --body-file F [--yes-comment]]",
  crossrepo: async () => "dpek crossrepo status --story N | impact --from <pr|sha> | link-prs --story N [--pr repo!42] [--yes-comment] | test-resources --from-repo A --to-repo B --target BRANCH --paths GLOB [--message-file F] [--run-pipeline NAME]",
  guidelines: async () => (await import("../commands/guidelines.js")).USAGE,
  note: async () => 'dpek note add "text" [--json] | add --file <file> | list [--json]   (private per-branch notes, never committed)',
  status: async () => "dpek status [--json] [--resume | --delivery] [--all-repos]   (where this branch stands and the next step; --resume: local journal, no network; --delivery: local edits, live branch, PR link and target, checks, threads and criteria from the PR table)",
  bar: async () => "dpek bar --json [--fabric] [--events N]   (everything the VS Code status bar shows, in one process)",
  token: async () => "dpek token refresh --resource <resource> --cache <file>   (started by dpek itself)",
  goal: async () =>
    "dpek goal suggest [--id <story>] [--text '<the request>'] [--kind <k> [--package <p>] [--form] [--with <ids or labels>] [--extra <text>]...] [--json]   ('question:' answer, 'go on:' resume, 'just do it:' vrij, 'light change:' local edit, 'small request: do it now' explicit steps, 'confirmation:' last offer, 'scope:' keep limits, 'watch:' merge, else the intake. --kind then --package or --form, --with for the goal. 'direct' or 'zonder vragen' skips questions. --id alone for a story.) | set --text '<goal>' [--id <story>|task-<slug>] [--criterion '<c>']... [--criteria-file f] | show|check|done|pause|resume|clear [--id <story>|task-<slug>] [--json] | criterion --n <k> --result pass|fail [--evidence e]   (no --id: the goal of this folder, or a free task task-<slug>; check: every criterion with its state and the command to record an open one, all passed = reached)",
  // the rule of the 100 s first: it is what an agent needs when the help is cut
  hook: async () => {
    const client = "--client claude|codex|copilot|opencode";
    return join(
      `dpek hook stop ${client}   (continue open goals. DPEK_HOOKS=off to disable)`,
      `dpek hook start ${client}   (restore branch and goal)`,
      `dpek hook prompt ${client}   (learn style preferences)`,
      `dpek hook watch ${client} [--command '<shell command>'] [--delay <seconds>]   (report build results)`,
    );
  },
  sidebar: async () => "dpek sidebar [--json] [--live]   (what opencode's dpek sidebar shows, from local files: the branch and its next step, the goal and its criteria, the open jobs, the PR of this branch; --live adds the PR's checks)",
  hooks: async () => {
    const scope = "[--client claude,codex,copilot] [--project]";
    return join(
      `dpek hooks install ${scope} [--dry-run]   (per user. OpenCode uses plugins)`,
      `dpek hooks remove ${scope} [--dry-run]   (DPEK only)`,
      `dpek hooks status ${scope}`,
    );
  },
  wait: async () =>
    join(
      "dpek wait --run <id|link> | --robot <build> | --fabric-job <ws/item/job> | --pr <n|link> | --branch <b> | --id <story> | --board <name>   (each may repeat)",
      "  [--first | --all] [--until done|comment|vote|merged] [--max 90m] [--interval 30s] [--background] [--tests] [--review [--failed-log] | --after-push] [--json]",
      "    One call waits at most 100 s: 'still running' (exit 0) means run that command again; --background waits the whole --max.",
      "    --until merged reads the named PRs until merged or abandoned. Use --background --max 8h in a background shell for one check per open PR every 5 min.",
      "    --review: read-only latest pipeline result and open review threads. JSON: review.pipeline, review.head, review.open. Future comments: --until comment.",
      "    --failed-log: with --review for PRs, include one compact redacted passage from a verified current failed run (JSON: review.failedLog).",
      "    --after-push reads the same PR review and failure log. If only older builds appear, check again after 10 s even in the background (at least 90 s left, no --interval).",
      "    Waits in the foreground and prints one line per outcome; several things side by side: --all (default) waits for every one, --first for the first; --id: every open PR of the story and every open job on its board; --pr: says why no build runs (a draft, queued, expired, no build policy) with the next command.",
    ),
  chat: async () => (await import("../commands/chat.js")).USAGE,
  chats: async () => (await import("../commands/chats.js")).USAGE,
  refine: async () => (await import("../commands/refine.js")).USAGE,
  session: async () => (await import("../commands/session.js")).USAGE,
  task: async () => "dpek task show [--folder <set>] [--json]   (the free task of a set without a story: its title and instructions; board --board <task id>)",
  watch: async () =>
    "dpek watch --run <id|link> | --robot <build> | --fabric-job <ws/item/job> [--notify]\ndpek watch --mine [--notify] [--interval 2m] [--at-logon] | --remove-at-logon | --pr <n>|--branch <b> [--until done|comment|vote] [--notify] [--timeout 2h]\n  [--client opencode|codex|claude|copilot] [--session <id>]   (the chat a notification leads back to)\ndpek watch list | stop [--id X] | events [--limit N] [--since 2h] [--json] | config [--notify all|needed|off] | quiet --for 1h|--until 18:00|--off\ndpek watch status [--json]   (watcher running, at logon, Windows notifications for dpek on or off, PowerShell language mode, Teams; once the Do Not Disturb tip)\ndpek watch teams [--webhook <url> | --test | --off] [--json]   (level-1 events also as a card in a Teams chat through a Workflows webhook; the URL is kept in your config home and shown masked; docs/notifications.md)",
  update: async () => "dpek update [--check]   (newer CLI from npm, then the skills)",
  explain: async () => "dpek explain pr|comments|init|skills|...   (what one dpek command does underneath)",
  repos: async () => "dpek repos list [--filter text] [--org O] [--root <folder>] [--json] | local [--root <folder>] [--all] [--json] | prefer [<name> <folder> | <name> --remove] | ado [--refresh] [--root <folder>] [--json] | clone --repos <project/name>[,...] | --name <repository>[,...] [--org O] [--root <folder>] [--json] | references [--write] [--json]   (the other team repositories cloned here as opencode references in opencode.json)",
  open: async () => "dpek open --event <id> | --last | --url dpek://act?event=<id>&do=<action>&n=<code> [--print]   (back to the session a watch event belongs to; --url is what a toast's button runs, refused without the event's code) | dpek open vscode [--folder <dir>]   (this chat in a VS Code window on that folder; only when the user asks) | dpek open vscode --add <dir|project> [--add ...]   ('attach project X', 'zet in mijn Explorer', 'voeg toe aan dit venster': this window, kept in a set's workspace file; a project name in a set gets a worktree on the set's branch; an idle worktree that is open already is offered first: --reuse <folder> switches and attaches it, --new makes a new one) | dpek open vscode --folder <a> --folder <b>   ('open deze twee': one new window)",
  commit: async () => (await import("../commands/commit.js")).COMMIT_USAGE,
  // the item-level actions work under boards too: their lines are those of dpek workitem
  boards: async () => join((await import("../commands/boards.js")).USAGE, (await import("../commands/workitem-admin.js")).USAGE.replace(/dpek workitem /g, "dpek boards ")),
  testplan: async () => "dpek testplan plans | suites --plan P | cases --plan P --suite S | points --plan P --suite S | outcome --plan P --suite S --point N --to passed|failed | runs [--build B] | results --run N | create-plan --name n | create-suite --plan P --name n [--parent S] | create-case --plan P --suite S --title t",
  artifacts: async () => "dpek artifacts feeds | packages --feed F [--type T] | versions --feed F --package P   (read only)",
  devops: async () => (await import("../commands/devops.js")).USAGE,
  search: async () => (await import("../commands/search.js")).USAGE,
  repo: async () => (await import("../commands/repo.js")).USAGE,
  policy: async () => (await import("../commands/policy.js")).USAGE,
  library: async () => (await import("../commands/library.js")).USAGE,
  test: async () => join((await import("../commands/test.js")).TEST_USAGE, "dpek test background-run --state <file>   (started by dpek test changed --run, never by hand)"),
  deploy: async () => (await import("../commands/deploy.js")).DEPLOY_USAGE,
  preflight: async () => (await import("../commands/preflight.js")).PREFLIGHT_USAGE,
  legacy: async () => "dpek legacy remove [--dry-run] [--yes] [--keep-data] [--keep-settings] [--tracked] [--repos <dir>[,<dir>...]]   (removes aihub 2.x, the name Data Platform Engineering Kit had until 2.0.69, and the old AI Context Hub)",
  fix: async () => 'dpek fix known [--run <id|link> | --error "<text>"] [--json] | remember --error "<error line>" --fix "<1-3 lines>" [--yes-comment]   (proposes a pull request)',
  errors: async () => (await import("../commands/errors.js")).ERRORS_USAGE,
  team: async () => (await import("../commands/team.js")).TEAM_USAGE,
  probe: async () => (await import("../commands/probe.js")).PROBE_USAGE,
  research: async () => (await import("../commands/research.js")).RESEARCH_USAGE,
  learn: async () => (await import("../commands/learn.js")).LEARN_USAGE,
  workshop: async () => (await import("../commands/workshop.js")).WORKSHOP_USAGE,
  demo: async () => (await import("../commands/demo.js")).DEMO_USAGE,
  standup: async () => "dpek standup [--since yesterday|today|<duration>] [--json]   (3-5 lines of what I did, read-only)",
  handoff: async () =>
    `dpek handoff [--to <name>] [--clipboard] [--wiki [--wiki-page <path>]] [--json]   (my open work as a short note)\ndpek handoff --new-chat [--id <story>] [--text "open questions, decisions" | --text-file <file>] [--user-asked] [--json]   (a handoff for a new chat and the one line to paste there; local only. While a goal runs it writes nothing and the goal goes on, unless the user asked for a new chat: their last message says so, or --user-asked)`,
  budget: async () => (await import("../commands/budget.js")).BUDGET_USAGE,
  resume: async () => "dpek resume [--id <story>] [--json]   (the handoff of the previous chat and where the work stands now; local only)",
  jobs: async () => (await import("../commands/jobs.js")).JOBS_USAGE,
  todo: async () => (await import("../commands/todo.js")).TODO_USAGE,
  insights: async () => join((await import("../commands/insights.js")).INSIGHTS_USAGE, "dpek insights --weekly   (the weekly report, started by dpek itself when insights weekly is on)"),
  report: async () => (await import("../commands/report.js")).REPORT_USAGE,
  prefs: async () => (await import("../commands/prefs.js")).PREFS_USAGE,
  wish: async () => (await import("../commands/wish.js")).WISH_USAGE,
  sonar: async () => (await import("../commands/sonar.js")).SONAR_USAGE,
  tf: async () => (await import("../commands/tf.js")).TF_USAGE,
};

const EXAMPLES_JOBS_ADD = 'dpek jobs add --id 123 --task "repo-a: build and test" --agent dpek-repo --key repo:repo-a --start';

/** One example per command: the call an agent most often needs. */
export const EXAMPLES: Record<string, string> = {
  pr: 'dpek pr create --summary-text "Adds the CSV export"',
  comments: "dpek comments get",
  init: "dpek init --language nl",
  skills: "dpek skills install --client opencode",
  doctor: "dpek doctor",
  speed: "dpek speed check",
  dbt: "dpek dbt build --select orders+",
  robot: "dpek robot run --on feature",
  "cherry-pick": "dpek cherry-pick --from 42 --to release/1.3",
  branch: "dpek branch update",
  pipeline: "dpek pipeline logs --failed",
  browse: "dpek browse file --project test-project --repo test-consumer --path /README.md",
  stories: "dpek stories list --view sprint --project test-project",
  prompt: "dpek prompt render story-run --id 123",
  criteria: "dpek criteria record --id 123 --criterion 2 --result pass --evidence https://dev.azure.com/ferron-test/test-project/_build/results?buildId=1",
  batch: 'dpek batch --select "my prs" --run "pr checks --pr {target}"',
  work: "dpek work",
  impact: "dpek impact --json", prevent: "dpek prevent --json", data: "dpek data compare --before before.json --after after.json --key id",
  story: 'dpek story create --title "Export orders to CSV" --body-file story.md',
  worktree: "dpek worktree open --repos a,b --branch feature/123-export",
  recent: "dpek recent",
  review: "dpek review prepare --pr 42",
  wiki: "dpek wiki read --page Onboarding",
  release: "dpek release plan --from DEV --to ACC",
  workitem: "dpek workitem state --id 123 --to Doing",
  evidence: "dpek evidence add --pr 42 --file screen.png",
  port: "dpek port --from-repo a --from 42 --to-repo b",
  crossrepo: "dpek crossrepo status --story 123",
  guidelines: "dpek guidelines show --paths src/orders/export.py",
  note: 'dpek note add "ask about the date format"',
  jobs: EXAMPLES_JOBS_ADD,
  todo: 'dpek todo add "fix the date in the export" "update the PR text" --check "pytest tests/test_export.py" --check "dpek pr show"',
  status: "dpek status",
  bar: "dpek bar --json",
  token: "dpek token refresh --resource <r> --cache <f>",
  goal: "dpek goal set --id 123 --text \"PR with all criteria proven\"",
  hook: "dpek hook stop --client claude",
  sidebar: "dpek sidebar --json",
  hooks: "dpek hooks install",
  wait: "dpek wait --run 1234",
  chat: 'dpek chat start --task "fix the orders export" --folder ../test-project-wt',
  chats: "dpek chats close-idle --dry-run",
  refine: "dpek refine show --id 123",
  session: "dpek session status --folder .",
  task: "dpek task show",
  watch: "dpek watch --pr 42 --notify",
  update: "dpek update",
  explain: "dpek explain pr",
  repos: "dpek repos ado",
  open: "dpek open --last",
  commit: 'dpek commit --type fix --subject "handle empty CSV" --push',
  boards: "dpek boards sprint items",
  testplan: "dpek testplan plans",
  artifacts: "dpek artifacts feeds",
  devops: "dpek devops projects",
  search: 'dpek search code --text "def load_orders"',
  repo: "dpek repo branch list",
  policy: "dpek policy list --branch main",
  library: "dpek library show --group shared",
  test: "dpek test changed --run",
  deploy: "dpek deploy --dry-run",
  preflight: "dpek preflight --plan",
  legacy: "dpek legacy remove --dry-run",
  fix: 'dpek fix known --error "ModuleNotFoundError: orders"',
  errors: 'dpek errors learn 3f2a9c81d0 --cause "The lakehouse table was renamed" --fix "Use orders_v2 in the notebook" --link AB#12   (the id: dpek errors list)',
  team: "dpek team set workItems.states.active Doing",
  probe: "dpek probe devops feature pipelines",
  research: "dpek research template",
  learn: "dpek learn change --json",
  workshop: 'dpek workshop start --title "Laad een CSV in het lakehouse"',
  demo: "dpek demo start --sprint current --env ACC",
  standup: "dpek standup",
  handoff: "dpek handoff --new-chat",
  insights: "dpek insights --days 7 --share",
  report: "dpek report --days 3",
  prefs: "dpek prefs profile --for pipeline",
  wish: 'dpek wish add "bigger letters on the slides" --about demo',
  sonar: "dpek sonar check",
  resume: "dpek resume --id 4711",
  budget: "dpek budget set --usd 5",
  tf: "dpek tf plan --pr 412",
};

/** An example for one subcommand, shown by its --help and with a parse error: the ones agents looked up most. */
export const SUB_EXAMPLES: Record<string, string> = {
  "browse file": "dpek browse file --project test-project --repo test-consumer --path /src/app.py --ref commit:<sha>   (branch: --ref feature/x, tag: --ref tag:v1.2)",
  "jobs add": EXAMPLES_JOBS_ADD,
  "todo done": 'dpek todo done 2 --note "PR !42 updated"',
  "todo wait": 'dpek todo wait 3 --why "pipeline run 812 still runs"',
  "todo drop": 'dpek todo drop 4 --why "the user: not needed any more"   (the user says "negeer de taken": dpek todo drop --all)',
  "jobs update": 'dpek jobs update --job T1 --note "tests 12/12 green"',
  "jobs done": 'dpek jobs done --job T1 --result "PR !42 created"',
  "policy list": "dpek policy list --branch main",
  "policy create": "dpek policy create --type min-reviewers --branch main --count 2",
};

export interface Row {
  /** the subcommands this line is for ("" when the command takes flags only) */
  subs: string[];
  /** the usage, with the continuation lines that hold more of its flags */
  line: string;
  /** explanation lines, the same array for every row of one usage line */
  more: string[];
  /** a "<sub>" line: the flags every subcommand below it takes */
  common?: boolean;
  /** a "<a|b>" line below the rows of a and b: flags they share, but not their deeper actions (wiki update start) */
  shallow?: boolean;
}

const WORD = /^[a-z][a-z0-9-]*(\|[a-z][a-z0-9-]*)*$/;

/** Splits at " | " outside (), [], <> and quotes. */
export function splitTop(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = false;
  let cur = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"') quote = !quote;
    else if (!quote && "([<".includes(c)) depth++;
    else if (!quote && ")]>".includes(c)) depth = Math.max(0, depth - 1);
    if (!quote && depth === 0 && s.startsWith(" | ", i)) {
      out.push(cur);
      cur = "";
      i += 2;
      continue;
    }
    cur += c;
  }
  out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean);
}

/** "a|b" or "<a|b>" as its words; undefined for a flag, a value or a placeholder such as "<model>". */
export function wordsOf(w: string | undefined): string[] | undefined {
  const bare = /^<([a-z][a-z0-9-]*(\|[a-z][a-z0-9-]*)+)>$/.exec(w ?? "")?.[1] ?? w ?? "";
  return WORD.test(bare) ? bare.split("|") : undefined;
}

/** The rows of a usage text; `subs`: the subcommands of the command, which tell a row from an explanation. */
export function rowsFrom(cmd: string, usage: string, subs: string[]): Row[] {
  const out: Row[] = [];
  const subOf = (full: string): string[] => (subs.length ? (wordsOf(full.split(/\s+/)[2]) ?? [""]) : [""]);
  // pieces of one line after the first: "| add --page p" after "dpek wiki links list" is links add, "| show" is show; the
  // explanation lines below a line are about all of its pieces ("update --note" below "start | update | done")
  const pieces = (line: string, base: string) => {
    let first = true;
    const more: string[] = [];
    for (const piece of splitTop(line)) {
      const last = out[out.length - 1];
      if (piece.startsWith("-") && last && !first) {
        last.line += ` | ${piece}`;
        continue;
      }
      const w = wordsOf(piece.split(/\s+/)[0]);
      const nested = !first && base === `dpek ${cmd}` && w && !w.every((x) => subs.includes(x)) && last?.subs[0] ? `${base} ${last.subs[0]}` : base;
      const full = piece.startsWith("dpek ") ? piece : piece.startsWith(`${cmd} `) ? `dpek ${piece}` : `${nested} ${piece}`;
      out.push({ subs: subOf(full), line: full, more });
      first = false;
    }
  };
  let group: string | undefined;
  for (const raw of usage.replace(/\r\n/g, "\n").split("\n")) {
    const line = raw.replace(/^usage:\s*/, "").replace(/^\s{4,}(?=dpek )/, "");
    if (!line.trim()) continue;
    if (line.startsWith("dpek ")) {
      const words = line.split(/\s+/);
      const shared = words[2]?.startsWith("<") ? wordsOf(words[2]) : undefined;
      if (shared && shared.every((s) => out.some((r) => !r.common && r.subs.includes(s)))) {
        group = undefined;
        out.push({ subs: shared, line, more: [], common: true, shallow: true });
        continue;
      }
      const at = words.indexOf("<sub>");
      group = at >= 2 ? words.slice(0, at).join(" ") : undefined;
      if (group) out.push({ subs: [words.slice(2, at).join(" ")], line, more: [], common: true });
      else pieces(line, `dpek ${cmd}`);
      continue;
    }
    const first = wordsOf(line.trim().split(/\s+/)[0]);
    if (group && /^ {1,3}\S/.test(line) && first && (group.split(" ").length > 2 || first.every((x) => subs.includes(x)))) {
      // "start   --project P": the column after the name is no explanation
      pieces(line.trim().replace(/^([a-z][a-z0-9|-]*(?: [a-z][a-z0-9|-]*)?) {2,}(?=--|\[)/, "$1 "), group);
      continue;
    }
    const last = out[out.length - 1];
    if (!last) continue;
    if (line.trim().startsWith("[")) last.line += `\n${line.trimEnd()}`;
    else last.more.push(line.trimEnd());
  }
  return out;
}

/** The rows of one command, or undefined when it has no usage here (fabric). */
export async function rowsOf(cmd: string): Promise<Row[] | undefined> {
  const load = USAGES[cmd];
  return load ? rowsFrom(cmd, await load(), SUBS[cmd] ?? []) : undefined;
}

/**
 * The rows of `dpek <cmd> <sub>` (only `<sub> <sub2>` when that names some of them), then the "<sub>" lines whose flags it
 * takes too. No row of its own: the sub has no line in the usage text.
 */
export function rowsFor(rows: Row[], sub: string, sub2?: string): Row[] {
  const own = rows.filter((r) => !r.common && r.subs.includes(sub));
  const deeper = sub2 ? own.filter((r) => actionsOf(r)?.includes(sub2)) : [];
  return [...(deeper.length ? deeper : own), ...rows.filter((r) => r.common && (r.subs[0] === "" || r.subs.includes(sub)) && !(deeper.length && r.shallow))];
}

/** The words after `dpek <cmd> <sub>` in a row's usage, not in its explanation ("dpek browse projects   every project"). */
export const actionsOf = (r: { line: string }): string[] | undefined => wordsOf(r.line.replace(/(?<=\S) {3,}\S.*$/gm, "").split(/\s+/)[3]);

/** The words that may follow `dpek <cmd> <sub>`: "change push", "branches link", "update start". */
export const deeperOf = (rows: Row[]): string[] => [...new Set(rows.filter((r) => !r.common).flatMap((r) => actionsOf(r) ?? []))];

/** Every --option the rows name, in their usage or their explanation. */
export const optionsOf = (rows: Row[]): Set<string> => new Set(rows.flatMap((r) => [r.line, ...r.more].join(" ").match(/--[a-z][a-z0-9-]*/g) ?? []));

/** Per command its subcommands and the options of each ("": of the command as a whole), for the check of the texts (tools/lintSkills.ts). */
export async function optionTable(): Promise<{ subs: Record<string, string[]>; options: Record<string, Record<string, Set<string>>> }> {
  const options: Record<string, Record<string, Set<string>>> = {};
  for (const cmd of Object.keys(USAGES)) {
    const rows = (await rowsOf(cmd))!;
    options[cmd] = { "": optionsOf(rows) };
    for (const sub of SUBS[cmd] ?? []) options[cmd][sub] = optionsOf(rowsFor(rows, sub));
  }
  return { subs: SUBS, options };
}
