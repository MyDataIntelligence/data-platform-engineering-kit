import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Ctx } from "../src/lib/context.js";
import { KNOWN_FIXES } from "../src/lib/knownFixes.js";
import { knownLines, openErrorLines, recordErrors } from "../src/lib/workErrors.js";
import { commands, main } from "../src/router.js";
import { makeRepo, sh, write } from "./helpers.js";

// Synthetic errors of a feature branch; the user hears when one is kept, and finds its fix again.
const NOW = Date.parse("2026-12-06T10:00:00Z");
const env = (): NodeJS.ProcessEnv => {
  const base = mkdtempSync(join(tmpdir(), "dpek-errmem-"));
  return { DPEK_HOME: join(base, "home"), DPEK_CONFIG_HOME: join(base, "config"), DPEK_REPEAT_FILE: join(base, "repeat.json") };
};
const ERR = "KeyError: 'orders_20261201' in load_orders";

describe("the error memory says what it keeps", () => {
  it("a new error is one 'error saved' line; the same run read again is not saved twice", () => {
    const e = env();
    const first = recordErrors(e, [{ source: "pipeline", message: ERR, ref: "run-1", branch: "feature/12-orders" }], NOW);
    expect(knownLines(first)).toEqual([expect.stringMatching(/^error saved \[[0-9a-f]{10}\]: the first time, kept on this PC \(after the fix: dpek errors learn [0-9a-f]{10} /)]);
    expect(knownLines(recordErrors(e, [{ source: "pipeline", message: ERR, ref: "run-1", branch: "feature/12-orders" }], NOW))).toEqual([]);
  });

  it("at a commit: errors of this branch from the last week without a fix, one line each with the learn command", () => {
    const e = env();
    const [n] = recordErrors(e, [{ source: "pipeline", message: ERR, ref: "run-1", branch: "feature/12-orders" }], NOW);
    recordErrors(e, [{ source: "pytest", message: "AssertionError: expected 3 rows, got 2", ref: "t-1", branch: "feature/other" }], NOW);
    recordErrors(e, [{ source: "pipeline", message: "ValueError: an old error of last month", ref: "run-0", branch: "feature/12-orders" }], NOW - 20 * 86_400_000);
    const lines = openErrorLines(e, "feature/12-orders", NOW);
    expect(lines).toEqual([`error [${n.id}] of this branch has no fix saved yet (${ERR}): does this commit fix it, then dpek errors learn ${n.id} --cause "..." --fix "..."`]);
    expect(openErrorLines(e, "main", NOW)).toEqual([]);
  });

  it("errors learn says 'fix saved'; after it the commit line is gone and search finds the fix", async () => {
    const { dir } = makeRepo();
    const e = env();
    const out: string[] = [];
    // not signed in, as in CI: the developer's own az is never asked for a token
    const exec = () => {
      throw new Error("not signed in");
    };
    const ctx: Ctx = { cwd: dir, env: e, exec, fetch: (async () => new Response("{}")) as typeof fetch, out: (l) => out.push(l), err: (l) => out.push(l), sleep: async () => {}, now: () => NOW };
    const [n] = recordErrors(e, [{ source: "pipeline", message: ERR, ref: "run-1", branch: "feature/12-orders" }], NOW);
    expect(await main(["errors", "learn", n.id, "--cause", "The copy job had not run yet.", "--fix", "Run the copy job first."], ctx, commands)).toBe(0);
    expect(out.join("\n")).toContain(`fix saved for error ${n.id}`);
    expect(openErrorLines(e, "feature/12-orders", NOW)).toEqual([]);
    out.length = 0;
    expect(await main(["errors", "search", "orders copy"], ctx, commands)).toBe(0);
    expect(out.join("\n")).toContain(n.id);
    // the same error of another day, asked in a few words (a real agent run searched exactly this)
    out.length = 0;
    expect(await main(["errors", "search", "KeyError: 'orders_20261205'"], ctx, commands)).toBe(0);
    expect(out.join("\n")).toContain(n.id);
    expect(out.join("\n")).toContain("  fix (saved on this PC, not shared with the team yet): Run the copy job first.");
    out.length = 0;
    expect(await main(["errors", "search", "KeyError: 'customers_20261205'"], ctx, commands)).toBe(0);
    expect(out.join("\n")).not.toContain(n.id);
  });

  it("errors search also finds a fix in the team pack's older known-fixes.md", async () => {
    const { dir } = makeRepo();
    write(dir, KNOWN_FIXES, "# Known fixes\n\n## ModuleNotFoundError: No module named 'fabric_cicd'\nFix: pip install fabric-cicd in Python 3.11; on this PC: dpek test skip-here add fabric_cicd\n");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "docs: known fix"]);
    const out: string[] = [];
    const ctx: Ctx = { cwd: dir, env: env(), fetch: (async () => new Response("{}")) as typeof fetch, out: (l) => out.push(l), err: (l) => out.push(l), sleep: async () => {}, now: () => NOW };
    expect(await main(["errors", "search", "fabric_cicd module"], ctx, commands)).toBe(0);
    expect(out.join("\n")).toContain("known fix (known-fixes.md): ModuleNotFoundError: No module named 'fabric_cicd' | pip install fabric-cicd in Python 3.11");
    out.length = 0;
    expect(await main(["errors", "search", "nothing like this"], ctx, commands)).toBe(0);
    expect(out.join("\n")).toContain("no logged error matches (this PC, the team's approved errors and known-fixes.md were searched)");
  });
});
