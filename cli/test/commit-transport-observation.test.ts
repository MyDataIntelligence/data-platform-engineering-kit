import { chmodSync, existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { parseRemote } from "../src/lib/ado.js";
import { bindOrigin, bindPrPushTarget, checkPrPushTarget } from "../src/lib/prPushTarget.js";
import { observeSpawns } from "../src/lib/proc.js";
import { ctxFor, fakeFetch, makeRepo, sh, tmp, write } from "./helpers.js";

const BRANCH = "topic";
const SOURCE = "refs/heads/" + BRANCH;
const TEAM = "language: en\nrepositories:\n  - name: test-repo\n    defaultTarget: main\npullRequest:\n  tldr: false\n";
const ref = (repository: string, branch: string) => sh(repository, ["for-each-ref", "--format=%(objectname)", branch]);
const gitPath = (path: string) => path.replaceAll("\\", "/");

function publication(destinations: "default" | "separate" | "mirror" | "wrong-azure" | "changed") {
  const { dir, bare } = makeRepo();
  const second = join(tmp(), "mirror.git");
  sh(dir, ["clone", "--bare", bare, second]);
  sh(dir, ["switch", "-c", BRANCH]);
  write(dir, ".agents/skills/_shared/references/team.yaml", TEAM);
  write(dir, ".azuredevops/pull_request_template.md", "## Summary\n\n## Tests\n");
  write(dir, "README.md", "An expanded example.\n");
  if (destinations === "mirror") sh(dir, ["config", "--add", "remote.origin.pushurl", gitPath(bare)]);
  if (destinations === "separate" || destinations === "mirror") sh(dir, ["config", "--add", "remote.origin.pushurl", gitPath(second)]);
  if (destinations === "wrong-azure") sh(dir, ["config", "--add", "remote.origin.pushurl",
    "https://synthetic-user:synthetic-secret@dev.azure.com/ferron-org/test-project/_git/other-repo"]);
  // Verify a benign, standard local hook can still do its own work.
  write(dir, ".git/hooks/post-commit", "#!/bin/sh\nprintf '%s\\n' ran > .git/post-commit-observed\n");
  chmodSync(join(dir, ".git", "hooks", "post-commit"), 0o755);
  const aBefore = ref(bare, "refs/heads/main");
  const bBefore = ref(second, "refs/heads/main");
  const calls = fakeFetch([
    { match: /pullrequests\?.*searchCriteria/, respond: () => ({ body: { value: [] } }) },
    { method: "POST", match: /pullrequests\?/, respond: () => ref(bare, SOURCE)
      ? { body: { pullRequestId: 42, isDraft: true } }
      : { status: 400, body: { message: "Synthetic Azure target has no such source branch." } } },
    { method: "PATCH", match: /pullrequests\/42\/properties\?/, respond: () => ({ body: {} }) },
  ]);
  const { ctx, errs } = ctxFor(dir, calls.fn);
  const run = async (mode: "push" | "combined" | "create") => {
    const initialHead = sh(dir, ["rev-parse", "HEAD"]);
    if (mode === "create") {
      sh(dir, ["add", "."]);
      sh(dir, ["commit", "-m", "docs: Expand example"]);
    }
    const args = mode === "create" ? ["pr", "create", "--draft", "--summary-text", "Expanded the example."] :
      ["commit", mode === "combined" ? "--pr" : "--push", ...(mode === "combined" ? ["--draft"] : []),
        "--type", "docs", "--subject", "Expand example"];
    let remoteReads = 0;
    let pushTargetReads = 0;
    observeSpawns((program, argv) => {
      if (program !== "git" || argv[0] !== "remote" || argv[1] !== "get-url") return;
      remoteReads++;
      // A fixture-controlled change immediately before the final read, with
      // both candidate destinations strictly local and initially untouched.
      if (argv.includes("--push") && ++pushTargetReads === 2 && destinations === "changed")
        sh(dir, ["config", "remote.origin.pushurl", gitPath(second)]);
    });
    let rc: number;
    try {
      rc = await main([...args, "--json"], ctx);
    } finally {
      observeSpawns(undefined);
    }
    return {
      rc, errors: errs, head: sh(dir, ["rev-parse", "HEAD"]), initialHead, remoteReads,
      sourceAtA: ref(bare, SOURCE), sourceAtB: ref(second, SOURCE),
      basePreserved: ref(bare, "refs/heads/main") === aBefore && ref(second, "refs/heads/main") === bBefore,
      localHookRan: existsSync(join(dir, ".git", "post-commit-observed")),
      apiWrites: calls.calls.filter(c => c.method !== "GET").map(c => c.method),
    };
  };
  return run;
}

describe("PR push transport validation", () => {
  it.each(["push", "combined", "create"] as const)("publishes the observed SHA only to A (%s)", async mode => {
    const r = await publication("default")(mode);
    expect(r.rc, r.errors.join("\n")).toBe(0);
    expect(r.sourceAtA).toBe(r.head);
    expect(r.sourceAtB).toBe("");
    expect(r.basePreserved).toBe(true);
    if (process.platform !== "win32") expect(r.localHookRan).toBe(true);
    expect(r.apiWrites).toEqual(mode === "push" ? [] : ["POST", "PATCH"]);
    expect(r.remoteReads).toBe(mode === "push" ? 0 : 4);
  });

  it.each(["separate", "mirror", "wrong-azure"] as const)(
    "refuses an unbound destination for both PR routes (%s)", async destinations => {
      for (const mode of ["combined", "create"] as const) {
        const r = await publication(destinations)(mode);
        expect(r.rc).not.toBe(0);
        expect(r.errors.join("\n")).toContain("verify one origin push destination");
        expect(r.errors.join("\n")).not.toMatch(/synthetic-secret|https:\/\//);
        expect(r.sourceAtA).toBe("");
        expect(r.sourceAtB).toBe("");
        expect(r.basePreserved).toBe(true);
        expect(r.apiWrites).toEqual([]);
        if (mode === "combined") expect(r.head).toBe(r.initialHead);
      }
    },
  );

  it.each(["combined", "create"] as const)("stops a changed destination before any remote write (%s)", async mode => {
    const r = await publication("changed")(mode);
    expect(r.rc).not.toBe(0);
    expect(r.errors.join("\n")).toContain("destination changed");
    expect(r.sourceAtA).toBe("");
    expect(r.sourceAtB).toBe("");
    expect(r.basePreserved).toBe(true);
    expect(r.head).not.toBe(r.initialHead);
    expect(r.apiWrites).toEqual([]);
  });

  it.each(["separate", "mirror"] as const)("preserves an explicitly configured standalone push (%s)", async destinations => {
    const r = await publication(destinations)("push");
    expect(r.rc, r.errors.join("\n")).toBe(0);
    expect(r.sourceAtA).toBe(destinations === "mirror" ? r.head : "");
    expect(r.sourceAtB).toBe(r.head);
    expect(r.apiWrites).toEqual([]);
    expect(r.remoteReads).toBe(0);
  });
});

describe("read-only transport snapshots", () => {
  function routes(dir: string) {
    return sh(dir, ["remote", "-v"]).split("\n").filter(line => line.startsWith("origin\t"));
  }

  it("observes an unchanged destination across an unrelated marker and a separate changed snapshot", () => {
    const { dir, bare } = makeRepo();
    const mirror = join(tmp(), "mirror.git");
    sh(dir, ["clone", "--bare", bare, mirror]);
    const initial = routes(dir);
    const bound = bindPrPushTarget(dir, parseRemote("https://dev.azure.com/ferron-org/test-project/_git/test-repo"));
    write(dir, ".git/route-marker", "The transport configuration is unchanged.\n");
    expect(routes(dir)).toEqual(initial);
    expect(() => checkPrPushTarget(dir, bound)).not.toThrow();
    expect(initial).toEqual([
      `origin\t${gitPath(bare)} (fetch)`,
      `origin\t${gitPath(bare)} (push)`,
    ]);
    // This verifies the captures only. No push happens in either state.
    sh(dir, ["config", "remote.origin.pushurl", gitPath(mirror)]);
    expect(routes(dir)).toEqual([initial[0], `origin\t${gitPath(mirror)} (push)`]);
    expect(() => checkPrPushTarget(dir, bound)).toThrow("destination changed");
    expect(ref(bare, SOURCE)).toBe("");
    expect(ref(mirror, SOURCE)).toBe("");
  });

  it("rejects a changed local fetch transport even with one unchanged explicit push transport", () => {
    const { dir, bare } = makeRepo();
    const mirror = join(tmp(), "mirror.git");
    sh(dir, ["clone", "--bare", bare, mirror]);
    sh(dir, ["config", "remote.origin.pushurl", gitPath(bare)]);
    const expected = parseRemote("https://dev.azure.com/ferron-org/test-project/_git/test-repo");
    const bound = bindPrPushTarget(dir, expected);
    sh(dir, ["config", "remote.origin.url", gitPath(mirror)]);
    expect(() => checkPrPushTarget(dir, bound)).toThrow("destination changed");
    expect(() => bindPrPushTarget(dir, expected)).toThrow("verify one origin push destination");
    expect(ref(bare, SOURCE)).toBe("");
    expect(ref(mirror, SOURCE)).toBe("");
  });

  it.each([
    "https://azure-user@dev.azure.com/fixture-org/fixture-project/_git/fixture-repo",
    "ssh://git@ssh.dev.azure.com/v3/fixture-org/fixture-project/fixture-repo",
    "fixture-org@vs-ssh.visualstudio.com:v3/fixture-org/fixture-project/fixture-repo",
  ])("accepts a supported Azure spelling without networking", url => {
    const { dir } = makeRepo();
    const expected = parseRemote("https://dev.azure.com/fixture-org/fixture-project/_git/fixture-repo");
    sh(dir, ["config", "remote.origin.pushurl", url]);
    const gits: string[][] = [];
    observeSpawns((program, args) => { if (program === "git") gits.push(args); });
    try {
      checkPrPushTarget(dir, bindPrPushTarget(dir, expected));
    } finally {
      observeSpawns(undefined);
    }
    expect(gits).toEqual(Array(2).fill(["remote", "get-url", "--push", "--all", "origin"]));
  });

  it.each([
    "https://dev.azure.com/fixture-org/fixture-project/_git/fixture-repo?setting=ambiguous",
    "https://dev.azure.com/fixture-org/fixture-project/_git/fixture-repo#fragment",
    "https://azure-user:synthetic-secret@dev.azure.com/fixture-org/fixture-project/_git/fixture-repo",
    "http://dev.azure.com/fixture-org/fixture-project/_git/fixture-repo",
    "operator!alias@ssh.dev.azure.com:v3/fixture-org/fixture-project/fixture-repo",
  ])("refuses an ambiguous or unsupported Azure transport without echoing it", url => {
    const { dir } = makeRepo();
    const expected = parseRemote("https://dev.azure.com/fixture-org/fixture-project/_git/fixture-repo");
    sh(dir, ["config", "remote.origin.pushurl", url]);
    expect(() => bindPrPushTarget(dir, expected)).toThrow(/^cannot verify one origin push destination for this PR repository\./);
  });

  it("distinguishes real Azure repository identity from transport spelling without contacting either host", () => {
    const { dir } = makeRepo();
    const https = "https://dev.azure.com/fixture-org/fixture-project/_git/fixture-repo";
    const ssh = "git@ssh.dev.azure.com:v3/fixture-org/fixture-project/fixture-repo";
    sh(dir, ["config", "remote.origin.url", https]);
    sh(dir, ["config", "remote.origin.pushurl", ssh]);
    expect(routes(dir)).toEqual([`origin\t${https} (fetch)`, `origin\t${ssh} (push)`]);
    expect(parseRemote(https)).toEqual(parseRemote(ssh));
    const bound = bindPrPushTarget(dir, parseRemote(https));
    expect(bound.local).toBe(false);
    expect(() => checkPrPushTarget(dir, bound)).not.toThrow();
    expect(parseRemote(https)).not.toEqual(parseRemote(ssh.replace(/fixture-repo$/, "different-repo")));
  });

  it("verifies matching GitHub fetch and push origins for commit-only publication", () => {
    const { dir } = makeRepo();
    sh(dir, ["config", "remote.origin.url", "https://github.com/MyDataIntelligence/data-platform-engineering-kit.git"]);
    sh(dir, ["config", "remote.origin.pushurl", "git@github.com:MyDataIntelligence/data-platform-engineering-kit.git"]);
    expect(bindOrigin(dir)).toMatchObject({ push: "git@github.com:MyDataIntelligence/data-platform-engineering-kit.git", local: false });
    expect(() => checkPrPushTarget(dir, bindOrigin(dir))).not.toThrow();
    sh(dir, ["config", "remote.origin.pushurl", "git@github.com:another-owner/data-platform-engineering-kit.git"]);
    expect(() => bindOrigin(dir)).toThrow(/Cannot verify the origin repository/);
  });

  it.each([
    "http://github.com/owner/repo.git",
    "https://token@github.com/owner/repo.git",
    "https://github.com/owner/repo.git?redirect=other",
    "git@github.com:other-owner/repo.git",
    "git@github.com:owner/other-repo.git",
  ])("rejects unsafe or mismatched GitHub origin %s", url => {
    const { dir } = makeRepo();
    sh(dir, ["config", "remote.origin.url", "https://github.com/owner/repo.git"]);
    sh(dir, ["config", "remote.origin.pushurl", url]);
    expect(() => bindOrigin(dir)).toThrow(/Cannot verify the origin repository/);
  });
});
