import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { restoreOwnBackticks } from "../src/lib/prNoise.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, sh, tmp } from "./helpers.js";

// PR text that went through a double-quoted PowerShell string: "`az ...`" arrives as BEL + "z ..." (`a is the bell), "`flake8`" as
// form feed + "lake8`"; "`dpek ...`" arrives as "dpek ...`" (`d is no escape: the backtick alone is lost, and put back for dpek's own name)
const PR_BASE = "/ferron-org/test-project/_apis/git/repositories/test-repo/pullrequests";
const existing = {
  pullRequestId: 42,
  title: "t",
  status: "active",
  description: "## Beschrijving\n\nEerste.\n\n## Tests\n\nn.v.t.\n",
  sourceRefName: "refs/heads/feature/1234-zoekfunctie",
  targetRefName: "refs/heads/main",
};

function world() {
  const dir = tmp();
  sh(dir, ["init", "-b", "main"]);
  sh(dir, ["config", "remote.origin.url", "https://dev.azure.com/ferron-org/test-project/_git/test-repo"]);
  const { fn, calls } = fakeFetch([
    { match: new RegExp(PR_BASE + "/42\\?"), respond: () => ({ body: existing }) },
    { method: "PATCH", match: new RegExp(PR_BASE + "/42\\?"), respond: c => ({ body: { pullRequestId: 42, ...c.body } }) },
  ]);
  return { dir, fn, calls };
}

describe("PR text a shell changed", () => {
  it("refuses text whose code formatting PowerShell cut off, and sends nothing", async () => {
    const { dir, fn, calls } = world();
    const { ctx, errs } = ctxFor(dir, fn);
    const code = await main(["pr", "update", "--pr", "42", "--section", "Beschrijving", "--append-text", "Exporteer met \u0007z export."], ctx);
    expect(code).not.toBe(0);
    expect(errs.join("\n")).toMatch(/--append-file|--body-file/);
    expect(calls.some((c) => c.method === "PATCH")).toBe(false);
    // the same for another tool's name: "`git export`" lost its first backtick (`g is no escape)
    const second = ctxFor(dir, fn);
    expect(await main(["pr", "update", "--pr", "42", "--section", "Beschrijving", "--append-text", "Exporteer met git export`."], second.ctx)).not.toBe(0);
    expect(second.errs.join("\n")).toMatch(/code formatting is cut off/);
    expect(calls.some((c) => c.method === "PATCH")).toBe(false);
  });

  it("puts the opening backtick back for dpek's own commands: \"`dpek export`\" arrived as \"dpek export`\"", async () => {
    const { dir, fn, calls } = world();
    const { ctx, errs } = ctxFor(dir, fn);
    expect(await main(["pr", "update", "--pr", "42", "--section", "Beschrijving", "--append-text", "Exporteer met dpek export` en daarna dpek pr update`."], ctx)).toBe(0);
    expect(errs).toEqual([]);
    expect(calls.find((c) => c.method === "PATCH")!.body.description).toContain("Exporteer met `dpek export` en daarna `dpek pr update`.");
    // whole code is never touched; the word in a sentence before real code is no lost opening
    expect(restoreOwnBackticks("Use dpek for `x` and `dpek pr create`.")).toBe("Use dpek for `x` and `dpek pr create`.");
    expect(restoreOwnBackticks("Run dpek status (`--json` for JSON).")).toBe("Run dpek status (`--json` for JSON).");
    expect(restoreOwnBackticks("```\ndpek export`\n```")).toBe("```\ndpek export`\n```");
    // a line that stays broken after the repair is left as it came, and refused
    expect(restoreOwnBackticks("dpek export` and `git")).toBe("dpek export` and `git");
  });

  it("checks text from a file too: the restored `flake8` is process noise", async () => {
    const { dir, fn, calls } = world();
    const f = join(dir, "tests.md");
    writeFileSync(f, "Ran \u000clake8`: alles groen.\n", "utf8");
    const { ctx, errs } = ctxFor(dir, fn);
    const code = await main(["pr", "update", "--pr", "42", "--section", "Tests", "--replace-file", f], ctx);
    expect(code).not.toBe(0);
    expect(errs.join("\n")).toMatch(/process noise/);
    expect(calls.some((c) => c.method === "PATCH")).toBe(false);
  });

  it("keeps text with intact code formatting as written", async () => {
    const { dir, fn, calls } = world();
    const { ctx } = ctxFor(dir, fn);
    expect(await main(["pr", "update", "--pr", "42", "--section", "Beschrijving", "--append-text", "Exporteer met `dpek export`."], ctx)).toBe(0);
    expect(calls.find((c) => c.method === "PATCH")!.body.description).toContain("Exporteer met `dpek export`.");
  });
});
