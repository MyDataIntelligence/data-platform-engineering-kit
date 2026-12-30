import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkWanted, cliCheck, CHECK_EVERY_MS, newerRelease, readUpdateStamp, registryOf, startUpdateCheck } from "../src/lib/updateCheck.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, tmp } from "./helpers.js";

const NAME = "data-platform-engineering-kit";
const NOW = Date.parse("2026-12-12T10:00:00Z");

function world() {
  const h = tmp("dpek-home-");
  const env: NodeJS.ProcessEnv = { HOME: h, USERPROFILE: h, DPEK_CONFIG_HOME: join(h, "config") };
  return { h, env };
}

const registry = (tags: Record<string, string>, status = 200) => fakeFetch([{ match: /\/-\/package\/data-platform-engineering-kit\/dist-tags$/, respond: () => ({ status, body: tags }) }]);

describe("the daily check for a newer dpek", () => {
  it("reads the registry's dist-tags once a day and says the newer version in one line", async () => {
    const { env } = world();
    const f = registry({ latest: "2.0.51", next: "2.0.51-next.762" });
    const line = await startUpdateCheck(env, f.fn, NOW, { current: "2.0.1", name: NAME });
    expect(line).toBe("dpek: version 2.0.51 is available (this is 2.0.1): run 'dpek update'");
    expect(f.calls.map((c) => c.url)).toEqual(["https://registry.npmjs.org/-/package/data-platform-engineering-kit/dist-tags"]);
    expect(readUpdateStamp(env)).toMatchObject({ checkedAt: NOW, readAt: NOW, latest: "2.0.51" });
    // the same day: no read, no line
    expect(startUpdateCheck(env, f.fn, NOW + 60_000, { current: "2.0.1", name: NAME })).toBeUndefined();
    expect(f.calls).toHaveLength(1);
    // a day later: read again
    expect(await startUpdateCheck(env, f.fn, NOW + CHECK_EVERY_MS, { current: "2.0.1", name: NAME })).toContain("2.0.51");
    expect(f.calls).toHaveLength(2);
  });

  it("says nothing when the CLI is the newest, and a test build only hears of a newer test build", async () => {
    const { env } = world();
    expect(await startUpdateCheck(env, registry({ latest: "2.0.51" }).fn, NOW, { current: "2.0.51", name: NAME })).toBeUndefined();
    const t = world();
    // a next build made after the release is lower in semver than it: never sent back to the release
    expect(await startUpdateCheck(t.env, registry({ latest: "2.0.51", next: "2.0.51-next.762" }).fn, NOW, { current: "2.0.51-next.770", name: NAME })).toBeUndefined();
    const u = world();
    expect(await startUpdateCheck(u.env, registry({ latest: "2.0.51", next: "2.0.51-next.780" }).fn, NOW, { current: "2.0.51-next.770", name: NAME })).toBe(
      "dpek: version 2.0.51-next.780 is available (this is 2.0.51-next.770): run 'dpek update'",
    );
  });

  it("upgrades release candidates to their stable release and never enrolls them in next", () => {
    const current = "3.4.0-rc.2";
    expect(newerRelease({ latest: "3.4.0", next: "3.5.0-next.1" }, current)).toEqual({ version: "3.4.0", tag: "latest" });
    expect(newerRelease({ latest: "3.3.8", next: "3.5.0-next.1" }, current)).toBeUndefined();
    expect(newerRelease({ latest: "3.4.0", next: "3.4.0-next.11" }, "3.4.0-next.12")).toBeUndefined();
  });

  it("is silent when the registry fails or does not answer in time, and does not try again that day", async () => {
    const { env } = world();
    expect(await startUpdateCheck(env, registry({}, 401).fn, NOW, { current: "2.0.1", name: NAME })).toBeUndefined();
    expect(readUpdateStamp(env)).toEqual({ checkedAt: NOW });
    const again = registry({ latest: "2.0.51" });
    expect(startUpdateCheck(env, again.fn, NOW + 1000, { current: "2.0.1", name: NAME })).toBeUndefined();
    expect(again.calls).toHaveLength(0);

    const w = world();
    // a registry that never answers: the time limit ends the read
    const hang = (async (_u: unknown, init: { signal: AbortSignal }) => new Promise((_r, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)))) as unknown as typeof fetch;
    const t0 = Date.now();
    expect(await startUpdateCheck(w.env, hang, NOW, { current: "2.0.1", name: NAME, timeoutMs: 50 })).toBeUndefined();
    expect(Date.now() - t0).toBeLessThan(5000);
    const thrown = (async () => {
      throw new Error("getaddrinfo ENOTFOUND registry.npmjs.org");
    }) as unknown as typeof fetch;
    expect(await startUpdateCheck(world().env, thrown, NOW, { current: "2.0.1", name: NAME })).toBeUndefined();
  });

  it("asks the registry npm would ask, without reading or sending a sign-in", () => {
    const { h, env } = world();
    expect(registryOf(env, NAME)).toBe("https://registry.npmjs.org/");
    writeFileSync(join(h, ".npmrc"), "registry=https://pkgs.example.test/npm/registry/\n//pkgs.example.test/npm/registry/:_authToken=not-read\n", "utf8");
    expect(registryOf(env, NAME)).toBe("https://pkgs.example.test/npm/registry/");
    // a scope's own registry counts for a package of that scope only (a team that republishes dpek under its scope); dpek itself has none
    writeFileSync(join(h, ".npmrc"), "registry=https://pkgs.example.test/npm/registry/\n@team:registry=https://scope.example.test/\n", "utf8");
    expect(registryOf(env, "@team/data-platform-engineering-kit")).toBe("https://scope.example.test/");
    expect(registryOf(env, NAME)).toBe("https://pkgs.example.test/npm/registry/");
    expect(registryOf({ ...env, npm_config_registry: "https://env.example.test/" }, NAME)).toBe("https://env.example.test/");
  });

  it("runs only after a command a person or an agent typed: never with --json, offline, in a test, on CI or in the VS Code extension", () => {
    expect(checkWanted(["status"], {})).toBe(true);
    expect(checkWanted(["doctor"], {})).toBe(true);
    expect(checkWanted(["status", "--json"], {})).toBe(false);
    expect(checkWanted(["doctor", "--offline"], {})).toBe(false);
    expect(checkWanted(["chats", "close-idle", "--auto"], {})).toBe(false);
    expect(checkWanted(["update", "--check"], {})).toBe(false);
    expect(checkWanted(["--version"], {})).toBe(false);
    expect(checkWanted([], {})).toBe(false);
    expect(checkWanted(["status"], { VITEST: "true" })).toBe(false);
    expect(checkWanted(["status"], { CI: "true" })).toBe(false);
    expect(checkWanted(["status"], { VSCODE_IPC_HOOK_EXTHOST: "\\\\.\\pipe\\vscode-ipc" })).toBe(false);
  });
});

describe("dpek doctor: the cli line", () => {
  async function doctorCli(env: NodeJS.ProcessEnv) {
    const { dir } = makeRepo();
    const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
    ctx.env = { ...ctx.env, ...env };
    await main(["doctor", "--json", "--offline"], ctx);
    return (JSON.parse(lines.join("")) as { checks: { name: string; status: string; detail: string; fix?: string }[] }).checks.find((c) => c.name === "cli");
  }

  it("names the newer version and 'dpek update', from the last read of the registry", async () => {
    const { env } = world();
    const version = (JSON.parse(readFileSync(join(__dirname, "..", "package.json"), "utf8")) as { version: string }).version;
    await startUpdateCheck(env, registry({ latest: "99.0.0" }).fn, NOW, { name: NAME });
    expect(await doctorCli(env)).toEqual({ name: "cli", status: "FIX", detail: `dpek ${version}, version 99.0.0 is available (https://registry.npmjs.org/, 2026-12-12)`, fix: "dpek update" });
    const same = world();
    await startUpdateCheck(same.env, registry({ latest: version }).fn, NOW, { name: NAME });
    expect(await doctorCli(same.env)).toMatchObject({ status: "OK", detail: `dpek ${version} is the newest release (https://registry.npmjs.org/, 2026-12-12)` });
  });

  it("says that it does not know when the registry was never read or could not be read", async () => {
    const { env } = world();
    expect(cliCheck(env, "2.0.1")).toMatchObject({ status: "OK", detail: "dpek 2.0.1; whether a newer version exists is not known: the registry was not read yet; dpek update --check reads it" });
    await startUpdateCheck(env, registry({}, 403).fn, NOW, { current: "2.0.1", name: NAME });
    expect(cliCheck(env, "2.0.1").detail).toBe("dpek 2.0.1; whether a newer version exists is not known: the registry could not be read (last try 2026-12-12); dpek update --check reads it");
  });
});
