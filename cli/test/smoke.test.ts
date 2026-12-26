import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { makeRepo, tmp, write } from "./helpers.js";

const cli = join(dirname(fileURLToPath(import.meta.url)), "..");
// the package as npm packs it, built in a temp folder
const pkg = tmp("dpek-smoke-pkg-");
const bin = join(pkg, "dist", "cli.js");
const version = (JSON.parse(readFileSync(join(cli, "package.json"), "utf8")) as { version: string }).version;
// the build of this checkout as it was before this file ran (undefined when there is none): a linked dpek or the VS Code bar uses it
const built = () => [statSync(join(cli, "dist", "cli.js"), { throwIfNoEntry: false })?.mtimeMs, statSync(join(cli, "pack"), { throwIfNoEntry: false })?.birthtimeMs];
const builtBefore = built();

beforeAll(() => {
  copyFileSync(join(cli, "package.json"), join(pkg, "package.json"));
  for (const [script, out] of [["bundle.mjs", "dist"], ["copy-pack.mjs", "pack"]]) {
    const r = spawnSync(process.execPath, [join(cli, "scripts", script), "--out", join(pkg, out)], { cwd: cli, encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
  }
});

/**
 * Every home the CLI reads, in a temp folder: the built CLI never sees the developer's own settings, skills or sign-ins.
 * DPEK_OPENCODE_VERSION empty and DPEK_SONAR_CLI on a file that is not there keep it from starting the developer's opencode
 * and SonarQube CLI, which it would otherwise find on PATH.
 */
function homes(): Record<string, string> {
  const h = tmp("dpek-smoke-");
  return {
    HOME: h,
    USERPROFILE: h,
    APPDATA: join(h, "AppData", "Roaming"),
    LOCALAPPDATA: join(h, "AppData", "Local"),
    XDG_CONFIG_HOME: join(h, ".config"),
    XDG_DATA_HOME: join(h, ".local", "share"),
    XDG_STATE_HOME: join(h, ".local", "state"),
    XDG_CACHE_HOME: join(h, ".cache"),
    DPEK_HOME: join(h, ".dpek"),
    DPEK_CONFIG_HOME: join(h, ".config", "dpek"),
    DPEK_LEARN_HOME: join(h, ".dpek", "learn"),
    OPENCODE_CONFIG_DIR: join(h, ".config", "opencode"),
    CODEX_HOME: join(h, ".codex"),
    COPILOT_HOME: join(h, ".copilot"),
    CLAUDE_CONFIG_DIR: join(h, ".claude"),
    AZURE_CONFIG_DIR: join(h, ".azure"),
    DPEK_OPENCODE_VERSION: "",
    DPEK_SONAR_CLI: join(h, "no-sonar", "sonar.exe"),
  };
}
const home = homes();

type PackManifest = { filename: string; files: { path: string }[] };
let packed: PackManifest | undefined;
function archive(): PackManifest {
  if (!packed) {
    const npm = { ...process.env, ...home, npm_config_cache: join(home.HOME, "npm-cache"),
      npm_config_userconfig: join(home.HOME, "user.npmrc"), npm_config_globalconfig: join(home.HOME, "global.npmrc"),
      npm_config_offline: "true", npm_config_update_notifier: "false" };
    const r = spawnSync("npm", ["pack", "--json", "--ignore-scripts"], { cwd: pkg, encoding: "utf8", shell: true, env: npm });
    expect(r.status, r.stderr).toBe(0);
    packed = JSON.parse(r.stdout)[0] as PackManifest;
  }
  return packed;
}

const run = (args: string[], cwd: string, env: Record<string, string> = {}) =>
  spawnSync(process.execPath, [bin, ...args], { cwd, encoding: "utf8", env: { ...process.env, ...home, ...env } });

/** Runs the built CLI and closes the reading end of its stdout, at once or after the first chunk (what `| head` does). */
function runClosingStdout(args: string[], cwd: string, when: "atOnce" | "afterFirstChunk"): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve) => {
    const home = tmp("dpek-smoke-home-");
    const c = spawn(process.execPath, [bin, ...args], { cwd, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, DPEK_HOME: home, DPEK_CONFIG_HOME: home, DPEK_REPEAT_FILE: join(home, "repeat.json") } });
    let stderr = "";
    c.stderr.on("data", (d) => (stderr += String(d)));
    if (when === "atOnce") c.stdout.destroy();
    else c.stdout.once("data", () => c.stdout.destroy());
    c.on("close", (code) => resolve({ code, stderr }));
  });
}

describe("built cli", () => {
  it("is built in a temp folder: the dist/ and pack/ of this checkout stay as they were, in use while the tests run", () => {
    expect(built()).toEqual(builtBefore);
  });

  it("prints the package.json version, not a hard-coded one", () => {
    const r = run(["--version"], cli);
    expect(r.stdout.trim()).toBe(version);
    expect(run(["--help"], cli).stdout).toContain(`dpek ${version}:`);
  });

  it("a reader that is already gone (a closed pipe) is no crash: no stack trace, the command's own exit code", async () => {
    const r = await runClosingStdout(["--version"], cli, "atOnce");
    expect(r.stderr).toBe("");
    expect(r.code).toBe(0);
  });

  it("a long answer piped to a reader that stops after the first chunk (| head): the rest is dropped, the exit code stays", async () => {
    const dir = tmp("dpek-smoke-pipe-");
    // 1000 unknown keys: about 300 KB of problem lines, more than a pipe holds
    writeFileSync(join(dir, "big.yaml"), Array.from({ length: 1000 }, (_, i) => `unknownKey${i}: 1`).join("\n") + "\n");
    const whole = run(["team", "validate", "--file", "big.yaml"], dir);
    expect(whole.stdout.length).toBeGreaterThan(200_000);
    expect(whole.status).toBe(1);
    const r = await runClosingStdout(["team", "validate", "--file", "big.yaml"], dir, "afterFirstChunk");
    expect(r.stderr).not.toMatch(/EPIPE|Unhandled|node:events/);
    expect(r.stderr.trim().split("\n")).toEqual(["dpek: 1000 error(s) in big.yaml (listed above): fix them, then run dpek team validate again"]);
    expect(r.code).toBe(1);
  });

  it("is one bundle: a start opens dist/cli.js and dist/run.js only, a command's code is inside run.js", () => {
    const js = (readdirSync(join(pkg, "dist"), { recursive: true }) as string[]).map((f) => f.split(sep).join("/")).filter((f) => f.endsWith(".js")).sort();
    expect(js).toEqual(["cli.js", "run.js", "tools/lintSkills.js"]);
    expect(readFileSync(join(pkg, "dist", "run.js"), "utf8")).toContain('import("tedious")'); // only the SQL commands load it
  });

  it("doctor --json works in a temp repository and reads the homes it is given, not the developer's own", () => {
    const { dir } = makeRepo();
    // skills only this test world has: doctor finds them when it looks in the given home
    write(home.CODEX_HOME, "skills/start-here/SKILL.md", `<!-- dpek ${version} -->\n`);
    // --offline: the synthetic PAT is not offered to the real Azure DevOps
    const r = run(["doctor", "--json", "--offline"], dir, { DPEK_ADO_PAT: "synthetic" });
    expect(r.status).toBe(0);
    const j = JSON.parse(r.stdout) as { checks: { name: string; status: string; detail: string }[] };
    expect(j.checks.find((c) => c.name === "auth")?.status).toBe("OK");
    expect(j.checks.find((c) => c.name === "team.yaml")?.status).toBe("OK"); // no team.yaml is no task: defaults, setup only on request
    const codex = j.checks.find((c) => c.name === "skills:codex");
    expect(codex?.status).toBe("OK");
    expect(codex?.detail).toContain(join(home.CODEX_HOME, "skills")); // the wording itself is doctor.test.ts's
    // the other clients have nothing in this home, whatever the developer installed in the real one
    for (const c of ["opencode", "github-copilot"]) expect(j.checks.find((x) => x.name === `skills:${c}`)).toMatchObject({ status: "FIX", detail: "dpek skills not installed" });
    // nor the developer's SonarQube CLI and its sign-in: doctor starts it when it is on PATH and reports it
    expect(j.checks.find((c) => c.name === "sonar")).toBeUndefined();
  });

  it("npm pack lists the bundled skills and commands", () => {
    const files = archive().files.map((f) => f.path.replace(/\\/g, "/"));
    expect(files).toContain("pack/skills/start-here/SKILL.md");
    expect(files).toContain("pack/skills/_shared/references/team.schema.yaml");
    expect(files).toContain("pack/commands/opencode/pr.md");
    expect(files).toContain("pack/team-pack/.agents/skills/_shared/references/team.yaml");
    expect(files).toContain("pack/CHANGELOG.md");
    // one file per folder the installer copies from: a folder missing from the package would leave colleagues without it
    for (const f of ["pack/agents/opencode/dpek.md", "pack/agents/opencode2/dpek.md", "pack/agents/copilot/dpek.agent.md", "pack/agents/codex/dpek.toml", "pack/agents/claude/dpek.md", "pack/plugins/opencode/dpek-run-state.js", "pack/plugins/opencode2/dpek-run-state.js", "pack/extras/i-have-adhd/LICENSE", "pack/guidelines/python.md", "pack/prompts/story-run.md", "pack/commands/copilot/pr.prompt.md"]) expect(files, f).toContain(f);
    expect(files).toContain("dist/cli.js");
  });
  it("resumes a postponed agent refresh on a normal invocation of the packed CLI", () => {
    const target = tmp("dpek-smoke-extracted-");
    const extracted = spawnSync("tar", ["-xzf", join(pkg, archive().filename), "-C", target], { encoding: "utf8" });
    expect(extracted.status, extracted.stderr).toBe(0);
    const app = join(target, "package");
    const meta = join(app, "package.json");
    const packageJson = readFileSync(meta, "utf8");
    const profile = homes();
    const env: NodeJS.ProcessEnv = { ...process.env, ...profile, CI: "true" };
    delete env.VITEST; // exercise production startup maintenance
    const invoke = (...args: string[]) => {
      const result = spawnSync(process.execPath, [join(app, "dist", "cli.js"), ...args], { cwd: target, encoding: "utf8", env });
      expect(result.status, result.stderr).toBe(0);
      return result.stderr;
    };
    // Seed a prior version using this archive's own installer, with no registry or historical package.
    const old = "0.0.0";
    writeFileSync(meta, JSON.stringify({ ...JSON.parse(packageJson), version: old }));
    invoke("skills", "install", "--client", "codex");
    invoke("prefs", "list");
    writeFileSync(meta, packageJson);

    const stamp = join(profile.DPEK_CONFIG_HOME, "cli-version");
    const pending = stamp + ".retry.json";
    const agent = join(profile.CODEX_HOME, "agents", "dpek.toml");
    const edited = join(profile.CODEX_HOME, "skills", "pr", "SKILL.md");
    const userContent = readFileSync(edited, "utf8") + "\nA local preference.\n";
    writeFileSync(edited, userContent);
    expect(readFileSync(stamp, "utf8").trim()).toBe(old);
    expect(readFileSync(agent, "utf8")).toContain(`# dpek ${old}`);
    rmSync(agent);
    mkdirSync(agent); // an existing directory at the managed path postpones this file
    expect(invoke("prefs", "list")).toContain("were not refreshed");
    expect(readFileSync(stamp, "utf8").trim()).toBe(old);
    expect(existsSync(pending)).toBe(true);
    rmSync(agent, { recursive: true });

    expect(invoke("prefs", "list")).toContain("skills and agents of codex refreshed");
    expect(readFileSync(agent, "utf8")).toContain(`# dpek ${version}`);
    expect(readFileSync(edited, "utf8")).toBe(userContent);
    expect(readFileSync(stamp, "utf8").trim()).toBe(version);
    expect(existsSync(pending)).toBe(false);
    expect(invoke("prefs", "list")).toBe("");
  });
});

describe("dpek <command> --help", () => {
  it("prints one-line usage instead of an option error (cherry-pick, comments, story)", async () => {
    const { main, commands } = await import("../src/router.js");
    const out: string[] = [];
    const ctx = { cwd: ".", env: {}, out: (l: string) => out.push(l), err: () => {} } as never;
    for (const name of Object.keys(commands).filter((c) => c !== "fabric")) expect(await main([name, "--help"], ctx)).toBe(0);
    expect(out.join("\n")).toContain("dpek test changed");
    expect(out.join("\n")).toContain("--replies-file");
    expect(out.join("\n")).toContain("--summary-text");
  });
});
