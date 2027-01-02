import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, write } from "./helpers.js";

const file = "ci/build.yml";
const yaml = `resources:
  repositories:
    - repository: support
      type: git
      name: test-repo
      ref: release
`;

function setup() {
  const { dir } = makeRepo();
  write(dir, file, yaml);
  const read = () => readFileSync(join(dir, file), "utf8");
  async function refs(exit: 0 | 1, ...args: string[]) {
    const api = fakeFetch([]);
    const { ctx, lines, errs } = ctxFor(dir, api.fn);
    ctx.env.HOME = ctx.env.USERPROFILE = ctx.env.DPEK_HOME;
    ctx.env.DPEK_COMMON_ROOTS = dir;
    delete ctx.env.DPEK_ADO_PAT;
    const code = await main(["--json", "pipeline", "refs", "--file", file, "--no-fetch", "--set", "support=@current", ...args], ctx);
    expect(api.calls).toEqual([]);
    expect(code, errs.join("\n")).toBe(exit);
    expect(lines).toHaveLength(1);
    const report = JSON.parse(lines[0]);
    if (exit === 1) {
      expect(report.issue).toBe(report.error);
      expect(errs).toEqual([`dpek: ${report.error}`]);
    }
    return report;
  }
  return { dir, read, refs };
}

it("blocks a dry-run write and accepts the reviewed offline fingerprint on the next call", async () => {
  const { read, refs } = setup();
  const plan = await refs(0);
  expect(plan).toMatchObject({
    file, written: false, fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
    changes: [{ alias: "support", from: "release", to: "main" }],
  });
  expect(read()).toBe(yaml);
  const apply = ["--write", "--expect", plan.fingerprint];
  expect((await refs(1, "--dry-run", ...apply)).error).toMatch(/--write --expect/);
  expect(read()).toBe(yaml);
  expect(await refs(0, ...apply)).toMatchObject({ written: true, fingerprint: plan.fingerprint, changes: plan.changes });
  expect(read()).toBe(yaml.replace("ref: release", "ref: main"));
});

it("returns a JSON error and preserves an intervening edit when the reviewed proposal is stale", async () => {
  const { dir, read, refs } = setup();
  const plan = await refs(0);
  const edited = yaml + "# concurrent edit\n";
  write(dir, file, edited);
  expect((await refs(1, "--write", "--expect", plan.fingerprint)).error).toMatch(/changed/);
  expect(read()).toBe(edited);
});

it("rejects a server preview when the caller requires offline refs", async () => {
  const { read, refs } = setup();
  expect((await refs(1, "--preview", "--definition", "7")).error).toMatch(/server preview.*--no-fetch/i);
  expect(read()).toBe(yaml);
});
