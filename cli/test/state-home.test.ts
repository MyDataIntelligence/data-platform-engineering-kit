import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cachedBearer, defaultTokenCache, makeAuth, recentlyFailed, rememberFailure } from "../src/lib/auth.js";
import { makeFabricAuth, ONELAKE_RESOURCE } from "../src/lib/fabric.js";
import { observeSpawns } from "../src/lib/proc.js";
import { fabricTokenAtHand } from "../src/lib/team-detect.js";
import { tmp } from "./helpers.js";

const HOUR = 3600_000;
const token = (t: string, expiresAt = Date.now() + HOUR) => JSON.stringify({ token: t, expiresAt });

afterEach(() => {
  observeSpawns(undefined);
  vi.unstubAllEnvs();
});

// a temp folder of this test alone: the test files of a run share one, and a token put there would be taken over elsewhere
function ownTemp(): void {
  const t = tmp("dpek-temp-");
  for (const v of ["TEMP", "TMP", "TMPDIR"]) vi.stubEnv(v, t);
}

describe("sign-in caches and memos live in the dpek home, not in the temp folder", () => {
  it("a test never reaches the developer's own dpek home: the user's home of a test run is a folder of the run", () => {
    // vitest.config.ts: most sign-in tests pass an env without DPEK_HOME, so ~/.dpek must be the run's
    expect(homedir().startsWith(tmpdir())).toBe(true);
    expect(defaultTokenCache({})).toBe(join(homedir(), ".dpek", "az-token.json"));
  });

  it("the az, Fabric and OneLake token caches are files of DPEK_HOME", async () => {
    const home = tmp("dpek-state-");
    expect(defaultTokenCache({ DPEK_HOME: home })).toBe(join(home, "az-token.json"));
    const exec = () => JSON.stringify({ accessToken: "fabric-of-this-home", expires_on: Math.floor(Date.now() / 1000) + 3600 });
    expect(await makeFabricAuth({ env: { DPEK_HOME: home }, exec })()).toBe("Bearer fabric-of-this-home");
    expect(JSON.parse(readFileSync(join(home, "fabric-token.json"), "utf8")).token).toBe("fabric-of-this-home");
    expect(existsSync(join(tmpdir(), "dpek-fabric-token.json"))).toBe(false);
    await makeFabricAuth({ env: { DPEK_HOME: home }, exec, resource: ONELAKE_RESOURCE })();
    expect(existsSync(join(home, "onelake-token.json"))).toBe(true);
  });

  it("an isolated home never reads a token another session left in the temp folder", () => {
    ownTemp();
    writeFileSync(join(tmpdir(), "dpek-fabric-token.json"), token("token-of-someone-else"));
    const home = tmp("dpek-state-");
    expect(fabricTokenAtHand({ DPEK_HOME: home })).toBeUndefined();
    writeFileSync(join(home, "fabric-token.json"), token("token-of-this-home"));
    expect(fabricTokenAtHand({ DPEK_HOME: home })).toBe("token-of-this-home");
  });

  it("the default home takes over the az token an older dpek kept in the temp folder once, so nobody waits for az again", () => {
    const user = tmp("dpek-user-");
    ownTemp();
    vi.stubEnv("USERPROFILE", user);
    vi.stubEnv("HOME", user);
    const old = join(tmpdir(), "dpek-az-token.json");
    writeFileSync(old, token("token-from-before-the-update"));
    expect(cachedBearer({}, undefined, Date.now())).toBe("Bearer token-from-before-the-update");
    expect(existsSync(old)).toBe(false);
    expect(JSON.parse(readFileSync(join(user, ".dpek", "az-token.json"), "utf8")).token).toBe("token-from-before-the-update");
  });

  it("a remembered failed sign-in is kept per home: another home does not see it", () => {
    const a = { DPEK_HOME: tmp("dpek-state-") };
    const b = { DPEK_HOME: tmp("dpek-state-") };
    const now = () => 1_000_000;
    rememberFailure(a, "az:resource", now, "sig", 60_000);
    expect(recentlyFailed(a, "az:resource", now, "sig")).toBe(true);
    expect(existsSync(join(a.DPEK_HOME, "signin-none.json"))).toBe(true);
    expect(recentlyFailed(b, "az:resource", now, "sig")).toBe(false);
  });

  it("no git credential is remembered for half a minute only: a sign-in with the credential manager counts soon after", async () => {
    // no process starts at all: every spawn is refused here, and git would find no credential helper if one did start
    const empty = tmp("dpek-gitcfg-");
    writeFileSync(join(empty, "config"), "");
    vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
    vi.stubEnv("GIT_CONFIG_GLOBAL", join(empty, "config"));
    const asked: string[] = [];
    observeSpawns((cmd, args) => {
      asked.push([cmd, ...args].join(" "));
      throw new Error("no process in this test");
    });
    const azDir = join(tmp("dpek-az-"), ".azure");
    mkdirSync(azDir);
    const env = { DPEK_HOME: tmp("dpek-state-"), AZURE_CONFIG_DIR: azDir };
    let t = 1_000_000;
    const now = () => t;
    await expect(makeAuth({ env, now, cacheFile: join(env.DPEK_HOME, "tok.json") })()).rejects.toThrow("not signed in to Azure DevOps");
    expect(asked).toEqual(["git credential fill"]);
    t += 20_000;
    await expect(makeAuth({ env, now, cacheFile: join(env.DPEK_HOME, "tok.json") })()).rejects.toThrow("not signed in to Azure DevOps");
    expect(asked).toHaveLength(1);
    t += 15_000;
    await expect(makeAuth({ env, now, cacheFile: join(env.DPEK_HOME, "tok.json") })()).rejects.toThrow("not signed in to Azure DevOps");
    expect(asked).toHaveLength(2);
  });
});
