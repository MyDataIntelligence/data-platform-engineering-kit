import { chmodSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { run } from "../src/commands/pipeline.js";
import { entry } from "../src/lib/deploy/model.js";
import { Online } from "../src/lib/deploy/online.js";
import { preview } from "../src/lib/deploy/plan.js";
import { branchName, parseRefs, pipelineRefs, queueRefs, selections } from "../src/lib/pipelineRefs.js";
import { consumer, fixture, localRun, pipeline } from "./deploy-fixtures.js";
import { ctxFor, fakeFetch, write } from "./helpers.js";

describe("Azure repository branch discovery and reviewed YAML edits", () => {
  it("uses the same file for refs and advice, binding write approval to that exact repository path", async () => {
    const { ctx, dir, lines, api } = fixture();
    const nested = { ...ctx, cwd: join(dir, "service") };
    const root = consumer.replace("ref: helpers", "ref: release");
    write(dir, "ci.yml", root);
    write(dir, "service/ci.yml", consumer);
    for (const [input, file, selected] of [["ci.yml", "ci.yml", "release"], ["./ci.yml", "service/ci.yml", "helpers"]]) {
      await run(["advise", "--file", input, "--json"], nested);
      expect(JSON.parse(lines.pop()!).files[0].file).toBe(file);
      await run(["refs", "--file", input, "--json"], nested);
      const report = JSON.parse(lines.pop()!);
      expect({ file: report.file, selected: report.refs[1].selected }).toEqual({ file, selected });
    }
    // Even identical YAML, commits and selections cannot transfer approval between the two files.
    write(dir, "service/ci.yml", root);
    const options = { noFetch: true, set: ["support=helpers"] };
    const proposal = await pipelineRefs(nested, "ci.yml", options);
    const edit = { ...options, write: true, expect: proposal.fingerprint };
    await expect(pipelineRefs(nested, "./ci.yml", edit)).rejects.toThrow(/changed/);
    await expect(pipelineRefs(nested, "./../ci.yml", edit)).rejects.toThrow(/relative/);
    expect(readFileSync(join(dir, "ci.yml"), "utf8")).toBe(root);
    expect(readFileSync(join(dir, "service/ci.yml"), "utf8")).toBe(root);
    expect(api.calls).toEqual([]);
  });

  it("suggests the complete active branch first only when available and never silently replaces the declared ref", async () => {
    const { ctx, dir, git, t, rev, shared } = fixture();
    const args = { set: ["support=@current"], noFetch: true };
    git("update-ref", "refs/remotes/origin/alternate/sample", shared);
    git("symbolic-ref", "refs/remotes/origin/feature/sample", "refs/remotes/origin/helpers");
    const missing = await pipelineRefs(ctx, entry);
    expect(missing.refs[1].suggested).toBeUndefined();
    await expect(pipelineRefs(ctx, entry, args)).rejects.toThrow(/Cannot verify/);
    git("symbolic-ref", "--delete", "refs/remotes/origin/feature/sample");
    git("update-ref", "refs/remotes/origin/feature/sample", rev.commit);
    const found = await pipelineRefs(ctx, entry);
    expect(found.refs[0].selected).toEqual(t.branch);
    expect(found.refs[1]).toMatchObject({ suggested: t.branch, selected: "helpers", commit: shared });
    expect(found.refs[1].branches[0]).toBe(t.branch);
    expect(found.changes).toEqual([]);
    const plan = await pipelineRefs(ctx, entry, args);
    expect(plan.changes).toEqual([{ from: "helpers", to: t.branch, alias: "support", line: 9 }]);
    expect(plan.refs[1].commit).toBe(rev.commit);
    expect(readFileSync(join(dir, entry), "utf8")).toEqual(consumer);
  });
  it("never verifies a different branch by stripping a second refs/heads prefix", async () => {
    const { dir, ctx, git, shared } = fixture();
    git("update-ref", "refs/remotes/origin/refs/heads/unpublished", shared);
    git("update-ref", "refs/remotes/origin/bad-object", git("rev-parse", "HEAD:" + entry));
    const cached = await pipelineRefs(ctx, entry);
    expect(cached.refs[1].branches).toContain("helpers");
    expect(cached.refs[1].branches).not.toContain("unpublished");
    expect(cached.refs[1].branches).not.toContain("bad-object");
    await expect(pipelineRefs(ctx, entry, { noFetch: true, set: ["support=unpublished"] })).rejects.toThrow(/Cannot verify/);
    const api = fakeFetch([{ match: /\/refs\?/, respond: () => ({ body: { value: [
      { name: "refs/heads/refs/heads/unpublished", objectId: shared },
      { name: "refs/heads/helpers", objectId: shared },
    ] } }) }]);
    const live = ctxFor(dir, api.fn).ctx;
    await expect(pipelineRefs(live, entry, { set: ["support=refs/heads/unpublished"] })).rejects.toThrow(/Cannot verify/);
    expect(api.calls.every(c => c.method === "GET")).toBe(true);
    expect(readFileSync(join(dir, entry), "utf8")).toEqual(consumer);
  });
  it("finds tracked branches offline and changes exactly two reviewed scalars, preserving comments, BOM, mode, quotes and CRLF", async () => {
    const source = "\ufeff" + consumer.replace("ref: helpers", [
      "ref: 'refs/heads/helpers' # keep",
      "    - {repository: lib, type: git, name: test-repo, ref: \"helpers\"}",
    ].join("\n")).replace(/\n/g, "\r\n");
    const { ctx, dir, git, api, shared, rev } = fixture({ consumer: source });
    git("update-ref", "refs/remotes/origin/feature/chosen", rev.commit);
    const file = join(dir, entry);
    chmodSync(file, 0o640);
    const mode = statSync(file).mode;
    const before = await pipelineRefs(ctx, entry);
    expect(before.refs[0]).toMatchObject({ alias: "self", editable: false, selected: "feature/sample", commit: rev.commit });
    expect(before.refs[1]).toMatchObject({ alias: "support", editable: true, line: 9, ref: "refs/heads/helpers", commit: shared });
    expect(before.refs[1].branches).toContain("feature/chosen");
    const options = { set: ["lib=refs/heads/feature/chosen", "support=feature/chosen"], noFetch: true };
    const plan = await pipelineRefs(ctx, file, options);
    expect(plan.changes).toEqual([
      { alias: "support", from: "refs/heads/helpers", to: "refs/heads/feature/chosen", line: 9 },
      { alias: "lib", from: "helpers", to: "feature/chosen", line: 10 },
    ]);
    expect(plan.written).toBe(false);
    expect(readFileSync(file, "utf8")).toEqual(source);
    expect((await pipelineRefs(ctx, entry, { ...options, write: true, expect: plan.fingerprint })).written).toBe(true);
    expect(readFileSync(file, "utf8")).toEqual(source.replaceAll("helpers", "feature/chosen"));
    expect(statSync(file).mode).toBe(mode);
    expect(git("diff", "--cached")).toBe("");
    expect(git("branch", "--show-current")).toBe("feature/sample");
    expect(git("rev-parse", "HEAD")).toBe(rev.commit);
    expect(api.calls).toEqual([]);
  });

  it("refuses stale, missing, ambiguous or non-explicit approval even when the new branch name remains the same", async () => {
    const { ctx, dir, git, rev, shared } = fixture();
    const o = { noFetch: true, set: ["support=alt"] };
    const edit = (expect?: string) => pipelineRefs(ctx, entry, { ...o, write: true, expect });
    await expect(pipelineRefs(ctx, entry, o)).rejects.toThrow(/Cannot verify/);
    git("update-ref", "refs/remotes/origin/alt", shared);
    const p = await pipelineRefs(ctx, entry, o);
    await expect(edit()).rejects.toThrow(/Review/);
    git("update-ref", "refs/remotes/origin/alt", rev.commit);
    await expect(edit(p.fingerprint)).rejects.toThrow(/changed/);
    git("update-ref", "refs/remotes/origin/alt", shared);
    write(dir, entry, consumer + "# own edit\n");
    await expect(edit(p.fingerprint)).rejects.toThrow(/changed/);
    await expect(pipelineRefs(ctx, entry, { ...o, set: ["self=helpers"], write: true, expect: p.fingerprint })).rejects.toThrow(/self/);
    await expect(pipelineRefs(ctx, entry, { ...o, set: ["typo=helpers"] })).rejects.toThrow(/Unknown repository alias/);
    expect(readFileSync(join(dir, entry), "utf8")).toBe(consumer + "# own edit\n");
  });

  it("keeps implicit refs, anchors, tags, commits, external providers and expressions visible but read-only", async () => {
    const { dir, ctx } = fixture();
    for (const ref of ["", "ref: &default helpers", "ref: refs/tags/v3", "ref: " + "c".repeat(40), "ref: $(branch)", "ref: \${{ parameters.branch }}", "endpoint: myconnection"]) {
      write(dir, entry, consumer.replace("ref: helpers", ref));
      const r = await pipelineRefs(ctx, entry);
      expect(r.refs[1].editable).toBe(false);
      expect(r.refs[1].issue).toBeTruthy();
      await expect(pipelineRefs(ctx, entry, { noFetch: true, set: ["support=helpers"] })).rejects.toThrow();
    }
  });

  it("shows a literal external ref without resolving it, guessing a default or allowing overrides", async () => {
    const { dir, ctx, api } = fixture();
    const ref = "refs/heads/helpers";
    for (const value of [ref, "", "$(branch)"]) {
      const source = consumer.replace("ref: helpers", "endpoint: shared-connection" + (value ? "\n      ref: " + value : ""));
      write(dir, entry, source);
      const report = await pipelineRefs(ctx, entry);
      const shown = value === ref ? ref : "";
      expect(report.refs[1]).toMatchObject({ alias: "support", ref: shown, selected: shown, editable: false, branches: [] });
      expect(report.refs[1].commit).toBeUndefined();
      expect(report.refs[1].issue).toMatch(/External/);
      await expect(pipelineRefs(ctx, entry, { noFetch: true, set: ["support=helpers"] })).rejects.toThrow(/External/);
      expect(readFileSync(join(dir, entry), "utf8")).toBe(source);
    }
    expect(api.calls).toEqual([]);
  });

  it("rejects duplicate aliases, traversal, tags and git revision syntax", () => {
    for (const name of ["", "../secrets", "-q", "refs/pull/12/merge", "HEAD", "refs/tags/new", "x..y", "x/.git", "a//b", "a.lock", "x~2", "@{1}", "a\nb", "a".repeat(40)])
      expect(() => branchName(name)).toThrow();
    expect(() => selections(["self=main"])).toThrow();
    expect(() => selections(["support=main", "Support=alt"])).toThrow();
    expect(selections(["x=refs/heads/feature/a"])).toEqual({ x: "feature/a" });
    const { t } = fixture();
    expect(() => parseRefs(entry, consumer.replace("repository: support", "repository: SELF"), t.remote, t.branch, t.head)).toThrow();
  });

  it("pins a one-off validation to an existing remote commit without changing YAML or switching the consumer branch", async () => {
    const { t, ctx, dir, git, shared, rev, api } = fixture({ consumer: consumer.replace("ref: helpers", "ref: absent") });
    git("update-ref", "refs/remotes/origin/test/temporary", shared);
    const p = await preview(ctx, t, rev, { overrides: { support: "test/temporary" }, noFetch: true });
    expect(p.issues).toEqual([expect.stringMatching(/First use/)]);
    expect(p.refs?.[1]).toMatchObject({ ref: "absent", selected: "test/temporary", commit: shared, source: "Temporary selection" });
    expect(p.dependencies).toMatchObject({ support: shared });
    expect(p.refFingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(readFileSync(join(dir, entry), "utf8")).toContain("ref: absent");
    expect(git("status", "--porcelain")).toBe("");
    expect(api.calls).toEqual([]);
  });
});

describe("Azure previews, runs and actual revisions", () => {
  function sample() {
    const { dir, shared, t, rev } = fixture();
    const remote = "f".repeat(40);
    const definition = { id: 2, name: "Build", queueStatus: "enabled", repository: { type: "TfsGit", name: t.repo },
      project: { name: t.remote.project }, process: { yamlFilename: "/" + entry } };
    const reported = { self: { refName: "refs/heads/feature/sample", version: rev.commit },
      support: { refName: "refs/heads/helpers", version: shared } };
    const api = fakeFetch([
      { match: /\/refs\?/, respond: () => ({ body: { value: [
        { name: "refs/heads/feature/sample", objectId: rev.commit }, { name: "refs/heads/other", objectId: remote },
        { name: "refs/heads/helpers", objectId: shared }, { name: "refs/tags/invalid", objectId: shared },
      ] } }) },
      { match: /\/items\?/, respond: () => ({ text: consumer }) },
      { match: /\/build\/definitions\/2\?/, respond: () => ({ body: definition }) },
      { match: /\/pipelines\/2\/runs\?/, method: "POST", respond: () => ({ body: { finalYaml: "steps:\n  - script: hidden", id: 98 } }) },
      { match: /\/pipelines\/2\/runs\/98\?/, respond: () => ({ body: { id: 98, pipeline: { id: 2 }, resources: { repositories: reported } } }) },
      { match: /\/build\/builds\/98\?/, respond: () => ({ body: { id: 98, definition, project: definition.project, repository: definition.repository,
        sourceVersion: rev.commit, sourceBranch: "refs/heads/feature/sample" } }) },
      { match: /\/build\/builds\?/, respond: () => ({ body: { value: [] } }) },
    ]);
    return { ...ctxFor(dir, api.fn), api, t, shared, remote, rev, definition, reported };
  }
  it("uses the selected published YAML and sends one preview-only request with the exact source and resource commits", async () => {
    const { ctx, api, lines, shared, remote } = sample();
    write(ctx.cwd, entry, "invalid: [");
    await run(["refs", "--file", entry, "--branches", "--preview", "--definition", "2", "--set", "self=other", "--set", "support=helpers", "--json"], ctx);
    expect(lines[0]).not.toContain("hidden");
    const result = JSON.parse(lines[0]);
    expect(result).toMatchObject({ previewed: true, written: false, branch: "feature/sample" });
    expect(result.refs[0].branches).toEqual(["feature/sample", "helpers", "other"]);
    expect(api.calls.filter(c => c.method === "POST").map(c => c.body)).toEqual([
      { previewRun: true, resources: { repositories: {
        self: { refName: "refs/heads/other", version: remote }, support: { refName: "refs/heads/helpers", version: shared },
      } } },
    ]);
    expect(api.calls.find(c => /\/items\?/.test(c.url))?.url).toContain(remote);
    expect(readFileSync(join(ctx.cwd, entry), "utf8")).toEqual("invalid: [");
  });
  it("does not submit a preview when the definition uses a different YAML or repository", async () => {
    const { ctx, api, definition } = sample();
    definition.process.yamlFilename = "ci/other.yml";
    await expect(pipelineRefs(ctx, entry, { preview: true, definition: 2 })).rejects.toThrow(/definition/);
    expect(api.calls.find(c => c.method === "POST")).toBeUndefined();
  });
  it("allows explicit branches for one named manual run and checks revisions without relying on today's checkout", async () => {
    const { ctx, lines, api, remote, shared, rev } = sample();
    const r = await pipelineRefs(ctx, entry, { preview: true, definition: 2, set: ["self=other", "support=helpers"] });
    const command = ["run", "--name", "2", "--branch", "other", "--repo-ref", "support=helpers", "--json"];
    await expect(run(command, ctx)).rejects.toThrow(/expect-refs/);
    await expect(run([...command, "--expect-refs", "1".repeat(64)], ctx)).rejects.toThrow(/differ/);
    await expect(run([...command, "--name", "4", "--expect-refs", r.fingerprint], ctx)).rejects.toThrow(/one pipeline/);
    await run([...command, "--expect-refs", r.fingerprint], ctx);
    const repositories = { self: { refName: "refs/heads/other", version: remote }, support: { refName: "refs/heads/helpers", version: shared } };
    expect(api.calls.filter(c => c.method === "POST" && !c.body?.previewRun).map(c => c.body)).toEqual([{ resources: { repositories } }]);
    expect(JSON.parse(lines.pop()!)).toMatchObject({ id: 98, repositories });
    await run(["refs", "--run", "98", "--json"], ctx);
    expect(JSON.parse(lines.pop()!)).toMatchObject({ run: 98, definition: 2, issues: [], refs: [
      { alias: "self", selected: "feature/sample", commit: rev.commit }, { alias: "support", selected: "helpers", commit: shared },
    ] });
    await expect(run(["refs", "--run", "98", "--set", "a=b", "--json"], ctx)).rejects.toThrow(/actual revisions/);
    expect(JSON.parse(lines.pop()!).error).toMatch(/actual revisions/);
  });
  it("pins and then verifies every override with Azure, refusing ambiguous or missing run resources", async () => {
    const { ctx, api, t, reported, rev } = sample();
    const online = new Online(ctx, t);
    const overrides = { support: "helpers" };
    const refs = (await pipelineRefs(ctx, entry, { branches: true, set: ["support=helpers"] })).refs;
    const r = localRun(t, { mode: "online", buildId: 98, overrides, refs });
    expect(await online.start(pipeline, rev.commit, undefined, r)).toBe(98);
    expect(api.calls.find(c => c.method === "POST")?.body).toEqual({ resources: { repositories: reported } });
    await online.observed(r);
    expect(refs[1].actualCommit).toBe(reported.support.version);
    expect(refs[1].actual).toBe("helpers");
    reported.support.version = rev.commit;
    await expect(online.observed(r)).rejects.toThrow(/differs/);
    reported.support.version = "";
    await expect(online.observed(r)).rejects.toThrow(/Cannot verify/);
    refs[1].commit = undefined;
    expect(() => queueRefs(refs, overrides)).toThrow(/Missing/);
  });
});
