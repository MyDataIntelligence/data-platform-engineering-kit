import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Ctx } from "../src/lib/context.js";
import { cleanMessage, compact, dbtErrorLine, errorsDir, fingerprint, knownLines, learn, placeOfFolder, readIndex, readSummary, recentError, recordErrors, renderFaq, repoOfRemote, settingsOf, teamFiles, updateIndex, type ErrorEntry, type TeamEntry } from "../src/lib/workErrors.js";
import { commands, main } from "../src/router.js";
import { fakeFetch, sh, type Route } from "./helpers.js";

// Functional tests of the work error log: what the user sees when a pipeline, a Robot test or a team's known error comes by.
// Every test works in one temporary folder that is removed afterwards.

const NOW = Date.parse("2026-12-01T10:00:00Z");
const DAY = 86_400_000;
const bases: string[] = [];

afterEach(() => {
  for (const b of bases.splice(0)) rmSync(b, { recursive: true, force: true, maxRetries: 3 });
});

function world(routes: Route[] = []) {
  const base = mkdtempSync(join(tmpdir(), "dpek-errlog-"));
  bases.push(base);
  const cwd = join(base, "work");
  mkdirSync(cwd);
  const f = fakeFetch(routes);
  const lines: string[] = [];
  const errs: string[] = [];
  const env: NodeJS.ProcessEnv = { DPEK_ADO_PAT: "synthetic-pat", DPEK_ADO_ORG: "ferron-org", DPEK_HOME: join(base, "home"), DPEK_CONFIG_HOME: join(base, "config"), DPEK_REPEAT_FILE: join(base, "repeat.json") };
  const ctx: Ctx = { cwd, env, fetch: f.fn, out: (l) => lines.push(l), err: (l) => errs.push(l), sleep: async () => {}, now: () => NOW };
  const run = async (...argv: string[]) => {
    lines.length = 0;
    errs.length = 0;
    const code = await main(argv, ctx, commands);
    return { code, out: lines.join("\n"), err: errs.join("\n") };
  };
  return { base, cwd, env, ctx, run, calls: f.calls };
}

const link = (run: number) => `https://dev.azure.com/ferron-org/test-project/_build/results?buildId=${run}`;

/** Failed runs of a synthetic pipeline; each run id has its own log text. */
const pipelineRoutes = (logs: Record<number, string>): Route[] => [
  { match: /_apis\/build\/builds\/\d+\/timeline/, respond: () => ({ body: { records: [{ id: "t1", type: "Task", name: "Run tests", result: "failed", order: 1, log: { id: 9 } }] } }) },
  { match: /_apis\/build\/builds\/\d+\/logs\/9/, respond: (c) => ({ text: logs[Number(/builds\/(\d+)\//.exec(c.url)![1])] }) },
  { match: /_apis\/build\/builds\/\d+\?/, respond: (c) => ({ body: { id: Number(/builds\/(\d+)\?/.exec(c.url)![1]), status: "completed", result: "failed", sourceBranch: "refs/heads/feature/12-orders", definition: { id: 7, name: "ci" } } }) },
  { match: /_apis\/build\/builds\?/, respond: () => ({ body: { value: [] } }) },
];

// the same error on two days: another date, agent folder, table suffix and line number
const LOG_1 = "2026-12-01T09:58:00.000Z collected 4 items\n2026-12-01T09:58:01.000Z ##[error]KeyError: 'orders_20261201' in /home/vsts/work/1/s/jobs/load.py line 41\n2026-12-01T09:58:02.000Z ##[error]Bash exited with code '1'.";
const LOG_2 = "2026-12-02T07:10:00.000Z collected 4 items\n2026-12-02T07:10:01.000Z ##[error]KeyError: 'orders_20261202' in /home/vsts/work/7/s/jobs/load.py line 43\n2026-12-02T07:10:02.000Z ##[error]Bash exited with code '1'.";
const LOG_3 = LOG_2.replace("20261202", "20261203");

describe("an error that only looks like a known one is not printed as known", () => {
  it("another dbt test is another error; a line that differs in one word is 'similar to', under the id of the error that has the fix", () => {
    const w = world();
    const A = "Failure in test not_null_stg_orders_order_id (models/staging/schema.yml) Got 3 results, configured to fail if != 0";
    const B = "Failure in test unique_dim_customer_customer_key (models/marts/schema.yml) Got 12 results, configured to fail if != 0";
    const a = recordErrors(w.env, [{ source: "dbt", message: A }], NOW)[0];
    learn(w.env, { id: a.id, cause: "erp.orders has rows without an order_id", fix: "filter order_id is not null in stg_orders" }, NOW);
    const b = recordErrors(w.env, [{ source: "dbt", message: B }], NOW);
    expect(b[0].state).toBe("new");
    expect(knownLines(b).join("\n")).not.toContain("known error");
    expect(knownLines(b)[0]).toContain(`error saved [${b[0].id}]`);
    // the same error again is known, as before
    expect(knownLines(recordErrors(w.env, [{ source: "dbt", message: A.replace("Got 3", "Got 7") }], NOW + 1000))[0]).toMatch(new RegExp(`^known error \\[${a.id}, your draft\\]: erp.orders has rows without an order_id\\. Fix: filter`));
    // one other word (a table in quotes): offered as similar, never as certain
    const t1 = recordErrors(w.env, [{ source: "notebook", message: "Table 'orders' not found in the lakehouse of the sales workspace" }], NOW)[0];
    learn(w.env, { id: t1.id, cause: "The table is made by the copy job", fix: "Run the copy job first." }, NOW);
    const t2 = recordErrors(w.env, [{ source: "notebook", message: "Table 'customers' not found in the lakehouse of the sales workspace" }], NOW);
    expect(t2[0].state).toBe("new");
    expect(t2[0].id).not.toBe(t1.id);
    const line = knownLines(t2)[0];
    expect(line).toMatch(new RegExp(`^similar to known error \\[${t1.id}, your draft\\] \\(9\\d% of its words\\): The table is made by the copy job\\. Fix: Run the copy job first\\.`));
    expect(line).toContain(`dpek insights remember --error ${t2[0].id} --cause "<cause>" --fix "<change>" --proof "<test result>"`);
    expect(line).not.toContain("dpek errors learn");
  });

  it("the same names in another order are the same names: offered as similar", () => {
    const w = world();
    const a = recordErrors(w.env, [{ source: "dbt", message: "Join of stg_orders and dim_customer failed in the sales workspace build step" }], NOW)[0];
    learn(w.env, { id: a.id, cause: "dim_customer was not built yet", fix: "Build dim_customer first." }, NOW);
    const b = recordErrors(w.env, [{ source: "dbt", message: "Join of dim_customer and stg_orders failed in the sales workspace build step" }], NOW)[0];
    expect(b.id).not.toBe(a.id);
    expect(b.near?.id).toBe(a.id);
    expect(knownLines([b])[0]).toMatch(new RegExp(`^similar to known error \\[${a.id}, your draft\\]`));
  });
});

describe("a failure found on this PC is of the branch checked out there", () => {
  it("repository and branch come from the files; a detached head or no repository gives none; a dbt test's line names the test", () => {
    const w = world();
    // not known from the files (a git variable points elsewhere): nothing is guessed
    expect(placeOfFolder(w.cwd, { GIT_DIR: join(w.cwd, "elsewhere") })).toEqual({});
    mkdirSync(join(w.cwd, "dwh", ".git"), { recursive: true });
    mkdirSync(join(w.cwd, "dwh", "transform"), { recursive: true });
    writeFileSync(join(w.cwd, "dwh", ".git", "HEAD"), "ref: refs/heads/feature/12-orders\n", "utf8");
    expect(placeOfFolder(join(w.cwd, "dwh", "transform"), {})).toEqual({ repo: "dwh", branch: "feature/12-orders" });
    writeFileSync(join(w.cwd, "dwh", ".git", "HEAD"), `${"a".repeat(40)}\n`, "utf8");
    expect(placeOfFolder(join(w.cwd, "dwh"), {})).toEqual({ repo: "dwh" });
    // a folder named after its branch (a worktree): the repository's name comes from its remote
    mkdirSync(join(w.cwd, "feature-12-orders", ".git"), { recursive: true });
    writeFileSync(join(w.cwd, "feature-12-orders", ".git", "HEAD"), "ref: refs/heads/feature/12-orders\n", "utf8");
    writeFileSync(join(w.cwd, "feature-12-orders", ".git", "config"), '[remote "origin"]\n\turl = https://ferron-org@dev.azure.com/ferron-org/test-project/_git/test-repo\n', "utf8");
    expect(placeOfFolder(join(w.cwd, "feature-12-orders"), {})).toEqual({ repo: "test-repo", branch: "feature/12-orders" });
    const line = (name: string, message: string) => dbtErrorLine({ kind: "test", name, message });
    expect(line("not_null_stg_orders_order_id", "Got 3 results, configured to fail if != 0\n\n  compiled code at target/x.sql")).toBe("test not_null_stg_orders_order_id: Got 3 results, configured to fail if != 0");
    expect(fingerprint(line("not_null_stg_orders_order_id", "Got 3 results, configured to fail if != 0"))).not.toBe(fingerprint(line("unique_fct_sales_order_id", "Got 12 results, configured to fail if != 0")));
    // a message that names its node stays as it is, so its id does not change
    expect(dbtErrorLine({ kind: "model", name: "orders", message: "Database Error in model orders (models/orders.sql)\n  relation missing" })).toBe("Database Error in model orders (models/orders.sql)\n  relation missing");
  });

  it("the repository's name is the last part of the remote url without .git and one closing slash; a long url is read at once", () => {
    expect(repoOfRemote("https://ferron-org@dev.azure.com/ferron-org/test-project/_git/test-repo")).toBe("test-repo");
    expect(repoOfRemote("https://dev.azure.com/ferron-org/test-project/_git/Repo%20One")).toBe("Repo One");
    expect(repoOfRemote("git@ssh.dev.azure.com:v3/ferron-org/test-project/test-repo")).toBe("test-repo");
    expect(repoOfRemote("git@github.com:ferron-org/test-repo.git")).toBe("test-repo");
    expect(repoOfRemote("git@github.com:test-repo.git/")).toBe("test-repo");
    expect(repoOfRemote("C:\\repos\\test-repo")).toBe("test-repo");
    expect(repoOfRemote("../test-repo.git.git")).toBe("test-repo.git");
    expect(repoOfRemote("../test-repo.GIT")).toBe("test-repo.GIT");
    expect(repoOfRemote("https://host/.git")).toBe(".git");
    expect(repoOfRemote("https://host/test-repo%zz")).toBe("test-repo%zz");
    for (const none of ["", "/", "https://host/test-repo//", "C:\\repos\\test-repo\\", "git@host:"]) expect(repoOfRemote(none)).toBeUndefined();
    // a regex for the last part starts again at every character of a url that ends in no name: seconds instead of a moment
    const long = `https://host/${"a".repeat(200_000)}`;
    const start = performance.now();
    expect(repoOfRemote(`${long}//`)).toBeUndefined();
    expect(repoOfRemote(`${long}:`)).toBeUndefined();
    expect(repoOfRemote(`${long}.git/`)).toBe("a".repeat(200_000));
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

describe("a damaged index.json is never taken for an empty log", () => {
  it("errors list names the file; the next write keeps it next to the new log and says so; a missing file is still an empty log", async () => {
    const w = world();
    expect((await w.run("errors", "list")).out).toContain("no work errors logged on this PC yet");
    const first = learn(w.env, { error: "KeyError: 'orders_20261201' in load_orders", source: "pipeline", cause: "The copy job ran too late.", fix: "Run the copy job first." }, NOW);
    learn(w.env, { error: "ValueError: lakehouse lh_sales not found", source: "notebook", cause: "The notebook pointed at DEV.", fix: "Set the lakehouse in parameter.yml." }, NOW);
    const file = join(errorsDir(w.env), "index.json");
    const cut = readFileSync(file, "utf8").slice(0, -40);
    writeFileSync(file, cut, "utf8");
    // read: not "nothing was ever logged"
    const list = await w.run("errors", "list");
    expect(list.out).not.toContain("no work errors logged");
    expect(list.out).toContain(`the error log cannot be read: ${file} is damaged`);
    expect(readFileSync(file, "utf8")).toBe(cut);
    // an id of the damaged log: the cause is the log, nothing is written and no copy is made without a word
    const byId = await w.run("errors", "learn", first.id, "--cause", "The copy job ran too late.", "--fix", "Run the copy job first.");
    expect(byId.code).not.toBe(0);
    expect(byId.err).toContain(`the error log cannot be read (${file} is damaged), so error ${first.id} is not known; nothing was saved. Pass the line itself: dpek errors learn --error`);
    expect(byId.err).not.toContain("no logged error with id");
    const gone = await w.run("errors", "forget", first.id);
    expect(gone.code).not.toBe(0);
    expect(gone.err).toContain("nothing was removed");
    expect(readdirSync(errorsDir(w.env)).filter((f) => f.startsWith("index.json.broken-"))).toEqual([]);
    expect(readFileSync(file, "utf8")).toBe(cut);
    // write: the damaged file is kept, the answer names the copy
    const r = await w.run("errors", "learn", "--error", "Database Error in model orders: relation missing", "--source", "dbt", "--cause", "The seed was not loaded.", "--fix", "Run dbt seed first.");
    expect(r.code).toBe(0);
    const copies = readdirSync(errorsDir(w.env)).filter((f) => f.startsWith("index.json.broken-"));
    expect(copies).toHaveLength(1);
    expect(readFileSync(join(errorsDir(w.env), copies[0]), "utf8")).toBe(cut);
    expect(r.out).toContain(`the error log could not be read (damaged): kept as ${join(errorsDir(w.env), copies[0])}, a new log was started`);
    expect(Object.keys(readIndex(w.env).entries)).toHaveLength(1);
    // afterwards the list shows the new log and still names the copy; a second write makes no second copy
    const after = await w.run("errors", "list");
    expect(after.out).toContain("1 error(s)");
    expect(after.out).toContain(`an earlier log that could not be read is kept: ${join(errorsDir(w.env), copies[0])}`);
    recordErrors(w.env, [{ source: "dbt", message: "Compilation Error in model stg_orders: column missing" }], NOW);
    expect(readdirSync(errorsDir(w.env)).filter((f) => f.startsWith("index.json.broken-"))).toEqual(copies);
  });

  it("a failure never breaks on it: the error is logged in a new log and the damaged file is kept", () => {
    const w = world();
    mkdirSync(errorsDir(w.env), { recursive: true });
    writeFileSync(join(errorsDir(w.env), "index.json"), '{"version":1,"entries":{"a":', "utf8");
    const noted = recordErrors(w.env, [{ source: "pytest", message: "AssertionError: expected 3 rows in fct_sales" }], NOW);
    expect(noted).toHaveLength(1);
    expect(readdirSync(errorsDir(w.env)).filter((f) => f.startsWith("index.json.broken-"))).toHaveLength(1);
  });

  it("the new log starts from the raw month logs: the ids, lines and counts seen before come back; cause and fix only in the kept copy", () => {
    const w = world();
    const A = "AssertionError: expected 3 rows in fct_sales";
    const B = "Compilation Error in model stg_orders: column order_id missing";
    const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");
    recordErrors(w.env, [{ source: "pytest", message: A, ref: "run 1", branch: "feature/12-orders" }, { source: "dbt", message: B, ref: "run 1" }], NOW - 40 * DAY);
    recordErrors(w.env, [{ source: "pytest", message: A, ref: "run 2" }], NOW - DAY);
    const a = recordErrors(w.env, [{ source: "pytest", message: A, ref: "run 2" }], NOW - DAY)[0]; // the same run read again: no new line
    learn(w.env, { id: a.id, cause: "The fixture lacked a day.", fix: "Add the day to the fixture." }, NOW - DAY);
    writeFileSync(join(errorsDir(w.env), "index.json"), '{"version":1,"entries":{"a":', "utf8");
    const noted = recordErrors(w.env, [{ source: "pytest", message: A, ref: "run 3" }], NOW);
    expect(noted[0]).toMatchObject({ id: a.id, state: "seen", count: 3, first: iso(NOW - 40 * DAY) });
    expect(knownLines(noted)[0]).toContain(`seen before [${a.id}]: 3x since`);
    const entries = readIndex(w.env).entries;
    expect(entries[a.id]).toMatchObject({ source: "pytest", message: A, branch: "feature/12-orders", lastRef: "run 3", status: "new" });
    expect(entries[a.id].cause).toBeUndefined();
    expect(entries[fingerprint(B)]).toMatchObject({ source: "dbt", count: 1, first: iso(NOW - 40 * DAY), last: iso(NOW - 40 * DAY) });
  });
});

describe("a failed pipeline run is logged and recognised the next time", () => {
  it("logs the error on this PC, says 'seen before' on the next run, and the known cause and fix after errors learn", async () => {
    const w = world(pipelineRoutes({ 501: LOG_1, 502: LOG_2, 503: LOG_3 }));

    // the first time: logged, and one line says so (the agent tells the user it is kept)
    let r = await w.run("pipeline", "logs", "--failed", "--run", link(501));
    expect(r.code).toBe(0);
    expect(r.out).toContain("error (quote it as is): KeyError: 'orders_20261201'");
    expect(r.out).not.toMatch(/seen before|known error/);
    expect(r.out).toMatch(/error saved \[[0-9a-f]{10}\]: new on this PC\. If retest passes, save privately: dpek insights remember --error/);
    const list = JSON.parse((await w.run("errors", "list", "--json")).out);
    expect(list.total).toBe(1);
    expect(list.errors[0]).toMatchObject({ source: "pipeline", count: 1, status: "new", branch: "feature/12-orders", story: 12 });
    const id: string = list.errors[0].id;
    // the generic "exited with code 1" is no error of its own
    expect(readdirSync(errorsDir(w.env)).sort()).toEqual(["2026-12.jsonl", "index.json"]);
    expect(readFileSync(join(errorsDir(w.env), "2026-12.jsonl"), "utf8").trim().split("\n")).toHaveLength(1);

    // the same failed run read again counts once, and is not "saved" a second time
    expect((await w.run("pipeline", "logs", "--failed", "--run", link(501))).out).not.toContain("error saved");
    expect(JSON.parse((await w.run("errors", "show", id, "--json")).out).count).toBe(1);

    // another run with the same error (other date, folder, table suffix, line): one line under it
    r = await w.run("pipeline", "logs", "--failed", "--run", link(502));
    expect(r.out).toContain(`seen before [${id}]: 2x since 2026-12-01, no fix written down yet`);
    expect(r.out).toContain(`dpek insights remember --error ${id} --cause "<cause>" --fix "<change>" --proof "<test result>"`);

    // the fix is written down (on this PC), without an id: the only error logged in the last hour, and the answer names it
    r = await w.run("errors", "learn", "--cause", "The load job reads the table of today before the copy job made it.", "--fix", "Run the copy job first, or let load.py wait for it.", "--link", "https://dev.azure.com/ferron-org/test-project/_git/test-repo/pullrequest/9");
    expect(r.code).toBe(0);
    expect(r.out).toContain(`fix saved for error ${id} (on this PC): KeyError: 'orders_20261201'`);
    expect(r.out).toContain("the only error logged in the last hour here");
    // no team repository is set: nothing about a team repository or approve, the wiki is where it goes
    expect(r.out).toContain("On the wiki: after the merge of the branch's pull request, or now: dpek errors publish");
    expect(r.out).not.toMatch(/approve|team repository/);

    // the next run: cause and fix at once, also as JSON
    r = await w.run("pipeline", "logs", "--failed", "--run", link(503));
    expect(r.out).toContain(`known error [${id}, your draft]: The load job reads the table of today before the copy job made it. Fix: Run the copy job first, or let load.py wait for it. (see https://dev.azure.com/ferron-org/test-project/_git/test-repo/pullrequest/9)`);
    const json = JSON.parse((await w.run("pipeline", "logs", "--failed", "--run", link(503), "--json")).out);
    expect(json.known[0]).toContain("known error");

    // found again by its words, shown with everything that is known
    expect((await w.run("errors", "search", "keyerror orders")).out).toContain(id);
    const shown = (await w.run("errors", "show", id)).out;
    expect(shown).toContain("seen: 3x, first 2026-12-01");
    expect(shown).toContain("links: https://dev.azure.com/ferron-org/test-project/_git/test-repo/pullrequest/9, AB#12");
    expect(w.calls.every((c) => c.method === "GET")).toBe(true); // nothing left this PC
  });

  it("never logs an error of dpek itself, a generic line or a secret", async () => {
    const w = world(pipelineRoutes({}));
    // dpek's own failure: a usage error
    const r = await w.run("pipeline", "logs");
    expect(r.code).not.toBe(0);
    expect(existsSync(errorsDir(w.env))).toBe(false);
    expect(recordErrors(w.env, [{ source: "pipeline", message: "dpek: unknown command 'pipline'" }, { source: "pipeline", message: "Bash exited with code '1'." }, { source: "pytest", message: "Error" }], NOW)).toEqual([]);
    expect(existsSync(errorsDir(w.env))).toBe(false);
    // a secret in an error line never reaches the log
    recordErrors(w.env, [{ source: "notebook", message: "Login failed for user loader; password=Synthetic-Pw-123; server sql-test" }], NOW);
    const raw = readFileSync(join(errorsDir(w.env), "2026-12.jsonl"), "utf8") + readFileSync(join(errorsDir(w.env), "index.json"), "utf8");
    expect(raw).not.toContain("Synthetic-Pw-123");
    expect(raw).toContain("password=<redacted>");
    // a credential in a URL, a client secret in quotes, a token by its shape: out before anything is kept
    const token = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
    const pat = "a2b3c4d5e6f7".repeat(4) + "g2h3";
    expect(cleanMessage(`fatal: Authentication failed for 'https://build:${token}@dev.azure.com/ferron-org/test-project/_git/test-repo/'`)).toBe("fatal: Authentication failed for 'https://build:<redacted>@dev.azure.com/ferron-org/test-project/_git/test-repo/'");
    expect(cleanMessage(`pip: could not fetch https://${pat}@pkgs.dev.azure.com/ferron-org/_packaging/feed/simple/`)).not.toContain(pat);
    expect(cleanMessage(`remote: bad credentials for https://${token}@github.com/ferron-org/test-repo.git`)).not.toContain(token);
    expect(cleanMessage(`subprocess.CalledProcessError: Command 'git push --token ${token}' returned 128`)).not.toContain(token);
    expect(cleanMessage("ValueError: client_secret 'abc8Q~synthetic-secret-value-0123456789abcd' was rejected")).not.toContain("synthetic-secret-value");
    expect(cleanMessage("AADSTS7000215: Invalid client secret provided: abc8Q~synthetic.secret-value_0123456789abcde")).not.toContain("synthetic.secret");
    // the clone URLs every repository has stay readable
    for (const url of ["https://ferron-org@dev.azure.com/ferron-org/test-project/_git/test-repo", "git@ssh.dev.azure.com:v3/ferron-org/test-project/test-repo"]) expect(cleanMessage(`fatal: unable to access ${url} now`)).toBe(`fatal: unable to access ${url} now`);
    // a person's own folder and e-mail address say who it was, not what failed
    expect(cleanMessage("Runtime Error: Could not find profile in 'C:\\Users\\test.user\\source\\repos\\dwh\\profiles\\profiles.yml' of test.user@example.test: check it")).toBe("Runtime Error: Could not find profile in '~\\source\\repos\\dwh\\profiles\\profiles.yml' of (e-mail): check it");
    expect(cleanMessage("FileNotFoundError: /home/testuser/work/dwh/dbt_project.yml and C:/Users/Test User/x.yml")).toBe("FileNotFoundError: ~/work/dwh/dbt_project.yml and ~/x.yml");
    expect(cleanMessage("the file is in C:\\Users\\test.user and then see /etc/hosts")).toBe("the file is in ~ and then see /etc/hosts");
    expect(cleanMessage("GET https://dev.azure.com/ferron-org/_apis/users/12 answered 404")).toBe("GET https://dev.azure.com/ferron-org/_apis/users/12 answered 404");
    // a build agent's folder, Windows' own folders and a value after "=" are no person's
    for (const line of ["FileNotFoundError: /home/vsts/work/1/s/models/x.sql", "PermissionError: C:\\Users\\Public\\Documents\\x.csv", "GET .../items?path=/users/x.py answered 404", "Error in C:\\Users\\VssAdministrator\\work\\1\\s\\x.py"]) expect(cleanMessage(line)).toBe(line);
    // a package with its version is not an e-mail address: another package is another error, and a fix keeps its version
    for (const pkg of ["typescript@5.4.99", "dbt-core@1.7.0", "eslint-plugin-x@1.2.3", "pkg@1.0.0-rc.alpha"]) expect(cleanMessage(`npm ERR! notarget No matching version found for ${pkg}.`)).toBe(`npm ERR! notarget No matching version found for ${pkg}.`);
    expect(fingerprint("npm ERR! notarget No matching version found for typescript@5.4.99.")).not.toBe(fingerprint("npm ERR! notarget No matching version found for react@99.0.0."));
    expect(cleanMessage("peer eslint@8.57.0 from eslint-plugin-x@1.2.3, reported to test.user@mail.example.nl")).toBe("peer eslint@8.57.0 from eslint-plugin-x@1.2.3, reported to (e-mail)");
    // a reference to a variable says where the secret is, never what it is: a fix keeps it
    for (const fix of ["Set client_secret=$(SP_SECRET) in the service connection", "Use password=$(DB_PASSWORD) from the variable group", "set access_token: $(System.AccessToken) in the job", "client_secret: \"{{ env_var('DBT_CLIENT_SECRET') }}\" in profiles.yml", "client_secret: ${{ secrets.SP_SECRET }} in the workflow", "password=$env:DB_PASSWORD and token=%DB_TOKEN% then $DB_PASSWORD", "Authorization: Bearer $(System.AccessToken)"]) expect(cleanMessage(fix)).toBe(fix);
    expect(cleanMessage("Use password=Synthetic-Pw-9 or client_secret='Synthetic-Secret-9'")).toBe("Use password=<redacted> or client_secret=<redacted>");
    // cause and fix are written by a person or an agent that may paste the command it ran
    const told = learn(w.env, { error: "dbt deps failed: could not clone the package repository", source: "dbt", cause: `The package URL was https://build:${token}@dev.azure.com/ferron-org/x in C:\\Users\\test.user\\dwh\\packages.yml.`, fix: "Use the URL without a credential.\nSet DBT_ENV_SECRET_PAT=Synthetic-Pat-123 in the pipeline." }, NOW);
    expect(`${told.cause} ${told.fix}`).not.toContain(token);
    expect(`${told.cause} ${told.fix}`).not.toContain("Synthetic-Pat-123");
    expect(told.cause).toContain("in ~\\dwh\\packages.yml.");
    expect(told.fix).toContain("Use the URL without a credential.\n");
    // switched off: nothing is written
    const off = world();
    expect(recordErrors({ ...off.env, DPEK_ERROR_LOG: "off" }, [{ source: "dbt", message: "Database Error in model orders: relation missing" }], NOW)).toEqual([]);
    expect(existsSync(errorsDir(off.env))).toBe(false);
  });

  it("a failing Robot test of a run is logged with its message and recognised in the next run", async () => {
    const w = world([
      { match: /_apis\/test\/runs\?/i, respond: () => ({ body: { value: [{ id: 1, totalTests: 2, passedTests: 1 }] } }) },
      { match: /_apis\/test\/Runs\/1\/results/i, respond: () => ({ body: { value: [{ testCaseTitle: "Orders are loaded", errorMessage: "Table 'dbo.orders_load' was not found in lakehouse lh_test after 120 seconds" }] } }) },
    ]);
    sh(w.cwd, ["init", "-b", "main"]);
    sh(w.cwd, ["config", "remote.origin.url", "https://dev.azure.com/ferron-org/test-project/_git/test-repo"]);
    let r = await w.run("robot", "logs", "--run", "601");
    expect(r.out).toContain("FAIL Orders are loaded: Table 'dbo.orders_load' was not found");
    expect(r.out).not.toContain("seen before");
    r = await w.run("robot", "logs", "--run", "602");
    expect(r.out).toMatch(/seen before \[[0-9a-f]{10}\]: 2x since 2026-12-01/);
    expect(JSON.parse((await w.run("errors", "list", "--source", "robot", "--json")).out).errors[0]).toMatchObject({ source: "robot", count: 2 });
  });
});

describe("errors learn never guesses which error a fix is for", () => {
  const CAUSE = ["--cause", "The copy job had not run yet.", "--fix", "Run the copy job first."];

  it("several errors in the last hour: the last 3 are listed with 'which one?', exit 3, nothing is written", async () => {
    const w = world();
    recordErrors(w.env, [{ source: "pipeline", message: "KeyError: 'orders_20261201' in load_orders step", ref: "run 1" }], NOW - 50 * 60_000);
    recordErrors(w.env, [{ source: "notebook", message: "ValueError: lakehouse lh_sales was not found in workspace", ref: "job 2" }], NOW - 20 * 60_000);
    recordErrors(w.env, [{ source: "dbt", message: "Database Error in model stg_orders: column order_ts does not exist", ref: "run 3" }], NOW - 10 * 60_000);
    recordErrors(w.env, [{ source: "pytest", message: "AssertionError: expected 12 rows in orders_daily but got 0 rows", ref: "t 4" }], NOW - 5 * 60_000);
    const before = readFileSync(join(errorsDir(w.env), "index.json"), "utf8");
    const r = await w.run("errors", "learn", ...CAUSE);
    expect(r.code).toBe(3);
    expect(r.out).toBe("");
    const lines = r.err.split("\n");
    expect(lines[0]).toBe("dpek: which error is this fix for? Nothing was written. The errors logged last (id, when, source, error):");
    // the 3 logged last, newest first: id, when, source, the first 80 characters
    expect(lines.slice(1, 4)).toEqual([
      `  ${fingerprint("AssertionError: expected 12 rows in orders_daily but got 0 rows")}  2026-12-01 09:55  pytest  AssertionError: expected 12 rows in orders_daily but got 0 rows`,
      `  ${fingerprint("Database Error in model stg_orders: column order_ts does not exist")}  2026-12-01 09:50  dbt  Database Error in model stg_orders: column order_ts does not exist`,
      `  ${fingerprint("ValueError: lakehouse lh_sales was not found in workspace")}  2026-12-01 09:40  notebook  ValueError: lakehouse lh_sales was not found in workspace`,
    ]);
    expect(lines[4]).toContain('which one? dpek errors learn <id> --cause "..." --fix "..."');
    expect(readFileSync(join(errorsDir(w.env), "index.json"), "utf8")).toBe(before);
    expect(Object.values(readIndex(w.env).entries).some((e) => e.cause || e.fix)).toBe(false);

    // with the id it is written, and the answer names the error it was attached to
    const id = fingerprint("ValueError: lakehouse lh_sales was not found in workspace");
    const ok = await w.run("errors", "learn", id, ...CAUSE);
    expect(ok.code).toBe(0);
    expect(ok.out).toContain(`fix saved for error ${id} (on this PC): ValueError: lakehouse lh_sales was not found in workspace`);
    expect(readIndex(w.env).entries[id]).toMatchObject({ status: "draft", fix: "Run the copy job first." });
  });

  it("the error logged last is older than an hour: it is not taken either; no error at all: pass the line", async () => {
    const w = world();
    expect((await w.run("errors", "learn", ...CAUSE)).err).toContain('no error is logged yet; pass the line itself: dpek errors learn --error "<error line>"');
    recordErrors(w.env, [{ source: "pipeline", message: "KeyError: 'orders_20261201' in load_orders step", ref: "run 1" }], NOW - 2 * 3_600_000);
    const r = await w.run("errors", "learn", ...CAUSE);
    expect(r.code).toBe(3);
    expect(r.err).toContain("which error is this fix for? Nothing was written.");
    expect(r.err).toContain("2026-12-01 08:00  pipeline  KeyError: 'orders_20261201' in load_orders step");
    expect(Object.values(readIndex(w.env).entries)[0].fix).toBeUndefined();
  });

  it("exactly one error of this branch in the last hour is the one; an error of another branch does not count", () => {
    const w = world();
    recordErrors(w.env, [{ source: "pipeline", message: "KeyError: 'orders_20261201' in load_orders step", branch: "feature/12-orders", ref: "run 1" }], NOW - 30 * 60_000);
    recordErrors(w.env, [{ source: "dbt", message: "Database Error in model stg_orders: column order_ts does not exist", branch: "feature/13-stock", ref: "run 2" }], NOW - 10 * 60_000);
    expect(recentError(w.env, "feature/12-orders", NOW).one?.source).toBe("pipeline");
    expect(recentError(w.env, "feature/13-stock", NOW).one?.source).toBe("dbt");
    // outside a branch both count: two, so none is taken
    expect(recentError(w.env, undefined, NOW).one).toBeUndefined();
    expect(recentError(w.env, undefined, NOW).last).toHaveLength(2);
  });
});

describe("the log stays small when it grows", () => {
  it("a raw month older than 90 days becomes counts; an unsolved error not seen for a year leaves the index, a solved one stays", () => {
    const w = world();
    const old = NOW - 400 * DAY;
    recordErrors(w.env, [{ source: "pipeline", message: "ModuleNotFoundError: No module named 'orders_lib'", ref: "run 1" }], old);
    recordErrors(w.env, [{ source: "pipeline", message: "ModuleNotFoundError: No module named 'orders_lib'", ref: "run 2" }], old + DAY);
    recordErrors(w.env, [{ source: "dbt", message: "Database Error in model stg_orders: column order_ts does not exist", ref: "run 3" }], old + DAY);
    const solved = fingerprint("Database Error in model stg_orders: column order_ts does not exist");
    learn(w.env, { id: solved, cause: "The source renamed order_ts.", fix: "Use ordered_at in stg_orders." }, old + DAY);
    const month = new Date(old).toISOString().slice(0, 7);
    expect(existsSync(join(errorsDir(w.env), `${month}.jsonl`))).toBe(true);

    // a year later the next error comes by: the write summarises the old month, once
    const noted = recordErrors(w.env, [{ source: "pipeline", message: "TimeoutError: the agent pool test-pool did not answer", ref: "run 9" }], NOW);
    expect(noted).toHaveLength(1);
    expect(existsSync(join(errorsDir(w.env), `${month}.jsonl`))).toBe(false);
    const months = readSummary(w.env);
    expect(months[month].total).toBe(3);
    expect(months[month].bySource).toEqual({ pipeline: 2, dbt: 1 });
    const index = readIndex(w.env);
    expect(Object.keys(index.entries).sort()).toEqual([solved, noted[0].id].sort());
    expect(index.entries[solved]).toMatchObject({ status: "draft", count: 1 });
    // a second pass in the same month does nothing
    expect(updateIndex(w.env, (i) => compact(w.env, i, NOW))).toEqual({ summarised: [], dropped: 0 });
  });
});

// ---- the team repository ---------------------------------------------------------------------------------------------

const HEAD = "a".repeat(40);
const REPO = "/_apis/git/repositories/team-knowledge";
const itemPath = (url: string) => decodeURIComponent(/[?&]path=([^&]+)/.exec(url)?.[1] ?? "").replace(/\+/g, " ");

/** A synthetic team repository in Azure DevOps: its files by path; pushes and pull requests are collected. */
function teamRepoRoutes(files: Record<string, string>, got: { pushes: any[]; prs: any[] }): Route[] {
  return [
    { match: new RegExp(`${REPO}/refs\\?.*filter=heads%2Fmain`), respond: () => ({ body: { value: [{ name: "refs/heads/main", objectId: HEAD }] } }) },
    { match: new RegExp(`${REPO}/refs\\?`), respond: () => ({ body: { value: [] } }) },
    { match: new RegExp(`${REPO}/items\\?`), respond: (c) => (files[itemPath(c.url)] === undefined ? { status: 404, body: { message: "not found" } } : { body: { path: itemPath(c.url), content: files[itemPath(c.url)] } }) },
    { method: "POST", match: new RegExp(`${REPO}/pushes\\?`), respond: (c) => (got.pushes.push(c.body), { body: { commits: [{ commitId: "c".repeat(40) }] } }) },
    { method: "POST", match: new RegExp(`${REPO}/pullrequests\\?`), respond: (c) => (got.prs.push(c.body), { body: { pullRequestId: 31 } }) },
    { match: new RegExp(`${REPO}\\?`), respond: () => ({ body: { id: "r1", defaultBranch: "refs/heads/main" } }) },
  ];
}

const TEAM_NL = "language: nl\nknownErrors:\n  folderInTeamRepository: kennis/fouten\n  faqFileInTeamRepository: docs/FAQ.md\n";

describe("errors approve: only what the user approves goes to the team repository, as one pull request", () => {
  it("proposes the item, the index of its area, the machine index and the FAQ, in the team's language and folders", async () => {
    const got = { pushes: [] as any[], prs: [] as any[] };
    const w = world([...pipelineRoutes({ 501: LOG_1, 502: LOG_2 }), ...teamRepoRoutes({ "/.agents/skills/_shared/references/team.yaml": TEAM_NL }, got)]);
    await w.run("pipeline", "logs", "--failed", "--run", link(501));
    await w.run("pipeline", "logs", "--failed", "--run", link(502));
    const id: string = JSON.parse((await w.run("errors", "list", "--json")).out).errors[0].id;

    // no cause and fix yet: refused with what to do, nothing is sent
    let r = await w.run("errors", "approve", id, "--team-repo", "test-project/team-knowledge");
    expect(r.code).toBe(1);
    expect(r.err).toContain(`dpek errors learn ${id} --cause`);
    // no team repository named or set: approve is not needed and says so in one line; it never asks which repository
    await w.run("errors", "learn", id, "--title", "Tabel orders van vandaag ontbreekt", "--when", "Bij de eerste run van de dag.", "--cause", "De laadjob leest de tabel voordat de kopieerjob hem heeft gemaakt.", "--fix", "Draai eerst de kopieerjob.");
    r = await w.run("errors", "approve", id);
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    expect(r.out).toBe(`no team repository: approve is not needed, nothing was proposed. The fix (${id}) is kept on this PC and goes on the wiki after the merge of its pull request, or now: dpek errors publish (a team list: dpek team init --team-repo <project>/<repo>)`);
    expect(got.pushes).toHaveLength(0);
    // a wiki's own repository is never the team repository: refused before any call (seen: a pull request in the wiki)
    const before = w.calls.length;
    r = await w.run("errors", "approve", id, "--team-repo", "test-project/test-project.wiki");
    expect(r.code).toBe(1);
    expect(r.err).toContain("'test-project.wiki' is a wiki, not a team repository; nothing was changed.");
    expect(r.err).toContain("dpek errors publish");
    expect(w.calls.length).toBe(before);

    r = await w.run("errors", "approve", id, "--team-repo", "test-project/team-knowledge");
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toContain("https://dev.azure.com/ferron-org/test-project/_git/team-knowledge/pullrequest/31");
    expect(r.out).toContain("kennis/fouten/cicd/tabel-orders-van-vandaag-ontbreekt.md");
    expect(got.pushes).toHaveLength(1);
    const push = got.pushes[0];
    expect(push.refUpdates[0].name).toBe("refs/heads/feature/known-error-tabel-orders-van-vandaag-ontbreekt");
    expect(push.commits[0].parents).toEqual([HEAD]);
    const changed: Record<string, string> = Object.fromEntries(push.commits[0].changes.map((c: any) => [c.item.path, c.newContent.content]));
    expect(push.commits[0].changes.every((c: any) => c.changeType === "add")).toBe(true);
    expect(Object.keys(changed).sort()).toEqual(["/docs/FAQ.md", "/kennis/fouten/cicd/INDEX.md", "/kennis/fouten/cicd/tabel-orders-van-vandaag-ontbreekt.md", "/kennis/fouten/index.json"]);
    const item = changed["/kennis/fouten/cicd/tabel-orders-van-vandaag-ontbreekt.md"];
    for (const h of ["# Tabel orders van vandaag ontbreekt", "## Wanneer", "## Oorzaak", "## Oplossing", "## Gezien", "## Status", "## Links"]) expect(item).toContain(h);
    expect(item).toContain("eerste: 2026-12-01, laatste: 2026-12-01, aantal: 2");
    expect(item).toContain("- AB#12");
    expect(changed["/docs/FAQ.md"]).toContain("# FAQ: bekende fouten");
    expect(changed["/docs/FAQ.md"]).toContain("(kennis/fouten/cicd/tabel-orders-van-vandaag-ontbreekt.md)");
    expect(changed["/kennis/fouten/cicd/INDEX.md"]).toContain("| Tabel orders van vandaag ontbreekt |");
    expect(JSON.parse(changed["/kennis/fouten/index.json"]).entries[0]).toMatchObject({ id, area: "cicd", slug: "tabel-orders-van-vandaag-ontbreekt", count: 2 });
    expect(got.prs[0]).toMatchObject({ sourceRefName: push.refUpdates[0].name, targetRefName: "refs/heads/main", title: "Known error: Tabel orders van vandaag ontbreekt" });
    expect((await w.run("errors", "show", id)).out).toContain("proposed to the team: https://dev.azure.com/ferron-org/test-project/_git/team-knowledge/pullrequest/31");
  });

  it("the index of an area and the FAQ list the most seen error first; an error the team has keeps its file", () => {
    const s = settingsOf({});
    const entry = (id: string, title: string, count: number): TeamEntry => ({ id, source: "pipeline", area: "pipeline", slug: title.toLowerCase().replace(/ /g, "-"), title, error: `${title} failed`, cause: `cause of ${title}`, fix: `fix of ${title}`, first: "2026-11-01", last: "2026-11-20", count, approved: "2026-11-21" });
    const draft = (id: string, title: string, count: number): ErrorEntry => ({ id, source: "pipeline", message: `${title} failed`, first: "2026-11-25T08:00:00Z", last: "2026-12-01T08:00:00Z", count, status: "draft", title, cause: `new cause of ${title}`, fix: `new fix of ${title}` });
    const made = teamFiles([entry("aaaaaaaaaa", "Rare error", 2), entry("bbbbbbbbbb", "Old name", 9)], [draft("cccccccccc", "Common error", 30), draft("bbbbbbbbbb", "New name", 3)], s, false, "2026-12-01");
    const index = made.files["known-errors/pipeline/INDEX.md"];
    expect(index.indexOf("Common error")).toBeLessThan(index.indexOf("New name"));
    expect(index.indexOf("New name")).toBeLessThan(index.indexOf("Rare error"));
    // approved again: the same file, the new text, never fewer sightings than the team counted, the earliest first date
    expect(Object.keys(made.files).sort()).toEqual(["FAQ.md", "known-errors/index.json", "known-errors/pipeline/INDEX.md", "known-errors/pipeline/common-error.md", "known-errors/pipeline/old-name.md"]);
    expect(made.entries.find((e) => e.id === "bbbbbbbbbb")).toMatchObject({ slug: "old-name", title: "New name", count: 9, first: "2026-11-01", cause: "new cause of New name" });
    const faq = renderFaq(made.entries, s, false);
    expect(faq.indexOf("### Common error")).toBeLessThan(faq.indexOf("### New name"));
    expect(faq).toContain("- Fix: new fix of Common error");
  });
});

describe("errors publish --wiki: the FAQ of the team repository onto an existing wiki page", () => {
  const FAQ = "# FAQ: known errors\n\n## pipeline\n\n### Orders table missing\n\n- Fix: Run the copy job first.\n- Seen: 2x ([details](known-errors/pipeline/orders-table-missing.md))\n";
  const routes = (pageExists: boolean, puts: any[]): Route[] => [
    ...teamRepoRoutes({ "/.agents/skills/_shared/references/team.yaml": "language: en\nknownErrors:\n  wikiPage: /Fabric FAQ\n", "/FAQ.md": FAQ, "/known-errors/index.json": JSON.stringify({ version: 1, entries: [{ id: "aaaaaaaaaa", cause: "c", fix: "f" }] }) }, { pushes: [], prs: [] }),
    { match: /_apis\/wiki\/wikis\?/, respond: () => ({ body: { value: [{ id: "w1", name: "test-project.wiki", type: "projectWiki", projectId: "p1", repositoryId: "wr1" }] } }) },
    { match: /_apis\/projects\?/, respond: () => ({ body: { value: [{ id: "p1", name: "test-project" }] } }) },
    { method: "PUT", match: /wikis\/w1\/pages\?/, respond: (c) => (puts.push(c), { body: { path: "/Fabric FAQ" }, headers: { etag: '"e2"' } }) },
    { match: /wikis\/w1\/pages\?/, respond: () => (pageExists ? { body: { path: "/Fabric FAQ", content: "old text" }, headers: { etag: '"e1"' } } : { status: 404, body: { message: "page not found" } }) },
  ];

  it("overwrites the page named in team.yaml with the FAQ; links to the items get the whole address", async () => {
    const puts: any[] = [];
    const w = world(routes(true, puts));
    const r = await w.run("errors", "publish", "--wiki", "--team-repo", "test-project/team-knowledge");
    expect(r.err).toBe("");
    expect(r.out).toContain("FAQ published (1 known error(s)) on /Fabric FAQ of wiki test-project.wiki");
    expect(puts).toHaveLength(1);
    expect(puts[0].headers["If-Match"]).toBe('"e1"');
    expect(puts[0].body.content).toContain("### Orders table missing");
    expect(puts[0].body.content).toContain("](https://dev.azure.com/ferron-org/test-project/_git/team-knowledge?path=/known-errors/pipeline/orders-table-missing.md)");
  });

  it("a page that does not exist is never created: the message says what to do", async () => {
    const puts: any[] = [];
    const w = world(routes(false, puts));
    const r = await w.run("errors", "publish", "--wiki", "/Fabric FAQ", "--team-repo", "test-project/team-knowledge");
    expect(r.code).toBe(1);
    expect(r.err).toContain("wiki page '/Fabric FAQ' does not exist");
    expect(r.err).toContain("dpek never creates this page");
    expect(puts).toHaveLength(0);
  });
});

describe("the team's approved errors are known on a PC that never saw them", () => {
  const TEAM_INDEX = JSON.stringify({ version: 1, entries: [{ id: fingerprint("KeyError: 'orders_1' in /x/load.py line 2"), source: "pipeline", area: "pipeline", slug: "orders-table-missing", title: "Orders table missing", error: "KeyError: 'orders_1' in /x/load.py line 2", cause: "The load job runs before the copy job.", fix: "Run the copy job first.", first: "2026-11-01", last: "2026-11-20", count: 7, links: ["AB#7"], approved: "2026-11-21" }] });

  it("errors sync reads a team repository that is a folder; the first failure shows the team's cause and fix", async () => {
    const w = world(pipelineRoutes({ 501: LOG_1 }));
    mkdirSync(join(w.base, "team", "known-errors"), { recursive: true });
    writeFileSync(join(w.base, "team", "known-errors", "index.json"), TEAM_INDEX, "utf8");
    mkdirSync(w.env.DPEK_CONFIG_HOME!, { recursive: true });
    writeFileSync(join(w.env.DPEK_CONFIG_HOME!, "team-source.json"), JSON.stringify({ default: { localPath: join(w.base, "team") } }), "utf8");
    expect((await w.run("errors", "sync")).out).toContain("1 approved error(s) of the team");
    const r = await w.run("pipeline", "logs", "--failed", "--run", link(501));
    expect(r.out).toMatch(/known error \[[0-9a-f]{10}\]: The load job runs before the copy job\. Fix: Run the copy job first\. \(see AB#7\)/);
    expect((await w.run("errors", "list", "--status", "team")).out).toContain("Orders table missing");
  });

  it("with a team repository set on this PC the copy is fetched on a failure, at most once a day", async () => {
    const w = world([...pipelineRoutes({ 501: LOG_1, 502: LOG_2 }), ...teamRepoRoutes({ "/known-errors/index.json": TEAM_INDEX }, { pushes: [], prs: [] })]);
    mkdirSync(w.env.DPEK_CONFIG_HOME!, { recursive: true });
    writeFileSync(join(w.env.DPEK_CONFIG_HOME!, "team-source.json"), JSON.stringify({ default: { project: "test-project", repo: "team-knowledge" } }), "utf8");
    const r = await w.run("pipeline", "logs", "--failed", "--run", link(501));
    expect(r.out).toContain("known error [");
    expect(r.out).toContain("Fix: Run the copy job first.");
    await w.run("pipeline", "logs", "--failed", "--run", link(502));
    expect(w.calls.filter((c) => c.url.includes("known-errors")).length).toBe(1);
  });
});
