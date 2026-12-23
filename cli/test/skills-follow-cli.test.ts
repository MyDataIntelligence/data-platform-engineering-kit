import { appendFileSync, existsSync, linkSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { clientDirs, type Client } from "../src/lib/clients.js";
import { agentEntries, CLI_VERSION_FILE, editedBehind, installedNeverTouch, installEntries, MANIFEST, pluginEntries, readManifest, refreshAfterCliChange, refreshWanted, skillEntries } from "../src/lib/install.js";
import { configFile } from "../src/lib/opencodePermission.js";
import { cliVersion } from "../src/lib/pack.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, tmp } from "./helpers.js";

const OLD = "0.9.1";
const NOW = cliVersion();

function world() {
  const h = tmp("dpek-home-");
  const env: NodeJS.ProcessEnv = { HOME: h, USERPROFILE: h, XDG_CONFIG_HOME: join(h, "config"), DPEK_CONFIG_HOME: join(h, "config", "dpek"), DPEK_OPENCODE_VERSION: "" };
  return { h, env };
}

/** What an install by CLI 0.9.1 left: its skills and agents; its pr skill had a line that today's pack no longer has. */
function installedByOld(env: NodeJS.ProcessEnv, client: Client, neverTouch: string[] = []) {
  const d = clientDirs(client, env, { global: true });
  const entries = skillEntries(OLD).map((e) => (e.rel === "pr/SKILL.md" ? { ...e, content: e.content.replace("\n## Steps\n", "\n## Steps\n\nA step of 0.9.1.\n") } : e));
  expect(entries.find((e) => e.rel === "pr/SKILL.md")!.content).toContain("A step of 0.9.1.");
  installEntries(d.skills, entries, OLD);
  if (d.agents) installEntries(d.agents.dir, agentEntries(d.agents.source, OLD, env, neverTouch), OLD);
  return d;
}

describe("the skills follow the CLI after npm i -g", () => {
  it("the first run of a newer CLI refreshes the skills and agents of the clients that have them, and names the file you edited", () => {
    const { env } = world();
    const d = installedByOld(env, "codex");
    appendFileSync(join(d.skills, "pr", "SKILL.md"), "\nMy own rule.\n", "utf8");

    const line = refreshAfterCliChange(env);
    expect(line).toMatch(new RegExp(`^dpek: dpek 0\\.9\\.1 -> ${NOW.replace(/\./g, "\\.")}: skills and agents of codex refreshed \\(\\d+ files\\); kept 1 file\\(s\\) you edited: codex pr/SKILL\\.md \\(`));
    expect(line).toContain("doctor names a skill among them as edited:<client> while the pack has changes it lacks: dpek skills diff");
    expect(readFileSync(join(d.skills, "start-here", "SKILL.md"), "utf8")).toContain(`<!-- dpek ${NOW} -->`);
    expect(readFileSync(join(d.agents!.dir, "dpek.toml"), "utf8")).toContain(`# dpek ${NOW}`);
    // the edited file is untouched
    const pr = readFileSync(join(d.skills, "pr", "SKILL.md"), "utf8");
    expect(pr).toContain("My own rule.");
    expect(pr).toContain(`<!-- dpek ${OLD} -->`);
    // a client without dpek's files gets none
    expect(existsSync(clientDirs("github-copilot", env, { global: true }).skills)).toBe(false);
    // once per new version
    expect(refreshAfterCliChange(env)).toBeUndefined();
  });

  it("writes only dpek's files: opencode's config stays as it is", () => {
    const { env } = world();
    installedByOld(env, "opencode");
    expect(existsSync(configFile(env))).toBe(false);
    expect(refreshAfterCliChange(env)).toContain("skills and agents of opencode refreshed");
    expect(existsSync(configFile(env))).toBe(false);
  });

  it("says nothing and writes nothing when no client has an older copy, and never in a test of the built CLI", () => {
    const { env } = world();
    expect(refreshAfterCliChange(env)).toBeUndefined();
    const w = world();
    installedByOld(w.env, "codex");
    expect(refreshAfterCliChange({ ...w.env, VITEST: "true" })).toBeUndefined();
    expect(readFileSync(join(clientDirs("codex", w.env, { global: true }).skills, "start-here", "SKILL.md"), "utf8")).toContain(`<!-- dpek ${OLD} -->`);
  });

  it("doctor names an edited skill the pack changed since, until its version is taken or its marker is set to the CLI's", async () => {
    const { env } = world();
    const d = installedByOld(env, "codex");
    appendFileSync(join(d.skills, "pr", "SKILL.md"), "\nMy own rule.\n", "utf8");
    // an edit of a skill whose pack text is the same as in 0.9.1 sits on today's text: not named
    appendFileSync(join(d.skills, "review", "SKILL.md"), "\nMy other rule.\n", "utf8");
    refreshAfterCliChange(env);
    expect(editedBehind(env, "codex")).toEqual([{ rel: "pr/SKILL.md", version: OLD }]);

    const { ctx, lines } = ctxFor(tmp(), fakeFetch([]).fn);
    ctx.env = { ...ctx.env, ...env };
    await main(["doctor", "--json", "--offline"], ctx);
    const edited = (JSON.parse(lines.join("")) as { checks: { name: string; status: string; detail: string; fix?: string }[] }).checks.find((c) => c.name === "edited:codex");
    expect(edited).toEqual({
      name: "edited:codex",
      status: "FIX",
      detail: "1 skill file(s) you edited stay at an older dpek while the pack changed them: pr/SKILL.md (dpek 0.9.1)",
      fix: `ask the user: keep the edit (add what 'dpek skills diff --client codex' shows, set the file's marker to dpek ${NOW}, then 'dpek skills update') or take the pack's version (delete the file, then 'dpek skills update')`,
    });
    const file = join(d.skills, "pr", "SKILL.md");
    writeFileSync(file, readFileSync(file, "utf8").replace(`<!-- dpek ${OLD} -->`, `<!-- dpek ${NOW} -->`), "utf8");
    expect(editedBehind(env, "codex")).toEqual([]);
    // the next release does not change this file in the pack: the edit you brought up to date is not named again
    const [a, b, c] = NOW.split(/[.-]/).map(Number);
    const NEXT = `${a}.${b}.${c + 1}`;
    expect(await main(["skills", "update", "--client", "codex"], ctx)).toBe(0);
    expect(readFileSync(file, "utf8")).toContain("My own rule.");
    expect(editedBehind(env, "codex", NEXT)).toEqual([]);
  });

  it("an uninstall that kept an edited file is not undone by the next run (live: 86 files back after skills uninstall)", async () => {
    const { env } = world();
    const d = installedByOld(env, "codex");
    appendFileSync(join(d.skills, "pr", "SKILL.md"), "\nMy own rule.\n", "utf8");
    const { ctx } = ctxFor(tmp(), fakeFetch([]).fn);
    ctx.env = { ...ctx.env, ...env };
    expect(await main(["skills", "uninstall", "--client", "codex"], ctx)).toBe(0);
    expect(existsSync(join(d.skills, "pr", "SKILL.md"))).toBe(true);
    // the first run of this CLI: no stamp yet
    expect(refreshAfterCliChange(env)).toBeUndefined();
    expect(existsSync(join(d.skills, "start-here", "SKILL.md"))).toBe(false);
  });

  it("runs after a command typed by hand, not after skills, update, a dry run, help, --json or --auto", () => {
    expect(refreshWanted(["recent"])).toBe(true);
    expect(refreshWanted(["pr", "create"])).toBe(true);
    for (const argv of [["skills", "uninstall"], ["skills", "update"], ["update", "--after", "0.9.1"], ["pr", "create", "--dry-run"], ["pr", "--help"], ["help"], ["status", "--json"], ["chats", "close-idle", "--auto"], ["--version"], []])
      expect(refreshWanted(argv), argv.join(" ")).toBe(false);
  });

  it("keeps the never-touch rules of the installed opencode agents when it runs outside the team's repository", () => {
    const { env } = world();
    const d = installedByOld(env, "opencode", ["ws-prd-test"]);
    const agent = join(d.agents!.dir, "dpek.md");
    expect(readFileSync(agent, "utf8")).toContain('"*ws-prd-test*": deny');
    expect(installedNeverTouch(env)).toEqual(["ws-prd-test"]);
    expect(refreshAfterCliChange(env)).toContain("skills and agents of opencode refreshed");
    const text = readFileSync(agent, "utf8");
    expect(text).toContain(`<!-- dpek ${NOW} -->`);
    expect(text).toContain('"*ws-prd-test*": deny');
  });

  it("a refresh that fails says so in one line, and the next run tries again", () => {
    const { env } = world();
    const d = installedByOld(env, "codex");
    // a folder where dpek's agent file was: reading it fails
    const agent = join(d.agents!.dir, "dpek.toml");
    rmSync(agent);
    mkdirSync(agent);
    const line = refreshAfterCliChange(env);
    expect(line).toMatch(new RegExp(`^dpek: the skills and agents of codex were not refreshed to ${NOW.replace(/\./g, "\\.")} \\(.+\\): run 'dpek skills update'$`));
    expect(existsSync(join(env.DPEK_CONFIG_HOME!, CLI_VERSION_FILE))).toBe(false);
    // The failed agent is intentionally preserved, but the other groups/files have made progress.
    expect(readManifest(d.skills).version).toBe(NOW);
    expect(readManifest(d.agents!.dir).version).toBe(NOW);
    rmSync(agent, { recursive: true });
    expect(refreshAfterCliChange(env)).toContain("skills and agents of codex refreshed");
    expect(readFileSync(agent, "utf8")).toContain(`# dpek ${NOW}`);
    expect(refreshAfterCliChange(env)).toBeUndefined();
  });

  it("retries a command manifest path conflict even after every readable manifest is current", () => {
    const { env } = world();
    const d = installedByOld(env, "codex");
    expect(d.commands).toBeDefined();
    const manifest = join(d.commands!.dir, MANIFEST);
    mkdirSync(manifest, { recursive: true });
    writeFileSync(join(manifest, "notes.txt"), "keep");
    expect(refreshAfterCliChange(env)).toContain(`were not refreshed to ${NOW}`);
    expect(readManifest(d.skills).version).toBe(NOW);
    expect(readManifest(d.agents!.dir).version).toBe(NOW);
    expect(readFileSync(join(manifest, "notes.txt"), "utf8")).toBe("keep");
    rmSync(manifest, { recursive: true });
    expect(refreshAfterCliChange(env)).toContain("skills and agents of codex refreshed");
    expect(readManifest(d.commands!.dir).version).toBe(NOW);
    expect(refreshAfterCliChange(env)).toBeUndefined();
  });

  it("finds a previously installed client if start-here is a directory and retries after repair", () => {
    const { env } = world();
    const d = installedByOld(env, "codex");
    const start = join(d.skills, "start-here", "SKILL.md");
    rmSync(start);
    mkdirSync(start);
    expect(refreshAfterCliChange(env)).toContain(`were not refreshed to ${NOW}`);
    expect(readManifest(d.skills).version).toBe(NOW);
    rmSync(start, { recursive: true });
    expect(refreshAfterCliChange(env)).toContain("skills and agents of codex refreshed");
    expect(readFileSync(start, "utf8")).toContain(`<!-- dpek ${NOW} -->`);
  });

  it("a linked file is an intentional protected skip, with no pending refresh", () => {
    const { env, h } = world();
    const d = installedByOld(env, "codex");
    const file = join(d.agents!.dir, "dpek.toml");
    const saved = readFileSync(file, "utf8");
    const outside = join(h, "protected.toml");
    linkSync(file, outside);
    const line = refreshAfterCliChange(env);
    expect(line).toContain("skipped 1 protected or existing path(s)");
    expect(line).toContain("linked file or directory; left alone");
    expect(readFileSync(outside, "utf8")).toBe(saved);
    expect(readFileSync(file, "utf8")).toBe(saved);
    expect(refreshAfterCliChange(env)).toBeUndefined();
  });

  it("preserves the former agents and reports a partial refresh for a deliberately linked replacement directory", () => {
    const { env, h } = world();
    const d = installedByOld(env, "opencode");
    const previous = join(d.agents!.dir, "dpek.md");
    const before = readFileSync(previous, "utf8");
    const next = { ...env, DPEK_OPENCODE_VERSION: "2.6.1" };
    const external = join(h, "protected-agents");
    mkdirSync(external);
    symlinkSync(external, clientDirs("opencode", next, { global: true }).agents!.dir, process.platform === "win32" ? "junction" : "dir");
    const line = refreshAfterCliChange(next);
    expect(line).toContain("partially refreshed (previous agents kept)");
    expect(readFileSync(previous, "utf8")).toBe(before);
    expect(existsSync(join(external, "dpek.md"))).toBe(false);
    expect(refreshAfterCliChange(next)).toBeUndefined();
  });

  it("does not undo an uninstall performed after a partial refresh", async () => {
    const { env } = world();
    const d = installedByOld(env, "codex");
    const agent = join(d.agents!.dir, "dpek.toml");
    rmSync(agent);
    mkdirSync(agent);
    appendFileSync(join(d.skills, "pr", "SKILL.md"), "\nMy own rule.\n");
    expect(refreshAfterCliChange(env)).toContain(`were not refreshed to ${NOW}`);
    const { ctx } = ctxFor(tmp(), fakeFetch([]).fn);
    ctx.env = env;
    expect(await main(["skills", "uninstall", "--client", "codex"], ctx)).toBe(0);
    rmSync(agent, { recursive: true });
    expect(refreshAfterCliChange(env)).toBeUndefined();
    expect(existsSync(join(d.skills, "start-here", "SKILL.md"))).toBe(false);
    expect(readFileSync(join(d.skills, "pr", "SKILL.md"), "utf8")).toContain("My own rule.");
    expect(existsSync(agent)).toBe(false);
  });
});

describe("a pack that misses a folder", () => {
  it("is an error, never an empty list that deletes the installed files (live: 'removed 10' agents, exit 0)", () => {
    const { env } = world();
    const d = installedByOld(env, "codex");
    expect(() => agentEntries("no-such-folder" as never, NOW, env, [])).toThrow(/the bundled agents are missing from this installation \(agents\/no-such-folder\); reinstall with 'npm i -g /);
    expect(() => pluginEntries(NOW, "no-such-folder" as never)).toThrow(/the bundled plugins are missing/);
    expect(() => installEntries(d.agents!.dir, [], NOW)).toThrow(/nothing to install into .* while dpek installed \d+ file\(s\) there/);
    expect(readFileSync(join(d.agents!.dir, "dpek.toml"), "utf8")).toContain(`# dpek ${OLD}`);
  });
});
