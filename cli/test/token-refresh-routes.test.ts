import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, tmp, write } from "./helpers.js";

const spawnSync = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async importOriginal => ({
  ...await importOriginal<typeof import("node:child_process")>(),
  spawnSync,
}));

function world() {
  const dir = tmp();
  const { ctx, lines, errs } = ctxFor(dir, fakeFetch([]).fn);
  ctx.env.HOME = ctx.env.USERPROFILE = ctx.env.DPEK_HOME;
  ctx.env.AZURE_CONFIG_DIR = join(dir, ".az");
  const run = async (...argv: string[]) => {
    lines.length = errs.length = 0;
    const code = await main(argv, ctx);
    return { code, text: lines.join("\n"), error: errs.join("\n") };
  };
  return { ctx, dir, run };
}

it("refreshes the isolated token cache with az arguments and clears its marker even after failure", async () => {
  const w = world();
  write(w.dir, ".az/azureProfile.json", JSON.stringify({ subscriptions: [{ id: "synthetic" }] }));
  const cache = join(w.dir, "cache.json");
  const marker = `${cache}.refreshing`;
  write(w.dir, "cache.json.refreshing", "");
  spawnSync.mockReturnValue({ status: 0, stdout: '{"accessToken":"synthetic","expires_on":1900000000}', stderr: "" });
  const argv = ["token", "refresh", "--resource", "synthetic-resource", "--cache", cache, "--tenant", "synthetic-tenant"];
  const refreshed = await w.run(...argv);
  expect(refreshed.code, refreshed.error).toBe(0);
  expect(refreshed.text).toBe("");
  expect(JSON.parse(readFileSync(cache, "utf8"))).toEqual({ token: "synthetic", expiresAt: 1900000000000 });
  const azArgs = ["account", "get-access-token", "--resource", "synthetic-resource", "--tenant", "synthetic-tenant", "--output", "json"];
  if (process.platform === "win32") {
    expect(spawnSync).toHaveBeenCalledWith(["az", ...azArgs].join(" "), [], expect.objectContaining({ shell: true }));
  } else {
    expect(spawnSync).toHaveBeenCalledWith("az", azArgs, expect.anything());
  }
  expect(existsSync(marker)).toBe(false);
  write(w.dir, "cache.json.refreshing", "");
  spawnSync.mockReturnValue({ status: 1, stdout: "", stderr: "request timed out" });
  expect(await w.run(...argv)).toMatchObject({ code: 1 });
  expect(existsSync(marker)).toBe(false);
  expect(JSON.parse(readFileSync(cache, "utf8")).token).toBe("synthetic");
});
