import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cliRunner, sonarCheck, sonarDoctorLine, stagedSecrets } from "../src/lib/sonar.js";
import { findingLines, jsonOf, parseAnalyze, sonarPath, type SonarRunner } from "../src/lib/sonarCli.js";
import { ctxFor, fakeFetch, makeRepo, sh, write } from "./helpers.js";

// The shapes below are what `sonar` 1.14 printed against SonarQube Cloud (free plan), with synthetic file names and without the secret.
const SECRET = `     Using project key: test-org_repo-a
{
  "secrets": { "issues": [ { "ruleKey": "secrets:S6706", "description": "PKCS#8 Private Key", "file": "conf.py", "location": { "startLine": 3, "startColumn": 0, "endLine": 28, "endColumn": 24 }, "maskedSecret": "MII***" } ], "summary": { "totalIssues": 1 } },
  "agentic": null,
  "messages": []
}`;
const FREE_PLAN = `{
  "secrets": { "issues": [], "summary": { "totalIssues": 0 } },
  "agentic": { "files": [], "ignored": [], "failures": [ { "path": "src/app.ts", "message": "Vortex analysis is not available on this connection (403 Forbidden).", "project": "test-org_repo-a" } ], "skipped": [], "summary": { "totalIssues": 0, "totalFailures": 1, "totalSkipped": 0 }, "analysisDepth": "STANDARD", "globalError": { "kind": "forbidden", "message": "Vortex analysis is not available on this connection. See https://www.sonarsource.com/products/sonar-vortex" } },
  "messages": []
}`;
const CODE = `{ "secrets": { "issues": [] }, "agentic": { "files": [ { "path": "src/app.ts", "issues": [ { "ruleKey": "typescript:S1854", "message": "Remove this useless assignment to variable \\"x\\".", "line": 12 }, { "ruleKey": "typescript:S125", "message": "Remove this commented out code.", "line": 30 } ] } ], "failures": [] }, "messages": [] }`;

const runner = (answers: Record<string, string>, calls: string[][] = []): SonarRunner => (args) => {
  calls.push(args);
  const key = Object.keys(answers).find((k) => args.join(" ").startsWith(k));
  return { status: 0, stdout: key ? answers[key] : "", stderr: "" };
};

describe("the SonarQube CLI's answers", () => {
  it("a secret: where and what, never the value; the code analysis was skipped for it", () => {
    const c = parseAnalyze(SECRET)!;
    expect(c.findings).toEqual([{ kind: "secret", file: "conf.py", line: 3, rule: "secrets:S6706", message: "PKCS#8 Private Key" }]);
    expect(c.codeNotRun).toBe("skipped by Sonar while a secret is in the change");
    expect(findingLines(c)[0]).toBe("secret: conf.py:3: PKCS#8 Private Key (secrets:S6706): take it out of the code (an environment variable or the key vault), never commit it");
    expect(findingLines(c).join(" ")).not.toContain("MII");
  });

  it("a plan without the CLI's code analysis says so in one line, not as a failure per file", () => {
    const c = parseAnalyze(FREE_PLAN)!;
    expect(c.findings).toEqual([]);
    expect(c.failures).toEqual([]);
    expect(c.codeNotRun).toContain("not in this SonarQube Cloud plan");
    expect(c.codeNotRun).toContain("dpek sonar issues");
  });

  it("code findings per file and line; a rule the team does not fix is left out and counted", () => {
    const c = parseAnalyze(CODE)!;
    expect(c.findings.map((f) => `${f.file}:${f.line} ${f.rule}`)).toEqual(["src/app.ts:12 typescript:S1854", "src/app.ts:30 typescript:S125"]);
    const lines = findingLines(c, { "typescript:S125": "kept on purpose" });
    expect(lines).toEqual(['src/app.ts:12: typescript:S1854: Remove this useless assignment to variable "x".', "1 finding(s) of rules the team does not fix (sonar.wontFix in team.yaml) left out"]);
  });

  it("text before the JSON is skipped; no JSON is no answer", () => {
    expect(jsonOf<{ a: number }>('Downloading...\n{"a":1}')).toEqual({ a: 1 });
    expect(parseAnalyze("❌ Not authenticated.")).toBeUndefined();
  });

  it("finds the CLI in its install folder or on the PATH, without starting a process", () => {
    const { dir } = makeRepo();
    const bin = join(dir, "..", "sonarqube-cli", "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "sonar.exe"), "");
    expect(sonarPath({ LOCALAPPDATA: join(dir, "..") }, "win32")).toBe(join(bin, "sonar.exe"));
    expect(sonarPath({ PATH: bin }, "win32")).toBe(join(bin, "sonar.exe"));
    expect(sonarPath({ PATH: dir }, "win32")).toBeUndefined();
    expect(cliRunner({ PATH: dir })).toBeUndefined();
  });
});

describe("dpek sonar check", () => {
  it("--staged asks Sonar about the staged files and names the finding", async () => {
    const { dir } = makeRepo();
    const { ctx } = ctxFor(dir, fakeFetch([]).fn);
    const calls: string[][] = [];
    const r = await sonarCheck(ctx, { staged: true, cli: runner({ analyze: SECRET }, calls) });
    expect(calls[0]).toEqual(["analyze", "--staged", "--format", "json"]);
    expect(r.found).toBe(1);
    expect(r.text.split("\n")[0]).toBe("Sonar: 1 finding(s) in the staged files:");
  });

  it("without --staged: the change since the target, with the team's project key; nothing found says so", async () => {
    const { dir } = makeRepo();
    write(dir, ".agents/skills/_shared/references/team.yaml","sonar:\n  projectKey: test-org_repo-a\n");
    const { ctx } = ctxFor(dir, fakeFetch([]).fn);
    const calls: string[][] = [];
    const r = await sonarCheck(ctx, { cli: runner({ analyze: FREE_PLAN }, calls) });
    expect(calls[0]).toEqual(["analyze", "--base", "origin/main", "-p", "test-org_repo-a", "--format", "json"]);
    expect(r.found).toBe(0);
    expect(r.text).toContain("Sonar: nothing found in the change since origin/main");
    expect(r.text).toContain("code analysis: not in this SonarQube Cloud plan");
  });

  it("not signed in, or no CLI: says what the user does, nothing checked", async () => {
    const { dir } = makeRepo();
    const { ctx } = ctxFor(dir, fakeFetch([]).fn);
    const notIn: SonarRunner = () => ({ status: 1, stdout: "❌ Not authenticated.\n  → Run 'sonar auth login' to authenticate.", stderr: "" });
    await expect(sonarCheck(ctx, { staged: true, cli: notIn })).rejects.toThrow("not signed in: nothing was checked. The user signs in once: sonar auth login");
    await expect(sonarCheck(ctx, { staged: true, cli: null })).rejects.toThrow("the SonarQube CLI (sonar) is not on this PC: nothing was checked");
  });
});

describe("the secrets check before a commit, and dpek doctor", () => {
  it("names a secret; no CLI or no answer is no reason to stop", () => {
    const { dir } = makeRepo();
    expect(stagedSecrets(dir, ["conf.py"], {}, runner({ analyze: SECRET }))[0]).toContain("secret: conf.py:3: PKCS#8 Private Key");
    expect(stagedSecrets(dir, ["conf.py"], {}, runner({ analyze: FREE_PLAN }))).toEqual([]);
    expect(stagedSecrets(dir, ["conf.py"], {}, () => ({ status: 1, stdout: "Not authenticated", stderr: "" }))).toEqual([]);
    expect(stagedSecrets(dir, ["conf.py"], { PATH: dir })).toEqual([]);
  });

  it("dpek commit refuses a secret Sonar finds (with the CLI on the PATH), and --skip-hooks sonar lets it through", async () => {
    const { dir } = makeRepo();
    // a feature branch: main is protected without team.yaml, and that refusal would come before the Sonar check
    sh(dir, ["checkout", "-b", "feature/5-config"]);
    const bin = join(dir, "..", "fakebin");
    mkdirSync(bin);
    // a stand-in for sonar: prints the answer of a found secret
    const json = join(bin, "answer.json");
    writeFileSync(json, SECRET);
    const script = join(bin, "sonar.js");
    writeFileSync(script, `process.stdout.write(require("fs").readFileSync(${JSON.stringify(json)}, "utf8"));`);
    write(dir, "conf.py", "KEY = 1\n");
    sh(dir, ["add", "conf.py"]);
    sh(dir, ["config", "user.name", "Test User"]);
    sh(dir, ["config", "user.email", "test@example.invalid"]);
    const { ctx } = ctxFor(dir, fakeFetch([]).fn);
    ctx.env.DPEK_SONAR_CLI = script;
    const { commitChanges } = await import("../src/lib/commit.js");
    await expect(commitChanges(ctx, { type: "fix", subject: "add config" } as never)).rejects.toThrow("not committed: Sonar found 1 secret(s) in the staged files");
    await expect(commitChanges(ctx, { type: "fix", subject: "add config", skipHooks: ["sonar"] } as never)).resolves.toContain("committed");
  });

  it("doctor: signed in, not signed in, and nothing at all for a repository without Sonar and no CLI", () => {
    const { dir } = makeRepo();
    // an empty home: the opencode check must not see this PC's (or the CI runner's) own opencode config
    const home = mkdtempSync(join(tmpdir(), "dpek-sonar-home-"));
    const env = { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, ".config") };
    expect(sonarDoctorLine(dir, {}, env, runner({ "auth status": '{"status":"connected","server":"https://sonarcloud.io","org":"test-org"}' }))).toEqual({ ok: true, text: "SonarQube CLI signed in to https://sonarcloud.io (organization test-org): dpek sonar check, dpek sonar issues" });
    expect(sonarDoctorLine(dir, {}, env, runner({ "auth status": '{"status":"not_authenticated"}' }))?.fix).toBe("sonar auth login (a browser opens; the user does this once)");
    expect(sonarDoctorLine(dir, {}, { ...env, PATH: dir })).toBeUndefined();
    expect(sonarDoctorLine(dir, { sonar: {} } as never, { PATH: dir })?.text).toContain("the SonarQube CLI is not on this PC");
  });
});
