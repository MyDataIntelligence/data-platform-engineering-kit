import { appendFileSync, cpSync, existsSync, linkSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { clientDirs, type Client } from "../src/lib/clients.js";
import { agentEntries, CLI_VERSION_FILE, editedBehind, installedNeverTouch, installEntries, MANIFEST, pluginEntries, readManifest, refreshAfterCliChange, refreshWanted, skillEntries } from "../src/lib/install.js";
import { configFile } from "../src/lib/opencodePermission.js";
import { cliVersion } from "../src/lib/pack.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, tmp } from "./helpers.js";

const { beforeWrite, beforeRename, beforeOpen } = vi.hoisted(() => ({
  beforeWrite: vi.fn(), beforeRename: vi.fn(), beforeOpen: vi.fn(),
}));
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return {
    ...fs,
    writeFileSync: (...args: Parameters<typeof fs.writeFileSync>) => {
      beforeWrite(args[0], fs);
      fs.writeFileSync(...args);
    },
    openSync: (...args: Parameters<typeof fs.openSync>) => {
      beforeOpen(args[0], fs);
      return fs.openSync(...args);
    },
    renameSync: (...args: Parameters<typeof fs.renameSync>) => {
      beforeRename(...args);
      fs.renameSync(...args);
    },
  };
});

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

  it.each(["during OpenCode plugin", "during Codex skills"] as const)("%s: a run after interruption resumes both clients and preserves profile edits", (point) => {
    const { env, h } = world();
    const codex = installedByOld(env, "codex");
    const opencode = installedByOld(env, "opencode", ["team-production"]);
    const pluginDir = join(dirname(opencode.skills), "plugin");
    installEntries(pluginDir, pluginEntries(OLD), OLD);
    const config = configFile(env);
    const settings = '{ "permission": { "bash": "ask" }, "default_agent": "my-agent" }\n';
    writeFileSync(config, settings);
    const edited = join(codex.skills, "pr", "SKILL.md");
    appendFileSync(edited, "\nMy own rule.\n");
    mkdirSync(env.DPEK_CONFIG_HOME!, { recursive: true });
    writeFileSync(join(env.DPEK_CONFIG_HOME!, CLI_VERSION_FILE), `${OLD}\n`);
    const resumed = world();
    const interruptedFile = point === "during OpenCode plugin"
      ? join(pluginDir, "dpek-run-state.js")
      : join(codex.skills, "start-here", "SKILL.md");
    let captured = false;
    beforeWrite.mockImplementation((p) => {
      if (p !== interruptedFile) return;
      captured = true;
      // The exception handler in the original home cannot touch the interrupted state in the copy.
      cpSync(h, resumed.h, { recursive: true });
      throw new Error("interrupted");
    });
    try {
      expect(refreshAfterCliChange(env)).toContain("were not refreshed");
    } finally {
      beforeWrite.mockReset();
    }
    expect(captured).toBe(true);
    const resumedOpencode = clientDirs("opencode", resumed.env, { global: true });
    const resumedCodex = clientDirs("codex", resumed.env, { global: true });
    const resumedPlugins = join(dirname(resumedOpencode.skills), "plugin");
    expect(readManifest(resumedOpencode.skills).version).toBe(NOW);
    expect(readManifest(resumedOpencode.agents!.dir).version).toBe(NOW);
    expect(readManifest(resumedCodex.skills).version).toBe(OLD);
    expect(readManifest(resumedPlugins).version).toBe(point === "during OpenCode plugin" ? OLD : NOW);
    // Mark the copied lock as abandoned, as it would be after the writer's PID exited.
    const lock = join(resumed.env.DPEK_CONFIG_HOME!, CLI_VERSION_FILE + ".lock");
    if (existsSync(lock)) writeFileSync(lock, `${process.pid} 1 abandoned`);
    expect(refreshAfterCliChange(resumed.env) ?? "").toContain("refreshed");
    expect(readManifest(resumedCodex.skills).version).toBe(NOW);
    expect(readManifest(resumedCodex.agents!.dir).version).toBe(NOW);
    expect(readManifest(resumedPlugins).version).toBe(NOW);
    expect(installedNeverTouch(resumed.env)).toEqual(["team-production"]);
    expect(readFileSync(configFile(resumed.env), "utf8")).toBe(settings);
    expect(readFileSync(join(resumedCodex.skills, "pr", "SKILL.md"))).toEqual(readFileSync(edited));
    expect(existsSync(join(resumed.env.DPEK_CONFIG_HOME!, CLI_VERSION_FILE + ".retry.json"))).toBe(false);
    beforeWrite.mockClear();
    expect(refreshAfterCliChange(resumed.env)).toBeUndefined();
    expect(beforeWrite).not.toHaveBeenCalled();
  });

  it("will not begin a refresh if its recovery record is occupied by a protected file", () => {
    const { env, h } = world();
    const d = installedByOld(env, "codex");
    const retry = join(env.DPEK_CONFIG_HOME!, CLI_VERSION_FILE + ".retry.json");
    mkdirSync(dirname(retry), { recursive: true });
    const protectedFile = join(h, "my-notes.json");
    writeFileSync(protectedFile, '{"keep":true}\n');
    linkSync(protectedFile, retry);

    expect(refreshAfterCliChange(env)).toContain("were not refreshed");
    expect(readManifest(d.skills).version).toBe(OLD);
    expect(existsSync(join(env.DPEK_CONFIG_HOME!, CLI_VERSION_FILE))).toBe(false);
    expect(readFileSync(protectedFile, "utf8")).toBe('{"keep":true}\n');
    expect(readFileSync(retry)).toEqual(readFileSync(protectedFile));

    rmSync(retry);
    expect(refreshAfterCliChange(env)).toContain("skills and agents of codex refreshed");
    expect(readManifest(d.skills).version).toBe(NOW);
  });

  it("cleans up an interrupted recovery-record write before touching client files", () => {
    const { env } = world();
    const d = installedByOld(env, "codex");
    beforeWrite.mockImplementation((p, fs: typeof import("node:fs")) => {
      // The write owns the sibling by this point, whether using a path or a descriptor.
      if (typeof p !== "number" && (typeof p !== "string" || !p.includes("cli-version.retry.json."))) return;
      fs.writeFileSync(p, "{", typeof p === "string" ? { flag: "wx" } : undefined);
      throw new Error("ENOSPC");
    });
    try {
      expect(refreshAfterCliChange(env)).toContain("ENOSPC");
    } finally {
      beforeWrite.mockReset();
    }
    expect(readdirSync(env.DPEK_CONFIG_HOME!)).toEqual([]);
    expect(readManifest(d.skills).version).toBe(OLD);
    expect(refreshAfterCliChange(env)).toContain("codex refreshed");
  });

  it("retries a temporarily inaccessible lock and leaves a colliding sibling intact", () => {
    const { env } = world();
    const d = installedByOld(env, "codex");
    let opens = 0;
    let sibling: string | undefined;
    beforeOpen.mockImplementation((p: string, fs: typeof import("node:fs")) => {
      if (p.endsWith(CLI_VERSION_FILE + ".lock") && ++opens === 1) {
        throw Object.assign(new Error("lock busy"), { code: "EACCES" });
      }
      if (p.includes(CLI_VERSION_FILE + ".retry.json.") && p.endsWith(".tmp")) {
        sibling = p;
        fs.writeFileSync(p, "private note", { flag: "wx" });
      }
    });
    try {
      expect(refreshAfterCliChange(env)).toContain("EEXIST");
    } finally {
      beforeOpen.mockReset();
    }
    expect(opens).toBe(2);
    expect(readManifest(d.skills).version).toBe(OLD);
    expect(readFileSync(sibling!, "utf8")).toBe("private note");
    expect(refreshAfterCliChange(env)).toContain("codex refreshed");
    expect(readFileSync(sibling!, "utf8")).toBe("private note");
  });

  it("resumes after the completed stamp cannot be renamed, keeping a post-failure edit", () => {
    const { env } = world();
    const d = installedByOld(env, "codex");
    const dir = env.DPEK_CONFIG_HOME!;
    const stamp = join(dir, CLI_VERSION_FILE);
    mkdirSync(dir, { recursive: true });
    writeFileSync(stamp, `${OLD}\n`);
    beforeRename.mockImplementation((_src, dest) => {
      if (dest === stamp) throw Object.assign(new Error("rename failed"), { code: "EIO" });
    });
    try {
      expect(refreshAfterCliChange(env)).toContain("rename failed");
    } finally {
      beforeRename.mockReset();
    }
    expect(readdirSync(dir).sort()).toEqual([CLI_VERSION_FILE, CLI_VERSION_FILE + ".retry.json"]);
    expect(readFileSync(stamp, "utf8").trim()).toBe(OLD);
    expect(readManifest(d.skills).version).toBe(NOW);
    const skill = join(d.skills, "pr", "SKILL.md");
    appendFileSync(skill, "\nNew local rule.\n");
    const edited = readFileSync(skill);
    // A one-off sharing error on Windows should be retried inside this same invocation.
    beforeRename.mockImplementationOnce((_src, dest) => {
      expect(dest).toBe(stamp + ".retry.json");
      throw Object.assign(new Error("rename busy"), { code: "EBUSY" });
    });
    try {
      expect(refreshAfterCliChange(env)).toContain("codex refreshed");
      expect(beforeRename).toHaveBeenCalledTimes(3);
    } finally {
      beforeRename.mockReset();
    }
    expect(readFileSync(skill)).toEqual(edited);
    expect(readdirSync(dir)).toEqual([CLI_VERSION_FILE]);
    expect(readFileSync(stamp, "utf8").trim()).toBe(NOW);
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

describe("OpenCode watcher dependency during an upgrade", () => {
  it.each(["file", "directory"])("keeps the previous watcher if its new helper is blocked by a user %s", kind => {
    const { env } = world();
    const dir = join(dirname(clientDirs("opencode", env, { global: true }).skills), "plugin");
    const watcher = "dpek-watch.js";
    const helper = "lib/watch-command.mjs";
    const old = "// dpek 0.9.1\nexport const watched = () => undefined;\n";
    installEntries(dir, [{ rel: watcher, content: old }], OLD);
    const previous = readManifest(dir).files[watcher];
    const conflict = join(dir, helper);
    mkdirSync(dirname(conflict), { recursive: true });
    const owned = "// My plugin, leave it alone.\n";
    if (kind === "directory") {
      mkdirSync(conflict);
      writeFileSync(join(conflict, "note.txt"), owned);
    } else writeFileSync(conflict, owned);
    const entries = pluginEntries(NOW, "opencode2");
    const refresh = () => installEntries(dir, entries, NOW);
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(refresh()).toContainEqual({ action: "skipped", path: join(dir, watcher), reason: expect.stringContaining(helper) });
      expect(readFileSync(join(dir, watcher), "utf8")).toBe(old);
      expect(readManifest(dir).files[watcher]).toBe(previous);
      expect(readFileSync(kind === "directory" ? join(conflict, "note.txt") : conflict, "utf8")).toBe(owned);
    }
    rmSync(conflict, { recursive: true });
    expect(refresh()).toContainEqual({ action: "updated", path: join(dir, watcher) });
    expect(readFileSync(join(dir, watcher), "utf8")).toContain("./lib/watch-command.mjs");
    expect(readFileSync(conflict, "utf8")).toContain("export function watched");
    expect(refresh().filter(result => result.action !== "unchanged")).toEqual([]);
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
