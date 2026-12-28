import { mkdtempSync, readFileSync, rmSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { learn, openErrorLines, readIndex } from "../src/lib/workErrors.js";
import { run, setupProblems, verbArgs } from "../src/commands/dbt.js";
import { parseVersion, selectorArgs } from "../src/lib/dbt-run.js";
import { fakeDbt, makeProject, manifestJson, put, runResults } from "./dbt-helpers.js";

const FAIL = {
  status: "fail",
  unique_id: "test.shop.not_null_stg_orders_order_id.2",
  message: "Got 1 result, configured to fail if != 0",
  failures: 1,
  compiled_code: "\n\nselect order_id\nfrom \"shop\".\"main\".\"stg_orders\"\nwhere order_id is null\n\n",
};
const PASS = { status: "pass", unique_id: "test.shop.unique_stg_orders_order_id.1", message: null };

describe("dpek dbt: arguments", () => {
  it("splits selectors, passes state and defer, refuses a flag-looking selector", () => {
    expect(selectorArgs("a+ +b", "select")).toEqual(["a+", "+b"]);
    expect(() => selectorArgs("--vars x", "select")).toThrow("must not look like a flag");
    const args = verbArgs("build", { select: "stg_orders+ mart_orders", state: "prod-state", defer: true, "full-refresh": true, threads: "3" } as any);
    expect(args).toEqual(["build", "--select", "stg_orders+", "mart_orders", "--state", "prod-state", "--defer", "--full-refresh", "--threads", "3"]);
    expect(verbArgs("freshness", {} as any)).toEqual(["source", "freshness"]);
    expect(verbArgs("docs", {} as any)).toEqual(["docs", "generate"]);
    expect(verbArgs("run-operation", { args: "{x: 1}" } as any, "my_macro")).toEqual(["run-operation", "my_macro", "--args", "{x: 1}"]);
    expect(() => verbArgs("build", { inline: "select 1" } as any)).toThrow("--inline works with show and compile only");
  });

  it("parses dbt --version with CRLF and a plugin list", () => {
    const v = parseVersion("Core:\r\n  - installed: 1.12.7\r\n  - latest:    1.12.7 - Up to date!\r\n\r\nPlugins:\r\n  - duckdb: 1.11.1 - Up to date!\r\n  - fabric: 1.9.0\r\n");
    expect(v.core).toBe("1.12.7");
    expect(v.plugins).toEqual({ duckdb: "1.11.1", fabric: "1.9.0" });
  });
});

describe("dpek dbt: running", () => {
  it("runs dbt with the project folder, summarises run_results and exits non-zero on failures", async () => {
    const dir = makeProject();
    const { ctx, lines, calls } = fakeDbt(dir, () => {
      put(dir, "target/run_results.json", runResults([PASS, FAIL]));
      return { status: 1, stdout: "Done. PASS=1 ERROR=1" };
    });
    await expect(run(["build", "--select", "stg_orders+"], ctx)).rejects.toThrow("dbt build failed (exit 1)");
    expect(calls[0].args.slice(0, 3)).toEqual(["build", "--select", "stg_orders+"]);
    expect(calls[0].args).toContain("--project-dir");
    expect(calls[0].args).toContain("--profiles-dir");
    const text = lines.join("\n");
    expect(text).toContain("dbt build failed (exit 1): 1 pass, 1 fail");
    expect(text).toContain("fail test not_null_stg_orders_order_id");
    expect(text).toContain("dpek dbt failures");
  });

  it("--dry-run shows the command and does not run dbt", async () => {
    const dir = makeProject();
    const { ctx, lines, calls } = fakeDbt(dir);
    await run(["test", "--select", "mart_orders", "--dry-run"], ctx);
    expect(calls).toHaveLength(0);
    expect(lines.join("\n")).toContain("dbt test --select mart_orders");
  });

  it("keeps writes on a Fabric adapter behind the workspace guard, but allows reads", async () => {
    const dir = makeProject({ "profiles.yml": "shop:\n  target: dev\n  outputs:\n    dev:\n      type: fabric\n      server: x.datawarehouse.fabric.microsoft.com\n      database: wh\n      authentication: CLI\n" });
    const { ctx, calls } = fakeDbt(dir);
    await expect(run(["build"], ctx)).rejects.toThrow("dpek fabric dbt run --workspace");
    await expect(run(["run-operation", "grant"], ctx)).rejects.toThrow("dpek fabric dbt run");
    expect(calls).toHaveLength(0);
    await run(["compile", "--select", "mart_orders"], ctx);
    expect(calls[0].args[0]).toBe("compile");
  });

  const TWO = (target: string) => `shop:\n  target: ${target}\n  outputs:\n    dev:\n      type: duckdb\n      path: shop.duckdb\n    prod:\n      type: fabric\n      server: x.datawarehouse.fabric.microsoft.com\n      database: wh\n      authentication: CLI\n`;

  it("the write guard checks the target dbt will really use: DBT_TARGET from the project's .env or the shell", async () => {
    const dir = makeProject({ "profiles.yml": TWO("dev"), ".env": "DBT_TARGET=prod\n" });
    const a = fakeDbt(dir);
    await expect(run(["build"], a.ctx)).rejects.toThrow(/writes to a Fabric warehouse \(adapter fabric, target prod from DBT_TARGET\): use `dpek fabric dbt run --workspace/);
    expect(a.calls).toHaveLength(0);
    await run(["detect"], a.ctx);
    expect(a.lines.join("\n")).toContain("target: prod: fabric (Fabric warehouse), from DBT_TARGET");
    const shell = makeProject({ "profiles.yml": TWO("dev") });
    const b = fakeDbt(shell);
    b.ctx.env = { ...b.ctx.env, DBT_TARGET: "prod" };
    await expect(run(["seed"], b.ctx)).rejects.toThrow("dpek fabric dbt run --workspace");
    expect(b.calls).toHaveLength(0);
    // --target wins over DBT_TARGET, as in dbt
    await run(["build", "--target", "dev"], b.ctx);
    expect(b.calls[0].args.filter((x) => x === "--target")).toHaveLength(1);
    expect(b.calls[0].args[b.calls[0].args.indexOf("--target") + 1]).toBe("dev");
  });

  it("a default target written as env_var() is rendered; other Jinja is not guessed: a profile with a Fabric target then needs --target", async () => {
    const dir = makeProject({ "profiles.yml": TWO(`"{{ env_var('MY_ENV', 'prod') }}"`) });
    const a = fakeDbt(dir);
    await expect(run(["build"], a.ctx)).rejects.toThrow(/target prod from profiles\.yml/);
    expect(a.calls).toHaveLength(0);
    a.ctx.env = { ...a.ctx.env, MY_ENV: "dev" };
    await run(["build"], a.ctx);
    expect(a.calls[0].args.slice(0, 3)).toEqual(["build", "--target", "dev"]);
    const odd = makeProject({ "profiles.yml": TWO(`"{{ 'pr' ~ 'od' }}"`) });
    const b = fakeDbt(odd);
    await expect(run(["build"], b.ctx)).rejects.toThrow(/dbt build not started: .*which profile target dbt will use.*prod: fabric.*pass --target <dev\|prod>/);
    await run(["compile"], b.ctx);
    expect(b.calls[0].args).not.toContain("--target");
    await run(["build", "--target", "dev"], b.ctx);
    expect(b.calls[1].args).toEqual(expect.arrayContaining(["--target", "dev"]));
  });

  it("every dbt call of a verb names the target that was checked", async () => {
    const dir = makeProject();
    const { ctx, calls, lines } = fakeDbt(dir);
    for (const v of ["test", "run", "docs", "freshness"]) await run([v], ctx);
    for (const c of calls) expect(c.args[c.args.indexOf("--target") + 1]).toBe("dev");
    await run(["build", "--dry-run"], ctx);
    expect(lines[lines.length - 1]).toBe("would run in .: dbt build --target dev");
  });

  it("points at the capacity when Fabric answers 430", async () => {
    const dir = makeProject();
    const { ctx, lines } = fakeDbt(dir, () => ({ status: 1, stdout: "TooManyRequestsForCapacity: HTTP 430" }));
    await expect(run(["test"], ctx)).rejects.toThrow();
    expect(lines.join("\n")).toContain("dpek fabric spark stop");
  });
});

describe("dpek dbt failures", () => {
  it("shows message, compiled SQL and the first failing rows, and keeps run_results intact", async () => {
    const dir = makeProject();
    put(dir, "target/run_results.json", runResults([PASS, FAIL]));
    const { ctx, lines, calls } = fakeDbt(dir, (args) => {
      if (args[0] !== "show") return {};
      return { stdout: `noise\n${JSON.stringify({ info: { name: "ShowNode" }, data: { preview: JSON.stringify([{ order_id: null }]) } })}\n` };
    });
    await run(["failures", "--rows", "3"], ctx);
    const text = lines.join("\n");
    expect(text).toContain("FAIL test not_null_stg_orders_order_id on stg_orders (models/staging/schema.yml) - 1 failing row(s)");
    expect(text).toContain('where order_id is null');
    expect(text).toContain('{"order_id":null}');
    const show = calls[0].args;
    expect(show.slice(0, 3)).toEqual(["show", "--select", "not_null_stg_orders_order_id"]);
    expect(show).toContain("--limit");
    expect(show[show.indexOf("--limit") + 1]).toBe("3");
    expect(show[show.indexOf("--target-path") + 1]).toBe("target/dpek-show");
  });

  it("every failing data test is its own error in the log, with the branch it failed on", async () => {
    const dir = makeProject();
    put(dir, ".git/HEAD", "ref: refs/heads/feature/12-orders\n");
    put(dir, "target/run_results.json", runResults([FAIL, { status: "fail", unique_id: "test.shop.unique_stg_orders_order_id.1", message: "Got 12 results, configured to fail if != 0", failures: 12 }]));
    const a = fakeDbt(dir);
    a.ctx.env.DPEK_CONFIG_HOME = mkdtempSync(join(tmpdir(), "dpek-dbt-errors-"));
    await run(["failures", "--no-sample"], a.ctx);
    const entries = Object.values(readIndex(a.ctx.env).entries);
    expect(entries.map((e) => e.message).sort()).toEqual(["test not_null_stg_orders_order_id: Got 1 result, configured to fail if != 0", "test unique_stg_orders_order_id: Got 12 results, configured to fail if != 0"]);
    expect(entries.map((e) => e.branch)).toEqual(["feature/12-orders", "feature/12-orders"]);
    expect(a.lines.join("\n").match(/error saved \[/g)).toHaveLength(2);
    // the fix of one test is not shown for the other, and the commit reminder finds the open one
    const [first, second] = entries;
    learn(a.ctx.env, { id: first.id, cause: "erp.orders has rows without an order_id", fix: "filter order_id is not null in stg_orders" }, Date.now());
    a.lines.length = 0;
    await run(["failures", "--no-sample"], a.ctx);
    const text = a.lines.join("\n");
    expect(text.match(/known error \[/g)).toHaveLength(1);
    expect(text).toContain(`known error [${first.id}, your draft]: erp.orders has rows without an order_id`);
    expect(text).not.toContain("similar to known error");
    expect(openErrorLines(a.ctx.env, "feature/12-orders", Date.now()).join("\n")).toContain(`error [${second.id}] of this branch has no fix saved yet`);
  });

  it("compile and docs leave the last run alone: failures still shows the red build", async () => {
    const dir = makeProject();
    const file = join(dir, "target", "run_results.json");
    put(dir, "target/run_results.json", runResults([PASS, FAIL]));
    const red = readFileSync(file, "utf8");
    const at = statSync(file).mtimeMs;
    const { ctx, lines } = fakeDbt(dir, (args) => {
      // dbt compile and dbt docs generate write their own run_results.json
      if (args[0] === "compile" || args[0] === "docs") put(dir, "target/run_results.json", runResults([{ status: "success", unique_id: "model.shop.stg_orders", message: null }], args[0] === "docs" ? "generate" : "compile"));
      return { stdout: "Done." };
    });
    await run(["compile", "--select", "stg_orders"], ctx);
    expect(readFileSync(file, "utf8")).toBe(red);
    await run(["docs"], ctx);
    expect(readFileSync(file, "utf8")).toBe(red);
    expect(Math.abs(statSync(file).mtimeMs - at)).toBeLessThan(2); // its time too: it is still the run of then
    lines.length = 0;
    await run(["failures", "--no-sample"], ctx);
    expect(lines.join("\n")).toContain("dbt build: 1 pass, 1 fail");
    expect(lines.join("\n")).toContain("FAIL test not_null_stg_orders_order_id");
    // a compile that fails still leaves the build's results
    const failing = fakeDbt(dir, () => (put(dir, "target/run_results.json", runResults([], "compile")), { status: 2, stdout: "Compilation Error" }));
    await expect(run(["compile"], failing.ctx)).rejects.toThrow("dbt compile failed (exit 2)");
    expect(readFileSync(file, "utf8")).toBe(red);
  });

  it("a run_results.json of a compile or docs run says nothing about models and tests: failures says so, not 'nothing failed'", async () => {
    const dir = makeProject();
    const { ctx, lines } = fakeDbt(dir, (args) => {
      if (args[0] === "compile") put(dir, "target/run_results.json", runResults([{ status: "success", unique_id: "model.shop.stg_orders", message: null }], "compile"));
    });
    // no earlier run to keep: the compile's own file stays
    await run(["compile"], ctx);
    await expect(run(["failures"], ctx)).rejects.toThrow("the last dbt command in this project was `dbt compile`, which runs no model and no test, so nothing is known about failures: run `dpek dbt build` (or test) first");
    expect(lines.join("\n")).not.toContain("nothing failed");
    put(dir, "target/run_results.json", runResults([PASS]));
    lines.length = 0;
    await run(["failures"], ctx);
    expect(lines.join("\n")).toBe("dbt build: 1 pass - nothing failed");
  });

  it("--no-sample never calls dbt; --json is one object; no run_results explains what to do", async () => {
    const dir = makeProject();
    const a = fakeDbt(dir);
    await expect(run(["failures"], a.ctx)).rejects.toThrow("run `dpek dbt build");
    put(dir, "target/run_results.json", runResults([FAIL]));
    await run(["failures", "--no-sample", "--json"], a.ctx);
    expect(a.calls).toHaveLength(0);
    const j = JSON.parse(a.lines.join(""));
    expect(j.failures[0]).toMatchObject({ name: "not_null_stg_orders_order_id", kind: "test", failingRows: 1, on: "stg_orders" });
    expect(j.counts).toEqual({ fail: 1 });
  });

  it("redacts a secret inside a failing row", async () => {
    const dir = makeProject();
    put(dir, "target/run_results.json", runResults([FAIL]));
    const { ctx, lines } = fakeDbt(dir, () => ({ stdout: JSON.stringify({ info: { name: "ShowNode" }, data: { preview: JSON.stringify([{ note: "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop" }]) } }) }));
    await run(["failures"], ctx);
    expect(lines.join("\n")).not.toContain("eyJhbGciOiJIUzI1NiJ9.eyJzdWIi");
  });
});

describe("dpek dbt lineage and detect", () => {
  it("lists upstream, downstream with exposures, and the tests on a model", async () => {
    const dir = makeProject();
    const { ctx, lines } = fakeDbt(dir);
    await run(["lineage", "stg_orders"], ctx);
    const text = lines.join("\n");
    expect(text).toContain("source:raw.raw_orders [source]");
    expect(text).toContain("mart_customer_revenue [model, table]");
    expect(text).toContain("revenue_dashboard [exposure, dashboard]");
    expect(text).toContain("tests on it: 2");
    lines.length = 0;
    await run(["lineage", "mart_customer_revenue", "--up", "--depth", "1", "--json"], ctx);
    const j = JSON.parse(lines.join(""));
    expect(j.upstream).toEqual(expect.arrayContaining(["stg_customers [model, view]", "stg_orders [model, view]"]));
    expect(j.downstream).toEqual([]);
  });

  it("parses the project again when the manifest is older than a file", async () => {
    const dir = makeProject({}, { manifest: false });
    const { ctx, calls } = fakeDbt(dir, (args) => {
      if (args[0] === "parse") put(dir, "target/manifest.json", JSON.stringify(manifestJson()));
    });
    await run(["lineage", "mart_orders"], ctx);
    expect(calls.map((c) => c.args[0])).toContain("parse");
  });

  it("a project that no longer parses is an error with dbt's cause, never the graph of an older manifest", async () => {
    const dir = makeProject();
    const old = new Date(Date.now() - 20 * 60_000);
    utimesSync(join(dir, "target", "manifest.json"), old, old);
    const { ctx, lines } = fakeDbt(dir, (args) =>
      args[0] === "parse" ? { status: 1, stdout: "10:00:00  Running with dbt=1.12.7\n10:00:01  Encountered an error:\nCompilation Error\n  Model 'model.shop.mart_orders' (models/marts/mart_orders.sql) depends on a node named 'does_not_exist' which was not found\n" } : {},
    );
    const failed = await run(["lineage", "stg_orders"], ctx).then(
      () => "",
      (e: Error) => e.message,
    );
    expect(failed.split("\n")[0]).toMatch(/^dbt parse failed \(exit 1\): Compilation Error Model 'model\.shop\.mart_orders' .*depends on a node named 'does_not_exist' which was not found/);
    expect(failed).toMatch(/target\/manifest\.json is out of date \((19|20|21) min old\) and was not used/);
    expect(lines).toEqual([]);
    await expect(run(["yaml", "check"], ctx)).rejects.toThrow("dbt parse failed (exit 1)");
  });

  it("a model file that is gone makes the manifest out of date: the project is parsed again", async () => {
    const dir = makeProject();
    rmSync(join(dir, "models", "marts", "mart_orders.sql"));
    const { ctx, lines, calls } = fakeDbt(dir, (args) => {
      if (args[0] !== "parse") return;
      const j = manifestJson();
      for (const id of ["model.shop.mart_orders", "test.shop.unique_mart_orders_order_id.3"]) {
        delete j.nodes[id];
        delete j.parent_map[id];
        delete j.child_map[id];
      }
      j.child_map["model.shop.stg_orders"] = j.child_map["model.shop.stg_orders"].filter((c: string) => c !== "model.shop.mart_orders");
      put(dir, "target/manifest.json", JSON.stringify(j));
    });
    await run(["lineage", "stg_orders"], ctx);
    expect(calls.map((c) => c.args[0])).toEqual(["parse"]);
    expect(lines.join("\n")).not.toContain("mart_orders [model");
    expect(lines.join("\n")).toContain("mart_customer_revenue [model, table]");
    // nothing is gone any more: the next call reads the manifest as it is
    await run(["lineage", "stg_orders"], ctx);
    expect(calls).toHaveLength(1);
  });

  it("detect prints versions, target, manifest and last run without a secret", async () => {
    const dir = makeProject();
    put(dir, "target/run_results.json", runResults([PASS, FAIL]));
    const { ctx, lines } = fakeDbt(dir, (args) => (args[0] === "--version" ? { stdout: "Core:\r\n  - installed: 1.12.7\r\n\r\nPlugins:\r\n  - duckdb: 1.11.1\r\n" } : {}));
    await run(["detect"], ctx);
    const text = lines.join("\n");
    expect(text).toContain("dbt project shop");
    expect(text).toContain("core 1.12.7, duckdb 1.11.1");
    expect(text).toContain("dev: duckdb (default)");
    expect(text).toContain("3 test(s), 2 source(s), 1 exposure(s)");
    expect(text).toContain("last run: dbt build, 1 pass, 1 fail");
  });

  /** A project with a .venv made from the Python in `home`, with dbt-core and dbt-duckdb installed. */
  function venvProject(home: string) {
    const dir = makeProject();
    const win = process.platform === "win32";
    put(dir, ".venv/pyvenv.cfg", `home = ${home}\n`);
    put(dir, win ? ".venv/Scripts/dbt.exe" : ".venv/bin/dbt", "");
    const lib = win ? ".venv/Lib/site-packages" : ".venv/lib/python3.12/site-packages";
    for (const pkg of ["dbt_core-1.9.4", "dbt_duckdb-1.9.1", "dbt_adapters-1.10.0", "dbt_common-1.11.0"]) put(dir, `${lib}/${pkg}.dist-info/METADATA`, "");
    return dir;
  }

  it("detect and check read the versions of a project .venv from its installed packages, without starting dbt", async () => {
    const home = mkdtempSync(join(tmpdir(), "py-"));
    put(home, process.platform === "win32" ? "python.exe" : "python3", "");
    const { ctx, lines, calls } = fakeDbt(venvProject(home));
    await run(["detect"], ctx);
    expect(lines.join("\n")).toContain("dbt: core 1.9.4, duckdb 1.9.1 (");
    lines.length = 0;
    await run(["check"], ctx);
    expect(lines.join("\n")).not.toMatch(/no dbt CLI found|is not installed in this dbt/);
    expect(calls).toEqual([]);
  });

  it("a .venv whose Python is gone (an upgrade, a Store update) is not 'fine': dbt --version decides, and check says dbt does not start", async () => {
    const gone = join(mkdtempSync(join(tmpdir(), "py-")), "Python311");
    const { ctx, lines, calls } = fakeDbt(venvProject(gone), (args) => (args.includes("--version") ? { status: 101, stderr: `Unable to create process using '${gone}' ` } : {}));
    await run(["check", "--json"], ctx);
    expect(calls.map((c) => c.args)).toEqual([["--version"]]);
    expect(JSON.parse(lines.join("\n"))).toMatchObject({ ok: false, problems: [expect.objectContaining({ level: "error", where: "dbt" })] });
  });
});

describe("dpek dbt check", () => {
  it("finds a literal secret without printing it, a missing spark_config.name and many threads", () => {
    const dir = makeProject({
      "profiles.yml": "shop:\n  target: lh\n  outputs:\n    lh:\n      type: fabricspark\n      method: livy\n      threads: 4\n      client_secret: hunter2-very-secret\n      token: \"{{ env_var('TOKEN') }}\"\n      authentication: CLI\n",
    });
    const problems = setupProblems({ projectDir: dir, profile: "shop", profilesFile: `${dir}/profiles.yml`, plugins: { fabricspark: "1.9" }, dbtFound: true, gitignore: "target/\n" });
    const text = JSON.stringify(problems);
    expect(text).not.toContain("hunter2");
    expect(problems.find((p) => p.what === "a literal secret in profiles.yml")?.where).toBe("shop/lh.client_secret");
    expect(problems.some((p) => p.what.includes("spark_config.name"))).toBe(true);
    expect(problems.some((p) => p.what.startsWith("threads 4"))).toBe(true);
    expect(problems.some((p) => p.where === "shop/lh.token")).toBe(false);
    expect(problems.some((p) => p.where === ".gitignore" && p.what.startsWith("dbt_packages"))).toBe(true);
  });

  it("reports a missing adapter and a profile that is not in profiles.yml", () => {
    const dir = makeProject();
    const p = setupProblems({ projectDir: dir, profile: "other", profilesFile: `${dir}/profiles.yml`, plugins: {}, dbtFound: true, gitignore: "target/\nlogs/\ndbt_packages/\n" });
    expect(p.map((x) => x.what)).toEqual(expect.arrayContaining(["no profile 'other' (dbt_project.yml names it)"]));
    const q = setupProblems({ projectDir: dir, profile: "shop", profilesFile: `${dir}/profiles.yml`, plugins: {}, dbtFound: true, gitignore: "target/\nlogs/\ndbt_packages/\n" });
    expect(q.find((x) => x.level === "warn")?.what).toContain("'duckdb' is not installed");
  });
});

describe("dpek dbt <sub> --help", () => {
  it("every subcommand the command runs, and every `dpek dbt <sub>` the skills and agents name, has its usage line", async () => {
    const { readdirSync } = await import("node:fs");
    const { helpFor } = await import("../src/lib/help.js");
    const { VERBS } = await import("../src/lib/dbt-run.js");
    const named = new Set<string>();
    const read = (dir: string): void => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory()) read(join(dir, e.name));
        else if (e.name.endsWith(".md")) for (const m of readFileSync(join(dir, e.name), "utf8").matchAll(/dpek dbt ([a-z][a-z-]*)/g)) named.add(m[1]);
      }
    };
    for (const d of ["skills", "agents"]) read(join(__dirname, "..", "..", d));
    expect([...named]).toEqual(expect.arrayContaining(["impact", "yaml", "build"]));
    for (const sub of new Set(["detect", "check", "failures", "lineage", "impact", "yaml", "run-operation", ...VERBS, ...named])) {
      const text = (await helpFor("dbt", sub)) ?? "";
      expect(text, sub).not.toContain("no subcommand");
      expect(text, sub).toMatch(/^dpek dbt /);
    }
    expect(await helpFor("dbt", "impact")).toContain("dpek dbt impact [--base <branch>] [--state <dir>|auto] [--write [--pr <n>] [--yes-comment]] [--dry-run]");
    expect(await helpFor("dbt", "yaml")).toContain("dpek dbt yaml check [--strict]");
    expect(await helpFor("dbt", "yaml")).toContain("dpek dbt yaml scaffold <model> [--write] [--unit-test] [--columns a,b]");
    expect(await helpFor("dbt", "build")).toContain("[--project <dir>] [--timeout <seconds>]");
  });

  it("dpek dbt yaml without check or scaffold answers with the lines of yaml, not 'unknown subcommand'", async () => {
    const { main } = await import("../src/router.js");
    const dir = makeProject();
    const { ctx, errs } = fakeDbt(dir);
    expect(await main(["dbt", "yaml"], ctx)).not.toBe(0);
    expect(errs.join("\n")).not.toContain("unknown subcommand");
    expect(errs.join("\n")).toContain("dpek dbt yaml scaffold <model>");
  });
});

describe("dbt in a linked worktree: what git ignores lives in the main checkout", () => {
  const win = process.platform === "win32";

  /** A main checkout with the project in dbt/, and a worktree of it; .venv, profiles.yml and .env exist only in the main checkout. */
  async function mainAndWorktree() {
    const { mkdirSync, realpathSync, writeFileSync } = await import("node:fs");
    const { makeRepo, sh, write } = await import("./helpers.js");
    const { PROJECT_FILES } = await import("./dbt-helpers.js");
    const repo = makeRepo();
    const main = realpathSync.native(repo.dir);
    for (const [f, c] of Object.entries(PROJECT_FILES)) if (f !== "profiles.yml") write(main, `dbt/${f}`, c);
    write(main, ".gitignore", "profiles.yml\n.venv/\n.env\ntarget/\n");
    sh(main, ["add", "."]);
    sh(main, ["commit", "-q", "-m", "dbt project"]);
    const wt = join(main, "..", "wt");
    sh(main, ["worktree", "add", "-q", "-b", "feature/x", wt]);
    return { main, wt, mkdirSync, writeFileSync, write, profiles: PROJECT_FILES["profiles.yml"] };
  }

  it("dbt, profiles.yml and .env of the main checkout are used, and the answer says where the profile came from", async () => {
    const { resolveProject, dbtRunner } = await import("../src/lib/dbt-run.js");
    const w = await mainAndWorktree();
    const dbt = join(w.main, ".venv", win ? "Scripts" : "bin", win ? "dbt.exe" : "dbt");
    w.mkdirSync(join(dbt, ".."), { recursive: true });
    w.writeFileSync(dbt, "");
    w.write(w.main, "dbt/profiles.yml", w.profiles.replace("dev:", "local:").replace("target: dev", "target: other"));
    w.write(w.main, "dbt/.env", "DBT_TARGET=local\n");
    const { ctx, lines, calls } = fakeDbt(w.wt, (args) => (args[0] === "--version" ? { stdout: "Core:\n  - installed: 1.12.7\n" } : {}));
    expect(dbtRunner(ctx, resolveProject(ctx)).bin).toBe(dbt);
    await run(["test"], ctx);
    expect(calls[0].cmd).toBe(dbt);
    const a = calls[0].args;
    expect(a[a.indexOf("--project-dir") + 1]).toBe(join(w.wt, "dbt"));
    expect(a[a.indexOf("--profiles-dir") + 1]).toBe(join(w.main, "dbt"));
    // the .env of the main checkout chooses the target, as it does there
    expect(a[a.indexOf("--target") + 1]).toBe("local");
    expect(lines[0]).toBe(`profiles: ${join(w.main, "dbt", "profiles.yml")} (of the main checkout or source clone: this worktree has none)`);
    lines.length = 0;
    await run(["detect"], ctx);
    expect(lines.join("\n")).toContain(`profiles: ${join(w.main, "dbt", "profiles.yml")} (of the main checkout or source clone: this worktree has none)`);
    expect(lines.join("\n")).toContain("target: local: duckdb, from DBT_TARGET");
    lines.length = 0;
    await run(["check"], ctx);
    expect(lines.join("\n")).not.toContain("no profiles.yml");
    expect(lines.join("\n")).not.toContain("no dbt CLI found");
    // its own profiles.yml wins
    w.write(w.wt, "dbt/profiles.yml", w.profiles);
    calls.length = 0;
    await run(["test", "--target", "dev"], ctx);
    expect(calls[0].args[calls[0].args.indexOf("--profiles-dir") + 1]).toBe(join(w.wt, "dbt"));
  });

  it("no dbt anywhere: one sentence that says where was looked and how to install it; check gives the command of this platform", async () => {
    const w = await mainAndWorktree();
    const { ctx } = fakeDbt(w.wt, () => {
      throw Object.assign(new Error("could not run dbt: spawnSync dbt ENOENT"), { code: "ENOENT" });
    });
    const said = await run(["parse"], ctx).then(
      () => "",
      (e: Error) => e.message,
    );
    expect(said).toMatch(/^dbt was not found: no \.venv, venv or \.venv-dbt with dbt in /);
    expect(said).toContain(join(w.wt, "dbt"));
    expect(said).toContain(w.main);
    expect(said).toContain("and no dbt on the PATH. Install it once: ");
    expect(said).not.toContain("ENOENT");
    const missing = { projectDir: w.wt, profile: "shop", profilesFile: undefined, dbtFound: false, gitignore: "target/\nlogs/\ndbt_packages/\n" };
    const fixOn = (platform: NodeJS.Platform, adapter?: string) => setupProblems({ ...missing, platform, adapter }).find((x) => x.where === "dbt")!.fix;
    expect(fixOn("win32", "duckdb")).toBe("python -m venv .venv; .venv/Scripts/pip install dbt-core dbt-duckdb");
    expect(fixOn("linux", "fabric")).toBe("python3 -m venv .venv && .venv/bin/pip install dbt-core dbt-fabric");
    expect(fixOn("win32")).toContain("dbt-<adapter>");
  });

  it("a dbt that does not finish in time: the sentence names the limit and --timeout, not ETIMEDOUT", async () => {
    const { spawnWith } = await import("../src/lib/dbt-run.js");
    const dir = makeProject();
    // the real spawn: a process that outlives its limit is stopped, and the error says which kind it was
    const real = (() => {
      try {
        spawnWith(process.env)(process.execPath, ["-e", "setTimeout(() => {}, 20000)"], dir, 400);
      } catch (e) {
        return e as Error & { code?: string };
      }
    })();
    expect(real?.code).toBe("ETIMEDOUT");
    const none = (() => {
      try {
        spawnWith(process.env)("dpek-no-such-program", ["--version"], dir, 5000);
      } catch (e) {
        return e as Error & { code?: string };
      }
    })();
    expect(none?.code).toBe("ENOENT");
    const { ctx } = fakeDbt(dir, () => {
      throw real;
    });
    await expect(run(["build", "--timeout", "2"], ctx)).rejects.toThrow("dbt build did not finish within 2 s and was stopped. Give it longer: dpek dbt build --timeout <seconds>");
  });
});

describe("dbt in a set: the project with the changes, dbt from a repository of the set", () => {
  it("several projects: the one holding the change (not the template or shared one); dbt from the .venv of another repo in the set; --selector; node:test files run with node --test", async () => {
    const { mkdirSync, writeFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { resolveProject, dbtRunner } = await import("../src/lib/dbt-run.js");
    const { planTests } = await import("../src/lib/testChanged.js");
    const { ctxFor, fakeFetch, makeRepo, sh, tmp, write } = await import("./helpers.js");
    const set = tmp("dpek-set-");
    const { dir: origin } = makeRepo();
    for (const p of ["project_template", "shared_components", "orders"]) write(origin, `${p}/dbt_project.yml`, `name: ${p}\nprofile: x\n`);
    sh(origin, ["add", "."]);
    sh(origin, ["commit", "-m", "projects"]);
    sh(origin, ["push", "-q", "origin", "HEAD"]);
    // the work repository inside the set, with this branch's change in one project; dbt only in the central repo's .venv
    const work = join(set, "work");
    sh(set, ["clone", "-q", origin, "work"]);
    write(work, "orders/models/stg_orders.sql", "select 1 as id\n");
    const win = process.platform === "win32";
    const dbt = join(set, "central", ".venv", win ? "Scripts" : "bin", win ? "dbt.exe" : "dbt");
    mkdirSync(join(dbt, ".."), { recursive: true });
    writeFileSync(dbt, "");
    writeFileSync(join(set, ".dpek-set.json"), JSON.stringify({ story: 101, branch: "feature/101-x", repos: [{ name: "work", source: "x", path: "work" }, { name: "central", source: "y", path: "central" }] }));
    const { ctx } = ctxFor(work, fakeFetch([]).fn);
    const p = resolveProject(ctx);
    expect(p.info.path).toBe("orders");
    expect(dbtRunner(ctx, p).bin).toBe(dbt);
    expect(verbArgs("ls", { selector: "nightly" } as never)).toEqual(["ls", "--selector", "nightly"]);
    const plan = planTests(".", ["src/sum.js"], ["src/sum.js", "src/sum.test.js"], {}, (f) => (f === "src/sum.test.js" ? 'import test from "node:test";\nimport "./sum.js";\n' : ""));
    expect(plan.commands).toEqual(["node --test src/sum.test.js"]);
  });
});
