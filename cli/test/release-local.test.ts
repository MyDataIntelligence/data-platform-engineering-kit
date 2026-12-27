import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
// @ts-expect-error a plain script module without types
import { parseArgs, problemsOf, testVerdict } from "../scripts/release-local-plan.mjs";

const HEAD = "a".repeat(40);
const good = { branch: "main", dirty: [], head: HEAD, main: HEAD, version: "1.2.3", published: false, tagAt: "", distTag: "latest" };

describe("a release from a PC: what stops it before anything is published", () => {
  it("a clean checkout of main at origin/main with a new version may be released", () => {
    expect(problemsOf(good)).toEqual([]);
    // the tag on this very commit (a second run after a publish that failed half-way) is fine
    expect(problemsOf({ ...good, tagAt: HEAD })).toEqual([]);
  });

  it("each rule of the workflow is its own line with what to do", () => {
    const line = (f: object) => problemsOf({ ...good, ...f }).join(" | ");
    expect(line({ branch: "feat/x" })).toContain("is on feat/x, not on main");
    expect(line({ dirty: [" M a.ts", "?? b.ts"] })).toContain("2 changed or untracked file(s)");
    expect(line({ main: "b".repeat(40) })).toContain("origin/main at bbbbbbbb: pull first");
    expect(line({ main: "" })).toContain("origin/main could not be fetched");
    expect(line({ published: true })).toContain("data-platform-engineering-kit@1.2.3 is on npm already");
    expect(line({ tagAt: "c".repeat(40) })).toContain("the tag v1.2.3 exists on origin at cccccccc, another commit");
    expect(line({ version: "" })).toContain("holds no version to release");
    // a pre-release never becomes what everybody installs
    expect(line({ version: "1.2.3-next.4" })).toContain("publish it under another dist-tag");
    expect(problemsOf({ ...good, version: "1.2.3-next.4", distTag: "next" })).toEqual([]);
    // all of them at once: nothing is hidden behind the first
    expect(problemsOf({ ...good, branch: "x", dirty: ["?? a"], published: true })).toHaveLength(3);
  });

  it("a failed test file stops the release unless it was named; a named one that passed is said", () => {
    const report = { testResults: [{ name: "/repo/cli/test/a.test.ts", status: "passed" }, { name: "C:\\repo\\cli\\test\\b.test.ts", status: "failed" }, { name: "/repo/cli/test/c.test.ts", status: "failed" }] };
    expect(testVerdict(report, [])).toMatchObject({ files: 3, blocking: ["b.test.ts", "c.test.ts"] });
    expect(testVerdict(report, ["test/b.test.ts"])).toMatchObject({ blocking: ["c.test.ts"], allowedAndFailed: ["b.test.ts"], allowedButPassed: [] });
    expect(testVerdict(report, ["b.test.ts", "c.test.ts", "a.test.ts"])).toMatchObject({ blocking: [], allowedButPassed: ["a.test.ts"] });
    expect(testVerdict({}, [])).toMatchObject({ files: 0, failed: [], blocking: [] });
  });

  it("the flags; an unknown one is named and never ignored", () => {
    expect(parseArgs([])).toMatchObject({ dryRun: false, github: true, distTag: "latest", allow: [], unknown: [] });
    expect(parseArgs(["--dry-run", "--no-github", "--tag", "next", "--allow-test-failure", "a.test.ts", "--allow-test-failure", "b.test.ts"])).toMatchObject({
      dryRun: true, github: false, distTag: "next", allow: ["a.test.ts", "b.test.ts"], unknown: [],
    });
    // the live smoke gate is gone, and so is the flag that skipped it: an old command line is told so
    expect(parseArgs(["--skip-smoke"]).unknown).toEqual(["--skip-smoke"]);
    expect(parseArgs(["--publish-anyway", "--tag"]).unknown).toEqual(["--publish-anyway", "--tag"]);
  });

  it("the script holds the order of the workflow: nothing is published before the checks and the packed package", () => {
    const src = readFileSync(join(__dirname, "..", "scripts", "release-local.mjs"), "utf8");
    const at = (needle: string) => {
      const i = src.indexOf(needle);
      expect(i, needle).toBeGreaterThan(-1);
      return i;
    };
    const publish = at('["publish", "--registry", REGISTRY, "--access", "public", "--tag", o.distTag, "--ignore-scripts", fileArg(archive)]');
    for (const before of ["problemsOf(facts)", '["ci", "--ignore-scripts"]', '["run", "build"]', "testVerdict(", '["run", "lint:skills"]', '"--engine-strict"', '["whoami", "--registry", REGISTRY]']) expect(at(before)).toBeLessThan(publish);
    // the tag and the release come after the publish, so a tag never names a version that is not on npm
    expect(at('["push", "origin", tag]')).toBeGreaterThan(publish);
    // a dry run leaves before it signs in or publishes
    expect(at("dry run done")).toBeLessThan(at('["whoami", "--registry", REGISTRY]'));
  });
});

// Intercept every child process in a disposable copy of the real entry point.
// The script can exercise its publish path without touching Git, npm or a network.
const transport = String.raw`
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import cp from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
const mode = process.env.PREFLIGHT_CASE;
const trace = process.env.PREFLIGHT_TRACE;
const head = "a".repeat(40);
const version = "1.2.3";
const packName = "data-platform-engineering-kit-" + version + ".tgz";
const archiveBytes = "synthetic verified archive";
const registryIntegrity = createHash("sha512").update(archiveBytes).digest("base64");
let packed, published = false, fetches = 0, tagReads = 0, versionReads = 0;
const unquote = v => v.replace(/^"|"$/g, "");
const ok = (out = "") => ({status: 0, stdout: out, stderr: ""});
const bad = (code = 1) => ({status: code, stdout: "", stderr: "synthetic failure"});
cp.spawnSync = (command, args, opts) => {
  const cmd = unquote(command);
  args = args.map(unquote);
  appendFileSync(trace, JSON.stringify({cmd,args}) + "\n");
  if (cmd === "git") {
    if (args[0] === "fetch") {
      fetches++;
      return mode === "fetch" || (mode === "late-fetch" && fetches > 1) ? bad(128) : ok();
    }
    if (args[0] === "rev-parse") return ok(args[1] === "--abbrev-ref" ? "main" : head);
    if (args[0] === "status") return mode === "status" ? bad(128) : ok();
    if (args[0] === "ls-remote") {
      tagReads++;
      if (mode === "tag-read" || (mode === "late-tag" && tagReads > 1)) return bad(128);
      if (mode === "tag-malformed") return ok("not a ref");
      if (mode === "tag-conflict") return ok("b".repeat(40)+"\trefs/tags/v"+version+"\n");
      if (mode === "annotated") return ok("b".repeat(40)+"\trefs/tags/v"+version+"\n"+head+"\trefs/tags/v"+version+"^{}\n");
      return ok();
    }
    if (args[0] === "ls-files") return mode === "ls-files" ? bad() : ok([
      "cli/package.json", "LICENSE", "CHANGELOG.md", "vscode/resources/icon.png", "skills/example/SKILL.md",
      "skills/example/tracked.log",
    ].join("\0")+"\0");
    if (args[0] === "init" || args[0] === "-C") return ok();
  }
  if (cmd === "npm") {
    if (args[0] === "view") {
      if (args[2] !== "versions") {
        if (!published || mode === "publish-unverified") return {...bad(),stderr:"npm error code E403"};
        return ok(JSON.stringify({version,dist:{
          integrity:"sha512-"+registryIntegrity,
          tarball:"https://registry.npmjs.org/data-platform-engineering-kit/-/"+packName,
        }}));
      }
      versionReads++;
      if (mode === "registry" || (mode === "late-registry" && versionReads > 1)) return bad();
      if (mode === "registry-malformed") return ok('{"error":{"code":"E404"}}');
      if (mode === "registry-empty") return ok("[]");
      return ok(JSON.stringify(mode === "published" || (mode === "late-published" && versionReads > 1) ? ["1.0.0",version] : ["1.0.0"]));
    }
    if (args[0] === "ci" || args[0] === "run" || args[0] === "whoami") return ok(args[0] === "whoami" ? "synthetic" : "");
    if (args[0] === "test") {
      const report = join(opts.cwd,"node_modules",".dpek");
      mkdirSync(report,{recursive:true});
      writeFileSync(join(report,"test-report.json"),JSON.stringify({testResults:[{name:"test/x.test.ts",status:"passed"}]}));
      return ok();
    }
    if (args[0] === "pack") {
      const destination = args[args.indexOf("--pack-destination")+1];
      if (args[1]?.startsWith("data-platform-engineering-kit@")) {
        writeFileSync(join(destination,packName), mode === "publish-different" ? "another archive" : archiveBytes);
        return ok(JSON.stringify([{name:"data-platform-engineering-kit",version,filename:packName}]));
      }
      packed = join(destination,packName);
      writeFileSync(packed,archiveBytes);
      if (mode === "pack-malformed") return ok("{}");
      const files = ["cli.js","run.js","tools/lintSkills.js"].map(p=>"dist/"+p).concat([
        "package.json","pack/LICENSE","pack/CHANGELOG.md","pack/dpek.png","pack/skills/example/SKILL.md","pack/skills/example/tracked.log"
      ]);
      if (mode === "pack-extra") files.push("pack/skills/example/.env","pack/skills/example/private.log");
      if (mode === "pack-dist-extra") files.push("dist/local.log");
      if (mode === "pack-unexpected-tree") files.push("pack/cli/package.json");
      return ok(JSON.stringify([{name:"data-platform-engineering-kit",version,filename:packName,files:files.map(path=>({path}))}]));
    }
    if (args[0] === "install") {
      if (mode === "mutated") writeFileSync(packed,"changed after verification");
      return ok();
    }
    if (args[0] === "publish") {
      if (!args.includes(packed)) throw Error("not the checked archive");
      published = true;
      return ok();
    }
  }
  if (cmd === "node" && args[0] === "scripts/release-check.mjs") return mode === "offline-check" ? bad() : ok();
  if (/dpek(?:\.cmd)?$/.test(cmd)) {
    if (args[0] === "--version") return ok(version);
    if (args[0] === "doctor") return ok(JSON.stringify({checks:["node","git","remote","auth","shims"].map(name=>({name,status:"OK"}))}));
  }
  throw Error("Unexpected synthetic command");
};
syncBuiltinESMExports();
`;

function exercise(mode: string, extra: string[] = []) {
  const root = mkdtempSync(join(tmpdir(), "dpek-release-preflight-test-"));
  try {
    const cli = join(root, "cli");
    const scripts = join(cli, "scripts");
    mkdirSync(scripts, { recursive: true });
    for (const script of ["release-local.mjs", "release-local-plan.mjs", "release-registry.mjs"]) copyFileSync(join(__dirname, "..", "scripts", script), join(scripts, script));
    writeFileSync(join(cli, "package.json"), JSON.stringify({ version: "1.2.3" }));
    const preload = join(root, "transport.mjs");
    const trace = join(root, "trace.jsonl");
    writeFileSync(preload, transport);
    const result = spawnSync(process.execPath, ["--import", pathToFileURL(preload).href, join(scripts, "release-local.mjs"), "--no-github", ...extra], {
      encoding: "utf8", env: { ...process.env, PREFLIGHT_CASE: mode, PREFLIGHT_TRACE: trace, TMPDIR: root, TEMP: root, TMP: root },
    });
    const calls = readFileSync(trace, "utf8").trim().split("\n").map(line => JSON.parse(line) as { cmd: string; args: string[] });
    return { status: result.status, output: result.stdout + result.stderr, calls, npm: calls.filter(c => c.cmd === "npm").map(c => c.args) };
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}

describe("local release preflight and exact archive", () => {
  it.each([
    ["fetch", "origin/main could not be fetched"],
    ["status", "checkout status could not be read"],
    ["tag-read", "tag v1.2.3 exists on origin could not be verified"],
    ["tag-malformed", "tag v1.2.3 exists on origin could not be verified"],
    ["tag-conflict", "another commit"],
    ["registry", "current versions could not be read"],
    ["registry-malformed", "current versions could not be read"],
    ["registry-empty", "current versions could not be read"],
    ["published", "is on npm already"],
  ])("blocks %s before dependency installation", (mode, why) => {
    const run = exercise(mode);
    expect(run.status, run.output).toBe(1);
    expect(run.output).toContain(why);
    expect(run.npm.some(a => a[0] === "ci" || a[0] === "publish")).toBe(false);
  });

  it.each(["pack-extra", "pack-dist-extra", "pack-unexpected-tree", "ls-files", "pack-malformed"])("blocks an unverifiable payload (%s)", mode => {
    const run = exercise(mode);
    expect(run.status, run.output).toBe(1);
    expect(run.npm.some(a => a[0] === "install" || a[0] === "publish")).toBe(false);
  });

  it("uses a fresh registry cache and publishes exactly the installed archive", () => {
    const run = exercise("annotated", ["--tag", "next"]);
    expect(run.status, run.output).toBe(0);
    const [view, secondView] = run.npm.filter(a => a[0] === "view" && a[2] === "versions");
    expect(view).toEqual(expect.arrayContaining(["versions", "--json", "--prefer-online", "--offline=false", "--prefer-offline=false", "--cache"]));
    expect(view[view.indexOf("--cache")+1]).toContain("registry-cache");
    expect(secondView[secondView.indexOf("--cache")+1]).not.toBe(view[view.indexOf("--cache")+1]);
    const install = run.npm.find(a => a[0] === "install")!;
    const publish = run.npm.find(a => a[0] === "publish")!;
    expect(publish).toContain(install.at(-1));
    expect(publish).toEqual(expect.arrayContaining(["next", "--ignore-scripts"]));
    for (const command of run.npm.filter(a => a[0] === "publish" || a[0] === "whoami" || a[0] === "view"))
      expect(command[command.indexOf("--registry") + 1]).toBe("https://registry.npmjs.org/");
    expect(run.npm.find(a => a[0] === "pack")).toEqual(expect.arrayContaining(["--ignore-scripts", "--json"]));
    expect(run.npm.map(a => a[0]).slice(-3)).toEqual(["publish", "view", "pack"]);
  });

  it("fails before packing or publishing if the offline release regression fails", () => {
    const run = exercise("offline-check");
    expect(run.status, run.output).toBe(1);
    expect(run.output).toContain("offline release regression failed");
    expect(run.npm.some(a => a[0] === "pack" || a[0] === "publish")).toBe(false);
  });

  it.each(["publish-unverified", "publish-different"])("never republishes or tags after unverified acceptance (%s)", mode => {
    const run = exercise(mode);
    expect(run.status, run.output).toBe(1);
    expect(run.output).toContain("npm accepted");
    expect(run.output).toContain("Do not publish again");
    expect(run.calls.some(c => c.cmd === "git" && ["tag", "push"].includes(c.args[0]))).toBe(false);
    expect(run.npm.filter(a => a[0] === "publish")).toHaveLength(1);
  });

  it.each(["late-fetch", "late-tag", "late-registry", "late-published"])("stops a failed recheck (%s) after installation", mode => {
    const run = exercise(mode);
    expect(run.status, run.output).toBe(1);
    expect(run.npm.some(a => a[0] === "install")).toBe(true);
    expect(run.npm.some(a => a[0] === "publish")).toBe(false);
  });

  it("stops if the archive changes after the install", () => {
    const run = exercise("mutated");
    expect(run.status, run.output).toBe(1);
    expect(run.output).toContain("tested archive changed");
    expect(run.npm.some(a => a[0] === "publish")).toBe(false);
  });

  it("keeps dry-run diagnostics and checks the same archive without authenticating", () => {
    const run = exercise("fetch", ["--dry-run"]);
    expect(run.status, run.output).toBe(0);
    expect(run.output).toContain("would stop: origin/main could not be fetched");
    expect(run.npm.find(a => a[0] === "publish")).toContain("--dry-run");
    expect(run.npm.some(a => a[0] === "whoami")).toBe(false);
  });
});
