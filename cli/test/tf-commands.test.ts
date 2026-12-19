import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { dpekDir } from "../src/lib/dpekDir.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, sh, write, type Route } from "./helpers.js";

const fixture = (name: string) => readFileSync(join(__dirname, "fixtures", "tf", name), "utf8");
const INFRA_CD = fixture("infra-cd.yml");

/** Strings of the fixture logs that must never reach the output, the JSON or the kept summary. */
const NEVER = ["synthetic-client-secret-0001", "eyJhbGciOiJSUzI1NiJ9", "c3ludGhldGljLWFjY291bnQta2V5LXZhbHVl", "plain-output-value-must-not-leak", "data-team@example.invalid", "(known after apply)", "Refreshing state", "##[section]"];

const NO_CHANGES_LOG = "2026-12-18T09:05:00.0000000Z Terraform : plan\n2026-12-18T09:05:01.0000000Z \n2026-12-18T09:05:01.0000000Z No changes. Your infrastructure matches the configuration.\n";

function planRoutes(o: { head: string; buildSha: string; logs?: Record<number, string>; timeline?: object; builds?: object[] }): Route[] {
  const build = { id: 70, buildNumber: "20261218.3", status: "completed", result: "succeeded", sourceBranch: "refs/pull/412/merge", reason: "pullRequest", definition: { id: 9, name: "infra-ci" }, triggerInfo: { "pr.sourceSha": o.buildSha } };
  const timeline = o.timeline ?? {
    records: [
      { id: "s1", type: "Stage", name: "Plan dev", order: 1 },
      { id: "j1", parentId: "s1", type: "Job", name: "plan", order: 1 },
      { id: "t0", parentId: "j1", type: "Task", name: "Checkout", state: "completed", result: "succeeded", order: 1, log: { id: 1 } },
      { id: "t1", parentId: "j1", type: "Task", name: "Terraform : init", state: "completed", result: "succeeded", order: 2, log: { id: 4 } },
      { id: "t2", parentId: "j1", type: "Task", name: "Terraform : plan", state: "completed", result: "succeeded", order: 3, log: { id: 5 } },
      { id: "s2", type: "Stage", name: "Plan prd", order: 2 },
      { id: "j2", parentId: "s2", type: "Job", name: "plan", order: 1 },
      { id: "t3", parentId: "j2", type: "Task", name: "Terraform : plan", state: "completed", result: "succeeded", order: 1, log: { id: 6 } },
    ],
  };
  const logs = o.logs ?? { 1: "checkout\n", 4: "Initializing the backend...\nTerraform has been successfully initialized!\n", 5: fixture("plan-dev.log"), 6: NO_CHANGES_LOG };
  return [
    { match: /pullrequests\/412\?/, respond: () => ({ body: { pullRequestId: 412, status: "active", sourceRefName: "refs/heads/feature/412-infra", targetRefName: "refs/heads/main", lastMergeSourceCommit: { commitId: o.head } } }) },
    { match: /build\/builds\?.*branchName=refs%2Fpull%2F412%2Fmerge/, respond: () => ({ body: { value: o.builds ?? [build] } }) },
    { match: /build\/builds\/70\/timeline/, respond: () => ({ body: timeline }) },
    { match: /build\/builds\/70\/logs\/(\d+)/, respond: (c) => ({ text: logs[Number(/logs\/(\d+)/.exec(c.url)![1]) as keyof typeof logs] ?? "" }) },
  ];
}

async function run(dir: string, routes: Route[], argv: string[], env: Record<string, string> = {}) {
  const f = fakeFetch(routes);
  const { ctx, lines, errs } = ctxFor(dir, f.fn);
  Object.assign(ctx.env, env);
  const code = await main(argv, ctx);
  return { code, out: lines.join("\n"), err: errs.join("\n"), calls: f.calls };
}

const HEAD = "d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3";

describe("dpek tf plan --pr: the plan of the PR build, safe and in Dutch", () => {
  it("two environments, one section each: LET OP first, Terraform's own line, no secret, no raw log line; tf explain reads the kept summary", async () => {
    const { dir } = makeRepo();
    const r = await run(dir, planRoutes({ head: HEAD, buildSha: HEAD }), ["tf", "plan", "--pr", "412"]);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toBe(
      [
        "Plan uit de PR-build (run 20261218.3, 2 plannen)",
        "Gepland door: de pipeline (zijn service connection), niet door jou",
        "Build is van dezelfde commit als de PR: ja",
        "",
        "== Plan dev (stap Terraform : plan) ==",
        "Nieuw 2 · Aangepast 0 · Vervangen 1 · Verwijderd 1",
        "Terraform zelf: Plan: 3 to add, 0 to change, 2 to destroy.",
        "",
        "LET OP",
        ' -  azuread_group_member.eng["sp-fabric-dev"]  verwijderd',
        "    Dit lid verliest toegang via de groep.",
        "-/+ azurerm_role_assignment.fabric_contrib     vervangen",
        "    Eerst weg, dan nieuw: toegang valt even weg. Reden: principal_id wijzigt (nieuwe waarde nog niet bekend).",
        "",
        "Rest: 2 nieuw (resource group, storage container)",
        "",
        "== Plan prd (stap Terraform : plan) ==",
        "Nieuw 0 · Aangepast 0 · Vervangen 0 · Verwijderd 0",
        "Terraform zelf: Plan: 0 to add, 0 to change, 0 to destroy.",
        "",
        "Geen wijzigingen: de infrastructuur komt overeen met de code.",
        "",
        "Na merge plant de pipeline opnieuw; het kan dan anders zijn.",
        "Waarden alleen voor naam, locatie, sku, rol, scope, object-id en type; geheimen nooit. Toepassen gebeurt alleen in de pipeline, na goedkeuring.",
        "Eén regel uitgelegd: dpek tf explain <adres>",
      ].join("\n"),
    );
    // only reads: no write to Azure DevOps
    expect(r.calls.filter((c) => c.method !== "GET")).toEqual([]);
    // the step that is no plan step by name (Checkout) is not read at all
    expect(r.calls.some((c) => /logs\/1\b/.test(c.url))).toBe(false);
    const kept = readFileSync(dpekDir(dir, "tf", "last-plan.json"), "utf8");
    const json = await run(dir, planRoutes({ head: HEAD, buildSha: HEAD }), ["tf", "plan", "--pr", "412", "--json"]);
    for (const s of NEVER) {
      expect(r.out, s).not.toContain(s);
      expect(kept, s).not.toContain(s);
      expect(json.out, s).not.toContain(s);
    }
    expect(JSON.parse(json.out)).toMatchObject({ pr: 412, run: 70, sameCommit: "ja", sections: [{ env: "Plan dev", ok: true, terraformLine: "Plan: 3 to add, 0 to change, 2 to destroy." }, { env: "Plan prd", ok: true }] });

    const ex = await run(dir, [], ["tf", "explain", "fabric_contrib"]);
    expect(ex.code).toBe(0);
    expect(ex.out).toContain("[Plan dev] azurerm_role_assignment.fabric_contrib\n-/+ = eerst weg, dan opnieuw gemaakt.");
    expect(ex.out).toContain("Vraag voor de review: Wie merkt het als dit 10 minuten weg is?");
    const list = await run(dir, [], ["tf", "explain"]);
    expect(list.out).toContain('-/+ azurerm_role_assignment.fabric_contrib  [Plan dev]');
    const none = await run(dir, [], ["tf", "explain", "azurerm_nope.x"]);
    expect(none.code).toBe(1);
    expect(none.err).toContain("'azurerm_nope.x' staat niet in het laatst gelezen plan (PR !412)");
  });

  it("a build of another commit than the PR's head: VEROUDERD, no summary at all", async () => {
    const { dir } = makeRepo();
    const r = await run(dir, planRoutes({ head: HEAD, buildSha: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678" }), ["tf", "plan", "--pr", "412"]);
    expect(r.code).toBe(0);
    expect(r.out).toBe("Plan uit de PR-build is VEROUDERD: build is van commit a1b2c3d,\nde PR staat op d4e5f6a. Wacht op de nieuwe build en vraag het dan opnieuw: dpek tf plan --pr 412");
    expect(r.out).not.toContain("LET OP");
    expect(existsSync(dpekDir(dir, "tf", "last-plan.json"))).toBe(false);
  });

  it("a plan dpek cannot read: that section says why, never the log; no plan step: what to ask the team", async () => {
    const { dir } = makeRepo();
    const odd = "Terraform will perform the following actions:\n\n  # azurerm_x.y will be teleported\n  ~ resource \"azurerm_x\" \"y\" {\n      ~ name = \"leaky-value-123\"\n    }\n\nPlan: 0 to add, 1 to change, 0 to destroy.\n";
    const r = await run(dir, planRoutes({ head: HEAD, buildSha: HEAD, logs: { 4: "", 5: odd, 6: NO_CHANGES_LOG } }), ["tf", "plan", "--pr", "412"]);
    expect(r.out).toContain("== Plan dev (stap Terraform : plan) ==\nGeen samenvatting: een actie in het plan die dpek niet kent; geen samenvatting (lees het plan in de pipeline zelf). Lees dit plan in de pipeline zelf.");
    expect(r.out).not.toContain("leaky-value-123");
    expect(r.out).not.toContain("teleported");
    const none = await run(dir, planRoutes({ head: HEAD, buildSha: HEAD, logs: { 4: "init\n", 5: "nothing\n", 6: "nothing\n" } }), ["tf", "plan", "--pr", "412"]);
    expect(none.out).toBe("Geen plan-stap gevonden in de PR-build (run 70). Vraag je team om een plan-stap in de PR-build; zonder die stap werkt dpek tf plan --pr niet.");
  });

  it("apply, destroy, import and state do not exist, on purpose: one fixed refusal, nothing is called", async () => {
    const { dir } = makeRepo();
    for (const argv of [["tf", "apply"], ["tf", "destroy", "-auto-approve"], ["tf", "import", "azurerm_x.y", "id"], ["tf", "state", "rm", "x"], ["tf", "output"], ["tf", "force-unlock", "123"]]) {
      const r = await run(dir, [], argv);
      expect(r.code, argv.join(" ")).toBe(1);
      expect(r.err, argv.join(" ")).toBe("dpek: Dit commando bestaat niet, bewust. Toepassen gebeurt alleen in de pipeline, na goedkeuring.");
      expect(r.calls).toEqual([]);
    }
    const local = await run(dir, [], ["tf", "plan", "--env", "dev"]);
    expect(local.err).toContain("lokaal plannen (--env) bestaat nog niet");
  });
});

/** A Terraform repository: a backend per environment, a lock file, a provider with its subscription, a pipeline that applies. */
function infraRepo(): string {
  const { dir } = makeRepo();
  write(dir, "infra/main.tf", 'terraform {\n  required_version = ">= 1.9"\n  backend "azurerm" {\n    use_azuread_auth = true\n  }\n}\n\nprovider "azurerm" {\n  features {}\n  subscription_id = "00000000-0000-0000-0000-00000000aaaa"\n}\n');
  write(dir, "infra/groups.tf", 'resource "azuread_group_member" "eng" {\n  for_each         = toset(["sp-fabric-dev"])\n  group_object_id  = azuread_group.eng.object_id\n  member_object_id = each.value\n}\n');
  write(dir, "infra/backend/dev.tfbackend", 'storage_account_name = "stdataplatformtf"\ncontainer_name       = "tfstate"\nkey                  = "dev.tfstate"\nuse_azuread_auth     = true\n');
  write(dir, "infra/backend/prd.tfbackend", 'storage_account_name = "stdataplatformtf"\ncontainer_name       = "tfstate"\nkey                  = "prd.tfstate"\nuse_azuread_auth     = true\n');
  write(dir, "infra/.terraform.lock.hcl", 'provider "registry.terraform.io/hashicorp/azurerm" {\n  version     = "4.14.0"\n  constraints = "~> 4.0"\n}\n\nprovider "registry.terraform.io/hashicorp/azuread" {\n  version = "3.0.2"\n}\n');
  write(dir, "infra/envs/dev.tfvars", 'location = "westeurope"\n');
  write(dir, "pipelines/infra-cd.yml", INFRA_CD);
  return dir;
}


describe("dpek tf where: files only, no login, no terraform", () => {
  it("the repository: folders, version, providers from the lock file, the state per environment, the environments, the pipeline", async () => {
    const dir = infraRepo();
    const r = await run(dir, [], ["tf", "where"]);
    expect(r.err).toBe("");
    const lines = r.out.split("\n");
    expect(lines[0]).toMatch(/^Repo \S+ · map infra · Terraform >= 1\.9$/);
    expect(lines).toContain("Providers: azurerm 4.x, azuread 3.x (uit de lock file)");
    expect(lines).toContain("State dev: stdataplatformtf / tfstate / dev.tfstate (Entra-login)  [infra/backend/dev.tfbackend]");
    expect(lines).toContain("State prd: stdataplatformtf / tfstate / prd.tfstate (Entra-login)  [infra/backend/prd.tfbackend]");
    expect(lines).toContain("Subscription in de bestanden: 00000000-0000-0000-0000-00000000aaaa (infra/main.tf)");
    expect(lines).toContain("Omgevingen: dev, prd");
    expect(lines).toContain("Pipeline pipelines/infra-cd.yml: apply in stage Apply");
    expect(lines.at(-1)).toBe("Alleen bestanden gelezen: geen login, geen terraform. Goedkeuringen op de omgeving zelf: niet opgezocht.");
    expect(r.calls).toEqual([]);
  });

  it("a name: where it occurs here and in the other clones on this PC, with the pipeline that applies it", async () => {
    const dir = infraRepo();
    const other = join(dirname(dir), "platform-fabric");
    mkdirSync(other, { recursive: true });
    sh(other, ["init", "-q"]);
    write(other, "workspace.tf", 'resource "fabric_workspace_role_assignment" "dev" {\n  principal_id = "sp-fabric-dev"\n  role         = "Contributor"\n}\n');
    const r = await run(dir, [], ["tf", "where", "sp-fabric-dev"]);
    expect(r.err).toBe("");
    expect(r.out).toMatch(/^'sp-fabric-dev' gevonden in 2 repo\('s\) \(alleen bestanden gelezen, geen login\)/);
    expect(r.out).toMatch(/ \S+ {2}infra\/groups\.tf:2 {2}azuread_group_member\.eng/);
    expect(r.out).toContain(" platform-fabric  workspace.tf:2  fabric_workspace_role_assignment.dev");
    expect(r.out).toMatch(/Toegepast in \S+ door: pipelines\/infra-cd\.yml \(stage Apply\), goedkeuring: niet opgezocht/);
    expect(r.calls).toEqual([]);
  });

  it("a repository without Terraform says so", async () => {
    const { dir } = makeRepo();
    const r = await run(dir, [], ["tf", "where"]);
    expect(r.out).toMatch(/geen Terraform gevonden/);
  });
});

describe("dpek tf whoami: honest about what it checks, never calls an account read-only", () => {
  const token = (oid: string) => `x.${Buffer.from(JSON.stringify({ oid })).toString("base64url")}.y`;
  function azHome(signedIn = true): string {
    const d = mkdtempSync(join(tmpdir(), "dpek-az-"));
    if (signedIn)
      writeFileSync(
        join(d, "azureProfile.json"),
        JSON.stringify({ subscriptions: [{ id: "00000000-0000-0000-0000-00000000aaaa", name: "data-dev", tenantId: "t-1", tenantDisplayName: "Bedrijf", isDefault: true, user: { name: "jij@bedrijf.example", type: "user" } }] }),
      );
    return d;
  }
  /** the permissions of the built-in roles the tests use; a role without an entry comes back without permissions */
  const PERMS: Record<string, { actions?: string[]; dataActions?: string[] }[]> = {
    Reader: [{ actions: ["*/read"] }],
    Contributor: [{ actions: ["*"] }],
    "Key Vault Secrets Officer": [{ actions: ["Microsoft.KeyVault/vaults/secrets/readMetadata/action"], dataActions: ["Microsoft.KeyVault/vaults/secrets/*"] }],
    "Platform Engineer": [{ actions: ["Microsoft.Resources/subscriptions/resourceGroups/read", "Microsoft.Resources/deployments/write"] }],
    "Storage Blob Data Reader": [{ actions: ["Microsoft.Storage/storageAccounts/blobServices/containers/read", "Microsoft.Storage/storageAccounts/blobServices/generateUserDelegationKey/action"], dataActions: ["Microsoft.Storage/storageAccounts/blobServices/containers/blobs/read"] }],
  };
  const armRoutes = (roles: { role: string; scope: string }[]): Route[] => [
    { match: /management\.azure\.com\/subscriptions\/00000000-0000-0000-0000-00000000aaaa\/providers\/Microsoft\.Authorization\/roleAssignments\?/, respond: () => ({ body: { value: roles.map((r, i) => ({ properties: { roleDefinitionId: `/providers/Microsoft.Authorization/roleDefinitions/r${i}`, scope: r.scope } })) } }) },
    {
      match: /management\.azure\.com\/providers\/Microsoft\.Authorization\/roleDefinitions\/r(\d+)\?/,
      respond: (c) => {
        const role = roles[Number(/r(\d+)\?/.exec(c.url)![1])].role;
        return { body: { properties: { roleName: role, ...(PERMS[role] ? { permissions: PERMS[role] } : {}) } } };
      },
    },
  ];

  async function whoami(dir: string, az: string, routes: Route[]) {
    const f = fakeFetch(routes);
    const { ctx, lines, errs } = ctxFor(dir, f.fn);
    ctx.env.AZURE_CONFIG_DIR = az;
    const asked: string[][] = [];
    ctx.exec = (cmd, args) => {
      asked.push([cmd, ...args]);
      if (cmd === "az" && args[0] === "account" && args[1] === "get-access-token") return JSON.stringify({ accessToken: token("oid-1"), expires_on: 4102444800 });
      throw new Error(`not in this test: ${cmd} ${args.join(" ")}`);
    };
    const code = await main(["tf", "whoami"], ctx);
    return { code, out: lines.join("\n"), err: errs.join("\n"), calls: f.calls, asked };
  }

  it("a write role found: says so, with the subscription of the repository and the list of what is not checked", async () => {
    const dir = infraRepo();
    const r = await whoami(dir, azHome(), armRoutes([{ role: "Reader", scope: "/subscriptions/00000000-0000-0000-0000-00000000aaaa" }, { role: "Contributor", scope: "/subscriptions/00000000-0000-0000-0000-00000000aaaa" }]));
    expect(r.err).toBe("");
    expect(r.out).toBe(
      [
        "Je bent ingelogd als jij@bedrijf.example, tenant Bedrijf",
        "Standaard-subscription van az: data-dev",
        "Subscription voor deze repo: data-dev (uit infra/main.tf)",
        "Schrijfrol gevonden: Contributor op data-dev",
        "Niet gecontroleerd: PIM (rollen die je kunt activeren), groepen in groepen, Entra-rollen, eigenaar van apps of groepen, Fabric, Azure DevOps.",
        "Let op: met dit account kan een commando buiten dpek echt iets wijzigen.",
      ].join("\n"),
    );
    // reads only: one token, GETs to Azure Resource Manager
    expect(r.asked).toEqual([["az", "account", "get-access-token", "--resource", "https://management.azure.com/", "--output", "json"]]);
    expect(r.calls.every((c) => c.method === "GET")).toBe(true);
    expect(r.out).not.toContain(token("oid-1"));
  });

  it("no write role found: never 'alleen lezen', the limits stay; not signed in: what works without a login", async () => {
    const dir = infraRepo();
    const r = await whoami(dir, azHome(), armRoutes([{ role: "Reader", scope: "/subscriptions/00000000-0000-0000-0000-00000000aaaa" }]));
    expect(r.out).toContain("Geen schrijfrol gevonden (niet volledig gecontroleerd; 1 roltoewijzing(en) gelezen).");
    expect(r.out).toContain("Let op: geen schrijfrol gevonden is geen garantie; wat hierboven niet gecontroleerd is, kan wel schrijven.");
    const out = await whoami(dir, azHome(false), []);
    expect(out.out).toContain("Niet ingelogd met az");
    expect(out.asked).toEqual([]);
    const denied = await whoami(dir, azHome(), []);
    expect(denied.out).toContain("Schrijfrol: niet vast te stellen, rollen op data-dev niet te lezen (HTTP 404).");
    for (const x of [r.out, out.out, denied.out]) expect(x).not.toMatch(/alleen[ -]?lezen|read[ -]?only|veilig/i);
  });

  it("a role is judged by its permissions, not its name: an Officer role and a custom role with a write are write roles; a reader with an action is not", async () => {
    const dir = infraRepo();
    const sub = "/subscriptions/00000000-0000-0000-0000-00000000aaaa";
    const r = await whoami(dir, azHome(), armRoutes([{ role: "Key Vault Secrets Officer", scope: `${sub}/resourceGroups/rg/providers/Microsoft.KeyVault/vaults/kv-prd` }, { role: "Platform Engineer", scope: sub }, { role: "Storage Blob Data Reader", scope: sub }]));
    expect(r.out).toContain("Schrijfrol gevonden: Key Vault Secrets Officer op data-dev/resourceGroups/rg/vaults/kv-prd, Platform Engineer op data-dev");
    expect(r.out).not.toContain("Storage Blob Data Reader op");
    // a definition without readable permissions: judged by its name, and the list of what is not checked says so
    const named = await whoami(dir, azHome(), armRoutes([{ role: "Managed Identity Operator", scope: sub }, { role: "Data Steward", scope: sub }]));
    expect(named.out).toContain("Schrijfrol gevonden: Managed Identity Operator op data-dev");
    expect(named.out).toContain("Niet gecontroleerd: PIM (rollen die je kunt activeren), groepen in groepen, Entra-rollen, eigenaar van apps of groepen, Fabric, Azure DevOps, de rechten van Managed Identity Operator, Data Steward (alleen op naam beoordeeld).");
  });
});

describe("review fixes: tf plan --pr never drops a plan silently", () => {
  const DEV = fixture("plan-dev.log");
  const DEL = "Terraform will perform the following actions:\n\n  # azurerm_role_assignment.owner will be destroyed\n  - resource \"azurerm_role_assignment\" \"owner\" {\n      - role_definition_name = \"Owner\" -> null\n    }\n\nPlan: 0 to add, 0 to change, 1 to destroy.\n";
  const build = (id: number, name: string, defId: number) => ({ id, buildNumber: `20261218.${id}`, status: "completed", result: "succeeded", sourceBranch: "refs/pull/412/merge", reason: "pullRequest", definition: { id: defId, name }, triggerInfo: { "pr.sourceSha": HEAD } });
  const routes = (builds: object[], timelines: Record<number, object>, logs: Record<string, string>): Route[] => [
    { match: /pullrequests\/412\?/, respond: () => ({ body: { pullRequestId: 412, status: "active", sourceRefName: "refs/heads/feature/412-infra", targetRefName: "refs/heads/main", lastMergeSourceCommit: { commitId: HEAD } } }) },
    { match: /build\/builds\?.*branchName=refs%2Fpull%2F412%2Fmerge/, respond: () => ({ body: { value: builds } }) },
    { match: /build\/builds\/\d+\/timeline/, respond: (c) => ({ body: timelines[Number(/builds\/(\d+)\/timeline/.exec(c.url)![1])] }) },
    { match: /build\/builds\/\d+\/logs\/\d+/, respond: (c) => ({ text: logs[/builds\/(\d+)\/logs\/(\d+)/.exec(c.url)!.slice(1).join("/")] ?? "" }) },
  ];
  const task = (id: string, parent: string, name: string, order: number, log?: number, extra: object = {}) => ({ id, parentId: parent, type: "Task", name, state: "completed", result: "succeeded", order, ...(log ? { log: { id: log } } : {}), ...extra });

  it("three environments with install, init, validate and fmt steps: every plan is read, also the last one", async () => {
    const recs: object[] = [];
    const logs: Record<string, string> = {};
    ["dev", "acc", "prd"].forEach((env, i) => {
      recs.push({ id: `s${i}`, type: "Stage", name: `Plan ${env}`, order: i + 1 }, { id: `j${i}`, parentId: `s${i}`, type: "Job", name: "plan", order: 1 });
      ["Install Terraform", "Terraform : init", "Terraform : validate", "Terraform : plan"].forEach((n, k) => recs.push(task(`t${i}${k}`, `j${i}`, n, k + 1, 10 * (i + 1) + k)));
      logs[`70/${10 * (i + 1) + 3}`] = env === "prd" ? DEL : NO_CHANGES_LOG;
    });
    recs.push(task("fmt", "j0", "Terraform fmt check", 9, 99));
    const { dir } = makeRepo();
    const r = await run(dir, routes([build(70, "infra-ci", 9)], { 70: { records: recs } }, logs), ["tf", "plan", "--pr", "412"]);
    expect(r.err).toBe("");
    expect(r.out).toContain("Plan uit de PR-build (run 20261218.70, 3 plannen)");
    expect(r.out).toContain("== Plan prd (stap Terraform : plan) ==\nNieuw 0 · Aangepast 0 · Vervangen 0 · Verwijderd 1");
    expect(r.out).toContain(" -  azurerm_role_assignment.owner  verwijderd");
    // install, init, validate and fmt logs are not read at all
    expect(r.calls.filter((c) => /logs\/(10|11|12|20|21|22|30|31|32|99)\b/.test(c.url))).toEqual([]);
  });

  it("a failed or skipped plan step is named under 'Niet gelezen'", async () => {
    const recs = [
      { id: "s1", type: "Stage", name: "Plan dev", order: 1 },
      { id: "j1", parentId: "s1", type: "Job", name: "plan", order: 1 },
      task("t1", "j1", "Terraform : plan", 1, 5),
      { id: "s2", type: "Stage", name: "Plan prd", order: 2 },
      { id: "j2", parentId: "s2", type: "Job", name: "plan", order: 1 },
      task("t2", "j2", "Terraform : plan", 1, 6, { result: "failed" }),
      { id: "s3", type: "Stage", name: "Plan acc", order: 3 },
      { id: "j3", parentId: "s3", type: "Job", name: "plan", order: 1 },
      task("t3", "j3", "Terraform : plan", 1, undefined, { result: "skipped", state: "completed" }),
    ];
    const { dir } = makeRepo();
    const r = await run(dir, routes([build(70, "infra-ci", 9)], { 70: { records: recs } }, { "70/5": DEV, "70/6": "Error: building AzureRM Client: please ensure you have installed Azure CLI\n" }), ["tf", "plan", "--pr", "412"]);
    expect(r.out).toContain("Niet gelezen (dit plan is dus mogelijk niet compleet):\n- Plan acc / plan: stap Terraform : plan (overgeslagen)\n- Plan prd / plan: stap Terraform : plan (mislukt, zonder plan in het log)");
    expect(r.out).not.toContain("please ensure");
  });

  it("environments planned by separate pipelines: every one is read, each section names its pipeline", async () => {
    const tl = (env: string, log: number) => ({ records: [{ id: "s", type: "Stage", name: "__default", order: 1 }, { id: "j", parentId: "s", type: "Job", name: `plan_${env}`, order: 1 }, task("t", "j", "Terraform : plan", 1, log)] });
    const { dir } = makeRepo();
    const r = await run(dir, routes([build(71, "infra-plan-dev", 21), build(72, "infra-plan-prd", 22)], { 71: tl("dev", 5), 72: tl("prd", 6) }, { "71/5": NO_CHANGES_LOG, "72/6": DEL }), ["tf", "plan", "--pr", "412"]);
    expect(r.err).toBe("");
    expect(r.out).toContain("Plan uit de PR-builds (infra-plan-dev run 20261218.71, infra-plan-prd run 20261218.72; 2 plannen)");
    expect(r.out).toContain("== infra-plan-dev: plan_dev (stap Terraform : plan) ==");
    expect(r.out).toContain("== infra-plan-prd: plan_prd (stap Terraform : plan) ==\nNieuw 0 · Aangepast 0 · Vervangen 0 · Verwijderd 1");
    expect(r.out).not.toContain("__default");
    // one of them of an older commit: VEROUDERD, nothing else
    const old = { ...build(72, "infra-plan-prd", 22), triggerInfo: { "pr.sourceSha": "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678" } };
    const s = await run(dir, routes([build(71, "infra-plan-dev", 21), old], { 71: tl("dev", 5), 72: tl("prd", 6) }, { "71/5": NO_CHANGES_LOG, "72/6": DEL }), ["tf", "plan", "--pr", "412"]);
    expect(s.out).toBe("Plan uit de PR-build is VEROUDERD: build is van commit a1b2c3d,\nde PR staat op d4e5f6a. Wacht op de nieuwe build en vraag het dan opnieuw: dpek tf plan --pr 412");
  });

  it("one stage, a job per environment with the same step name: the job tells them apart", async () => {
    const recs = [
      { id: "s", type: "Stage", name: "Plan", order: 1 },
      { id: "jd", parentId: "s", type: "Job", name: "plan_dev", order: 1 },
      task("td", "jd", "Terraform : plan", 1, 5),
      { id: "jp", parentId: "s", type: "Job", name: "plan_prd", order: 2 },
      task("tp", "jp", "Terraform : plan", 1, 6),
    ];
    const { dir } = makeRepo();
    const r = await run(dir, routes([build(70, "infra-ci", 9)], { 70: { records: recs } }, { "70/5": NO_CHANGES_LOG, "70/6": DEL }), ["tf", "plan", "--pr", "412"]);
    expect(r.out).toContain("== Plan / plan_dev (stap Terraform : plan) ==");
    expect(r.out).toContain("== Plan / plan_prd (stap Terraform : plan) ==\nNieuw 0 · Aangepast 0 · Vervangen 0 · Verwijderd 1");
    const ex = await run(dir, [], ["tf", "explain"]);
    expect(ex.out).toContain(" -  azurerm_role_assignment.owner  [Plan / plan_prd]");
  });
});
