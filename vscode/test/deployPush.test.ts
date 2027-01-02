import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { commitOne, offlineSummary, pushOne } from "../src/bar/batch";
import { createPullRequests } from "../src/bar/createPrs";
import { planPushes, pushTarget, pushWithDeploy, requireLocalPush } from "../src/deployPush";
import { pushSet } from "../src/worktrees/service";
import { sh, write } from "./gitHelpers";

const branch = "feature/example";
const target = { supported: true, repo: "example", branch, workspace: "Example one" };
const fixture = (name = "one", supported = true) => {
  const path = mkdtempSync(join(tmpdir(), "deploy push "));
  sh(path, "init", "-q", "-b", branch);
  if (supported) write(path, "cicd/cd_pipeline.yaml", "trigger: none\n");
  write(path, "one.md", "# Initial\n");
  sh(path, "add", "-A");
  sh(path, "commit", "-qm", "base");
  return { path, name, branch, source: path };
};

describe("Deployment choice before a feature push", () => {
  it("cancels the whole batch before staging files or starting any worker", async () => {
    const repos = [fixture(), fixture("two")];
    const runner = vi.fn(async (_args: string[], _cwd: string) => JSON.stringify(target));
    const choice = vi.fn(async () => "cancel" as "local" | "cancel").mockResolvedValueOnce("local");
    write(repos[0].path, "other.md", "leave unstaged");
    const result = await planPushes(runner, repos, false, choice);
    expect(result).toBeUndefined();
    expect(runner.mock.calls).toEqual(repos.map(r => [["deploy", "status", "--json"], r.path]));
    expect(sh(repos[0].path, "status", "--porcelain").trim()).toBe("?? other.md");
    expect(sh(repos[0].path, "rev-list", "--count", "HEAD").trim()).toBe("1");
  });

  it("passes the exact workspace as one argument and lets the CLI stage only the selected files", async () => {
    const repo = fixture();
    const flags = await planPushes(async () => JSON.stringify(target), [repo], false, async () => "local");
    const git = vi.fn(async () => "");
    const cli = vi.fn(async () => JSON.stringify({ sha: "abc1234", files: 2, pushed: true }));
    const r = await commitOne(cli, { ...repo, files: ["one.md", "dir/two files.md"] }, "feat: change", true, git, flags);
    expect(r.ok).toBe(true);
    expect(git).not.toHaveBeenCalled();
    expect(cli.mock.calls).toEqual([[["commit", "--type", "feat", "--subject", "change", "--only", "one.md", "--only", "dir/two files.md",
      "--push", "--deploy", "local", "--confirm-workspace", target.workspace, "--json"], repo.path]]);
    await commitOne(cli, repo, "change", false, git, () => { throw new Error("never prompt on commit alone"); });
    expect(cli.mock.calls.at(-1)).toEqual([["commit", "--subject", "change", "--json"], repo.path]);
  });

  it("routes an existing commit through the same CLI for set push, individual push and PR creation", async () => {
    const r = fixture();
    const flags = (await planPushes(async () => JSON.stringify(target), [r], true, async () => "local"))!;
    const expected = ["--deploy", "local", "--confirm-workspace", target.workspace, "--marker-commit"];
    expect(flags(r.path)).toEqual(expected);
    const git = vi.fn(async () => { throw Error("unexpected direct push"); });
    const run = vi.fn(async () => JSON.stringify({ pushed: true, sha: "abc1234" }));
    const command = [["commit", "--push", ...expected, "--json"], r.path];
    const pushed = await pushOne(git, r, { deploy: { run, flags } });
    expect(pushed.line).toContain("Pushed abc1234");
    expect(run.mock.calls).toEqual([command]);
    run.mockClear();
    const results = await pushSet(git, { branch, schemaVersion: 1, slug: "example", folder: r.path, repos: [r], createdAt: "", updatedAt: "" }, "origin", { run, flags });
    expect(results[0].status).toBe("ok");
    expect(run.mock.calls).toEqual([command]);
    expect(git).not.toHaveBeenCalled();
    run.mockClear();
    run.mockResolvedValueOnce(JSON.stringify({ id: 12 }));
    const prs = await createPullRequests(run, [{ ...r, deploy: flags }], 42);
    expect(run.mock.calls[0]).toEqual([["pr", "create", "--work-item", "42", ...expected, "--json"], r.path]);
    expect(prs.results[0].id).toBe(12);
  });

  it("uses online without any marker, makes every later push choose again and rechecks the branch and commit", async () => {
    const r = fixture();
    const run = async () => JSON.stringify(target);
    const choose = vi.fn(async () => "online" as const);
    const flags = (await planPushes(run, [r], true, choose))!;
    expect(flags(r.path)).toEqual(["--deploy", "online"]);
    await planPushes(run, [r], true, choose);
    expect(choose).toHaveBeenCalledTimes(2);
    sh(r.path, "commit", "--allow-empty", "-qm", "advance");
    expect(() => flags(r.path)).toThrow("changed");
    await expect(planPushes(run, [r], false, choose, "other")).rejects.toThrow("origin");
    sh(r.path, "switch", "-qc", "feature/two");
    await expect(planPushes(run, [r], false, choose)).rejects.toThrow("moved");
    await expect(pushTarget(run, r.path, "feature/two")).rejects.toThrow("changed");
  });

  it("fails safely on an old CLI or uncertain response and leaves unrelated pushes alone", async () => {
    const unsupported = fixture("other", false);
    const repo = fixture();
    const old = vi.fn(async () => { throw new Error("unknown command 'deploy'"); });
    expect(await pushTarget(old, unsupported.path, branch)).toBeUndefined();
    expect(await pushTarget(old, repo.path, "docs")).toBeUndefined();
    expect(old).not.toHaveBeenCalled();
    await expect(pushTarget(old, repo.path, branch)).rejects.toThrow("1.8.0");
    await expect(pushWithDeploy(async () => "{}", repo.path, ["--deploy", "online"])).rejects.toThrow("remote");
    expect(await pushWithDeploy(async () => '{"pushed":false}', repo.path, ["--deploy", "online"])).toBe("Nothing to push.");
    const run = vi.fn(async () => { throw Error("Could not resolve host. token=hide"); });
    const failed = await pushOne(async () => "", repo, { deploy: { run, flags: () => ["--deploy", "online"] } });
    expect(failed.line).toContain("Verify the remote");
    expect(failed.line).not.toContain("hide");
    expect(offlineSummary("Push", [failed])).toBeUndefined();
    expect(run).toHaveBeenCalledOnce();
  });

  it("does not bypass the deployment decision when the tracked pipeline has been deleted locally", async () => {
    const repo = fixture();
    sh(repo.path, "rm", "-q", "cicd/cd_pipeline.yaml");
    const run = vi.fn(async () => JSON.stringify({ ...target, supported: false }));
    await expect(planPushes(run, [repo], true, async () => "online")).rejects.toThrow("pipeline");
    expect(sh(repo.path, "status", "--porcelain").trim()).toBe("D  cicd/cd_pipeline.yaml");
    expect(run).not.toHaveBeenCalled();
  });

  it("does not report success for a deployment push with an incomplete response", async () => {
    const repo = fixture();
    for (const json of ["{}", '{"pushed":true}', '{"pushed":false,"sha":"abc1234"}', '{"sha":"oops","pushed":true}']) {
      const result = await commitOne(async () => json, repo, "fix: edit", true, undefined, () => ["--deploy", "online"]);
      expect(result.ok).toBe(false);
      expect(result.verifyRemote).toBe(true);
    }
    await expect(pushWithDeploy(async () => '{"pushed":true}', repo.path, ["--deploy", "online"])).rejects.toThrow("remote");
  });

  it("keeps a remote feature edit out of the push path when the pipeline is present or changes", async () => {
    const remote = { branch, project: "example", repo: "one", baseCommit: "f".repeat(40) };
    const run = vi.fn(async () => "{}");
    await expect(requireLocalPush(run, "repo", remote, ["/cicd/cd_pipeline.yaml"])).rejects.toThrow("commit --push");
    expect(run).not.toHaveBeenCalled();
    await expect(requireLocalPush(run, "repo", remote, ["other.yaml"])).rejects.toThrow("commit --push");
    expect(run.mock.calls[0]).toEqual([expect.arrayContaining(["commit:" + remote.baseCommit, "/cicd/cd_pipeline.yaml"]), "repo"]);
    const missing = async () => { throw new Error('{"error":{"kind":"notFound","message":"No such file"}}'); };
    await expect(requireLocalPush(missing, "repo", remote, ["other.yaml"])).resolves.toBeUndefined();
    await expect(requireLocalPush(async () => { throw Error("Cannot read"); }, "repo", remote, [])).rejects.toThrow("Cannot read");
  });
});
