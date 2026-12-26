import { readFileSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { checkAuthAsync, nodeCheck, type AsyncExec } from "../src/lib/doctor.js";
import { cliNodeMajor } from "../src/lib/pack.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, sh, tmp, write } from "./helpers.js";

async function doctor(dir: string, env: NodeJS.ProcessEnv, exec?: (c: string, a: string[]) => string) {
  const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
  // opencode counts as not installed unless a test says otherwise: the developer's own is never started
  ctx.env = { DPEK_OPENCODE_VERSION: "", ...env };
  ctx.exec = exec as any;
  const code = await main(["doctor", "--json"], ctx);
  return { code, report: JSON.parse(lines.join("")) as { ok: boolean; checks: { name: string; status: string; detail: string; fix?: string }[] } };
}
const by = (r: { checks: { name: string }[] }, n: string) => r.checks.find((c) => c.name === n)!;

describe("dpek doctor", () => {
  it("node: FIX below the Node that package.json promises (engines), OK from that one on", () => {
    const cli = join(dirname(fileURLToPath(import.meta.url)), "..");
    const engines = (JSON.parse(readFileSync(join(cli, "package.json"), "utf8")) as { engines: { node: string } }).engines.node;
    expect(engines).toBe(">=22");
    expect(cliNodeMajor()).toBe(22);
    expect(nodeCheck("20.19.0")).toEqual({ name: "node", status: "FIX", detail: "v20.19.0 is too old (needs 22 or newer)", fix: "install Node 22 or newer from nodejs.org" });
    expect(nodeCheck("22.0.0")).toEqual({ name: "node", status: "OK", detail: "v22.0.0" });
    // a package.json that cannot be read is no verdict on the Node
    expect(cliNodeMajor(tmp("dpek-pkg-"))).toBeNull();
    expect(nodeCheck("22.0.0", null)).toMatchObject({ status: "FIX", detail: "v22.0.0; the Node this dpek needs could not be read from its package.json" });
  });

  it("reports FIX with the fix for an empty repository", async () => {
    const { dir } = makeRepo();
    const h = tmp("dpek-home-");
    const { report } = await doctor(dir, { HOME: h, USERPROFILE: h }, () => {
      throw new Error("no");
    });
    expect(report.ok).toBe(false);
    expect(by(report, "node").status).toBe("OK");
    expect(by(report, "remote").detail).toBe("ferron-org/test-project/test-repo");
    expect(by(report, "auth")).toMatchObject({ status: "FIX" });
    // no team.yaml is no task for the agent: defaults, and team setup only on the user's request
    expect(by(report, "team.yaml")).toMatchObject({ status: "OK" });
    expect(by(report, "team.yaml").detail).toContain("only when the user asks to set up the team");
    expect(by(report, "pr-template").status).toBe("FIX");
    expect(by(report, "skills:codex").fix).toContain("dpek skills install --client codex");
  });

  it("asks az and git's credential manager side by side: not signed in, the wait is the slower of the two (live: 26 s one after the other)", async () => {
    const { ctx } = ctxFor(tmp(), fakeFetch([]).fn);
    ctx.env = { HOME: ctx.env.DPEK_HOME };
    const stopped: string[] = [];
    const events: string[] = [];
    const probe = (answers: Record<string, { ms: number; text?: string }>): AsyncExec => (cmd, _args, _input, signal) =>
      new Promise((resolve, reject) => {
        const a = answers[cmd];
        let done = false;
        events.push(`start ${cmd}`);
        const t = setTimeout(() => ((done = true), events.push(`end ${cmd}`), a.text ? resolve(a.text) : reject(new Error(`${cmd}: not signed in`))), a.ms);
        signal.addEventListener("abort", () => !done && (clearTimeout(t), stopped.push(cmd), reject(new Error("stopped"))));
      });
    expect(await checkAuthAsync(ctx, probe({ az: { ms: 60 }, git: { ms: 60 } }))).toMatchObject({ name: "auth", status: "FIX", detail: "no way to sign in to Azure DevOps works" });
    // side by side: both were asked before either answered
    expect(events.slice(0, 2).sort()).toEqual(["start az", "start git"]);
    // git answers, az does not: git's sign-in counts
    expect(await checkAuthAsync(ctx, probe({ az: { ms: 50 }, git: { ms: 100, text: "protocol=https\nhost=dev.azure.com\npassword=x\n" } }))).toMatchObject({ status: "OK", detail: "git credential" });
    // az answers: git's probe is stopped, az's token is kept for the request that follows
    ctx.tokenCache = join(tmp(), "token.json");
    expect(await checkAuthAsync(ctx, probe({ az: { ms: 50, text: JSON.stringify({ accessToken: "t", expires_on: Math.floor(Date.now() / 1000) + 3600 }) }, git: { ms: 5000 } }))).toMatchObject({ status: "OK", detail: "Azure CLI token (az login)" });
    expect(stopped).toEqual(["git"]);
  });

  it("says when the pull request template has no ## sections: used as it is, the PR text follows it", async () => {
    const { dir } = makeRepo();
    const h = tmp("dpek-home-");
    write(dir, ".azuredevops/pull_request_template.md", "**What**\n\n- [ ] tests\n");
    const { report } = await doctor(dir, { HOME: h, USERPROFILE: h, DPEK_ADO_PAT: "x" });
    expect(by(report, "pr-template")).toMatchObject({ status: "OK" });
    expect(by(report, "pr-template").detail).toBe('.azuredevops/pull_request_template.md (in the working tree only); it has no "## " sections: dpek uses it as it is and puts the PR text after it');
  });

  it("recognises PAT, az token and git credential as sign-in methods", async () => {
    const { dir } = makeRepo();
    const h = tmp("dpek-home-");
    const base = { HOME: h, USERPROFILE: h };
    expect(by((await doctor(dir, { ...base, DPEK_ADO_PAT: "x" })).report, "auth").detail).toContain("PAT");
    const az = (await doctor(dir, base, (c) => (c === "az" ? JSON.stringify({ accessToken: "t" }) : ""))).report;
    expect(by(az, "auth").detail).toContain("Azure CLI");
    const gc = (await doctor(dir, base, (c) => { if (c === "az") throw new Error("x"); return "password=abc\n"; })).report;
    expect(by(gc, "auth").detail).toContain("git credential");
    // the credential of origin's organisation: the credential manager keeps one per organisation (credential.useHttpPath)
    const inputs: string[] = [];
    await doctor(dir, base, ((c: string, _a: string[], input?: string) => {
      if (c === "az") throw new Error("x");
      inputs.push(input ?? "");
      return "password=abc\n";
    }) as never);
    expect(inputs[0]).toBe("protocol=https\nhost=dev.azure.com\npath=ferron-org/test-project/_git/test-repo\n\n");
  });

  it("gives a working origin repair for an absent remote and keeps set-url for an existing remote", async () => {
    const { dir } = makeRepo();
    const h = tmp("dpek-doctor-origin-");
    const env = { HOME: h, USERPROFILE: h, DPEK_ADO_PAT: "synthetic" };
    sh(dir, ["remote", "set-url", "origin", "https://example.test/repo"]);
    expect(by((await doctor(dir, env)).report, "remote").fix).toContain("git remote set-url origin");
    sh(dir, ["remote", "remove", "origin"]);
    expect(by((await doctor(dir, env)).report, "remote")).toMatchObject({
      status: "FIX",
      fix: expect.stringContaining("git remote add origin"),
    });
  });

  it("says to save corrupt team settings before recreating them locally", async () => {
    const { dir } = makeRepo();
    const h = tmp("dpek-doctor-team-");
    const team = ".agents/skills/_shared/references/team.yaml";
    write(dir, team, "language: [\n");
    const { report } = await doctor(dir, { HOME: h, USERPROFILE: h, DPEK_ADO_PAT: "synthetic" });
    expect(by(report, "team.yaml")).toMatchObject({ status: "FIX", fix: expect.stringMatching(/backup outside the repository first.*dpek init --no-pr/) });
    expect(readFileSync(join(dir, team), "utf8")).toBe("language: [\n");
  });

  it.each([false, true])("diagnoses missing managed skills, honoring each install scope (project: %s)", async project => {
    const { dir } = makeRepo();
    const h = tmp("dpek-doctor-partial-");
    const custom = join(h, "custom settings");
    const env = { HOME: h, USERPROFILE: h, OPENCODE_CONFIG_DIR: custom, DPEK_ADO_PAT: "synthetic", DPEK_OPENCODE_VERSION: "2.6.1" };
    const { ctx } = ctxFor(dir, fakeFetch([]).fn);
    ctx.env = env;
    const mode = project ? ["--into-repo"] : [];
    expect(await main(["skills", "install", "--no-agents", "--client", "opencode", ...mode], ctx)).toBe(0);
    expect(by((await doctor(dir, env)).report, "skills:opencode").status).toBe("OK");
    const skills = project ? join(dir, ".opencode", "skills") : join(custom, "skills");
    unlinkSync(join(skills, "pr", "SKILL.md"));
    // The sentinel itself may be lost as well; the manifest still records the installation.
    unlinkSync(join(skills, "start-here", "SKILL.md"));
    expect(by((await doctor(dir, env)).report, "skills:opencode")).toMatchObject({
      status: "FIX",
      detail: expect.stringContaining("pr/SKILL.md"),
      fix: expect.stringContaining(project ? "skills install --client opencode --into-repo" : "skills update --client opencode"),
    });
    const restore = project ? ["install", "--into-repo", "--no-agents"] : ["update"];
    expect(await main(["skills", ...restore, "--client", "opencode"], ctx)).toBe(0);
    expect(by((await doctor(dir, env)).report, "skills:opencode").status).toBe("OK");
  });

  it("does not demand skills that a manually chosen profile never installed", async () => {
    const { dir } = makeRepo();
    const h = tmp("dpek-doctor-selection-");
    const custom = join(h, "custom settings");
    const env = { HOME: h, USERPROFILE: h, OPENCODE_CONFIG_DIR: custom, DPEK_ADO_PAT: "synthetic" };
    const { ctx } = ctxFor(dir, fakeFetch([]).fn);
    ctx.env = env;
    expect(await main(["skills", "install", "--no-agents", "--client", "opencode"], ctx)).toBe(0);
    const skills = join(custom, "skills");
    unlinkSync(join(skills, ".dpek-manifest.json"));
    unlinkSync(join(skills, "pr", "SKILL.md"));
    const { report } = await doctor(dir, env);
    expect(by(report, "skills:opencode").status).toBe("OK");
    expect(report.checks.some(c => c.name === "skills:claude")).toBe(false);
  });

  it("is OK with a valid team file, PR template and installed skills; flags an invalid team file", async () => {
    const { dir } = makeRepo();
    const h = tmp("dpek-home-");
    const env = { HOME: h, USERPROFILE: h, DPEK_ADO_PAT: "x", DPEK_OPENCODE_VERSION: "" };
    const init = ctxFor(dir, fakeFetch([]).fn);
    await main(["init", "--no-pr", "--language", "en"], init.ctx);
    const inst = ctxFor(dir, fakeFetch([]).fn);
    inst.ctx.env = env;
    await main(["skills", "install", "--global", "--client", "opencode"], inst.ctx);
    const ok = (await doctor(dir, env)).report;
    expect(by(ok, "team.yaml").status).toBe("OK");
    expect(by(ok, "pr-template").detail).toContain(".azuredevops/pull_request_template.md");
    expect(by(ok, "skills:opencode").status).toBe("OK");
    expect(by(ok, "skills:codex").status).toBe("FIX");
    expect(ok.checks.find((c) => c.name === "team:language")).toBeUndefined(); // init wrote language: en
    expect(ok.checks.find((c) => c.name === "guidelines-builtin")).toBeUndefined(); // init wrote guidelines.builtin

    // a team.yaml without a language: English is used, and doctor says so with the fix
    const teamFile = join(dir, ".agents/skills/_shared/references/team.yaml");
    const { readFileSync: rf, writeFileSync: wf } = await import("node:fs");
    const withLang = rf(teamFile, "utf8");
    wf(teamFile, withLang.replace(/^language:.*$/m, ""), "utf8");
    const noLang = (await doctor(dir, env)).report;
    expect(by(noLang, "team:language")).toMatchObject({ status: "FIX", detail: "no language in team.yaml: English is used for stories, PR text, prompts and empty sections", fix: "add language: nl for Dutch (or en): dpek team set language nl" });
    wf(teamFile, withLang, "utf8");

    write(dir, ".agents/skills/_shared/references/team.yaml", "version: 1\nlanguage: nl\n");
    const bad = (await doctor(dir, env)).report;
    expect(by(bad, "team.yaml").status).toBe("FIX");
    expect(by(bad, "team.yaml").detail).toContain("missing azureDevOps.organization");
    expect(by(bad, "guidelines-builtin").detail).toContain("tip: dpek ships a generic guidelines set"); // a team.yaml without the key: off, one tip
    // a copy older than the CLI is flagged as stale
    const skill = join(h, ".config", "opencode", "skills", "start-here", "SKILL.md");
    const { readFileSync, writeFileSync } = await import("node:fs");
    writeFileSync(skill, readFileSync(skill, "utf8").replace(/dpek \S+ -->/, "dpek 0.0.1 -->"), "utf8");
    const stale = (await doctor(dir, env)).report;
    expect(by(stale, "skills:opencode").status).toBe("FIX");
    expect(by(stale, "skills:opencode").fix).toContain("dpek skills update");
    void join; void sh;
  });

  it("shows where the VS Code performance log is and its 24 h summary, when the extension wrote one", async () => {
    const { dir } = makeRepo();
    const h = tmp("dpek-home-");
    const env = { HOME: h, USERPROFILE: h, DPEK_ADO_PAT: "x" };
    expect((await doctor(dir, env)).report.checks.find((c) => c.name === "vscode-perf")).toBeUndefined();
    write(dir, ".git/dpek/vscode-perf.json", JSON.stringify({ logDir: "/profile/globalStorage/ferronhooi.data-platform-engineering-kit/perf", updated: "2026-11-20T10:00:00.000Z", summary: "last 24 h: activation 180 ms; 13 processes (max 12/min, 4 parallel); 2 notifications" }));
    const perf = by((await doctor(dir, env)).report, "vscode-perf");
    expect(perf.status).toBe("OK");
    expect(perf.detail).toBe("log in /profile/globalStorage/ferronhooi.data-platform-engineering-kit/perf; last 24 h: activation 180 ms; 13 processes (max 12/min, 4 parallel); 2 notifications (as of 2026-11-20T10:00:00.000Z)");
  });
});
