import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runner } from "../src/commands/workshop.js";
import * as W from "../src/lib/workshop.js";
import * as R from "../src/lib/workshopRetest.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, tmp } from "./helpers.js";

const real = { ...runner };
afterEach(() => {
  Object.assign(runner, real);
});

const PAGE = "# Workshop: CSV\n> Duur: 30 min · Niveau: start · Laatst getest: 01-02-2026\n\n## Resultaat\n| Meting | Waarde |\n| --- | --- |\n| rijen | 1.204 |\n| orders | 77 |\n";

function world() {
  const dir = tmp("dpek-ret-");
  const { ctx, lines, errs } = ctxFor(dir, fakeFetch([]).fn);
  ctx.env.DPEK_CONFIG_HOME = join(dir, "config");
  ctx.now = () => new Date(2026, 11, 21, 12).getTime();
  const output: Record<string, R.Ran> = {};
  const ran: string[] = [];
  const pages: Record<string, string> = {};
  const calls: string[][] = [];
  runner.exec = (command) => {
    ran.push(command);
    return output[command] ?? { code: 127, out: "not found" };
  };
  runner.dpek = async (_c, argv) => {
    calls.push(argv);
    const of = (f: string) => argv[argv.indexOf(f) + 1];
    if (argv[1] === "read") {
      if (!(of("--page") in pages)) return { code: 1, out: "", err: "not found (404)" };
      writeFileSync(of("--out"), pages[of("--page")]);
    }
    if (argv[0] === "learn") return of("--pr") === "42" ? { code: 0, out: JSON.stringify({ kind: "change-facts", files: [] }), err: "" } : { code: 1, out: "", err: "pull request 9 not found" };
    return { code: 0, out: "{}", err: "" };
  };
  const go = async (...argv: string[]) => {
    lines.length = 0;
    errs.length = 0;
    const code = await main(["workshop", ...argv], ctx);
    return { code, out: lines.join("\n"), err: errs.join("\n") };
  };
  return { ctx, go, output, ran, pages, calls };
}

describe("what a workshop proves", () => {
  it("a number is compared as a number, a status as text", () => {
    expect(R.holds("rows: 1,204", "1.204")).toBe(true);
    expect(R.holds("rows: 1204", "1.204")).toBe(true);
    expect(R.holds("rows: 11204", "1204")).toBe(false);
    expect(R.holds("omzet 184930.75", "184.930,75")).toBe(true);
    expect(R.holds("omzet 2310.5", "2.310,50")).toBe(true);
    expect(R.holds("Done. PASS=1 ERROR=0", "pass=1")).toBe(true);
    expect(R.unproven(PAGE, "nl", [{ step: "1", run: "x", expect: ["1204"] }])).toEqual(["77"]);
    expect(R.unproven(PAGE, "nl", [])).toEqual([]);
  });

  it("the date of the test goes into the line below the title, in its own form, and is read back", () => {
    const now = new Date(2026, 11, 21).getTime();
    expect(R.withTested(PAGE, "nl", R.dateOf(now, "nl"))).toContain("> Duur: 30 min · Niveau: start · Laatst getest: 21-12-2026\n");
    expect(R.withTested("> Time: 5 min · Last tested: x · Level: start\n", "en", R.dateOf(now, "en"))).toBe("> Time: 5 min · Last tested: 2026-12-21 · Level: start\n");
    expect(R.testedOn("> Laatst getest: 21-12-2026\n")).toBe(now);
    expect(R.dbtVersion({ code: 0, out: "Core:\n  - installed: 1.8.3\n  - latest: 1.9.0" })).toBe("1.8");
  });

  it("a real command runs, with its exit code and what it says", () => {
    const r = R.execute("node -e \"console.log(312);process.exit(3)\"", tmp(), process.env);
    expect(r.code).toBe(3);
    expect(R.failuresOf(r, ["312", "313"])).toEqual(["exit code 3", "'313' is not in the output"]);
  });
});

describe("dpek workshop record, retest, stale and start --pr", () => {
  it("records only what holds; retest runs after --yes, stops at the first failure, and dates the page only when all hold", async () => {
    const w = world();
    const s = JSON.parse((await w.go("start", "--title", "CSV", "--lang", "nl", "--json")).out);
    writeFileSync(s.pageFile, PAGE);
    w.output["dbt run"] = { code: 0, out: "PASS=1" };
    w.output["dbt show"] = { code: 0, out: "1204" };
    expect((await w.go("retest", "--id", "csv")).err).toContain("nothing is recorded");
    expect((await w.go("record", "--id", "csv", "--step", "1", "--run", "dbt run", "--expect", "PASS=2")).err).toContain("not recorded: 'PASS=2' is not in the output");
    expect((await w.go("record", "--id", "csv", "--step", "1", "--run", "dbt run")).err).toContain("what does it prove?");
    expect((await w.go("record", "--id", "csv", "--step", "1", "--run", "dbt run", "--expect", "PASS=1")).code).toBe(0);
    expect((await w.go("record", "--id", "csv", "--step", "result", "--run", "dbt show", "--expect", "1.204")).code).toBe(0);
    expect((await w.go("check", "--id", "csv")).out).toContain("geen vastgelegd commando bewijst dit getal van het eindresultaat: 77");

    w.ran.length = 0;
    expect((await w.go("retest", "--id", "csv")).out).toContain("step 1: dbt run");
    expect(w.ran).toEqual([]);
    w.output["dbt run"] = { code: 1, out: "ERROR" };
    const bad = await w.go("retest", "--id", "csv", "--yes");
    expect(bad.code).not.toBe(0);
    expect(bad.out).toContain("1 command(s) after it did not run");
    expect(readFileSync(s.pageFile, "utf8")).toContain("01-02-2026");
    w.output["dbt run"] = { code: 0, out: "PASS=1" };
    w.output["dbt --version"] = { code: 0, out: "installed: 1.8.3" };
    expect((await w.go("retest", "--id", "csv", "--yes")).code).toBe(0);
    expect(readFileSync(s.pageFile, "utf8")).toContain("Laatst getest: 21-12-2026");
    expect(W.readState(w.ctx.env, "csv").testedWith).toEqual({ dbt: "1.8" });
  });

  it("stale: tested long ago, another dbt, changed outside dpek, or gone; a fresh one is not named", async () => {
    const w = world();
    for (const t of ["Oud", "Weg", "Vers"]) {
      await w.go("start", "--title", t, "--lang", "nl");
      const s = W.readState(w.ctx.env, t.toLowerCase());
      const md = PAGE.replace("01-02-2026", t === "Vers" ? "20-12-2026" : "01-02-2026");
      W.writeState(w.ctx.env, { ...s, publishedHash: W.hashOf(md), testedWith: { dbt: t === "Oud" ? "1.7" : "1.8" } });
      writeFileSync(join(s.folder, "steps.json"), JSON.stringify([{ step: "1", run: "x", expect: ["1"] }]));
      if (t !== "Weg") w.pages[`/Workshops/${t}`] = t === "Oud" ? `${md}\nedited` : md;
    }
    w.output["dbt --version"] = { code: 0, out: "installed: 1.8.3" };
    const r = await w.go("stale");
    expect(r.out).toContain("2 of 3 published page(s) need a look");
    expect(r.out).toContain("oud: last tested 323 days ago; tested with dbt 1.7, now 1.8; changed on the wiki outside dpek");
    expect(r.out).toContain("weg: the page is no longer on the wiki");
    expect(r.out).not.toContain("vers:");
  });

  it("a lesson from a pull request keeps its facts; one that cannot be read makes nothing", async () => {
    const w = world();
    const s = JSON.parse((await w.go("start", "--pr", "42", "--title", "Gebruik de nieuwe macro", "--json")).out);
    expect(s.pr).toBe("42");
    expect(JSON.parse(readFileSync(join(s.folder, "change.json"), "utf8")).kind).toBe("change-facts");
    expect((await w.go("start", "--pr", "9", "--title", "Bestaat niet")).err).toContain("pull request 9 not found");
    expect(existsSync(W.folderOf(w.ctx.env, "bestaat-niet"))).toBe(false);
    expect((await w.go("series", "--pr", "42", "--title", "X")).err).toContain("not a series or a guide");
  });
});
