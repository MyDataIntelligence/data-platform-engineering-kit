import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AdoClient, parseRemote } from "../src/lib/ado.js";
import { makeAuth } from "../src/lib/auth.js";
import { kindOf } from "../src/lib/browse/core.js";
import { fakeFetch } from "./helpers.js";

describe("parseRemote", () => {
  const want = { org: "ferron-org", project: "test-project", repo: "test-repo", orgUrl: "https://dev.azure.com/ferron-org" };
  it.each([
    "https://dev.azure.com/ferron-org/test-project/_git/test-repo",
    "https://ferron-org@dev.azure.com/ferron-org/test-project/_git/test-repo",
    "https://dev.azure.com/ferron-org/test-project/_git/test-repo.git",
    "git@ssh.dev.azure.com:v3/ferron-org/test-project/test-repo",
    "ferron-org@vs-ssh.visualstudio.com:v3/ferron-org/test-project/test-repo",
  ])("parses %s", (u) => {
    expect(parseRemote(u)).toEqual(want);
  });
  it.each([
    "https://ferron-org.visualstudio.com/test-project/_git/test-repo",
    "https://ferron-org.visualstudio.com/DefaultCollection/test-project/_git/test-repo",
  ])("parses %s and keeps its host (git keeps the credential under it)", (u) => {
    expect(parseRemote(u)).toEqual({ ...want, host: "ferron-org.visualstudio.com" });
  });
  it("decodes spaces in names", () => {
    const r = parseRemote("https://dev.azure.com/ferron-org/Test%20Project/_git/test-repo");
    expect(r.project).toBe("Test Project");
  });
  it("rejects other hosts", () => {
    expect(() => parseRemote("https://github.com/a/b.git")).toThrow(/not an Azure DevOps remote/);
  });
});

describe("makeAuth", () => {
  const cache = () => join(mkdtempSync(join(tmpdir(), "dpek-auth-")), "tok.json");
  it("prefers the PAT env var (basic)", async () => {
    const a = makeAuth({ env: { AZURE_DEVOPS_EXT_PAT: "abc" }, exec: () => { throw new Error("no"); }, cacheFile: cache() });
    expect(await a()).toBe(`Basic ${Buffer.from(":abc").toString("base64")}`);
  });
  it("uses az and caches until expiry", async () => {
    const file = cache();
    let calls = 0;
    const exec = (cmd: string) => {
      calls++;
      expect(cmd).toBe("az");
      return JSON.stringify({ accessToken: "tok1", expires_on: 2000 });
    };
    expect(await makeAuth({ env: {}, exec, cacheFile: file, now: () => 1_000_000 })()).toBe("Bearer tok1");
    // a fresh provider reads the temp-file cache
    expect(await makeAuth({ env: {}, exec, cacheFile: file, now: () => 1_000_000 })()).toBe("Bearer tok1");
    expect(calls).toBe(1);
    // expired cache: az is asked again
    await makeAuth({ env: {}, exec, cacheFile: file, now: () => 3_000_000 })();
    expect(calls).toBe(2);
  });
  it("falls back to git credential fill", async () => {
    const exec = (cmd: string, args: string[], input?: string) => {
      if (cmd === "az") throw new Error("not logged in");
      expect(args).toEqual(["credential", "fill"]);
      expect(input).toContain("host=dev.azure.com");
      return "protocol=https\nhost=dev.azure.com\nusername=x\npassword=gitpat\n";
    };
    expect(await makeAuth({ env: {}, exec, cacheFile: cache() })()).toBe(`Basic ${Buffer.from(":gitpat").toString("base64")}`);
  });
  it("gives a one-line fix when nothing works", async () => {
    const exec = () => { throw new Error("x"); };
    await expect(makeAuth({ env: {}, exec, cacheFile: cache() })()).rejects.toThrow(/az login/);
  });
  it("offline, a token az cannot get is said as offline, not as 'not signed in'; az is asked again half a minute later, not once per read", async () => {
    let online = false;
    let az = 0;
    let t = Date.now();
    const exec = (cmd: string) => {
      if (cmd !== "az") throw new Error("no git credential");
      az++;
      if (!online) throw new Error("ERROR: HTTPSConnectionPool(host='login.microsoftonline.com', port=443): Max retries exceeded (Caused by NewConnectionError: [Errno 11001] getaddrinfo failed)");
      return JSON.stringify({ accessToken: "tok-online", expires_on: Math.floor(t / 1000) + 3600 });
    };
    const auth = makeAuth({ env: {}, exec, cacheFile: cache(), now: () => t });
    // three reads side by side, as one command makes them
    const errors = await Promise.all([auth(), auth(), auth()].map((p) => p.catch((x: Error) => x)));
    expect(az).toBe(1);
    for (const e of errors) {
      expect((e as Error).message).toBe("az could not get an Azure DevOps token: no connection (network, VPN or proxy?); try again");
      expect(kindOf(e)).toBe("offline");
      // none of the words the VS Code extension reads as "not signed in" (vscode/src/bar/remoteRepos.ts isSignInError)
      expect((e as Error).message).not.toMatch(/not signed in|az login|DPEK_ADO_PAT|\b401\b|\b203\b|unauthori[sz]ed|sign[- ]?in/i);
    }
    online = true;
    t += 31_000;
    expect(await auth()).toBe("Bearer tok-online");
    expect(az).toBe(2);
  });
  it("an az that gives no answer in time is said as a time-out, not as no network", async () => {
    const exec = (cmd: string) => {
      if (cmd === "az") throw new Error("spawnSync C:\\WINDOWS\\system32\\cmd.exe ETIMEDOUT");
      throw new Error("no git credential");
    };
    await expect(makeAuth({ env: {}, exec, cacheFile: cache() })()).rejects.toThrow("az could not get an Azure DevOps token: it timed out (network, VPN or proxy?); try again");
  });
  it("asks git for the credential of the organisation's repository, as git itself does for a push", async () => {
    const inputs: string[] = [];
    const exec = (cmd: string, _args: string[], input?: string) => {
      if (cmd === "az") throw new Error("not logged in");
      inputs.push(input ?? "");
      return "password=gitpat\n";
    };
    const client = new AdoClient(parseRemote("https://dev.azure.com/ferron-test/Test%20Project/_git/test-repo"), makeAuth({ env: {}, exec, cacheFile: cache() }), fakeFetch([]).fn);
    await client.signIn();
    // the path decoded, as git sends it; the credential manager keeps one credential per organisation (credential.useHttpPath)
    expect(inputs).toEqual(["protocol=https\nhost=dev.azure.com\npath=ferron-test/Test Project/_git/test-repo\n\n"]);
    // a client of the organisation alone (no repository): the organisation is the path
    const orgOnly = makeAuth({ env: {}, exec, cacheFile: cache() });
    orgOnly.org?.("ferron-test");
    await orgOnly();
    expect(inputs[1]).toBe("protocol=https\nhost=dev.azure.com\npath=ferron-test\n\n");
    // a clone from <org>.visualstudio.com: git keeps its credential under that host
    const vs = new AdoClient(parseRemote("https://ferron-test.visualstudio.com/DefaultCollection/test-project/_git/test-repo"), makeAuth({ env: {}, exec, cacheFile: cache() }), fakeFetch([]).fn);
    await vs.signIn();
    expect(inputs[2]).toBe("protocol=https\nhost=ferron-test.visualstudio.com\npath=test-project/_git/test-repo\n\n");
  });
});

describe("AdoClient", () => {
  const remote = parseRemote("https://dev.azure.com/ferron-org/test-project/_git/test-repo");
  it("follows continuation tokens", async () => {
    const { fn, calls } = fakeFetch([
      {
        match: /pullrequests/,
        respond: (c) =>
          c.url.includes("continuationToken=t2")
            ? { body: { value: [{ n: 3 }] } }
            : c.url.includes("continuationToken=t1")
              ? { body: { value: [{ n: 2 }] }, headers: { "x-ms-continuationtoken": "t2" } }
              : { body: { value: [{ n: 1 }] }, headers: { "x-ms-continuationtoken": "t1" } },
      },
    ]);
    const c = new AdoClient(remote, async () => "Basic x", fn);
    const all = await c.list<{ n: number }>("git/repositories/test-repo/pullrequests");
    expect(all.map((x) => x.n)).toEqual([1, 2, 3]);
    expect(calls).toHaveLength(3);
    expect(calls[0].url).toContain("api-version=7.1");
  });
  it("maps a 203 sign-in page to the az login hint", async () => {
    const { fn } = fakeFetch([{ match: /./, respond: () => ({ status: 203, text: "<html>sign in</html>" }) }]);
    const c = new AdoClient(remote, async () => "Basic x", fn);
    await expect(c.get("git/repositories/test-repo")).rejects.toThrow(/az login/);
  });
  it("a long command (pipeline follow): an az token that ends or answers 401 is renewed, not 'not signed in'", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "dpek-auth-")), "tok.json");
    let t = 1_000_000;
    let n = 0;
    // az gives a token that ends in 10 minutes; each call a new one
    const exec = () => JSON.stringify({ accessToken: `tok${++n}`, expires_on: (t + 600_000) / 1000 });
    const auth = makeAuth({ env: {}, exec, cacheFile: file, now: () => t });
    const { fn, calls } = fakeFetch([
      // the second token is revoked early: Azure DevOps answers 401
      { match: /builds\/77/, respond: (c) => ((c.headers as Record<string, string>).Authorization === "Bearer tok2" ? { status: 401, text: "" } : { body: { id: 77, status: "inProgress" } }) },
    ]);
    const c = new AdoClient(remote, auth, fn);
    expect(await c.get("build/builds/77")).toMatchObject({ id: 77 });
    // 20 minutes into the run: the first token ended; a new one is asked, it answers 401, a third one works
    t += 20 * 60_000;
    expect(await c.get("build/builds/77")).toMatchObject({ id: 77 });
    expect(calls.map((x) => (x.headers as Record<string, string>).Authorization)).toEqual(["Bearer tok1", "Bearer tok2", "Bearer tok3"]);
  });

  it("an ended az token that Azure DevOps answers with its 203 sign-in page is renewed once (live check 2.0.5)", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "dpek-auth-")), "tok.json");
    const t = 1_000_000;
    let n = 0;
    const exec = () => JSON.stringify({ accessToken: `tok${++n}`, expires_on: (t + 3_600_000) / 1000 });
    const auth = makeAuth({ env: {}, exec, cacheFile: file, now: () => t });
    const { fn, calls } = fakeFetch([
      { match: /builds\/77/, respond: (c) => ((c.headers as Record<string, string>).Authorization === "Bearer tok1" ? { status: 203, text: "<html>sign in</html>" } : { body: { id: 77 } }) },
    ]);
    const c = new AdoClient(remote, auth, fn);
    expect(await c.get("build/builds/77")).toMatchObject({ id: 77 });
    expect(calls.map((x) => (x.headers as Record<string, string>).Authorization)).toEqual(["Bearer tok1", "Bearer tok2"]);
  });

  it("reports 404 in one line", async () => {
    const { fn } = fakeFetch([{ match: /./, respond: () => ({ status: 404, body: { message: "TF401019: The Git repository does not exist" } }) }]);
    const c = new AdoClient(remote, async () => "Basic x", fn);
    await expect(c.get("git/repositories/nope")).rejects.toThrow(/not found \(404\).*TF401019/);
  });
});
