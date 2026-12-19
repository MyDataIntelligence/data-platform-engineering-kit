import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { explainRow, formatSection, parsePlan, readPlanLog, safeRows, terraformLesson, totalsOf, typeOf, UNKNOWN_VALUE, type ParsedPlan } from "../src/lib/tfPlan.js";

const fixture = (name: string) => readFileSync(join(__dirname, "fixtures", "tf", name), "utf8");
const parsed = (text: string): ParsedPlan => {
  const p = readPlanLog(text);
  if (!p || !p.ok) throw new Error(`no plan: ${JSON.stringify(p)}`);
  return p;
};

/** Strings in the fixtures that must never come out: secrets, output values, a tag value, the raw Terraform lines. */
const NEVER = ["synthetic-client-secret-0001", "eyJhbGciOiJSUzI1NiJ9", "c3ludGhldGljLWFjY291bnQta2V5LXZhbHVl", "plain-output-value-must-not-leak", "data-team@example.invalid", "storage_connection_string", "(known after apply)", "-> null", "Refreshing state", "ARM_CLIENT_SECRET"];

describe("tf plan reader: Terraform's human plan text from a pipeline log", () => {
  it("create, replace and delete: addresses, actions, reasons, attribute names and allow-listed values only", () => {
    const p = parsed(fixture("plan-dev.log"));
    expect(p.format).toBe("text");
    expect(p.terraform).toEqual({ add: 3, change: 0, destroy: 2 });
    expect(totalsOf(p.changes)).toEqual({ add: 3, change: 0, destroy: 2 });
    expect(p.changes.map((c) => [c.address, c.action, c.order])).toEqual([
      ['azuread_group_member.eng["sp-fabric-dev"]', "delete", undefined],
      ["azurerm_resource_group.landing", "create", undefined],
      ["azurerm_role_assignment.fabric_contrib", "replace", "delete-first"],
      ["azurerm_storage_container.raw", "create", undefined],
    ]);
    const ra = p.changes[2];
    expect(ra.forces).toEqual(["principal_id"]);
    expect(ra.values).toMatchObject({ principal_id: UNKNOWN_VALUE, role_definition_name: "Contributor", scope: "/subscriptions/00000000-0000-0000-0000-00000000aaaa/resourceGroups/rg-data-dev" });
    // a value off the allow-list never: storage_account_name, the tags, the id
    expect(p.changes[3].values).toEqual({ name: "raw" });
    expect(p.changes[1].values).toEqual({ location: "westeurope", name: "rg-landing-dev" });
    expect(p.changes[1].attributes).toContain("tags");
  });

  it("the summary: Dutch totals, Terraform's own line, LET OP first (deletes and replaces, then identity), the rest as numbers", () => {
    const lines = formatSection(parsed(fixture("plan-dev.log")));
    expect(lines).toEqual([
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
    ]);
    const all = JSON.stringify(safeRows(parsed(fixture("plan-dev.log")))) + lines.join("\n");
    for (const s of NEVER) expect(all, s).not.toContain(s);
  });

  it("the eight identity types: each in plain words under LET OP, a replaced group names the lines that hang on it, tags-only stays in Rest", () => {
    const p = parsed(fixture("plan-identity.log"));
    expect(p.terraform).toEqual({ add: 7, change: 3, destroy: 5 });
    const text = formatSection(p).join("\n");
    expect(text).toContain("Nieuw 4 · Aangepast 3 · Vervangen 3 · Verwijderd 2 · Gelezen 1");
    // order: what disappears or is replaced first, then identity and access
    const at = (s: string) => text.indexOf(s);
    expect(at("azuread_group.engineers")).toBeLessThan(at("azuread_application.etl"));
    expect(at("fabric_workspace_role_assignment.viewer")).toBeLessThan(at("azuread_application_password.deploy"));
    expect(text).toContain('De groep wordt vervangen (nieuw object-id): leden en rollen via de groep vallen even weg. Reden: display_name wijzigt. Deze 2 regel(s) hangen er waarschijnlijk aan: azuread_group_member.eng["alice"], azuread_group_member.eng["bob"].');
    expect(text).toContain("Eerst uit de groep, dan er weer in: toegang valt even weg. Reden: group_object_id wijzigt (nieuwe waarde nog niet bekend).");
    expect(text).toContain("Krijgt toegang via de groep.");
    expect(text).toContain("De app-registratie wijzigt (display_name).");
    expect(text).toContain("De service principal verdwijnt: alles wat ermee inlogt stopt, rollen op zijn id werken niet meer.");
    expect(text).toContain("Nieuw geheim. Waar staat het na apply? (de waarde toont dpek nooit)");
    expect(text).toContain("De key vault wijzigt (network_acls): kijk of toegang of netwerk verandert.");
    expect(text).toContain("Key vault of toegang tot een key vault erbij.");
    expect(text).toContain("Krijgt een rol (Storage Blob Data Reader) op /subscriptions/00000000-0000-0000-0000-00000000aaaa/resourceGroups/rg-data-dev.");
    expect(text).toContain("+/- azurerm_role_assignment.writer");
    expect(text).toContain("Eerst nieuw, dan weg: de apply kan mislukken op een dubbele toewijzing. Reden: role_definition_name wijzigt.");
    expect(text).toContain("Verliest een rol in de Fabric-workspace (Viewer).");
    expect(text).toContain("Rest: 1 aangepast (storage account); 1 gelezen (client config)");
    // a sensitive value is never shown, never "veilig"
    expect(text).not.toMatch(/sensitive|veilig/i);
    expect(JSON.stringify(p)).not.toContain("(sensitive value)");
  });

  it("a delete or replace of an unknown type gets the general rule, neutral words", () => {
    const p = parsed(`Terraform will perform the following actions:

  # azurerm_storage_account.old will be destroyed
  - resource "azurerm_storage_account" "old" {
      - name = "stold" -> null
    }

  # azurerm_linux_web_app.api must be replaced
-/+ resource "azurerm_linux_web_app" "api" {
      ~ location = "westeurope" -> "northeurope" # forces replacement
    }

Plan: 1 to add, 0 to change, 2 to destroy.
`);
    const text = formatSection(p).join("\n");
    expect(text).toContain(" -  azurerm_storage_account.old  verwijderd\n    Verdwijnt. Wat ervan afhangt, werkt daarna niet meer.");
    expect(text).toContain("Eerst weg, dan opnieuw gemaakt: het is even weg en krijgt een nieuw id. Reden: location wijzigt.");
  });

  it("update of tags only and a moved resource: Rest; any other update: LET OP with the attribute names", () => {
    const p = parsed(`Terraform will perform the following actions:

  # azurerm_resource_group.a will be updated in-place
  ~ resource "azurerm_resource_group" "a" {
        id   = "/subscriptions/x/resourceGroups/a"
        name = "a"
      ~ tags = {
          ~ "env" = "dev" -> "development"
        }
    }

  # azurerm_storage_account.b will be updated in-place
  ~ resource "azurerm_storage_account" "b" {
      ~ min_tls_version = "TLS1_0" -> "TLS1_2"
        name            = "stb"
    }

  # azurerm_storage_container.old has moved to azurerm_storage_container.new
    resource "azurerm_storage_container" "new" {
        name = "new"
    }

Plan: 0 to add, 2 to change, 0 to destroy.
`);
    const text = formatSection(p).join("\n");
    expect(text).toContain(" ~  azurerm_storage_account.b  aangepast\n    Aangepast: min_tls_version.");
    expect(text).toContain("Rest: 1 aangepast (resource group); 1 verplaatst (storage container)");
  });

  it("No changes: a summary that says so", () => {
    const p = parsed("Refreshing...\n\nNo changes. Your infrastructure matches the configuration.\n");
    expect(p.noChanges).toBe(true);
    expect(formatSection(p).join("\n")).toContain("Geen wijzigingen: de infrastructuur komt overeen met de code.");
  });

  it("an unknown action or a count that differs from Terraform's own line: no summary, only the reason (never a log line)", () => {
    const unknown = parsePlan(`Terraform will perform the following actions:\n\n  # azurerm_x.y will be teleported\n  ~ resource "azurerm_x" "y" {\n    }\n\nPlan: 0 to add, 1 to change, 0 to destroy.\n`);
    expect(unknown).toEqual({ ok: false, reason: "een actie in het plan die dpek niet kent; geen samenvatting (lees het plan in de pipeline zelf)" });
    const mismatch = parsePlan(`Terraform will perform the following actions:\n\n  # azurerm_x.y will be created\n  + resource "azurerm_x" "y" {\n      + name = "secret-name-x"\n    }\n\nPlan: 2 to add, 0 to change, 0 to destroy.\n`);
    expect(mismatch?.ok).toBe(false);
    expect((mismatch as { reason: string }).reason).toBe("de telling van dpek (1 erbij, 0 gewijzigd, 0 weg) klopt niet met de eigen regel van Terraform; geen samenvatting");
    expect(JSON.stringify(mismatch)).not.toContain("secret-name-x");
    // no plan in the log at all
    expect(parsePlan("Initializing the backend...\nTerraform has been successfully initialized!\n")).toBeUndefined();
  });

  it("plan -json (one object per line): address, action and reason; the summary is Terraform's change_summary", () => {
    const lines = [
      { "@level": "info", "@message": "Terraform 1.9.8", type: "version" },
      { "@level": "info", type: "resource_drift", change: { resource: { addr: "azurerm_resource_group.a", resource_type: "azurerm_resource_group" }, action: "update" } },
      { "@level": "info", type: "planned_change", change: { resource: { addr: "azurerm_role_assignment.x", resource_type: "azurerm_role_assignment" }, action: "replace", reason: "replace_because_cannot_update" } },
      { "@level": "info", type: "planned_change", change: { resource: { addr: "azuread_group.g", resource_type: "azuread_group" }, action: "delete", reason: "delete_because_no_resource_config" } },
      { "@level": "info", type: "planned_change", change: { resource: { addr: "azurerm_storage_container.c", resource_type: "azurerm_storage_container" }, action: "create" } },
      { "@level": "info", type: "change_summary", changes: { add: 2, change: 0, remove: 2, operation: "plan" } },
      { "@level": "info", type: "outputs", outputs: { secret_out: { sensitive: false, value: "output-value-from-json" } } },
    ].map((o) => `2026-12-18T09:00:00.0000000Z ${JSON.stringify(o)}`);
    const p = parsed(lines.join("\n"));
    expect(p.format).toBe("json-stream");
    expect(p.drift).toBe(1);
    expect(p.changes.map((c) => [c.address, c.action, c.reason])).toEqual([
      ["azurerm_role_assignment.x", "replace", "een wijziging die niet ter plekke kan (forces replacement)"],
      ["azuread_group.g", "delete", "staat niet meer in de code"],
      ["azurerm_storage_container.c", "create", undefined],
    ]);
    const text = formatSection(p).join("\n");
    expect(text).toContain("Terraform zelf: Plan: 2 to add, 0 to change, 2 to destroy.");
    expect(text).toContain("Buiten Terraform gewijzigd (drift): 1 object(en)");
    expect(text).not.toContain("output-value-from-json");
  });

  it("show -json: only resource_changes and resource_drift are read; variables, prior state, sensitive and output values never", () => {
    const doc = {
      format_version: "1.2",
      variables: { client_secret: { value: "VARIABLE-SECRET-VALUE" } },
      prior_state: { values: { root_module: { resources: [{ values: { primary_access_key: "STATE-KEY-VALUE" } }] } } },
      planned_values: { root_module: { resources: [{ values: { password: "PLANNED-PASSWORD" } }] } },
      resource_changes: [
        {
          address: "azurerm_role_assignment.x",
          type: "azurerm_role_assignment",
          action_reason: "replace_because_cannot_update",
          change: { actions: ["delete", "create"], before: { principal_id: "p-old", scope: "/subscriptions/s", role_definition_name: "Reader", description: "old" }, after: { principal_id: null, scope: "/subscriptions/s", role_definition_name: "Reader", description: "old" }, after_unknown: { principal_id: true }, replace_paths: [["principal_id"]] },
        },
        { address: "azuread_application_password.p", type: "azuread_application_password", change: { actions: ["create"], before: null, after: { display_name: "deploy", value: "SENSITIVE-SECRET" }, after_unknown: {}, after_sensitive: { value: true } } },
        { address: "azurerm_resource_group.rg", type: "azurerm_resource_group", change: { actions: ["no-op"], before: { name: "rg" }, after: { name: "rg" } } },
      ],
      resource_drift: [{ address: "azurerm_x.y" }],
      output_changes: { conn: { after: "OUTPUT-CONNECTION-STRING" } },
      configuration: { provider_config: { azurerm: { expressions: { client_secret: { constant_value: "CONFIG-SECRET" } } } } },
    };
    const p = parsed(`some step output\n${JSON.stringify(doc)}\n`);
    expect(p.format).toBe("json-show");
    expect(p.drift).toBe(1);
    expect(p.changes.map((c) => [c.address, c.action, c.order])).toEqual([
      ["azurerm_role_assignment.x", "replace", "delete-first"],
      ["azuread_application_password.p", "create", undefined],
    ]);
    expect(p.changes[0].forces).toEqual(["principal_id"]);
    expect(p.changes[0].attributes).toEqual(["principal_id"]);
    expect(p.changes[0].values).toEqual({ principal_id: UNKNOWN_VALUE, scope: "/subscriptions/s", role_definition_name: "Reader" });
    expect(p.changes[1].values).toEqual({ display_name: "deploy" });
    const all = JSON.stringify(p) + formatSection(p).join("\n");
    for (const s of ["VARIABLE-SECRET-VALUE", "STATE-KEY-VALUE", "PLANNED-PASSWORD", "SENSITIVE-SECRET", "OUTPUT-CONNECTION-STRING", "CONFIG-SECRET"]) expect(all, s).not.toContain(s);
  });

  it("an allow-listed value that redact() or the plain-value check refuses is not shown", () => {
    const p = parsed(`Terraform will perform the following actions:

  # azurerm_x.y will be created
  + resource "azurerm_x" "y" {
      + name     = "token=abcdefghijklmnop"
      + location = "west europe; drop"
      + sku      = "Standard_LRS"
    }

Plan: 1 to add, 0 to change, 0 to destroy.
`);
    expect(p.changes[0].values).toEqual({ sku: "Standard_LRS" });
  });

  it("typeOf: modules, data sources and keys", () => {
    expect(typeOf('module.net.azurerm_subnet.this["a.b"]')).toBe("azurerm_subnet");
    expect(typeOf("data.azurerm_client_config.current")).toBe("azurerm_client_config");
    expect(typeOf("module.a.module.b.azuread_group.g")).toBe("azuread_group");
  });

  it("tf explain: the symbol, why, the consequence and one question for the review", () => {
    const rows = safeRows(parsed(fixture("plan-dev.log")));
    expect(explainRow(rows.find((r) => r.address === "azurerm_role_assignment.fabric_contrib")!)).toBe(
      [
        "azurerm_role_assignment.fabric_contrib",
        "-/+ = eerst weg, dan opnieuw gemaakt.",
        "Waarom: principal_id wijzigt (nieuwe waarde nog niet bekend); zo'n attribuut kan niet ter plekke veranderen.",
        "Gevolg: Eerst weg, dan nieuw: toegang valt even weg. Reden: principal_id wijzigt (nieuwe waarde nog niet bekend).",
        "Waarden (alleen een korte lijst): name = nog niet bekend, principal_id = nog niet bekend, principal_type = nog niet bekend, role_definition_name = Contributor, scope = /subscriptions/00000000-0000-0000-0000-00000000aaaa/resourceGroups/rg-data-dev",
        "Vraag voor de review: Wie merkt het als dit 10 minuten weg is?",
      ].join("\n"),
    );
  });

  it("/leer and /check: a Terraform change gets the plan command, the fixed order and, for identity, the fixed questions", () => {
    expect(terraformLesson(["src/app.py"], "", 42)).toBeUndefined();
    const id = terraformLesson(["infra/groups.tf"], 'resource "azuread_group_member" "x" {', 42)!;
    expect(id.plan).toBe("dpek tf plan --pr 42");
    expect(id.order[0]).toMatch(/^1\. wat verdwijnt of wordt vervangen/);
    expect(id.order[1]).toMatch(/^2\. toegang en identiteit/);
    expect(id.identity).toBe(true);
    expect(id.checkQuestions).toEqual(["Wie krijgt toegang (een groep, geen persoon)?", "Waartoe: is dit de kleinste scope?", "Welke rol, en is het de kleinste die werkt?", "Wie verliest toegang, al is het een minuut?", "Komt er een nieuw geheim, en waar staat het na apply?", "Welke omgeving (dev, acc, prd)?"]);
    expect(terraformLesson(["infra/storage.tf"], 'resource "azurerm_storage_account" "x" {')!.identity).toBe(false);
  });
});

describe("/leer and /check on a Terraform change: the facts carry the plan command, the order and the identity questions", () => {
  it("learn change and learn check --json name dpek tf plan and, for an identity change, the fixed questions", async () => {
    const { main } = await import("../src/router.js");
    const { ctxFor, fakeFetch, makeRepo, sh, write } = await import("./helpers.js");
    const { dir } = makeRepo();
    sh(dir, ["config", "user.name", "Test"]);
    sh(dir, ["config", "user.email", "test@example.invalid"]);
    write(dir, "infra/main.tf", 'resource "azurerm_resource_group" "rg" {}\n');
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "base"]);
    sh(dir, ["switch", "-c", "feature/43-groups"]);
    write(dir, "infra/groups.tf", 'resource "azuread_group_member" "eng" {\n  group_object_id  = azuread_group.eng.object_id\n  member_object_id = var.sp\n}\n');
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "lid erbij"]);
    const go = async (args: string[]) => {
      const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
      expect(await main(args, ctx)).toBe(0);
      return JSON.parse(lines.join("\n"));
    };
    const change = await go(["learn", "change", "--range", "main..HEAD", "--json"]);
    expect(change.terraform).toMatchObject({ plan: "dpek tf plan --pr <id> (zodra er een PR met een build is)", identity: true });
    const check = await go(["learn", "check", "--range", "main..HEAD", "--json"]);
    expect(check.terraform.checkQuestions).toContain("Wie verliest toegang, al is het een minuut?");
    expect(check.terraform.order).toHaveLength(3);
  });
});

describe("review fixes: no plan is hidden, no access change is called 'none'", () => {
  const plan = (body: string[], totals: string) => ["Terraform will perform the following actions:", "", ...body, "", totals];
  const PLAN1 = plan(['  # azurerm_resource_group.a will be created', '  + resource "azurerm_resource_group" "a" {', '      + name = "rg-a"', "    }"], "Plan: 1 to add, 0 to change, 0 to destroy.");
  const PLAN2 = plan(
    ['  # azuread_group.admins will be destroyed', '  - resource "azuread_group" "admins" {', '      - display_name = "admins" -> null', "    }", "", '  # azurerm_role_assignment.owner will be destroyed', '  - resource "azurerm_role_assignment" "owner" {', '      - role_definition_name = "Owner" -> null', "    }"],
    "Plan: 0 to add, 0 to change, 2 to destroy.",
  );

  it("two different plans in one step log (terragrunt run-all, a loop): no summary, the reason; never only the first", () => {
    const p = readPlanLog([...PLAN1, "", "Running in infra/identity", ...PLAN2].join("\n"));
    expect(p).toEqual({ ok: false, reason: "deze stap bevat 2 verschillende plannen (bijvoorbeeld terragrunt run-all of een lus over mappen of omgevingen); dpek vat er geen samen, om er geen te missen: lees ze in de pipeline zelf" });
    // a second plan with no changes is a different plan too
    expect(readPlanLog([...PLAN1, "", "No changes. Your infrastructure matches the configuration."].join("\n"))).toMatchObject({ ok: false });
    // two plan -json runs in one step
    const stream = (add: number) => [`{"@level":"info","type":"planned_change","change":{"resource":{"addr":"azurerm_resource_group.x${add}","resource_type":"azurerm_resource_group"},"action":"create"}}`, `{"@level":"info","type":"change_summary","changes":{"add":1,"change":0,"remove":0,"operation":"plan"}}`];
    expect(readPlanLog([...stream(1), ...stream(2)].join("\n"))).toMatchObject({ ok: false, reason: expect.stringContaining("2 verschillende plannen") });
  });

  it("the same plan printed twice (plan -out, then show) is one plan", () => {
    const p = parsed([...PLAN2, "", "[command]terraform show tfplan", ...PLAN2].join("\n"));
    expect(p.changes.map((c) => [c.address, c.action])).toEqual([
      ["azuread_group.admins", "delete"],
      ["azurerm_role_assignment.owner", "delete"],
    ]);
  });

  it("a federated credential, a delegated permission grant and the like go under LET OP, never 'geen wijziging aan toegang'", () => {
    const body = [
      ["azuread_service_principal_delegated_permission_grant", "graph"],
      ["azurerm_federated_identity_credential", "ado"],
      ["azuread_application_api_access", "graph"],
      ["azurerm_role_definition", "platform"],
      ["azurerm_user_assigned_identity", "pipeline"],
      ["azurerm_key_vault_secret", "sp"],
    ].flatMap(([t, n]) => [`  # ${t}.${n} will be created`, `  + resource "${t}" "${n}" {`, `      + name = "${n}"`, "    }", ""]);
    const lines = formatSection(parsed(plan(body, "Plan: 6 to add, 0 to change, 0 to destroy.").join("\n")));
    const text = lines.join("\n");
    expect(text).toContain("LET OP\n");
    expect(text).not.toContain("geen wijziging aan toegang");
    expect(text).not.toContain("Rest:");
    expect(text).toContain(" +  azuread_service_principal_delegated_permission_grant.graph  nieuw\n    Nieuw: dit raakt toegang of een manier om in te loggen (service principal delegated permission grant). Het staat niet in de vaste tabel van dpek: lees na wat het toestaat, aan wie, en waarop.");
    expect(text).toContain("azurerm_federated_identity_credential.ado");
    const row = safeRows(parsed(plan(body, "Plan: 6 to add, 0 to change, 0 to destroy.").join("\n")))[1];
    expect(explainRow(row)).toContain("Vraag voor de review: Wat staat dit toe, aan wie, en op welke scope? Is dat de kleinste die werkt?");
    // only ordinary resources: the line says what dpek knows, not that access does not change
    const plain = formatSection(parsed(PLAN1.join("\n"))).join("\n");
    expect(plain).toContain("LET OP: niets weg, niets vervangen, en geen type dat dpek kent als toegang of identiteit (een type dat dpek niet kent, kan nog steeds toegang geven).");
  });
});
