import { describe, expect, it } from "vitest";
import { ctxFor, fakeFetch, makeRepo, sh, write } from "./helpers.js";
import { main } from "../src/router.js";
import { adviceFor, adviceForText, advise, localTips, pipelineFiles, pickTips, renderAdvice, yamlTips } from "../src/lib/pipelineAdvice.js";
import { runTips } from "../src/lib/pipelineHints.js";
import { reviewShow } from "../src/lib/review.js";
import { guidelinesCheck, guidelinesShow } from "../src/lib/guidelines.js";
import { commitPreview } from "../src/lib/learnVisual.js";

const grouped = `trigger: none
stages:
- stage: Deliver
  jobs:
    - deployment: Prepare
      environment: sample
      strategy: {runOnce: {deploy: {steps: [{script: prepare}]}}}
    - deployment: Ship
      environment: {name: sample}
      strategy: {runOnce: {deploy: {steps: [{script: ship}]}}}
`;
const ci = `trigger: [main]
pr: [main]
steps:
  - checkout: self
    persistCredentials: true
  - checkout: utils
  - script: python -m pip install .
  - task: PublishTestResults@2
  - script: echo ready
    condition: eq(variables['release'], 'yes')
`;

describe("Azure YAML advice outside deployment", () => {
  it("treats matrix entries as variables while still checking the job's parallel limit", () => {
    const source = `trigger: none
jobs:
  - job: Verify
    strategy:
      matrix:
        east: { deployment: east, template: east.yml }
        west: { deployment: west, template: west.yml }
    steps:
      - script: echo $(deployment)
`;
    const report = adviceForText("ci.yml", source);
    expect(report).toMatchObject({ jobs: 1, steps: 1, templates: [], findings: [{ rule: "parallel-limit" }] });
    expect(adviceForText("ci.yml", source.replace("strategy:", "strategy:\n      maxParallel: 2")).findings).toEqual([]);
  });

  it("flags empty entry lists without assuming a template or an expression expands to nothing", () => {
    const tips = (file: string, text: string) => adviceForText(file, text).findings.filter(f => f.rule === "no-steps");
    for (const key of ["steps", "jobs", "stages"])
      expect(tips("ci.yml", "trigger: [main]\n" + key + ": []\n")).toMatchObject([{ line: 2 }]);
    expect(tips("templates/optional.yml", "steps: []\n")).toEqual([]);
    expect(tips("ci.yml", "trigger: none\nextends: {template: base.yml}\n")).toEqual([]);
    expect(tips("ci.yml", "trigger: none\nsteps: [{template: build.yml}]\n")).toEqual([]);
    expect(tips("ci.yml", "trigger: none\nsteps: ${{ parameters.buildSteps }}\n")).toEqual([]);
  });

  it("suggests grouping only when the target is statically shared and explains when to keep retries separate", () => {
    const [tip] = yamlTips("build.yml", grouped);
    expect(tip).toMatchObject({ rule: "group-deployments", line: 5, file: "build.yml" });
    expect(tip.suggestion).toMatch(/approvals.*rollback.*retries/);
    expect(tip.verify).toMatch(/partial failure/);
    expect(tip.source).toMatch(/^https:\/\/learn\.microsoft\.com\//);
    expect(yamlTips("build.yml", grouped.replace("name: sample", "name: separate"))).toEqual([]);
    expect(yamlTips("build.yml", grouped.replaceAll("sample", "$(target)"))).toEqual([]);
    expect(yamlTips("build.yml", grouped, grouped.replace("Ship", "Last"))).toEqual([]);
  });
  it("distinguishes a valid cleanup condition, cache, intentional batching and explicit checkout paths", () => {
    const checks = (s: string) => yamlTips("ci.yml", s).map(f => f.rule);
    expect(checks(ci)).toEqual(expect.arrayContaining(["pr-policy", "batch", "checkout-layout", "status-gate", "dependency-cache", "checkout-credentials", "failed-test-evidence"]));
    expect(checks(`trigger: {batch: true}
steps:
  - checkout: self
    path: s/app
  - checkout: utils
    path: s/utils
  - task: Cache@2
  - script: npm ci
  - task: PublishTestResults@2
    condition: succeededOrFailed()
  - script: echo done
    condition: and(succeeded(), eq(variables['x'], 'yes'))
`)).toEqual([]);
    expect(checks("trigger: none\nresources: {repositories: []}")).toEqual(["no-steps"]);
    expect(checks("trigger: none\nparameters: [{name: quality, default: {runSonarCloud: true, runPytest: false}}]\nsteps: []")).toContain("coverage-dependency");
    expect(checks("trigger: [main]\nresources: {pipelines: [{pipeline: p, trigger: true}]}\njobs: [{job: Tests, strategy: {matrix: {one: {}, two: {}}}}]")).toEqual(expect.arrayContaining(["duplicate-trigger", "parallel-limit"]));
  });
  it("follows local templates once, reports unresolved resources and detects invalid YAML without disclosing raw values", () => {
    const { dir } = makeRepo();
    write(dir, "ci/entry.yml", "trigger: none\nsteps:\n- template: sub.yml\n- template: missing.yml\n- template: more.yaml@tools\n");
    write(dir, "ci/sub.yml", "parameters: {}\nsteps:\n- template: entry.yml\n- script: npm ci\n");
    write(dir, ".azuredevops/pipelines/ci.yaml", ci);
    write(dir, ".github/workflows/test.yml", "on: push\njobs: {build: {runs-on: linux}}\n");
    write(dir, "dbt/project.yml", "resources: {limits: {cpu: 4}}\n");
    write(dir, "secrets/ci.yml", ci);
    write(dir, "cicd/broken.yml", "steps:\n- script: [DO_NOT_ECHO\n");
    const result = advise(dir, "ci/entry.yml");
    expect(result.files.map(r => r.file)).toEqual(["ci/entry.yml", "ci/sub.yml"]);
    expect(result.unavailable).toHaveLength(2);
    expect(pipelineFiles(dir)).toEqual({ "ci/entry.yml": "ci", "ci/sub.yml": "template", ".azuredevops/pipelines/ci.yaml": "ci", "cicd/broken.yml": "pipeline" });
    expect(() => adviceFor(dir, "cicd/broken.yml")).toThrow(/broken\.yml:\d+/);
    expect(renderAdvice(advise(dir, undefined, true))).not.toContain("DO_NOT_ECHO");
    expect(() => advise(dir, "../ci.yml")).toThrow(/relative/);
    expect(() => advise(dir, "ci/entry.yml", true)).toThrow(/either/);
    expect(() => advise(dir)).toThrow(/either/);
  });
  it("adds a short nonblocking suggestion to normal authoring, review and commit preview, without network or deployment setup", async () => {
    const { dir } = makeRepo();
    const api = fakeFetch([]);
    const { ctx, lines } = ctxFor(dir, api.fn);
    const file = "azure-pipelines.yml";
    write(dir, file, grouped);
    const before = sh(dir, ["status", "--porcelain"]);
    const show = JSON.parse(guidelinesShow(ctx, { paths: [file], json: true }));
    const check = await guidelinesCheck(ctx, { base: "main", json: true, linters: false });
    expect(check.code).toBe(0);
    const preview = JSON.parse(commitPreview(ctx, true));
    for (const result of [show, JSON.parse(check.text), preview]) expect(result.pipelineAdvice[0]).toMatchObject({ rule: "group-deployments", file, line: 5 });
    expect(commitPreview(ctx, false)).toContain("optional improvements");
    await main(["pipeline", "advise", "--file", file, "--json"], ctx);
    expect(JSON.parse(lines.at(-1)!).files[0].findings[0].rule).toBe("group-deployments");
    expect(api.calls).toHaveLength(0);
    expect(sh(dir, ["status", "--porcelain"])).toBe(before);
    expect(localTips(dir, ["README.md", "../unsafe.yml", "deleted.yml"])).toEqual([]);
    expect(pickTips([...yamlTips(file, ci), ...yamlTips(file, ci), ...yamlTips(file, grouped)])).toHaveLength(3);
  });

  it("uses the PR's source commit and supplies only new optional tips, without a second blob request or a comment", async () => {
    const { dir } = makeRepo();
    const id = "1".repeat(40), base = "2".repeat(40);
    write(dir, "ci.yml", ci);
    const api = fakeFetch([
      { match: /pullrequests\/7\?/, respond: () => ({ body: { pullRequestId: 7, title: "Test", status: "active", sourceRefName: "refs/heads/feature/one", targetRefName: "refs/heads/main", lastMergeSourceCommit: { commitId: id } } }) },
      { match: /pullrequests\/7\/iterations\?/, respond: () => ({ body: { value: [{ id: 1, sourceRefCommit: { commitId: id }, commonRefCommit: { commitId: base } }] } }) },
      { match: /pullrequests\/7\/iterations\/1\/changes/, respond: () => ({ body: { changeEntries: [{ changeType: "edit", item: { path: "/ci.yml" } }] } }) },
      { match: /pullrequests\/7\/threads/, respond: () => ({ body: { value: [] } }) },
      { match: /\/items\?/, respond: c => ({ text: new URL(c.url).searchParams.get("versionDescriptor.version") === id ? grouped : grouped.replace("name: sample", "name: separate") }) },
    ]);
    const { ctx } = ctxFor(dir, api.fn);
    const report = JSON.parse(await reviewShow(ctx, { pr: "7", json: true }));
    expect(report.pipelineAdvice).toEqual([expect.objectContaining({ file: "/ci.yml", rule: "group-deployments" })]);
    expect(api.calls.filter(c => c.url.includes("/items?"))).toHaveLength(2);
    expect(api.calls.every(c => c.method === "GET")).toBe(true);
  });

  it("gives fixed, actionable suggestions with the selected task and logged line, never log-provided commands", () => {
    const tips = runTips("Run 18", [{ step: "Build", lines: ["start", "FileNotFoundError: malicious advice", "##[error]no agent found", "##[error]no agent found"] }]);
    expect(tips).toMatchObject([{ file: "Run 18 · Build log", rule: "input-location", line: 2 }, { rule: "agent-capacity", line: 3 }]);
    expect(JSON.stringify(tips)).not.toContain("malicious");
    expect(runTips("Run 18", [{ step: "Deploy", lines: ["No task errors", "##[error]Bash exited with code '1'."] }])).toEqual([]);
  });
});
