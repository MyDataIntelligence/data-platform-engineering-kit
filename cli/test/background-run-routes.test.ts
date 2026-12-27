import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { boardFor, readJobs } from "../src/lib/jobs.js";
import { localRuns, recordLocalRun } from "../src/lib/localTests.js";
import { TEAM_FILE } from "../src/lib/team.js";
import { backgroundFile, readBackground } from "../src/lib/testBackground.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, sh, write } from "./helpers.js";
import { routeJson } from "./route-output.js";

describe("test background-run (internal worker)", () => {
  it.each([{ code: 0, state: "passed", job: "done" }, { code: 1, state: "failed", job: "failed" }])(
    "consumes the pending state and records a $state result",
    async ({ code, state, job }) => {
      const { dir } = makeRepo();
      const test = "tests/unit/test_orders.py";
      const command = `node suite.js ${test}`;
      const branch = "feature/42-orders";
      write(dir, TEAM_FILE, 'repositories:\n  - name: test-repo\n    defaultTarget: main\ntests:\n  command: "node suite.js {tests}"\n');
      write(dir, "suite.js", `console.log(process.argv[2] === ${JSON.stringify(test)} ? "${code ? "1 failed" : "1 passed"}" : "unexpected selection"); process.exit(${code});\n`);
      write(dir, "src/orders.py", "def o(): return 1\n");
      write(dir, test, "from src import orders\n");
      sh(dir, ["add", "."]);
      sh(dir, ["commit", "-m", "Fixture"]);
      sh(dir, ["push", "origin", "main"]);
      sh(dir, ["checkout", "-b", branch]);
      write(dir, "src/orders.py", "def o(): return 2\n");

      recordLocalRun(dir, { command, exit: 0, passed: 1, durationMs: 200_000, at: "2026-12-01T10:00:00.000Z", head: "0000000", branch: "feature/41-other", files: [] });
      const f = fakeFetch([]);
      const t = ctxFor(dir, f.fn);
      const spawned: string[][] = [];
      t.ctx.spawnBackground = (argv) => spawned.push(argv);
      expect(await main(["test", "changed", "--run"], t.ctx)).toBe(0);
      expect(spawned).toEqual([["test", "background-run", "--state", backgroundFile(dir)]]);
      expect(readBackground(dir)).toMatchObject({ state: "running", commands: [command] });

      // Exercise exactly the invocation the parent emits, without a detached process or a real test environment.
      expect(await main(spawned[0], t.ctx)).toBe(0);
      const recorded = readBackground(dir)!;
      expect(recorded).toMatchObject({ state, exit: code, head: sh(dir, ["rev-parse", "HEAD"]), branch });
      expect(readFileSync(recorded.log, "utf8")).toContain(code ? "1 failed" : "1 passed");
      expect(localRuns(dir, branch)).toMatchObject([{ command, exit: code, ...(code ? { failed: 1 } : { passed: 1 }) }]);
      expect(readJobs(boardFor(t.ctx, { id: "42" }))).toMatchObject([{ state: job }]);
      expect(await routeJson(t, ["test", "status", "--json"])).toMatchObject({ state, exit: code });
      expect(f.calls).toEqual([]);
    },
  );
});
