import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runChecks } from "../src/lib/doctor.js";
import { dailyShimRepair, fixShims, globalShimDir, isValidShim, nodeCommand, planShims, shimsCheck, shimState, shimTexts, SHIM_NAMES } from "../src/lib/shims.js";
import { ctxFor, fakeFetch, tmp } from "./helpers.js";

/** A folder standing in for the npm prefix on Windows: node_modules/data-platform-engineering-kit/dist/cli.js and what npm left beside it. */
function prefix(files: Record<string, string>) {
  const dir = tmp("dpek-shims-");
  const dist = join(dir, "node_modules", "data-platform-engineering-kit", "dist");
  mkdirSync(dist, { recursive: true });
  writeFileSync(join(dist, "cli.js"), "// cli\n");
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return { dir, cli: join(dist, "cli.js") };
}

const T = shimTexts();
const names = (dir: string) => readdirSync(dir).filter((n) => n !== "node_modules").sort();

describe("the dpek command that vanished after a half-done npm update on Windows (.dpek-XXXXXXXX files, no dpek.cmd)", () => {
  it("the shim folder is the parent of the global node_modules, only on Windows and only for a global install", () => {
    const { dir, cli } = prefix({});
    expect(globalShimDir(cli, "win32")).toBe(dir);
    expect(globalShimDir(join(dir, "node_modules", "data-platform-engineering-kit", "dist"), "win32")).toBe(dir);
    // npm links the command on other platforms; a checkout is no install
    expect(globalShimDir(cli, "linux")).toBeUndefined();
    expect(globalShimDir(join(dir, "src", "lib", "shims.ts"), "win32")).toBeUndefined();
    // a project's dependency (package.json beside node_modules) and a package inside another node_modules
    writeFileSync(join(dir, "package.json"), "{}");
    expect(globalShimDir(cli, "win32")).toBeUndefined();
    expect(globalShimDir(join(tmp(), "node_modules", ".pnpm", "x", "node_modules", "data-platform-engineering-kit", "dist", "cli.js"), "win32")).toBeUndefined();
  });

  it("the standard npm shims start dist/cli.js of the package; the .cmd has Windows line ends", () => {
    for (const n of SHIM_NAMES) expect(isValidShim(n, T[n])).toBe(true);
    expect(T["dpek.cmd"]).toContain('"%dp0%\\node_modules\\data-platform-engineering-kit\\dist\\cli.js" %*');
    expect(T["dpek.cmd"].split("\r\n").length).toBeGreaterThan(10);
    expect(T.dpek.startsWith("#!/bin/sh\n")).toBe(true);
    expect(T.dpek).toContain(`sed -e 's,\\\\,/,g'`);
    expect(T["dpek.ps1"]).toContain('& "node$exe"  "$basedir/node_modules/data-platform-engineering-kit/dist/cli.js" $args');
    expect(isValidShim("dpek.cmd", "@ECHO off\r\nnode other.js %*")).toBe(false);
    expect(isValidShim("dpek", T["dpek.cmd"])).toBe(false);
  });

  it("the plan from the file names: a working leftover gets its name back, a broken one is written new, a leftover beside its shim goes", () => {
    expect(planShims(["dpek", "dpek.cmd", "dpek.ps1", "node_modules", "other.cmd"], () => true)).toEqual({ missing: [], rename: [], write: [], remove: [] });
    expect(planShims([".dpek-bcIsVXMa", ".dpek.cmd-wHz11ySN", ".dpek.cmd-aaaa1111", "dpek.ps1", ".dpek.ps1-HrjArGDF", ".dpekrc", ".other-bcIsVXMa"], (l) => l !== ".dpek-bcIsVXMa")).toEqual({
      missing: ["dpek", "dpek.cmd"],
      rename: [{ from: ".dpek.cmd-aaaa1111", to: "dpek.cmd" }],
      write: ["dpek"],
      remove: [".dpek-bcIsVXMa", ".dpek.cmd-wHz11ySN", ".dpek.ps1-HrjArGDF"],
    });
  });

  it("doctor: FIX with the node command while the command is gone; doctor --fix puts the three files back and the leftovers are gone", () => {
    const { dir, cli } = prefix({ ".dpek-bcIsVXMa": T.dpek, ".dpek.cmd-wHz11ySN": "half a file", ".dpek.ps1-HrjArGDF": T["dpek.ps1"], "other.cmd": "x" });
    const check = shimsCheck(cli, "win32")!;
    expect(check.status).toBe("FIX");
    expect(check.detail).toBe(`the dpek command is gone from ${dir}: dpek, dpek.cmd, dpek.ps1 missing (npm left a half-done update: .dpek-* files)`);
    expect(check.fix).toBe(`${nodeCommand(dir)} doctor --fix`);
    expect(check.fix).toContain(join("node_modules", "data-platform-engineering-kit", "dist", "cli.js"));
    // the doctor's list carries it (the install path stands in for the running code)
    const { ctx } = ctxFor(tmp(), fakeFetch([]).fn);
    expect(runChecks({ ...ctx, installPath: cli }, "win32").find((c) => c.name === "shims")?.status).toBe("FIX");
    expect(runChecks({ ...ctx, installPath: cli }, "linux").find((c) => c.name === "shims")).toBeUndefined();

    expect(fixShims(cli, "win32")).toBe(`dpek: the dpek command was gone from ${dir} (npm left a half-done update: .dpek-* files); put back dpek, dpek.cmd, dpek.ps1. dpek works again in this shell.`);
    expect(names(dir)).toEqual(["dpek", "dpek.cmd", "dpek.ps1", "other.cmd"]);
    expect(readFileSync(join(dir, "dpek.cmd"), "utf8")).toBe(T["dpek.cmd"]);
    expect(readFileSync(join(dir, "dpek"), "utf8")).toBe(T.dpek);
    expect(shimsCheck(cli, "win32")).toEqual({ name: "shims", status: "OK", detail: `dpek, dpek.cmd, dpek.ps1 in ${dir}` });
    expect(fixShims(cli, "win32")).toBe("");
    expect(fixShims(cli, "linux")).toBe("");
  });

  it("doctor --fix also writes the shims when nothing is left of them, and clears leftovers beside real shims", () => {
    const gone = prefix({});
    expect(shimState(gone.dir)!.plan.write).toEqual(["dpek", "dpek.cmd", "dpek.ps1"]);
    expect(fixShims(gone.cli, "win32")).toContain("put back dpek, dpek.cmd, dpek.ps1");
    const extra = prefix({ dpek: T.dpek, "dpek.cmd": T["dpek.cmd"], "dpek.ps1": T["dpek.ps1"], ".dpek.cmd-wHz11ySN": T["dpek.cmd"] });
    expect(fixShims(extra.cli, "win32")).toBe("");
    expect(names(extra.dir)).toEqual(["dpek", "dpek.cmd", "dpek.ps1"]);
  });

  it("every run on Windows: at most once a day, silent unless it repaired; only the half-done state, never a folder without leftovers", () => {
    const env = { DPEK_CONFIG_HOME: tmp("dpek-shims-home-") };
    const now = Date.parse("2026-03-02T10:00:00Z");
    const fine = prefix({ dpek: T.dpek, "dpek.cmd": T["dpek.cmd"], "dpek.ps1": T["dpek.ps1"] });
    expect(dailyShimRepair(env, now, fine.cli, "win32")).toBe("");
    expect(existsSync(join(env.DPEK_CONFIG_HOME, "shims-checked"))).toBe(true);

    const broken = prefix({ ".dpek-bcIsVXMa": T.dpek, ".dpek.cmd-wHz11ySN": T["dpek.cmd"], ".dpek.ps1-HrjArGDF": T["dpek.ps1"] });
    // checked less than a day ago: not looked at
    expect(dailyShimRepair(env, now + 60_000, broken.cli, "win32")).toBe("");
    expect(names(broken.dir)).toHaveLength(3);
    expect(names(broken.dir).every((n) => n.startsWith(".dpek"))).toBe(true);
    // the next day: repaired, one line
    const day = 24 * 60 * 60 * 1000;
    expect(dailyShimRepair(env, now + day + 1, broken.cli, "win32")).toBe(`dpek: the dpek command was gone from ${broken.dir} (npm left a half-done update: .dpek-* files); put back dpek, dpek.cmd, dpek.ps1. dpek works again in this shell.`);
    expect(names(broken.dir)).toEqual(["dpek", "dpek.cmd", "dpek.ps1"]);

    // no leftovers and no shims (not the half-done state): left alone; an npm install that is running (shims and leftovers) too
    const empty = prefix({});
    expect(dailyShimRepair(env, now + 3 * day, empty.cli, "win32")).toBe("");
    expect(names(empty.dir)).toEqual([]);
    const running = prefix({ dpek: T.dpek, "dpek.cmd": T["dpek.cmd"], "dpek.ps1": T["dpek.ps1"], ".dpek-bcIsVXMa": T.dpek });
    expect(dailyShimRepair(env, now + 5 * day, running.cli, "win32")).toBe("");
    expect(names(running.dir)).toContain(".dpek-bcIsVXMa");
    // other platforms and a checkout: nothing, not even the stamp
    const other = { DPEK_CONFIG_HOME: tmp("dpek-shims-home-") };
    expect(dailyShimRepair(other, now, broken.cli, "linux")).toBe("");
    expect(dailyShimRepair(other, now, join(tmp(), "src", "lib", "shims.ts"), "win32")).toBe("");
    expect(existsSync(join(other.DPEK_CONFIG_HOME, "shims-checked"))).toBe(false);
  });
});
