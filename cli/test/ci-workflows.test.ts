import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

interface Step {
  id?: string;
  name?: string;
  if?: string;
  run?: string;
  shell?: string;
  uses?: string;
  with?: Record<string, unknown>;
}
interface Job {
  defaults?: { run?: { "working-directory"?: string } };
  if?: string;
  needs?: string;
  permissions?: Record<string, string>;
  "runs-on": string;
  strategy?: { matrix: Record<string, string[]> };
  steps: Step[];
  // a job that runs another workflow (workflow_call)
  uses?: string;
  with?: Record<string, string>;
  outputs?: Record<string, string>;
}
interface Workflow {
  on: Record<string, unknown>;
  permissions?: Record<string, string>;
  concurrency?: { group: string; "cancel-in-progress": boolean };
  jobs: Record<string, Job>;
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const workflow = (name: string) => parse(readFileSync(join(root, ".github", "workflows", name), "utf8")) as Workflow;
const runs = (job: Job) => (job.steps ?? []).map((s) => s.run ?? "").join("\n");
const nodeOf = (job: Job) => job.steps.find((s) => s.uses === "actions/setup-node@v4")?.with?.["node-version"];

/** Whether Node `major`.0.0 meets an engines range in the forms npm packages write (">=a.b.c", ">= a", "^a.b.c || >=d"). */
const accepts = (range: string, major: number) =>
  range.split("||").some((part) => {
    const m = /^\s*(>=|\^)?\s*v?(\d+)(?:\.(\d+|x))?(?:\.(\d+|x))?\s*$/.exec(part);
    if (!m) return false;
    const [a, b, c] = [Number(m[2]), Number(m[3]) || 0, Number(m[4]) || 0];
    return m[1] === ">=" ? a < major || (a === major && b === 0 && c === 0) : a === major && b === 0 && c === 0;
  });

describe("the Node that package.json promises", () => {
  const pkg = JSON.parse(readFileSync(join(root, "cli", "package.json"), "utf8")) as { engines: { node: string } };
  const lowest = Number(/^>=(\d+)/.exec(pkg.engines.node)?.[1]);

  it("is accepted by every package the CLI installs: npm installs it there without EBADENGINE", () => {
    const lock = JSON.parse(readFileSync(join(root, "cli", "package-lock.json"), "utf8")) as { packages: Record<string, { dev?: boolean; engines?: { node?: string } }> };
    expect(lock.packages[""].engines?.node).toBe(pkg.engines.node);
    const refused = Object.entries(lock.packages)
      .filter(([name, p]) => name && !p.dev && p.engines?.node && !accepts(p.engines.node, lowest))
      .map(([name, p]) => `${name.replace(/^.*node_modules\//, "")} ${p.engines?.node}`);
    expect(refused).toEqual([]);
  });

  it("is the Node CI tests, packs and installs the CLI on, and that install refuses a package that does not accept it", () => {
    const ci = workflow("ci.yml");
    const tarball = workflow("tarball.yml");
    expect([ci.jobs.test, ci.jobs.windows, tarball.jobs.pack, tarball.jobs.install].map(nodeOf)).toEqual([lowest, lowest, lowest, lowest]);
    expect(runs(tarball.jobs.install)).toContain('npm install -g --prefix "$prefix" --engine-strict --ignore-scripts --no-audit --no-fund "./$tgz"');
  });
});

describe("the ci workflow (.github/workflows/ci.yml)", () => {
  const ci = workflow("ci.yml");
  const tarball = workflow("tarball.yml");

  it("installs the packed tarball on Linux and on Windows for every pull request, and starts dpek there", () => {
    expect(Object.keys(ci.on)).toContain("pull_request");
    expect(ci.jobs.tarball).toMatchObject({ if: "github.event_name != 'schedule'", uses: "./.github/workflows/tarball.yml" });
    expect(ci.jobs.tarball.with).toBeUndefined(); // the tarball of this commit, not a published version
    expect(runs(tarball.jobs.pack)).toContain("npm pack");
    const install = tarball.jobs.install;
    expect(install.needs).toBe("pack");
    expect(install.strategy?.matrix.os).toEqual(["ubuntu-latest", "windows-latest"]);
    expect(install["runs-on"]).toBe("${{ matrix.os }}");
    expect(runs(install)).toContain('npm install -g --prefix "$prefix" --engine-strict --ignore-scripts --no-audit --no-fund "./$tgz"');
    expect(runs(install)).toContain("said=$(dpek --version)");
    expect(runs(install)).toContain("dpek doctor --json --offline");
    // Windows: also through the files npm makes for PowerShell and cmd, the way a user starts dpek
    const windows = install.steps.find((s) => s.shell === "powershell");
    expect(windows?.if).toBe("runner.os == 'Windows'");
    expect(windows?.run).toContain('cmd /c "dpek --version"');
    expect(windows?.run).toContain("dpek doctor --json --offline | ConvertFrom-Json");
  });

  it("stays within the free minutes: the Windows suite only on request, no schedule, and no second run after a merge", () => {
    expect((ci.on as Record<string, unknown>).schedule).toBeUndefined();
    expect((ci.on as Record<string, unknown>).push).toBeUndefined();
    expect(Object.keys(ci.on).sort()).toEqual(["pull_request", "workflow_dispatch"]);
    const windows = ci.jobs.windows;
    expect(windows["runs-on"]).toBe("windows-latest");
    expect(windows.if).toBe("github.event_name == 'workflow_dispatch'");
    expect(runs(windows)).toContain("npm test -- --shard=${{ matrix.shard }}/3");
    expect(windows.strategy?.matrix.shard).toEqual([1, 2, 3]);
    const extension = ci.jobs["vscode-windows"];
    expect(extension["runs-on"]).toBe("windows-latest");
    expect(extension.if).toBe("github.event_name == 'workflow_dispatch'");
    expect(extension.defaults?.run?.["working-directory"]).toBe("vscode");
    expect(runs(extension)).toContain("npm run test:unit");
    for (const name of ["test", "tarball", "vscode"]) expect(ci.jobs[name].if).toBe("github.event_name != 'schedule'");
  });

  it("installs what the lock file says (npm ci), so a lock file out of step fails the pull request, not the release", () => {
    const installs = [...Object.values(ci.jobs), ...Object.values(tarball.jobs)].flatMap((job) => (job.steps ?? []).map((s) => s.run ?? "").filter((run) => /^npm (ci|install|i)\b/.test(run)));
    // Both extension jobs install with the same lock file. The CLI needs no install scripts.
    expect(installs).toEqual(["npm ci --ignore-scripts", "npm ci --ignore-scripts", "npm ci", "npm ci", "npm ci --ignore-scripts"]);
  });

  it("stops the run of an older push to the same pull request or branch", () => {
    expect(ci.concurrency).toEqual({ group: "ci-${{ github.event_name }}-${{ github.ref }}", "cancel-in-progress": true });
  });

  it("gives its jobs a read-only token: test code of a pull request cannot write through it", () => {
    expect(ci.permissions).toEqual({ contents: "read" });
    for (const [name, job] of Object.entries(ci.jobs)) expect(job.permissions, name).toBeUndefined();
    // a called workflow gets no more than ci.yml gives it
    for (const [name, job] of Object.entries(tarball.jobs)) expect(job.permissions, `tarball.yml ${name}`).toBeUndefined();
  });
});

describe("npm test in every workflow", () => {
  it("shows a failed test as a note on the pull request: npm test names its reporters, so vitest no longer adds the github-actions one", () => {
    const names = readdirSync(join(root, ".github", "workflows")).filter((n) => /\.ya?ml$/.test(n));
    const tests = names.flatMap((name) => Object.values(workflow(name).jobs).flatMap((job) => (job.steps ?? []).map((s) => s.run ?? "").filter((run) => /^npm test\b/.test(run))));
    expect(tests).toHaveLength(3); // ci: test and the Windows shards; release: before a publish
    for (const run of tests) expect(run).toMatch(/^npm test -- (.+ )?--reporter=github-actions$/);
  });
});

describe("the release workflow (.github/workflows/release.yml)", () => {
  const publish = workflow("release.yml").jobs.publish;
  const at = (text: string) => publish.steps.findIndex((s) => (s.run ?? "").includes(text));

  it("checks a version tag before the publish job installs, tests or publishes anything", () => {
    const check = publish.steps[at("node scripts/check-release-tag.mjs")];
    expect(check.if).toBe(publish.steps.find((s) => s.name === "Publish latest (version tag)")?.if); // the same tags as the publish to latest
    // a private source repository gets no provenance statement: npm refuses that publish (E422)
    expect(publish.steps.filter((s) => (s.run ?? "").includes("npm publish")).map((s) => s.run).join("\n")).not.toContain("--provenance");
    expect(at("node scripts/check-release-tag.mjs")).toBeLessThan(at("npm ci"));
    expect(at("npm ci")).toBeLessThan(at("npm publish"));
    // the first step that runs anything: the git it starts is found through a PATH only the runner and setup-node have set
    const before = publish.steps.slice(0, at("node scripts/check-release-tag.mjs"));
    expect(before.map((s) => s.uses)).toEqual(["actions/checkout@v4", "actions/setup-node@v4"]);
  });

  it("uses the same model-free release check in PR CI and before publication", () => {
    expect(runs(workflow("ci.yml").jobs.test)).toContain("node scripts/release-check.mjs");
    expect(at("node scripts/release-check.mjs")).toBeGreaterThan(at("npm run build"));
    expect(at("node scripts/release-check.mjs")).toBeLessThan(at("npm publish"));
  });

  it("only a version tag starts it, and a version that is on npm already is not published again", () => {
    // no gate on a run against Azure DevOps: the tests, the skill lint and the packed package decide (the live smoke test is gone)
    expect(publish.steps.some((s) => /smoke/i.test(`${s.name ?? ""} ${s.run ?? ""}`))).toBe(false);
    // only a version tag starts it: a push to main publishes nothing, so GitHub's minutes go to releases alone
    expect((workflow("release.yml") as unknown as { on: { push: { branches?: string[]; tags: string[] } } }).on.push).toEqual({ tags: ["v[0-9]*"] });
    expect(publish.steps.find((s) => s.name === "Publish next (main)")).toBeUndefined();
    // a version released from a PC is on npm when its tag arrives: the workflow publishes nothing for it
    const latest = publish.steps.find((s) => s.name === "Publish latest (version tag)")?.run ?? "";
    expect(latest.indexOf("is on npm already")).toBeGreaterThan(-1);
    expect(latest.indexOf("exit 0")).toBeLessThan(latest.indexOf("npm publish --access public"));
  });

  it("publishes one push of a branch or tag at a time and never stops a publish half-way", () => {
    expect(workflow("release.yml").concurrency).toEqual({ group: "release-${{ github.ref }}", "cancel-in-progress": false });
  });

  it("publishes only after the tarball installed and started on Linux and on Windows, and then installs what it published", () => {
    const release = workflow("release.yml");
    expect(release.jobs.tarball?.uses).toBe("./.github/workflows/tarball.yml");
    expect(release.jobs.tarball.with).toBeUndefined();
    expect(publish.needs).toBe("tarball");
    // afterwards: the version on npm, as a user installs it
    expect(release.jobs.published).toMatchObject({ needs: "publish", uses: "./.github/workflows/tarball.yml", with: { version: "${{ needs.publish.outputs.version }}", sha256: "${{ needs.publish.outputs.sha256 }}" } });
    expect(publish.outputs).toEqual({ version: "${{ steps.published.outputs.version }}", sha256: "${{ steps.publish.outputs.sha256 }}" });
    const step = (name: string) => publish.steps.findIndex((s) => s.name === name);
    const [latest, version] = [step("Publish latest (version tag)"), publish.steps.findIndex((s) => s.id === "published")];
    expect(latest, "the publish step was not found by its name").toBeGreaterThanOrEqual(0);
    expect(version).toBeGreaterThan(latest);
    const tarball = workflow("tarball.yml");
    expect(publish.steps.find((s) => s.uses === "actions/download-artifact@v4")?.with).toMatchObject({ name: "dpek-tarball" });
    const publication = publish.steps[latest].run ?? "";
    expect(publication.indexOf("sha256sum --strict -c")).toBeLessThan(publication.indexOf("npm publish"));
    expect(publication).toContain('npm publish --access public --ignore-scripts --registry https://registry.npmjs.org/ "$archive"');
    expect(runs(tarball.jobs.pack)).toContain('node scripts/release-registry.mjs download "$PUBLISHED" . "$EXPECTED_SHA256"');
    expect(runs(tarball.jobs.install)).toContain("archive missing or differs from the packed SHA256");
    expect(runs(tarball.jobs.install)).not.toMatch(/npm (install|i) [^\n]*data-platform-engineering-kit@/);
  });

  it("publishes with one exact npm version, so a new npm release never changes a publish unseen", () => {
    const npm = publish.steps.map((s) => s.run ?? "").filter((run) => /^npm install --prefix\b.*\bnpm@/.test(run));
    expect(npm).toHaveLength(1);
    expect(npm[0]).toMatch(/^npm install --prefix "\$RUNNER_TEMP\/dpek-npm" --ignore-scripts --no-fund --no-audit npm@\d+\.\d+\.\d+\n/);
  });

  it("installs npm and the CLI's packages without install scripts, as ci.yml does", () => {
    const installs = publish.steps.map((s) => s.run ?? "").filter((run) => /^npm (ci|install|i)\b/.test(run));
    expect(installs).toHaveLength(2); // npm itself, then npm ci
    for (const run of installs) expect(run).toContain(" --ignore-scripts");
  });

  it("writes only in the publish job: read-only by default, the GitHub release and the npm sign-in (OIDC) there alone", () => {
    const release = workflow("release.yml");
    expect(release.permissions).toEqual({ contents: "read" });
    expect(publish.permissions).toEqual({ contents: "write", "id-token": "write" });
    for (const name of ["tarball", "published"]) expect(release.jobs[name].permissions).toEqual({ contents: "read" });
  });
});
