// Optional test-only counters. The built CLI and the normal Vitest configuration stay untouched.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineConfig, mergeConfig } from "vitest/config";
import config from "../../vitest.config";
import { SUBS } from "../../src/lib/commandTable";

const folder = process.env.DPEK_TEST_ROUTES;
if (!folder) throw new Error("Run npm run bench -- --routes from cli");
const fabricSource = readFileSync("src/commands/fabric.ts", "utf8");
const fabric = [...fabricSource.matchAll(/^    case "([a-z0-9-]+)":/gm)].map(m => m[1]);
if (!fabric.length || new Set(fabric).size !== fabric.length) throw new Error("Check the Fabric command registry");
const catalog = { ...SUBS, fabric };
writeFileSync(join(folder, "catalog.json"), JSON.stringify(catalog), { flag: "wx" });

// keep() is called after the registered handler returns or throws. No counting help output, simulated
// registries or commands that never reached their handler. Capture only registered words and outcome.
const marker = 'const keep = (ok: boolean, err = "") => {';
const probe = `
  const testClock = process.getBuiltinModule("node:perf_hooks").performance;
  const testStart = testClock.now();
  let observed = false;
  ${marker}
    if (!observed && registry === commands && !args.includes("--help") && !args.includes("-h") && args[0] !== "help") {
      observed = true;
      const elapsed = testClock.now() - testStart;
      const known = ${JSON.stringify(catalog)};
      if (Object.hasOwn(known, name)) {
        const sub = known[name].includes(args[0]) ? args[0] : "";
        const outcome = dryRun ? "dryRun" : ok ? "returned" : "threw";
        process.getBuiltinModule("node:fs").appendFileSync(${JSON.stringify(join(folder, "calls-"))} + process.pid + ".jsonl",
          JSON.stringify([name, sub, outcome, elapsed]) + "\\n");
      }
    }`;

export default mergeConfig(config, defineConfig({
  plugins: [{
    name: "dpek-test-routes",
    enforce: "pre",
    transform(source, id) {
      if (!id.replaceAll("\\", "/").endsWith("/src/router.ts")) return;
      if (source.split(marker).length !== 2) throw new Error("Check the CLI test counter location");
      return { code: source.replace(marker, () => probe), map: null };
    },
  }],
}));
