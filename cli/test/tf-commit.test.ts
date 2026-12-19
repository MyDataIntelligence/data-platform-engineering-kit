import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { isAutoTfvars, isTerraformArtifact, looksLikeSecretFile } from "../src/lib/commitLeftOut.js";
import { ctxFor, fakeFetch, makeRepo, sh, write } from "./helpers.js";

function setup() {
  const { dir } = makeRepo();
  sh(dir, ["config", "user.name", "Test"]);
  sh(dir, ["config", "user.email", "test@example.invalid"]);
  write(dir, "infra/main.tf", 'resource "azurerm_resource_group" "rg" {}\n');
  write(dir, "infra/envs/dev.tfvars", 'location = "westeurope"\n');
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-m", "chore: base"]);
  sh(dir, ["checkout", "-b", "feature/90-infra"]);
  return dir;
}

const committed = (dir: string) => sh(dir, ["show", "--name-only", "--format=", "HEAD"]).split("\n").filter(Boolean).sort();
const commit = async (dir: string, ...more: string[]) => {
  const { ctx, lines, errs } = ctxFor(dir, fakeFetch([]).fn);
  const code = await main(["commit", "--type", "fix", "--subject", "infra aangepast", ...more], ctx);
  return { code, out: lines.join("\n"), err: errs.join("\n") };
};

describe("dpek commit never commits Terraform state, plan files, .terraform/ or crash.log", () => {
  it("names: state and its backups, a saved plan, the provider folder, crash.log; the lock file and tracked env files are work", () => {
    for (const f of ["terraform.tfstate", "infra/terraform.tfstate.backup", "infra/.terraform/terraform.tfstate", "plan.tfplan", "infra/.terraform/providers/registry.terraform.io/hashicorp/azurerm/4.14.0/linux_amd64/terraform-provider-azurerm", "crash.log", "infra/crash.log", "dev.tfstate.1734512345.backup"]) expect(isTerraformArtifact(f), f).toBe(true);
    for (const f of ["infra/.terraform.lock.hcl", "infra/main.tf", "infra/envs/dev.tfvars", "docs/tfstate.md", "logs/crash.txt"]) expect(isTerraformArtifact(f), f).toBe(false);
    for (const f of ["terraform.tfvars", "infra/terraform.tfvars.json", "infra/prod.auto.tfvars", "x.auto.tfvars.json"]) {
      expect(isAutoTfvars(f), f).toBe(true);
      expect(looksLikeSecretFile(f), f).toBe(true);
    }
    expect(isAutoTfvars("infra/envs/dev.tfvars")).toBe(false);
  });

  it("new state, plan, .terraform/, crash.log and an untracked terraform.tfvars / *.auto.tfvars are left out; the work is committed", async () => {
    const dir = setup();
    write(dir, "infra/main.tf", 'resource "azurerm_resource_group" "rg" {\n  name = "rg"\n}\n');
    write(dir, "infra/terraform.tfstate", '{"version":4,"resources":[{"instances":[{"attributes":{"primary_access_key":"synthetic"}}]}]}\n');
    write(dir, "infra/terraform.tfstate.backup", "{}\n");
    write(dir, "infra/plan.tfplan", "binary\n");
    write(dir, "infra/crash.log", "panic\n");
    write(dir, "infra/.terraform/providers/azurerm/terraform-provider-azurerm", "binary\n");
    write(dir, "infra/terraform.tfvars", 'client_secret = "synthetic"\n');
    write(dir, "infra/dev.auto.tfvars", 'admin_password = "synthetic"\n');
    write(dir, "infra/.terraform.lock.hcl", 'provider "registry.terraform.io/hashicorp/azurerm" {\n  version = "4.14.0"\n}\n');
    const r = await commit(dir);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(committed(dir)).toEqual(["infra/.terraform.lock.hcl", "infra/main.tf"]);
    expect(r.out).toContain("left out of this commit: ");
    for (const f of ["infra/terraform.tfstate", "infra/terraform.tfstate.backup", "infra/plan.tfplan", "infra/crash.log", "infra/terraform.tfvars", "infra/dev.auto.tfvars"]) expect(r.out, f).toContain(f);
    // the provider folder is never staged at all; the left-out files are ignored in this clone from now on
    expect(r.out).not.toContain(".terraform/providers");
    expect(sh(dir, ["status", "--porcelain"]).trim()).toBe("?? infra/.terraform/");
  });

  it("state staged on purpose, a tracked state file, or --skip-hooks left-out: the commit stops, no skip for it", async () => {
    const forced = setup();
    write(forced, "infra/terraform.tfstate", "{}\n");
    write(forced, "infra/main.tf", "# changed\n");
    // with left-out kept (--skip-hooks left-out) a new state file still stops the commit
    const kept = await commit(forced, "--skip-hooks", "left-out");
    expect(kept.code).toBe(1);
    expect(kept.err).toContain("dpek: not committed: infra/terraform.tfstate is Terraform state");
    sh(forced, ["reset", "-q"]);
    // the first commit leaves it out (and ignores it here); git add -f afterwards is on purpose, and still stops
    const first = await commit(forced);
    expect(first.code).toBe(0);
    expect(committed(forced)).toEqual(["infra/main.tf"]);
    sh(forced, ["add", "-f", "infra/terraform.tfstate"]);
    const a = await commit(forced);
    expect(a.code).toBe(1);
    expect(a.err).toContain("dpek: not committed: infra/terraform.tfstate is Terraform state, a plan file, .terraform/ or crash.log: these hold secrets in plain text and never go into git (no skip for this). Take it out: git rm --cached -- infra/terraform.tfstate (the file stays on disk)");
    const keep = await commit(forced, "--skip-hooks", "left-out");
    expect(keep.code).toBe(1);
    expect(keep.err).toContain("never go into git (no skip for this)");
    const noAdd = await commit(forced, "--no-add");
    expect(noAdd.code).toBe(1);
    expect(noAdd.err).toContain("is Terraform state");

    // a state file the team once committed: a change to it stops too; deleting it from git is fine
    const tracked = setup();
    write(tracked, "infra/old.tfstate", "{}\n");
    sh(tracked, ["add", "-f", "infra/old.tfstate"]);
    sh(tracked, ["commit", "-m", "chore: oops"]);
    write(tracked, "infra/old.tfstate", '{"serial":2}\n');
    const changed = await commit(tracked);
    expect(changed.code).toBe(1);
    expect(changed.err).toContain("infra/old.tfstate is Terraform state");
    sh(tracked, ["reset", "-q"]);
    sh(tracked, ["rm", "-q", "--cached", "infra/old.tfstate"]);
    const removed = await commit(tracked, "--no-add");
    expect(removed.err).toBe("");
    expect(removed.code).toBe(0);
  });

  it("a tracked terraform.tfvars commits as ever (the team keeps it there on purpose)", async () => {
    const dir = setup();
    write(dir, "infra/terraform.tfvars", 'location = "westeurope"\n');
    sh(dir, ["add", "-f", "infra/terraform.tfvars"]);
    sh(dir, ["commit", "-m", "chore: tfvars"]);
    write(dir, "infra/terraform.tfvars", 'location = "northeurope"\n');
    const r = await commit(dir);
    expect(r.code).toBe(0);
    expect(committed(dir)).toEqual(["infra/terraform.tfvars"]);
  });
});

describe("review fix: a saved plan has no fixed name", () => {
  it("tfplan, plan.out and dev.plan next to *.tf, and any zip holding tfplan/tfstate, count as a plan file; plan.md and a plain plan.out elsewhere do not", () => {
    const dir = setup();
    // a zip as `terraform plan -out` writes it: a local file header, then the entry name tfplan
    const zip = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(26), Buffer.from("tfplan"), Buffer.from("synthetic")]);
    write(dir, "infra/plan.out", "x");
    write(dir, "infra/dev.plan", "x");
    write(dir, "infra/plan.md", "# plan\n");
    write(dir, "notes/plan.out", "x");
    write(dir, "out/anything.bin", "");
    writeFileSync(join(dir, "out/anything.bin"), zip);
    for (const f of ["infra/tfplan", "tfplan", "tfplan.out"]) expect(isTerraformArtifact(f), f).toBe(true);
    for (const f of ["infra/plan.out", "infra/dev.plan", "out/anything.bin"]) expect(isTerraformArtifact(f, dir), f).toBe(true);
    for (const f of ["infra/plan.md", "notes/plan.out", "infra/main.tf"]) expect(isTerraformArtifact(f, dir), f).toBe(false);
  });

  it("terraform plan -out=tfplan in infra/: left out of a commit; staged with git add -f: the commit stops", async () => {
    const dir = setup();
    write(dir, "infra/main.tf", 'resource "azurerm_resource_group" "rg" {\n  name = "rg2"\n}\n');
    writeFileSync(join(dir, "infra/tfplan"), Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(26), Buffer.from("tfplan")]));
    write(dir, "infra/plan.out", "x");
    const r = await commit(dir);
    expect(r.code).toBe(0);
    expect(committed(dir)).toEqual(["infra/main.tf"]);
    expect(r.out).toContain("infra/tfplan");
    expect(r.out).toContain("infra/plan.out");
    sh(dir, ["add", "-f", "infra/plan.out"]);
    const forced = await commit(dir);
    expect(forced.code).toBe(1);
    expect(forced.err).toContain("not committed: infra/plan.out is Terraform state, a plan file");
  });
});
