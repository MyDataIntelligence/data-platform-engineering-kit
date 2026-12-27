import { mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { dpekDefaultTemplate, DPEK_DEFAULT, resolvePrTemplate, refTemplateSource, type RefTemplateMemo } from "../src/lib/prTemplate.js";
import { compose, templateSourceText } from "../src/lib/templates.js";
import { makeRepo, sh, write } from "./helpers.js";
import { observeSpawns } from "../src/lib/proc.js";
import { beginGitMemo } from "../src/lib/gitMemo.js";

const DEFAULT = "## Samenvatting\n<!-- wat en waarom -->\n\n## Wijzigingen\n\n## Testen\n";
const METADATA = "## Release metadata (required for feature/* → staging)\n-\n";

function repo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "dpek-prtpl-"));
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(join(root, p, ".."), { recursive: true });
    writeFileSync(join(root, p), text);
  }
  return root;
}
const fakeDefault = () => "## Summary\n\n## Changes\n";

describe("the pull request template of a target", () => {
  it("puts a branch template that only adds a block after the repository's default template", () => {
    const root = repo({ ".azuredevops/pull_request_template.md": DEFAULT, ".azuredevops/pull_request_template/branches/staging.md": METADATA });
    const t = resolvePrTemplate("staging", { localRoot: root }, { language: "nl" })!;
    expect(t.source).toBe("branches/staging.md + pull_request_template.md");
    expect(t.parts.map((p) => p.path)).toEqual([".azuredevops/pull_request_template.md", ".azuredevops/pull_request_template/branches/staging.md"]);
    expect(t.content.indexOf("## Samenvatting")).toBeLessThan(t.content.indexOf("## Release metadata"));
    // the description keeps every section: the default's and the block (dropExtra drops only what is in neither)
    const c = compose({ template: t.content, body: "## Samenvatting\nDe export schrijft een bestand per dag.\n\n## Niet in het template\nweg", code: {}, emptyText: "n.v.t.", dropExtra: true });
    expect(c.text).toMatch(/## Samenvatting\n+De export schrijft een bestand per dag\./);
    expect(c.text).toMatch(/## Wijzigingen/);
    expect(c.text).toMatch(/## Release metadata \(required for feature\/\* → staging\)/);
    expect(c.text).not.toMatch(/Niet in het template/);
    expect(templateSourceText(t, "staging")).toBe("template: branches/staging.md + pull_request_template.md (working tree)");
  });

  it("lets a branch template with its own sections win, as Azure DevOps does", () => {
    const root = repo({ ".azuredevops/pull_request_template.md": DEFAULT, ".azuredevops/pull_request_template/branches/staging.md": "## Samenvatting\n\n## Release metadata\n-\n" });
    const t = resolvePrTemplate("staging", { localRoot: root }, { language: "nl" })!;
    expect(t.source).toBe("branches/staging.md");
    expect(t.content).not.toMatch(/Wijzigingen/);
  });

  it("keeps a missing default warning when a complete branch template wins", () => {
    const root = repo({ ".azuredevops/pull_request_template.md": DEFAULT, ".azuredevops/pull_request_template/branches/staging.md": "## Samenvatting\n\n## Release metadata\n" });
    const withTemplate = (template: string) => resolvePrTemplate("staging", { localRoot: root }, { pullRequest: { template } })!;
    expect(withTemplate("docs/pr/missing.md")).toMatchObject({
      source: "branches/staging.md", warning: expect.stringContaining("Configured default PR template"),
    });
    expect(withTemplate(".azuredevops/pull_request_template.md").warning).toBeUndefined();
  });

  it("reports a directory configured on the target before using an unrelated default template", () => {
    const team = { pullRequest: { template: "docs/pr/template.md" } };
    const files: Record<string, string> = { "docs/pr/template.md/entry": "part", ".azuredevops/pull_request_template.md": DEFAULT };
    const readRef = (_branch: string, p: string) => files[p];
    expect(() => resolvePrTemplate("main", { readRef, listRef: () => Object.keys(files) }, team)).toThrow(/directory/);
    expect(resolvePrTemplate("main", { readRef, listRef: () => ["docs/pr/template.md-more/entry"] }, team)?.source).toBe("pull_request_template.md");
  });

  it("puts a block after dpek's default when the repository has no default template", () => {
    const root = repo({ ".azuredevops/pull_request_template/branches/staging.md": METADATA });
    const t = resolvePrTemplate("staging", { localRoot: root }, {}, { dpekDefault: fakeDefault })!;
    expect(t.source).toBe(`branches/staging.md + ${DPEK_DEFAULT}`);
    expect(t.content).toBe("## Summary\n\n## Changes\n\n## Release metadata (required for feature/* → staging)\n-\n");
  });

  it("uses dpek's own default without a team and without a template, and names it", () => {
    const root = repo({ "README.md": "x" });
    const t = resolvePrTemplate("main", { localRoot: root }, {}, { dpekDefault: fakeDefault })!;
    expect(t.source).toBe(DPEK_DEFAULT);
    expect(templateSourceText(t, "main")).toBe("template: dpek default (no pull request template in the repository)");
    // with a team.yaml but no template: no default is made up (the team chose its own way)
    expect(resolvePrTemplate("main", { localRoot: root }, { language: "en" }, { dpekDefault: fakeDefault })).toBeUndefined();
  });

  it("counts team.yaml pullRequest.template as the repository's default", () => {
    const root = repo({ "docs/pr/team-template.md": "## Context\n\n## Result\n", ".azuredevops/pull_request_template/branches/staging.md": METADATA });
    const team = { pullRequest: { template: "docs/pr/team-template.md" } };
    expect(resolvePrTemplate("main", { localRoot: root }, team)!.source).toBe("docs/pr/team-template.md");
    expect(resolvePrTemplate("staging", { localRoot: root }, team)!.source).toBe("branches/staging.md + docs/pr/team-template.md");
  });

  it("reads the branch template from origin/<target> before the working tree", () => {
    const at: Record<string, string> = { ".azuredevops/pull_request_template/branches/staging.md": METADATA, ".azuredevops/pull_request_template.md": DEFAULT };
    const t = resolvePrTemplate("staging", { readRef: (_b, p) => at[p] }, { language: "nl" })!;
    expect(t.from).toBe("ref");
    expect(t.source).toBe("branches/staging.md + pull_request_template.md");
  });

  it("dpek's own default is the team pack's, in the team's language", () => {
    expect(dpekDefaultTemplate("nl")).toMatch(/^#|\n## /);
    expect(dpekDefaultTemplate("en")).toMatch(/## /);
  });
});

describe("target-template object reads within one command", () => {
  it("reuses the tree and blob for the same object but resolves the moved ref afresh", () => {
    const { dir } = makeRepo();
    const path = ".azuredevops/pull_request_template.md";
    write(dir, path, DEFAULT);
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "old template"]);
    sh(dir, ["push", "origin", "main"]);
    const initial = sh(dir, ["rev-parse", "origin/main"]);
    sh(dir, ["switch", "-c", "next-template"]);
    write(dir, path, "## New template\n");
    sh(dir, ["commit", "-am", "new template"]);
    const next = sh(dir, ["rev-parse", "HEAD"]);
    const calls: string[][] = [];
    const memo: RefTemplateMemo = new Map();
    const previous = process.env.DPEK_GIT_FROM_FILES;
    // Force the fallback through actual Git, too: an outside fetch/update is not visible to gitMemoBeforeSpawn.
    process.env.DPEK_GIT_FROM_FILES = "0";
    const end = beginGitMemo();
    observeSpawns((cmd, args) => { if (cmd === "git") calls.push(args); });
    try {
      const read = () => resolvePrTemplate("main", refTemplateSource(dir, memo), { language: "nl" });
      expect(read()?.content).toBe(DEFAULT);
      expect(read()?.content).toBe(DEFAULT);
      expect(calls.filter(a => a[0] === "ls-tree")).toEqual([["ls-tree", "-r", "--name-only", initial]]);
      expect(calls.filter(a => a[0] === "show")).toEqual([["show", initial + ":" + path]]);
      sh(dir, ["update-ref", "refs/remotes/origin/main", next]);
      expect(read()?.content).toBe("## New template\n");
      expect(calls.filter(a => a[0] === "ls-tree").map(a => a.at(-1))).toEqual([initial, next]);
      expect(calls.filter(a => a[0] === "show").map(a => a[1])).toEqual([initial + ":" + path, next + ":" + path]);
      // A separate command gets no shared object memo.
      expect(resolvePrTemplate("main", refTemplateSource(dir), { language: "nl" })?.content).toBe("## New template\n");
      expect(calls.filter(a => a[0] === "ls-tree")).toHaveLength(3);
    } finally {
      observeSpawns(undefined);
      end();
      if (previous === undefined) delete process.env.DPEK_GIT_FROM_FILES;
      else process.env.DPEK_GIT_FROM_FILES = previous;
    }
  });

  it("rereads packed refs even when a ref file is rewritten with the same size and timestamp", () => {
    const { dir } = makeRepo();
    const path = ".azuredevops/pull_request_template.md";
    write(dir, path, DEFAULT);
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "original template"]);
    sh(dir, ["push", "origin", "main"]);
    const original = sh(dir, ["rev-parse", "origin/main"]);
    sh(dir, ["switch", "-c", "next"]);
    write(dir, path, "## Next packed template\n");
    sh(dir, ["commit", "-am", "next template"]);
    const next = sh(dir, ["rev-parse", "HEAD"]);
    sh(dir, ["pack-refs", "--all"]);
    const packed = join(dir, ".git", "packed-refs");
    const stamp = new Date("2025-01-01T00:00:00Z");
    utimesSync(packed, stamp, stamp);
    const memo: RefTemplateMemo = new Map();
    const read = () => resolvePrTemplate("main", refTemplateSource(dir, memo), { language: "nl" });
    expect(read()?.content).toBe(DEFAULT);
    const text = readFileSync(packed, "utf8");
    const changed = text.replace(original + " refs/remotes/origin/main", next + " refs/remotes/origin/main");
    expect(changed).not.toBe(text);
    expect(changed.length).toBe(text.length);
    writeFileSync(packed, changed);
    utimesSync(packed, stamp, stamp);
    expect(read()?.content).toBe("## Next packed template\n");
  });

  it("does not reuse a tree after Git starts replacing that same object id", () => {
    const { dir } = makeRepo();
    const path = ".azuredevops/pull_request_template.md";
    write(dir, path, DEFAULT);
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "original template"]);
    sh(dir, ["push", "origin", "main"]);
    const original = sh(dir, ["rev-parse", "origin/main"]);
    sh(dir, ["switch", "-c", "replacement"]);
    write(dir, path, "## Replacement template\n");
    sh(dir, ["commit", "-am", "replacement"]);
    const replacement = sh(dir, ["rev-parse", "HEAD"]);
    const memo: RefTemplateMemo = new Map();
    const read = () => resolvePrTemplate("main", refTemplateSource(dir, memo), { language: "nl" });
    expect(read()?.content).toBe(DEFAULT);
    sh(dir, ["replace", original, replacement]);
    expect(sh(dir, ["rev-parse", "origin/main"])).toBe(original);
    expect(read()?.content).toBe("## Replacement template\n");
  });

  it("never caches the working-tree fallback even when the target tree is unchanged", () => {
    const { dir } = makeRepo();
    const path = ".azuredevops/pull_request_template.md";
    const memo: RefTemplateMemo = new Map();
    write(dir, path, DEFAULT);
    expect(resolvePrTemplate("main", refTemplateSource(dir, memo), { language: "nl" })?.content).toBe(DEFAULT);
    write(dir, path, "## Local replacement\n");
    const updated = resolvePrTemplate("main", refTemplateSource(dir, memo), { language: "nl" });
    expect(updated?.from).toBe("local");
    expect(updated?.content).toBe("## Local replacement\n");
  });
});
