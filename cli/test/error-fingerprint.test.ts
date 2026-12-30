import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { knowledge } from "../src/lib/attention.js";
import type { Ctx } from "../src/lib/context.js";
import { normalizeError } from "../src/lib/errorSignature.js";
import { cleanMessage, errorsDir, fingerprint, knownLines, matchWorkErrors, noteWorkErrorsNow, openErrorLines, readIndex, recordErrors, settingsOf, teamFiles, teamIndexFile, updateIndex, type ErrorEntry, type TeamEntry } from "../src/lib/workErrors.js";
import { commands, main } from "../src/router.js";
import { fakeFetch, type Route } from "./helpers.js";

// The id of a work error: the numbers that tell one error from another count (an HTTP status, an error code, an exit code,
// the operands of an assertion); what changes from run to run does not. A fix saved under the id an older dpek gave (every
// number dropped) is still found. Synthetic organisation and project; every test works in its own temporary folder.

const NOW = Date.parse("2026-12-12T10:00:00Z");
const bases: string[] = [];
afterEach(() => {
  for (const b of bases.splice(0)) rmSync(b, { recursive: true, force: true, maxRetries: 3 });
});

function world(routes: Route[] = []) {
  const base = mkdtempSync(join(tmpdir(), "dpek-errid-"));
  bases.push(base);
  const cwd = join(base, "work");
  mkdirSync(cwd);
  const env: NodeJS.ProcessEnv = { DPEK_ADO_PAT: "synthetic-pat", DPEK_ADO_ORG: "ferron-test", DPEK_HOME: join(base, "home"), DPEK_CONFIG_HOME: join(base, "config"), DPEK_REPEAT_FILE: join(base, "repeat.json") };
  const lines: string[] = [];
  const errs: string[] = [];
  const fetch = routes.length ? fakeFetch(routes).fn : ((async () => new Response("{}", { status: 404 })) as typeof globalThis.fetch);
  const ctx: Ctx = { cwd, env, fetch, out: (l) => lines.push(l), err: (l) => errs.push(l), sleep: async () => {}, now: () => NOW };
  const run = async (...argv: string[]) => {
    lines.length = 0;
    errs.length = 0;
    const code = await main(argv, ctx, commands);
    return { code, out: lines.join("\n"), err: errs.join("\n") };
  };
  return { env, run };
}

/** The id an older dpek gave a line: the same cleaning, then every number dropped. */
const oldId = (line: string): string => createHash("sha1").update(normalizeError(cleanMessage(line))).digest("hex").slice(0, 10);

const URL_401 = "fatal: unable to access 'https://dev.azure.com/ferron-test/test-project/_git/test-repo/': The requested URL returned error: 401";
const URL_403 = URL_401.replace(/401$/, "403");

describe("the numbers that tell errors apart are part of the id", () => {
  // each pair: two real lines that are two different errors
  const differ: [string, string, string][] = [
    ["Azure DevOps: another HTTP status", "##[error]Request failed with status code 401", "##[error]Request failed with status code 403"],
    ["git: another HTTP status of the same URL", URL_401, URL_403],
    ["git: a push refused for its size, not by the server", "error: RPC failed; HTTP 413 curl 22 The requested URL returned error: 413", "error: RPC failed; HTTP 500 curl 22 The requested URL returned error: 500"],
    ["pytest: other operands of an assertion", "E       assert 10 == 12", "E       assert 10 == 13"],
    ["pytest: another status code in a failed test", "FAILED tests/test_api.py::test_orders_endpoint - assert 404 == 200", "FAILED tests/test_api.py::test_orders_endpoint - assert 500 == 200"],
    ["dbt in a Python step: test failures (1) or dbt itself (2)", "subprocess.CalledProcessError: Command '['dbt', 'build', '--target', 'test']' returned non-zero exit status 1.", "subprocess.CalledProcessError: Command '['dbt', 'build', '--target', 'test']' returned non-zero exit status 2."],
    ["Fabric: another HTTP status of the notebook service", "Notebook execution failed at Notebook service with http status code - '200', please check the Run logs on Notebook", "Notebook execution failed at Notebook service with http status code - '500', please check the Run logs on Notebook"],
    ["az: another sign-in error code", "ERROR: AADSTS50020: User account from identity provider does not exist in tenant 'Test Tenant'", "ERROR: AADSTS50034: User account from identity provider does not exist in tenant 'Test Tenant'"],
    ["Azure DevOps: another TF code", "##[error]TF401019: The Git repository with name or identifier test-repo does not exist or you do not have permissions for the operation you are attempting.", "##[error]TF401027: The Git repository with name or identifier test-repo does not exist or you do not have permissions for the operation you are attempting."],
    ["npm: another registry code after the word code", "npm ERR! code E404", "npm ERR! code E403"],
  ];
  it.each(differ)("%s: two ids", (_what, a, b) => {
    expect(fingerprint(a)).not.toBe("");
    expect(fingerprint(b)).not.toBe("");
    expect(fingerprint(a)).not.toBe(fingerprint(b));
  });

  // each pair: one error on two runs (another time, run, agent, folder, GUID, line of a stack, or only another count)
  const same: [string, string, string][] = [
    ["Azure DevOps: another agent, the same time limit", "##[error]The job running on agent Azure Pipelines 3 ran longer than the maximum time of 60 minutes. For more information, see https://go.microsoft.com/fwlink/?linkid=2077134", "##[error]The job running on agent Azure Pipelines 7 ran longer than the maximum time of 60 minutes. For more information, see https://go.microsoft.com/fwlink/?linkid=2077134"],
    ["Azure DevOps: another activity id", "##[error]TF400898: An Internal Error Occurred. Activity Id: 3f2a9c1b-1111-2222-3333-444455556666.", "##[error]TF400898: An Internal Error Occurred. Activity Id: 0b9e8d7c-6666-5555-4444-333322221111."],
    ["Azure DevOps: another day, agent folder, table suffix and line", "##[error]KeyError: 'orders_20261201' in /home/vsts/work/1/s/jobs/load.py line 41", "##[error]KeyError: 'orders_20261202' in /home/vsts/work/7/s/jobs/load.py line 43"],
    ["Azure DevOps: only how many tests failed", "##[error]1 test(s) failed", "##[error]47 test(s) failed"],
    ["git: the same status from another organisation", URL_401, "fatal: unable to access 'https://dev.azure.com/other-org/other-project/_git/other-repo/': The requested URL returned error: 401"],
    ["pytest: only the counts and the duration", "========== 1 failed, 47 passed in 3.21s ==========", "========== 3 failed, 45 passed in 12.80s =========="],
    ["pytest: a stack line on another agent", 'File "/home/vsts/work/1/s/tests/test_load.py", line 41, in test_orders', 'File "/home/vsts/work/9/s/tests/test_load.py", line 57, in test_orders'],
    ["pytest: only how many rows", "AssertionError: expected 12 rows in orders_daily but got 0 rows", "AssertionError: expected 12 rows in orders_daily but got 3 rows"],
    ["dbt: only how many rows fail the test", "Failure in test not_null_stg_orders_order_id (models/staging/schema.yml) Got 3 results, configured to fail if != 0", "Failure in test not_null_stg_orders_order_id (models/staging/schema.yml) Got 12 results, configured to fail if != 0"],
    ["dbt: only how many warnings", "Completed with 1 error and 0 warnings:", "Completed with 1 error and 3 warnings:"],
    ["Fabric: another line and position in the query", "[TABLE_OR_VIEW_NOT_FOUND] The table or view `lh_sales`.`orders` cannot be found. SQLSTATE: 42P01; line 1 pos 14;", "[TABLE_OR_VIEW_NOT_FOUND] The table or view `lh_sales`.`orders` cannot be found. SQLSTATE: 42P01; line 3 pos 22;"],
    ["Fabric: another Java object of the session", "Py4JJavaError: An error occurred while calling o123.load.", "Py4JJavaError: An error occurred while calling o4567.load."],
    ["Fabric: another wait in seconds", "Table 'dbo.orders_load' was not found in lakehouse lh_test after 120 seconds", "Table 'dbo.orders_load' was not found in lakehouse lh_test after 95 seconds"],
    ["az: another day, trace and correlation", "ERROR: AADSTS700082: The refresh token has expired due to inactivity. The token was issued on 2026-08-01T09:58:01.0000000Z and was inactive for 90.00:00:00. Trace ID: 3f2a9c1b-1111-2222-3333-444455556666 Timestamp: 2026-12-01 09:58:01Z", "ERROR: AADSTS700082: The refresh token has expired due to inactivity. The token was issued on 2026-07-15T07:10:00.0000000Z and was inactive for 90.00:00:00. Trace ID: 0b9e8d7c-6666-5555-4444-333322221111 Timestamp: 2026-12-11 07:10:02Z"],
    ["a log with the level before a time of day", "ERROR 10:00:00 Connection to lakehouse lh_sales refused", "ERROR 23:59:01 Connection to lakehouse lh_sales refused"],
    ["Azure DevOps: another self-hosted agent", "##[error]We stopped hearing from agent BUILD-AGENT-07. Verify the agent machine is running and has a healthy network connection.", "##[error]We stopped hearing from agent BUILD-AGENT-03. Verify the agent machine is running and has a healthy network connection."],
    ["Fabric: another run named in capitals", "Pipeline copy_orders failed in RUN-4711", "Pipeline copy_orders failed in RUN-4712"],
  ];
  it.each(same)("%s: one id", (_what, a, b) => {
    expect(fingerprint(a)).not.toBe("");
    expect(fingerprint(a)).toBe(fingerprint(b));
  });

  it("an assertion with its operands has an id of its own; a line without such a number keeps the id it had", () => {
    expect(fingerprint("E assert 10 == 12")).not.toBe("");
    // only numbers name no check (Robot's message of a failed comparison): no id, as before the numbers counted
    expect(fingerprint("14 != 12")).toBe("");
    for (const line of [same[2][1], same[8][1], "Database Error in model stg_orders: column order_ts does not exist", "ValueError: lakehouse lh_sales was not found in workspace"]) expect(fingerprint(line)).toBe(oldId(line));
  });
});

describe("a line is matched to a logged error by the same rule as its id", () => {
  it("another kept number is never all of an error's words: offered as similar at most", () => {
    const status1 = "subprocess.CalledProcessError: Command '['dbt', 'build', '--target', 'test']' returned non-zero exit status 1.";
    const near = matchWorkErrors([{ error: status1, fix: "a" }], status1.replace("status 1", "status 2"));
    expect(near[0].score).toBeGreaterThanOrEqual(0.8);
    expect(near[0].score).toBeLessThan(1);
    // whole words: "error 1" is not inside "error 12"
    expect(matchWorkErrors([{ error: "make: *** [all] Error 1", fix: "b" }], "make: *** [all] Error 12")[0]?.score ?? 0).toBeLessThan(1);
    expect(matchWorkErrors([{ error: "make: *** [all] Error 1", fix: "b" }], "make: *** [all] Error 1")[0]?.score).toBe(1);
  });

  it("a 403 line is the 403's row, also when the 401 was seen more often (the order dpek insights reads the rows in)", () => {
    const rows = [
      { error: URL_401, fix: "row of the 401" },
      { error: URL_403, fix: "row of the 403" },
    ];
    expect(matchWorkErrors(rows, URL_403)[0].fix.fix).toBe("row of the 403");
    expect(matchWorkErrors(rows, URL_401)[0].fix.fix).toBe("row of the 401");
  });
});

const draft = (id: string, message: string, more: Partial<ErrorEntry> = {}): ErrorEntry => ({ id, source: "pipeline", message: cleanMessage(message), first: "2026-11-02T08:00:00Z", last: "2026-11-20T08:00:00Z", count: 3, status: "draft", cause: "The PAT of the service connection expired.", fix: "Make a new PAT and update the service connection.", ...more });
const writeIndex = (env: NodeJS.ProcessEnv, entries: ErrorEntry[]) => {
  mkdirSync(errorsDir(env), { recursive: true });
  writeFileSync(join(errorsDir(env), "index.json"), JSON.stringify({ version: 1, entries: Object.fromEntries(entries.map((e) => [e.id, e])) }), "utf8");
};

describe("a fix saved under the id an older dpek gave is still offered", () => {
  it("the same error finds it under the old id and moves it to the new id, once; another status is offered it as similar", () => {
    const w = world();
    const old = oldId(URL_401);
    expect(old).toBe(oldId(URL_403)); // the old ids could not tell them apart
    writeIndex(w.env, [draft(old, URL_401)]);
    const noted = recordErrors(w.env, [{ source: "pipeline", message: URL_401, ref: "run 9" }], NOW);
    const id = fingerprint(URL_401);
    expect(id).not.toBe(old);
    expect(noted[0]).toMatchObject({ id, state: "known", from: "draft", count: 4, cause: "The PAT of the service connection expired." });
    expect(knownLines(noted)[0]).toBe(`known error [${id}, your draft]: The PAT of the service connection expired. Fix: Make a new PAT and update the service connection.`);
    const entries = readIndex(w.env).entries;
    expect(Object.keys(entries)).toEqual([id]);
    expect(entries[id]).toMatchObject({ id, oldId: old, count: 4, first: "2026-11-02T08:00:00Z", status: "draft", fix: "Make a new PAT and update the service connection." });
    // the next time it is found under its new id: nothing moves again
    expect(recordErrors(w.env, [{ source: "pipeline", message: URL_401, ref: "run 10" }], NOW)[0]).toMatchObject({ id, state: "known", count: 5 });
    expect(Object.keys(readIndex(w.env).entries)).toEqual([id]);
    // a 403 is another error: not known, but the fix of the 401 is offered as similar under its own id
    const other = recordErrors(w.env, [{ source: "pipeline", message: URL_403, ref: "run 11" }], NOW)[0];
    expect(other).toMatchObject({ id: fingerprint(URL_403), state: "new" });
    expect(other.near?.id).toBe(id);
    expect(knownLines([other])[0]).toMatch(new RegExp(`^similar to known error \\[${id}, your draft\\] \\(\\d+% of its words\\): The PAT of the service connection expired\\. .* Not the same error: after a successful retest, save privately: dpek insights remember --error ${other.id} `));
  });

  it("an entry under the old id that holds another status is that status's error: never taken for this one, offered as similar", () => {
    const w = world();
    const old = oldId(URL_401);
    writeIndex(w.env, [draft(old, URL_403)]);
    const noted = recordErrors(w.env, [{ source: "pipeline", message: URL_401, ref: "run 9" }], NOW)[0];
    expect(noted).toMatchObject({ id: fingerprint(URL_401), state: "new" });
    expect(noted.near?.id).toBe(fingerprint(URL_403));
    expect(readIndex(w.env).entries[fingerprint(URL_403)]).toMatchObject({ oldId: old, message: cleanMessage(URL_403), count: 3 });
    // its own error knows it
    expect(recordErrors(w.env, [{ source: "pipeline", message: URL_403, ref: "run 10" }], NOW)[0]).toMatchObject({ id: fingerprint(URL_403), state: "known", count: 4 });
    expect(Object.keys(readIndex(w.env).entries).sort()).toEqual([fingerprint(URL_401), fingerprint(URL_403)].sort());
  });

  it("an entry that never came by again is read under its new id too: the team's entry under the new id is its own", async () => {
    // a fixed error does not come back, so nothing moves it; a colleague's newer dpek published it under the new id
    const w = world();
    const old = oldId(URL_401);
    const id = fingerprint(URL_401);
    const branch = "feature/12-orders";
    writeIndex(w.env, [draft(old, URL_401, { cause: undefined, fix: undefined, status: "new", branch, last: "2026-12-11T08:00:00Z" })]);
    writeFileSync(teamIndexFile(w.env), JSON.stringify({ version: 1, entries: [teamEntry(id, URL_401)], syncedAt: "2026-12-12T09:00:00Z", triedAt: "2026-12-12T09:00:00Z" }), "utf8");
    // at a commit: the team has its fix, so no reminder
    expect(openErrorLines(w.env, branch, NOW)).toEqual([]);
    // one row, under the id it has now; the old id still names it
    const list = JSON.parse((await w.run("errors", "list", "--json")).out).errors;
    expect(list).toEqual([expect.objectContaining({ id, oldId: old, status: "team", fix: "Make a new PAT." })]);
    expect(JSON.parse((await w.run("errors", "show", old, "--json")).out)).toMatchObject({ id, status: "team" });
  });

  it("a private note saved under the old id stays with its error: named after a failure, found by recall, and remember takes the old id", () => {
    const w = world();
    const old = oldId(URL_401);
    const id = fingerprint(URL_401);
    writeIndex(w.env, [draft(old, URL_401)]);
    const notes = join(w.env.DPEK_CONFIG_HOME!, "insights", "private-notes");
    mkdirSync(notes, { recursive: true });
    writeFileSync(join(notes, `${old}-2026-12-01T08-00-00.000Z-note-a.md`), "Renew the PAT of the service connection, then run the pipeline again.\n", "utf8");
    expect(noteWorkErrorsNow({ env: w.env, now: () => NOW }, [{ source: "pipeline", message: URL_401, ref: "run 9" }])).toContain(`Private note available: dpek insights recall ${id}`);
    const ctx = { cwd: join(w.env.DPEK_HOME!, ".."), env: w.env } as Ctx;
    expect(knowledge(ctx, "recall", id).entries[0]).toMatchObject({ source: "private", title: `${old} · Renew the PAT of the service connection, then run the pipeline again.` });
    knowledge(ctx, "remember", "", undefined, old, { cause: "The PAT expired.", fix: "Make a new PAT.", proof: "run 10 passed" });
    expect(readdirSync(notes).filter((f) => f.startsWith(`${id}-`))).toHaveLength(1);
    expect(knowledge(ctx, "recall", old, undefined, undefined, { kind: "error" }).entries[0]).toMatchObject({
      errorId: id, resolution: "local", notes: 2, detail: expect.stringContaining("run 10 passed"),
    });
    writeFileSync(teamIndexFile(w.env), JSON.stringify({ version: 1, entries: [teamEntry(id, URL_401)] }), "utf8");
    expect(knowledge(ctx, "recall", id, undefined, undefined, { kind: "error" }).entries[0]).toMatchObject({
      errorId: id, resolution: "team", notes: 2, title: expect.stringContaining("Teamoplossing"), detail: expect.stringContaining("run 10 passed"),
    });
  });

  it("a log rebuilt after damage has one entry per error, also from raw lines written under the old id", () => {
    const w = world();
    mkdirSync(errorsDir(w.env), { recursive: true });
    writeFileSync(join(errorsDir(w.env), "index.json"), '{"version":1,"entr', "utf8");
    const raw = (id: string, at: string) => JSON.stringify({ at, source: "pipeline", id, message: cleanMessage(URL_401) });
    writeFileSync(join(errorsDir(w.env), "2026-12.jsonl"), `${raw(oldId(URL_401), "2026-12-01T08:00:00Z")}\n${raw(fingerprint(URL_401), "2026-12-11T08:00:00Z")}\n`, "utf8");
    updateIndex(w.env, () => undefined);
    const entries = readIndex(w.env).entries;
    expect(Object.keys(entries)).toEqual([fingerprint(URL_401)]);
    expect(entries[fingerprint(URL_401)]).toMatchObject({ oldId: oldId(URL_401), count: 2, first: "2026-12-01T08:00:00Z", last: "2026-12-11T08:00:00Z" });
  });

  it("the old id still names it: errors show, learn and forget find the moved entry", async () => {
    const w = world();
    const old = oldId(URL_401);
    writeIndex(w.env, [draft(old, URL_401)]);
    recordErrors(w.env, [{ source: "pipeline", message: URL_401, ref: "run 9" }], NOW);
    const id = fingerprint(URL_401);
    expect(JSON.parse((await w.run("errors", "show", old, "--json")).out)).toMatchObject({ id, oldId: old });
    const learned = await w.run("errors", "learn", old, "--cause", "The PAT expired.", "--fix", "Make a new PAT.");
    expect(learned.code).toBe(0);
    expect(learned.out).toContain(`fix saved for error ${id} (on this PC)`);
    expect(readIndex(w.env).entries[id]).toMatchObject({ cause: "The PAT expired.", fix: "Make a new PAT." });
    expect((await w.run("errors", "forget", old)).code).toBe(0);
    expect(readIndex(w.env).entries).toEqual({});
  });

  it("a line passed to errors learn finds the entry under the old id and moves it", async () => {
    const w = world();
    const old = oldId(URL_401);
    writeIndex(w.env, [draft(old, URL_401, { cause: undefined, fix: undefined, status: "new" })]);
    const r = await w.run("errors", "learn", "--error", URL_401, "--cause", "The PAT expired.", "--fix", "Make a new PAT.");
    expect(r.code).toBe(0);
    const entries = readIndex(w.env).entries;
    expect(Object.keys(entries)).toEqual([fingerprint(URL_401)]);
    expect(entries[fingerprint(URL_401)]).toMatchObject({ count: 3, oldId: old, fix: "Make a new PAT." });
  });
});

const teamEntry = (id: string, error: string, more: Partial<TeamEntry> = {}): TeamEntry => ({ id, source: "pipeline", area: "cicd", slug: "pat-expired", title: "PAT expired", error: cleanMessage(error), cause: "The PAT of the service connection expired.", fix: "Make a new PAT.", first: "2026-11-01", last: "2026-11-20", count: 7, approved: "2026-11-21", ...more });

describe("the team's approved errors under an old id", () => {
  it("are known by the line they hold; the team's copy keeps the old id until the next publish writes the new one", async () => {
    const w = world();
    const old = oldId(URL_401);
    mkdirSync(errorsDir(w.env), { recursive: true });
    const copy = JSON.stringify({ version: 1, entries: [teamEntry(old, URL_401)], syncedAt: "2026-12-12T09:00:00Z", triedAt: "2026-12-12T09:00:00Z" });
    writeFileSync(teamIndexFile(w.env), copy, "utf8");
    const branch = "feature/12-orders";
    const noted = recordErrors(w.env, [{ source: "pipeline", message: URL_401, ref: "run 9", branch }], NOW)[0];
    expect(noted).toMatchObject({ id: fingerprint(URL_401), state: "known", from: "team", fix: "Make a new PAT." });
    expect(readFileSync(teamIndexFile(w.env), "utf8")).toBe(copy);
    // a 403 is not the team's 401
    expect(recordErrors(w.env, [{ source: "pipeline", message: URL_403, ref: "run 10", branch }], NOW)[0].state).toBe("new");
    // at a commit only the 403 of this branch waits for a fix: the team has the 401's
    expect(openErrorLines(w.env, branch, NOW)).toEqual([expect.stringContaining(`error [${fingerprint(URL_403)}] of this branch has no fix saved yet`)]);
    // one row: the team's text on this PC's entry
    const list = JSON.parse((await w.run("errors", "list", "--json")).out);
    expect(list.errors.filter((r: { message: string }) => r.message === cleanMessage(URL_401))).toEqual([expect.objectContaining({ id: fingerprint(URL_401), status: "team", fix: "Make a new PAT." })]);
  });
});

describe("the next publish writes the new id in place of the old one", () => {
  it("the team's entry under the old id gets the new id and keeps its file; one of another status stays", () => {
    const old = oldId(URL_401);
    const id = fingerprint(URL_401);
    const made = teamFiles([teamEntry(old, URL_401)], [draft(id, URL_401)], settingsOf({}), false, "2026-12-12");
    expect(made.entries.map((e) => e.id)).toEqual([id]);
    expect(made.entries[0]).toMatchObject({ slug: "pat-expired", area: "cicd", count: 7, first: "2026-11-01", fix: "Make a new PAT and update the service connection." });
    expect(made.files["known-errors/cicd/pat-expired.md"]).toContain(`- Id: ${id} (source: pipeline)`);
    expect(JSON.parse(made.files["known-errors/index.json"]).entries.map((e: TeamEntry) => e.id)).toEqual([id]);
    // the team's entry under that old id holds the 403: the 401 is added next to it
    const both = teamFiles([teamEntry(old, URL_403)], [draft(id, URL_401)], settingsOf({}), false, "2026-12-12");
    expect(both.entries.map((e) => e.id).sort()).toEqual([old, id].sort());
  });

  it("a draft still under its old id is published under its new id: one team entry, in the file the team has", () => {
    const old = oldId(URL_401);
    const id = fingerprint(URL_401);
    const made = teamFiles([teamEntry(id, URL_401)], [draft(old, URL_401)], settingsOf({}), false, "2026-12-12");
    expect(made.entries.map((e) => e.id)).toEqual([id]);
    expect(Object.keys(made.files).sort()).toEqual(["FAQ.md", "known-errors/cicd/INDEX.md", "known-errors/cicd/pat-expired.md", "known-errors/index.json"]);
    // the team's entry under that old id holds the 403: it stays as it is, the 401 goes next to it
    const both = teamFiles([teamEntry(old, URL_403)], [draft(old, URL_401)], settingsOf({}), false, "2026-12-12");
    expect(both.entries.map((e) => e.id).sort()).toEqual([old, id].sort());
    expect(both.entries.find((e) => e.id === old)).toMatchObject({ error: cleanMessage(URL_403), fix: "Make a new PAT.", count: 7 });
  });

  it("errors approve of an entry this PC keeps under its old id edits the team's entry under the new id, never adds a second", async () => {
    const id = fingerprint(URL_401);
    const old = oldId(URL_401);
    const HEAD = "a".repeat(40);
    const REPO = "/_apis/git/repositories/team-knowledge";
    const files: Record<string, string> = { "/.agents/skills/_shared/references/team.yaml": "language: en\n", "/known-errors/index.json": JSON.stringify({ version: 1, entries: [teamEntry(id, URL_401)] }), "/known-errors/cicd/pat-expired.md": "# PAT expired\n", "/known-errors/cicd/INDEX.md": "# Known errors: cicd\n", "/FAQ.md": "# FAQ: known errors\n" };
    const pushes: any[] = [];
    const itemPath = (url: string) => decodeURIComponent(/[?&]path=([^&]+)/.exec(url)?.[1] ?? "").replace(/\+/g, " ");
    const w = world([
      { match: new RegExp(`${REPO}/refs\\?.*filter=heads%2Fmain`), respond: () => ({ body: { value: [{ name: "refs/heads/main", objectId: HEAD }] } }) },
      { match: new RegExp(`${REPO}/refs\\?`), respond: () => ({ body: { value: [] } }) },
      { match: new RegExp(`${REPO}/items\\?`), respond: (c) => (files[itemPath(c.url)] === undefined ? { status: 404, body: { message: "not found" } } : { body: { path: itemPath(c.url), content: files[itemPath(c.url)] } }) },
      { method: "POST", match: new RegExp(`${REPO}/pushes\\?`), respond: (c) => (pushes.push(c.body), { body: { commits: [{ commitId: "c".repeat(40) }] } }) },
      { method: "POST", match: new RegExp(`${REPO}/pullrequests\\?`), respond: () => ({ body: { pullRequestId: 31 } }) },
      { match: new RegExp(`${REPO}\\?`), respond: () => ({ body: { id: "r1", defaultBranch: "refs/heads/main" } }) },
    ]);
    writeIndex(w.env, [draft(old, URL_401)]);
    const r = await w.run("errors", "approve", old, "--team-repo", "test-project/team-knowledge");
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    const changes: { changeType: string; item: { path: string }; newContent: { content: string } }[] = pushes[0].commits[0].changes;
    expect(changes.filter((c) => c.changeType === "add")).toEqual([]);
    const item = changes.find((c) => c.item.path === "/known-errors/cicd/pat-expired.md");
    expect(item?.newContent.content).toContain(`- Id: ${id} (source: pipeline)`);
    expect(JSON.parse(changes.find((c) => c.item.path === "/known-errors/index.json")!.newContent.content).entries.map((e: TeamEntry) => e.id)).toEqual([id]);
    // this PC's entry is under the new id now and knows its pull request
    const entries = readIndex(w.env).entries;
    expect(Object.keys(entries)).toEqual([id]);
    expect(entries[id]).toMatchObject({ oldId: old, status: "approved", pr: "https://dev.azure.com/ferron-test/test-project/_git/team-knowledge/pullrequest/31" });
  });

  it("errors approve takes the old id of a moved entry", async () => {
    const w = world();
    const old = oldId(URL_401);
    writeIndex(w.env, [draft(old, URL_401)]);
    recordErrors(w.env, [{ source: "pipeline", message: URL_401, ref: "run 9" }], NOW);
    const r = await w.run("errors", "approve", old);
    expect(r.err).toBe("");
    expect(r.out).toContain(`The fix (${fingerprint(URL_401)}) is kept on this PC`);
  });
});
