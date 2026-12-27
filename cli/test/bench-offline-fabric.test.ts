import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DEV, fabricResponse, initialFabric } from "../scripts/bench-offline/fabric-fixture.mjs";
import { CASES, fabricCase } from "../scripts/bench-offline/fabric-run.mjs";

const cli = fileURLToPath(new URL("../", import.meta.url));
const url = (suffix: string) => new URL(`https://api.fabric.microsoft.com/v1/workspaces/${DEV}/${suffix}`);

describe("offline Fabric measurement fixture", () => {
  it("records an applied mutation even when the start response was lost", () => {
    const state = initialFabric("lost-start");
    const start = fabricResponse(state, "POST", url("items/nb-a/jobs/instances?jobType=RunNotebook"), undefined);
    expect(start.status).toBe(502);
    expect(state.mutations).toEqual([{ kind: "start", item: "nb-a", job: "fixture-1" }]);
    const readback = fabricResponse(state, "GET", url("items/nb-a/jobs/instances"), undefined);
    expect(readback.data).toMatchObject({ value: [{ id: "fixture-1", status: "InProgress" }] });
    expect(state.mutations).toHaveLength(1);
  });

  it("classifies an activity query as a read despite its HTTP method", () => {
    const state = initialFabric("pipeline");
    fabricResponse(state, "POST", url("items/pl-a/jobs/instances?jobType=Pipeline"), undefined);
    const activity = fabricResponse(state, "POST", url("datapipelines/pipelineruns/fixture-1/queryactivityruns"), {});
    expect(activity).toMatchObject({ status: 200, readOnly: true, data: { value: [{ output: { rowsCopied: 4 } }] } });
    expect(state.mutations).toHaveLength(1);
  });

  // CI builds before npm test. Source-only runs can still exercise the fixture above.
  const budgets: Record<string, [number, number, number]> = {
    inventory: [2, 3, 0], notebook: [1, 4, 1], pipeline: [1, 6, 1], failure: [2, 8, 1], many: [1, 12, 3],
    "status-outage": [1, 13, 1], "lost-start": [3, 7, 1], "acc-block": [1, 0, 0], "prd-block": [1, 0, 0],
    rename: [3, 4, 1], "git-status": [1, 1, 0],
  };
  it("has a resource check for every Fabric scenario", () => {
    expect(Object.keys(budgets)).toEqual(CASES);
  });
  it.skipIf(!existsSync(fileURLToPath(new URL("../dist/cli.js", import.meta.url)))).each(Object.entries(budgets))(
    "uses the bundled CLI and verifies applied mutations for %s", (mode, [calls, maxApi, writes]) => {
      const probe = fabricCase(cli, mode);
      expect(probe, JSON.stringify(probe.checks)).toMatchObject({ ok: true, cli: calls, applied: writes, writes });
      expect(probe.api).toBeLessThanOrEqual(maxApi);
      if (mode === "pipeline") expect(probe.methods.POST).toBe(3);
      if (mode === "many") expect(probe.byRoute["GET items 200"]).toBe(1);
      if (mode === "lost-start") expect(probe.byRoute["POST start 502"]).toBe(1);
    });
});
