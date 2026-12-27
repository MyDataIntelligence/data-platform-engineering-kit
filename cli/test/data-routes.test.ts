import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { main } from "../src/router.js";
import { learn, recordErrors } from "../src/lib/workErrors.js";
import { ctxFor, fakeFetch, makeRepo, sh, write } from "./helpers.js";

const doubles = vi.hoisted(() => ({ fabric: [] as string[][], setup: [] as [string, ...string[]][], connected: true }));

// Only the external Fabric executor is substituted. PR lookup, branch/target
// mapping, query generation, comparison and writing use their real routes.
vi.mock("../src/commands/fabric.js", () => ({
  run: async (argv: string[], ctx: { out: (s: string) => void }) => {
    doubles.fabric.push(argv);
    const workspace = argv[argv.indexOf("--workspace") + 1];
    ctx.out(JSON.stringify({ result: { columns: ["count"], rows: [[workspace === "DEV-baseline" ? 10 : 14]] } }));
  },
}));

vi.mock("../src/lib/sonarSetup.js", async importOriginal => {
  const sonar = await importOriginal<typeof import("../src/lib/sonarSetup.js")>();
  return { ...sonar, sonarSetup: (env: NodeJS.ProcessEnv, options: Parameters<typeof sonar.sonarSetup>[1]) =>
    sonar.sonarSetup(env, options, {
      platform: "linux", tty: true, sonar: () => "synthetic-sonar", has: cmd => cmd === "codex",
      run: (cmd, argv) => {
        doubles.setup.push([cmd, ...argv]);
        const stdout = argv[0] === "auth" ? JSON.stringify({ status: doubles.connected ? "connected" : "disconnected" }) : "";
        return { status: 0, stdout, stderr: "" };
      },
    }),
  };
});

describe("data and diagnostics through the public router", () => {
  it("reports reordered composite-key exports as identical without exposing records and fails if a value changes", async () => {
    const { dir } = makeRepo();
    const f = fakeFetch([]);
    const { ctx, lines } = ctxFor(dir, f.fn);
    const before = [{ location: "synthetic-private-value", id: 1, total: 0, run: "x" },
      { location: "other", id: 1, total: 4, run: "x" }];
    const after = [{ ...before[1], run: "y" }, { ...before[0], run: "y" }];
    const files = () => {
      write(dir, "a.json", JSON.stringify(before));
      write(dir, "b.json", JSON.stringify(after));
    };
    files();
    const cmd = ["data", "compare", "--before", "a.json", "--after", "b.json", "--key", "location,id",
      "--ignore", "run", "--idempotent", "--json"];
    expect(await main(cmd, ctx)).toBe(0);
    expect(JSON.parse(lines[0])).toMatchObject({ passed: true, identical: true, metrics: { beforeRows: 2, afterRows: 2 } });
    after[0].total = 5;
    files();
    lines.length = 0;
    expect(await main(cmd, ctx)).toBe(1);
    expect(JSON.parse(lines[0])).toMatchObject({ passed: false, identical: false });
    expect(lines[0]).not.toContain("synthetic-private-value");
    expect(readFileSync(`${dir}/b.json`, "utf8")).toBe(JSON.stringify(after));
    expect(f.calls).toEqual([]);
  });

  it("routes impact and prevent to read-only local evidence", async () => {
    const { dir } = makeRepo();
    sh(dir, ["switch", "main"]);
    write(dir, "calc.py", "def selected(): return 1\n");
    write(dir, "tests/test_calc.py", "from calc import selected\n");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "Add synthetic code"]);
    sh(dir, ["branch", "fixture-base"]);
    write(dir, "calc.py", "def selected(): return 2\n");
    const f = fakeFetch([]);
    const { ctx, lines } = ctxFor(dir, f.fn);
    const [existing] = recordErrors(ctx.env, [{ source: "dbt", message: "Duplicate test keys", branch: "feature/7-check" }], Date.now());
    learn(ctx.env, { id: existing.id, cause: "duplicate source keys", fix: "Check key uniqueness." }, Date.now());
    const before = sh(dir, ["status", "--porcelain"]);
    expect(await main(["impact", "--base", "fixture-base", "--json"], ctx)).toBe(0);
    expect(JSON.parse(lines[0]).repos[0]).toMatchObject({ files: ["calc.py"], tests: [{ file: "tests/test_calc.py", for: ["calc.py"] }] });
    lines.length = 0;
    expect(await main(["prevent", "--story", "7", "--json"], ctx)).toBe(0);
    expect(JSON.parse(lines[0])).toMatchObject({ story: 7, suggestions: [expect.objectContaining({ id: existing.id, source: "errors" })] });
    expect(sh(dir, ["status", "--porcelain"])).toBe(before);
    expect(f.calls).toEqual([]);
  });

  it("runs real nested workitem reads through batch and retries only the failed selection", async () => {
    let fail = true;
    const f = fakeFetch([{ match: /wit\/workitems\/(7|8)\?/, respond: call => {
      const id = Number(/workitems\/(\d+)/.exec(call.url)![1]);
      return id === 8 && fail ? { status: 403, body: { message: "Synthetic refusal" } }
        : { body: { id, fields: { "System.Title": `Synthetic item ${id}`, "System.WorkItemType": "User Story" } } };
    } }]);
    const { ctx, lines, errs } = ctxFor(makeRepo().dir, f.fn);
    expect(await main(["batch", "--select", "ids:7,8", "--run", "workitem get --id {target} --json",
      "--parallel", "1", "--json"], ctx)).toBe(1);
    const first = JSON.parse(lines[0]);
    expect(first.results).toMatchObject([{ target: "7", ok: true }, { target: "8", ok: false }]);
    expect(errs.join("\n")).toContain(first.id);
    f.calls.length = 0;
    lines.length = 0;
    fail = false;
    expect(await main(["batch", "--retry-failed", first.id, "--json"], ctx)).toBe(0);
    expect(JSON.parse(lines[0]).results).toMatchObject([{ target: "7", ok: true }, { target: "8", ok: true }]);
    expect(f.calls.map(c => [c.method, new URL(c.url).pathname.split("/").at(-1)])).toEqual([["GET", "8"]]);
  });

  it("renders a PR data comparison for the inferred workspaces and refuses a production workspace", async () => {
    const { dir } = makeRepo();
    write(dir, ".agents/skills/_shared/references/team.yaml", `language: en
pullRequest:
  tldr: false
fabric:
  workspaces:
    - name: DEV-baseline
      environment: dev
      branches: [main]
    - name: DEV-feature
      environment: feature
      branches: ["feature/*"]
dataChecks:
  item: lh_orders
  tables:
    - name: gold.orders
      count: true
`);
    const pr = { pullRequestId: 7, title: "Synthetic", status: "active", sourceRefName: "refs/heads/feature/7-demo",
      targetRefName: "refs/heads/main", description: "## Summary\n\nKeep this text.\n\n## Data before/after\n\n-\n" };
    const f = fakeFetch([
      { match: /pullrequests\/7\?/i, respond: () => ({ body: pr }) },
      { method: "PATCH", match: /pullrequests\/7\?/i, respond: ({ body }) => {
        Object.assign(pr, body);
        return { body: pr };
      } },
    ]);
    const { ctx, lines, errs } = ctxFor(dir, f.fn);
    doubles.fabric.length = 0;
    expect(await main(["pr", "data-diff", "--pr", "7", "--json"], ctx)).toBe(0);
    expect(JSON.parse(lines[0])).toMatchObject({ pr: 7, written: false, baseline: "DEV-baseline", feature: "DEV-feature",
      metrics: [expect.objectContaining({ before: 10, after: 14, delta: 4 })] });
    expect(doubles.fabric).toHaveLength(2);
    expect(doubles.fabric.every(argv => argv[0] === "sql" && argv.includes("lh_orders") &&
      argv[argv.indexOf("--query") + 1].startsWith("SELECT"))).toBe(true);
    expect(await main(["pr", "data-diff", "--pr", "7", "--feature", "PRD-warehouse", "--write"], ctx)).toBe(1);
    expect(errs.join("\n")).toContain("PRD");
    expect(doubles.fabric).toHaveLength(2);
    expect(f.calls.every(c => c.method === "GET")).toBe(true);
    lines.length = 0;
    expect(await main(["pr", "data-diff", "--pr", "7", "--write", "--json"], ctx)).toBe(0);
    expect(JSON.parse(lines[0])).toMatchObject({ pr: 7, written: true });
    expect(f.calls.filter(c => c.method === "PATCH")).toHaveLength(1);
    expect(pr.description).toContain("## Summary\n\nKeep this text.");
    expect(pr.description).toContain("| gold.orders | count | 10 | 14 | +4 (+40%) |");
    lines.length = 0;
    expect(await main(["pr", "data-diff", "--pr", "7", "--write", "--json"], ctx)).toBe(0);
    expect(JSON.parse(lines[0])).toMatchObject({ pr: 7, written: false });
    lines.length = 0;
    expect(await main(["pr", "data-diff", "--pr", "7", "--write"], ctx)).toBe(0);
    expect(lines.join("\n")).not.toContain("written to the");
    expect(f.calls.filter(c => c.method === "PATCH")).toHaveLength(1);
  });

  it("turns a staged Sonar finding into exit 51 and keeps the masked value out of JSON and text", async () => {
    const { dir } = makeRepo();
    const f = fakeFetch([]);
    const { ctx, lines, errs } = ctxFor(dir, f.fn);
    const json = { secrets: { issues: [{ ruleKey: "secrets:S6706", description: "Synthetic key",
      file: "fixture.py", location: { startLine: 3 }, maskedSecret: "private-fixture-marker" }] } };
    write(dir, "sonar-double.js", `if (process.argv.slice(2).join(" ") !== "analyze --staged --format json") process.exit(2);
console.log(${JSON.stringify(JSON.stringify(json))});
`);
    ctx.env.DPEK_SONAR_CLI = `${dir}/sonar-double.js`;
    expect(await main(["sonar", "check", "--staged"], ctx)).toBe(51);
    expect(lines[0]).toContain("fixture.py:3");
    expect(errs.join("\n")).toContain("fix them");
    expect(lines.join("\n")).not.toContain("private-fixture-marker");
    lines.length = 0;
    expect(await main(["sonar", "check", "--staged", "--json"], ctx)).toBe(0);
    expect(JSON.parse(lines[0])).toMatchObject({ base: "staged", findings: [
      expect.objectContaining({ file: "fixture.py", line: 3, kind: "secret" }),
    ] });
    expect(lines[0]).not.toContain("private-fixture-marker");
    expect(f.calls).toEqual([]);
  });

  it("connects Sonar setup to the real step runner, skipping all client actions when unauthenticated", async () => {
    const { ctx, lines } = ctxFor(makeRepo().dir, fakeFetch([]).fn);
    doubles.setup.length = 0;
    doubles.connected = false;
    const args = ["sonar", "setup", "--client", "codex", "--no-login", "--json"];
    expect(await main(args, ctx)).toBe(0);
    expect(JSON.parse(lines[0]).steps).toContainEqual(expect.objectContaining({ what: "codex: plugin and hooks", state: "skipped" }));
    expect(doubles.setup).toEqual([["synthetic-sonar", "auth", "status", "--format", "json"]]);
    doubles.connected = true;
    doubles.setup.length = 0;
    lines.length = 0;
    expect(await main(args, ctx)).toBe(0);
    expect(JSON.parse(lines[0])).toMatchObject({ failed: 0, steps: expect.arrayContaining([
      expect.objectContaining({ what: "codex: Sonar agent plugin", state: "done" }),
    ]) });
    expect(doubles.setup.slice(1)).toEqual([
      ["codex", "plugin", "marketplace", "add", "SonarSource/sonarqube-agent-plugins"],
      ["codex", "plugin", "add", "sonarqube@sonar"], ["synthetic-sonar", "integrate", "codex", "--non-interactive"],
    ]);
  });
});
