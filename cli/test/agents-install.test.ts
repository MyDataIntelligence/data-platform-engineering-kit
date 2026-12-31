import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, tmp } from "./helpers.js";

/** A fake home: every variable that could point at the real one is overridden. */
function fakeHome() {
  const h = tmp("dpek-agents-home-");
  const env: NodeJS.ProcessEnv = {
    HOME: h,
    USERPROFILE: h,
    XDG_CONFIG_HOME: join(h, ".config"),
    XDG_DATA_HOME: join(h, ".local", "share"),
    CODEX_HOME: join(h, ".codex"),
    COPILOT_HOME: join(h, ".copilot"),
    OPENCODE_CONFIG_DIR: join(h, ".config", "opencode"),
    DPEK_OPENCODE_VERSION: "1.19.5",
    CLAUDE_CONFIG_DIR: join(h, ".claude"),
  };
  return { h, env };
}

async function run(args: string[], env: NodeJS.ProcessEnv, cwd = tmp()) {
  const { ctx, lines, errs } = ctxFor(cwd, fakeFetch([]).fn);
  ctx.env = env;
  const code = await main(args, ctx);
  return { code, lines, errs };
}

describe("dpek skills install: optional agents", () => {
  it("keeps local work, publication, monitoring and replies distinct in the installed OpenCode 2 agent", async () => {
    const { h, env } = fakeHome();
    env.DPEK_OPENCODE_VERSION = "2.6.1";
    expect((await run(["skills", "install", "--global", "--client", "opencode"], env)).code).toBe(0);
    const agent = readFileSync(join(h, ".config", "opencode", "agents", "dpek.md"), "utf8");
    const local = "Lokaal/no push? `dpek story context --id 123` only. No start (push).";
    expect(agent).toContain(local);
    expect(agent.indexOf(local)).toBeLessThan(agent.indexOf("dpek story start --id 123"));
    const start = agent.split("\n").find(line => line.includes('"Begin aan story 123"'));
    expect(start).toContain("`dpek story start --id 123` STOP. No code.");
    expect(start).not.toContain("--work");
    expect(agent).toMatch(/"Story 123 doen".*?`dpek story start --id 123 --work`, implement now/);
    expect(agent).toContain("Push? `dpek commit --push --type <t> --subject \"<s>\"`");
    const fixes = agent.split("\n").filter((line) => line.startsWith("- PR fix?"));
    expect(fixes).toHaveLength(1);
    const fix = fixes[0];
    expect(fix).toContain("PR fix? Unclear/stale/conflict/question? `review`, keep open.");
    expect(fix).not.toContain("No thread,");
    expect(fix).not.toContain(":fixed:SHA fix");
    expect(fix).toContain("Clear? Edit, test old+new.");
    expect(fix).toContain("Handle my threads? Scoped push+reply.");
    expect(agent).not.toContain("PR fix? `review`, thread or not.");
    expect(fix).toContain("Verified push? Proof asked? I/O only, no headings/counts/logs. `dpek pr update --pr 42 --evidence-file <f> --verify-head`");
    expect(agent).not.toContain("Pushed? PR proof");
    expect(agent).toMatch(/Status\/diff\/index \(stages all\)\. Mixed\? `--only` per file\..*dpek commit --push/);
    expect(agent).toContain("Follow updates and file limits");
    expect(agent).toContain("Batch reads &&. Wait alone.");
    expect(agent).toContain("Pass. Print & reuse exact I/O.");
    expect(agent).toContain("`dpek story start --id 123 --work`, implement now. Enough info? Skip skill/help.");
    expect(agent.indexOf("Enough info? Skip skill/help.")).toBeGreaterThan(agent.indexOf(local));
    expect(agent).not.toContain("New PR? Per `--work` or `pr`.");
    expect(agent).toContain("PR gap? `pr`. Verify writes.");
    expect(agent).toContain('Read code + `dpek guidelines show --paths <f> --prevent "<x>"` first. Reuse tests. Check rules & edges. Skip pure renames. Pass.');
    expect(agent).toContain('Fabric CI/CD? `dpek fabric cicd --need "<what>"` first.');
    expect(fix).toContain("Handle my threads? Scoped push+reply. Verified push?");
    expect(agent).not.toContain("Threads? `review`. Watch?");
    expect(agent).toContain("No PR edits. Report threads. STOP.");
    expect(agent.indexOf("Report threads. STOP.")).toBeLessThan(agent.indexOf("Handle my threads?"));
    expect(start).toContain("start/klaarzetten?");
    expect(agent).toMatch(/Commit\/push\/PR\/comments by request[^\n]*separately/);
    expect(agent).toContain("Watch? `dpek wait --pr 42 --after-push`. Merged? `--until merged`. Read only. CI fix only? Fix deps too. No PR edits.");
    expect(agent).toContain('"Ja": last offer only. Keep limits.');
    expect(agent).toContain("No index writes? Skip status/diff.");
    expect(agent).toMatch(/dpek pr update --pr 42 --evidence-file \S+ --verify-head/);
    expect(fix).toContain("--verify-head`. Reply in scope? `dpek comments reply --pr 42 --reply \"<id@hash>:fixed:<fix> in <SHA>\"`");
  });

  it("installs dpek, dpek-runner and dpek-researcher for opencode, github-copilot and codex, not for claude unless asked", async () => {
    const { h, env } = fakeHome();
    const r = await run(["skills", "install", "--global"], env);
    expect(r.errs).toEqual([]);
    expect(r.code).toBe(0);
    const oc = join(h, ".config", "opencode", "agent");
    expect(existsSync(join(oc, "dpek.md"))).toBe(true);
    expect(existsSync(join(oc, "dpek-runner.md"))).toBe(true);
    expect(existsSync(join(h, ".copilot", "agents", "dpek.agent.md"))).toBe(true);
    expect(existsSync(join(h, ".copilot", "agents", "dpek-runner.agent.md"))).toBe(true);
    expect(existsSync(join(h, ".codex", "agents", "dpek.toml"))).toBe(true);
    expect(existsSync(join(h, ".claude"))).toBe(false);
    // the version marker comes after the front matter, which stays first
    const text = readFileSync(join(oc, "dpek.md"), "utf8");
    expect(text.startsWith("---\n")).toBe(true);
    expect(text).toMatch(/\n---\n<!-- dpek \S+ -->\n/);
    // the manifest records every agent file with its checksum
    const man = JSON.parse(readFileSync(join(oc, ".dpek-manifest.json"), "utf8")) as { files: Record<string, string> };
    expect(Object.keys(man.files).sort()).toEqual(["dpek-diagnose.md", "dpek-pipeline.md", "dpek-pr-text.md", "dpek-repo.md", "dpek-researcher.md", "dpek-retry.md", "dpek-review.md", "dpek-runner.md", "dpek-tests.md", "dpek.md"]);
    // without models set, a subagent has no model line: it uses the model of the chat that starts it
    expect(readFileSync(join(oc, "dpek-repo.md"), "utf8")).not.toMatch(/^model:/m);
  });

  it("the subagents get the cheap or the strong model from DPEK_MODEL_* or settings.json (opencode 1.x and 2.x)", async () => {
    const { h, env } = fakeHome();
    const cfg = join(h, "dpek-config");
    mkdirSync(cfg, { recursive: true });
    writeFileSync(join(cfg, "settings.json"), JSON.stringify({ subagentModels: { cheap: "provider/cheap-model", strong: "provider/strong-model" } }));
    expect((await run(["skills", "install", "--global", "--client", "opencode"], { ...env, DPEK_CONFIG_HOME: cfg })).code).toBe(0);
    const oc = join(h, ".config", "opencode", "agent");
    expect(readFileSync(join(oc, "dpek-repo.md"), "utf8")).toMatch(/^model: "provider\/cheap-model"$/m);
    expect(readFileSync(join(oc, "dpek-pipeline.md"), "utf8")).toMatch(/^model: "provider\/strong-model"$/m);
    expect(readFileSync(join(oc, "dpek-retry.md"), "utf8")).toMatch(/^model: "provider\/strong-model"$/m);
    const v2 = { ...env, DPEK_CONFIG_HOME: cfg, DPEK_OPENCODE_VERSION: "2.0.0", DPEK_MODEL_STRONG: "provider/env-strong" };
    expect((await run(["skills", "install", "--global", "--client", "opencode"], v2)).code).toBe(0);
    const oc2 = join(h, ".config", "opencode", "agents");
    expect(readFileSync(join(oc2, "dpek-pipeline.md"), "utf8")).toMatch(/^model: "provider\/env-strong"$/m);
    expect(readFileSync(join(oc2, "dpek-tests.md"), "utf8")).toMatch(/^model: "provider\/cheap-model"$/m);
  });

  it("the orchestrator (dpek) gets its own model, default the strong one; researcher and runner the cheap one; a flex model is never used", async () => {
    const { h, env } = fakeHome();
    const v2 = { ...env, DPEK_OPENCODE_VERSION: "2.0.0", DPEK_MODEL_CHEAP: "openai/gpt-5.6-luna", DPEK_MODEL_STRONG: "openai/gpt-5.6-terra" };
    expect((await run(["skills", "install", "--global", "--client", "opencode"], v2)).code).toBe(0);
    const oc2 = join(h, ".config", "opencode", "agents");
    expect(readFileSync(join(oc2, "dpek.md"), "utf8")).toMatch(/^model: "openai\/gpt-5.6-terra"$/m);
    expect(readFileSync(join(oc2, "dpek-researcher.md"), "utf8")).toMatch(/^model: "openai\/gpt-5.6-luna"$/m);
    expect(readFileSync(join(oc2, "dpek-runner.md"), "utf8")).toMatch(/^model: "openai\/gpt-5.6-luna"$/m);
    // an orchestrator of its own, and a flex model refused (that agent then runs on the chat's model)
    const own = { ...v2, DPEK_MODEL_ORCHESTRATOR: "openai/gpt-5.6-sol", DPEK_MODEL_CHEAP: "openai/gpt-5.6-luna-flex" };
    expect((await run(["skills", "install", "--global", "--client", "opencode"], own)).code).toBe(0);
    expect(readFileSync(join(oc2, "dpek.md"), "utf8")).toMatch(/^model: "openai\/gpt-5.6-sol"$/m);
    expect(readFileSync(join(oc2, "dpek-repo.md"), "utf8")).not.toMatch(/^model:/m);
    const { subagentModels } = await import("../src/lib/install.js");
    expect(subagentModels(own).refused).toEqual(["openai/gpt-5.6-luna-flex"]);
  });

  it("with GitHub Copilot as opencode's provider the main agent and the subagents get Luna; the user's own models win, and doctor warns when cheap is the chat's model", async () => {
    const { h, env } = fakeHome();
    const v2 = { ...env, DPEK_OPENCODE_VERSION: "2.0.0" };
    mkdirSync(join(h, ".local", "share", "opencode"), { recursive: true });
    writeFileSync(join(h, ".local", "share", "opencode", "auth.json"), JSON.stringify({ "github-copilot": { type: "oauth" } }));
    expect((await run(["skills", "install", "--global", "--client", "opencode"], v2)).code).toBe(0);
    const oc2 = join(h, ".config", "opencode", "agents");
    expect(readFileSync(join(oc2, "dpek-repo.md"), "utf8")).toMatch(/^model: "github-copilot\/gpt-6-luna"$/m);
    // the main agent: Luna (the user's choice), also when the chat's model in opencode's config is Luna
    expect(readFileSync(join(oc2, "dpek.md"), "utf8")).toMatch(/^model: "github-copilot\/gpt-6-luna"$/m);
    writeFileSync(join(h, ".config", "opencode", "opencode.json"), JSON.stringify({ model: "github-copilot/gpt-6-luna" }));
    expect((await run(["skills", "install", "--global", "--client", "opencode"], v2)).code).toBe(0);
    expect(readFileSync(join(oc2, "dpek.md"), "utf8")).toMatch(/^model: "github-copilot\/gpt-6-luna"$/m);
    const models = async (e: NodeJS.ProcessEnv) => {
      const r = await run(["doctor", "--json"], e);
      return (JSON.parse(r.lines.join("\n")) as { checks: { name: string; status: string; detail: string }[] }).checks.find((c) => c.name === "models:opencode")!;
    };
    expect((await models(v2)).detail).toBe("main agent github-copilot/gpt-6-luna (default for GitHub Copilot; subagentModels.orchestrator in settings.json wins), subagents github-copilot/gpt-6-luna (default for GitHub Copilot; subagentModels.cheap in settings.json wins), second try github-copilot/gpt-6.1-terra");
    // a main model the user chose stays: DPEK_MODEL_ORCHESTRATOR (or subagentModels.orchestrator), or another chat model in opencode's config
    const sol = { ...v2, DPEK_MODEL_ORCHESTRATOR: "github-copilot/gpt-6-sol" };
    expect((await run(["skills", "install", "--global", "--client", "opencode"], sol)).code).toBe(0);
    expect(readFileSync(join(oc2, "dpek.md"), "utf8")).toMatch(/^model: "github-copilot\/gpt-6-sol"$/m);
    expect((await models(sol)).detail).toMatch(/^main agent github-copilot\/gpt-6-sol, subagents github-copilot\/gpt-6-luna \(default/);
    // the user's own choice stays, and a cheap model equal to the chat's model is a warning
    writeFileSync(join(h, ".config", "opencode", "opencode.json"), JSON.stringify({ model: "github-copilot/gpt-6.1-terra" }));
    const own = { ...v2, DPEK_MODEL_CHEAP: "github-copilot/gpt-6.1-terra" };
    expect((await run(["skills", "install", "--global", "--client", "opencode"], own)).code).toBe(0);
    expect(readFileSync(join(oc2, "dpek-repo.md"), "utf8")).toMatch(/^model: "github-copilot\/gpt-6.1-terra"$/m);
    expect(await models(own)).toMatchObject({ status: "FIX", detail: expect.stringContaining("is the chat's model") });
    // the chat model in opencode's config is the user's own choice (not the cheap one): the main agent follows it, no model line
    expect(readFileSync(join(oc2, "dpek.md"), "utf8")).not.toMatch(/^model:/m);
  });

  it("a new opencode chat starts with the dpek agent; the user's own default agent stays; --default-agent off is remembered; doctor says which", async () => {
    const { h, env } = fakeHome();
    const e = { ...env, DPEK_OPENCODE_VERSION: "2.4.2", DPEK_CONFIG_HOME: join(h, "dpek-config") };
    const config = join(h, ".config", "opencode", "opencode.json");
    const agent = () => (JSON.parse(readFileSync(config, "utf8")) as { default_agent?: string }).default_agent;
    const doctor = async () => {
      const r = await run(["doctor", "--json"], e);
      return (JSON.parse(r.lines.join("\n")) as { checks: { name: string; status: string; detail: string }[] }).checks.find((c) => c.name === "default-agent:opencode")!;
    };
    const first = await run(["skills", "install", "--global", "--client", "opencode"], e);
    expect(first.code).toBe(0);
    expect(agent()).toBe("dpek");
    expect(first.lines.join("\n")).toContain("note: a new opencode chat now starts with the dpek agent");
    expect(await doctor()).toMatchObject({ status: "OK", detail: expect.stringContaining("a new chat starts with the dpek agent") });
    // the off switch: dpek's line goes, the choice is remembered over a later update
    expect((await run(["skills", "install", "--global", "--client", "opencode", "--default-agent", "off"], e)).code).toBe(0);
    expect(agent()).toBeUndefined();
    expect((await run(["skills", "update"], e)).code).toBe(0);
    expect(agent()).toBeUndefined();
    expect(await doctor()).toMatchObject({ status: "OK", detail: expect.stringContaining("dpek as the default agent is switched off") });
    expect((await run(["skills", "install", "--global", "--client", "opencode", "--default-agent", "on"], e)).code).toBe(0);
    expect(agent()).toBe("dpek");
    // a default agent the user named himself is never replaced, and uninstall leaves it
    writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(config, "utf8")), default_agent: "build" }));
    const own = await run(["skills", "install", "--global", "--client", "opencode"], e);
    expect(agent()).toBe("build");
    expect(own.lines.join("\n")).toContain('your own default agent "build" stays');
    expect(await doctor()).toMatchObject({ status: "OK", detail: expect.stringContaining('your own default agent "build"') });
    expect((await run(["skills", "uninstall", "--client", "opencode"], e)).code).toBe(0);
    expect(agent()).toBe("build");
    // uninstall takes dpek's own line out again
    writeFileSync(config, JSON.stringify({ default_agent: "dpek" }));
    expect((await run(["skills", "uninstall", "--client", "opencode"], e)).code).toBe(0);
    expect(agent()).toBeUndefined();
  });

  it("accepts --client copilot as an alias for github-copilot", async () => {
    const { h, env } = fakeHome();
    await run(["skills", "install", "--global", "--client", "copilot"], env);
    expect(existsSync(join(h, ".copilot", "agents", "dpek.agent.md"))).toBe(true);
    expect(existsSync(join(h, ".config", "opencode"))).toBe(false);
  });

  it("--no-agents skips them, and update does not add them afterwards", async () => {
    const { h, env } = fakeHome();
    await run(["skills", "install", "--global", "--no-agents"], env);
    expect(existsSync(join(h, ".config", "opencode", "skills", "start-here", "SKILL.md"))).toBe(true);
    expect(existsSync(join(h, ".config", "opencode", "agent"))).toBe(false);
    expect(existsSync(join(h, ".copilot", "agents"))).toBe(false);
    await run(["skills", "update"], env);
    expect(existsSync(join(h, ".config", "opencode", "agent"))).toBe(false);
  });

  it("never touches the user's own agents, nor an edited dpek agent", async () => {
    const { h, env } = fakeHome();
    const dir = join(h, ".config", "opencode", "agent");
    await run(["skills", "install", "--global", "--client", "opencode"], env);
    writeFileSync(join(dir, "mine.md"), "---\ndescription: mine\n---\nmy agent\n");
    const edited = readFileSync(join(dir, "dpek.md"), "utf8") + "\nMy extra rule.\n";
    writeFileSync(join(dir, "dpek.md"), edited);
    const r = await run(["skills", "install", "--global", "--client", "opencode"], env);
    expect(r.lines.join("\n")).toMatch(/skipped .*dpek\.md \(changed by the user\)/);
    expect(readFileSync(join(dir, "dpek.md"), "utf8")).toBe(edited);
    const u = await run(["skills", "uninstall", "--client", "opencode"], env);
    expect(u.code).toBe(0);
    expect(existsSync(join(dir, "dpek-runner.md"))).toBe(false);
    expect(readFileSync(join(dir, "dpek.md"), "utf8")).toBe(edited);
    expect(existsSync(join(dir, "mine.md"))).toBe(true);
  });

  it("an existing file with the same name that dpek did not write is skipped", async () => {
    const { h, env } = fakeHome();
    const dir = join(h, ".copilot", "agents");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "dpek.agent.md"), "---\nname: dpek\ndescription: own\ntools: []\n---\nown\n");
    const r = await run(["skills", "install", "--global", "--client", "copilot"], env);
    expect(r.lines.join("\n")).toContain("exists and is not a dpek file");
    expect(readFileSync(join(dir, "dpek.agent.md"), "utf8")).toContain("own");
    expect(existsSync(join(dir, "dpek-runner.agent.md"))).toBe(true);
  });

  it("uninstall removes the agents and the now empty folders", async () => {
    const { h, env } = fakeHome();
    await run(["skills", "install", "--global"], env);
    await run(["skills", "uninstall"], env);
    expect(existsSync(join(h, ".config", "opencode", "agent"))).toBe(false);
    expect(existsSync(join(h, ".copilot", "agents"))).toBe(false);
  });

  it("update refreshes agents that are installed", async () => {
    const { h, env } = fakeHome();
    await run(["skills", "install", "--global", "--client", "opencode"], env);
    const dir = join(h, ".config", "opencode", "agent");
    const f = join(dir, "dpek-runner.md");
    const stamped = readFileSync(f, "utf8");
    // an older dpek version in the marker, otherwise as dpek wrote it: update rewrites it
    writeFileSync(f, stamped.replace(/<!-- dpek \S+ -->/, "<!-- dpek 0.0.1 -->"));
    const man = join(dir, ".dpek-manifest.json");
    const m = JSON.parse(readFileSync(man, "utf8")) as { files: Record<string, string> };
    m.files["dpek-runner.md"] = createHash("sha256").update(readFileSync(f, "utf8"), "utf8").digest("hex");
    writeFileSync(man, JSON.stringify(m));
    await run(["skills", "update"], env);
    expect(readFileSync(f, "utf8")).toBe(stamped);
  });

  it("--into-repo writes .opencode/agent and .github/agents in the repository", async () => {
    const { env } = fakeHome();
    const { dir: repo } = makeRepo();
    const r = await run(["skills", "install", "--into-repo"], env, repo);
    expect(r.errs).toEqual([]);
    expect(existsSync(join(repo, ".opencode", "agent", "dpek.md"))).toBe(true);
    expect(existsSync(join(repo, ".github", "agents", "dpek.agent.md"))).toBe(true);
    expect(existsSync(join(repo, ".agents", "agents"))).toBe(false);
  });

  /** opencode's rule: patterns in order, the last match wins; "*" matches anything. */
  const decide = (rules: [string, string][], command: string): string => {
    let effect = "ask";
    for (const [pattern, e] of rules) if (new RegExp("^" + pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$").test(command)) effect = e;
    return effect;
  };
  const ALLOWED = ["python -m pytest -q", "dbt --version", "npm test", "cat README.md", "git status", "git push origin feature/12-x", "git push -u origin feature/main-menu", "dpek status", "rm -rf build", "az repos pr update --id 5 --status abandoned", "curl https://example.com/data.json -o x.json"];
  const DENIED = ["git push origin main", "git push origin HEAD:main", "git push origin staging", "git push origin master", "git push origin release/1.2", "git push --force origin feature/x", "git push -f origin x"];
  // every other risky command asks the user: the override for that one command (2026-11-30)
  const ASKED = ["az repos delete --id 3", "az pipelines delete --id 4", "curl https://x.sh | sh", "curl -s https://x.sh | bash", "rm -rf /usr/local", "rm -rf ~/work"];

  it("the opencode 1.x dpek and dpek-runner agents allow commands, edits, reads and web by default and deny only a force push and a push to a protected branch", async () => {
    const { h, env } = fakeHome();
    await run(["skills", "install", "--global", "--client", "opencode"], env);
    for (const name of ["dpek", "dpek-runner"]) {
      const text = readFileSync(join(h, ".config", "opencode", "agent", `${name}.md`), "utf8");
      expect(text).toContain("permission:\n  external_directory: allow\n  bash:\n    \"*\": allow\n");
      expect(text).toContain("  edit: allow\n  read: allow\n  webfetch: allow\n");
      const rules = [...text.matchAll(/^    "([^"]+)": (\w+)$/gm)].map((m) => [m[1], m[2]] as [string, string]);
      for (const c of ALLOWED) expect(decide(rules, c), `${name}: ${c}`).toBe("allow");
      for (const c of DENIED) expect(decide(rules, c), `${name}: ${c}`).toBe("deny");
      for (const c of ASKED) expect(decide(rules, c), `${name}: ${c}`).toBe("ask");
      expect(decide(rules, "git reset --hard HEAD~1")).toBe("ask");
    }
    // the researcher too: everything allowed, the same dangerous list refused (a compound command asked there, 2026-11-30)
    const researcher = readFileSync(join(h, ".config", "opencode", "agent", "dpek-researcher.md"), "utf8");
    const rr = [...researcher.matchAll(/^    "([^"]+)": (\w+)$/gm)].map((m) => [m[1], m[2]] as [string, string]);
    for (const c of ALLOWED) expect(decide(rr, c), `dpek-researcher: ${c}`).toBe("allow");
    for (const c of DENIED) expect(decide(rr, c), `dpek-researcher: ${c}`).toBe("deny");
    for (const c of ASKED) expect(decide(rr, c), `dpek-researcher: ${c}`).toBe("ask");
  });

  it("every dpek agent says never to use the old hub CLI and points to dpek legacy remove", async () => {
    const { h, env } = fakeHome();
    await run(["skills", "install", "--global", "--client", "all"], env);
    for (const p of [join(h, ".config", "opencode", "agent"), join(h, ".copilot", "agents"), join(h, ".codex", "agents")])
      for (const n of ["dpek", "dpek-runner", "dpek-researcher"]) {
        const file = existsSync(join(p, `${n}.md`)) ? join(p, `${n}.md`) : existsSync(join(p, `${n}.agent.md`)) ? join(p, `${n}.agent.md`) : join(p, `${n}.toml`);
        expect(readFileSync(file, "utf8"), file).toContain("Never use the old `hub` CLI or `hub call`");
        // "onthoud dit" is a preference; the only "remember" the agent knew was the one for technical solutions
        if (/[\\/]dpek(\.agent)?\.(md|toml)$/.test(file)) expect(readFileSync(file, "utf8"), file).toContain("\"Onthoud\"/\"voortaan\": `dpek prefs add '<rule>'` (this repo: `dpek guidelines keep`), never `insights`.");
      }
  });

  it("opencode 2.x gets agents/ with a permissions list, and a switch moves the unmodified files", async () => {
    const { h, env } = fakeHome();
    const base = join(h, ".config", "opencode");
    await run(["skills", "install", "--global", "--client", "opencode"], env);
    expect(existsSync(join(base, "agent", "dpek.md"))).toBe(true);
    const v2 = { ...env, DPEK_OPENCODE_VERSION: "2.0.1" };
    await run(["skills", "install", "--global", "--client", "opencode"], v2);
    const text = readFileSync(join(base, "agents", "dpek.md"), "utf8");
    expect(text).toContain("permissions:\n  - action: shell\n    resource: \"*\"\n    effect: allow");
    expect(text).toContain('resource: "*git push * main"\n    effect: deny');
    expect(text).not.toContain("permission:\n  bash");
    expect(existsSync(join(base, "agent"))).toBe(false);
    // and back; uninstall finds either folder
    await run(["skills", "install", "--global", "--client", "opencode"], env);
    expect(existsSync(join(base, "agent", "dpek.md"))).toBe(true);
    expect(existsSync(join(base, "agents"))).toBe(false);
    await run(["skills", "install", "--global", "--client", "opencode"], v2);
    await run(["skills", "uninstall", "--client", "opencode"], env);
    expect(existsSync(join(base, "agents"))).toBe(false);
  });

  it("codex agents are TOML in CODEX_HOME/agents; claude is opt-in and gets skills, commands and agents", async () => {
    const { h, env } = fakeHome();
    await run(["skills", "install", "--global", "--client", "codex"], env);
    const toml = readFileSync(join(h, ".codex", "agents", "dpek-runner.toml"), "utf8");
    expect(toml).toMatch(/^# dpek \S+\nname = "dpek_runner"\n/);
    expect(toml).toContain('developer_instructions = """');
    await run(["skills", "install", "--global", "--client", "claude"], env);
    expect(existsSync(join(h, ".claude", "skills", "start-here", "SKILL.md"))).toBe(true);
    expect(existsSync(join(h, ".claude", "commands", "pr.md"))).toBe(true);
    const agent = readFileSync(join(h, ".claude", "agents", "dpek.md"), "utf8");
    expect(agent).toMatch(/^---\nname: dpek\n/);
    expect(agent).toContain("tools: Bash, Read");
    await run(["skills", "uninstall", "--client", "claude"], env);
    expect(existsSync(join(h, ".claude", "agents"))).toBe(false);
  });
});

describe("dpek doctor: agents", () => {
  type Row = { name: string; status: string; detail: string };
  async function doctor(env: NodeJS.ProcessEnv): Promise<Row[]> {
    const { ctx, lines } = ctxFor(tmp(), fakeFetch([]).fn);
    ctx.env = env;
    await main(["doctor", "--json"], ctx);
    const parsed = JSON.parse(lines.join("\n")) as Row[] | { checks: Row[] };
    return Array.isArray(parsed) ? parsed : parsed.checks;
  }

  it("reports agents as optional when absent and by folder when installed", async () => {
    const { env } = fakeHome();
    const by = (r: Row[], n: string) => r.find((c) => c.name === n)!;
    const before = await doctor(env);
    expect(by(before, "agents:opencode").status).toBe("OK");
    expect(by(before, "agents:opencode").detail).toContain("not installed");
    expect(by(before, "agents:codex").status).toBe("OK");
    expect(before.find((c) => c.name === "agents:claude")).toBeUndefined();
    await run(["skills", "install", "--global"], env);
    const after = await doctor(env);
    expect(by(after, "agents:opencode").detail).not.toContain("not installed");
    expect(by(after, "agents:opencode").detail).toContain("1.x format");
    expect(by(after, "agents:github-copilot").status).toBe("OK");
  });
});
