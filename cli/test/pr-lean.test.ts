import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { noisyLines } from "../src/lib/prNoise.js";
import { commands, main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, sh, tmp, write, type Route } from "./helpers.js";

// a team template with one own required section: the CLI must keep to exactly these headings
const TEMPLATE = `## Summary

## Release metadata

## Tests

## Related
`;
const PR_BASE = "/ferron-org/test-project/_apis/git/repositories/test-repo/pullrequests";

function setup() {
  const { dir } = makeRepo();
  write(dir, ".azuredevops/pull_request_template.md", TEMPLATE);
  write(dir, ".agents/skills/_shared/references/team.yaml", "repositories:\n  - name: test-repo\n    defaultTarget: main\n");
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-m", "chore: templates"]);
  sh(dir, ["push", "origin", "main"]);
  sh(dir, ["checkout", "-b", "feature/export"]);
  write(dir, "export.py", "print('x')\n");
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-m", "feat: export"]);
  return dir;
}

const routes = (posted: any[]): Route[] => [
  { match: new RegExp(PR_BASE + "\\?.*searchCriteria"), respond: () => ({ body: { value: [] } }) },
  { method: "POST", match: new RegExp(PR_BASE + "\\?"), respond: (c) => (posted.push(c.body), { body: { pullRequestId: 7 } }) },
];

const body = (text: string) => {
  const f = join(tmp(), "body.md");
  writeFileSync(f, text, "utf8");
  return f;
};

const NOISE = "## Summary\nAdds the export.\n\n## Release metadata\nVersion 2.\n\n## Description\nMore.\n\n## Verification\n- 253 focused tests passed\n\n## Rollout and dependencies\nNone.\n";

describe("pr create keeps to the team template", () => {
  it("leaves out headings the template does not have and says so; the template's own section stays", async () => {
    const dir = setup();
    const posted: any[] = [];
    const { ctx, errs, lines } = ctxFor(dir, fakeFetch(routes(posted)).fn);
    const clean = "## Summary\nAdds the export.\n\n## Release metadata\nVersion 2.\n\n## Description\nMore.\n\n## Rollout and dependencies\nNone.\n";
    expect(await main(["pr", "create", "--body-file", body(clean)], ctx, commands)).toBe(0);
    const d: string = posted[0].description;
    expect(d).toContain("## Release metadata\n\nVersion 2.");
    expect(d).not.toContain("## Description");
    expect(d).not.toContain("## Rollout and dependencies");
    expect(errs.join("\n")).toContain('section "Description" is not in the team template; left out');
    expect(errs.join("\n")).toContain('section "Rollout and dependencies" is not in the team template; left out');
    expect(lines[0]).toContain("left out (not in the team template): Description, Rollout and dependencies");
  });

  it("--as-is keeps the extra sections and skips the noise check", async () => {
    const dir = setup();
    const posted: any[] = [];
    const { ctx, errs } = ctxFor(dir, fakeFetch(routes(posted)).fn);
    expect(await main(["pr", "create", "--as-is", "--body-file", body(NOISE)], ctx, commands)).toBe(0);
    expect(posted[0].description).toContain("## Verification");
    expect(errs).toEqual([]);
  });

  it("refuses unit-test counts and environment problems before anything is sent", async () => {
    const dir = setup();
    const posted: any[] = [];
    const f = fakeFetch(routes(posted));
    const { ctx, errs } = ctxFor(dir, f.fn);
    expect(await main(["pr", "create", "--body-file", body("## Summary\nAdds the export.\n\n## Tests\n253 focused tests passed; the pre-push run exposed Git-environment isolation problems.\n")], ctx, commands)).toBe(4);
    expect(errs.join("\n")).toContain("process noise");
    expect(errs.join("\n")).toContain("--as-is");
    expect(posted).toEqual([]);
  });

  it("without a Tests body the honest 'Not run yet.' line is used", async () => {
    const dir = setup();
    const posted: any[] = [];
    const { ctx } = ctxFor(dir, fakeFetch(routes(posted)).fn);
    expect(await main(["pr", "create", "--summary-text", "Adds the export."], ctx, commands)).toBe(0);
    expect(posted[0].description).toContain("## Tests\n\nNot run yet.");
  });
});

describe("noise lint", () => {
  it("catches counts, PATH and environment messages, started runs without outcome, coordination", () => {
    for (const l of [
      "253 focused tests passed",
      "All unit tests passed",
      "12/12 tests",
      "dpek dbt impact could not run because dbt was not on PATH",
      "the pre-push run exposed Git-environment isolation problems",
      "an integration run was started; the result is not yet known",
      "coordinated with the sub-agents",
    ])
      expect(noisyLines(`## Tests\n${l}\n`), l).toHaveLength(1);
  });

  it("lets functional results, the not-run line and the commit list through", () => {
    expect(noisyLines("## Tests\n| Export of an empty invoice | passed (pipeline run 123) |\nNot run yet.\n\n## Commits\n- fix: 5 tests passed in the old suite (abc)\n")).toEqual([]);
    expect(noisyLines("## Summary\nThe export no longer crashes on empty invoices; users re-run their jobs.\n")).toEqual([]);
  });
});

describe("pr update keeps to the headings of the PR and the template", () => {
  const existing = {
    pullRequestId: 42,
    title: "t",
    status: "active",
    description: "## Summary\n\nFirst.\n\n## Tests\n\nNot run yet.\n",
    sourceRefName: "refs/heads/feature/x",
    targetRefName: "refs/heads/main",
  };
  const upd = (patched: any[]): Route[] => [
    { match: new RegExp(PR_BASE + "/42\\?"), respond: () => ({ body: existing }) },
    { method: "PATCH", match: new RegExp(PR_BASE + "/42\\?"), respond: (c) => (patched.push(c.body), { body: { pullRequestId: 42, ...c.body } }) },
  ];
  const repo = () => {
    const dir = tmp();
    sh(dir, ["init", "-b", "main"]);
    sh(dir, ["config", "remote.origin.url", "https://dev.azure.com/ferron-org/test-project/_git/test-repo"]);
    return dir;
  };

  it("a body-file section that is not in the PR is left out with a warning; the others are merged", async () => {
    const dir = repo();
    const patched: any[] = [];
    const { ctx, errs } = ctxFor(dir, fakeFetch(upd(patched)).fn);
    expect(await main(["pr", "update", "--pr", "42", "--body-file", body("## Tests\nExport of an empty invoice: passed.\n\n## Verification\nExtra.\n")], ctx, commands)).toBe(0);
    expect(patched[0].description).toContain("Export of an empty invoice: passed.");
    expect(patched[0].description).not.toContain("Verification");
    expect(errs.join("\n")).toContain('section "Verification" is not in the team template; left out');
  });

  it("a body with only unknown sections updates nothing; --section with an unknown heading is refused", async () => {
    const dir = repo();
    const patched: any[] = [];
    const a = ctxFor(dir, fakeFetch(upd(patched)).fn);
    expect(await main(["pr", "update", "--pr", "42", "--body-file", body("## Rollout\nx\n")], a.ctx, commands)).toBe(1);
    expect(a.errs.join("\n")).toContain("nothing updated");
    const b = ctxFor(dir, fakeFetch(upd(patched)).fn);
    expect(await main(["pr", "update", "--pr", "42", "--section", "Rollout", "--append-text", "x"], b.ctx, commands)).toBe(1);
    expect(b.errs.join("\n")).toContain('section "Rollout" is not in the team template or in this PR');
    expect(patched).toEqual([]);
  });

  it("refuses unit-test counts in an update", async () => {
    const dir = repo();
    const patched: any[] = [];
    const { ctx, errs } = ctxFor(dir, fakeFetch(upd(patched)).fn);
    expect(await main(["pr", "update", "--pr", "42", "--section", "Tests", "--append-text", "253 unit tests passed"], ctx, commands)).toBe(4);
    expect(errs.join("\n")).toContain("process noise");
    expect(patched).toEqual([]);
  });
});


describe("pr update preserves the existing Tests/Testen heading", () => {
  const note = "Handmatig getest: [rapport](https://example.invalid/report-42).";
  const original = "## Samenvatting\n\nExporteert facturen.\n\n## Wijzigingen\n\nCSV-indeling toegevoegd.\n\n## Testen\n\nUnit-test gedraaid.\n\n## Commits\n\n- Bestaande commit\n\n## Gerelateerde PR's\n\nn.v.t.\n";
  const world = (description: string, template?: string) => {
    const { dir } = makeRepo();
    write(dir, ".agents/skills/_shared/references/team.yaml", "pullRequest:\n  tldr: false\n");
    if (template) {
      write(dir, ".azuredevops/pull_request_template.md", template);
      sh(dir, ["add", "."]);
      sh(dir, ["commit", "-m", "chore: template"]);
      sh(dir, ["push", "origin", "main"]);
    }
    const patched: Record<string, unknown>[] = [];
    const existing = { pullRequestId: 42, title: "Export invoices", status: "active", description, sourceRefName: "refs/heads/feature/export", targetRefName: "refs/heads/main", workItemRefs: [{ id: "7" }] };
    const f = fakeFetch([
      { match: new RegExp(PR_BASE + "/42\\?"), respond: () => ({ body: existing }) },
      { method: "PATCH", match: new RegExp(PR_BASE + "/42\\?"), respond: (c) => (patched.push(c.body as Record<string, unknown>), { body: { pullRequestId: 42, ...c.body } }) },
    ]);
    return { ...ctxFor(dir, f.fn), patched, f };
  };

  it("appends the benchmark evidence once under Testen, even when the target template has Tests", async () => {
    const w = world(original, "## Samenvatting\n\n## Tests\n");
    expect(await main(["pr", "update", "--pr", "42", "--section", "Tests", "--append-file", body(note)], w.ctx, commands)).toBe(0);
    expect(w.patched).toEqual([{ description: original.replace("Unit-test gedraaid.", "Unit-test gedraaid.\n\n" + note) }]);
    expect(w.lines.join("\n")).toContain("section Testen");
  });

  it("uses the English heading when it exists and the Dutch name was requested", async () => {
    const description = original.replace("## Testen", "## Tests");
    const w = world(description);
    expect(await main(["pr", "update", "--pr", "42", "--section", "testen", "--append-text", note], w.ctx, commands)).toBe(0);
    expect(w.patched).toEqual([{ description: description.replace("Unit-test gedraaid.", "Unit-test gedraaid.\n\n" + note) }]);
  });

  it("an exact PR heading wins when both names exist", async () => {
    const description = original + "\n## Tests\n\nSeparate English test evidence.\n";
    const w = world(description);
    expect(await main(["pr", "update", "--pr", "42", "--section", "Tests", "--replace-text", note], w.ctx, commands)).toBe(0);
    expect(w.patched).toEqual([{ description: description.replace("Separate English test evidence.", note) }]);
  });

  it("an earlier qualified heading cannot receive evidence intended for the exact alias", async () => {
    const description = original.replace("## Testen", "## Testen (integration)\n\nIntegration results.\n\n## Testen");
    const w = world(description);
    expect(await main(["pr", "update", "--pr", "42", "--section", "Tests", "--append-text", note], w.ctx, commands)).toBe(0);
    expect(w.patched).toEqual([{ description: description.replace("Unit-test gedraaid.", "Unit-test gedraaid.\n\n" + note) }]);
  });

  it("adds the target template's exact translated heading if the PR has no general test section", async () => {
    const description = "## Samenvatting\n\nExporteert facturen.\n\n## Testen integratie\n\nIntegration results.\n";
    const w = world(description, "## Samenvatting\n\n## Testen\n");
    expect(await main(["pr", "update", "--pr", "42", "--section", "Tests", "--append-text", note], w.ctx, commands)).toBe(0);
    expect(w.patched).toEqual([{ description: description + "\n## Testen\n\n" + note + "\n" }]);
  });

  it.each(["Functionele tests", "Tests unitair", "Testen integratie", "Testen (integration)", "Tests (unitair)", "Tests (integration) (optional)", "Test"])("does not pick a broader test section %s", async (heading) => {
    const w = world(original.replace("## Testen", "## " + heading));
    expect(await main(["pr", "update", "--pr", "42", "--section", "Tests", "--append-text", note], w.ctx, commands)).toBe(1);
    expect(w.errs.join("\n")).toContain('section "Tests" is not in the team template or in this PR');
    expect(w.patched).toEqual([]);
  });

  it.each([
    { request: "Tests", heading: "Tests (optional)" },
    { request: "Tests", heading: "Tests (optioneel)" },
    { request: "Tests", heading: "Testen (optioneel)" },
    { request: "Testen", heading: "Tests (optional)" },
    { request: "Testen", heading: "TESTEN (OPTIONAL)" },
  ])("keeps the existing unique optional heading $heading for $request", async ({ request, heading }) => {
    const description = original.replace("## Testen", "## " + heading);
    const w = world(description, "## Samenvatting\n\n## Tests\n");
    expect(await main(["pr", "update", "--pr", "42", "--section", request, "--append-text", note], w.ctx, commands)).toBe(0);
    expect(w.patched).toEqual([{ description: description.replace("Unit-test gedraaid.", "Unit-test gedraaid.\n\n" + note) }]);
    expect(w.lines.join("\n")).toContain("section " + heading);
  });

  it("can add a single optional heading from the target template while preserving the dedicated integration section", async () => {
    const description = original.replace("## Testen", "## Testen (integration)");
    const w = world(description, "## Samenvatting\n\n## Testen (optioneel)\n");
    expect(await main(["pr", "update", "--pr", "42", "--section", "Tests", "--append-text", note], w.ctx, commands)).toBe(0);
    expect(w.patched).toEqual([{ description: description + "\n## Testen (optioneel)\n\n" + note + "\n" }]);
  });

  it.each([
    ["Tests (optional)", "Tests (optioneel)"],
    ["Tests (optional)", "Testen"],
    ["Testen (optioneel)", "TESTEN (OPTIONEEL)"],
    ["Testen (optioneel)", "Tests (optional)"],
    ["Tests (optional)", "Tests (integration)"],
    ["Testen (optioneel)", "Testen (unitair)"],
  ])("refuses ambiguous general headings '%s' and '%s' unless the bare requested heading exists", async (first, second) => {
    const description = original.replace("## Testen", "## " + first) + "\n## " + second + "\n\nSeparate test evidence.\n";
    const w = world(description, "## Samenvatting\n\n## Tests\n");
    expect(await main(["pr", "update", "--pr", "42", "--section", "Tests", "--append-text", note], w.ctx, commands)).toBe(1);
    expect(w.errs.join("\n")).toContain('section "Tests" is ambiguous');
    expect(w.patched).toEqual([]);
  });

  it("refuses ambiguous optional template headings if the PR has no general test section", async () => {
    const w = world(original.replace("## Testen", "## Testen integratie"), "## Samenvatting\n\n## Tests (optional)\n\n## Testen (optioneel)\n");
    expect(await main(["pr", "update", "--pr", "42", "--section", "Tests", "--append-text", note], w.ctx, commands)).toBe(1);
    expect(w.errs.join("\n")).toContain('section "Tests" is ambiguous');
    expect(w.patched).toEqual([]);
  });

  it("the requested bare heading still wins over optional and translated names", async () => {
    const description = original.replace("## Testen", "## Tests") + "\n## Testen (optioneel)\n\nSeparate evidence.\n";
    const w = world(description);
    expect(await main(["pr", "update", "--pr", "42", "--section", "Tests", "--append-text", note], w.ctx, commands)).toBe(0);
    expect(w.patched).toEqual([{ description: description.replace("Unit-test gedraaid.", "Unit-test gedraaid.\n\n" + note) }]);
  });

  it("an explicitly named singular Test section remains addressable, not an alias for Tests", async () => {
    const description = original.replace("## Testen", "## Test");
    const w = world(description);
    expect(await main(["pr", "update", "--pr", "42", "--section", "Test", "--append-text", note], w.ctx, commands)).toBe(0);
    expect(w.patched).toEqual([{ description: description.replace("Unit-test gedraaid.", "Unit-test gedraaid.\n\n" + note) }]);
  });

  it("refuses ambiguous translated headings without writing", async () => {
    const w = world(original + "\n## TESTEN\n\nAnother test.\n");
    expect(await main(["pr", "update", "--pr", "42", "--section", "Tests", "--append-text", note], w.ctx, commands)).toBe(1);
    expect(w.errs.join("\n")).toContain('section "Tests" is ambiguous');
    expect(w.patched).toEqual([]);
  });

  it("as-is can deliberately append a new heading", async () => {
    const w = world(original);
    expect(await main(["pr", "update", "--pr", "42", "--as-is", "--section", "Tests", "--append-text", note], w.ctx, commands)).toBe(0);
    expect(w.patched).toEqual([{ description: original + "\n## Tests\n\n" + note + "\n" }]);
  });
});
