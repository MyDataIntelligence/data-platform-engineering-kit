import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AdoClient, parseRemote } from "../src/lib/ado.js";
import { azAccountFor, azAccounts, cachedBearer, makeAuth, tenantOfRefusal } from "../src/lib/auth.js";
import { cloneSignIn } from "../src/lib/repoPicker.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, sh, type Call } from "./helpers.js";

// az holds two sign-ins: its default one in tenant A, another account in tenant B. The organisation is of tenant B.
const A = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
const B = "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb";
const SUB_A = "5a5a5a5a-0000-4000-8000-00000000000a";
const SUB_B = "5b5b5b5b-0000-4000-8000-00000000000b";
const tmp = (p = "dpek-tenant-") => mkdtempSync(join(tmpdir(), p));

/** An az config folder with a profile; `defaultIn` is the tenant of az's default subscription, `withB` adds the account of tenant B. */
function azProfile(o: { defaultIn?: string; withB?: boolean } = {}): string {
  const dir = tmp("az-");
  const subs = [{ id: SUB_A, tenantId: o.defaultIn ?? A, isDefault: true, user: { name: "dev@a.example" } }];
  if (o.withB !== false) subs.push({ id: SUB_B, tenantId: B, isDefault: false, user: { name: "dev@b.example" } });
  writeFileSync(join(dir, "azureProfile.json"), `﻿${JSON.stringify({ subscriptions: subs })}`);
  return dir;
}

/** az as a fake: a token named after the account it was asked for; `fails` lists the accounts az has no token for. */
function fakeAz(fails: string[] = []) {
  const asked: string[] = [];
  const exec = (cmd: string, args: string[]) => {
    if (cmd !== "az") throw new Error("no git credential");
    const i = args.findIndex((a) => a === "--subscription" || a === "--tenant");
    const which = i < 0 ? "default" : args[i + 1];
    asked.push(which);
    if (fails.includes(which)) throw new Error("AADSTS50020: the account does not exist in the tenant");
    return JSON.stringify({ accessToken: `tok-${which}`, expires_on: 4_000_000_000 });
  };
  return { exec, asked };
}

/** Azure DevOps of tenant B: only the token of the account in B is accepted; a refusal names the tenant as the real service does. */
const orgOfB = (accepted = `Bearer tok-${SUB_B}`) => ({
  match: /dev\.azure\.com\/ferron-org\//,
  respond: (c: Call) =>
    c.headers.Authorization === accepted
      ? { body: { authenticatedUser: { providerDisplayName: "Dev B" }, value: [{ id: 1 }] } }
      : { status: 401, body: {}, headers: { "x-vss-resourcetenant": B, "www-authenticate": `Bearer authorization_uri=https://login.microsoftonline.com/${B}` } },
});
const remote = parseRemote("https://dev.azure.com/ferron-org/test-project/_git/test-repo");
const sent = (calls: Call[]) => calls.map((c) => c.headers.Authorization);

describe("the tenant an organisation names when it refuses", () => {
  const h = (o: Record<string, string>) => new Headers(o);
  it("reads X-VSS-ResourceTenant, else the authorization_uri; an organisation without a tenant (zeros) names none", () => {
    expect(tenantOfRefusal(h({ "x-vss-resourcetenant": B.toUpperCase() }))).toBe(B);
    expect(tenantOfRefusal(h({ "www-authenticate": `Bearer authorization_uri=https://login.microsoftonline.com/${B}, TFS-Federated` }))).toBe(B);
    expect(tenantOfRefusal(h({ "x-vss-resourcetenant": "00000000-0000-0000-0000-000000000000" }))).toBeUndefined();
    expect(tenantOfRefusal(h({ "x-vss-resourcetenant": "not-a-guid" }))).toBeUndefined();
    expect(tenantOfRefusal(h({}))).toBeUndefined();
  });
});

describe("which az sign-in fits a tenant", () => {
  it("another account of that tenant by its subscription; the default account as a guest when az has none there", () => {
    expect(azAccounts({ AZURE_CONFIG_DIR: azProfile() }).map((a) => a.tenantId)).toEqual([A, B]);
    expect(azAccountFor({ AZURE_CONFIG_DIR: azProfile() }, B.toUpperCase())).toEqual({ subscription: SUB_B });
    expect(azAccountFor({ AZURE_CONFIG_DIR: azProfile({ withB: false }) }, B)).toEqual({ tenant: B });
  });
  it("none when the default sign-in already is of that tenant, or az was never signed in", () => {
    expect(azAccountFor({ AZURE_CONFIG_DIR: azProfile({ defaultIn: B, withB: false }) }, B)).toBeUndefined();
    expect(azAccountFor({ AZURE_CONFIG_DIR: tmp("az-empty-") }, B)).toBeUndefined();
  });
});

describe("an organisation of another tenant than az's default sign-in (live: doctor was green, every command said 'not signed in')", () => {
  it("the refused request is sent again with az's sign-in of the organisation's tenant, and the choice is remembered", async () => {
    const env = { AZURE_CONFIG_DIR: azProfile() };
    const home = tmp();
    const cacheFile = join(home, "tok.json");
    const tenantFile = join(home, "state", "ado-tenants.json");
    const az = fakeAz();
    const f = fakeFetch([orgOfB()]);
    const c = new AdoClient(remote, makeAuth({ env, exec: az.exec, cacheFile, tenantFile }), f.fn);
    expect((await c.get<{ value: unknown[] }>("git/repositories")).value).toHaveLength(1);
    // the default token is refused once; no new token of the same sign-in is asked: the account of tenant B at once
    expect(az.asked).toEqual(["default", SUB_B]);
    expect(sent(f.calls)).toEqual(["Bearer tok-default", `Bearer tok-${SUB_B}`]);
    // later requests of the same command: no new az call, no refusal
    await c.get("git/repositories");
    expect(az.asked).toHaveLength(2);
    expect(sent(f.calls).at(-1)).toBe(`Bearer tok-${SUB_B}`);
    expect(JSON.parse(readFileSync(tenantFile, "utf8"))).toEqual({ "ferron-org": { tenant: B, subscription: SUB_B } });
    // each sign-in has its own token cache: the default token is not overwritten by the other account's
    expect(JSON.parse(readFileSync(cacheFile, "utf8")).token).toBe("tok-default");
    expect(JSON.parse(readFileSync(join(home, `tok-${SUB_B}.json`), "utf8")).token).toBe(`tok-${SUB_B}`);

    // the next command: the remembered sign-in from the first request on, its token from the cache (az is not started)
    const az2 = fakeAz();
    const f2 = fakeFetch([orgOfB()]);
    const c2 = new AdoClient(remote, makeAuth({ env, exec: az2.exec, cacheFile, tenantFile }), f2.fn);
    await c2.get("git/repositories");
    expect(sent(f2.calls)).toEqual([`Bearer tok-${SUB_B}`]);
    expect(az2.asked).toEqual([]);
    // another organisation is not affected by the choice
    const other = new AdoClient(parseRemote("https://dev.azure.com/other-org/p/_git/r"), makeAuth({ env, exec: az2.exec, cacheFile, tenantFile }), fakeFetch([{ match: /other-org/, respond: () => ({ body: {} }) }]).fn);
    await other.get("git/repositories");
    expect(az2.asked).toEqual([]); // the default token, still in its cache file
  });

  it("az has no account in that tenant: the default account is asked for the tenant (a guest there)", async () => {
    const env = { AZURE_CONFIG_DIR: azProfile({ withB: false }) };
    const az = fakeAz();
    const f = fakeFetch([orgOfB(`Bearer tok-${B}`)]);
    const c = new AdoClient(remote, makeAuth({ env, exec: az.exec, cacheFile: join(tmp(), "tok.json") }), f.fn);
    await c.get("git/repositories");
    expect(az.asked).toEqual(["default", B]);
  });

  it("no sign-in of that tenant gives a token: one line with the tenant and the command, nothing is remembered", async () => {
    const env = { AZURE_CONFIG_DIR: azProfile({ withB: false }) };
    const home = tmp();
    const tenantFile = join(home, "ado-tenants.json");
    const az = fakeAz([B]);
    const f = fakeFetch([orgOfB()]);
    const c = new AdoClient(remote, makeAuth({ env, exec: az.exec, cacheFile: join(home, "tok.json"), tenantFile }), f.fn);
    const e = await c.get("git/repositories").then(() => undefined, (x: Error) => x.message);
    expect(e).toBe(`not signed in to Azure DevOps: organisation 'ferron-org' belongs to tenant ${B} and az is signed in to another one: run 'az login --tenant ${B} --allow-no-subscriptions' or set DPEK_ADO_PAT`);
    expect(existsSync(tenantFile)).toBe(false);
    // the second read of the same command fails at once with the same line
    const before = az.asked.length;
    await expect(c.get("git/repositories")).rejects.toThrow(e!);
    expect(az.asked).toHaveLength(before);
  });

  it("the organisation also refuses the sign-in of its own tenant: says so with that account, and stops (no loop)", async () => {
    const env = { AZURE_CONFIG_DIR: azProfile() };
    const az = fakeAz();
    const f = fakeFetch([orgOfB("Bearer nobody")]);
    const home = tmp();
    const tenantFile = join(home, "ado-tenants.json");
    const c = new AdoClient(remote, makeAuth({ env, exec: az.exec, cacheFile: join(home, "tok.json"), tenantFile }), f.fn);
    await expect(c.get("git/repositories")).rejects.toThrow(`organisation 'ferron-org' refuses the az sign-in of its own tenant ${B} (dev@b.example): that account has no access to the organisation. Sign in with an account of the organisation ('az login --tenant ${B} --allow-no-subscriptions') or set DPEK_ADO_PAT`);
    expect(f.calls).toHaveLength(2); // the default sign-in, the one of tenant B: then the message
    expect(existsSync(tenantFile)).toBe(false); // a sign-in the organisation refused is not remembered
  });

  it("az's sign-in of the organisation's tenant gives no token any more: says that, with the command", async () => {
    const env = { AZURE_CONFIG_DIR: azProfile() };
    const az = fakeAz([SUB_B]);
    const f = fakeFetch([orgOfB()]);
    const c = new AdoClient(remote, makeAuth({ env, exec: az.exec, cacheFile: join(tmp(), "tok.json") }), f.fn);
    await expect(c.get("git/repositories")).rejects.toThrow(`not signed in to Azure DevOps: organisation 'ferron-org' belongs to tenant ${B} and az's sign-in there (dev@b.example) gives no token any more: run 'az login --tenant ${B} --allow-no-subscriptions' or set DPEK_ADO_PAT`);
    expect(f.calls).toHaveLength(1); // only the default sign-in reached the organisation
  });

  it("a remembered sign-in that gives no token any more is forgotten: az's default one again", async () => {
    const home = tmp();
    const tenantFile = join(home, "ado-tenants.json");
    writeFileSync(tenantFile, JSON.stringify({ "ferron-org": { tenant: B, subscription: SUB_B } }));
    const az = fakeAz([SUB_B]);
    const f = fakeFetch([{ match: /ferron-org/, respond: () => ({ body: { value: [] } }) }]);
    const c = new AdoClient(remote, makeAuth({ env: { AZURE_CONFIG_DIR: azProfile() }, exec: az.exec, cacheFile: join(home, "tok.json"), tenantFile }), f.fn);
    await c.get("git/repositories");
    expect(az.asked).toEqual([SUB_B, "default"]);
    expect(sent(f.calls)).toEqual(["Bearer tok-default"]);
    expect(JSON.parse(readFileSync(tenantFile, "utf8"))).toEqual({});
  });

  it("a PAT from the environment goes first and is never swapped for az: its refusal says the PAT is refused", async () => {
    const az = fakeAz();
    const f = fakeFetch([orgOfB()]);
    const c = new AdoClient(remote, makeAuth({ env: { AZURE_CONFIG_DIR: azProfile(), AZURE_DEVOPS_EXT_PAT: "p" }, exec: az.exec, cacheFile: join(tmp(), "tok.json") }), f.fn);
    await expect(c.get("git/repositories")).rejects.toThrow("the PAT in AZURE_DEVOPS_EXT_PAT is refused (ended, revoked or made for another organisation): set a new one, or remove the variable to use 'az login'");
    expect(az.asked).toEqual([]);
    expect(f.calls).toHaveLength(1);
  });
});

describe("git gets the same sign-in as the Azure DevOps reads", () => {
  it("repos clone hands git the az token (live: with az login the clone asked for a user name an agent cannot type)", async () => {
    const az = fakeAz();
    const { ctx } = ctxFor(tmp(), fakeFetch([]).fn);
    ctx.env = { AZURE_CONFIG_DIR: azProfile() };
    ctx.exec = az.exec as never;
    ctx.tokenCache = join(tmp(), "tok.json");
    const headerFor = cloneSignIn(ctx);
    expect(await headerFor("https://dev.azure.com/ferron-org/test-project/_git/repo-a")).toBe("Bearer tok-default");
    expect(await headerFor("https://dev.azure.com/ferron-org/test-project/_git/repo-b")).toBe("Bearer tok-default");
    expect(az.asked).toEqual(["default"]); // once per organisation
    // another address (a local bare repository, another host): git signs in its own way
    expect(await headerFor(join(tmp(), "bare.git"))).toBeUndefined();
    expect(await headerFor("https://example.com/a/b.git")).toBeUndefined();
    // no sign-in at all: no header, git's credential helper as before
    ctx.exec = (() => { throw new Error("no"); }) as never;
    ctx.tokenCache = join(tmp(), "tok.json");
    expect(await cloneSignIn(ctx)("https://dev.azure.com/other-org/p/_git/r")).toBeUndefined();
  });

  it("the token dpek holds for an organisation is the one of the sign-in remembered for it", () => {
    const home = tmp();
    const cacheFile = join(home, "tok.json");
    const tenantFile = join(home, "ado-tenants.json");
    const soon = 1_000_000;
    writeFileSync(cacheFile, JSON.stringify({ token: "default", expiresAt: soon + 3_600_000 }));
    writeFileSync(join(home, `tok-${SUB_B}.json`), JSON.stringify({ token: "of-b", expiresAt: soon + 3_600_000 }));
    writeFileSync(tenantFile, `\uFEFF${JSON.stringify({ "ferron-org": { tenant: B, subscription: SUB_B } })}`); // a file saved by PowerShell has a BOM
    expect(cachedBearer({}, "Ferron-Org", soon, cacheFile, tenantFile)).toBe("Bearer of-b");
    expect(cachedBearer({}, "other-org", soon, cacheFile, tenantFile)).toBe("Bearer default");
    expect(cachedBearer({}, undefined, soon, cacheFile, tenantFile)).toBe("Bearer default");
    // about to end: nothing, the caller signs in its own way
    expect(cachedBearer({}, "ferron-org", soon + 3_590_000, cacheFile, tenantFile)).toBeUndefined();
  });
});

describe("dpek doctor asks the organisation whether it accepts the sign-in", () => {
  const doctor = async (args: string[], routes: Parameters<typeof fakeFetch>[0], o: { withB?: boolean; fails?: string[] } = {}) => {
    const { dir } = makeRepo();
    const f = fakeFetch(routes);
    const { ctx, lines } = ctxFor(dir, f.fn);
    const h = tmp("dpek-home-");
    ctx.env = { HOME: h, USERPROFILE: h, DPEK_HOME: join(h, ".dpek"), DPEK_CONFIG_HOME: join(h, "config"), AZURE_CONFIG_DIR: azProfile({ withB: o.withB }), DPEK_OPENCODE_VERSION: "" };
    ctx.tokenCache = join(h, "tok.json");
    const az = fakeAz(o.fails);
    ctx.exec = az.exec as never;
    await main(["doctor", "--json", ...args], ctx);
    const auth = (JSON.parse(lines.join("")) as { checks: { name: string; status: string; detail: string; fix?: string }[] }).checks.find((c) => c.name === "auth")!;
    return { auth, calls: f.calls, asked: az.asked };
  };

  it("OK names who the organisation sees, also when az's sign-in of another tenant was needed", async () => {
    const r = await doctor([], [orgOfB()]);
    expect(r.auth).toEqual({ name: "auth", status: "OK", detail: "Azure CLI token (az login); ferron-org accepts it (Dev B)" });
    expect(r.calls.every((c) => /\/ferron-org\/_apis\/connectionData\?/.test(c.url))).toBe(true);
  });
  it("FIX with the tenant and the command when az has no sign-in the organisation accepts", async () => {
    const r = await doctor([], [orgOfB()], { withB: false, fails: [B] });
    expect(r.auth.status).toBe("FIX");
    expect(r.auth.detail).toBe("ferron-org refuses the sign-in (Azure CLI token (az login))");
    expect(r.auth.fix).toBe(`organisation 'ferron-org' belongs to tenant ${B} and az is signed in to another one: run 'az login --tenant ${B} --allow-no-subscriptions' or set DPEK_ADO_PAT`);
  });
  it("no verdict when the organisation cannot be reached", async () => {
    const down = await doctor([], [{ match: /connectionData/, respond: () => { throw new Error("getaddrinfo ENOTFOUND dev.azure.com"); } }]);
    expect(down.auth).toEqual({ name: "auth", status: "OK", detail: "Azure CLI token (az login); not checked with ferron-org (cannot reach dev.azure.com (getaddrinfo ENOTFOUND dev.azure.com): no network, VPN or proxy? Nothing was changed)" });
  });
  it("--offline asks the organisation nothing", async () => {
    const off = await doctor(["--offline"], [orgOfB()]);
    expect(off.auth).toEqual({ name: "auth", status: "OK", detail: "Azure CLI token (az login)" });
    expect(off.calls).toEqual([]);
  });
});

describe("dpek status with a sign-in the organisation refuses", () => {
  it("the next step is the sign-in for the organisation's tenant, not a plain az login", async () => {
    const { dir } = makeRepo();
    sh(dir, ["checkout", "-b", "feature/7-csv"]);
    const { ctx, lines } = ctxFor(dir, fakeFetch([orgOfB()]).fn);
    const h = tmp("dpek-home-");
    mkdirSync(join(h, ".dpek"), { recursive: true });
    ctx.env = { DPEK_HOME: join(h, ".dpek"), DPEK_CONFIG_HOME: join(h, "config"), AZURE_CONFIG_DIR: azProfile({ withB: false }), DPEK_OPENCODE_VERSION: "" };
    ctx.tokenCache = join(h, "tok.json");
    ctx.exec = fakeAz([B]).exec as never;
    expect(await main(["status", "--json"], ctx)).toBe(0);
    const s = JSON.parse(lines.join("")) as { signedIn: boolean; next: string; warnings: string[] };
    expect(s.signedIn).toBe(false);
    expect(s.warnings).toHaveLength(1); // reads that were refused side by side: said once
    expect(s.warnings[0]).toContain(`belongs to tenant ${B}`);
    expect(s.next).toBe(`sign in to Azure DevOps (az login --tenant ${B} --allow-no-subscriptions, or set DPEK_ADO_PAT), then run dpek status again`);
  });
});

describe("Azure DevOps does not answer or cannot be reached (live: a dead VPN route waited without a word; offline said 'unexpected error: fetch failed')", () => {
  const pat = async () => "Basic x";
  const failing = (make: () => Error) => {
    let n = 0;
    const fn = (async () => {
      n++;
      throw make();
    }) as unknown as typeof fetch;
    return { fn, count: () => n };
  };
  const timeout = () => Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
  const offline = () => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("getaddrinfo ENOTFOUND dev.azure.com"), { code: "ENOTFOUND" }) });

  it("every request has a time limit", async () => {
    let signal: AbortSignal | undefined;
    const fn = (async (_u: unknown, init: RequestInit) => {
      signal = init.signal ?? undefined;
      return new Response("{}", { headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    await new AdoClient(remote, pat, fn).get("git/repositories");
    expect(signal).toBeInstanceOf(AbortSignal);
  });
  it("a read without an answer is tried once more, then one line that names the cause and that nothing changed", async () => {
    const f = failing(timeout);
    await expect(new AdoClient(remote, pat, f.fn).get("git/repositories")).rejects.toThrow("dev.azure.com did not answer within 30 s (GET git/repositories): network, VPN or proxy? Nothing was changed");
    expect(f.count()).toBe(2);
  });
  it("a write without an answer is not sent twice, and says that its result is not known", async () => {
    const f = failing(timeout);
    await expect(new AdoClient(remote, pat, f.fn).post("git/repositories/test-repo/pullrequests", { title: "x" })).rejects.toThrow("did not answer within 120 s (POST git/repositories/test-repo/pullrequests): network, VPN or proxy? It is not known whether the change was made: check before running this again");
    expect(f.count()).toBe(1);
  });
  it("offline is one line with the reason of the network, not 'fetch failed'", async () => {
    const e = await new AdoClient(remote, pat, failing(offline).fn).get("git/repositories").then(() => "", (x: Error) => x);
    expect((e as Error).message).toBe("cannot reach dev.azure.com (ENOTFOUND): no network, VPN or proxy? Nothing was changed");
    expect((e as Error).constructor.name).toBe("DpekError"); // printed as 'dpek: ...', not as 'unexpected error'
  });
  it("an HTML error page is its title, and a page with status 200 is not a JSON parser message", async () => {
    const html = "<!DOCTYPE html><html><head><title>502 Bad Gateway</title></head><body><h1>502</h1><p>xxxxxxxx</p></body></html>";
    const page = fakeFetch([{ method: "POST", match: /./, respond: () => ({ status: 502, text: html }) }]);
    await expect(new AdoClient(remote, pat, page.fn).post("wit/workitems", {})).rejects.toThrow(/failed \(502\): 502 Bad Gateway$/);
    const cut = fakeFetch([{ match: /./, respond: () => ({ text: '{"value":[{"id":1' }) }]);
    await expect(new AdoClient(remote, pat, cut.fn).get("git/repositories")).rejects.toThrow('Azure DevOps answered GET git/repositories with something that is not JSON (200): {"value":[{"id":1');
  });

  it("reads refused side by side ask az for one new token, not one each; a new token that is refused is not asked a third time", async () => {
    const az = fakeAz();
    const f = fakeFetch([{ match: /./, respond: () => ({ status: 401, body: {} }) }]);
    const c = new AdoClient(remote, makeAuth({ env: { AZURE_CONFIG_DIR: azProfile() }, exec: az.exec, cacheFile: join(tmp(), "tok.json") }), f.fn);
    const all = await Promise.all(Array.from({ length: 15 }, () => c.get("git/repositories").then(() => "ok", (e: Error) => e.message)));
    expect(new Set(all)).toEqual(new Set(["not signed in to Azure DevOps: run 'az login' or set DPEK_ADO_PAT"]));
    expect(az.asked).toEqual(["default", "default"]); // was 16 times
    await expect(c.get("git/repositories")).rejects.toThrow(/not signed in/);
    expect(az.asked).toHaveLength(2);
  });

  it("az names the sign-in command itself (another scope, MFA): that command is the advice", async () => {
    const exec = (cmd: string) => {
      if (cmd === "az") throw new Error('ERROR: AADSTS50076: multi-factor authentication is required.\nRun the command below to authenticate interactively:\naz logout\naz login --tenant "contoso.example" --scope "499b84ac-1321-427f-aa17-267ca6975798/.default"\n');
      throw new Error("no git credential");
    };
    await expect(makeAuth({ env: {}, exec, cacheFile: join(tmp(), "tok.json") })()).rejects.toThrow(`not signed in to Azure DevOps: az asks for a new sign-in: run 'az login --tenant "contoso.example" --scope "499b84ac-1321-427f-aa17-267ca6975798/.default"' or set DPEK_ADO_PAT`);
  });
});

describe("dpek status when Azure DevOps cannot be reached", () => {
  it("says so once, calls the pull request unknown and does not advise to create one", async () => {
    const { dir } = makeRepo();
    sh(dir, ["checkout", "-b", "feature/7-csv"]);
    let n = 0;
    const down = (async () => {
      n++;
      throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
    }) as unknown as typeof fetch;
    const { ctx, lines } = ctxFor(dir, down);
    expect(await main(["status"], ctx)).toBe(0);
    const out = lines.join("\n");
    expect(out).toContain("PR: unknown (Azure DevOps was not reached)");
    expect(out).toContain("Next step: Azure DevOps could not be reached: check the network or VPN, then run dpek status again");
    expect(out.match(/cannot reach dev\.azure\.com \(ENOTFOUND\)/g)).toHaveLength(1);
    expect(out).not.toContain("create the PR");
    expect(n).toBe(2); // the story and the pull request side by side; nothing after that
    const j = ctxFor(dir, down);
    await main(["status", "--json"], j.ctx);
    expect(JSON.parse(j.lines.join(""))).toMatchObject({ signedIn: true, reachable: false, pr: null });
  });
});
