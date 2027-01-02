// The CLI run: perf log, router, exit code. Loaded by src/cli.ts after the compile cache is on.
import { flushPerf, perfRecord, startPerf, timedFetch } from "./lib/perf.js";
import { main } from "./router.js";
import { cachedFetch } from "./lib/adoCache.js";
import { lineWriter, sleepWhileRead } from "./lib/output.js";

const argv = process.argv.slice(2);
// An agent hook and the local commit preview return their answer only, without update checks, refresh or repair.
const skipMaintenance = argv[0] === "deploy" || argv[0] === "hook" || (argv[0] === "commit" && argv.includes("--preview"));
startPerf(process.env, argv);
const t0 = performance.now();
// output piped to a reader that stops early (| head) is dropped from there on, never a Node stack trace (lib/output.ts)
const stdout = lineWriter(process.stdout);
const stderr = lineWriter(process.stderr);
// a newer dpek on the registry: read at most once a day while the command runs, one line after it (lib/updateCheck.ts)
let updateCheck: Promise<string | undefined> | undefined;
try {
  const u = await import("./lib/updateCheck.js");
  if (!skipMaintenance && u.checkWanted(argv, process.env)) updateCheck = u.startUpdateCheck(process.env, fetch);
} catch {
  /* a convenience */
}
const code = await main(argv, {
  cwd: process.cwd(),
  env: process.env,
  fetch: cachedFetch(timedFetch(fetch), process.env), // repeated Azure DevOps reads between dpek calls (adoCache.ts)
  out: stdout.write,
  err: stderr.write,
  // the one wait that can last more than an hour and only reads: it ends at the poll after a line it wrote found no reader
  ...(argv[0] === "pipeline" && argv[1] === "follow" ? { sleep: sleepWhileRead(stdout.gone) } : {}),
});
// startupMs: node start plus loading the modules, before the command ran
perfRecord("cli.run", { ms: Math.round(performance.now() - t0), startupMs: Math.round(t0), code });
flushPerf();
// Windows: an npm update that stopped half-way took the dpek command off the PATH; put back at most once a day (lib/shims.ts)
if (process.platform === "win32" && !skipMaintenance) {
  try {
    const line = (await import("./lib/shims.js")).dailyShimRepair(process.env);
    if (line) stderr.write(line);
  } catch {
    /* never in the way of the command's own answer */
  }
}
// the CLI changed since the last run (npm i -g, the extension's Update now): the installed skills and agents follow it (lib/install.ts)
if (!skipMaintenance && argv[0] && !argv[0].startsWith("-") && !argv.includes("--json")) {
  try {
    const i = await import("./lib/install.js");
    const line = i.refreshWanted(argv) ? i.refreshAfterCliChange(process.env) : undefined;
    if (line) stderr.write(line);
  } catch {
    /* never in the way of the command's own answer */
  }
}
// notifications on from the install: the first command in a clone switches them on once (Windows only; lib/notifySetup.ts).
// Not the toast's own handler (open), a watcher (watch) or the bar: those run without the user at the keyboard
if (process.platform === "win32" && !skipMaintenance && argv[0] && !["open", "watch", "bar", "session", "update", "skills"].includes(argv[0]) && !argv.includes("--json")) {
  try {
    const i = await import("./lib/install.js");
    if (i.refreshWanted(argv)) {
      const line = (await import("./lib/notifySetup.js")).switchOnByDefault({ cwd: process.cwd(), env: process.env, fetch, out: stdout.write, err: stderr.write });
      if (line) stderr.write(line);
    }
  } catch {
    /* never in the way of the command's own answer */
  }
}
// doctor says it in its own cli line
const newer = await updateCheck?.catch(() => undefined);
if (newer && argv[0] !== "doctor") stderr.write(newer);
process.exitCode = code;
