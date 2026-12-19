import { afterEach, describe, expect, it } from "vitest";
import { makeAuth } from "../src/lib/auth.js";
import { opencodeVersion } from "../src/lib/clients.js";
import type { Ctx } from "../src/lib/context.js";
import { observeSpawns } from "../src/lib/proc.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, tmp } from "./helpers.js";

/** The sign-in of a command, made the way repoClient makes it. */
const authOf = (ctx: Ctx) => makeAuth({ env: ctx.env, exec: ctx.exec, cacheFile: ctx.tokenCache });
const world = () => ctxFor(tmp(), fakeFetch([]).fn).ctx;

describe("a test world (ctxFor) has its own sign-in", () => {
  it("the az token one test signs in with is not the sign-in of the next test", async () => {
    const first = world();
    first.env.DPEK_ADO_PAT = "";
    first.exec = (cmd) => {
      if (cmd !== "az") throw new Error("no git credential");
      return JSON.stringify({ accessToken: "token-of-the-first-test", expires_on: Math.floor(Date.now() / 1000) + 3600 });
    };
    expect(await authOf(first)()).toBe("Bearer token-of-the-first-test");

    const next = world();
    next.env.DPEK_ADO_PAT = "";
    next.exec = () => {
      throw new Error("not signed in");
    };
    await expect(authOf(next)()).rejects.toThrow("not signed in to Azure DevOps");
  });
});

describe("a test world (ctxFor) starts no program of the developer's own sign-in", () => {
  afterEach(() => observeSpawns(undefined));

  /** The sign-in programs and opencode a command starts; each is refused here, so a failing test never reaches the real one. */
  function started(): string[] {
    const seen: string[] = [];
    observeSpawns((cmd, args) => {
      const line = [cmd, ...args].join(" ");
      if (!/^(az|gh|opencode)\b|^git credential\b/.test(line)) return;
      seen.push(line);
      throw new Error(`a test started: ${line}`);
    });
    return seen;
  }

  it("not signed in: neither az nor the git credential manager is asked", async () => {
    const seen = started();
    const ctx = world();
    ctx.env.DPEK_ADO_PAT = "";
    await expect(authOf(ctx)()).rejects.toThrow("not signed in to Azure DevOps: run 'az login' or set DPEK_ADO_PAT");
    expect(seen).toEqual([]);
  });

  it("dpek doctor without a sign-in says FIX and starts neither az, the git credential manager nor opencode", async () => {
    const seen = started();
    const { ctx, lines } = ctxFor(tmp(), fakeFetch([]).fn);
    ctx.env.DPEK_ADO_PAT = "";
    expect(await main(["doctor", "--json", "--offline"], ctx)).toBe(0);
    const checks = (JSON.parse(lines.join("")) as { checks: { name: string; status: string }[] }).checks;
    expect(checks.find((c) => c.name === "auth")).toMatchObject({ status: "FIX" });
    expect(opencodeVersion(ctx.env)).toBeUndefined(); // opencode counts as not installed; a test that needs a version sets DPEK_OPENCODE_VERSION
    expect(seen).toEqual([]);
  });

  it("a test that passes its own exec is asked instead", async () => {
    const ctx = world();
    ctx.env.DPEK_ADO_PAT = "";
    const asked: string[] = [];
    ctx.exec = (cmd, args) => {
      asked.push([cmd, ...args.slice(0, 2)].join(" "));
      return "password=from-the-test\n";
    };
    expect(await authOf(ctx)()).toBe(`Basic ${Buffer.from(":from-the-test").toString("base64")}`);
    expect(asked).toEqual(["az account get-access-token", "git credential fill"]);
  });
});
