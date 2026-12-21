import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// No vitest in here: test/global-setup.ts builds the world of a run outside the test workers, where vitest cannot be loaded.

export const ADO_URL = "https://dev.azure.com/ferron-org/test-project/_git/test-repo";

/** A bare repository (no work tree): git finds one from its working directory only when safe.bareRepository allows it. */
const isBare = (dir: string) => !existsSync(join(dir, ".git")) && existsSync(join(dir, "HEAD")) && existsSync(join(dir, "objects")) && existsSync(join(dir, "refs"));

export function sh(cwd: string, args: string[], env?: NodeJS.ProcessEnv): string {
  // git as PATH finds it: a test runs the git of the machine it runs on (the developer's, the runner's), wherever that is
  // installed, so a fixed path would not find it everywhere; the PATH is the one the test run was started with
  // a bare repository is named with --git-dir, as git wants it where safe.bareRepository is "explicit"
  const named = args[0] !== "init" && args[0] !== "clone" && isBare(cwd) ? [`--git-dir=${cwd}`] : [];
  const r = spawnSync("git", [...named, "-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args], { // NOSONAR: S4036, PATH is the test run's, see above
    cwd,
    encoding: "utf8",
    env,
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

/** The repositories of makeRepo(), built in `base`: ten git processes, about a second on a Windows laptop. */
export function buildRepo(base: string, env?: NodeJS.ProcessEnv): { dir: string; bare: string } {
  const bare = join(base, "remote.git");
  const dir = join(base, "work");
  mkdirSync(bare);
  mkdirSync(dir);
  sh(bare, ["init", "--bare", "-b", "main"], env);
  sh(dir, ["init", "-b", "main"], env);
  sh(dir, ["config", "remote.origin.url", ADO_URL], env);
  sh(dir, ["config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"], env);
  sh(dir, ["config", `url.${bare.replace(/\\/g, "/")}.insteadOf`, ADO_URL], env);
  writeFileSync(join(dir, "README.md"), "x\n", "utf8");
  sh(dir, ["add", "."], env);
  sh(dir, ["commit", "-m", "initial"], env);
  sh(dir, ["push", "origin", "main"], env);
  sh(dir, ["fetch", "origin"], env);
  sh(dir, ["remote", "set-head", "origin", "main"], env);
  // git's sample hooks run nothing and are half the files a copy has to write
  for (const hooks of [join(bare, "hooks"), join(dir, ".git", "hooks")]) for (const f of readdirSync(hooks)) if (f.endsWith(".sample")) rmSync(join(hooks, f));
  return { dir, bare };
}
