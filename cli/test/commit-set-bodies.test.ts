import { chmodSync, existsSync, mkdirSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { observeSpawns } from "../src/lib/proc.js";
import { commands, main, type CommandFn } from "../src/router.js";
import { DpekError } from "../src/lib/errors.js";
import { CriteriaNotProven } from "../src/lib/e2e/prSection.js";
import { ctxFor, fakeFetch, sh, write, type Route } from "./helpers.js";
import { makeNamedRepo, newParent, storyRoutes } from "./parity-helpers.js";

const BRANCH = "feature/5-route-labels";
const NAMES = ["repo-a", "repo-b", "repo-c"] as const;
const PROOFS = [
  "Input: route Évora. Actual: Évora appears once on the board.",
  "Input: route Malmö. Actual: Malmö appears on the map with its label.",
];
const ARGS = ["commit", "--pr", "--all-repos", "--subject", "preserve route labels", "--target", "main", "--draft"];
const bodyText = (index: number) => `## Tests\n\n${PROOFS[index]}\n`;

const LATE_CONTEXT = "The reviewer supplied additional operational context.";

function setup(count = 2, duringFirstPublish?: () => void, statusFixture?: "complete" | "partial receipt" | "partial list" | "unknown build" | "closed") {
  const parent = newParent();
  const folder = join(parent, "worktrees", "story-5");
  const input = join(parent, "evidence files");
  mkdirSync(input);
  const routes: Route[] = [];
  const repos = NAMES.slice(0, count).map((name, index) => {
    const { dir: source, bare } = makeNamedRepo(parent, name);
    const dir = join(folder, name);
    write(source, ".agents/skills/_shared/references/team.yaml",
      `language: en\nbranches:\n  protected: [main]\nrepositories:\n${NAMES.slice(0, count).map(n => `  - name: ${n}\n`).join("")}`);
    write(source, ".azuredevops/pull_request_template.md", "## Summary\n\n## Tests\n");
    sh(source, ["add", "."]);
    sh(source, ["commit", "-m", "templates"]);
    sh(source, ["push", "origin", "main"]);
    sh(source, ["worktree", "add", "-b", BRANCH, dir]);

    const hook = join(source, ".git", "hooks", "pre-commit");
    writeFileSync(hook, "#!/bin/sh\necho ran > \"$(git rev-parse --git-path body-test-hook)\"\n");
    chmodSync(hook, 0o755);
    const marker = sh(dir, ["rev-parse", "--path-format=absolute", "--git-path", "body-test-hook"]);
    if (index < 2) {
      write(dir, "route.txt", `new route ${index + 1}\n`);
      write(input, `${name}.md`, bodyText(index));
    }

    const id = 41 + index;
    const repository = { name, id: name + "-id", project: { id: "project-id", name: "test-project" } };
    const api = (path: string) => new RegExp(`repositories/${name}${path}\\?`, "i");
    let pr: any;
    routes.push(
      { match: api(""), respond: () => ({ body: repository }) },
      { match: api("/pullrequests"), respond: () => ({ body: { value: pr ? [
        statusFixture ? { ...pr, title: "Current PR title",
          ...(statusFixture === "partial list" ? { sourceRefName: undefined } : {}),
          ...(statusFixture === "closed" ? { status: "completed" } : {}) } : pr,
      ] : [] } }) },
      { method: "POST", match: api("/pullrequests"), respond: c => {
        if (index === 0) duringFirstPublish?.();
        pr = { ...c.body, repository, status: "active", pullRequestId: id };
        return { body: statusFixture === "partial receipt" ? { ...pr, sourceRefName: undefined } : pr };
      } },
      { match: api(`/pullrequests/${id}`), respond: () => ({
        body: statusFixture ? { ...pr, description: `${pr.description}\n\n## Additional context\n\n${LATE_CONTEXT}` } : pr,
      }) },
      { match: api(`/pullrequests/${id}/threads`), respond: () => ({
        body: { value: statusFixture ? [{ id: 51, status: "active", comments: [{ id: 1, content: "Check labels." }] }] : [] },
      }) },
      { match: api(`/pullrequests/${id}/workitems`), respond: () => ({ body: { value: [{ id: "5" }] } }) },
      { match: api("/refs"), respond: () => ({ body: { value: [{ name: `refs/heads/${BRANCH}`, objectId: sh(dir, ["rev-parse", "HEAD"]) }] } }) },
      { method: "PATCH", match: api(`/pullrequests/${id}/properties`), respond: () => ({ body: {} }) },
      { method: "PATCH", match: api(`/pullrequests/${id}`), respond: c => ({ body: pr = { ...pr, ...c.body } }) },
    );
    return { name, dir, source, bare, id, marker, hook, reportPr: (value: object | null) => {
      pr = value ? { ...pr, ...value } : undefined;
    } };
  });
  write(folder, ".dpek-set.json", JSON.stringify({
    story: 5, branch: BRANCH, repos: repos.map(({ name, source, dir: path }) => ({ name, source, path })),
  }));
  if (statusFixture) routes.push({
    match: /build\/builds\?/,
    respond: c => ({ body: { value: new URL(c.url).searchParams.get("branchName") === `refs/heads/${BRANCH}` ?
      repos.map((r, i) => ({ id: 61 + i, definition: { id: 1 }, repository: i === 0 && statusFixture === "unknown build" ? undefined : { name: r.name, id: r.name + "-id" }, status: "inProgress" })) : [] } }),
  });
  const http = fakeFetch([...routes, ...storyRoutes(5, { title: "Keep route labels", state: "Active" })]);
  const { ctx, lines, errs } = ctxFor(repos[0].dir, http.fn);
  if (duringFirstPublish) ctx.env.DPEK_PARALLEL_REPOS = "1";
  const snapshot = () => repos.map(r => ({
    refs: sh(r.dir, ["show-ref"]),
    remote: sh(r.bare, ["show-ref"]),
    status: sh(r.dir, ["status", "--porcelain"]),
    staged: sh(r.dir, ["diff", "--cached"]),
    hook: existsSync(r.marker),
  }));
  return {
    input, repos, ctx, lines, errs, snapshot, calls: http.calls,
    run: (...args: string[]) => main([...ARGS, ...args], ctx, commands),
    create: (...args: string[]) => main(["pr", "create", "--all-repos", "--draft", "--json", ...args], ctx, commands),
    createText: (...args: string[]) => main(["pr", "create", "--all-repos", "--draft", ...args], ctx, commands),
    get posts() { return http.calls.filter(c => c.method === "POST" && /\/pullrequests\?/.test(c.url)); },
    get links() { return http.calls.filter(c => c.method === "PATCH" && /\/pullrequests\/\d+\?/.test(c.url)); },
  };
}

async function expectPreflightRefusal(t: ReturnType<typeof setup>, input: string, diagnostic: RegExp) {
  const before = t.snapshot();
  const writes: string[] = [];
  observeSpawns((cmd, [action]) => {
    if (/(^|[\\/])git(\.exe)?$/i.test(cmd) && ["add", "update-index", "commit", "push"].includes(action)) writes.push(action);
  });
  try {
    expect(await t.run("--body-dir", input)).not.toBe(0);
  } finally {
    observeSpawns(undefined);
  }
  expect(t.errs.join("\n")).toMatch(diagnostic);
  expect(t.errs.join("\n")).not.toMatch(/unknown option/i);
  expect(t.snapshot()).toEqual(before);
  expect(writes).toEqual([]);
  expect(t.calls.filter(c => c.method !== "GET")).toEqual([]);
}

describe("waiting for a PR choice in a set", () => {
  const wait = () => new CriteriaNotProven("Test first, create a draft (--draft) or publish anyway (--anyway)?", 1, 2);

  it.each([1, 2])("preserves exit 5 when all %i repositories need a choice, even on autopilot", async count => {
    const t = setup(count);
    const start = t.snapshot();
    t.ctx.env.DPEK_AUTOPILOT = "1";
    const seen: string[][] = [];
    const commit: CommandFn = async args => { seen.push(args); throw wait(); };
    expect(await main(["commit", "--pr", "--all-repos", "--subject", "rename a route"], t.ctx, { commit })).toBe(5);
    expect(seen).toHaveLength(count);
    for (const args of seen) expect(args).not.toContain("--draft");
    expect([...t.lines, ...t.errs].join("\n")).toMatch(/--draft.*--anyway/);
    expect(t.errs.join("\n")).not.toMatch(/go on without it|chose:|other repositories were done/);
    expect(t.calls.filter(c => c.method !== "GET")).toEqual([]);
    expect(t.snapshot()).toEqual(start);
  });

  it.each([false, true])("reports each blocked repo once and keeps real failures distinct (mixed %s)", async mixed => {
    const t = setup();
    const seen: string[] = [];
    const commit: CommandFn = async (_, child) => {
      seen.push(child.cwd);
      if (child.cwd === t.repos[0].dir) throw wait();
      if (mixed) throw new DpekError("tests failed");
      child.out("committed and pushed");
    };
    const code = await main(["commit", "--pr", "--all-repos", "--subject", "rename a route", "--json"], t.ctx, { commit });
    expect(code).toBe(mixed ? 1 : 5);
    const result = JSON.parse(t.lines.join("\n"));
    expect(result.repos[0]).toMatchObject({ repo: "repo-a", failed: true, exitCode: 5, error: wait().message });
    expect(result.repos[1].exitCode).toBeUndefined();
    expect(result.repos[1].failed).toBe(mixed);
    if (!mixed) {
      expect(t.errs.join("\n")).toMatch(/repo-a/);
      expect(t.errs.join("\n")).not.toContain("repo-b");
    }
    expect(seen.sort()).toEqual(t.repos.map(r => r.dir).sort());
    expect(t.links).toHaveLength(0);
  });

  it("also returns the choice to pr create on existing commits, leaving an untouched repo alone", async () => {
    const t = setup(3);
    for (const r of t.repos.slice(0, 2)) {
      sh(r.dir, ["add", "route.txt"]);
      sh(r.dir, ["commit", "-m", "preserve route labels"]);
    }
    const seen: string[] = [];
    const pr: CommandFn = async (_, child) => { seen.push(child.cwd); throw wait(); };
    expect(await main(["pr", "create", "--all-repos", "--target", "main", "--json"], t.ctx, { pr })).toBe(5);
    const result = JSON.parse(t.lines.join("\n"));
    expect(result.repos.map((r: { exitCode?: number }) => r.exitCode)).toEqual([5, 5, undefined]);
    expect(seen.sort()).toEqual(t.repos.slice(0, 2).map(r => r.dir).sort());
    expect(t.calls.filter(c => c.method !== "GET")).toEqual([]);
  });
});

describe("pr create --all-repos for commits already made", () => {
  function committed(duringFirstPublish?: () => void) {
    const t = setup(3, duringFirstPublish);
    for (const r of t.repos.slice(0, 2)) {
      sh(r.dir, ["add", "route.txt"]);
      sh(r.dir, ["commit", "-m", "preserve route labels"]);
    }
    return t;
  }

  it.each([false, true])("refuses a shared proof file before any push (joined flag: %s)", async joined => {
    const t = committed();
    const before = t.snapshot();
    const file = join(t.input, "repo-a.md");
    const flags = joined ? [`--body-file=${file}`] : ["--body-file", file];
    expect(await t.create("--target", "main", ...flags)).not.toBe(0);
    expect(t.errs.join("\n")).toMatch(/--body-file.*--body-dir/);
    expect(t.calls).toEqual([]);
    expect(t.snapshot()).toEqual(before);
  });

  it("uses only the body frozen for each ahead checkout and skips an unchanged sibling", async () => {
    const t = committed(() => write(t.input, "repo-b.md", bodyText(0)));
    const before = t.snapshot();
    expect(await t.create("--target=main", `--body-dir=${t.input}`), t.errs.join("\n")).toBe(0);
    expect(t.posts).toHaveLength(2);
    for (const [i, r] of t.repos.slice(0, 2).entries()) {
      const post = t.posts.find(c => c.url.includes(`/repositories/${r.name}/pullrequests?`));
      expect(post?.body.description).toContain(PROOFS[i]);
      expect(post?.body.description).not.toContain(PROOFS[1-i]);
      expect(post?.body.isDraft).toBe(true);
      expect(sh(r.bare, ["rev-parse", BRANCH])).toBe(sh(r.dir, ["rev-parse", "HEAD"]));
    }
    expect(t.snapshot()[2]).toEqual(before[2]);
    expect(JSON.parse(t.lines[0]).repos[2].result).toContain("no commits ahead");
  });

  it("does not push or write a PR during a preview with separate bodies", async () => {
    const t = committed();
    const before = t.snapshot();
    expect(await t.create("--target", "main", "--body-dir", t.input, "--dry-run"), t.errs.join("\n")).toBe(0);
    expect(t.calls.filter(c => c.method !== "GET")).toEqual([]);
    expect(t.snapshot()).toEqual(before);
  });

  it.each([false, true])("checks eligibility against the requested target even when it differs from main (bodies: %s)", async withBodies => {
    const t = committed();
    for (const r of t.repos) sh(r.dir, ["update-ref", "refs/remotes/origin/release", "HEAD"]);
    const before = t.snapshot();
    expect(await t.create("--target", "release", ...(withBodies ? ["--body-dir", t.input] : [])), t.errs.join("\n")).toBe(0);
    expect(t.posts).toHaveLength(0);
    expect(t.snapshot()).toEqual(before);
    for (const repo of JSON.parse(t.lines[0]).repos) expect(repo.result).toContain("no commits ahead");
  });

  it.each(["missing", "broken", "missing target"])("preflights all bodies and local targets before publishing (%s)", async issue => {
    const t = committed();
    if (issue === "missing") unlinkSync(join(t.input, "repo-b.md"));
    if (issue === "broken") write(t.input, "repo-b.md", bodyText(1) + "\nOpen `unfinished\n");
    if (issue === "missing target") sh(t.repos[1].dir, ["update-ref", "-d", "refs/remotes/origin/main"]);
    const before = t.snapshot();
    expect(await t.create("--target", "main", "--body-dir", t.input)).not.toBe(0);
    expect(t.errs.join("\n")).toMatch(issue === "missing target" ? /target.*main/ : /--body-dir.*repo-b\.md/);
    expect(t.calls).toEqual([]);
    expect(t.snapshot()).toEqual(before);
  });
});

describe("commit --pr --all-repos --body-dir", () => {
  it("checks input formatting across the set before the first sibling can push", async () => {
    const t = setup();
    write(t.input, "repo-b.md", bodyText(1) + "\nOpen inline code `unfinished\n");
    await expectPreflightRefusal(t, t.input, /--body-dir.*repo-b\.md.*code formatting is cut off/);
  });

  it("accepts PowerShell files with a UTF-16 BOM in either byte order", async () => {
    const t = setup();
    for (const [i, repo] of t.repos.entries()) {
      const bytes = Buffer.from("\ufeff" + bodyText(i).replace(/\n/g, "\r\n"), "utf16le");
      writeFileSync(join(t.input, repo.name + ".md"), i ? bytes.swap16() : bytes);
    }
    expect(await t.run("--body-dir=" + t.input), t.errs.join("\n")).toBe(0);
    expect(t.posts).toHaveLength(2);
    for (const [i, repo] of t.repos.entries()) {
      const posted = t.posts.find(c => c.url.includes("/" + repo.name + "/"));
      expect(posted?.body.description).toContain(PROOFS[i]);
    }
  });

  it("never reports success for an unpublished commit on a repeat after push refusal", async () => {
    const t = setup();
    const victim = t.repos[1];
    const hook = join(victim.source, ".git", "hooks", "pre-push");
    writeFileSync(hook, "#!/bin/sh\nexit 1\n");
    chmodSync(hook, 0o755);
    expect(await t.run("--body-dir", t.input)).not.toBe(0);
    const head = sh(victim.dir, ["rev-parse", "HEAD"]);
    expect(sh(victim.dir, ["status", "--porcelain"])).toBe("");
    expect(t.posts).toHaveLength(1);
    unlinkSync(hook);
    t.lines.length = 0;
    expect(await t.run("--body-dir", t.input, "--json")).not.toBe(0);
    const row = JSON.parse(t.lines[0]).repos[1];
    expect(row.failed).toBe(true);
    expect(row.error).toContain("dpek commit --pr");
    expect(row.error).toContain("repo-b.md");
    expect(t.posts).toHaveLength(1);
    expect(sh(victim.dir, ["rev-parse", "HEAD"])).toBe(head);
  });

  it.each(["current", "wrong target", "old tip", "no tip", "wrong source", "missing target ref"])(
    "checks a skipped publication against the requested PR and HEAD (%s)", async mode => {
      const t = setup(1);
      expect(await t.run("--body-dir", t.input)).toBe(0);
      const repo = t.repos[0];
      const sha = sh(repo.dir, ["rev-parse", mode === "old tip" ? "HEAD~" : "HEAD"]);
      if (mode === "missing target ref") {
        repo.reportPr(null);
        sh(repo.dir, ["update-ref", "-d", "refs/remotes/origin/main"]);
      } else {
        repo.reportPr({
          lastMergeSourceCommit: mode === "no tip" ? undefined : { commitId: sha },
          ...(mode === "wrong target" ? { targetRefName: "refs/heads/another" } : {}),
          ...(mode === "wrong source" ? { sourceRefName: "refs/heads/another" } : {}),
        });
      }
      const before = t.snapshot();
      const calls = t.calls.length;
      t.lines.length = 0;
      const code = await t.run("--body-dir", t.input, "--json");
      const row = JSON.parse(t.lines[0]).repos[0];
      expect(code === 0).toBe(mode === "current");
      expect(row.failed).toBe(mode !== "current");
      if (mode !== "current") expect(row.error).toContain("repo-a.md");
      expect(t.snapshot()).toEqual(before);
      expect(t.calls.slice(calls).filter(c => c.method !== "GET")).toEqual([]);
    });

  it.each([false, true])("publishes distinct evidence and skips the clean member (extra file: %s)", async extra => {
    const t = setup(3);
    const clean = t.snapshot()[2];
    if (extra) write(t.input, "repo-c.md", "   \n");
    expect(await t.run("--body-dir", t.input, "--json"), t.errs.join("\n")).toBe(0);
    expect(t.lines).toHaveLength(1);
    expect(JSON.parse(t.lines[0]).repos).toMatchObject([
      { repo: "repo-a", prId: 41, failed: false },
      { repo: "repo-b", prId: 42, failed: false },
      { repo: "repo-c", result: "skipped: nothing to commit", failed: false },
    ]);
    expect(t.posts).toHaveLength(2);
    expect(t.links).toHaveLength(2);
    for (const [index, r] of t.repos.slice(0, 2).entries()) {
      const post = t.posts.find(c => c.url.includes(`/repositories/${r.name}/`));
      expect(post?.body).toMatchObject({ isDraft: true, sourceRefName: `refs/heads/${BRANCH}` });
      const link = t.links.find(c => c.url.includes(`/repositories/${r.name}/pullrequests/${r.id}?`));
      const other = t.repos[1 - index];
      expect(link?.body.description).toContain(`${other.name} !${other.id}`);
      for (const description of [post?.body.description, link?.body.description]) {
        expect(description).toContain(PROOFS[index]);
        expect(description).not.toContain(PROOFS[1 - index]);
      }
      expect(sh(r.bare, ["rev-parse", BRANCH])).toBe(sh(r.dir, ["rev-parse", "HEAD"]));
      expect(sh(r.bare, ["show", "--format=", "--name-only", BRANCH])).toBe("route.txt");
      expect(sh(r.bare, ["show", BRANCH])).not.toContain(PROOFS[index]);
      expect(existsSync(r.marker)).toBe(true);
    }
    expect(t.snapshot()[2]).toEqual(clean);
  });

  it("uses the preflight selection and evidence when a later checkout or body changes", async () => {
    const t = setup(3, () => {
      write(t.repos[2].dir, "late-change.txt", "a change made after preflight\n");
      write(t.input, "repo-b.md", "## Tests\n\nInput: Skagen. Actual: a later observation.\n");
    });
    const clean = t.snapshot()[2];
    expect(await t.run("--body-dir", t.input), t.errs.join("\n")).toBe(0);
    expect(t.posts).toHaveLength(2);
    const post = t.posts.find(c => c.url.includes("/repositories/repo-b/"));
    expect(post?.body.description).toContain(PROOFS[1]);
    expect(post?.body.description).not.toContain("a later observation");
    expect(t.snapshot()[2]).toEqual({ ...clean, status: "?? late-change.txt" });
  });

  it.each([
    "missing file", "wrong case", "empty file", "invalid UTF-8", "directory as body", "checkout path", "wrong directory",
  ])("rejects %s before changing any repository", async problem => {
    const t = setup();
    const path = join(t.input, "repo-b.md");
    let input = t.input;
    switch (problem) {
      case "missing file":
        sh(t.repos[1].dir, ["add", "route.txt"]);
        unlinkSync(path);
        break;
      case "wrong case":
        unlinkSync(path);
        write(t.input, "Repo-b.md", bodyText(1));
        break;
      case "empty file": writeFileSync(path, "  \n"); break;
      case "invalid UTF-8": writeFileSync(path, Buffer.from([0xc3, 0x28])); break;
      case "directory as body": unlinkSync(path); mkdirSync(path); break;
      case "checkout path":
        input = join(t.repos[1].source, ".git", "evidence");
        write(input, "repo-a.md", bodyText(0));
        write(input, "repo-b.md", bodyText(1));
        break;
      case "wrong directory": input = path; break;
    }
    await expectPreflightRefusal(t, input, /body-dir|repo-b\.md|evidence/i);
  });

  it.skipIf(process.platform === "win32")("refuses a symlinked body before publication", async () => {
    const t = setup();
    renameSync(join(t.input, "repo-b.md"), join(t.input, "alternate.md"));
    symlinkSync("alternate.md", join(t.input, "repo-b.md"));
    await expectPreflightRefusal(t, t.input, /repo-b\.md|symlink/i);
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("refuses an unreadable body before publication", async () => {
    const t = setup();
    const path = join(t.input, "repo-b.md");
    chmodSync(path, 0);
    try {
      await expectPreflightRefusal(t, t.input, /repo-b\.md|read/i);
    } finally {
      chmodSync(path, 0o600);
    }
  });

  it.skipIf(process.platform === "win32")("refuses an apparent outside directory that points into a checkout", async () => {
    const t = setup();
    const inside = join(t.repos[1].source, ".git", "evidence");
    write(inside, "repo-a.md", bodyText(0));
    write(inside, "repo-b.md", bodyText(1));
    const alias = join(t.input, "alias");
    symlinkSync(inside, alias, "dir");
    await expectPreflightRefusal(t, alias, /body-dir|checkout|symlink/i);
  });

  it("keeps the existing refusal of a shared --body-file", async () => {
    const t = setup();
    const before = t.snapshot();
    expect(await t.run("--body-file", join(t.input, "repo-a.md"))).not.toBe(0);
    expect(t.errs.join("\n")).toContain("--body-file");
    expect(t.snapshot()).toEqual(before);
    expect(t.calls).toEqual([]);
  });

  it.each([false, true])("keeps successful siblings and hooks after a local failure (body-dir: %s)", async withBodies => {
    const t = setup();
    const b = t.repos[1];
    writeFileSync(b.hook, "#!/bin/sh\necho 'fixture pre-commit refused' >&2\nexit 1\n");
    const bHead = sh(b.dir, ["rev-parse", "HEAD"]);
    const bRemote = sh(b.bare, ["show-ref"]);
    expect(await t.run(...(withBodies ? ["--body-dir", t.input] : []))).not.toBe(0);
    expect(t.posts).toHaveLength(1);
    expect(t.posts[0].url).toContain("/repositories/repo-a/");
    if (withBodies) expect(t.posts[0].body.description).toContain(PROOFS[0]);
    else expect(t.posts[0].body.description).not.toContain(PROOFS[0]);
    expect(t.links).toEqual([]);
    const a = t.repos[0];
    expect(sh(a.bare, ["rev-parse", BRANCH])).toBe(sh(a.dir, ["rev-parse", "HEAD"]));
    expect(existsSync(a.marker)).toBe(true);
    expect(sh(b.dir, ["rev-parse", "HEAD"])).toBe(bHead);
    expect(sh(b.bare, ["show-ref"])).toBe(bRemote);
    expect([...t.lines, ...t.errs].join("\n")).toContain("fixture pre-commit refused");
  });
});

describe("live batch status after opening a PR", () => {
  it("explains an unverified build below the table instead of just reporting none", async () => {
    const t = setup(2, undefined, "unknown build");
    expect(await t.run("--body-dir", t.input), t.errs.join("\n")).toBe(0);
    expect(t.lines.join("\n")).toMatch(/repo-a: one or more builds could not be verified/);
    expect(t.links).toHaveLength(2);
  });

  it.each(["complete", "partial receipt", "partial list"] as const)("keeps builds, review and cross-link observations with a %s response", async response => {
    const t = setup(2, undefined, response);
    expect(await t.run("--body-dir", t.input, "--json"), t.errs.join("\n")).toBe(0);
    expect(JSON.parse(t.lines[0]).repos).toMatchObject(t.repos.map(r => ({
      repo: r.name, pipeline: "running",
      status: { checks: "running", openThreads: 1, pr: { id: r.id, title: "Current PR title", draft: true },
        story: { id: 5, title: "Keep route labels", state: "Active" } },
    })));
    expect(t.links).toHaveLength(2);
    for (const link of t.links) expect(link.body.description).toContain(LATE_CONTEXT);
    const gets = t.calls.filter(c => c.method === "GET");
    expect(gets.filter(c => c.url.includes("/wit/workitems/5?"))).toHaveLength(4);
    for (const r of t.repos) {
      expect(gets.filter(c => c.url.includes(`/repositories/${r.name}/pullrequests/${r.id}?`)))
        .toHaveLength(response === "complete" ? 1 : 2);
    }
    const buildRefs = gets.filter(c => c.url.includes("/build/builds?"))
      .map(c => new URL(c.url).searchParams.get("branchName")).sort();
    expect(buildRefs).toEqual([`refs/heads/${BRANCH}`, `refs/heads/${BRANCH}`, "refs/pull/41/merge", "refs/pull/42/merge"].sort());
  });
});

describe("the text table after PR publication", () => {
  it("reads a story for each new PR but not for a clean sibling or a clean repeat", async () => {
    const t = setup(3, undefined, "complete");
    const run = () => t.run("--body-dir", t.input);
    expect(await run(), t.errs.join("\n")).toBe(0);
    expect(t.calls.filter(c => c.url.includes("/wit/workitems/5?"))).toHaveLength(2);
    expect(t.posts).toHaveLength(2);
    for (const repo of t.repos.slice(0, 2)) {
      repo.reportPr({ lastMergeSourceCommit: { commitId: sh(repo.dir, ["rev-parse", "HEAD"]) } });
    }
    const before = t.calls.length;
    expect(await run(), t.errs.join("\n")).toBe(0);
    const calls = t.calls.slice(before);
    expect(calls.every(c => c.method === "GET")).toBe(true);
    expect(calls.filter(c => c.url.includes("/wit/workitems/5?"))).toHaveLength(0);
    expect(calls.filter(c => c.url.includes("searchCriteria.status=all"))).toHaveLength(3);
    expect(calls.filter(c => c.url.includes("/threads?"))).toHaveLength(2);
  });

  it.each(["current", "old tip"])("checks the live PR on a clean repeat without reading an unused story (%s)", async mode => {
    const t = setup(1, undefined, "complete");
    expect(await t.run("--body-dir", t.input)).toBe(0);
    const repo = t.repos[0];
    const head = sh(repo.dir, ["rev-parse", mode === "current" ? "HEAD" : "HEAD~"]);
    repo.reportPr({ lastMergeSourceCommit: { commitId: head } });
    t.lines.length = 0;
    const before = t.calls.length;
    expect(await t.run("--body-dir", t.input) === 0).toBe(mode === "current");
    const calls = t.calls.slice(before);
    expect(calls.every(c => c.method === "GET")).toBe(true);
    expect(calls.some(c => c.url.includes("searchCriteria.status=all"))).toBe(true);
    expect(calls.some(c => c.url.includes("/threads?"))).toBe(true);
    expect(calls.filter(c => c.url.includes("/build/builds?"))).toHaveLength(2);
    if (mode === "old tip") expect(t.errs.join("\n")).toContain("repo-a.md");
    expect(calls.filter(c => c.url.includes("/wit/workitems/5?"))).toEqual([]);
  });

  it("uses the story only in JSON when no repository is ahead of the target", async () => {
    const t = setup(1);
    expect(await t.createText("--target", "main")).toBe(0);
    expect(t.lines.join("\n")).toContain("no commits ahead");
    const before = t.calls.length;
    t.lines.length = 0;
    expect(await t.create("--target", "main")).toBe(0);
    expect(JSON.parse(t.lines[0]).repos[0].status.story).toMatchObject({ id: 5, title: "Keep route labels", state: "Active" });
    expect(t.calls.every(c => c.method === "GET")).toBe(true);
    expect(t.calls.slice(0, before).some(c => c.url.includes("/build/builds?"))).toBe(true);
    expect(t.calls.slice(0, before).filter(c => c.url.includes("/wit/workitems/5?"))).toEqual([]);
  });

  it.each(["complete", "partial receipt", "closed"] as const)("keeps live status with a %s response", async response => {
    const t = setup(2, undefined, response);
    expect(await t.run("--body-dir", t.input), t.errs.join("\n")).toBe(0);
    for (const r of t.repos) {
      const state = response === "closed" ? "completed" : "active";
      expect(t.lines.find(line => line.startsWith(r.name + " "))).toMatch(
        new RegExp(`^${r.name}\\s+no\\s+tracked\\s+!${r.id} ${state} \\(draft\\)\\s+running\\s+`),
      );
    }
    const gets = t.calls.filter(c => c.method === "GET");
    const workItems = gets.filter(c => c.url.includes("/wit/workitems/5?"));
    expect(workItems).toHaveLength(response === "partial receipt" ? 4 : 2);
    expect(gets.filter(c => c.url.includes("searchCriteria.status=all"))).toHaveLength(2);
    expect(gets.filter(c => c.url.includes("/threads?"))).toHaveLength(response === "closed" ? 0 : 2);
    const buildRefs = gets.filter(c => c.url.includes("/build/builds?"))
      .map(c => new URL(c.url).searchParams.get("branchName")).sort();
    const mergeRefs = response === "closed" ? [] : ["refs/pull/41/merge", "refs/pull/42/merge"];
    expect(buildRefs).toEqual([`refs/heads/${BRANCH}`, `refs/heads/${BRANCH}`, ...mergeRefs].sort());
    expect(t.links).toHaveLength(2);
    for (const link of t.links) expect(link.body.description).toContain(LATE_CONTEXT);
  });
});
