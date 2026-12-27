import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DEV, fabricResponse, initialFabric } from "../scripts/bench-offline/fabric-fixture.mjs";
import { fabricCase } from "../scripts/bench-offline/fabric-run.mjs";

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

  it.skipIf(!existsSync(fileURLToPath(new URL("../dist/cli.js", import.meta.url))))(
    "the built CLI sees confirmed status, actual applied writes and zero PRD requests", () => {
      const probe = fabricCase(cli, "pipeline");
      expect(probe.checks).toMatchObject({ completed: true, rows: true, exactlyOneStart: true, guardStayedClear: true });
      expect(probe).toMatchObject({ ok: true, cli: 1, applied: 1, writes: 1, methods: { POST: 3 } });
      const protectedEnvironment = fabricCase(cli, "prd-block");
      expect(protectedEnvironment).toMatchObject({ ok: true, cli: 1, api: 0, applied: 0, writes: 0 });
    },
  );
});
