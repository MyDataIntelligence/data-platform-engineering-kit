// The fixed live smoke test before a release (AGENTS.md, "Branches and releases"; docs/live-smoke.md): the built CLI of this
// checkout (cli/dist/cli.js) against a test organisation of Azure DevOps, as a developer uses it, from the sign-in to a pull
// request whose description is too long for Azure DevOps. Unit tests answer for the code; this run answers for the CLI against
// the real service, whose answers they only imitate.
// - Every home of the CLI is a folder of a temp folder: the developer's sign-in cache, settings, skills and clones never change
//   the run, and the run never changes them. The organisation and the project come from the command line: the repository
//   names no team.
// - Every object it makes carries the run prefix (live-smoke-<random>) and is recorded the moment it is made. The cleanup in
//   `finally` removes those and nothing else, and says what it did. Exit 0 only when every scenario passed and the cleanup is
//   complete. A Ctrl+C (or SIGTERM, SIGHUP) skips the scenarios that are left and goes to the cleanup; a second one stops at
//   once and says the run prefix to look for. The CLI calls are asynchronous for this: a synchronous call would hold the
//   signal until the whole run had ended.
// - --report-status: the commit status "live-smoke" for the commit it tested (git rev-parse HEAD), which the release workflow
//   needs before it publishes latest (scripts/live-smoke-status.mjs).
// usage: node cli/scripts/live-smoke.mjs <organisation> <project> [--repo <name>] [--keep] [--report-status]
// This module runs nothing on import: live-smoke.mjs is the entry, the tests import this file.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { STATUS_CONTEXT } from "./live-smoke-status.mjs";

const cliDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const checkout = join(cliDir, "..");

export const USAGE = "usage: node cli/scripts/live-smoke.mjs <organisation> <project> [--repo <name>] [--keep] [--report-status]";
// one CLI call may push, clone or wait for Azure DevOps; a call that hangs longer is stopped, so the cleanup still runs (a
// Ctrl+C stops it sooner)
const CALL_MS = 5 * 60_000;
const DESCRIPTION_MAX = 140;
// the subcommands whose --help is read: the ones a release changes most
const HELP = [["pr", "create"], ["pr", "update"], ["story", "start"], ["commit"], ["status"], ["repo", "branch"]];
// the agents the CLI recognises by these variables (src/lib/trace.ts agentOf): the run is the same wherever it is started
const AGENT_MARKERS = ["OPENCODE", "OPENCODE_SESSION_ID", "OPENCODE_CLIENT", "CODEX_SESSION_ID", "CODEX_SANDBOX", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "COPILOT_AGENT", "GITHUB_COPILOT_CLI"];
// the overflow comment of a pull request description, in either language (src/lib/templates.ts overflowTitle)
const OVERFLOW_HEADS = ["**Full description**", "**Volledige beschrijving**"];
const LONG_LINES = 50;

/**
 * @typedef {{ status: number, stdout: string, stderr: string }} Result
 * @typedef {{ org: string, project: string, repo: string, keep: boolean, reportStatus: boolean }} Options
 * @typedef {{
 *   cli?: (args: string[], cwd: string) => Result | Promise<Result>,
 *   git: (args: string[], cwd: string) => Result,
 *   gh: (args: string[]) => Result,
 *   build: () => Result,
 *   out: (line: string) => void,
 *   err: (line: string) => void,
 *   rand: () => string,
 *   onInterrupt?: (handler: () => void) => () => void,
 *   exit?: (code: number) => void,
 * }} Deps
 */

/**
 * @param {string[]} argv
 * @returns {Options}
 */
export function parseSmokeArgs(argv) {
  const named = [];
  let repo;
  let keep = false;
  let reportStatus = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--repo") {
      repo = argv[++i];
      if (!repo || repo.startsWith("--")) throw new Error(`--repo needs a repository name; ${USAGE}`);
    } else if (a === "--keep") keep = true;
    else if (a === "--report-status") reportStatus = true;
    else if (a.startsWith("--")) throw new Error(`unknown option ${a}; ${USAGE}`);
    else named.push(a);
  }
  if (named.length !== 2) throw new Error(`the organisation and the project to test against are needed, and nothing else (no team is named in the repository); ${USAGE}`);
  return { org: named[0], project: named[1], repo: repo ?? named[1], keep, reportStatus };
}

/**
 * The environment of every CLI call: each home the CLI reads or writes is a folder under `home`, the agent markers and the
 * dpek settings of the shell are left out (the CLI's defaults run), the sign-in stays (az through the user's profile, or a PAT).
 * @param {NodeJS.ProcessEnv} base
 * @param {string} home
 * @param {string} org
 * @returns {Record<string, string | undefined>}
 */
export function isolatedEnv(base, home, org) {
  const env = { ...base };
  for (const k of Object.keys(env)) {
    const name = k.toUpperCase();
    if (AGENT_MARKERS.includes(name) || (name.startsWith("DPEK_") && name !== "DPEK_ADO_PAT")) delete env[k];
  }
  const at = (...p) => join(home, ...p);
  return {
    ...env,
    DPEK_HOME: at("dpek"),
    DPEK_CONFIG_HOME: at("config", "dpek"),
    XDG_CONFIG_HOME: at("config"),
    XDG_DATA_HOME: at("data"),
    XDG_STATE_HOME: at("state"),
    XDG_CACHE_HOME: at("cache"),
    OPENCODE_CONFIG_DIR: at("config", "opencode"),
    CODEX_HOME: at("codex"),
    COPILOT_HOME: at("copilot"),
    CLAUDE_CONFIG_DIR: at("claude"),
    DPEK_LEARN_HOME: at("learn"),
    // a folder that does not exist: the CLI looks in none of the usual places for clones (src/lib/machineFolders.ts)
    DPEK_COMMON_ROOTS: at("no-clones-here"),
    DPEK_ADO_ORG: org,
    // the commit of the run has its own author, also on a PC without a git identity
    GIT_AUTHOR_NAME: "dpek live smoke",
    GIT_AUTHOR_EMAIL: "live-smoke@example.invalid",
    GIT_COMMITTER_NAME: "dpek live smoke",
    GIT_COMMITTER_EMAIL: "live-smoke@example.invalid",
  };
}

/** The JSON answer of a CLI call: the whole output, else its first line that is JSON (notes can follow it). */
export function jsonOf(text) {
  const t = String(text ?? "").trim();
  try {
    return JSON.parse(t);
  } catch {
    for (const line of t.split(/\r?\n/)) {
      const l = line.trim();
      if (!l.startsWith("{") && !l.startsWith("[")) continue;
      try {
        return JSON.parse(l);
      } catch {
        /* the next line */
      }
    }
  }
  return undefined;
}

/** owner and repository of a GitHub remote URL (https or ssh); undefined for any other host. */
export function githubRepoOf(url) {
  const m = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(String(url ?? "").trim());
  return m ? { owner: m[1], repo: m[2] } : undefined;
}

const firstLine = (s) => String(s ?? "").trim().split(/\r?\n/)[0] ?? "";
const said = (r) => firstLine(r.stderr) || firstLine(r.stdout) || "no output";
// a list line as Azure DevOps gives it back ("- [ ] text", "* text", "1. text") is compared by its text
const clean = (line) => line.trim().replace(/^([-*+]|\d+[.)])\s+/, "").replace(/^\[[ xX]\]\s+/, "").replace(/\s+/g, " ");
const inside = (parent, child) => {
  const r = relative(parent, resolve(child));
  return r !== "" && r !== ".." && !r.startsWith(`..${sep}`) && !isAbsolute(r);
};

class Failed extends Error {}
const fail = (line) => {
  throw new Failed(line);
};

/** The story the run creates: Dutch headings, which must land in the sections of the template, and criteria to read back. */
function storyOf(prefix) {
  const criteria = [`Het bestand live-smoke/${prefix}.md staat op de branch.`, `De tekst van het bestand noemt ${prefix}.`, "De pull request bevat één wijziging."];
  const description = `Synthetische rooktest ${prefix}: één bestand komt erbij en gaat met de branch weer weg.`;
  const text = [
    "## Beschrijving",
    description,
    "",
    "## Acceptatiecriteria",
    ...criteria.map((c) => `- ${c}`),
    "",
    "## Technische notities",
    "Gemaakt en weer opgeruimd door cli/scripts/live-smoke.mjs.",
    "",
    "## Buiten scope",
    "Alles buiten de map live-smoke.",
    "",
  ].join("\n");
  return { text, criteria, description };
}

/** A text over the 4000 characters of a pull request description: every line must come back in the description or the comment. */
const longText = (prefix, round) =>
  `${Array.from({ length: LONG_LINES }, (_, i) => `- ${prefix} regel ${round}-${String(i + 1).padStart(3, "0")}: deze regel staat na het inkorten in de beschrijving of in de PR-comment, en nergens anders.`).join("\n")}\n`;

/**
 * Runs the scenarios and the cleanup. Returns the exit code: 0 every scenario passed and the cleanup is complete, 1 otherwise,
 * 2 a wrong call (nothing ran).
 * @param {string[]} argv
 * @param {Deps} deps
 * @returns {Promise<number>}
 */
export async function main(argv, deps = realDeps()) {
  let o;
  try {
    o = parseSmokeArgs(argv);
  } catch (e) {
    deps.err(e.message);
    return 2;
  }
  const head = deps.git(["rev-parse", "HEAD"], checkout);
  const sha = head.status === 0 ? head.stdout.trim() : "";
  const version = JSON.parse(readFileSync(join(cliDir, "package.json"), "utf8")).version;
  let github;
  if (o.reportStatus) {
    // the status names one commit: the run must test exactly that commit's CLI
    github = githubRepoOf(deps.git(["remote", "get-url", "origin"], checkout).stdout);
    if (!github) return refuse(deps, "--report-status needs a GitHub origin in this checkout (git remote get-url origin): the status is posted there");
    if (!sha) return refuse(deps, `--report-status needs the commit of this checkout, and git rev-parse HEAD failed: ${said(head)}`);
    // untracked files too: the build copies whole folders (scripts/copy-pack.mjs), so a new file there would be in the build
    const changes = deps.git(["status", "--porcelain"], checkout);
    if (changes.status !== 0 || changes.stdout.trim())
      return refuse(deps, `--report-status needs a checkout without changes or untracked files: the status would name commit ${sha.slice(0, 8)} while the run tests other files (${firstLine(changes.stdout) || said(changes)}); commit, stash or remove them first`);
    // before the run, not after it: gh present and signed in, the commit pushed, the right to post a status. A run that
    // creates and cleans up everything and only then cannot post would have to be done again
    const repo = `${github.owner}/${github.repo}`;
    const seen = deps.gh(["api", `repos/${repo}/commits/${sha}`, "--jq", ".sha"]);
    if (seen.status !== 0 || seen.stdout.trim() !== sha)
      return refuse(deps, `--report-status needs gh signed in with access to ${repo} and commit ${sha.slice(0, 8)} pushed there; gh api repos/${repo}/commits/${sha} said: ${said(seen)}; nothing was run`);
    const built = deps.build();
    if (built.status !== 0) return refuse(deps, `the build of this checkout failed, nothing was run: ${said(built)}`);
    // pending until the run ends: it proves the right to post, and a run that crashes leaves pending, which the gate refuses
    const pending = postStatus(deps, repo, sha, "pending", `dpek ${version}: running`);
    if (pending.status !== 0) return refuse(deps, `the status ${STATUS_CONTEXT} could not be posted on ${sha.slice(0, 8)} of ${repo} (${said(pending)}): gh needs the right to post commit statuses there; nothing was run`);
  }
  const prefix = `live-smoke-${deps.rand()}`;
  const tmp = realpathSync.native(mkdtempSync(join(tmpdir(), "dpek-live-smoke-")));
  const runner = deps.cli ? undefined : cliRunner(isolatedEnv(process.env, join(tmp, "home"), o.org));
  const cli = deps.cli ?? runner.run;
  deps.out(`live smoke: dpek ${version} of commit ${sha ? sha.slice(0, 8) : "(unknown)"} against ${o.org}/${o.project}/${o.repo}, run prefix ${prefix}, temp folder ${tmp}`);

  const results = [];
  /**
   * What this run made, recorded the moment it was made: the cleanup removes these and nothing else. workItemTitle: the
   * title story create was asked for, recorded before the call, so a work item whose answer was lost is still looked for.
   */
  const made = { workItems: [], workItemTitle: undefined, branches: [], prs: [] };
  const s = { clone: undefined, story: undefined, branch: undefined, committed: false, pr: undefined, heading: undefined };
  let stop;
  // a Ctrl+C: the scenarios that are left are not run, the cleanup is; one during the cleanup, or a second one, stops at once
  let interrupted = false;
  let cleaning = false;
  const unlisten = deps.onInterrupt?.(() => {
    if (!interrupted && !cleaning) {
      interrupted = true;
      deps.err(`interrupted: the scenarios that are left are not run, the cleanup runs now; interrupt again to stop at once`);
      // the call that runs now ends (in a console its process got the Ctrl+C as well)
      runner?.stop();
      return;
    }
    runner?.stop();
    let folder = `the temp folder ${tmp} is kept`;
    if (!o.keep) {
      try {
        rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
        folder = "the temp folder is removed";
      } catch (e) {
        folder = `the temp folder could not be removed (${e.code ?? e.message}): ${tmp}, it holds the CLI's sign-in cache`;
      }
    }
    deps.err(`stopped${cleaning ? " during the cleanup" : ""}: what this run made may still be there; look for '${prefix}' in ${o.org}/${o.project}; ${folder}`);
    (deps.exit ?? process.exit)(130);
  });
  const call = async (args, cwd = s.clone) => {
    const r = await cli(args, cwd);
    return { ...r, data: jsonOf(r.stdout) };
  };
  const answer = (r, what) => {
    if (r.status !== 0 || r.data === undefined) fail(`dpek ${what} failed (exit ${r.status}): ${said(r)}`);
    return r.data;
  };
  const needs = { clone: "clone", story: "work item", branch: "story branch", committed: "pushed commit", pr: "pull request" };
  const step = async (name, need, fn, offline = false) => {
    const why = (interrupted && "not run: interrupted") || (!offline && stop) || (need && !s[need] ? `not run: it needs the ${needs[need]}, which an earlier scenario did not make` : undefined);
    let ok = false;
    let detail = why;
    if (!why) {
      try {
        detail = await fn();
        ok = true;
      } catch (e) {
        detail = e instanceof Failed ? e.message : `${e?.message ?? e}`;
        if (interrupted) detail = `interrupted (${detail})`;
      }
    }
    results.push({ name, ok });
    deps.out(`${ok ? "PASS" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
  };

  let complete = false;
  try {
    await step("doctor", undefined, async () => {
      // a repository whose origin names the organisation, without a clone: doctor asks the organisation whether it accepts the sign-in
      const probe = join(tmp, "probe");
      mkdirSync(probe);
      for (const args of [["init", "-q"], ["remote", "add", "origin", adoUrl(o)]]) {
        const g = deps.git(args, probe);
        if (g.status !== 0) fail(`git ${args.join(" ")} failed: ${said(g)}`);
      }
      const r = await call(["doctor", "--json"], probe);
      const auth = (r.data?.checks ?? []).find((c) => c.name === "auth");
      if (!auth || auth.status !== "OK" || !String(auth.detail).includes(`${o.org} accepts it`)) {
        stop = `not run: ${o.org} does not accept the sign-in (see doctor)`;
        fail(auth ? `auth: ${auth.detail}${auth.fix ? `; ${auth.fix}` : ""}` : `no auth line from doctor (exit ${r.status}): ${said(r)}`);
      }
      return `auth: ${auth.detail}`;
    });

    await step("repos clone", undefined, async () => {
      const root = join(tmp, "repos");
      const got = answer(await call(["repos", "clone", "--repos", `${o.project}/${o.repo}`, "--org", o.org, "--root", root, "--json"], tmp), "repos clone");
      const r = Array.isArray(got) ? got[0] : undefined;
      if (!r) fail(`no clone in the answer: ${JSON.stringify(got).slice(0, 200)}`);
      // never the user's own clone: the run commits, checks out and pushes there
      if (r.status === "failed") fail(`the clone failed: ${r.error ?? "no reason given"}`);
      if (r.status !== "cloned") fail(`${r.status} (${r.path}): the smoke test works only in a clone of its own, in its temp folder`);
      if (!inside(root, r.path)) fail(`cloned to ${r.path}, outside its temp folder`);
      s.clone = r.path;
      return `${o.project}/${o.repo} cloned into the temp folder`;
    });

    const story = storyOf(prefix);
    await step("story create", "clone", async () => {
      const file = join(tmp, "story.md");
      writeFileSync(file, story.text, "utf8");
      made.workItemTitle = `${prefix} rooktest`;
      const r = await call(["story", "create", "--title", made.workItemTitle, "--body-file", file, "--json"]);
      const id = Number(r.data?.id);
      if (Number.isInteger(id) && id > 0) {
        made.workItems.push(id);
        s.story = id;
      }
      const d = answer(r, "story create");
      if (!s.story) fail(`no work item id in the answer: ${firstLine(r.stdout)}`);
      if (d.emptySections?.length) fail(`work item ${id}: sections left empty: ${d.emptySections.join(", ")} (the Dutch headings did not fill them)`);
      const shown = answer(await call(["story", "show", "--id", String(id), "--json"]), "story show");
      const sections = shown.sections ?? [];
      const lines = (x) => String(x?.body ?? "").split("\n").map(clean).filter(Boolean);
      if (!sections.some((x) => lines(x).includes(clean(story.description)))) fail(`work item ${id}: the description does not come back as written`);
      const crit = sections.find((x) => /criteri/i.test(x.heading));
      if (!crit) fail(`work item ${id} has no criteria section; its sections: ${sections.map((x) => x.heading).join(", ")}`);
      const back = lines(crit);
      const lost = story.criteria.filter((c) => !back.includes(clean(c)));
      if (lost.length) fail(`work item ${id}: ${lost.length} criteria not read back as written, first: "${lost[0]}"; read: ${back.join(" | ")}`);
      return `work item ${id}, every section filled, ${story.criteria.length} criteria read back as written`;
    });

    await step("story start --branch", "story", async () => {
      const branch = `feature/${s.story}-${prefix}`;
      // recorded before the call: the push happens inside it; the cleanup deletes it only when origin has it
      made.branches.push(branch);
      const started = await call(["story", "start", "--id", String(s.story), "--branch", branch, "--json"]);
      // the branch it says it made when that is another one (the regression this scenario is for: --branch ignored, a name from
      // the team pattern and the title pushed instead); the run prefix is in the title, so the cleanup may delete it
      const other = started.data?.repos?.[0]?.branch;
      if (typeof other === "string" && other.includes(prefix) && !made.branches.includes(other)) made.branches.push(other);
      const d = answer(started, "story start");
      const r = d.repos?.[0];
      if (r?.branch !== branch) fail(`the branch is '${r?.branch}', not '${branch}'`);
      if (r.checkedOut === false) fail(`'${branch}' is not checked out in the clone`);
      s.branch = branch;
      return `'${branch}' ${r.created ? "created" : "reused"}${r.pushed ? " and pushed" : ""}, checked out`;
    });

    await step("commit --push", "branch", async () => {
      const change = `live-smoke/${prefix}.md`;
      mkdirSync(join(s.clone, "live-smoke"), { recursive: true });
      writeFileSync(join(s.clone, change), `# ${prefix}\n\nGemaakt door de live smoke test; de cleanup verwijdert de branch weer.\n`, "utf8");
      // a new .env and a text written for a dpek command: neither belongs in the commit
      writeFileSync(join(s.clone, ".env"), `LIVE_SMOKE=${prefix}\n`, "utf8");
      writeFileSync(join(s.clone, "pr.md"), `Kladtekst van ${prefix}: hoort niet in de commit.\n`, "utf8");
      const d = answer(await call(["commit", "--type", "feat", "--subject", `${prefix} rooktestbestand`, "--push", "--json"]), "commit --push");
      const paths = d.paths ?? [];
      if (paths.length !== 1 || paths[0] !== change) fail(`committed ${paths.join(", ") || "nothing"}, not only ${change}`);
      if (!d.pushed) fail(`${change} committed, but not pushed`);
      const left = [...(d.leftOut?.secrets ?? []), ...(d.leftOut?.prose ?? [])];
      const unnamed = [".env", "pr.md"].filter((f) => !left.includes(f));
      if (unnamed.length) fail(`not named as left out: ${unnamed.join(", ")}`);
      s.committed = true;
      return `only ${change} committed and pushed; .env and pr.md named as left out`;
    });

    await step("pr create", "committed", async () => {
      const r = await call(["pr", "create", "--summary-text", `${prefix}: voegt één rooktestbestand toe.`, "--json"]);
      const id = Number(r.data?.id);
      if (Number.isInteger(id) && id > 0) {
        made.prs.push(id);
        s.pr = id;
      }
      const d = answer(r, "pr create");
      if (!s.pr) fail(`no pull request id in the answer: ${firstLine(r.stdout)}`);
      if (d.action !== "created") fail(`PR !${id}: the answer says '${d.action}', not 'created'`);
      const m = /criteria (\d+)\/(\d+) proven/.exec(d.summary ?? "");
      if (!m) fail(`PR !${id}: no criteria count in the answer (${d.summary})`);
      if (Number(m[2]) !== story.criteria.length) fail(`PR !${id}: criteria ${m[1]}/${m[2]}, the story has ${story.criteria.length}`);
      return `PR !${id} to ${d.target}, criteria ${m[1]}/${m[2]}`;
    });

    await step("pr show", "pr", async () => {
      const d = answer(await call(["pr", "show", String(s.pr), "--json"]), "pr show");
      if (d.id !== s.pr || d.source !== made.branches[0] || d.status !== "active") fail(`read !${d.id} from '${d.source}' (${d.status}), not the active PR !${s.pr} from '${made.branches[0]}'`);
      return `PR !${s.pr} from '${d.source}' to '${d.target}', active`;
    });

    await step("pr checks", "pr", async () => {
      const d = answer(await call(["pr", "checks", "--json"]), "pr checks");
      if (d.pr !== s.pr) fail(`without --pr it found ${d.pr ? `PR !${d.pr}` : "no pull request"}, not !${s.pr}`);
      return `PR !${s.pr} found from the branch: ${(d.policies ?? []).length} policies, ${d.canComplete ? "nothing blocks it" : `${(d.blockers ?? []).length} blocker(s)`}`;
    });

    const longUpdate = (round) => async () => {
      const text = longText(prefix, round);
      const file = join(tmp, `long-${round}.md`);
      writeFileSync(file, text, "utf8");
      if (!s.heading) {
        // the first section an author writes (not the criteria or the tests dpek fills)
        const d = answer(await call(["review", "show", "--pr", String(s.pr), "--no-diff", "--json"]), "review show");
        // the "## " headings line by line: one regular expression over the whole description backtracks on a long line
        const heads = String(d.description ?? "").split("\n").filter((l) => /^##\s/.test(l)).map((l) => l.slice(2).trim()).filter(Boolean);
        s.heading = heads.find((h) => !/criteri|test/i.test(h)) ?? heads[0];
        if (!s.heading) fail(`PR !${s.pr} has no section to write in: ${firstLine(d.description) || "an empty description"}`);
      }
      const u = answer(await call(["pr", "update", "--pr", String(s.pr), "--section", s.heading, "--replace-file", file, "--json"]), "pr update");
      if (!(u.changed ?? []).some((c) => /over 4000 characters/.test(c))) fail(`a text of ${text.length} characters, and the answer does not say the rest went to a PR comment: ${(u.changed ?? []).join("; ")}`);
      const back = answer(await call(["review", "show", "--pr", String(s.pr), "--no-diff", "--json"]), "review show");
      const description = String(back.description ?? "");
      if (description.length > 4000) fail(`the description has ${description.length} characters, more than Azure DevOps holds`);
      const comments = (back.threads ?? []).map((t) => String(t.comments?.[0]?.text ?? "")).filter((t) => OVERFLOW_HEADS.some((h) => t.startsWith(h)));
      if (comments.length !== 1) fail(`${comments.length} overflow comments on PR !${s.pr}, one expected (a second text replaces the first)`);
      const have = new Set([...description.split("\n"), ...comments[0].split("\n")].map((l) => l.trim()));
      const lines = text.split("\n").filter((l) => l.trim());
      const lost = lines.filter((l) => !have.has(l.trim()));
      if (lost.length) fail(`${lost.length} of ${lines.length} lines not found back in the description or the overflow comment, first: "${lost[0]}"`);
      return `section '${s.heading}': ${lines.length} lines (${text.length} characters), each in the description (${description.length} characters) or the one overflow comment`;
    };
    await step("pr update (long text 1)", "pr", longUpdate(1));
    await step("pr update (long text 2)", "pr", longUpdate(2));

    await step("status --json", "pr", async () => {
      const d = answer(await call(["status", "--json"]), "status");
      if (d.signedIn !== true) fail(`signedIn is ${d.signedIn}${d.warnings?.length ? `: ${d.warnings.join("; ")}` : ""}`);
      if (d.pr?.id !== s.pr) fail(`the pull request is ${d.pr ? `!${d.pr.id}` : "not found"}, not !${s.pr}`);
      return `signed in, PR !${s.pr} found on '${d.branch}'`;
    });

    await step(
      "--help",
      undefined,
      async () => {
        const bad = [];
        for (const args of HELP) {
          const r = await cli([...args, "--help"], tmp);
          if (r.status !== 0 || !r.stdout.startsWith(`dpek ${args.join(" ")}`)) bad.push(`${args.join(" ")} (exit ${r.status}: ${said(r)})`);
        }
        if (bad.length) fail(`no usage from: ${bad.join("; ")}`);
        return HELP.map((a) => a.join(" ")).join(", ");
      },
      true,
    );
  } finally {
    cleaning = true;
    try {
      complete = await cleanUp(made, prefix, s.clone, (args) => call(args, s.clone), deps.out);
    } catch (e) {
      // the temp folder (with the CLI's sign-in cache) and the result line still follow
      deps.out(`cleanup: FAIL the cleanup stopped (${e?.message ?? e}); look for '${prefix}' in the organisation`);
    }
    if (o.keep) deps.out(`cleanup: temp folder kept: ${tmp} (it holds the CLI's sign-in cache: remove it when done)`);
    else {
      try {
        rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
        deps.out("cleanup: temp folder removed");
      } catch (e) {
        // on this PC only, not in the organisation: said, it does not fail the run
        deps.out(`cleanup: the temp folder could not be removed (${e.code ?? e.message}): ${tmp}`);
      }
    }
    unlisten?.();
  }

  const passed = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok).map((r) => r.name);
  const summary = `${passed}/${results.length} scenarios passed${failed.length ? ` (failed: ${failed.join(", ")})` : ""}, cleanup ${complete ? "complete" : "INCOMPLETE"}`;
  deps.out(`result: ${summary}`);
  const good = !failed.length && complete;
  if (!o.reportStatus) return good ? 0 : 1;
  const state = good ? "success" : "failure";
  const posted = postStatus(deps, `${github.owner}/${github.repo}`, sha, state, `dpek ${version}: ${summary}`);
  if (posted.status !== 0) {
    deps.err(`the status ${STATUS_CONTEXT} ${state} could not be posted on ${sha.slice(0, 8)} of ${github.owner}/${github.repo}: ${said(posted)}; it stays pending, so the release gate stays closed`);
    return 1;
  }
  deps.out(`status ${STATUS_CONTEXT} ${state} posted on ${sha.slice(0, 8)} of ${github.owner}/${github.repo}`);
  return good ? 0 : 1;
}

function refuse(deps, line) {
  deps.err(line);
  return 2;
}

/** The commit status live-smoke through gh api; GitHub refuses a description over 140 characters. */
const postStatus = (deps, repo, sha, state, description) =>
  deps.gh(["api", "--method", "POST", `repos/${repo}/statuses/${sha}`, "-f", `state=${state}`, "-f", `context=${STATUS_CONTEXT}`, "-f", `description=${description.length > DESCRIPTION_MAX ? `${description.slice(0, DESCRIPTION_MAX - 1)}…` : description}`]);

const adoUrl = (o) => `https://dev.azure.com/${encodeURIComponent(o.org)}/${encodeURIComponent(o.project)}/_git/${encodeURIComponent(o.repo)}`;

/**
 * Removes what the run made, matched by what was recorded AND the run prefix: a pull request from a branch of this run (found
 * by that branch when its answer was lost), the branch when origin has it, a work item whose title has the prefix (found by
 * its title when story create gave no id). Anything else is said and left alone. The pull request first: its branch goes after
 * it is closed. Each line is said as it happens; one part that throws does not stop the next.
 * @returns {Promise<boolean>} whether the cleanup is complete
 */
async function cleanUp(made, prefix, clone, call, say) {
  let complete = true;
  const done = (l) => say(`cleanup: ${l}`);
  const bad = (l) => {
    complete = false;
    say(`cleanup: FAIL ${l}`);
  };
  const part = async (what, fn) => {
    try {
      await fn();
    } catch (e) {
      bad(`${what} stopped (${e?.message ?? e}); look for '${prefix}' in the organisation`);
    }
  };
  if (!made.workItems.length && !made.workItemTitle && !made.branches.length && !made.prs.length) {
    done("nothing was made in the organisation");
    return complete;
  }
  if (!clone) {
    bad(`no clone to run the cleanup from; look for '${prefix}' in the organisation`);
    return complete;
  }
  const ours = (branch) => made.branches.includes(branch) && String(branch).includes(prefix);
  await part("the pull requests", async () => {
    const prs = [...made.prs];
    if (!prs.length) {
      for (const b of made.branches) {
        const r = await call(["pr", "list", "--branch", b, "--status", "active", "--json"]);
        if (r.status !== 0 || !Array.isArray(r.data)) bad(`the pull requests from ${b} could not be listed (${said(r)}); look for '${prefix}'`);
        else for (const p of r.data) if (p.source === b && !prs.includes(p.id)) prs.push(p.id);
      }
    }
    for (const id of prs) {
      const r = await call(["pr", "show", String(id), "--json"]);
      if (r.status !== 0 || !r.data) {
        bad(`PR !${id} could not be read (${said(r)}): not abandoned`);
        continue;
      }
      if (!ours(r.data.source)) {
        bad(`PR !${id} is from '${r.data.source}', not from a branch of this run: not touched`);
        continue;
      }
      if (r.data.status === "abandoned") {
        done(`PR !${id} was abandoned already`);
        continue;
      }
      if (r.data.status !== "active") {
        bad(`PR !${id} is ${r.data.status}: only an active pull request is abandoned`);
        continue;
      }
      const a = await call(["pr", "abandon", "--pr", String(id), "--json"]);
      if (a.status === 0 && a.data?.status === "abandoned") done(`PR !${id} abandoned`);
      else bad(`PR !${id} not abandoned: ${said(a)}`);
    }
  });
  await part("the branches", async () => {
    for (const b of made.branches) {
      if (!ours(b)) {
        bad(`branch ${b} has no run prefix: not touched`);
        continue;
      }
      const l = await call(["repo", "branch", "list", "--filter", b, "--json"]);
      if (l.status !== 0 || !Array.isArray(l.data)) {
        bad(`the branches of origin could not be read (${said(l)}): ${b} not deleted`);
        continue;
      }
      if (!l.data.some((x) => x.name === b)) {
        done(`branch ${b} is not on origin: nothing to delete`);
        continue;
      }
      const d = await call(["repo", "branch", "delete", "--name", b, "--yes", "--json"]);
      if (d.status === 0 && d.data?.deleted === true) done(`branch ${b} deleted`);
      else bad(`branch ${b} not deleted: ${said(d)}`);
    }
  });
  await part("the work items", async () => {
    const ids = [...made.workItems];
    if (made.workItemTitle && !ids.length) {
      // story create gave no id, so its answer may be lost while the item was made: looked for by its title (the run prefix)
      const f = await call(["story", "search", prefix, "--json"]);
      const stories = f.status === 0 && !f.data?.notRead && Array.isArray(f.data?.stories) ? f.data.stories : undefined;
      if (!stories) bad(`story create gave no id and the work items could not be searched (${f.data?.notRead ?? said(f)}): a work item '${made.workItemTitle}' may exist; look for '${prefix}'`);
      else {
        for (const x of stories) if (x?.title === made.workItemTitle && Number.isInteger(x.id)) ids.push(x.id);
        if (!ids.length) done(`story create gave no id, and no work item is titled '${made.workItemTitle}': nothing to delete`);
      }
    }
    for (const id of ids) {
      const g = await call(["workitem", "get", "--id", String(id), "--json"]);
      if (g.status !== 0 || !g.data) {
        bad(`work item ${id} could not be read (${said(g)}): not deleted`);
        continue;
      }
      if (!String(g.data.title ?? "").includes(prefix)) {
        bad(`work item ${id} has the title '${g.data.title}', without the run prefix ${prefix}: not touched`);
        continue;
      }
      const d = await call(["workitem", "delete", "--id", String(id), "--override", "--yes", "--json"]);
      if (d.status === 0 && d.data?.deleted === true) done(`work item ${id} deleted (to the recycle bin)`);
      else bad(`work item ${id} not deleted: ${said(d)}`);
    }
  });
  return complete;
}

/**
 * The built CLI of this checkout, one process per call, with the isolated environment. Asynchronous, so a Ctrl+C reaches the
 * run while a call waits; stop() ends the calls that run. A call that runs longer than `ms` is stopped.
 */
export function cliRunner(env, cliPath = join(cliDir, "dist", "cli.js"), ms = CALL_MS) {
  /** each call that runs, and how to end it with a reason */
  const running = new Set();
  const run = (args, cwd) =>
    new Promise((done) => {
      // stdin empty, as with spawnSync: nothing waits for an answer from the keyboard
      const child = spawn(process.execPath, [cliPath, ...args], { cwd, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
      let stdout = "";
      let stderr = "";
      let stopped = "";
      const kill = (why) => {
        stopped = `${why}\n`;
        child.kill();
      };
      running.add(kill);
      child.stdout.setEncoding("utf8").on("data", (d) => (stdout += d));
      child.stderr.setEncoding("utf8").on("data", (d) => (stderr += d));
      const timer = setTimeout(() => kill(`stopped after ${ms / 1000} seconds`), ms);
      let ended = false;
      const end = (status, error) => {
        if (ended) return;
        ended = true;
        clearTimeout(timer);
        running.delete(kill);
        done({ status: status ?? 1, stdout, stderr: `${error ? `${error.message}\n` : ""}${stopped}${stderr}` });
      };
      child.on("error", (e) => end(1, e));
      child.on("close", (code) => end(code));
    });
  return {
    run,
    stop: () => {
      for (const kill of running) kill("stopped: interrupted");
    },
  };
}

/** A program as PATH finds it (git, gh): the developer's own, as for every other command they run. */
function program(name) {
  return (args, cwd = checkout) => {
    const r = spawnSync(name, args, { cwd, encoding: "utf8", windowsHide: true }); // NOSONAR: S4036, the developer's PATH on purpose
    return { status: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.error ? r.error.message : (r.stderr ?? "") };
  };
}

/** @returns {Deps} */
export function realDeps() {
  return {
    git: program("git"),
    gh: program("gh"),
    // dist/ of this commit, so the status names the build that ran (npm run build without the type check)
    build: () => {
      for (const script of ["bundle.mjs", "copy-pack.mjs"]) {
        const r = spawnSync(process.execPath, [join(cliDir, "scripts", script)], { cwd: cliDir, encoding: "utf8", windowsHide: true });
        if (r.status !== 0) return { status: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.error?.message ?? r.stderr ?? "" };
      }
      return { status: 0, stdout: "", stderr: "" };
    },
    out: (l) => console.log(l),
    err: (l) => console.error(l),
    rand: () => randomBytes(3).toString("hex"),
    // Ctrl+C, a closed terminal or a stopped job; Ctrl+Break on Windows
    onInterrupt: (handler) => {
      const signals = ["SIGINT", "SIGTERM", "SIGHUP", ...(process.platform === "win32" ? ["SIGBREAK"] : [])];
      for (const sig of signals) process.on(sig, handler);
      return () => {
        for (const sig of signals) process.off(sig, handler);
      };
    },
    exit: (code) => process.exit(code),
  };
}
