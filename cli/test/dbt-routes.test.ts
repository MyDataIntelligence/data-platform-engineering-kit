import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { fakeDbt, makeProject, manifestJson, PROJECT_FILES, put, runResults } from "./dbt-helpers.js";
import { fakeFetch, makeRepo, sh, write } from "./helpers.js";

const VERSION = "Core:\n  - installed: 1.12.7\nPlugins:\n  - duckdb: 1.10.0\n";
const FAILURE = {
  status: "fail", unique_id: "test.shop.not_null_stg_orders_order_id.2", failures: 1,
  message: "Synthetic key validation failed", compiled_code: "select order_id from stg_orders where order_id is null",
};

describe("dbt through the public CLI router", () => {
  const commands: [string, string[], string[]][] = [
    ["build", ["--select", "stg_orders+"], ["build", "--select", "stg_orders+"]],
    ["run", ["--select", "stg_orders"], ["run", "--select", "stg_orders"]],
    ["test", ["--select", "mart_orders"], ["test", "--select", "mart_orders"]],
    ["compile", ["--select", "stg_orders"], ["compile", "--select", "stg_orders"]],
    ["seed", ["--full-refresh"], ["seed", "--full-refresh"]],
    ["snapshot", [], ["snapshot"]],
    ["show", ["--inline", "select 1"], ["show", "--inline", "select 1"]],
    ["ls", ["--resource-type", "model"], ["ls", "--resource-type", "model"]],
    ["deps", [], ["deps"]],
    ["debug", [], ["debug"]],
    ["parse", [], ["parse"]],
    ["retry", [], ["retry"]],
    ["freshness", ["--select", "source:raw"], ["source", "freshness", "--select", "source:raw"]],
    ["docs", [], ["docs", "generate"]],
    ["run-operation", ["refresh_fixture", "--args", "{limit: 2}"], ["run-operation", "refresh_fixture", "--args", "{limit: 2}"]],
  ];

  it.each(commands)("dispatches %s with the checked local target and reports the subprocess result", async (verb, flags, prefix) => {
    const dir = makeProject();
    const result = runResults([FAILURE]);
    put(dir, "target/run_results.json", result);
    const dbt = fakeDbt(dir, () => {
      if (verb === "compile" || verb === "docs") put(dir, "target/run_results.json", runResults([], verb));
      return { stdout: `Synthetic result from ${verb}` };
    });
    expect(await main(["dbt", verb, ...flags, "--json"], dbt.ctx)).toBe(0);
    expect(dbt.calls).toHaveLength(1);
    const argv = dbt.calls[0].args;
    expect(argv.slice(0, prefix.length)).toEqual(prefix);
    expect(argv[argv.indexOf("--target") + 1]).toBe("dev");
    expect(argv[argv.indexOf("--project-dir") + 1]).toBe(dir);
    expect(JSON.parse(dbt.lines.join("\n"))).toMatchObject({ ok: true, exit: 0, output: `Synthetic result from ${verb}` });
    if (verb === "compile" || verb === "docs") expect(readFileSync(join(dir, "target/run_results.json"), "utf8")).toBe(result);
  });

  it("reports failed local execution and refuses a Fabric write before starting dbt", async () => {
    const failed = fakeDbt(makeProject(), () => ({ status: 2, stderr: "Synthetic input error" }));
    expect(await main(["dbt", "test", "--json"], failed.ctx)).toBe(1);
    expect(JSON.parse(failed.lines.join("\n"))).toMatchObject({ ok: false, exit: 2, output: "Synthetic input error" });
    const guarded = fakeDbt(makeProject({ "profiles.yml": "shop:\n  target: dev\n  outputs:\n    dev:\n      type: fabric\n" }));
    expect(await main(["dbt", "run"], guarded.ctx)).toBe(1);
    expect(guarded.errs.join("\n")).toContain("dpek fabric dbt run --workspace");
    expect(guarded.calls).toEqual([]);
  });

  it("detects the installed adapter and inspects lineage and YAML from the existing manifest", async () => {
    const dbt = fakeDbt(makeProject(), () => ({ stdout: VERSION }));
    const inspect = async (...argv: string[]) => {
      dbt.lines.length = 0;
      expect(await main(["dbt", ...argv, "--json"], dbt.ctx)).toBe(0);
      return JSON.parse(dbt.lines.join("\n"));
    };
    expect(await inspect("detect")).toMatchObject({ target: { adapter: "duckdb", target: "dev" }, manifest: { models: 4 } });
    expect(await inspect("check")).toMatchObject({ ok: true, problems: expect.any(Array) });
    expect(await inspect("lineage", "stg_orders", "--down", "--depth", "1")).toMatchObject({
      node: { name: "stg_orders" }, upstream: [], downstream: expect.arrayContaining([expect.stringContaining("mart_orders")]),
    });
    expect(await inspect("yaml", "check")).toMatchObject({ project: "shop", findings: expect.any(Array) });
    expect(dbt.calls.map(c => c.args)).toEqual([["--version"], ["--version"]]);
  });

  it("writes a YAML scaffold only when asked", async () => {
    const dir = makeProject();
    const dbt = fakeDbt(dir);
    const args = ["dbt", "yaml", "scaffold", "mart_customer_revenue", "--columns", "customer_id,revenue", "--json"];
    expect(await main(args, dbt.ctx)).toBe(0);
    const preview = JSON.parse(dbt.lines[0]);
    expect(preview).toMatchObject({ model: "mart_customer_revenue", written: false });
    const output = join(dir, preview.file);
    dbt.lines.length = 0;
    expect(await main([...args, "--write"], dbt.ctx)).toBe(0);
    expect(JSON.parse(dbt.lines[0])).toMatchObject({ file: preview.file, written: true });
    const body = readFileSync(output, "utf8");
    expect(body).toContain("name: mart_customer_revenue");
    expect(body).toContain("name: revenue");
    expect(dbt.calls).toEqual([]);
  });

  it("shows failed tests without losing the run artifact and maps the branch impact", async () => {
    const { dir } = makeRepo();
    sh(dir, ["switch", "main"]);
    for (const [file, text] of Object.entries(PROJECT_FILES)) write(dir, file, text);
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "Add synthetic dbt project"]);
    sh(dir, ["branch", "fixture-base"]);
    sh(dir, ["switch", "-c", "feature/7-db"]);
    write(dir, "models/staging/stg_orders.sql", "select 1 as order_id\n");
    put(dir, "target/manifest.json", JSON.stringify(manifestJson()));
    const saved = runResults([FAILURE]);
    put(dir, "target/run_results.json", saved);
    const dbt = fakeDbt(dir);
    expect(await main(["dbt", "failures", "--no-sample", "--json"], dbt.ctx)).toBe(0);
    expect(JSON.parse(dbt.lines.join("\n")).failures).toEqual([expect.objectContaining({ status: "fail", message: FAILURE.message })]);
    expect(readFileSync(join(dir, "target/run_results.json"), "utf8")).toBe(saved);
    dbt.lines.length = 0;
    expect(await main(["dbt", "impact", "--base", "fixture-base", "--json"], dbt.ctx)).toBe(0);
    expect(JSON.parse(dbt.lines.join("\n"))).toMatchObject({
      changedFiles: ["models/staging/stg_orders.sql"], changed: [expect.objectContaining({ name: "stg_orders" })], written: false,
    });
    expect(dbt.calls).toEqual([]);

    write(dir, ".agents/skills/_shared/references/team.yaml", "language: en\npullRequest:\n  tldr: false\n");
    const pr = { pullRequestId: 7, title: "Synthetic", status: "active", sourceRefName: "refs/heads/feature/7-db",
      targetRefName: "refs/heads/main", description: "## Summary\n\nKeep this text.\n" };
    const f = fakeFetch([
      { match: /pullrequests\/7\?/i, respond: () => ({ body: pr }) },
      { method: "PATCH", match: /pullrequests\/7\?/i, respond: ({ body }) => {
        Object.assign(pr, body);
        return { body: pr };
      } },
    ]);
    dbt.ctx.fetch = f.fn;
    const publish = ["dbt", "impact", "--base", "fixture-base", "--pr", "7", "--write"];
    const publishJson = async () => {
      dbt.lines.length = 0;
      expect(await main([...publish, "--json"], dbt.ctx)).toBe(0);
      return JSON.parse(dbt.lines.join("\n"));
    };
    expect(await publishJson()).toMatchObject({ pr: 7, written: true });
    expect(pr.description).toContain("## Summary\n\nKeep this text.");
    expect(pr.description).toContain("stg_orders");
    expect(await publishJson()).toMatchObject({ pr: 7, written: false });
    dbt.lines.length = 0;
    expect(await main(publish, dbt.ctx)).toBe(0);
    expect(dbt.lines.join("\n")).not.toContain("written to the");
    expect(f.calls.filter(c => c.method === "PATCH")).toHaveLength(1);
    expect(dbt.calls).toEqual([]);
  });
});
