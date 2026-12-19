import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { guardTfPipeline } from "../src/lib/tfGuard.js";
import { isInfraPipelineYaml, isTerraformRepo, pipelineRisk, terraformSteps } from "../src/lib/tfRepo.js";
import { agentOf, setTrace } from "../src/lib/trace.js";
import { COPILOT_ASK } from "../src/commands/skills.js";
import { ctxFor, fakeFetch, makeRepo, write, type Route } from "./helpers.js";
import { sh } from "./world.js";

const INFRA_CD = readFileSync(join(__dirname, "fixtures", "tf", "infra-cd.yml"), "utf8");

/** opencode sets this in the shell of its agent: dpek then runs as "an agent" (lib/trace.ts agentOf). */
const AGENT = { OPENCODE: "1" };

async function run(dir: string, routes: Route[], argv: string[], env: Record<string, string> = {}) {
  const f = fakeFetch(routes);
  const { ctx, lines, errs } = ctxFor(dir, f.fn);
  Object.assign(ctx.env, env);
  const code = await main(argv, ctx);
  return { code, out: lines.join("\n"), err: errs.join("\n"), calls: f.calls };
}

function tfRepo(): string {
  const { dir } = makeRepo();
  write(dir, "infra/main.tf", 'resource "azurerm_resource_group" "rg" {\n  name     = "rg"\n  location = "westeurope"\n}\n');
  write(dir, "pipelines/infra-cd.yml", INFRA_CD);
  return dir;
}

const PR = (id: number, extra: object = {}) => ({ pullRequestId: id, status: "active", title: "infra", sourceRefName: "refs/heads/feature/7-infra", targetRefName: "refs/heads/main", lastMergeSourceCommit: { commitId: "bbb" }, createdBy: { id: "u1" }, ...extra });

describe("in a Terraform repository an agent never completes or auto-completes a PR: merging is applying", () => {
  it("pr complete and pr complete --auto: refused for an agent before any call, with the command for the user", async () => {
    const dir = tfRepo();
    expect(isTerraformRepo(dir)).toBe(true);
    for (const auto of [[], ["--auto"]]) {
      const r = await run(dir, [], ["pr", "complete", "--pr", "7", ...auto], AGENT);
      expect(r.code).toBe(1);
      expect(r.err).toContain(`PR !7 niet ${auto.length ? "op auto-complete gezet" : "afgerond"}: dit is een Terraform-repository en mergen is toepassen`);
      expect(r.err).toContain("Alleen een mens rondt hier een PR af, ook niet met auto-complete.");
      expect(r.err).toContain(`dpek pr complete --pr 7${auto.length ? " --auto" : ""}`);
      expect(r.calls).toEqual([]);
    }
  });

  it("a person at a terminal completes it; an agent in a repository without Terraform too", async () => {
    const routes = () => {
      const s = { patched: 0 };
      const r: Route[] = [
        { method: "PATCH", match: /pullrequests\/7\?/, respond: () => (s.patched++, { body: PR(7, { status: "completed" }) }) },
        { match: /pullrequests\/7\?/, respond: () => ({ body: PR(7, s.patched ? { status: "completed" } : {}) }) },
      ];
      return { r, s };
    };
    const p = routes();
    const person = await run(tfRepo(), p.r, ["pr", "complete", "--pr", "7", "--keep-branch"]);
    expect(person.err).toBe("");
    expect(p.s.patched).toBe(1);
    const { dir: plain } = makeRepo();
    const a = routes();
    const agent = await run(plain, a.r, ["pr", "complete", "--pr", "7", "--keep-branch"], AGENT);
    expect(agent.err).toBe("");
    expect(a.s.patched).toBe(1);
  });
});

describe("a pipeline with an apply step: an agent starts it only after the user's yes, and never with parameters", () => {
  const routes = (): { routes: Route[]; posts: () => number } => {
    let n = 0;
    return {
      posts: () => n,
      routes: [
        { match: /build\/definitions\?/, respond: () => ({ body: { value: [{ id: 9, name: "infra-cd" }] } }) },
        { match: /build\/definitions\/9\?/, respond: () => ({ body: { id: 9, name: "infra-cd", process: { yamlFilename: "/pipelines/infra-cd.yml" } } }) },
        { method: "POST", match: /build\/builds\?/, respond: () => (n++, { body: { id: 101 } }) },
        { match: /build\/builds\/55\?/, respond: () => ({ body: { id: 55, definition: { id: 9, name: "infra-cd" }, sourceBranch: "refs/heads/main" } }) },
      ],
    };
  };

  it("pipeline run: refused without --allow-apply (names the stage), queued with it; a person is never stopped", async () => {
    const dir = tfRepo();
    const a = routes();
    const no = await run(dir, a.routes, ["pipeline", "run", "--name", "infra-cd", "--branch", "feature/7-infra"], AGENT);
    expect(no.code).toBe(1);
    expect(no.err).toContain("infra-cd niet gestart: deze pipeline heeft een apply- of destroy-stap (pipelines/infra-cd.yml (stage Apply)). Een agent start hem alleen na een expliciete ja van de gebruiker, elke keer opnieuw: vraag het, en voeg na die ja --allow-apply toe aan precies dit commando.");
    expect(a.posts()).toBe(0);
    const yes = await run(dir, a.routes, ["pipeline", "run", "--name", "infra-cd", "--branch", "feature/7-infra", "--allow-apply"], AGENT);
    expect(yes.err).toBe("");
    expect(yes.out).toBe("queued infra-cd on feature/7-infra: run 101");
    expect(a.posts()).toBe(1);
    const person = await run(dir, a.routes, ["pipeline", "run", "--name", "infra-cd", "--branch", "feature/7-infra"]);
    expect(person.err).toBe("");
    expect(a.posts()).toBe(2);
  });

  it("parameters to a Terraform pipeline: refused for an agent, also with --allow-apply", async () => {
    const dir = tfRepo();
    write(dir, "params.yml", "action: destroy\n");
    const a = routes();
    const r = await run(dir, a.routes, ["pipeline", "run", "--name", "infra-cd", "--branch", "feature/7-infra", "--params-file", join(dir, "params.yml"), "--allow-apply"], AGENT);
    expect(r.code).toBe(1);
    expect(r.err).toContain("infra-cd niet gestart: een agent geeft nooit parameters, variabelen of over te slane stages mee aan een Terraform-pipeline (zoals action: destroy).");
    expect(a.posts()).toBe(0);
  });

  it("pipeline retry of a Terraform apply pipeline: the same yes first", async () => {
    const dir = tfRepo();
    const a = routes();
    const r = await run(dir, a.routes, ["pipeline", "retry", "--run", "55"], AGENT);
    expect(r.code).toBe(1);
    expect(r.err).toContain("infra-cd niet opnieuw geprobeerd: deze pipeline heeft een apply- of destroy-stap");
    expect(r.calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  it("a YAML that cannot be read in a Terraform repository counts as one that can apply; a pipeline without Terraform is free", async () => {
    const dir = tfRepo();
    const client = { get: async () => ({ process: { yamlFilename: "/elsewhere/cd.yml" } }) } as never;
    setTrace({ agent: "opencode" });
    try {
      await expect(guardTfPipeline(undefined, client, dir, { id: 3, name: "cd" }, { what: "gestart" })).rejects.toThrow("cd niet gestart: deze pipeline kan een apply- of destroy-stap hebben (/elsewhere/cd.yml (niet te lezen in deze clone; dit is een Terraform-repository))");
      const { dir: plain } = makeRepo();
      write(plain, "ci.yml", "steps:\n  - script: pytest\n");
      const ci = { get: async () => ({ process: { yamlFilename: "ci.yml" } }) } as never;
      await expect(guardTfPipeline(undefined, ci, plain, { id: 4, name: "ci" }, { what: "gestart", params: true })).resolves.toBeUndefined();
    } finally {
      setTrace({});
    }
  });
});

describe("pipeline YAML: Terraform steps and the review's HOOG RISICO", () => {
  it("finds TerraformTask and script steps with their stage, environment and service connection", () => {
    const steps = terraformSteps("pipelines/infra-cd.yml", INFRA_CD);
    expect(steps.map((s) => [s.stage, s.command, s.environment ?? "", s.serviceConnection ?? ""])).toEqual([
      ["Plan", "init", "", "sc-data-dev"],
      ["Plan", "plan", "", "sc-data-dev"],
      ["Apply", "apply", "data-dev", "sc-data-dev"],
    ]);
    const script = terraformSteps("x.yml", "stages:\n  - stage: Destroy\n    jobs:\n      - job: d\n        steps:\n          - script: |\n              terraform init\n              terraform apply -destroy -auto-approve\n");
    expect(script.map((s) => [s.stage, s.command, s.autoApprove])).toEqual([
      ["Destroy", "init", false],
      ["Destroy", "destroy", true],
    ]);
  });

  it("names what a change does to the guards around apply: environment removed, -auto-approve, another service connection, a destroy step", () => {
    const after = INFRA_CD.replace("        environment: data-dev\n", "")
      .replace(/sc-data-dev\n$/, "sc-data-prd\n")
      .concat("  - stage: Cleanup\n    jobs:\n      - job: c\n        steps:\n          - script: terraform destroy -auto-approve\n");
    expect(pipelineRisk(INFRA_CD, after)).toEqual(["environment: weggehaald (daar hangt de goedkeuring aan)", "-auto-approve toegevoegd (apply zonder te vragen)", "andere service connection: sc-data-prd", "destroy-stap toegevoegd"]);
    expect(pipelineRisk(INFRA_CD, INFRA_CD)).toEqual([]);
    expect(isInfraPipelineYaml("pipelines/infra-cd.yml", INFRA_CD, after, false)).toBe(true);
    expect(isInfraPipelineYaml("pipelines/ci.yml", "steps:\n  - script: pytest\n", "steps:\n  - script: pytest -q\n", false)).toBe(false);
    expect(isInfraPipelineYaml("pipelines/ci.yml", "steps:\n  - script: pytest\n", "steps:\n  - script: pytest -q\n", true)).toBe(true);
    expect(isInfraPipelineYaml("infra/main.tf", "", "", true)).toBe(false);
  });

  it("dpek review show puts a pipeline YAML change of an infra repository first, as HOOG RISICO", async () => {
    const dir = tfRepo();
    const after = INFRA_CD.replace("        environment: data-dev\n", "");
    const routes: Route[] = [
      { match: /pullrequests\/8\?/, respond: () => ({ body: PR(8) }) },
      { match: /pullrequests\/8\/iterations\?/, respond: () => ({ body: { value: [{ id: 1, sourceRefCommit: { commitId: "new" }, commonRefCommit: { commitId: "old" } }] } }) },
      { match: /pullrequests\/8\/iterations\/1\/changes/, respond: () => ({ body: { changeEntries: [{ changeType: "edit", item: { path: "/pipelines/infra-cd.yml" } }] } }) },
      { match: /items\?.*versionDescriptor\.version=old/, respond: () => ({ text: INFRA_CD }) },
      { match: /items\?.*versionDescriptor\.version=new/, respond: () => ({ text: after }) },
      { match: /pullrequests\/8\/threads/, respond: () => ({ body: { value: [] } }) },
    ];
    const r = await run(dir, routes, ["review", "show", "--pr", "8"]);
    expect(r.err).toBe("");
    expect(r.out).toContain("HOOG RISICO: pipeline-YAML van een infra-repo gewijzigd; een mens beoordeelt dit, altijd (minstens een major finding):\n- /pipelines/infra-cd.yml: environment: weggehaald (daar hangt de goedkeuring aan)");
    expect(r.out.indexOf("HOOG RISICO")).toBeLessThan(r.out.indexOf("Changes: 1 file(s)"));
  });
});

describe("review fixes: a pipeline whose Terraform cannot be read here is never 'not Terraform'", () => {
  const INFRA_URL = "https://dev.azure.com/ferron-org/test-project/_git/infra";
  const OWN_URL = "https://dev.azure.com/ferron-org/test-project/_git/test-repo";
  const client = (yamlFilename: string, repository?: object) => ({ get: async () => ({ process: { yamlFilename }, ...(repository ? { repository } : {}) }) }) as never;
  const ctxOf = (dir: string) => ctxFor(dir, fakeFetch([]).fn).ctx;
  const agent = async (f: () => Promise<unknown>) => {
    setTrace({ agent: "opencode" });
    try {
      return await f();
    } finally {
      setTrace({});
    }
  };

  it("a Terraform repository whose stages come from a template in another repository: no parameters, and only with --allow-apply", async () => {
    for (const yaml of [
      "parameters:\n  - name: action\n    default: plan\nstages:\n  - template: terraform/stages.yml@templates\n    parameters:\n      action: ${{ parameters.action }}\n",
      "resources:\n  repositories:\n    - repository: templates\n      type: git\n      name: platform/pipeline-templates\nextends:\n  template: terraform/deploy.yml@templates\n",
    ]) {
      const dir = tfRepo();
      write(dir, "pipelines/infra-cd.yml", yaml);
      const c = client("/pipelines/infra-cd.yml", { name: "test-repo", url: OWN_URL });
      await agent(async () => {
        await expect(guardTfPipeline(ctxOf(dir), c, dir, { id: 9, name: "infra-cd" }, { what: "gestart", params: true, allowApply: true })).rejects.toThrow("infra-cd niet gestart: een agent geeft nooit parameters");
        await expect(guardTfPipeline(ctxOf(dir), c, dir, { id: 9, name: "infra-cd" }, { what: "gestart" })).rejects.toThrow(
          "infra-cd niet gestart: deze pipeline kan een apply- of destroy-stap hebben (pipelines/infra-cd.yml; niet gelezen: template terraform/",
        );
        await expect(guardTfPipeline(ctxOf(dir), c, dir, { id: 9, name: "infra-cd" }, { what: "gestart", allowApply: true })).resolves.toBeUndefined();
      });
    }
  });

  it("an apply in a script file or two local template levels deep is found", async () => {
    const dir = tfRepo();
    write(dir, "pipelines/infra-cd.yml", "stages:\n  - template: stages/all.yml\n  - stage: Deploy\n    jobs:\n      - job: d\n        steps:\n          - task: AzureCLI@2\n            inputs:\n              azureSubscription: sc-data-prd\n              scriptType: bash\n              scriptLocation: scriptPath\n              scriptPath: scripts/apply.sh\n");
    write(dir, "pipelines/stages/all.yml", "stages:\n  - template: plan.yml\n");
    write(dir, "pipelines/stages/plan.yml", "stages:\n  - stage: Plan\n    jobs:\n      - job: p\n        steps:\n          - script: terraform plan -out=tfplan\n");
    write(dir, "scripts/apply.sh", "#!/bin/bash\nterraform init\nterraform apply -auto-approve tfplan\n");
    const c = client("/pipelines/infra-cd.yml", { name: "test-repo", url: OWN_URL });
    await agent(() => expect(guardTfPipeline(ctxOf(dir), c, dir, { id: 9, name: "infra-cd" }, { what: "gestart" })).rejects.toThrow("infra-cd niet gestart: deze pipeline heeft een apply- of destroy-stap (pipelines/infra-cd.yml (stage (scriptbestand)))"));
    // the plan stage two levels deep is read: without the script, the pipeline is fully read and has no apply
    write(dir, "pipelines/infra-cd.yml", "stages:\n  - template: stages/all.yml\n");
    await agent(() => expect(guardTfPipeline(ctxOf(dir), c, dir, { id: 9, name: "infra-cd" }, { what: "gestart" })).resolves.toBeUndefined());
  });

  it("the pipeline of another repository: read from its own clone, never from this one; no clone means it can apply", async () => {
    // an agent in a repository without Terraform starts the infra repository's pipeline, whose YAML has the same name as one here
    const { dir } = makeRepo();
    write(dir, "azure-pipelines.yml", "steps:\n  - script: pytest\n");
    const c = client("/azure-pipelines.yml", { name: "infra", url: INFRA_URL });
    await agent(async () => {
      await expect(guardTfPipeline(ctxOf(dir), c, dir, { id: 12, name: "infra-cd" }, { what: "gestart", params: true, allowApply: true })).rejects.toThrow("een agent geeft nooit parameters");
      await expect(guardTfPipeline(ctxOf(dir), c, dir, { id: 12, name: "infra-cd" }, { what: "gestart" })).rejects.toThrow("de pipeline hoort bij repository infra; daarvan is geen clone op deze pc");
      // no folder at all (a run link from anywhere, --project): the same
      await expect(guardTfPipeline(undefined, c, undefined, { id: 12, name: "infra-cd" }, { what: "opnieuw geprobeerd" })).rejects.toThrow("infra-cd niet opnieuw geprobeerd: deze pipeline kan een apply- of destroy-stap hebben");
      await expect(guardTfPipeline(undefined, client("/x.yml"), undefined, { id: 12 }, { what: "opnieuw geprobeerd" })).rejects.toThrow("kan een apply- of destroy-stap hebben");
    });
    // with a clone of the infra repository next to this one, its own YAML is read
    const infra = join(dir, "..", "infra");
    mkdirSync(infra);
    sh(infra, ["init", "-b", "main"]);
    sh(infra, ["config", "remote.origin.url", INFRA_URL]);
    write(infra, "infra/main.tf", "");
    write(infra, "azure-pipelines.yml", INFRA_CD);
    await agent(() => expect(guardTfPipeline(ctxOf(dir), c, dir, { id: 12, name: "infra-cd" }, { what: "gestart" })).rejects.toThrow("deze pipeline heeft een apply- of destroy-stap (azure-pipelines.yml (stage Apply))"));
    // and this repository's own pipeline without Terraform stays free
    await agent(() => expect(guardTfPipeline(ctxOf(dir), client("/azure-pipelines.yml", { name: "test-repo", url: OWN_URL }), dir, { id: 3, name: "ci" }, { what: "gestart", params: true })).resolves.toBeUndefined());
  });
});

describe("review fix: a client without a marker of its own (VS Code Copilot agent mode)", () => {
  it("DPEK_AGENT marks the command as an agent's: pr complete is refused in a Terraform repository; empty or 0 is a person", async () => {
    expect(agentOf({ DPEK_AGENT: "copilot" })).toBe("copilot");
    expect(agentOf({ DPEK_AGENT: "0" })).toBeUndefined();
    expect(agentOf({ DPEK_AGENT: "", TERM_PROGRAM: "vscode" })).toBeUndefined();
    const r = await run(tfRepo(), [], ["pr", "complete", "--pr", "7", "--auto"], { DPEK_AGENT: "copilot" });
    expect(r.code).toBe(1);
    expect(r.err).toContain("PR !7 niet op auto-complete gezet");
    expect(r.calls).toEqual([]);
  });

  it("the Copilot autoApprove rules dpek prints ask the person for a PR completion, a pipeline start, --allow-apply and terraform", () => {
    const rules = [...COPILOT_ASK.matchAll(/"\/(.+?)\/": false/g)].map((m) => new RegExp(m[1]));
    const asks = (c: string) => rules.some((r) => r.test(c));
    for (const c of ["dpek pr complete --pr 412 --auto", "dpek pipeline run --name infra-cd", "dpek pipeline retry --run 55", "dpek pipeline run-again --run 55", "dpek pipeline rerun", "dpek story run 12 --allow-apply", "terraform apply", "C:/tools/terraform.exe plan", "tofu plan"]) expect(asks(c), c).toBe(true);
    for (const c of ["dpek tf plan --pr 412", "dpek pr create", "dpek pipeline logs --run 55", "dpek commit --type fix --subject x"]) expect(asks(c), c).toBe(false);
  });
});
