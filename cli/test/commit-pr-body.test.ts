import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main, commands } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, sh, tmp, write } from "./helpers.js";

const SUMMARY = "The exported report now includes all approved orders for the chosen day.";
const EXPLICIT = "The corrected export includes approved orders.";
const SUBJECT = "repair daily report";
const PROOF = "Input: three approved orders. Actual: three rows.";

function setup(existing?: unknown) {
  const { dir, bare } = makeRepo();
  sh(dir, ["config", "user.name", "Test"]);
  sh(dir, ["config", "user.email", "test@example.invalid"]);
  write(dir, ".azuredevops/pull_request_template.md", "## Summary\n\n## Tests\n\n## Required user actions\n");
  write(dir, ".agents/skills/_shared/references/team.yaml", "language: en\nrepositories:\n  - name: test-repo\n    defaultTarget: main\n");
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-m", "templates"]);
  sh(dir, ["push", "origin", "main"]);
  write(dir, "README.md", "Corrected daily report.\n");
  const post: any[] = [];
  const f = fakeFetch([
    { match: /pullrequests\?.*searchCriteria/, respond: () => ({ body: { value: existing ? [existing] : [] } }) },
    { method: "POST", match: /pullrequests\?/, respond: (c) => (post.push(c.body), { body: { pullRequestId: 42 } }) },
  ]);
  const t = ctxFor(dir, f.fn);
  const input = tmp();
  const run = (body: string, extra: string[] = []) => {
    write(input, "description.md", body);
    return main(["commit", "--pr", "--draft", "--subject", SUBJECT, "--body-file", join(input, "description.md"), ...extra], t.ctx, commands);
  };
  return { ...t, dir, bare, post, run, calls: f.calls };
}

describe("commit --pr --body-file combination", () => {
  it.each([
    [`## Summary\n${SUMMARY}\n\n## Tests\n${PROOF}`, [], SUMMARY],
    [`## Summary\n${SUMMARY}\n\n## Tests\n${PROOF}`, ["--summary-text", EXPLICIT], EXPLICIT],
    [`## Tests\n${PROOF}`, [], SUBJECT],
    [`## Summary\n-\n\n## Tests\n${PROOF}`, [], SUBJECT],
  ] as const)("uses the correct summary for %s / %j", async (body, extra, wanted) => {
    const t = setup();
    expect(await t.run(body, [...extra]), t.errs.join("\n")).toBe(0);
    expect(t.post).toHaveLength(1);
    const description = String(t.post[0].description);
    expect(description).toContain(`## Summary\n\n${wanted}`);
    expect(description).toContain(PROOF);
    expect(description.match(/^## Summary$/gm)).toHaveLength(1);
    if (wanted !== SUMMARY) expect(description).not.toContain(SUMMARY);
    expect(t.errs.join("\n")).not.toContain('section "Summary"');
  });

  it("refuses vague user actions before a branch, commit, test hook or push", async () => {
    const t = setup();
    const before = [sh(t.dir, ["show-ref"]), sh(t.bare, ["show-ref"]), sh(t.dir, ["status", "--porcelain"])];
    expect(await t.run(`## Summary\n${SUMMARY}\n\n## Tests\n${PROOF}\n\n## Required user actions\nVerify that everything works.`)).toBe(4);
    expect(t.errs.join("\n")).toContain('"Required user actions" is vague');
    expect(sh(t.dir, ["branch", "--show-current"])).toBe("main");
    expect([sh(t.dir, ["show-ref"]), sh(t.bare, ["show-ref"]), sh(t.dir, ["status", "--porcelain"])]).toEqual(before);
    expect(t.calls).toHaveLength(0);
    expect(t.post).toHaveLength(0);
  });

  it("prechecks an existing PR's target when it differs from the inferred one", async () => {
    const t = setup({ pullRequestId: 55, status: "active", isDraft: true, sourceRefName: "refs/heads/feature/daily-report", targetRefName: "refs/heads/staging" });
    // The local default omits actions, the existing draft's target template includes them. Neither a new
    // commit nor a push may occur before the actual target's template is checked.
    write(t.dir, ".azuredevops/pull_request_template.md", "## Summary\n\n## Tests\n");
    write(t.dir, ".azuredevops/pull_request_template/branches/staging.md", "## Required user actions\n");
    sh(t.dir, ["add", ".azuredevops"]);
    sh(t.dir, ["commit", "-m", "templates for different targets"]);
    sh(t.dir, ["checkout", "-b", "staging"]);
    sh(t.dir, ["push", "origin", "staging"]);
    sh(t.dir, ["checkout", "-b", "feature/daily-report"]);
    const before = [sh(t.dir, ["show-ref"]), sh(t.bare, ["show-ref"]), sh(t.dir, ["status", "--porcelain"])];
    expect(await t.run(`## Summary\n${SUMMARY}\n\n## Tests\n${PROOF}\n\n## Required user actions\nVerify that everything works.`)).toBe(4);
    expect(t.errs.join("\n")).toContain('"Required user actions" is vague');
    expect([sh(t.dir, ["show-ref"]), sh(t.bare, ["show-ref"]), sh(t.dir, ["status", "--porcelain"])]).toEqual(before);
    expect(t.calls.filter((c) => c.method !== "GET")).toHaveLength(0);
  });

  it("refuses an open PR's different explicit target before commit or push, and before PR create writes", async () => {
    const t = setup({ pullRequestId: 55, status: "active", isDraft: true, sourceRefName: "refs/heads/feature/daily-report", targetRefName: "refs/heads/main" });
    sh(t.dir, ["checkout", "-b", "feature/daily-report"]);
    const before = [sh(t.dir, ["show-ref"]), sh(t.bare, ["show-ref"]), sh(t.dir, ["status", "--porcelain"])];
    expect(await main(["commit", "--pr", "--target", "staging", "--subject", SUBJECT], t.ctx, commands)).toBe(1);
    expect(t.errs.join("\n")).toContain("PR !55 targets 'main', not 'staging'");
    expect(t.errs.join("\n")).toContain('dpek pr update --pr 55 --target "staging"');
    expect(await main(["pr", "create", "--target", "staging"], t.ctx, commands)).toBe(1);
    expect([sh(t.dir, ["show-ref"]), sh(t.bare, ["show-ref"]), sh(t.dir, ["status", "--porcelain"])]).toEqual(before);
    expect(t.calls.filter((c) => c.method !== "GET")).toHaveLength(0);
  });

  it("accepts concrete user actions and proof", async () => {
    const t = setup();
    expect(await t.run(`## Summary\n${SUMMARY}\n\n## Tests\n${PROOF}\n\n## Required user actions\n- In report.yml change max_rows from 10 -> 20.`), t.errs.join("\n")).toBe(0);
    expect(t.post[0].description).toContain("10 -> 20.");
  });
});
