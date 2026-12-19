import { describe, expect, it } from "vitest";
import { addedCustomLines, CAPABILITIES, cicdReport, customLines, matchNeed, scanRepo, versionBefore } from "../src/lib/fabricCicd.js";
import { commands, main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, sh, write, type Route } from "./helpers.js";
import { makeNamedRepo, newParent } from "./parity-helpers.js";

// Synthetic deploy repo: a deploy script that uses fabric_cicd and still rewrites a lakehouse id by hand.
const DEPLOY = [
  "import json, re",
  "from fabric_cicd import FabricWorkspace, publish_all_items, append_feature_flag",
  'append_feature_flag("enable_shortcut_publish")',
  'text = re.sub(r"11111111-aaaa", lakehouse_ids[env], text)',
  "# text.replace in a comment is no code",
  'ws = FabricWorkspace(workspace_id=ws_id, environment=env, repository_directory=".", token_credential=cred)',
  "publish_all_items(ws)",
  "",
].join("\n");

describe("fabric-cicd first: the map", () => {
  it("a need in the user's words finds the fabric-cicd feature, best first", () => {
    const top = matchNeed("lakehouse id vervangen per omgeving in de notebooks").map((c) => c.name).slice(0, 3);
    expect(top).toContain("notebook default lakehouse");
    expect(top).toContain("find_replace");
    expect(matchNeed("default lakehouse van nb_orders per omgeving")[0].name).toBe("notebook default lakehouse");
    // the recipe names the variable of the TARGET workspace, the one a model mixed up in a real run
    expect(matchNeed("default lakehouse")[0].how).toContain('"$items.Lakehouse.<LakehouseName>.$id"');
    expect(matchNeed("de notebookId in de pipeline activiteit per omgeving")[0].name).toBe("key_value_replace");
    expect(matchNeed("alleen gewijzigde items deployen").map((c) => c.name)).toContain("changed items only");
    expect(matchNeed("verwijder items die niet meer in de repo staan")[0].name).toBe("orphan cleanup");
    expect(matchNeed("semantic model aan de juiste connectie koppelen")[0].name).toBe("semantic_model_binding");
    expect(matchNeed("koffie zetten")).toEqual([]);
  });

  it("every capability has words, a how and a docs page", () => {
    for (const c of CAPABILITIES) {
      expect(c.words.length).toBeGreaterThan(0);
      expect(c.how.length).toBeGreaterThan(10);
      expect(c.doc).toMatch(/\/$/);
    }
  });

  it("versions compare by number; a feature newer than the pin says to raise it", () => {
    expect(versionBefore("1.4.0", "1.5.0")).toBe(true);
    expect(versionBefore("1.10.0", "1.5.0")).toBe(false);
    expect(versionBefore("1.5.0", "1.5.0")).toBe(false);
    const repo = { pin: { version: "1.4.0", spec: "fabric-cicd==1.4.0", file: "requirements.txt" }, parameterFiles: [], configFiles: [], flags: [], scripts: [], custom: [] };
    const out = cicdReport(repo, "sql endpoint fqdn van de sql database");
    expect(out).toContain("$sqlendpointfqdn");
    expect(out).toContain("needs 1.5.0, the repo pins 1.4.0: raise the pin");
    expect(out).toContain("the docs (latest) describe 1.5.0; the repo pins 1.4.0");
  });

  it("hand-made replacements in deploy code are named with what fabric-cicd has; comments are not", () => {
    const c = customLines(DEPLOY);
    expect(c.map((x) => x.line)).toEqual([4]);
    expect(c[0].instead).toContain("find_replace");
    expect(customLines('cfg = json.load(open("pipeline-content.json"))')[0].instead).toContain("key_value_replace");
  });

  it("in a change only the added lines of a file that uses fabric-cicd count", () => {
    const before = DEPLOY.split("\n").filter((l) => !l.startsWith("text = re.sub")).join("\n");
    expect(addedCustomLines("/deploy/deploy.py", before, DEPLOY)).toEqual([{ file: "deploy/deploy.py", line: 4, text: 'text = re.sub(r"11111111-aaaa", lakehouse_ids[env], text)', instead: expect.stringContaining("find_replace") }]);
    expect(addedCustomLines("/deploy/deploy.py", DEPLOY, DEPLOY)).toEqual([]);
    expect(addedCustomLines("/src/clean.py", "", "x = s.replace('a', 'b')\n")).toEqual([]);
  });
});

describe("dpek fabric cicd", () => {
  function repo() {
    const { dir } = makeRepo();
    write(dir, "requirements.txt", "azure-identity\nfabric-cicd==1.4.0\n");
    write(dir, "deploy/deploy.py", DEPLOY);
    write(dir, "workspace/parameter.yml", "find_replace:\n  - find_value: abc\n    replace_value:\n      PRD: def\nspark_pool: []\n");
    write(dir, "deploy/config.yml", "core:\n  workspace_id: abc\n  repository_directory: ../workspace\nfeatures:\n  - enable_lakehouse_unpublish\n");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "chore: deploy"]);
    return dir;
  }

  it("reads what the repository uses: pin, parameter.yml sections, config.yml, flags, scripts, hand-made code", () => {
    const r = scanRepo(repo());
    expect(r.pin).toEqual({ version: "1.4.0", spec: "fabric-cicd==1.4.0", file: "requirements.txt" });
    expect(r.parameterFiles).toEqual([{ file: "workspace/parameter.yml", sections: ["find_replace", "spark_pool"] }]);
    expect(r.configFiles).toEqual(["deploy/config.yml"]);
    expect(r.flags).toEqual(["enable_lakehouse_unpublish", "enable_shortcut_publish"]);
    expect(r.scripts).toEqual(["deploy/deploy.py"]);
    expect(r.custom.map((c) => `${c.file}:${c.line}`)).toEqual(["deploy/deploy.py:4"]);
  });

  it("--need answers with the feature and the repository's state in one call, without Fabric", async () => {
    const dir = repo();
    const { ctx, lines, errs } = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["fabric", "cicd", "--need", "lakehouse id vervangen per omgeving"], ctx, commands)).toBe(0);
    expect(errs).toEqual([]);
    const out = lines.join("\n");
    expect(out).toContain('fabric-cicd for "lakehouse id vervangen per omgeving" (use this before custom code):');
    expect(out).toContain("- find_replace: parameter.yml find_replace");
    expect(out).toContain("this repository: fabric-cicd==1.4.0 (requirements.txt); deploy scripts: deploy/deploy.py");
    expect(out).toContain("parameter.yml: workspace/parameter.yml (find_replace, spark_pool)");
    expect(out).toContain('- deploy/deploy.py:4 text = re.sub(r"11111111-aaaa", lakehouse_ids[env], text) -> parameter.yml find_replace');
    expect(out).toContain("Rule: fabric-cicd first; custom code only for what it cannot do");
    const { ctx: c2, lines: l2 } = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["fabric", "cicd", "--need", "orphans opruimen", "--json"], c2, commands)).toBe(0);
    const j = JSON.parse(l2.join("\n"));
    expect(j.matches[0].name).toBe("orphan cleanup");
    expect(j.repo.pin.version).toBe("1.4.0");
  });
});

describe("dpek review prepare names hand-made deploy code", () => {
  it("an added re.sub in a deploy script that uses fabric_cicd is one line under the diff", async () => {
    const { dir } = makeNamedRepo(newParent(), "test-repo");
    const before = DEPLOY.split("\n").filter((l) => !l.startsWith("text = re.sub")).join("\n");
    const pr = { pullRequestId: 5, title: "Deploy", description: "", status: "active", sourceRefName: "refs/heads/feature/1-deploy", targetRefName: "refs/heads/staging", createdBy: { displayName: "Dev One", id: "u1" }, lastMergeSourceCommit: { commitId: "bbb" } };
    const routes: Route[] = [
      { match: /\/pullrequests\/5\?/, respond: () => ({ body: pr }) },
      { match: /\/pullrequests\/5\/iterations\?/, respond: () => ({ body: { value: [{ id: 2, sourceRefCommit: { commitId: "bbb" }, commonRefCommit: { commitId: "aaa" } }] } }) },
      { match: /\/iterations\/2\/changes\?/, respond: () => ({ body: { changeEntries: [{ changeType: "edit", item: { path: "/deploy/deploy.py" } }] } }) },
      { match: /\/items\?/, respond: (c) => ({ text: decodeURIComponent(c.url).includes("version=aaa") ? before : DEPLOY }) },
      { match: /\/pullrequests\/5\/threads\?/, respond: () => ({ body: { value: [] } }) },
    ];
    const { ctx, lines, errs } = ctxFor(dir, fakeFetch(routes).fn);
    expect(await main(["review", "prepare", "--pr", "5"], ctx, commands)).toBe(0);
    expect(errs).toEqual([]);
    const out = lines.join("\n");
    expect(out).toContain("fabric-cicd already does this (a finding unless the PR says why it cannot");
    expect(out).toContain('- deploy/deploy.py:4 text = re.sub(r"11111111-aaaa", lakehouse_ids[env], text) -> parameter.yml find_replace');
  });
});
