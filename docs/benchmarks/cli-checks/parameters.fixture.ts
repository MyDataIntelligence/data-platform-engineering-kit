import { expect, it } from "vitest";
import { makeRepo } from "./helpers.js";
import { candidate, check, get } from "./measure.js";
import { repoClient } from "../src/lib/context.js";
import { compareSinceGreen, formatSinceGreen } from "../src/lib/pipelineSinceGreen.js";
import { ADO_PARALLEL } from "../src/lib/pool.js";

const paths = (urls: string[]) => urls.map(url => new URL(url).pathname.split("/_apis/")[1]).sort();
const definition = { id: 9, name: "sample-ci", revision: 4 };
const metadata = /build\/definitions\/9\?/;
const sourceBranch = "refs/heads/staging";

it("measures the current definition read for a public difference since green", async () => {
  const { dir } = makeRepo();
  const sourceVersion = "a".repeat(40);
  const repository = { id: "sample-id", name: "sample-repo" };
  const build = (id: number, result: string, workspace: string) => ({
    id, result, status: "completed", definition, repository, sourceVersion, sourceBranch,
    templateParameters: { workspace }, finishTime: "2026-12-03T06:00:00Z",
  });
  const red = build(50, "failed", "blue");
  const routes = [
    get(/build\/builds\?.*branchName=refs%2Fheads%2Fstaging/, { value: [build(49, "succeeded", "green")] }),
    get(/pipelines\/9\/runs\/(49|50)\?/, {
      resources: { repositories: { self: { repository, version: sourceVersion, refName: sourceBranch } } },
    }),
    get(/test\/runs\?.*Build%2F50(?:&|$)/, { value: [] }),
    get(metadata, { ...definition, variables: { workspace: { isSecret: false } } }),
  ];
  // One fallback on the same branch and no code changes. Only the metadata read can add a request.
  await check("screen-green-different", dir, routes, [], (out, urls, peak) => {
    const expected = ["build/builds", "pipelines/9/runs/49", "pipelines/9/runs/50", "test/runs"];
    if (candidate) expected.push("build/definitions/9");
    expect(paths(urls)).toEqual(expected.sort());
    expect(peak).toBe(Math.min(2, ADO_PARALLEL));
    expect(out).toContain("run 50 of sample-ci on staging");
    expect(out).toContain("compared with run 49 on staging");
    expect(out).toContain("parameter workspace: blue in the red run, green in the green run");
    expect(out).toContain("sample-repo: unchanged");
    expect(out).toContain("no repository changed since the green run");
    return out;
  }, async c => {
    const data = await compareSinceGreen(c.ctx, repoClient(c.ctx).client.limited(), red, [], "staging");
    c.lines.push(formatSinceGreen(data));
    return 0;
  });
}, 160000);

it.each(["definition", "run"])("measures a neutral variable marked on the %s", async origin => {
  const { dir } = makeRepo();
  const sample = "sample-blue";
  const mark = { lAnE: { isSecret: true } };
  const routes = [
    get(/build\/builds\/50\?/, {
      id: 50, status: "completed", definition, sourceBranch,
      variables: origin === "run" ? mark : {},
      templateParameters: { workspace: "preview", Lane: sample },
    }),
    get(metadata, { ...definition, variables: {
      label: { value: "Sample report" }, ...(origin === "definition" ? mark : {}),
    } }),
  ];
  await check("screen-vars-" + origin, dir, routes, ["pipeline", "vars", "--run", "50", "--json"], (out, urls, peak) => {
    expect(paths(urls)).toEqual(["build/builds/50", "build/definitions/9"]);
    expect(peak).toBe(1);
    const data = JSON.parse(out);
    const masked = candidate || origin === "definition";
    expect(data).toMatchObject({
      run: 50, pipeline: "sample-ci", system: { "Build.SourceBranch": sourceBranch },
      queueTimeParameters: { workspace: "preview", Lane: masked ? "***" : sample },
    });
    expect(data.variables).toEqual([
      { name: "label", value: "Sample report", secret: false },
      ...(origin === "definition" ? [{ name: "lAnE", value: "***", secret: true }] : []),
    ]);
    if (masked) expect(out).not.toContain(sample);
    else expect(out.split(sample)).toHaveLength(2);
    if (origin === "definition") return out;
    // The run-only flag changes just Lane. Hash every other field and keep the original byte count.
    const common = { ...data, queueTimeParameters: { ...data.queueTimeParameters, Lane: "***" } };
    expect(Buffer.byteLength(out) - Buffer.byteLength(JSON.stringify(common))).toBe(candidate ? 0 : 8);
    return common;
  });
}, 160000);
