import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, makeRepo, sh, tmp, write } from "./helpers.js";
import { prWorld, type PrWorld } from "./prWorld.js";

const BRANCH = "feature/1234-export-per-dag";

function setup(): { dir: string; world: PrWorld } {
  const { dir } = makeRepo();
  write(dir, ".azuredevops/pull_request_template.md", "## Beschrijving\n\n## Tests\n");
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-m", "chore: sjabloon"]);
  sh(dir, ["push", "origin", "main"]);
  sh(dir, ["checkout", "-b", BRANCH]);
  write(dir, "export.py", "print('per dag')\n");
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-m", "feat: export per dag"]);
  sh(dir, ["push", "origin", BRANCH]);
  const world = prWorld();
  world.prs.set(42, {
    pullRequestId: 42,
    status: "active",
    title: "Export per dag",
    description: "## Beschrijving\n\nDe export gaat per dag.\n\n## Tests\n\nNog niet uitgevoerd.\n",
    sourceRefName: `refs/heads/${BRANCH}`,
    targetRefName: "refs/heads/main",
    createdBy: { displayName: "Me" },
    reviewers: [],
    repository: { id: "repo-guid", name: "test-repo", project: { id: "proj-guid", name: "test-project" } },
  });
  return { dir, world };
}

async function run(dir: string, world: PrWorld, args: string[]): Promise<{ code: number; out: string; err: string }> {
  const { ctx, lines, errs } = ctxFor(dir, world.fn);
  const code = await main(args, ctx);
  return { code, out: lines.join("\n"), err: errs.join("\n") };
}

const readsPr42 = (world: PrWorld): boolean => world.calls.some((c) => c.method === "GET" && /pullrequests\/42$/.test(new URL(c.url).pathname));

describe("the PR number as a bare argument works for every command that takes --pr", () => {
  const png = (): string => {
    const p = join(tmp(), "rijen.png");
    writeFileSync(p, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    return p;
  };
  const rows: [string, (ref: string) => string[]][] = [
    ["pr show", (r) => ["pr", "show", r]],
    ["pr explain", (r) => ["pr", "explain", r]],
    ["pr checks", (r) => ["pr", "checks", r]],
    ["pr threads", (r) => ["pr", "threads", r]],
    ["pr changes", (r) => ["pr", "changes", r]],
    ["pr update", (r) => ["pr", "update", r, "--title", "Export per dag (v2)"]],
    ["pr fill", (r) => ["pr", "fill", r, "--dry-run"]],
    ["review show", (r) => ["review", "show", r, "--no-diff"]],
    ["comments get", (r) => ["comments", "get", r]],
    ["evidence add", (r) => ["evidence", "add", r, "--file", png()]],
  ];

  for (const [name, args] of rows) {
    it(`${name} 42, !42 and its link: PR 42`, async () => {
      for (const ref of ["42", "!42", "https://dev.azure.com/ferron-org/test-project/_git/test-repo/pullrequest/42"]) {
        const { dir, world } = setup();
        sh(dir, ["checkout", "main"]); // not on the PR's branch: only the argument can name it
        const r = await run(dir, world, args(ref));
        expect(r.err, `${name} ${ref}`).not.toMatch(/Unexpected argument|needs --pr|is required/);
        expect(r.code, `${name} ${ref}: ${r.err}`).toBe(0);
        expect(readsPr42(world), `${name} ${ref}`).toBe(true);
      }
    });
  }

  it("--pr given wins; an argument that is no PR reference is still refused with the usage", async () => {
    const { dir, world } = setup();
    world.prs.set(43, { ...world.prs.get(42), pullRequestId: 43 });
    const r = await run(dir, world, ["pr", "show", "--pr", "43", "--json"]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).id).toBe(43);
    const bad = await run(dir, world, ["pr", "checks", "export"]);
    expect(bad.code).toBe(1);
    expect(bad.err).toContain("Unexpected argument 'export'");
  });
});

describe("without a reference, the open pull request of the current branch", () => {
  for (const [name, args] of [
    ["pr show", ["pr", "show"]],
    ["pr checks", ["pr", "checks"]],
    ["review show", ["review", "show", "--no-diff"]],
  ] as [string, string[]][]) {
    it(`${name} uses the branch's PR`, async () => {
      const { dir, world } = setup();
      const r = await run(dir, world, args);
      expect(r.err).toBe("");
      expect(r.code).toBe(0);
      expect(r.out).toContain("42");
      expect(readsPr42(world)).toBe(true);
    });
  }

  it("a branch without an open PR: the answer says so and how to name one", async () => {
    const { dir, world } = setup();
    sh(dir, ["checkout", "main"]);
    for (const args of [["pr", "show"], ["pr", "checks"], ["review", "show"]]) {
      const r = await run(dir, world, args);
      expect(r.code).toBe(1);
      expect(r.err).toContain("no open pull request for branch 'main': pass --pr <number or link>");
    }
  });

  it("pr complete still needs the PR named", async () => {
    const { dir, world } = setup();
    const r = await run(dir, world, ["pr", "complete", "--auto"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("--pr is required");
    expect(world.calls.filter((c) => c.method !== "GET")).toEqual([]);
  });
});
