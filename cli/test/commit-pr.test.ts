import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main, commands } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, sh, tmp, write, type Route } from "./helpers.js";
import { linkPrsInDirs } from "../src/lib/crossRepoOps.js";
import { localRuns, recordLocalRun } from "../src/lib/localTests.js";
import { pushTestsAlreadyGreen, resumedPushTests } from "../src/lib/testChanged.js";
import { backgroundFile } from "../src/lib/testBackground.js";

// the fast path "fix it quickly and make a PR": one dpek call from a fix on the target branch to a filled pull request
const BLOCK = "Release metadata (required for feature/* -> staging)";
const STAGING = `## ${BLOCK}\n- Change type: <feature | bugfix | hotfix | config>\n- Release summary: <one sentence>\n- Required user actions: None|<...>\n`;
const PR_BASE = "/ferron-org/test-project/_apis/git/repositories/test-repo/pullrequests";
const TEAM = 'language: nl\nbranches:\n  protected: [main, staging]\nrepositories:\n  - name: test-repo\n    defaultTarget: staging\ntests:\n  command: "node rec.js pytest {tests}"\n';

function setup() {
  const { dir, bare } = makeRepo();
  sh(dir, ["config", "user.name", "Test"]);
  sh(dir, ["config", "user.email", "test@example.invalid"]);
  write(dir, ".azuredevops/pull_request_template.md", "## Samenvatting\n\n## Tests\n");
  write(dir, ".azuredevops/pull_request_template/branches/staging.md", STAGING);
  write(dir, ".agents/skills/_shared/references/team.yaml", TEAM);
  write(dir, "rec.js", "require('fs').appendFileSync('.git/ran-tests.txt', process.argv.slice(3).join(' ') + '\\n');\n");
  write(dir, "src/export.py", "def per_day(rows):\n    return rows\n\n\ndef total(rows):\n    return len(rows)\n");
  write(dir, "tests/test_export.py", "from src.export import per_day, total\n\n\ndef test_per_day():\n    assert per_day([]) == []\n\n\ndef test_total():\n    assert total([1]) == 1\n");
  // a pre-push hook that would run the whole suite: dpek runs the changed tests and skips only that hook
  write(dir, ".pre-commit-config.yaml", "repos:\n  - repo: local\n    hooks:\n      - id: unit-tests\n        entry: make test\n        language: system\n        pass_filenames: false\n        stages: [pre-push]\n");
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-m", "chore: base"]);
  sh(dir, ["push", "origin", "main"]);
  sh(dir, ["checkout", "-b", "staging"]);
  sh(dir, ["push", "origin", "staging"]);
  sh(dir, ["fetch", "origin"]);
  write(dir, ".git/hooks/pre-push", '#!/bin/sh\ncase ",$SKIP," in *,unit-tests,*) exit 0;; esac\necho suite >> .git/ran-hooks.txt\nexit 0\n');
  chmodSync(join(dir, ".git", "hooks", "pre-push"), 0o755);
  return { dir, bare };
}

const routes = (posted: any[], existing?: any): Route[] => [
  { match: new RegExp(PR_BASE + "\\?.*searchCriteria"), respond: () => ({ body: { value: existing ? [existing] : [] } }) },
  { match: new RegExp(PR_BASE + "/\\d+\\?"), respond: () => ({ body: existing }) },
  { method: "POST", match: new RegExp(PR_BASE + "\\?"), respond: (c) => (posted.push(c.body), { body: { pullRequestId: 43 } }) },
  { method: "PATCH", match: new RegExp(PR_BASE + "/\\d+"), respond: (c) => (posted.push({ patch: c.body }), { body: { pullRequestId: Number(/pullrequests\/(\d+)/i.exec(c.url)![1]), ...c.body } }) },
  { match: /repositories\/test-repo\?/, respond: () => ({ body: { id: "repo-1", project: { id: "proj-1" } } }) },
];

describe("dpek commit --pr: from a fix to a filled PR in one call", () => {
  it("creates a draft with the actual functional check in the team's section, without committing the body", async () => {
    const { dir, bare } = setup();
    write(dir, "src/export.py", "def per_day(rows):\n    return [r for r in rows if r]\n\n\ndef total(rows):\n    return len(rows)\n");
    const location = tmp();
    write(location, "check.md", "## Tests\n\nInput: Monday, blank, Tuesday. Result: Monday and Tuesday only.\n");
    const posted: any[] = [];
    const { ctx, errs } = ctxFor(dir, fakeFetch(routes(posted)).fn);
    const code = await main(["commit", "--pr", "--draft", "--subject", "lege regels overslaan", "--body-file", join(location, "check.md")], ctx, commands);
    expect(errs).toEqual([]);
    expect(code).toBe(0);
    const pr = posted.find((p) => p.sourceRefName);
    expect(pr.isDraft).toBe(true);
    expect(pr.description).toContain("Result: Monday and Tuesday only.");
    expect(pr.description).not.toContain("Not run yet");
    expect(sh(bare, ["show", "--format=", "--name-only", "feature/lege-regels-overslaan"])).toBe("src/export.py");
  });

  it.each(["--draft", "--anyway"])("%s preserves a failing changed-file test before commit and push", async choice => {
    const { dir, bare } = setup();
    sh(dir, ["switch", "-c", "feature/read-rows"]);
    write(dir, "rec.js", "process.exit(1);\n");
    write(dir, "src/export.py", "def per_day(rows):\n    return list(rows)\n");
    const before = [sh(dir, ["rev-parse", "HEAD"]), sh(bare, ["show-ref"])];
    const posted: any[] = [];
    const { ctx, errs } = ctxFor(dir, fakeFetch(routes(posted)).fn);
    expect(await main(["commit", "--pr", "--subject", "read rows", choice], ctx, commands), errs).toBe(1);
    expect(errs.join("\n")).toContain("tests of the changed files failed before the commit");
    expect([sh(dir, ["rev-parse", "HEAD"]), sh(bare, ["show-ref"])]).toEqual(before);
    expect(posted).toEqual([]);
  });

  it("reads the new target template when a commit hook moves the tracking ref", async () => {
    const { dir } = setup();
    sh(dir, ["switch", "-c", "next-template"]);
    write(dir, ".azuredevops/pull_request_template.md", "## Samenvatting\n\n## Tests\n\n## New release note\n");
    sh(dir, ["commit", "-am", "change target template"]);
    const next = sh(dir, ["rev-parse", "HEAD"]);
    sh(dir, ["switch", "staging"]);
    write(dir, ".git/hooks/post-commit", `#!/bin/sh\ngit update-ref refs/remotes/origin/staging ${next}\n`);
    chmodSync(join(dir, ".git/hooks/post-commit"), 0o755);
    write(dir, "src/export.py", "def per_day(rows):\n    return [r for r in rows if r]\n\n\ndef total(rows):\n    return len(rows)\n");
    const location = tmp();
    write(location, "check.md", "## Tests\n\nInput: Monday, blank, Tuesday. Result: Monday and Tuesday only.\n");
    const posted: any[] = [];
    const { ctx, errs } = ctxFor(dir, fakeFetch(routes(posted)).fn);
    expect(await main(["commit", "--pr", "--draft", "--subject", "lege regels overslaan", "--body-file", join(location, "check.md")], ctx, commands), errs).toBe(0);
    const pr = posted.find(p => p.sourceRefName);
    expect(sh(dir, ["rev-parse", "origin/staging"])).toBe(next);
    expect(pr.description).toContain("## New release note");
    expect(pr.description).toContain("Result: Monday and Tuesday only.");
  });

  it("rechecks the comparison when the remote target ref moves during PR creation", async () => {
    const { dir } = setup();
    write(dir, "src/export.py", "def per_day(rows):\n    return [r for r in rows if r]\n\n\ndef total(rows):\n    return len(rows)\n");
    const location = tmp();
    write(location, "check.md", "## Tests\n\nInput: Monday, blank, Tuesday. Result: Monday and Tuesday only.\n");
    const posted: any[] = [];
    const changed = routes(posted);
    const original = changed.find(r => r.method === "POST")!;
    const respond = original.respond;
    original.respond = (call) => {
      // A concurrent fetch could have observed this new target as soon as the PR is submitted.
      sh(dir, ["update-ref", "refs/remotes/origin/staging", sh(dir, ["rev-parse", "HEAD"])]);
      return respond(call);
    };
    const { ctx, lines, errs } = ctxFor(dir, fakeFetch(changed).fn);
    expect(await main(["commit", "--pr", "--draft", "--subject", "lege regels overslaan", "--body-file", join(location, "check.md"), "--json"], ctx, commands), errs).toBe(0);
    expect(posted.find(p => p.sourceRefName)?.description).toContain("Result: Monday and Tuesday only.");
    expect(JSON.parse(lines.at(-1)!).diff).toEqual({ files: 0, added: 0, deleted: 0, noise: [] });
  });

  it("rejects technical logs in the supplied text before creating a branch, staging, running hooks or pushing", async () => {
    const { dir, bare } = setup();
    write(dir, "pending.txt", "a pending change\n");
    const location = tmp();
    write(location, "check.md", "## Tests\n\npytest: 14 passed\n");
    const posted: any[] = [];
    const f = fakeFetch(routes(posted));
    const before = [sh(dir, ["show-ref"]), sh(bare, ["show-ref"]), sh(dir, ["status", "--porcelain"])];
    for (const tail of [["--body-file", join(location, "check.md")], ["--summary-text", "Ruff lint check"]]) {
      const { ctx } = ctxFor(dir, f.fn);
      expect(await main(["commit", "--pr", "--subject", "total per day", ...tail], ctx, commands)).toBe(4);
      expect(sh(dir, ["branch", "--show-current"])).toBe("staging");
      expect([sh(dir, ["show-ref"]), sh(bare, ["show-ref"]), sh(dir, ["status", "--porcelain"])]).toEqual(before);
    }
    expect(f.calls).toEqual([]);
  });

  it("refuses a missing, empty or in-checkout body and draft-only flags before a branch, commit or push", async () => {
    const { dir, bare } = setup();
    const temp = tmp();
    write(temp, "empty.md", "   \n");
    write(dir, "proof.md", "## Tests\nThe observed output.");
    const before = sh(dir, ["status", "--porcelain"]);
    const refs = sh(bare, ["show-ref"]);
    for (const extra of [["--pr", "--body-file", join(temp, "missing.md")], ["--pr", "--body-file", join(temp, "empty.md")],
        ["--pr", "--body-file", "proof.md"], ["--draft"], ["--body-file", "proof.md"]]) {
      const fixture = ctxFor(dir, fakeFetch([]).fn);
      expect(await main(["commit", "--subject", "nieuwe export", ...extra], fixture.ctx, commands)).toBe(1);
      expect(fixture.errs.join(" ")).toContain("--body-file");
      if (extra.includes(join(temp, "missing.md"))) expect(fixture.errs.join(" ")).toContain("Write a regular file outside the repository first");
      expect(sh(dir, ["branch", "--show-current"])).toBe("staging");
      expect(sh(dir, ["status", "--porcelain"])).toBe(before);
      expect(sh(bare, ["show-ref"])).toBe(refs);
    }
  });

  it("on staging: a feature branch, only the touched test, the suite hook skipped, the PR filled, without a release level (a feature PR to staging); one line back", async () => {
    const { dir, bare } = setup();
    write(dir, "src/export.py", "def per_day(rows):\n    return [r for r in rows if r]\n\n\ndef total(rows):\n    return len(rows)\n");
    const posted: any[] = [];
    const { ctx, lines, errs } = ctxFor(dir, fakeFetch(routes(posted)).fn);
    const code = await main(["commit", "--pr", "--subject", "lege rijen overslaan", "--summary-text", "Een export per dag slaat lege rijen over."], ctx, commands);
    expect(errs).toEqual([]);
    expect(code).toBe(0);
    const out = lines.join("\n");
    expect(out).toContain("on staging: made feature/lege-rijen-overslaan for this fix (PR to staging)");
    // only the test that names the changed function, never the suite
    expect(readFileSync(join(dir, ".git", "ran-tests.txt"), "utf8").trim()).toBe("tests/test_export.py::test_per_day");
    expect(sh(dir, ["branch", "--show-current"])).toBe("feature/lege-rijen-overslaan");
    expect(sh(bare, ["log", "-1", "--format=%s", "feature/lege-rijen-overslaan"])).toBe("fix(src): lege rijen overslaan");
    expect(() => readFileSync(join(dir, ".git", "ran-hooks.txt"), "utf8")).toThrow();
    const pr = posted.find((p) => p.sourceRefName);
    expect(pr.targetRefName).toBe("refs/heads/staging");
    expect(pr.title).not.toMatch(/\[Release /);
    expect(pr.description).toContain("Een export per dag slaat lege rijen over.");
    expect(pr.description).toContain("- Change type: bugfix");
    expect(pr.description).not.toContain("<one sentence>");
    // the last line: link, what was tested, what not
    const last = lines[lines.length - 1];
    expect(last).toMatch(/^PR !43 created: https:\/\/dev\.azure\.com\/.+\/pullrequest\/43 \| tested: 1 test\(s\) of the changed files \(test_export\.py::test_per_day\): .+ \| not tested: the whole suite \(CI runs it\)/);
  });

  it("on a feature branch with an open PR: commits there and updates that PR; no test touched is said honestly", async () => {
    const { dir } = setup();
    sh(dir, ["checkout", "-b", "feature/readme"]);
    write(dir, "README.md", "# export\n");
    const posted: any[] = [];
    const existing = { pullRequestId: 50, title: "[Release patch] Readme", sourceRefName: "refs/heads/feature/readme", targetRefName: "refs/heads/staging", status: "active" };
    const { ctx, lines, errs } = ctxFor(dir, fakeFetch(routes(posted, existing)).fn);
    expect(await main(["commit", "--pr", "--subject", "readme", "--type", "docs"], ctx, commands)).toBe(0);
    expect(errs).toEqual([]);
    expect(lines.join("\n")).not.toContain("made feature/");
    expect(posted.some((p) => p.sourceRefName)).toBe(false);
    expect(posted.find((p) => p.patch)?.patch.description).toBeTruthy();
    expect(lines[lines.length - 1]).toMatch(/^PR !50 updated: .+ \| tested: none: no test touches the changed files \| not tested: /);
  });
});

// defaultTarget main, but a feature branch goes to staging and a hotfix to main
const RULES = TEAM.replace("defaultTarget: staging", "defaultTarget: main").replace("branches:\n", 'branches:\n  targets:\n    "feature/*": staging\n    "hotfix/*": main\n');

/** setup() with the rules in team.yaml on main and staging (the same commit); main is checked out. */
function setupRules(extra = "") {
  const r = setup();
  write(r.dir, ".agents/skills/_shared/references/team.yaml", RULES + extra);
  sh(r.dir, ["commit", "-qam", "chore: branch targets"]);
  sh(r.dir, ["push", "-q", "origin", "staging"]);
  sh(r.dir, ["checkout", "-q", "main"]);
  sh(r.dir, ["merge", "-q", "--ff-only", "staging"]);
  sh(r.dir, ["push", "-q", "origin", "main"]);
  return r;
}

describe("dpek commit --pr: branches.targets", () => {
  const FIX = "def per_day(rows):\n    return [r for r in rows if r]\n\n\ndef total(rows):\n    return len(rows)\n";
  const NOTE = 'feature/lege-rijen-overslaan was cut from main, but team.yaml branches.targets sends "feature/*" to staging: the pull request goes to staging (another target for this one call: --target <branch>)';

  it.each([false, true])("keeps the branch note and reports the story check on the PR result (json: %s)", async (json) => {
    const { dir } = setupRules("pullRequest:\n  afterCreate:\n    autoComplete: true\n");
    sh(dir, ["checkout", "-q", "-b", "feature/1234-export", "origin/main"]);
    write(dir, "src/export.py", FIX);
    const { fn, calls } = fakeFetch([
      { match: /wit\/workitems\/1234\?/, respond: () => ({ body: { fields: { "System.Title": "Export" }, relations: [] } }) },
      { method: "POST", match: new RegExp(PR_BASE + "\\?"), respond: (c) => ({ body: {
        ...c.body, pullRequestId: 43, status: "active", lastMergeSourceCommit: { commitId: sh(dir, ["rev-parse", "HEAD"]) },
        repository: { id: "repo-1", name: "test-repo", project: { id: "proj-1", name: "test-project" } },
      } }) },
      { match: /pullrequests\/43\/workitems\?/i, respond: () => ({ status: 403, text: "private-link" }) },
      { match: /policy\/configurations\?/, respond: () => ({ status: 403, text: "private-policy" }) },
      ...routes([]),
    ]);
    const { ctx, lines, errs } = ctxFor(dir, fn);
    expect(await main(["commit", "--pr", "--subject", "lege rijen overslaan", ...(json ? ["--json"] : [])], ctx, commands), errs).toBe(0);
    const last = lines[lines.length - 1];
    const warning = "story AB#1234 link to PR !43 unconfirmed";
    if (json) {
      const result = JSON.parse(last);
      expect(result).toMatchObject({ id: 43, action: "created", note: expect.stringContaining("was cut from main"), afterCreate: [expect.stringContaining(warning), expect.stringContaining("auto-complete")] });
      expect(result).not.toHaveProperty("linkNote");
    } else {
      expect(lines.filter((l) => l.includes("was cut from main"))).toHaveLength(1);
      expect(last).toMatch(/^PR !43 created: /);
      expect(last).toContain(warning);
      expect(lines.join("\n")).not.toMatch(/auto-complete|private-policy/);
    }
    expect(last).toContain("dpek pr workitems list --pr 43 --fresh");
    expect(last).not.toContain("private-link");
    expect(calls.filter((c) => c.method === "PATCH" && /wit\/workitems/.test(c.url))).toEqual([]);
  });

  it("a fix on main: the new feature branch goes to staging by its rule, not to defaultTarget, with one note line", async () => {
    const { dir } = setupRules();
    write(dir, "src/export.py", FIX);
    const posted: any[] = [];
    const { ctx, lines, errs } = ctxFor(dir, fakeFetch(routes(posted)).fn);
    expect(await main(["commit", "--pr", "--subject", "lege rijen overslaan"], ctx, commands)).toBe(0);
    expect(errs).toEqual([]);
    expect(lines).toContain("on main: made feature/lege-rijen-overslaan for this fix (PR to staging)");
    expect(lines.filter((l) => l.startsWith("note: ") && l.includes("was cut from"))).toEqual([`note: ${NOTE}`]);
    expect(posted.find((p) => p.sourceRefName).targetRefName).toBe("refs/heads/staging");
    expect(lines[lines.length - 1]).toMatch(/^PR !43 created: /);
  });

  it("--target of the user wins over the rule, without a note", async () => {
    const { dir } = setupRules();
    write(dir, "src/export.py", FIX);
    const posted: any[] = [];
    const { ctx, lines, errs } = ctxFor(dir, fakeFetch(routes(posted)).fn);
    expect(await main(["commit", "--pr", "--subject", "lege rijen overslaan", "--target", "main"], ctx, commands)).toBe(0);
    expect(errs).toEqual([]);
    expect(lines).toContain("on main: made feature/lege-rijen-overslaan for this fix (PR to main)");
    expect(lines.join("\n")).not.toContain("was cut from");
    expect(posted.find((p) => p.sourceRefName).targetRefName).toBe("refs/heads/main");
  });

  it("on a feature branch that was cut from main: the PR goes to staging and the note says where it was cut; --json carries it as a field", async () => {
    const { dir } = setupRules();
    sh(dir, ["checkout", "-q", "-b", "feature/lege-rijen-overslaan", "origin/main"]);
    write(dir, "src/export.py", FIX);
    const posted: any[] = [];
    const { ctx, lines, errs } = ctxFor(dir, fakeFetch(routes(posted)).fn);
    expect(await main(["commit", "--pr", "--subject", "lege rijen overslaan"], ctx, commands)).toBe(0);
    expect(errs).toEqual([]);
    expect(lines.join("\n")).not.toContain("made feature/");
    expect(lines.filter((l) => l.includes("was cut from"))).toEqual([`note: ${NOTE}`]);
    expect(posted.find((p) => p.sourceRefName).targetRefName).toBe("refs/heads/staging");
    expect(lines[lines.length - 1]).toMatch(/^PR !43 created: /);
    // again with --json (the open PR is updated): one JSON line, the note in it
    write(dir, "README.md", "# export\n");
    const existing = { pullRequestId: 43, title: "[Release patch] Lege rijen", sourceRefName: "refs/heads/feature/lege-rijen-overslaan", targetRefName: "refs/heads/staging", status: "active" };
    const again = ctxFor(dir, fakeFetch(routes([], existing)).fn);
    expect(await main(["commit", "--pr", "--subject", "readme", "--type", "docs", "--json"], again.ctx, commands)).toBe(0);
    expect(JSON.parse(again.lines[again.lines.length - 1])).toMatchObject({ id: 43, action: "updated", note: NOTE });
    expect(again.lines.filter((l) => l.startsWith("note: "))).toEqual([]);
  });
});

describe("continuing after a remote refusal", () => {
  it("only acknowledges a background test after the job records its final result", () => {
    const { dir } = setup();
    const branch = "feature/receipts";
    sh(dir, ["switch", "-c", branch]);
    const head = sh(dir, ["rev-parse", "HEAD"]);
    const tree = sh(dir, ["rev-parse", "HEAD^{tree}"]);
    const startedAt = "2026-01-03T10:00:00Z", at = "2026-01-03T10:00:04Z", endedAt = "2026-01-03T10:00:05Z";
    const command = "node run.js";
    recordLocalRun(dir, { command, branch, head, tree, backgroundStartedAt: startedAt, at, exit: 0, passed: 1, durationMs: 4000, files: [] });
    const job = { commands: [command], branch, head, tree, startedAt };
    const completed = { ...job, state: "passed", exit: 0, endedAt };
    for (const result of [completed, { ...job, state: "running", pid: 99999999 }, completed]) {
      writeFileSync(backgroundFile(dir), JSON.stringify(result));
      const skipped = pushTestsAlreadyGreen(dir, branch);
      const proof = resumedPushTests(dir, branch, head);
      if (result.state === "passed") {
        expect(skipped?.ids).toEqual(["unit-tests"]);
        expect(proof).toContain("passed on this exact tree");
      } else {
        expect(skipped).toBeUndefined();
        expect(proof).not.toContain("passed on this exact tree");
      }
    }
  });

  it("reports only test records of this exact pushed tree, on the same clean branch, and keeps conflicting results visible", () => {
    const { dir } = setup();
    const branch = "feature/receipts";
    sh(dir, ["switch", "-c", branch]);
    const head = sh(dir, ["rev-parse", "HEAD"]);
    const tree = sh(dir, ["rev-parse", "HEAD^{tree}"]);
    const read = () => resumedPushTests(dir, branch, head);
    const pass = { command: "node run.js", at: new Date().toISOString(), tree, branch, head, exit: 0, passed: 1, durationMs: 42, files: ["src/export.py"] };
    expect(read()).toContain("no verified");
    recordLocalRun(dir, { ...pass, branch: "feature/other" });
    recordLocalRun(dir, { ...pass, tree: "a".repeat(40) });
    expect(read()).toContain("no verified");
    recordLocalRun(dir, pass);
    expect(read()).toContain("passed on this exact tree");
    expect(resumedPushTests(dir, branch, head.slice(0, 7))).toContain("no verified");
    expect(resumedPushTests(dir, branch, "a".repeat(40))).toContain("no verified");
    write(dir, "pending.txt", "unfinished");
    expect(read()).toContain("no verified");
    sh(dir, ["add", "pending.txt"]);
    expect(read()).toContain("no verified");
    sh(dir, ["stash", "push", "-m", "temporary change"]);
    recordLocalRun(dir, { ...pass, command: "node verify.js", exit: 1, failed: 1 });
    expect(read()).toContain("not all recorded local checks");
    expect(localRuns(dir, branch)).toHaveLength(2);
  });

  for (const combined of [true, false]) {
    it(`keeps the original hook and commit on a second ${combined ? "--pr" : "--push"} attempt`, async () => {
      const { dir, bare } = setup();
      sh(dir, ["switch", "-c", "feature/read-rows"]);
      write(bare, "hooks/pre-receive", "#!/bin/sh\ncat >> received\nif [ ! -f seen ]; then touch seen; echo 'Temporary rejection' >&2; exit 1; fi\n");
      chmodSync(join(bare, "hooks/pre-receive"), 0o755);
      write(dir, "src/export.py", "def per_day(rows):\n    return list(rows)\n\n\ndef total(rows):\n    return len(rows)\n");
      const location = tmp();
      write(location, "check.md", "## Tests\n\nInput: Monday, Tuesday. Observed: both days.\n");
      const posted: any[] = [];
      const args = ["commit", "--type", "fix", "--subject", "dagen weergeven", ...(combined ?
        ["--pr", "--draft", "--body-file", join(location, "check.md")] : ["--push"])];
      const { ctx, errs } = ctxFor(dir, fakeFetch(routes(posted)).fn);
      expect(await main(args, ctx, commands)).toBe(1);
      const message = errs.join("\n");
      expect(message).toContain("If temporary and retry is authorized");
      expect(message).toContain(combined ? "dpek commit --pr" : "dpek commit --push");
      if (combined) expect(message).toContain("Local checks before the commit:");
      expect(message).not.toContain("--no-verify");
      expect(posted).toEqual([]);
      const head = sh(dir, ["rev-parse", "HEAD"]);
      expect(readFileSync(join(bare, "received"), "utf8").trim().split("\n")).toHaveLength(1);
      const record = () => readFileSync(join(dir, ".git", "ran-tests.txt"), "utf8");
      const checks = combined ? record() : undefined;
      const retry = ctxFor(dir, fakeFetch(routes(posted)).fn);
      expect(await main(args, retry.ctx, commands)).toBe(0);
      expect(sh(dir, ["rev-parse", "HEAD"])).toBe(head);
      expect(sh(bare, ["rev-parse", "feature/read-rows"])).toBe(head);
      expect(readFileSync(join(bare, "received"), "utf8").trim().split("\n")).toHaveLength(2);
      const drafts = posted.filter((p) => p.sourceRefName);
      expect(drafts).toHaveLength(combined ? 1 : 0);
      if (combined) {
        expect(record()).toBe(checks);
        expect(retry.lines.join("\n")).toContain("recorded local test command(s) passed on this exact tree");
        expect(retry.lines.join("\n")).not.toContain("tests were skipped");
        expect(drafts[0].isDraft).toBe(true);
        expect(drafts[0].description).toContain("Observed: both days.");
      }
    });
  }
});

describe("dpek commit --pr: a push without a sign-in", () => {
  it("is no hook failure: the commit stays, one line says to sign in and gives the same --pr command again", async () => {
    const { dir } = setup();
    // a remote that asks for a password git cannot give here
    write(dir, ".git/hooks/pre-push", '#!/bin/sh\necho "fatal: could not read Password for \'https://dev.azure.com/x\': terminal prompts disabled" >&2\nexit 1\n');
    chmodSync(join(dir, ".git", "hooks", "pre-push"), 0o755);
    write(dir, "src/export.py", "def per_day(rows):\n    return list(rows)\n\n\ndef total(rows):\n    return len(rows)\n");
    const { ctx, errs } = ctxFor(dir, fakeFetch(routes([])).fn);
    expect(await main(["commit", "--pr", "per dag als lijst"], ctx, commands)).toBe(1);
    const said = errs.join("\n");
    expect(said).toContain("git has no sign-in for origin here: sign in once");
    expect(said).toContain('dpek commit --type fix --subject "per dag als lijst" --pr');
    expect(said).not.toContain("hook stopped it");
  });
});

describe("dpek commit --pr: the integration test and several repositories", () => {
  it("the last line names the team's integration test for this branch, to offer after the PR", async () => {
    const { dir } = setup();
    write(dir, ".agents/skills/_shared/references/team.yaml", TEAM + "pipelines:\n  - name: orders-integration\n    purpose: integration tests\n");
    sh(dir, ["commit", "-qam", "chore: pipelines"]);
    sh(dir, ["push", "-q", "origin", "staging"]);
    write(dir, "src/export.py", "def per_day(rows):\n    return rows[:]\n\n\ndef total(rows):\n    return len(rows)\n");
    const posted: any[] = [];
    const { ctx, lines } = ctxFor(dir, fakeFetch(routes(posted)).fn);
    expect(await main(["commit", "--pr", "per dag kopie"], ctx, commands)).toBe(0);
    const last = lines[lines.length - 1];
    expect(last).toContain("not tested: the whole suite (CI runs it); pipeline orders-integration op deze branch");
    expect(last).toContain("| integration test: dpek pipeline run --name orders-integration --branch feature/per-dag-kopie");
  });

  it("the PRs of one fix in two repositories list each other", async () => {
    const a = makeRepo();
    const b = makeRepo();
    // the second clone is another repository of the same project
    sh(b.dir, ["config", "remote.origin.url", "https://dev.azure.com/ferron-org/test-project/_git/test-repo-two"]);
    sh(b.dir, ["config", `url.${b.bare.replace(/\\/g, "/")}.insteadOf`, "https://dev.azure.com/ferron-org/test-project/_git/test-repo-two"]);
    const patched: { url: string; body: any }[] = [];
    const pr = (repo: string, id: number) => ({ match: new RegExp(`repositories/${repo}/pullrequests/${id}\\?`), respond: () => ({ body: { pullRequestId: id, title: `fix ${repo}`, description: "## Samenvatting\n\nx\n", repository: { name: repo } } }) });
    const routes2: Route[] = [
      pr("test-repo", 7),
      pr("test-repo-two", 8),
      { method: "PATCH", match: /pullrequests\/\d+\?/, respond: (c) => (patched.push({ url: c.url, body: c.body }), { body: { pullRequestId: Number(/pullrequests\/(\d+)/i.exec(c.url)![1]), ...c.body } }) },
    ];
    const { ctx } = ctxFor(a.dir, fakeFetch(routes2).fn);
    const out = await linkPrsInDirs(ctx, [{ dir: a.dir, id: 7 }, { dir: b.dir, id: 8 }]);
    expect(out).toEqual([expect.stringMatching(/^test-repo !7 https:/), expect.stringMatching(/^test-repo-two !8 https:/)]);
    const seven = patched.find((x) => /repositories\/test-repo\/pullrequests\/7/.test(x.url))!;
    const eight = patched.find((x) => /test-repo-two\/pullrequests\/8/.test(x.url))!;
    expect(seven.body.description).toContain("[test-repo-two !8]");
    expect(eight.body.description).toContain("[test-repo !7]");
  });
});
