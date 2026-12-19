import { utimesSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { run } from "../src/commands/dbt.js";
import { filesImpact, renderImpactMarkdown } from "../src/lib/dbt-impact.js";
import { parseManifest } from "../src/lib/dbt-manifest.js";
import { testChanged, testsBeforePush } from "../src/lib/testChanged.js";
import { fakeDbt, manifestJson, PROJECT_FILES, put } from "./dbt-helpers.js";
import { makeRepo, sh, write } from "./helpers.js";

const m = () => parseManifest(manifestJson(), "shop");
const base = { project: "shop", baseRef: "main", base: "abc1234", removed: [] as string[], yml: () => ({}) };

describe("filesImpact", () => {
  it("a changed model reaches downstream models, tests and the exposure with its Fabric item", () => {
    const i = filesImpact({ ...base, m: m(), changed: ["models/staging/stg_orders.sql"] });
    expect(i.changed.map((c) => c.name)).toEqual(["stg_orders"]);
    expect(i.downstream.map((d) => d.name).sort()).toEqual(["mart_customer_revenue", "mart_orders"]);
    expect(i.tests.count).toBe(3);
    expect(i.exposures[0]).toMatchObject({ name: "revenue_dashboard", via: "mart_customer_revenue", fabric: ["Revenue report"] });
    expect(i.fabricItems).toEqual(["Revenue report"]);
    expect(i.selector).toEqual(["stg_orders+"]);
  });

  it("a macro change reaches the models that call it; a source change reaches its readers", () => {
    expect(filesImpact({ ...base, m: m(), changed: ["macros/cents.sql"] }).changed.map((c) => c.name)).toEqual(["mart_customer_revenue"]);
    const before = PROJECT_FILES["models/sources.yml"];
    const after = before.replace("name: raw_orders", "name: raw_orders\n        identifier: orders_v2");
    const s = filesImpact({ ...base, m: m(), changed: ["models/sources.yml"], yml: () => ({ before, after }) });
    expect(s.changed.map((c) => c.name)).toEqual(["source:raw.raw_orders"]);
    expect(s.selector).toEqual(["source:raw.raw_orders+"]);
    expect(s.downstream.map((d) => d.name)).toContain("stg_orders");
  });

  it("a yml-only change selects the model without its downstream; only the changed entry counts", () => {
    const before = PROJECT_FILES["models/staging/schema.yml"];
    const after = before.replace("Customers.", "Customers, cleaned.");
    const i = filesImpact({ ...base, m: m(), changed: ["models/staging/schema.yml"], yml: () => ({ before, after }) });
    expect(i.changed).toMatchObject([{ name: "stg_customers", change: "docs" }]);
    expect(i.downstream).toEqual([]);
    expect(i.selector).toEqual(["stg_customers"]);
  });

  it("dbt_project.yml is project-wide: no selector, a note", () => {
    const i = filesImpact({ ...base, m: m(), changed: ["dbt_project.yml"] });
    expect(i.projectWide).toEqual(["dbt_project.yml"]);
    expect(i.notes[0]).toContain("whole project");
  });

  it("renders the PR section as a table in English and Dutch", () => {
    const i = filesImpact({ ...base, m: m(), changed: ["models/staging/stg_orders.sql"] });
    expect(renderImpactMarkdown(i)).toContain("| stg_orders | model | logic or data |");
    expect(renderImpactMarkdown(i, true)).toContain("| stg_orders | model | logica of data |");
  });
});

describe("dpek dbt impact and test changed in a repository", () => {
  function repoWithProject() {
    const { dir } = makeRepo();
    for (const [f, c] of Object.entries(PROJECT_FILES)) write(dir, `dbt/${f}`, c);
    write(dir, ".gitignore", "target/\n");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "dbt project"]);
    sh(dir, ["push", "origin", "main"]);
    sh(dir, ["checkout", "-b", "feature/x"]);
    write(dir, "dbt/models/staging/stg_orders.sql", "select 1 as order_id, 1 as customer_id, 1 as amount, 'paid' as status\n");
    put(dir, "dbt/target/manifest.json", JSON.stringify(manifestJson()));
    return dir;
  }

  it("maps the branch diff to nodes, with --json", async () => {
    const dir = repoWithProject();
    const { ctx, lines } = fakeDbt(dir);
    await run(["impact", "--base", "main", "--json", "--project", join(dir, "dbt")], ctx);
    const j = JSON.parse(lines.join(""));
    expect(j.changed.map((c: any) => c.name)).toEqual(["stg_orders"]);
    expect(j.changedFiles).toEqual(["models/staging/stg_orders.sql"]);
  });

  it("test changed gives the dbt command; tests.dbt overrides it; Fabric projects are not run", () => {
    const dir = repoWithProject();
    const { ctx } = fakeDbt(dir);
    const plan = JSON.parse(testChanged(ctx, { base: "main", json: true }));
    expect(plan.dbt[0]).toMatchObject({ project: "dbt", route: "other", selector: ["stg_orders+"], command: "dpek dbt build --select stg_orders+ --project dbt" });
    write(dir, ".agents/skills/_shared/references/team.yaml", "tests:\n  dbt:\n    mode: test\n    state: prod-state\n");
    const p2 = JSON.parse(testChanged(ctx, { base: "main", json: true }));
    expect(p2.dbt[0].command).toBe("dpek dbt test --select state:modified+ --state prod-state --defer --project dbt");
    write(dir, ".agents/skills/_shared/references/team.yaml", "tests: {}\n");
    write(dir, "dbt/profiles.yml", "shop:\n  target: dev\n  outputs:\n    dev:\n      type: fabric\n      database: wh\n      authentication: CLI\n");
    const ran: string[] = [];
    const text = testChanged(ctx, { base: "main", run: true }, (c) => (ran.push(c), 0));
    expect(ran).toEqual([]);
    expect(text).toContain("dpek fabric dbt run --workspace <workspace>");
  });

  it("test changed: a Fabric target chosen with DBT_TARGET in the project's .env is not run by --run, and the command names it", () => {
    const dir = repoWithProject();
    write(dir, "dbt/profiles.yml", "shop:\n  target: dev\n  outputs:\n    dev:\n      type: duckdb\n      path: shop.duckdb\n    prod:\n      type: fabric\n      database: wh\n      authentication: CLI\n");
    write(dir, "dbt/.env", "DBT_TARGET=prod\n");
    put(dir, "dbt/target/manifest.json", JSON.stringify(manifestJson()));
    const { ctx } = fakeDbt(dir);
    const ran: string[] = [];
    const text = testChanged(ctx, { base: "main", run: true }, (c) => (ran.push(c), 0));
    expect(ran).toEqual([]);
    expect(text).toContain("dbt project dbt (Fabric warehouse)");
    expect(text).toContain("command: dpek fabric dbt run --workspace <workspace> --command build --select stg_orders+ --project dbt --target prod");
  });

  it("no dbt on this PC: the dbt change is 'not tested' (never 'no test belongs to it'), and the commit says so", () => {
    const dir = repoWithProject();
    const old = new Date(Date.now() - 10 * 60_000);
    utimesSync(join(dir, "dbt", "target", "manifest.json"), old, old);
    const { ctx } = fakeDbt(dir, () => {
      throw Object.assign(new Error("could not run dbt: spawnSync dbt ENOENT"), { code: "ENOENT" });
    });
    const text = testChanged(ctx, { base: "main" });
    expect(text).toContain("dbt project dbt: not tested: dbt was not found: no .venv, venv or .venv-dbt with dbt in ");
    expect(text).not.toContain("run no tests now");
    // not a failure of the change: --run goes on, the answer names what was not tested
    const ran: string[] = [];
    const plan = JSON.parse(testChanged(ctx, { base: "main", run: true, json: true }, (c) => (ran.push(c), 0)));
    expect(ran).toEqual([]);
    expect(plan.dbt[0].broken).toBeUndefined();
    expect(plan.notRunHere[0]).toContain("dbt project dbt: not tested: dbt was not found");
    const before = testsBeforePush(ctx, dir, "feature/x", () => 0, "commit", true)!;
    expect(before.line).toContain("before the commit: the dbt change was not tested; dbt project dbt: not tested: dbt was not found");
    expect(before.line).not.toContain("no test belongs");
  });

  it("a dbt build that needs a Fabric workspace is 'not run here' in the commit answer, never 'no test belongs to the changed files'", () => {
    const dir = repoWithProject();
    const profiles = "shop:\n  target: dev\n  outputs:\n    dev:\n      type: duckdb\n      path: shop.duckdb\n    prod:\n      type: fabric\n      database: wh\n      authentication: CLI\n";
    write(dir, "dbt/profiles.yml", profiles);
    write(dir, "dbt/.env", "DBT_TARGET=prod\n");
    put(dir, "dbt/target/manifest.json", JSON.stringify(manifestJson()));
    const { ctx } = fakeDbt(dir);
    const ran: string[] = [];
    const before = testsBeforePush(ctx, dir, "feature/x", (c) => (ran.push(c), 0), "commit", true)!;
    expect(ran).toEqual([]);
    expect(before.line).toContain("before the commit: the dbt change was not tested; dbt project dbt: not run here (a Fabric warehouse target needs its workspace): dpek fabric dbt run --workspace <workspace> --command build --select stg_orders+ --project dbt --target prod");
    expect(before.line).not.toContain("no test belongs");
    // a target dpek cannot render, with a Fabric output in the profile: not run either, and said so
    write(dir, "dbt/.env", "");
    write(dir, "dbt/profiles.yml", profiles.replace("target: dev", "target: \"{{ var('t') }}\""));
    put(dir, "dbt/target/manifest.json", JSON.stringify(manifestJson()));
    const jinja = testsBeforePush(ctx, dir, "feature/x", (c) => (ran.push(c), 0), "commit", true)!;
    expect(ran).toEqual([]);
    expect(jinja.what).toContain("none ran: the dbt change was not tested; dbt project dbt: not run here (a Fabric warehouse target needs its workspace): dpek fabric dbt run --workspace <workspace>");
  });

  const BROKEN = { status: 1, stdout: "10:00:01  Encountered an error:\nCompilation Error\n  Exposure 'exposure.shop.revenue_dashboard' (models/marts/schema.yml) depends on a node named 'mart_customer_revenue' which was not found\n" };

  it("a project that does not parse is 'not tested' with dbt's cause, and --run fails on it instead of running an old plan", () => {
    const dir = repoWithProject();
    const old = new Date(Date.now() - 10 * 60_000);
    utimesSync(join(dir, "dbt", "target", "manifest.json"), old, old);
    const { ctx, lines } = fakeDbt(dir, (args) => (args[0] === "parse" ? BROKEN : {}));
    const text = testChanged(ctx, { base: "main" });
    expect(text).toContain("dbt project dbt: not tested: dbt parse failed (exit 1): Compilation Error Exposure 'exposure.shop.revenue_dashboard'");
    expect(text).not.toContain("command: dpek dbt build");
    const plan = JSON.parse(testChanged(ctx, { base: "main", json: true }));
    expect(plan.dbt[0]).toMatchObject({ project: "dbt", broken: true, selector: [] });
    expect(plan.notRunHere[0]).toContain("dbt project dbt: not tested");
    const ran: string[] = [];
    expect(() => testChanged(ctx, { base: "main", run: true }, (c) => (ran.push(c), 0))).toThrow(/^tests failed: dbt project dbt does not parse, so its change is not tested: dbt parse failed \(exit 1\): Compilation Error/);
    expect(ran).toEqual([]);
    expect(lines.join("\n")).toContain("dbt project dbt: not tested");
  });

  it("a parse that stops at the setup of this PC (profile, adapter, environment variable, packages, dbt version) is 'not tested', not a project that does not parse", () => {
    const dir = repoWithProject();
    const old = new Date(Date.now() - 10 * 60_000);
    utimesSync(join(dir, "dbt", "target", "manifest.json"), old, old);
    const profile = "dbt could not load its profile, adapter or an environment variable on this PC: fix that (dpek dbt check), then run this again";
    // dbt 1.12's own words for each cause
    const setup: [string, string][] = [
      ['Runtime Error\n  Credentials in profile "shop", target "dev" invalid: Runtime Error\n    Could not find adapter type fabric!', profile],
      ["Runtime Error\n  Could not find profile named 'shop'", profile],
      ["Parsing Error\n  Env var required but not provided: 'SHOP_DB'", profile],
      ["Runtime Error\n  \n  dbt encountered an error while trying to read your profiles.yml file.\n  \n  Runtime Error\n    Syntax error near line 6", profile],
      ['Compilation Error\n  dbt expects 1 package(s) based on packages specified in packages.yml, but found only 0 package(s) installed in dbt_packages. Run "dbt deps" to install package dependencies.', "the packages of packages.yml are not installed on this PC: run `dpek dbt deps`, then run this again"],
      ["Runtime Error\n  The profile 'shop' does not have a target named 'prod'. The valid target names for this profile are:\n   - dev", "is not an output of the profile on this PC: use one that is (dpek dbt detect lists them), then run this again"],
      ["Runtime Error\n  This version of dbt is not supported with the 'shop' package.\n    Installed version of dbt: =1.12.8\n    Required version of dbt for 'shop': ['>=99.0.0']", "the dbt on this PC is not a version the project allows (require-dbt-version): install one that is, then run this again"],
    ];
    for (const [cause, next] of setup) {
      const { ctx } = fakeDbt(dir, (args) => (args[0] === "parse" ? { status: 2, stdout: `10:00:01  Encountered an error:\n${cause}\n` } : {}));
      const ran: string[] = [];
      const plan = JSON.parse(testChanged(ctx, { base: "main", run: true, json: true }, (c) => (ran.push(c), 0)));
      expect(ran).toEqual([]);
      expect(plan.dbt[0].broken).toBeUndefined();
      expect(plan.dbt[0].notTested).toContain(`dbt parse failed (exit 2): ${cause.split("\n")[0]}`);
      expect(plan.dbt[0].notTested).toContain(next);
      expect(plan.dbt[0].notTested).not.toContain("fix the project");
    }
    // a macro the project calls but no package provides is the project's own error
    const { ctx } = fakeDbt(dir, (args) => (args[0] === "parse" ? { status: 2, stdout: `10:00:01  Encountered an error:\nCompilation Error in model mart_orders\n  'dbt_utils' is undefined. This can happen when calling a macro that does not exist. Check for typos and/or install package dependencies with "dbt deps".\n` } : {}));
    expect(JSON.parse(testChanged(ctx, { base: "main", json: true })).dbt[0].broken).toBe(true);
  });

  it("a branch that only removes a model still gets a dbt plan: the project is parsed again and the removal is named", async () => {
    const { dir } = makeRepo();
    for (const [f, c] of Object.entries(PROJECT_FILES)) write(dir, `dbt/${f}`, c);
    write(dir, ".gitignore", "target/\n");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "dbt project"]);
    sh(dir, ["push", "origin", "main"]);
    sh(dir, ["checkout", "-b", "feature/remove"]);
    put(dir, "dbt/target/manifest.json", JSON.stringify(manifestJson()));
    sh(dir, ["rm", "-q", "dbt/models/marts/mart_customer_revenue.sql"]);
    // the exposure still needs the removed model: dbt says so, and that is the answer
    const broken = fakeDbt(dir, (args) => (args[0] === "parse" ? BROKEN : {}));
    const text = testChanged(broken.ctx, { base: "main" });
    expect(broken.calls.map((c) => c.args[0])).toContain("parse");
    expect(text).toContain("dbt project dbt: not tested: dbt parse failed (exit 1)");
    expect(text).toContain("depends on a node named 'mart_customer_revenue' which was not found");
    expect(text).not.toContain("run no tests now");
    await expect(run(["impact", "--base", "main", "--project", join(dir, "dbt")], broken.ctx)).rejects.toThrow("dbt parse failed (exit 1)");
    // nothing needs it any more: the plan names the removal
    const fine = fakeDbt(dir, (args) => {
      if (args[0] !== "parse") return;
      const j = manifestJson();
      delete j.nodes["model.shop.mart_customer_revenue"];
      delete j.exposures["exposure.shop.revenue_dashboard"];
      put(dir, "dbt/target/manifest.json", JSON.stringify(j));
    });
    const ok = testChanged(fine.ctx, { base: "main" });
    expect(ok).toContain("dbt project dbt (local adapter): 0 changed node(s)");
    expect(ok).toContain("note: removed: mart_customer_revenue");
    expect(ok).not.toContain("no model, seed, snapshot, source, macro or exposure changed");
    expect(ok).not.toContain("run no tests now");
  });
});
