import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "vitest/config";

const windows = process.platform === "win32";
// Most tests run real git in a temp folder. One git call is 90-250 ms on a Windows laptop (three process starts, each scanned),
// so a test world of 10-25 calls does not fit vitest's 5 seconds there; elsewhere the limit only has to catch a test that hangs.
const limit = windows ? 60_000 : 20_000;

// The temp folder and the user's home of every test are folders of this run. The CLI keeps its sign-in tokens and memos in
// the dpek home (~/.dpek when an env has no DPEK_HOME): a test then neither reads the developer's own nor deletes them,
// two runs at once do not share them, and the thousands of folders the tests make go when the run ends (DPEK_TEST_KEEP=1
// keeps them to look at). Its real path: a short name (RUNNER~1) or a link in the temp folder would make a path git prints
// differ from the path a test made.
const run = realpathSync.native(mkdtempSync(join(tmpdir(), "dpek-test-")));
const say = (line: string) => writeSync(2, `${line}\n`); // written at once: the process is ending
process.on("exit", () => {
  if (process.env.DPEK_TEST_KEEP) return say(`the temp folder of this test run is kept: ${run}`);
  try {
    rmSync(run, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  } catch (e) {
    say(`the temp folder of this test run could not be removed (${(e as NodeJS.ErrnoException).code ?? (e as Error).message}): ${run}`);
  }
});
// a run that is stopped (Ctrl+C, a cancelled job) ends through the same door, so its folder goes as well
for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143]] as const) process.once(signal, () => process.exit(code));

// One git identity for every test, in place of the developer's global git config: a commit a test makes works on a machine
// without a user.name (CI), and no test depends on someone's own settings. core.longpaths as on the Windows machines it runs on.
// Author and committer variables override even a repository's own user.name and user.email. Drop the shell's overrides
// before global setup and the test workers start, so a fixture can still set its own user.
for (const key of ["GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"]) delete process.env[key];
const gitConfig = join(run, ".gitconfig");
writeFileSync(gitConfig, "[user]\n\tname = Test\n\temail = test@example.com\n[core]\n\tlongpaths = true\n");
const home = join(run, "home");
mkdirSync(home);

export default defineConfig({
  test: {
    testTimeout: limit,
    hookTimeout: limit,
    // Windows: a worker per core starves the git processes the tests start and uses up the memory, half the cores is faster
    ...(windows ? { maxWorkers: Math.max(1, Math.floor(availableParallelism() / 2)), minWorkers: 1 } : {}),
    // DPEK_CONFIG_HOME and XDG_CONFIG_HOME of the shell emptied: the config folder is then the one under this run's home, so a
    // repository without team.yaml never reads the team repository the developer set (its protected list, its rules)
    env: { TEMP: run, TMP: run, TMPDIR: run, GIT_CONFIG_GLOBAL: gitConfig, USERPROFILE: home, HOME: home, DPEK_CONFIG_HOME: "", XDG_CONFIG_HOME: "" },
    // the world makeRepo() copies, built once for the run
    globalSetup: ["test/global-setup.ts"],
  },
});
