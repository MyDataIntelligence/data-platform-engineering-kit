import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { gitSignInEnv } from "../src/lib/gitSignIn.js";
import { fetchFileHistory, fetchMissingFileVersions } from "../src/lib/partialClone.js";
import { observeSpawns } from "../src/lib/proc.js";
import { commands, main } from "../src/router.js";
import { ctxFor, fakeFetch, sh, tmp, write, type Route } from "./helpers.js";
import { makeNamedRepo, newParent } from "./parity-helpers.js";

/**
 * Functional: a clone dpek makes is light (only the files of the checked-out version; old versions come later), everything
 * that reads old versions still works, and dpek fetches the old versions of a file in one fetch, never one per version.
 * A team that does not want it switches it off in team.yaml.
 */
function world(extraFile = false) {
  const reposRoot = newParent();
  makeNamedRepo(reposRoot, "repo-a"); // tells dpek the organisation and where this PC keeps its clones
  const remote = makeNamedRepo(tmp(), "test-project");
  for (let i = 1; i <= 5; i++) {
    write(remote.dir, "README.md", `version ${i}\n`);
    if (extraFile) {
      write(remote.dir, "other [file].md", `other version ${i}\n`);
      sh(remote.dir, ["--literal-pathspecs", "add", "other [file].md"]);
    }
    sh(remote.dir, ["commit", "-qam", `docs: version ${i}`]);
  }
  if (extraFile) {
    // At HEAD~1 the README is unchanged from HEAD~2, but its blob is missing from this clone.
    write(remote.dir, "other [file].md", "other version 6\n");
    sh(remote.dir, ["commit", "-qam", "docs: another file"]);
    write(remote.dir, "README.md", "version 6\n");
    sh(remote.dir, ["commit", "-qam", "docs: one more version"]);
  }
  sh(remote.dir, ["push", "-q", "origin", "main"]);
  sh(remote.bare, ["config", "uploadpack.allowFilter", "true"]);
  sh(remote.bare, ["config", "uploadpack.allowAnySHA1InWant", "true"]);
  const url = `file:///${remote.bare.replace(/\\/g, "/").replace(/^\//, "")}`;
  const routes: Route[] = [
    { match: /dev\.azure\.com\/ferron-org\/_apis\/git\/repositories\?/, respond: () => ({ body: { value: [{ id: "t", name: "test-project", project: { name: "test-project" }, remoteUrl: url }] } }) },
  ];
  return { reposRoot, routes, home: tmp("dpek-home-"), env: { DPEK_COMMON_ROOTS: reposRoot, GIT_TERMINAL_PROMPT: "0" } };
}

const clone = async (w: ReturnType<typeof world>) => {
  const { fn } = fakeFetch(w.routes);
  const { ctx, lines, errs } = ctxFor(w.home, fn);
  Object.assign(ctx.env, w.env);
  const code = await main(["repos", "clone", "test-project"], ctx, commands);
  return { code, out: `${lines.join("\n")}\n${errs.join("\n")}`, dir: join(w.reposRoot, "test-project") };
};
const missingVersions = (dir: string) => sh(dir, ["rev-list", "--objects", "--missing=print", "--all"]).split("\n").filter((l) => l.startsWith("?")).length;

// Also check the process budget: one explicit batch fetch, and none on a repeat call.
function fetching(run: () => number) {
  const calls: string[][] = [];
  observeSpawns((command, args) => { if (command === "git") calls.push(args); });
  try {
    const count = run();
    return { count, fetches: calls.filter((args) => args.includes("fetch") && args.includes("--stdin")).length };
  } finally {
    observeSpawns(undefined);
  }
}

describe("lighter clones (git clone --filter=blob:none)", () => {
  it("a new clone has the checked-out files only; blame gets all old versions of a file in one fetch", async () => {
    const w = world();
    const r = await clone(w);
    expect(r.code, r.out).toBe(0);
    expect(sh(r.dir, ["config", "remote.origin.promisor"])).toBe("true");
    expect(existsSync(join(r.dir, "README.md"))).toBe(true);
    expect(sh(r.dir, ["status", "--porcelain"])).toBe("");
    expect(sh(r.dir, ["log", "--oneline"]).split("\n")).toHaveLength(6); // all commits are there
    expect(missingVersions(r.dir)).toBe(5); // the older README versions are not downloaded

    expect(fetching(() => fetchFileHistory(r.dir, "HEAD", "README.md"))).toEqual({ count: 5, fetches: 1 });
    expect(missingVersions(r.dir)).toBe(0);
    // blame now needs nothing from the server: with lazy fetching forbidden it still works
    const blame = spawnSync("git", ["blame", "--porcelain", "HEAD", "--", "README.md"], { cwd: r.dir, encoding: "utf8", env: { ...process.env, GIT_NO_LAZY_FETCH: "1" } });
    expect(blame.status, blame.stderr).toBe(0);
    expect(fetching(() => fetchFileHistory(r.dir, "HEAD", "README.md"))).toEqual({ count: 0, fetches: 0 });

    // a fetch of an old version inside any git command (blame, checkout) signs in like the clone did: no credential manager per fetch
    sh(r.dir, ["config", "remote.origin.url", "https://dev.azure.com/ferron-org/test-project/_git/test-project"]);
    const env = { DPEK_ADO_PAT: "synthetic-pat", DPEK_CONFIG_HOME: tmp("dpek-cfg-") };
    expect(gitSignInEnv(r.dir, ["blame", "README.md"], env)?.GIT_CONFIG_KEY_0).toBe("http.https://dev.azure.com/.extraHeader");
    expect(gitSignInEnv(r.dir, ["blame", "README.md"], { ...env, DPEK_GIT_SIGN_IN_WITH_DPEK_TOKEN: "0" })).toBeUndefined();
  });

  it("fetches requested revision paths including unchanged files, deduplicates IDs, and leaves unrelated versions missing", async () => {
    const r = await clone(world(true));
    expect(r.code, r.out).toBe(0);
    const before = missingVersions(r.dir);
    const old = sh(r.dir, ["rev-parse", "HEAD~1:README.md"]);
    expect(old).toBe(sh(r.dir, ["rev-parse", "HEAD~2:README.md"]));
    const objects = ["HEAD~1:README.md", "HEAD~2:README.md", "HEAD~3:other [file].md", "HEAD~1:README.md"];
    expect(fetching(() => fetchMissingFileVersions(r.dir, objects))).toEqual({ count: 2, fetches: 1 });
    expect(missingVersions(r.dir)).toBe(before - 2);
    expect(fetching(() => fetchMissingFileVersions(r.dir, objects))).toEqual({ count: 0, fetches: 0 });

    const oneMore = sh(r.dir, ["rev-parse", "HEAD~4:README.md"]);
    expect(fetching(() => fetchMissingFileVersions(r.dir, [oneMore, oneMore, old]))).toEqual({ count: 1, fetches: 1 });
    expect(missingVersions(r.dir)).toBe(before - 3);
    const remaining = missingVersions(r.dir);
    expect(fetching(() => fetchMissingFileVersions(r.dir, ["no-such:README.md", "HEAD:missing.txt", "", "--all", "HEAD:\n--all"]))).toEqual({ count: 0, fetches: 0 });
    expect(fetching(() => fetchMissingFileVersions(r.dir, []))).toEqual({ count: 0, fetches: 0 });
    expect(fetching(() => fetchFileHistory(r.dir, "no-such", "README.md"))).toEqual({ count: 0, fetches: 0 });
    expect(fetching(() => fetchFileHistory(r.dir, "HEAD", ""))).toEqual({ count: 0, fetches: 0 });
    expect(missingVersions(r.dir)).toBe(remaining);
    // The path-only history fetch does not fetch another file's missing versions.
    expect(fetching(() => fetchFileHistory(r.dir, "HEAD", "README.md"))).toEqual({ count: 4, fetches: 1 });
    expect(missingVersions(r.dir)).toBe(remaining - 4);
    expect(fetching(() => fetchFileHistory(r.dir, "HEAD", "other [file].md"))).toEqual({ count: remaining - 4, fetches: 1 });
    expect(missingVersions(r.dir)).toBe(0);
  });

  it("a missing revision path does not prevent a valid one from being fetched", async () => {
    const r = await clone(world());
    expect(r.code, r.out).toBe(0);
    expect(fetching(() => fetchMissingFileVersions(r.dir, ["no-such:README.md", "HEAD~1:README.md", "HEAD:absent.txt"]))).toEqual({ count: 1, fetches: 1 });
    expect(missingVersions(r.dir)).toBe(4);
  });

  it("team.yaml clones.fetchOldFileVersionsOnlyWhenNeeded: false makes a full clone", async () => {
    const w = world();
    write(w.home, ".agents/skills/_shared/references/team.yaml", "version: 1\nclones:\n  fetchOldFileVersionsOnlyWhenNeeded: false\n");
    const r = await clone(w);
    expect(r.code, r.out).toBe(0);
    expect(sh(r.dir, ["config", "--default", "", "remote.origin.promisor"])).toBe("");
    expect(missingVersions(r.dir)).toBe(0);
    expect(fetching(() => fetchFileHistory(r.dir, "HEAD", "README.md"))).toEqual({ count: 0, fetches: 0 });
    expect(fetching(() => fetchMissingFileVersions(r.dir, ["HEAD~1:README.md"]))).toEqual({ count: 0, fetches: 0 });
  });
});
