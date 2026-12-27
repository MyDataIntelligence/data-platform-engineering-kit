import { existsSync } from "node:fs";
import { join } from "node:path";
import JSZip from "jszip";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ctxFor, fakeFetch, makeRepo, tmp, write } from "./helpers.js";
import { routeJson } from "./route-output.js";

const args = ["browse", "artifact-files", "--project", "test-project", "--run", "339", "--artifact", "results", "--json"];
async function world(legacy = false) {
  const temp = tmp("dpek-cache-repair-");
  for (const key of ["TMPDIR", "TMP", "TEMP"]) vi.stubEnv(key, temp);
  const zip = new JSZip();
  zip.file("results/orders.log", "All orders verified\n");
  const valid = await zip.generateAsync({ type: "uint8array" });
  let working = legacy;
  const f = fakeFetch([
    { match: /build\/builds\/339\/artifacts\?/, respond: () => ({ body: { value: [
      { name: "results", resource: { downloadUrl: "https://dev.azure.com/ferron-org/_apis/artifact/test" } },
    ] } }) },
    { match: /\/_apis\/artifact\/test\?/, respond: () => ({ bytes: working ? valid : Buffer.from("Incomplete response") }) },
  ]);
  const cache = join("dpek-artifacts", "ferron-org-test-project-339-results", "results.zip");
  if (legacy) write(temp, cache, "Incomplete response saved by an older CLI");
  return { ...ctxFor(makeRepo().dir, f.fn), calls: f.calls, zip: join(temp, cache), recover: () => (working = true) };
}

afterEach(() => vi.unstubAllEnvs());

describe("artifact archive recovery", () => {
  it("does not keep broken downloads and retries the same artifact after service recovery", async () => {
    const t = await world();
    expect(await routeJson(t, args, 1)).toMatchObject({ error: { message: expect.stringMatching(/zip/i) } });
    expect(existsSync(t.zip)).toBe(false);
    t.recover();
    expect(await routeJson(t, args)).toMatchObject({ files: [{ path: "orders.log", bytes: 20 }] });
    expect(existsSync(t.zip)).toBe(true);
    expect(await routeJson(t, args)).toMatchObject({ files: [{ path: "orders.log", bytes: 20 }] });
    expect(t.calls.filter((c) => c.url.includes("/artifact/test?"))).toHaveLength(2);
  });

  it("recovers a corrupt archive cached by an older version and uses the repaired cache", async () => {
    const t = await world(true);
    expect(await routeJson(t, args)).toMatchObject({ files: [{ path: "orders.log", bytes: 20 }] });
    expect(await routeJson(t, args)).toMatchObject({ files: [{ path: "orders.log", bytes: 20 }] });
    expect(t.calls.filter((c) => c.url.includes("/artifact/test?"))).toHaveLength(1);
    expect(t.calls.every((c) => c.method === "GET")).toBe(true);
  });
});
