import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseCommitArgs } from "../src/commands/commit.js";
import { parseCreateArgs } from "../src/commands/pr.js";
import { main } from "../src/router.js";
import { commitChanges } from "../src/lib/commit.js";
import type { Push } from "../src/lib/deploy/push.js";
import { begin, checkRange, deploymentMessage, hasSkip, pushCandidate } from "../src/lib/deploy/push.js";
import { fixture } from "./deploy-fixtures.js";
import { sh, write } from "./helpers.js";

describe("feature push decision", () => {
  it.each(["commit --push", "commit --pr", "pr create"])("refuses repeated push choices on %s", route => {
    const parse = (args: string[]) => route === "pr create" ? parseCreateArgs(args) :
      parseCommitArgs([route === "commit --pr" ? "--pr" : "--push", ...args]);
    for (const args of [
      ["--deploy=cancel", "--deploy", "online"], ["--deploy", "local", "--deploy=online"],
      ["--deploy", "cancel", "--deploy", "local"], ["--deploy=online", "--deploy=online"],
    ]) expect(() => parse(args)).toThrow(/--deploy only once/);
    expect(() => parse(["--deploy=local", "--confirm-workspace=A", "--confirm-workspace", "B"]))
      .toThrow(/--confirm-workspace only once/);
    expect(() => parse(["--deploy", "online", "--definition", "12", "--definition=13"]))
      .toThrow(/--definition only once/);
    expect(() => parse(["--deploy=local", "--marker-commit", "--marker-commit"])).toThrow(/--marker-commit only once/);
  });

  it("keeps a single choice, repeated files and literal option text in a subject or PR title", () => {
    expect(parseCommitArgs(["--push", "--deploy=online", "--definition", "12", "--only", "a", "--only=b", "--subject=--deploy=local"]).values)
      .toMatchObject({ deploy: "online", definition: "12", only: ["a", "b"], subject: "--deploy=local" });
    expect(parseCommitArgs(["--pr", "--deploy", "cancel", "--", "--deploy=online"]).values)
      .toMatchObject({ deploy: "cancel", subject: "--deploy=online" });
    expect(parseCreateArgs(["--draft", "--deploy=local", "--confirm-workspace", "Fabric orders topic", "--marker-commit", "--title=--deploy=cancel"]))
      .toMatchObject({ draft: true, deploy: "local", "confirm-workspace": "Fabric orders topic", "marker-commit": true, title: "--deploy=cancel" });
  });

  it("tracks the remote branch after publishing a pinned SHA for the first time", async () => {
    const { ctx, t, git, api, bare } = fixture();
    const deployment = { target: t, mode: "online", guard: () => {}, check: async () => {}, marker: () => false,
      confirm: async (head: string, success: boolean) => {
        expect(head).toBe(t.head);
        expect(success).toBe(true);
        return true;
      } } as unknown as Push;
    expect(git("for-each-ref", "--format=%(upstream)", "refs/heads/" + t.branch)).toBe("");
    await commitChanges({ ...ctx, deployment }, { push: true, json: true });
    expect(sh(bare, ["rev-parse", "refs/heads/" + t.branch])).toBe(t.head);
    expect(git("for-each-ref", "--format=%(upstream)", "refs/heads/" + t.branch)).toBe("refs/remotes/origin/" + t.branch);
    expect(git("config", "--get", "branch." + t.branch + ".remote")).toBe("origin");
    expect(git("config", "--get", "branch." + t.branch + ".merge")).toBe("refs/heads/" + t.branch);
    expect(api.calls).toEqual([]);
  });
  it.each(["[ci skip]", "[SKIP CI]", "[skip azp]", "[azpipelines skip]", "[skip azurepipelines]", "skip-checks: true", "***NO_CI***"])(
    "normalises %s to a single local marker and refuses any marker online", marker => {
      const raw = "Example " + marker + " [skip ci]";
      expect(hasSkip(marker)).toBe(true);
      expect(deploymentMessage(raw, "local")).toBe("Example [skip ci]");
      expect(() => deploymentMessage(raw, "online")).toThrow(/skips/);
      expect(deploymentMessage(raw)).toBe(raw);
    });
  it("checks the outgoing range and post-hook message after a rewrite and detects non-fast-forward history", () => {
    const { git, t } = fixture();
    git("commit", "--allow-empty", "-qm", "Old [skip azp]");
    git("commit", "--allow-empty", "-qm", "New");
    const head = git("rev-parse", "HEAD");
    expect(() => checkRange(t, t.head, head, "online", true)).toThrow(/skip Azure CI/);
    expect(() => checkRange(t, t.head, head, "local", true)).toThrow(/exactly one/);
    git("commit", "--allow-empty", "-qm", "Marker [skip ci]");
    checkRange(t, t.head, git("rev-parse", "HEAD"), "local", true);
    git("commit", "--allow-empty", "-qm", "hook [skip ci] [ci skip]");
    expect(() => checkRange(t, t.head, git("rev-parse", "HEAD"), "local", true)).toThrow(/exactly one/);
    expect(() => checkRange(t, git("rev-parse", "helpers"), head, "local", false)).toThrow(/history differs/);
  });
  it("asks on push, selected, staged, push-only and PR routes before touching the index, branch, remote or service", async () => {
    const { ctx, dir, t, bare, git, api, lines } = fixture();
    write(dir, "draft.json", "draft");
    write(dir, "extra.json", "extra");
    git("add", "draft.json");
    const state = () => [git("status", "--porcelain"), git("rev-parse", "HEAD"), readFileSync(join(dir, ".git", "index")), sh(bare, ["show-ref"])];
    const snapshot = state();
    const commit = ["commit", "--type", "fix", "--subject", "Example"];
    for (const flags of [["commit", "--push"], [...commit, "--push"], [...commit, "--push", "--no-add"], [...commit, "--push", "--only", "draft.json"],
      [...commit, "--pr", "--draft"], ["pr", "create", "--draft"]]) {
      lines.length = 0;
      const code = await main([...flags, "--json"], ctx);
      expect(code, flags.join(" ")).not.toBe(0);
      expect(JSON.parse(lines.at(-1)!)).toMatchObject({ kind: "deploymentChoiceRequired", choices: ["local", "online", "cancel"],
        targets: [{ repo: t.repo, branch: t.branch, workspace: t.workspace }] });
      expect(await main([...flags, "--json", "--deploy", "cancel"], ctx)).toBe(0);
      expect(JSON.parse(lines.at(-1)!)).toMatchObject({ cancelled: true, pushed: false });
      expect(state()).toEqual(snapshot);
    }
    await main([...commit, "--push", "--dry-run", "--json"], ctx);
    expect(state()).toEqual(snapshot);
    expect(api.calls).toEqual([]);
  });
  it("blocks check bypasses and mismatched deployment switches", async () => {
    const { ctx, t, api, dir, git } = fixture();
    await expect(begin(ctx, { deploy: "auto" }, true)).rejects.toThrow(/local, online or cancel/);
    await expect(begin(ctx, { deploy: "online", "marker-commit": true }, true)).rejects.toThrow(/only/);
    await expect(begin(ctx, { deploy: "local", "confirm-workspace": "wrong" }, true)).rejects.toThrow(/confirm-workspace/);
    await expect(begin(ctx, { deploy: "online", "skip-hooks": "check" }, true)).rejects.toThrow(/checks/);
    await expect(begin(ctx, { deploy: "local", "no-verify": true }, true)).rejects.toThrow(/checks/);
    await expect(begin(ctx, { deploy: "local" }, false, t.branch)).rejects.toThrow(/online CD/);
    expect(pushCandidate(dir)?.workspace).toBe(t.workspace);
    git("switch", "-q", "main");
    expect(pushCandidate(dir)).toBeUndefined();
    expect(await begin(ctx, {}, false)).toBe(ctx);
    expect(api.calls).toEqual([]);
  });
  it("requires a single decision for the entire multi-repository set before touching either repository", async () => {
    const { ctx, dir, t, git, lines, api } = fixture();
    const other = fixture();
    other.git("remote", "set-url", "origin", "https://dev.azure.com/ferron-org/test-project/_git/second");
    write(dirname(dir), ".dpek-set.json", JSON.stringify({ story: 42, branch: t.branch, repos: [{ name: t.repo, path: dir, source: dir }, { name: "second", path: other.dir, source: other.dir }] }));
    for (const repo of [dir, other.dir]) write(repo, "new.txt", "content");
    const args = ["commit", "--type", "fix", "--subject", "Example", "--push", "--all-repos", "--json"];
    expect(await main(args, ctx)).not.toBe(0);
    expect(JSON.parse(lines.at(-1)!).targets.map((v: any) => v.repo)).toEqual([t.repo, "second"]);
    expect(await main([...args, "--deploy", "cancel"], ctx)).toBe(0);
    expect(git("rev-parse", "HEAD")).toEqual(t.head);
    expect(other.git("rev-parse", "HEAD")).toEqual(other.t.head);
    expect(api.calls).toEqual([]);
  });
  it("shows the same planned branch for a positional and named subject before a set PR", async () => {
    const { ctx, dir, t, git, lines, api } = fixture();
    git("switch", "-q", "-c", "develop");
    write(dirname(dir), ".dpek-set.json", JSON.stringify({ story: 42, branch: "develop", repos: [{ name: t.repo, path: dir, source: dir }] }));
    write(dir, "new.txt", "content");
    for (const subject of [["--subject", "rename routes"], ["rename", "routes"]]) {
      const args = ["commit", "--pr", "--all-repos", "--json", ...subject];
      expect(await main(args, ctx)).not.toBe(0);
      expect(JSON.parse(lines.at(-1)!)).toMatchObject({ kind: "deploymentChoiceRequired", targets: [{ branch: "feature/rename-routes" }] });
      expect(await main([...args, "--deploy", "cancel"], ctx)).toBe(0);
      expect(JSON.parse(lines.at(-1)!)).toMatchObject({ cancelled: true, pushed: false, targets: [{ branch: "feature/rename-routes" }] });
      expect(git("branch", "--show-current")).toBe("develop");
      expect(git("rev-parse", "HEAD")).toBe(t.head);
      expect(git("status", "--porcelain")).toBe("?? new.txt");
    }
    expect(api.calls).toEqual([]);
  });
  it("keeps a commit without push local and free of skip markers", async () => {
    const { ctx, dir, git, t, lines, errs, api } = fixture();
    write(dir, "local.json", "{}");
    const code = await main(["commit", "--subject", "Example", "--type", "fix", "--story", "42", "--json"], ctx);
    expect(code, errs.join(" ")).toBe(0);
    expect(git("rev-parse", "HEAD")).not.toBe(t.head);
    expect(git("log", "-1", "--format=%B")).not.toMatch(/skip ci/i);
    expect(lines.join(" ")).not.toMatch(/deploymentChoice/);
    expect(api.calls).toEqual([]);
  });
});
