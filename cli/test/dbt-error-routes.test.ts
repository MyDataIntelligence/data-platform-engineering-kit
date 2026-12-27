import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { main } from "../src/router.js";
import { fakeDbt, makeProject, put, runResults } from "./dbt-helpers.js";

it.each(["build", "compile", "seed", "snapshot", "show", "ls", "deps", "debug", "parse", "retry", "freshness", "docs", "run-operation"])(
  "dbt %s preserves the selected tool's failure and does not retry it implicitly",
  async verb => {
    const dir = makeProject();
    const out = "synthetic database or compilation error";
    const run = fakeDbt(dir, () => ({ status: 2, stderr: out }));
    run.ctx.env.HOME = run.ctx.env.USERPROFILE = run.ctx.env.DPEK_HOME;
    const args = verb === "run-operation" ? ["receipt_macro"] : [];
    expect(await main(["dbt", verb, ...args, "--json"], run.ctx)).toBe(1);
    expect(JSON.parse(run.lines.join("\n"))).toMatchObject({ ok: false, exit: 2, output: out });
    expect(run.errs.join("\n")).toContain(`dbt ${verb} failed`);
    expect(run.calls).toHaveLength(1);
  },
);

it("a failed dbt compile keeps the preceding test evidence even if dbt rewrote it", async () => {
  const dir = makeProject();
  const original = runResults([{ unique_id: "model.shop.stg_orders", status: "success" }]);
  put(dir, "target/run_results.json", original);
  const run = fakeDbt(dir, () => {
    put(dir, "target/run_results.json", runResults([], "compile"));
    return { status: 2, stderr: "synthetic compile error" };
  });
  run.ctx.env.HOME = run.ctx.env.USERPROFILE = run.ctx.env.DPEK_HOME;
  expect(await main(["dbt", "compile", "--json"], run.ctx)).toBe(1);
  expect(readFileSync(join(dir, "target/run_results.json"), "utf8")).toBe(original);
});

it("dbt check marks a missing version as an error without executing a job", async () => {
  const run = fakeDbt(makeProject(), () => ({ status: 1, stderr: "synthetic executable not available" }));
  run.ctx.env.HOME = run.ctx.env.USERPROFILE = run.ctx.env.DPEK_HOME;
  expect(await main(["dbt", "check", "--json"], run.ctx)).toBe(0);
  expect(JSON.parse(run.lines[0])).toMatchObject({ ok: false, problems: expect.arrayContaining([expect.objectContaining({ level: "error", what: expect.stringContaining("no dbt CLI found") })]) });
  expect(run.calls.map(c => c.args)).toEqual([["--version"]]);
});

it("dbt lineage does not silently select a different node, and failures distinguishes missing results", async () => {
  const run = fakeDbt(makeProject());
  run.ctx.env.HOME = run.ctx.env.USERPROFILE = run.ctx.env.DPEK_HOME;
  expect(await main(["dbt", "lineage", "unknown-model", "--json"], run.ctx)).toBe(1);
  expect(run.errs.join("\n")).toContain("unknown-model");
  expect(await main(["dbt", "failures", "--no-sample", "--json"], run.ctx)).toBe(1);
  expect(run.errs.join("\n")).toContain("no target/run_results.json");
  expect(run.lines).toEqual([]);
  expect(run.calls).toEqual([]);
});
