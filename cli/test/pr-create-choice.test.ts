import { chmodSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main, commands } from "../src/router.js";
import { parseCreateArgs } from "../src/commands/pr.js";
import { parseCommitArgs } from "../src/commands/commit.js";
import { ctxFor, fakeFetch, makeRepo, sh, tmp, write } from "./helpers.js";

describe("explicit PR choices", () => {
  it.each(["comments get", "comments reply", "pr update", "pr fill", "review post", "pr complete", "evidence add"])("refuses ambiguous targets before %s contacts a repository", async (command) => {
    const { dir } = makeRepo();
    for (const targets of [["--pr", "7", "--pr", "8"], ["--pr=7", "--pr=8"], ["7", "--pr", "8"], ["--pr="], ["--pr", "  "]]) {
      const f = fakeFetch([]);
      const s = ctxFor(dir, f.fn);
      expect(await main([...command.split(" "), ...targets], s.ctx)).not.toBe(0);
      expect(s.errs.join("\n")).toMatch(/--pr just once|empty --pr/);
      expect(f.calls).toEqual([]);
    }
  });

  it.each(["update", "tldr", "fill", "template"])("pr %s does not discard a positional PR after a different named target", async sub => {
    const f = fakeFetch([]);
    const s = ctxFor(makeRepo().dir, f.fn);
    expect(await main(["pr", sub, "--pr", "7", "8"], s.ctx)).not.toBe(0);
    expect(s.errs.join("\n")).toContain("one PR reference");
    expect(f.calls).toEqual([]);
  });

  it.each(["--draft", "--anyway", "--yes-comment"])("%s followed by false is never consent", flag => {
    expect(() => parseCreateArgs([flag, "false"])).toThrow(/takes no value|unexpected argument/i);
    expect(() => parseCommitArgs(["--pr", "--subject", "rename a route", flag, "false"])).toThrow(/takes no value|unexpected argument/i);
    expect(() => parseCommitArgs(["--pr", flag, "off"])).toThrow(/takes no value/i);
  });

  it.each(["false", " NO ", "0", "off"])("rejects a negated commit --pr or --push flag (%s) before staging", value => {
    expect(() => parseCommitArgs(["--pr", value])).toThrow(/takes no value/i);
    expect(() => parseCommitArgs(["--pr", "--push", value])).toThrow(/takes no value/i);
    expect(parseCommitArgs(["--pr", "--subject", value]).values.subject).toBe(value);
  });

  it("does not discard a positional title or subject", () => {
    expect(() => parseCreateArgs(["--title", "route", "other"])).toThrow(/unexpected argument/i);
    expect(() => parseCommitArgs(["--pr", "--subject", "route", "other"])).toThrow(/unexpected argument/i);
  });

  it("keeps explicit choices, ordinary positional subjects and literal option-like text", () => {
    expect(parseCreateArgs(["--anyway", "--title", "false"])).toMatchObject({ anyway: true, title: "false" });
    expect(parseCommitArgs(["--pr", "--draft", "rename", "routes"]).positionals).toEqual(["rename", "routes"]);
    expect(parseCommitArgs(["--pr", "--draft", "--subject", "false"]).values.subject).toBe("false");
    expect(parseCommitArgs(["--pr", "--", "--anyway", "false"]).positionals).toEqual(["--anyway", "false"]);
  });
});

const source = "feature/report";
const pr = (pullRequestId: number, target: string) => ({
  pullRequestId, status: "active", title: "Report", isDraft: pullRequestId === 41,
  sourceRefName: "refs/heads/" + source, targetRefName: "refs/heads/" + target,
});
const a = pr(41, "main"), b = pr(42, "staging");

function setup(rows: (read: number) => unknown[], split = false, push = true, detail?: unknown, denied = false) {
  const { dir, bare } = makeRepo();
  write(dir, ".azuredevops/pull_request_template.md", "## Summary\n\n## Tests\n");
  write(dir, ".agents/skills/_shared/references/team.yaml", "language: en\nrepositories:\n  - name: test-repo\n    defaultTarget: main\n");
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-m", "templates"]);
  sh(dir, ["push", "origin", "main", "main:staging"]);
  sh(dir, ["switch", "-c", source]);
  if (push) sh(dir, ["push", "origin", source]);
  write(dir, "README.md", "Report\n");
  const input = tmp();
  write(input, "description.md", "## Summary\nThe report includes approved orders.\n\n## Tests\nInput of three approved orders produced three rows.");
  const body = ["--body-file", join(input, "description.md")];
  const refs = () => [sh(dir, ["show-ref"]), sh(bare, ["show-ref"]), sh(dir, ["status", "--porcelain"])];
  const before = refs();
  let n = 0;
  const f = fakeFetch([
    { match: /pullrequests\?.*searchCriteria/, respond: ({ url }) => {
      const second = new URL(url).searchParams.has("continuationToken");
      const items = rows(second ? n : ++n);
      return split && !second
        ? { body: { value: items.slice(0, 1) }, headers: { "x-ms-continuationtoken": "p2" } }
        : { body: { value: second ? items.slice(1) : items } };
    } },
    { match: /pullrequests\/\d+\?/, respond: ({ url }) => ({ body: detail ?? (url.includes("/42?") ? b : a) }) },
    { method: "PATCH", match: /pullrequests\/\d+\?/, respond: c => ({ body: { pullRequestId: Number(/pullrequests\/(\d+)/i.exec(c.url)![1]), ...c.body } }) },
    { method: "POST", match: /pullrequests\?/, respond: () => denied ? { status: 403 } : { body: { pullRequestId: 99 } } },
  ]);
  const t = ctxFor(dir, f.fn);
  const run = (kind: "create" | "commit", target?: string, ...extra: string[]) =>
    main([...(kind === "create" ? ["pr", "create"] : ["commit", "--pr", "--subject", "report"]), ...body, ...(target ? ["--target", target] : []), ...extra], t.ctx, commands);
  return { ...t, dir, bare, run, refs, before, calls: f.calls, writes: () => f.calls.filter(c => c.method !== "GET") };
}

describe("PR creation on a branch with multiple targets", () => {
  for (const kind of ["create", "commit"] as const) {
    it(`${kind} requires a choice without changing the branch, index or a PR`, async () => {
      const t = setup(() => [a, b], true);
      expect(await t.run(kind)).toBe(1);
      expect(t.refs()).toEqual(t.before);
      expect(t.writes()).toEqual([]);
      expect(t.errs.join(" ")).toContain("--target");
    });

    it(`${kind} selects only the explicit target, even on page two and across reordering`, async () => {
      const t = setup(n => n === 1 ? [a, b] : [b, a], true);
      expect(await t.run(kind, "staging"), t.errs.join(" ")).toBe(0);
      expect(t.writes()).toHaveLength(1);
      expect(t.writes()[0]).toMatchObject({ method: "PATCH", url: expect.stringMatching(/pullrequests\/42\?/) });
      expect(t.calls.filter(c => c.url.includes("searchCriteria"))).toHaveLength(kind === "commit" ? 4 : 2);
      expect(t.calls.filter(c => c.method === "GET" && /pullrequests\/42\?/.test(c.url))).toHaveLength(1);
    });

    it.each(["neither", "duplicate"])("%s match for an explicit target, " + kind + " stops", async choice => {
      const t = setup(() => [a, b, ...(choice === "duplicate" ? [pr(43, "staging")] : [])]);
      expect(await t.run(kind, choice === "duplicate" ? "staging" : "hotfix")).toBe(1);
      expect(t.refs()).toEqual(t.before);
      expect(t.writes()).toEqual([]);
    });
  }

  it.each([
    ["wrong id", pr(40, "main")], ["other target", pr(41, "staging")], ["no longer a draft", { ...a, isDraft: false }],
    ["fork", { ...a, forkSource: {} }], ["unverified", {}],
  ] as const)("uses the description read to verify identity before writing (%s)", async (_, detail) => {
    const t = setup(() => [a], false, true, detail);
    expect(await t.run("create")).toBe(1);
    expect(t.writes()).toEqual([]);
  });

  it("verifies the PR even on --overwrite-sections", async () => {
    const t = setup(() => [a], false, true, pr(41, "staging"));
    expect(await t.run("create", "main", "--overwrite-sections")).toBe(1);
    expect(t.writes()).toEqual([]);
  });

  it.each([
    ["replaced", [pr(44, "main")]], ["retargeted", [pr(41, "staging")]], ["disappeared", []],
    ["second PR", [a, b]], ["other source", [{ ...a, sourceRefName: "refs/heads/another" }]],
    ["other repo", [{ ...a, repository: { name: "another" } }]],
    ["closed", [{ ...a, status: "completed" }]],
  ] as const)("discloses a successful push and leaves PRs alone when the selection changed (%s)", async (_, after) => {
    const t = setup(n => n === 1 ? [a] : [...after]);
    expect(await t.run("commit")).toBe(1);
    expect(t.refs()[1]).not.toBe(t.before[1]);
    expect(t.writes()).toEqual([]);
    expect(t.errs.join(" ")).toMatch(/pushed.*PR.*(changed|updated|written)/i);
  });

  it("does not turn a missing tracking ref into permission to advance an existing remote branch", async () => {
    const t = setup(() => [a, b]);
    sh(t.dir, ["update-ref", "-d", "refs/remotes/origin/" + source]);
    expect(await t.run("commit")).toBe(1);
    expect(t.refs()[1]).toBe(t.before[1]);
    expect(t.writes()).toEqual([]);
    expect(t.errs.join(" ")).toMatch(/fetch|multiple|more than one/i);
  });

  it.each(["unstaged", "staged", "untracked"])("stops a new PR before any push or write when all work is %s", async kind => {
    const t = setup(() => [], false, false);
    if (kind === "staged") sh(t.dir, ["add", "README.md"]);
    if (kind === "untracked") {
      sh(t.dir, ["restore", "README.md"]);
      write(t.dir, "orders.txt", "Approved orders\n");
    }
    const before = t.refs();
    expect(await t.run("create", "main", "--draft")).toBe(1);
    expect(t.writes()).toEqual([]);
    expect(t.refs()).toEqual(before);
    expect(t.errs.join(" ")).toMatch(/no commits ahead.*local changes.*dpek commit --pr/i);
  });

  it("allows a new PR for a committed change and leaves unrelated edits local", async () => {
    const t = setup(() => [], false, false);
    sh(t.dir, ["commit", "-am", "report"]);
    write(t.dir, "orders.txt", "Keep this local\n");
    expect(await t.run("create", "main"), t.errs.join(" ")).toBe(0);
    expect(t.writes()[0].method).toBe("POST");
    expect(sh(t.bare, ["rev-parse", source])).toBe(sh(t.dir, ["rev-parse", "HEAD"]));
    expect(sh(t.dir, ["status", "--porcelain"])).toContain("?? orders.txt");
  });

  it("keeps a first push to a new branch at one PR list request", async () => {
    const t = setup(() => [], false, false);
    expect(await t.run("commit"), t.errs.join(" ")).toBe(0);
    expect(t.calls.filter(c => c.url.includes("searchCriteria"))).toHaveLength(1);
    expect(t.writes().map(c => c.method)).toEqual(["POST", "PATCH"]);
    expect(sh(t.dir, ["rev-parse", "--abbrev-ref", "@{u}"])).toBe("origin/" + source);
  });

  it.each(["post-commit", "pre-push"])("never publishes another checkout selected by a %s hook", async hook => {
    const t = setup(() => [], false, false);
    sh(t.dir, ["branch", "feature/other"]);
    write(t.dir, ".git/hooks/" + hook, "#!/bin/sh\ngit switch -q feature/other\n");
    chmodSync(join(t.dir, ".git/hooks", hook), 0o755);
    expect(await t.run("commit")).toBe(1);
    expect(t.calls).toEqual([]);
    const remote = sh(t.bare, ["show-ref"]);
    expect(remote).not.toContain("refs/heads/feature/other");
    if (hook === "post-commit") expect(remote).toBe(t.before[1]);
    else expect(remote).toContain(sh(t.dir, ["rev-parse", source]) + " refs/heads/" + source);
    expect(t.errs.join(" ")).toMatch(hook === "post-commit" ? /not pushed/i : /pushed.*PR/i);
  });

  it("stops a standalone PR if a pre-push hook checks out another branch", async () => {
    const t = setup(() => [], false, false);
    sh(t.dir, ["commit", "-am", "report"]);
    sh(t.dir, ["branch", "feature/other"]);
    write(t.dir, ".git/hooks/pre-push", "#!/bin/sh\ngit switch -q feature/other\n");
    chmodSync(join(t.dir, ".git/hooks/pre-push"), 0o755);
    expect(await t.run("create")).toBe(1);
    expect(t.writes()).toEqual([]);
    expect(t.errs.join(" ")).toMatch(/pushed.*PR/i);
  });

  it("refuses multiple push URLs before either destination is changed", async () => {
    const t = setup(() => [], false, false);
    const other = tmp();
    sh(other, ["init", "--bare"]);
    sh(t.dir, ["push", other, "HEAD:refs/heads/" + source]);
    sh(t.dir, ["config", "--add", "remote.origin.pushurl", t.bare]);
    sh(t.dir, ["config", "--add", "remote.origin.pushurl", other]);
    const otherBefore = sh(other, ["show-ref"]);
    expect(await t.run("commit")).toBe(1);
    expect(t.calls).toEqual([]);
    expect(t.errs.join(" ")).toContain("verify one origin push destination");
    expect(sh(t.bare, ["show-ref"])).toBe(t.before[1]);
    expect(sh(other, ["show-ref"])).toBe(otherBefore);
    expect(t.errs.join(" ")).not.toContain(t.bare);
  });

  it("reports a completed push even if the PR request is denied", async () => {
    const t = setup(() => [], false, false, undefined, true);
    expect(await t.run("commit", undefined, "--json")).toBe(1);
    expect(t.refs()[1]).not.toBe(t.before[1]);
    expect(t.errs.join(" ")).toMatch(/pushed.*403/i);
    expect(t.writes().map(c => c.method)).toEqual(["POST"]);
  });

  it("does not claim to have pushed a remote ref already at the same commit", async () => {
    const t = setup(() => [a, b], false, false);
    sh(t.dir, ["commit", "-am", "report"]);
    sh(t.dir, ["push", t.bare, "HEAD:refs/heads/" + source]);
    const before = t.refs();
    expect(await t.run("commit", undefined, "--json")).toBe(1);
    expect(t.refs()[1]).toBe(before[1]);
    expect(t.errs.join(" ")).toContain("--target");
    expect(t.errs.join(" ")).not.toMatch(/pushed/i);
    expect(t.writes()).toEqual([]);
  });
});
