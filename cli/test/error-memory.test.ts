import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Ctx } from "../src/lib/context.js";
import { KNOWN_FIXES } from "../src/lib/knownFixes.js";
import { errorsDir, knownLines, noteWorkErrorsNow, openErrorLines, recordErrors } from "../src/lib/workErrors.js";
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
    expect(knownLines(first)).toEqual([`error saved [${first[0].id}]: new on this PC. If retest passes, save privately: dpek insights remember --error ${first[0].id} --cause "<cause>" --fix "<change>" --proof "<test result>"`]);
    expect(knownLines(recordErrors(e, [{ source: "pipeline", message: ERR, ref: "run-1", branch: "feature/12-orders" }], NOW))).toEqual([]);
  });

  it("at a commit: errors of this branch from the last week without a fix, one line each with the learn command", () => {
    const e = env();
    const [n] = recordErrors(e, [{ source: "pipeline", message: ERR, ref: "run-1", branch: "feature/12-orders" }], NOW);
    recordErrors(e, [{ source: "pytest", message: "AssertionError: expected 3 rows, got 2", ref: "t-1", branch: "feature/other" }], NOW);
    recordErrors(e, [{ source: "pipeline", message: "ValueError: an old error of last month", ref: "run-0", branch: "feature/12-orders" }], NOW - 20 * 86_400_000);
    const lines = openErrorLines(e, "feature/12-orders", NOW);
    expect(lines).toEqual([`error [${n.id}] of this branch has no fix saved yet (${ERR}): if this commit fixes it, after a successful retest save privately: dpek insights remember --error ${n.id} --cause "<cause>" --fix "<change>" --proof "<test result>"`]);
    expect(openErrorLines(e, "main", NOW)).toEqual([]);
  });

  it("offers a verified private fix from failure and commit hints without sharing the PR", async () => {
    const { dir } = makeRepo();
    const e = env();
    const out: string[] = [];
    const requests: string[] = [];
    const ctx: Ctx = { cwd: dir, env: e, fetch: (async (url) => {
      requests.push(String(url));
      throw new Error("a private note must not call Azure DevOps");
    }) as typeof fetch, out: (l) => out.push(l), err: (l) => out.push(l), sleep: async () => {}, now: () => NOW };
    const error = { source: "pipeline" as const, message: ERR, ref: "run-1", branch: "feature/12-orders" };
    const first = noteWorkErrorsNow(ctx, [error]);
    const [n] = recordErrors(e, [error], NOW);
    const again = noteWorkErrorsNow(ctx, [{ ...error, ref: "run-2" }]);
    const commit = openErrorLines(e, error.branch, NOW);
    const hint = `dpek insights remember --error ${n.id} --cause "<cause>" --fix "<change>" --proof "<test result>"`;
    for (const lines of [first, again, commit]) {
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain(hint);
      expect(lines[0]).toContain("retest");
      expect(lines[0]).not.toContain("dpek errors learn");
    }
    const index = join(errorsDir(e), "index.json");
    const before = readFileSync(index, "utf8");
    expect(await main(["insights", "remember", "--error", n.id, "--cause", "Copy job had not run", "--fix", "Wait for the copy job"], ctx, commands)).not.toBe(0);
    expect(out.join("\n")).toContain("cause, fix and verification");
    out.length = 0;
    expect(await main(["insights", "remember", "--error", n.id, "--cause", "Copy job had not run", "--fix", "Wait for the copy job", "--proof", "run 3 passed"], ctx, commands)).toBe(0);
    expect(out.join("\n")).toContain("Lokaal vastgelegd");
    expect(requests).toEqual([]);
    expect(readFileSync(index, "utf8")).toBe(before);
    const notes = join(e.DPEK_CONFIG_HOME!, "insights", "private-notes");
    const file = readdirSync(notes).find((f) => f.startsWith(`${n.id}-`))!;
    expect(readFileSync(join(notes, file), "utf8")).toContain("Verified: run 3 passed");
    expect(sh(dir, ["status", "--porcelain"]).trim()).toBe("");
    out.length = 0;
    expect(await main(["errors", "learn", "--help", "--full"], ctx, commands)).toBe(0);
    expect(out.join("\n")).toContain('shares a work fix through the branch PR, section "Fixed errors"');
    expect(out.join("\n")).toContain("For private verified notes use dpek insights remember");
    expect(out.join("\n")).toContain("area environment and stays in the local list only");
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

describe("Mijn kennis · Fouten", () => {
  const local = () => {
    const e = env();
    const out: string[] = [];
    const ctx: Ctx = { cwd: mkdtempSync(join(tmpdir(), "knowledge-")), env: e, fetch: async () => { throw new Error("local only"); }, out: line => out.push(line), err: line => out.push(line), now: () => NOW };
    const seen = (ref: string, message = ERR) => recordErrors(e, [{ source: "pipeline", message, branch: "feature/12-orders", ref }], NOW)[0];
    const recall = async (term = "", kind = "error") => {
      expect(await main(["insights", "recall", "--kind", kind, "--query", term, "--json"], ctx, commands)).toBe(0);
      return JSON.parse(out.at(-1)!);
    };
    return { ctx, e, seen, recall };
  };

  it("shows a private solution on its error after a retest without copying it to the error log or commit output", async () => {
    const { ctx, e, seen, recall } = local();
    const n = seen("build-1");
    seen("build-2");
    const path = join(errorsDir(e), "index.json");
    const before = readFileSync(path, "utf8");
    expect(await main(["insights", "remember", "--error", n.id, "--cause", "Missing schema", "--fix", "Refresh staging metadata", "--proof", "Test 3 passed"], ctx, commands)).toBe(0);
    const result = await recall();
    expect(result.total).toBe(1);
    const entry = result.entries[0];
    expect(entry.detail).toContain("Refresh staging metadata");
    expect(entry.detail).toContain("Test 3 passed");
    expect(entry.detail).toContain("Missing schema");
    expect(entry).toMatchObject({ errorId: n.id, resolution: "private", count: 2, notes: 1 });
    expect(entry.source).toContain("2x");
    expect(entry.title).toContain("Privéoplossing");
    expect((await recall("staging metadata")).entries[0]).toEqual(entry);
    expect((await recall(n.id, "private")).entries[0].errorId).toBe(n.id);
    expect(readFileSync(path, "utf8")).toBe(before);
    const lines = [...openErrorLines(e, "feature/12-orders", NOW), ...noteWorkErrorsNow(ctx, [{ source: "pipeline", message: ERR, ref: "build-3" }])].join("\n");
    expect(lines).not.toContain("Refresh staging metadata");
    expect(lines).not.toContain("no fix");
    expect(lines).toContain("recall " + n.id);
  });

  it("accepts a private solution file for just the selected error, including when a similar error is on the same branch", async () => {
    const { ctx, e, seen, recall } = local();
    const unauthorized = seen("build-1", "Request failed with status 401 while reading the deployment settings");
    const forbidden = seen("build-2", "Request failed with status 403 while reading the deployment settings");
    expect(unauthorized.id).not.toBe(forbidden.id);
    const file = join(ctx.cwd, "solution.json");
    const proof = { cause: "Wrong account", fix: "Select the service account", proof: "Read step 11 succeeded" };
    const args = ["insights", "remember", "--error", forbidden.id, "--solution-file", file, "--json"];
    for (const invalid of ["{", "null", JSON.stringify({ ...proof, proof: "" }), JSON.stringify({ ...proof, fix: "a\nb" })]) {
      write(ctx.cwd, "solution.json", invalid);
      expect(await main(args, ctx, commands)).not.toBe(0);
    }
    expect((await recall("", "private")).total).toBe(0);
    write(ctx.cwd, "solution.json", JSON.stringify(proof));
    expect(await main([...args, "--query", "other"], ctx, commands)).not.toBe(0);
    expect(await main(args, ctx, commands)).toBe(0);
    expect(await main(args, ctx, commands)).toBe(0);
    expect((await recall(forbidden.id)).entries[0]).toMatchObject({ resolution: "private", notes: 1, detail: expect.stringContaining(proof.proof) });
    expect((await recall(unauthorized.id)).entries[0]).toMatchObject({ resolution: "open", notes: 0, detail: expect.not.stringContaining(proof.fix) });
    expect(openErrorLines(e, "feature/12-orders", NOW)).toEqual([expect.stringContaining(unauthorized.id)]);
  });

  it("keeps a plain note separate from proof, even when it mentions a change", async () => {
    const { ctx, e, seen, recall } = local();
    const n = seen("job-1");
    write(ctx.cwd, "note.md", "Cause: missing package\nFix: install the optional extra");
    expect(await main(["insights", "remember", "--from", join(ctx.cwd, "note.md"), "--error", n.id], ctx, commands)).toBe(0);
    expect((await recall()).entries[0]).toMatchObject({ resolution: "note", notes: 1, detail: expect.stringContaining("Nog geen oplossing") });
    expect(openErrorLines(e, "feature/12-orders", NOW)).toEqual([expect.stringContaining(n.id)]);
    expect((await recall(n.id, "private")).entries[0].detail).toContain("Gekoppeld aan fout " + n.id);
    const lines = noteWorkErrorsNow(ctx, [{ source: "pipeline", message: ERR, ref: "job-2" }]).join("\n");
    expect(lines).toContain("Private note available");
    expect(lines).not.toContain("optional extra");
  });

  it("ignores colour codes and generic script exits, and keeps the real error with its previous ID", async () => {
    const { seen, recall } = local();
    expect(seen("job-1", "\x1b[31m\x1b[0m\x1b[0m")).toBeUndefined();
    expect(seen("job-1", "Script failed with exit code: 1")).toBeUndefined();
    const first = seen("job-1", "\x1b[31m" + ERR + "\x1b[0m");
    expect(seen("job-2").id).toBe(first.id);
    const row = (await recall()).entries[0];
    expect(row.count).toBe(2);
    expect(row.title).not.toContain("[31m");
  });
});
