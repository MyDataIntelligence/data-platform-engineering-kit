import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { delimiter, dirname } from "node:path";
import type { Ctx } from "../context.js";
import type { Quality } from "./ciPlan.js";
import { fail, inside, iso, problem, type Run, type Target } from "./model.js";
import type { Job } from "./pipeline.js";
import { checkedPython, type Events } from "./python.js";
import { preparePython, systemEnv } from "./runtime.js";

// Approved code still runs as the current OS user. No Azure credential, job token,
// arbitrary YAML command or repository-provided process environment is passed on.
const launch = String.raw`
import os, runpy, sys
_, root, module, script, *args = sys.argv
def audit(event, args):
    if event in ("socket.connect", "socket.getaddrinfo", "http.client.connect"):
        raise PermissionError("Network disabled for local CI checks")
sys.addaudithook(audit)
sys.argv = [script or module, *args]
if script:
    sys.path.insert(0, root)
    runpy.run_path(script, run_name="__main__")
else:
    if module in ("pytest", "sphinx"):
        sys.path.insert(0, os.getcwd())
    runpy.run_module(module, run_name="__main__", alter_sys=True)
`;

export async function executeQuality(ctx: Ctx, t: Target, job: Job, ci: Quality, run: Run, events: Events) {
  if (run.mode !== "validate" || run.kind !== "ci") fail("Local CI only supports validation.");
  const stop = () => { if (events.signal.aborted) fail("Cancelled"); };
  const working = job.consumer.dir;
  const temp = inside(job.dir, "tmp");
  let python: string | undefined;
  run.state = "running";
  for (const { task, step, script, cwd, sources, files } of ci.checks) {
    stop();
    run.current = step.index;
    step.status = "running";
    step.started = iso();
    events.save();
    events.log(`[${step.index}/${run.steps.length}] ${step.name}`);
    try {
      if (task === "checkout") events.log("Using the pinned checkout.");
      else if (task === "policy") {
        if (run.targetBranch !== "staging" || !t.branch.startsWith("feature/")) fail("This feature PR must target staging.");
      } else if (task === "changes") events.log(`${ci.pythonFiles.length} Python files in ${ci.all ? "the full snapshot" : "the local Git comparison"}.`);
      else if (task === "gate") events.log(step.reason ?? "Local template condition evaluated.");
      else {
        const install = Boolean(ci.project || ci.requirements || ci.packages.length || ci.upgradePip);
        python ??= await preparePython(ctx.env, job, t.key, install, events.signal, events.log, ci);
        stop();
        const local = systemEnv(ctx.env, temp);
        local.PATH = dirname(python) + delimiter + local.PATH;
        local.BUILD_SOURCESDIRECTORY = sources ?? job.sources;
        local.BUILD_REPOSITORY_LOCALPATH = working;
        local.BUILD_REPOSITORY_NAME = t.repo;
        local.BUILD_SOURCEBRANCH = local.SYSTEM_PULLREQUEST_SOURCEBRANCH = "refs/heads/" + t.branch;
        if (run.targetBranch) local.SYSTEM_PULLREQUEST_TARGETBRANCH = "refs/heads/" + run.targetBranch;
        local.DBT_ALLOW_EXPERIMENTAL_ADAPTERS = "true";
        local.DBT_SEND_ANONYMOUS_USAGE_STATS = "false";
        const exec = (module: string, args: string[] = []) => {
          stop();
          return checkedPython(job, step, events, python!, ["-I", "-B", "-u", "-X", "utf8", "-c", launch,
            job.central.dir, module, script ?? "", ...args], cwd ?? working, local);
        };
        switch (task) {
          case "python":
          case "setup": break;
          case "dbt": await exec("", [working]); break;
          case "ids":
          case "configs":
          case "policyScript": await exec(""); break;
          case "docs": await exec("sphinx", ["-b", "markdown", "docs/source", "docs/_build/markdown"]); break;
          case "ruff": {
            if (!files?.length) fail("Missing file selection for a planned Ruff check.");
            for (const cmd of [["check"], ["format", "--check"]]) {
              let group: string[] = [];
              let size = 0;
              for (const path of files) {
                inside(working, path);
                if (size + path.length > 16_000 && group.length) {
                  await exec("ruff", [...cmd, "--", ...group]);
                  size = 0;
                  group = [];
                }
                group.push(path);
                size += path.length + 3;
              }
              if (group.length) await exec("ruff", [...cmd, "--", ...group]);
            }
            break;
          }
          case "pytest": {
            const junit = "test-results/pytest-junit.xml";
            mkdirSync(inside(working, "test-results"), { recursive: true, mode: 0o700 });
            local.COVERAGE_RCFILE = inside(temp, "coverage.ini");
            writeFileSync(local.COVERAGE_RCFILE, "[run]\nrelative_files = True\n", { mode: 0o600 });
            await exec("pytest", ["--disable-warnings", "-q", "--junitxml=" + junit, "--cov", "--cov-report=xml:coverage.xml", "--cov-report=term-missing"]);
            for (const name of [junit, "coverage.xml"]) {
              const path = inside(working, name);
              if (!existsSync(path) || !statSync(path).isFile() || !statSync(path).size) fail(`Missing test report ${name}`);
            }
            events.log("Test and coverage reports kept in the isolated checkout.");
            break;
          }
        }
      }
      stop();
      step.status = "succeeded";
    } catch (e) {
      step.status = events.signal.aborted ? "cancelled" : "failed";
      step.reason = problem(e);
      throw e;
    } finally {
      step.finished = iso();
      events.save();
    }
  }
  stop();
  if (run.remaining?.length) events.log(`Local checks finished. ${run.remaining.length} checks still need Azure DevOps or configuration review.`);
  run.state = "succeeded";
}
