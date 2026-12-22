import { dirname, join } from "node:path";
import { symlinkSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { git } from "../src/lib/git.js";
import { visualFacts } from "../src/lib/learnVisual.js";
import { writeSetMeta } from "../src/lib/setFile.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, write } from "./helpers.js";

const local = (dir: string) => ctxFor(dir, fakeFetch([]).fn);
const model = "models/segment.sql";

describe("learn visual: inspect the selected working copies, never the network", () => {
  it("includes unstaged edits and a new file, distinguishes before from after and keeps row values private", async () => {
    const { dir } = makeRepo();
    const { ctx, lines } = local(dir);
    write(dir, model, "select 'private row' from {{ ref('before') }}\n");
    git(dir, ["add", model]);
    git(dir, ["commit", "-m", "example"]);
    git(dir, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
    git(dir, ["checkout", "-b", "feature/123-segment"]);
    write(dir, model, "select distinct 'private row' from {{ ref('after') }} -- ref('ignore')\n");
    write(dir, "tests/new.sql", "select * from {{ ref('segment') }}");
    write(dir, ".env", "TOKEN=dummy");
    expect(await main(["learn", "visual", "--json"], ctx)).toBe(0);
    const data = JSON.parse(lines.join("\n"));
    expect(data.scope).toBe("solution");
    expect(data.repos[0].changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: model, status: "M", before: expect.objectContaining({ inputs: ["before"] }), after: expect.objectContaining({ inputs: ["after"], details: ["DISTINCT"] }) }),
      expect.objectContaining({ path: "tests/new.sql", status: "A" }),
    ]));
    expect(data.repos[0].flows).toContainEqual(["after", "segment"]);
    expect(lines.join("")).not.toMatch(/private row|ignore|\.env|dummy/);
  });

  it("picks one file or Fabric folder with spaces via stdin, including notebook inputs and outputs", async () => {
    const { dir } = makeRepo();
    const { ctx, lines } = local(dir);
    write(dir, "daily load.Notebook/notebook-content.py", 'spark.read.table("src.daily").write.saveAsTable("daily")');
    write(dir, "run-pipeline.yml", "stages:\n  - stage: Build\n  - stage: Test\n");
    ctx.stdin = () => JSON.stringify({ scope: "item", file: "daily load.Notebook" });
    expect(await main(["learn", "visual", "--stdin", "--json"], ctx)).toBe(0);
    const repo = JSON.parse(lines.join("\n")).repos[0];
    expect(repo.flows).toEqual([["src.daily", "daily load"], ["daily load", "daily"]]);
    expect(repo.files).toBe(1);
    expect(visualFacts(ctx, { scope: "item", file: "run-pipeline.yml" }).repos[0].flows).toEqual([["run-pipeline.yml", "Build · Test"]]);
    expect(visualFacts(ctx, { scope: "repo" }).repos[0].items).toContain("daily load.Notebook");
  });

  it("shows links only for qualified references to models present in the selected projects", () => {
    const { dir } = makeRepo();
    const second = makeRepo().dir;
    const third = makeRepo().dir;
    const { ctx } = local(dir);
    write(dir, "dbt_project.yml", "name: example_input\n");
    write(dir, "models/raw.sql", "select 1\n");
    write(second, model, "select * from {{ ref('example_input', 'raw') }}");
    write(third, model, "select * from {{ ref('raw') }}");
    writeSetMeta(dirname(dir), { story: 123, branch: "feature/123", repos: [dir, second, third].map((path, i) => ({ name: ["one", "two", "three"][i], path, source: path })) });
    expect(visualFacts(ctx, { scope: "chain", repos: ["one", "two"] }).links).toEqual([["one/raw", "two/segment"]]);
    expect(visualFacts(ctx, { scope: "chain", repos: ["one", "three"] }).links).toEqual([]);
    expect(visualFacts(ctx, { scope: "repo", repos: ["two"] }).repos.map((r) => r.name)).toEqual(["two"]);
    expect(() => visualFacts(ctx, { scope: "chain", repos: ["one", "one"] })).toThrow(/distinct/);
    expect(() => visualFacts(ctx, { scope: "chain", repos: ["one"] })).toThrow(/at least two/);
    expect(() => visualFacts(ctx, { scope: "repo", repos: ["unknown"] })).toThrow(/worktree set/);
  });

  it("declines paths outside the checkout, ignored files and invalid requests", async () => {
    const { dir } = makeRepo();
    const { ctx } = local(dir);
    write(dir, ".gitignore", "excluded.sql\n");
    write(dir, "excluded.sql", "select 1");
    for (const path of ["../private", join(dir, "excluded.sql"), "excluded.sql", ".git/config", ".env"]) {
      expect(() => visualFacts(ctx, { scope: "item", file: path })).toThrow();
    }
    ctx.stdin = () => "not a request";
    expect(await main(["learn", "visual", "--stdin"], ctx)).not.toBe(0);
    expect(await main(["learn", "visual", "--scope", "other"], ctx)).not.toBe(0);
    if (process.platform !== "win32") {
      write(dirname(dir), "private.sql", "select * from {{ ref('private') }}");
      symlinkSync(join(dirname(dir), "private.sql"), join(dir, "external.sql"));
      expect(visualFacts(ctx, { scope: "item", file: "external.sql" }).repos[0]).toMatchObject({ limited: true, flows: [] });
    }
  });
});
