import { EventEmitter } from "node:events";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DpekError, repeatedError, WaitAgain } from "../src/lib/errors.js";
import { readJournal } from "../src/lib/journal.js";
import { lineWriter, sleepWhileRead } from "../src/lib/output.js";
import { TEAM_FILE } from "../src/lib/team.js";
import { trace } from "../src/lib/trace.js";
import { commands, main, type CommandFn } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, sh, tmp, write } from "./helpers.js";
import { makeNamedRepo, newParent } from "./parity-helpers.js";

/** A context with its own file for repeated errors, so no test counts in another one's file. */
function ctxIn(dir: string) {
  const c = ctxFor(dir, fakeFetch([]).fn);
  c.ctx.env.DPEK_REPEAT_FILE = join(tmp("dpek-repeat-"), "repeat.json");
  c.ctx.now = () => Date.parse("2026-11-18T12:00:00Z");
  return c;
}

// the extension joins stderr and stdout into the message it shows: an error object on stdout would be said there twice
describe("--json: a failure prints nothing on stdout, one line on stderr and the exit code", () => {
  it("a dpek failure and an unexpected one: stdout stays empty", async () => {
    const registry: Record<string, CommandFn> = {
      demo: async () => {
        throw new DpekError("not signed in to Azure DevOps: run az login");
      },
      broken: async () => {
        throw new TypeError("Cannot read properties of undefined (reading 'id')");
      },
    };
    const { ctx, lines, errs } = ctxIn(tmp());
    expect(await main(["demo", "--json"], ctx, registry)).toBe(1);
    expect(await main(["broken", "--json"], ctx, registry)).toBe(1);
    expect(lines).toEqual([]);
    expect(errs).toEqual(["dpek: not signed in to Azure DevOps: run az login", "dpek: unexpected error: Cannot read properties of undefined (reading 'id')"]);
  });

  it("a failure before the command runs (a story link outside any repository): stdout stays empty", async () => {
    const home = tmp("dpek-home-");
    const { fn } = fakeFetch([{ match: /wit\/workitems\/43\?/, respond: () => ({ body: { id: 43, relations: [] } }) }]);
    const { ctx, lines, errs } = ctxFor(home, fn);
    ctx.env.DPEK_REPEAT_FILE = join(tmp("dpek-repeat-"), "repeat.json");
    ctx.env.DPEK_COMMON_ROOTS = tmp("dpek-git-");
    expect(await main(["story", "start", "https://dev.azure.com/ferron-test/test-project/_workitems/edit/43", "--json"], ctx, commands)).toBe(1);
    expect(lines).toEqual([]);
    expect(errs).toHaveLength(1);
    expect(errs[0]).toMatch(/^dpek: story 43 has no linked branch or pull request yet/);
  });

  it("a command that printed its own answer before it failed keeps stdout as it is (one document)", async () => {
    const registry: Record<string, CommandFn> = {
      demo: async (_argv, ctx) => {
        ctx.out(JSON.stringify({ error: { kind: "badInput", message: "its own" } }));
        throw new DpekError("its own");
      },
    };
    const { ctx, lines } = ctxIn(tmp());
    expect(await main(["demo", "--json"], ctx, registry)).toBe(1);
    expect(lines).toEqual(['{"error":{"kind":"badInput","message":"its own"}}']);
  });

  it("'still running' (exit 6): stdout stays empty too", async () => {
    const registry: Record<string, CommandFn> = {
      demo: async () => {
        throw new WaitAgain("still running after 5s; no failure: run the same command again");
      },
    };
    const { ctx, lines } = ctxIn(tmp());
    expect(await main(["demo", "--json"], ctx, registry)).toBe(6);
    expect(lines).toEqual([]);
  });

  it("a command this version does not know: exit 2, one line on stderr, nothing on stdout", async () => {
    const { ctx, lines, errs } = ctxIn(tmp());
    expect(await main(["statsu", "--json"], ctx, commands)).toBe(2);
    expect(errs).toHaveLength(1);
    expect(errs[0]).toMatch(/^dpek: unknown command 'statsu'; did you mean: status/);
    expect(lines).toEqual([]);
  });

  it("a real read: pr show --json of a pull request that is not there", async () => {
    const { dir } = makeRepo();
    const c = ctxFor(dir, fakeFetch([]).fn);
    c.ctx.env.DPEK_REPEAT_FILE = join(tmp("dpek-repeat-"), "repeat.json");
    expect(await main(["pr", "show", "--pr", "7", "--json"], c.ctx, commands)).toBe(1);
    expect(c.lines).toEqual([]);
    expect(c.errs).toHaveLength(1);
    expect(c.errs[0]).toMatch(/^dpek: PR !7 is not in repository 'test-repo'/);
  });
});

describe("--dry-run: nothing in the journal, and with --json only JSON on stdout", () => {
  const TEAM = "language: en\n";

  function repoWithTeam() {
    const { dir } = makeRepo();
    write(dir, TEAM_FILE, TEAM);
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "team"]);
    return dir;
  }

  it("team set --dry-run changes nothing and leaves no journal line; status --resume does not call it the last step", async () => {
    const dir = repoWithTeam();
    const dry = ctxIn(dir);
    expect(await main(["team", "set", "language", "nl", "--dry-run"], dry.ctx, commands)).toBe(0);
    expect(dry.lines.join("\n")).toContain("planned write(s), nothing was changed");
    expect(sh(dir, ["status", "--porcelain"])).toBe("");
    expect(readJournal(dir)).toEqual([]);
    const after = ctxIn(dir);
    await main(["status", "--resume"], after.ctx, commands);
    expect(after.lines.join("\n")).toContain("Last time: nothing recorded yet");
    // the real run is recorded
    expect(await main(["team", "set", "language", "nl"], ctxIn(dir).ctx, commands)).toBe(0);
    expect(readJournal(dir).map((e) => e.command)).toEqual(["dpek team set language nl"]);
  });

  it("a dry run that fails is no journal line either", async () => {
    const dir = repoWithTeam();
    const registry: Record<string, CommandFn> = {
      demo: async () => {
        throw new DpekError("nothing to do here");
      },
    };
    expect(await main(["demo", "--dry-run"], ctxIn(dir).ctx, registry)).toBe(1);
    expect(readJournal(dir)).toEqual([]);
    expect(await main(["demo"], ctxIn(dir).ctx, registry)).toBe(1);
    expect(readJournal(dir).map((e) => e.status)).toEqual(["failed"]);
  });

  it("--all-repos --dry-run writes no journal line per repository", async () => {
    const parent = newParent();
    const a = makeNamedRepo(parent, "repo-a");
    const b = makeNamedRepo(parent, "repo-b");
    const folder = join(parent, "worktrees", "story-5");
    const meta = { story: 5, branch: "feature/5-set-demo", repos: [] as { name: string; source: string; path: string }[] };
    for (const [name, r] of [["repo-a", a], ["repo-b", b]] as const) {
      const path = join(folder, name);
      sh(r.dir, ["worktree", "add", "-b", "feature/5-set-demo", path]);
      sh(path, ["config", "user.name", "Test"]);
      sh(path, ["config", "user.email", "test@example.invalid"]);
      meta.repos.push({ name, source: r.dir, path });
      write(path, "x.txt", "1\n");
    }
    write(folder, ".dpek-set.json", JSON.stringify(meta));
    const c = ctxIn(meta.repos[0].path);
    await main(["commit", "--all-repos", "--type", "feat", "--subject", "both", "--dry-run"], c.ctx, commands);
    expect(readJournal(meta.repos[0].path)).toEqual([]);
    expect(readJournal(meta.repos[1].path)).toEqual([]);
  });

  it("--json --dry-run: stdout is the command's JSON alone; the planned writes and the closing line are on stderr", async () => {
    const registry: Record<string, CommandFn> = {
      demo: async (_argv, ctx) => {
        trace.plan("would PATCH https://dev.azure.com/ferron-test/test-project/_apis/wit/workitems/7");
        ctx.out(JSON.stringify({ id: 7, state: "Done" }));
      },
    };
    const { ctx, lines, errs } = ctxIn(tmp());
    expect(await main(["demo", "--json", "--dry-run"], ctx, registry)).toBe(0);
    expect(lines).toEqual(['{"id":7,"state":"Done"}']);
    expect(errs).toEqual(["dry-run: would PATCH https://dev.azure.com/ferron-test/test-project/_apis/wit/workitems/7", "dry-run: 1 planned write(s), nothing was changed"]);
  });

  it("--json --dry-run of real reads parses: note list, status --resume, branch cleanup --offline, team init", async () => {
    const dir = repoWithTeam();
    for (const argv of [
      ["note", "list", "--json", "--dry-run"],
      ["status", "--resume", "--json", "--dry-run"],
      ["branch", "cleanup", "--dry-run", "--offline", "--json"],
      ["team", "init", "--team-repo", dir, "--everywhere", "--dry-run", "--json"],
    ]) {
      const c = ctxIn(dir);
      expect(await main(argv, c.ctx, commands), argv.join(" ")).toBe(0);
      expect(() => JSON.parse(c.lines.join("\n")), `${argv.join(" ")}: ${c.lines.join("\n")}`).not.toThrow();
      expect(c.errs.join("\n"), argv.join(" ")).toContain("dry-run: 0 planned write(s), nothing was changed");
    }
  });

  it("without --json the text of a dry run stays on stdout, and every line of a multi-line answer is marked", async () => {
    const registry: Record<string, CommandFn> = {
      demo: async (_argv, ctx) => {
        trace.plan("would run: git push origin feature/1-x");
        ctx.out("pushed feature/1-x\nnext: dpek pr create");
      },
    };
    const { ctx, lines, errs } = ctxIn(tmp());
    expect(await main(["demo", "--dry-run"], ctx, registry)).toBe(0);
    expect(lines).toEqual(["dry-run: would run: git push origin feature/1-x", "  (simulated) pushed feature/1-x\n  (simulated) next: dpek pr create", "dry-run: 1 planned write(s), nothing was changed"]);
    expect(errs).toEqual([]);
  });

  it("--json --dry-run that stops after the planned writes: exit 0 and one object on stdout; the plan and the reason on stderr", async () => {
    const registry: Record<string, CommandFn> = {
      demo: async () => {
        trace.plan("would POST https://dev.azure.com/ferron-test/test-project/_apis/git/pullrequests");
        throw new DpekError("the pull request was not made");
      },
      printed: async (_argv, ctx) => {
        trace.plan("would POST https://dev.azure.com/ferron-test/test-project/_apis/git/pullrequests");
        ctx.out(JSON.stringify({ id: 7 }));
        throw new DpekError("the reviewers need the real pull request");
      },
    };
    const { ctx, lines, errs } = ctxIn(tmp());
    expect(await main(["demo", "--json", "--dry-run"], ctx, registry)).toBe(0);
    expect(lines.map((l) => JSON.parse(l))).toEqual([{ dryRun: true, planned: 1, stopped: "the pull request was not made" }]);
    expect(errs).toEqual(["dry-run: would POST https://dev.azure.com/ferron-test/test-project/_apis/git/pullrequests", "dry-run: stopped after the planned writes above, because the later steps need the real results (the pull request was not made)"]);
    // the command printed its JSON before it stopped: that stays the one document
    const own = ctxIn(tmp());
    expect(await main(["printed", "--json", "--dry-run"], own.ctx, registry)).toBe(0);
    expect(own.lines).toEqual(['{"id":7}']);
    // without --json the text stays as it was
    const text = ctxIn(tmp());
    expect(await main(["demo", "--dry-run"], text.ctx, registry)).toBe(0);
    expect(text.lines.at(-1)).toMatch(/^dry-run: stopped after the planned writes above/);
    expect(text.lines.join("\n")).not.toContain("{");
  });

  it("commit --dry-run --json in a repository: exit 0 and stdout parses", async () => {
    const { dir } = makeRepo();
    sh(dir, ["switch", "-q", "-c", "feature/1-dry"]);
    write(dir, "new.txt", "1\n");
    const c = ctxIn(dir);
    expect(await main(["commit", "--type", "feat", "--subject", "dry", "--dry-run", "--json"], c.ctx, commands)).toBe(0);
    expect(JSON.parse(c.lines.join("\n"))).toMatchObject({ dryRun: true, planned: 1 });
    expect(c.errs.join("\n")).toContain("dry-run: stopped after the planned writes above");
    expect(sh(dir, ["status", "--porcelain"])).toBe("?? new.txt");
  });
});

describe("'the same answer Nx' only when the answer is the same", () => {
  const NOW = Date.parse("2026-11-18T12:00:00Z");
  const file = () => join(tmp("dpek-repeat-"), "repeat.json");

  /** A check that prints its report and then fails with one fixed message, like dpek sonar check. */
  function check(reports: string[][], exitCode?: number): Record<string, CommandFn> {
    let round = 0;
    return {
      demo: async (_argv, ctx) => {
        for (const l of reports[Math.min(round++, reports.length - 1)]) ctx.out(l);
        throw Object.assign(new DpekError("found 1 thing(s) in this change (listed above): fix them, then run the check again"), exitCode ? { exitCode } : {});
      },
    };
  }

  it("another failure under the same message is not called the same answer; the same lines again are, without 'go on without it'", async () => {
    const registry = check([["secret: config.py:3: a token"], ["secret: settings.py:9: a password"], ["secret: settings.py:9: a password"]], 51);
    const c = ctxIn(tmp());
    expect(await main(["demo"], c.ctx, registry)).toBe(51);
    expect(await main(["demo"], c.ctx, registry)).toBe(51);
    expect(c.errs.join("\n")).not.toContain("the same answer");
    c.errs.length = 0;
    expect(await main(["demo"], c.ctx, registry)).toBe(51);
    expect(c.errs).toHaveLength(1);
    expect(c.errs[0]).toMatch(/^dpek: found 1 thing\(s\) in this change \(listed above\): fix them, then run the check again \(the same answer 2x since \d\d:\d\d: change the cause first\)$/);
  });

  it("a report that differs only in clock times and durations is the same answer", async () => {
    const registry = check([["[21:44:03] 1 failed, 2 passed in 0.34s"], ["[21:45:10] 1 failed, 2 passed in 1.2 s"]]);
    const c = ctxIn(tmp());
    await main(["demo"], c.ctx, registry);
    c.errs.length = 0;
    await main(["demo"], c.ctx, registry);
    expect(c.errs.join("\n")).toContain("(the same answer 2x since ");
  });

  it("a message that only gives a tool's exit code: the same answer only with the same report of the run", () => {
    const f = file();
    const dbt = "dbt build failed (exit 1)";
    const broken = ["dbt build failed (exit 1): 1 error, 4 pass", "  error model stg_orders (models/stg_orders.sql): column ordr_id does not exist"];
    // nothing printed: the cause is unknown here, so never called the same
    expect(repeatedError("/repo", "dbt build", dbt, NOW, f)).toBe(dbt);
    expect(repeatedError("/repo", "dbt build", dbt, NOW + 60_000, f)).toBe(dbt);
    // the same failing model again is the same answer; a check's findings are never something to go on without
    expect(repeatedError("/repo", "dbt build", dbt, NOW + 120_000, f, broken)).toBe(dbt);
    expect(repeatedError("/repo", "dbt build", dbt, NOW + 180_000, f, broken)).toMatch(/^dbt build failed \(exit 1\) \(the same answer 2x since \d\d:\d\d: change the cause first\)$/);
    // another failing model under the same message is a new answer
    expect(repeatedError("/repo", "dbt build", dbt, NOW + 240_000, f, [broken[0], "  error model fct_sales (models/fct_sales.sql): division by zero"])).toBe(dbt);
    // a test run prints only its plan here (its own output goes straight to the terminal): never called the same
    const tests = "tests failed (exit 1): python -m pytest -q tests/test_orders.py";
    const plan = ["changed vs main (merge base 2b56430): 1 file(s)", "running: python -m pytest -q tests/test_orders.py"];
    for (const at of [0, 60_000, 120_000]) expect(repeatedError("/repo", "test changed", tests, NOW + at, f, plan)).toBe(tests);
  });

  it("a failure with nothing printed before it keeps the full line the second time", () => {
    const f = file();
    const m = "no pull request for this branch: dpek pr create";
    expect(repeatedError("/repo", "pr show", m, NOW, f)).toBe(m);
    expect(repeatedError("/repo", "pr show", m, NOW + 60_000, f)).toMatch(/^no pull request for this branch: dpek pr create \(the same answer 2x since \d\d:\d\d: change the cause first, or go on without it\)$/);
    // another folder or another command starts its own count
    expect(repeatedError("/other", "pr show", m, NOW + 60_000, f)).toBe(m);
  });
});

describe("output piped to a reader that stops early (| head)", () => {
  /** A stand-in for process.stdout: keeps what was written and can report a closed pipe. */
  function fakeStream() {
    const s = new EventEmitter() as EventEmitter & { written: string[]; write: (t: string) => boolean };
    s.written = [];
    s.write = (t) => (s.written.push(t), true);
    return s;
  }

  it("lines are written until the pipe reports its reader gone; after that they are dropped, without an error", () => {
    const s = fakeStream();
    const w = lineWriter(s as unknown as NodeJS.WritableStream);
    w.write("one");
    expect(w.gone()).toBe(false);
    s.emit("error", Object.assign(new Error("EPIPE: broken pipe, write"), { code: "EPIPE" }));
    w.write("two");
    expect(s.written).toEqual(["one\n"]);
    expect(w.gone()).toBe(true);
  });

  it("another write error is not hidden", () => {
    const s = fakeStream();
    lineWriter(s as unknown as NodeJS.WritableStream);
    expect(() => s.emit("error", Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" }))).toThrow("ENOSPC");
  });

  it("a wait that only reads ends at its next poll once nobody reads it: 'still running' (exit 6), one line that says why", async () => {
    let read = true;
    const registry: Record<string, CommandFn> = {
      demo: async (_argv, ctx) => {
        for (let i = 0; ; i++) {
          ctx.out(`poll ${i}`);
          if (i === 1) read = false;
          await ctx.sleep!(1);
        }
      },
    };
    const c = ctxIn(tmp());
    c.ctx.sleep = sleepWhileRead(() => !read);
    expect(await main(["demo"], c.ctx, registry)).toBe(6);
    expect(c.lines).toEqual(["poll 0", "poll 1"]);
    expect(c.errs).toEqual(["dpek: stopped waiting: the output is no longer read (a closed pipe, for example `| head`); what was waited for goes on: run the same command again without that pipe"]);
  });
});
