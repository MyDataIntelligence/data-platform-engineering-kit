import { createHash } from "node:crypto";
import { existsSync, linkSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { clientDirs, opencodeAgentSource } from "../src/lib/clients.js";
import { installClients, installEntries, MANIFEST, uninstallDir } from "../src/lib/install.js";
import { managedRelativePath } from "../src/lib/installPath.js";
import { diffClient } from "../src/lib/skillsDiff.js";
import { sweepRetired } from "../src/lib/retiredSkills.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, tmp } from "./helpers.js";
import { skillsPattern } from "../src/lib/opencodePermission.js";
import * as notifySetup from "../src/lib/notifySetup.js";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const put = (file: string, text: string) => {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, text, "utf8");
};
const read = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const entries = [{ rel: "pr/SKILL.md", content: "old content\n" }];
const newer = [{ rel: "pr/SKILL.md", content: "new content\n" }];
function home() {
  const h = tmp("dpek-install-");
  const env = { HOME: h, USERPROFILE: h, DPEK_CONFIG_HOME: join(h, ".config", "dpek"), DPEK_HOME: join(h, ".dpek"), DPEK_OPENCODE_VERSION: "2.6.1" };
  const base = join(h, ".config", "opencode");
  return { h, env, base, config: join(base, "opencode.json") };
}
async function run(args: string[], env: NodeJS.ProcessEnv, dir = tmp()) {
  const { ctx, lines, errs } = ctxFor(dir, fakeFetch([]).fn);
  ctx.env = env;
  const code = await main(args, ctx);
  return { code, out: lines.join("\n"), errs };
}
const dirLink = (target: string, link: string) => symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");

describe("install/upgrade: managed boundaries", () => {
  it.each(["../guard.md", "..\\guard.md", "/guard.md", "C:\\guard.md", "C:/guard.md", "foo/../guard", "foo/.. /guard", "foo//guard", "foo/guard:stream", "NUL.txt"])("refuses a nonportable manifest path %s", (rel) => {
    expect(managedRelativePath(rel)).toBe(false);
  });

  it("update and uninstall cannot follow manifest entries outside their managed directory", () => {
    const directory = tmp();
    const root = join(directory, "skills");
    const outside = join(directory, "guard.md");
    put(outside, "private file\n");
    installEntries(root, entries, "1.2.1");
    const insertBad = () => {
      const manifest = read(join(root, MANIFEST));
      manifest.files["../guard.md"] = sha("private file\n");
      manifest.files["..\\guard.md"] = sha("private file\n");
      put(join(root, MANIFEST), JSON.stringify(manifest));
    };
    insertBad();
    expect(installEntries(root, newer, "1.3.0").filter(r => r.action === "skipped")).toHaveLength(2);
    expect(readFileSync(outside, "utf8")).toBe("private file\n");
    expect(readFileSync(join(root, entries[0].rel), "utf8")).toBe(newer[0].content);
    insertBad();
    expect(uninstallDir(root).filter(r => r.action === "skipped")).toHaveLength(2);
    expect(readFileSync(outside, "utf8")).toBe("private file\n");
    expect(existsSync(join(root, entries[0].rel))).toBe(false);
  });

  it("a linked managed subdirectory or root is not created in or removed (Windows junctions too)", () => {
    const dir = tmp();
    const root = join(dir, "skills");
    const external = join(dir, "outside");
    mkdirSync(external);
    installEntries(root, entries, "1.2.1");
    rmSync(join(root, "pr"), { recursive: true });
    dirLink(external, join(root, "pr"));
    expect(installEntries(root, newer, "1.3.0")).toMatchObject([{ action: "skipped", reason: expect.stringContaining("linked") }]);
    expect(existsSync(join(external, "SKILL.md"))).toBe(false);
    put(join(external, "SKILL.md"), entries[0].content);
    expect(uninstallDir(root)).toMatchObject([{ action: "skipped" }]);
    expect(readFileSync(join(external, "SKILL.md"), "utf8")).toBe(entries[0].content);
    const linkedRoot = join(dir, "linked-skills");
    dirLink(external, linkedRoot);
    expect(installEntries(linkedRoot, newer, "1.3.0")).toMatchObject([{ action: "skipped" }]);
    expect(uninstallDir(linkedRoot)).toMatchObject([{ action: "skipped" }]);
    expect(existsSync(join(external, MANIFEST))).toBe(false);
  });

  it("a directory on a file path is skipped without losing the manifest for other files", () => {
    const dir = tmp();
    const root = join(dir, "skills");
    const a = { rel: "a.md", content: "a" };
    const b = { rel: "b.md", content: "b" };
    put(join(root, "b.md", "notes.txt"), "keep");
    expect(installEntries(root, [a, b], "1.3.0")).toMatchObject([
      { action: "created" }, { action: "skipped", reason: "not a regular file" },
    ]);
    expect(read(join(root, MANIFEST)).files).toEqual({ "a.md": sha("a") });
    expect(uninstallDir(root)).toMatchObject([{ action: "removed", path: join(root, "a.md") }]);
    expect(readFileSync(join(root, "b.md", "notes.txt"), "utf8")).toBe("keep");
    rmSync(join(root, "b.md"), { recursive: true });
    installEntries(root, [a, b], "1.3.0");
    rmSync(join(root, "b.md"));
    put(join(root, "b.md", "notes.txt"), "again");
    expect(installEntries(root, [a], "1.3.0").find(r => r.action === "skipped")).toMatchObject({ path: join(root, "b.md") });
    expect(uninstallDir(root).find(r => r.action === "skipped")).toMatchObject({ path: join(root, "b.md") });
    expect(read(join(root, MANIFEST)).files).toEqual({ "b.md": sha("b") });
    expect(readFileSync(join(root, "b.md", "notes.txt"), "utf8")).toBe("again");
  });

  it("a directory on the manifest path blocks installation and uninstall", () => {
    const root = join(tmp(), "skills");
    put(join(root, MANIFEST, "notes.txt"), "keep");
    expect(installEntries(root, entries, "1.3.0")).toMatchObject([{ action: "skipped", path: join(root, MANIFEST) }]);
    expect(uninstallDir(root)).toMatchObject([{ action: "skipped", path: join(root, MANIFEST) }]);
    expect(existsSync(join(root, "pr"))).toBe(false);
    expect(readFileSync(join(root, MANIFEST, "notes.txt"), "utf8")).toBe("keep");
  });

  it("a hard-linked file and manifest are kept, even when their bytes match", () => {
    const dir = tmp();
    const root = join(dir, "skills");
    installEntries(root, entries, "1.2.1");
    const file = join(root, entries[0].rel);
    const outside = join(dir, "outside.md");
    linkSync(file, outside);
    expect(installEntries(root, newer, "1.3.0")).toMatchObject([{ action: "skipped" }]);
    expect(uninstallDir(root)).toMatchObject([{ action: "skipped" }]);
    expect(readFileSync(outside, "utf8")).toBe(entries[0].content);
    const manifest = join(root, MANIFEST);
    const outsideManifest = join(dir, "outside-manifest.json");
    linkSync(manifest, outsideManifest);
    const saved = readFileSync(outsideManifest, "utf8");
    expect(installEntries(root, newer, "1.3.0")).toMatchObject([{ action: "skipped" }]);
    expect(uninstallDir(root)).toMatchObject([{ action: "skipped" }]);
    expect(readFileSync(outsideManifest, "utf8")).toBe(saved);
  });

  it.skipIf(process.platform === "win32")("a symbolic link is never followed during update or uninstall", () => {
    const dir = tmp();
    const root = join(dir, "skills");
    installEntries(root, entries, "1.2.1");
    const file = join(root, entries[0].rel);
    const outside = join(dir, "outside.md");
    put(outside, entries[0].content);
    rmSync(file);
    symlinkSync(outside, file, "file");
    expect(installEntries(root, newer, "1.3.0")).toMatchObject([{ action: "skipped" }]);
    expect(uninstallDir(root)).toMatchObject([{ action: "skipped" }]);
    expect(readFileSync(outside, "utf8")).toBe(entries[0].content);
  });

  it("diff never reads through a linked managed file and retired sweep leaves linked folders alone", async () => {
    const t = home();
    await run(["skills", "install", "--client", "codex"], t.env);
    const skills = clientDirs("codex", t.env, { global: true }).skills;
    const file = join(skills, "pr", "SKILL.md");
    const privateFile = join(t.h, "private.md");
    put(privateFile, "Private text outside skills.\n");
    rmSync(file);
    linkSync(privateFile, file);
    const diff = diffClient(t.env, "codex", { global: true });
    expect(diff.find(r => r.rel === "pr/SKILL.md")).toMatchObject({ state: "edited", diff: [expect.stringContaining("linked")] });
    expect(JSON.stringify(diff)).not.toContain("Private text");
    const outside = join(t.h, "retired-outside");
    put(join(outside, "SKILL.md"), "<!-- dpek 1.2.1 -->\nold\n");
    dirLink(outside, join(skills, "resume"));
    expect(sweepRetired(skills).kept).toMatchObject([{ name: "resume", reason: expect.stringContaining("linked") }]);
    expect(existsSync(join(outside, "SKILL.md"))).toBe(true);
  });
});

describe("install/upgrade: preserve user decisions", () => {
  it("a normal reinstall outside the team's folder keeps all installed never-touch guards", async () => {
    const t = home();
    const guard = "test-never-touch-workspace";
    installClients(["opencode"], t.env, { global: true, neverTouch: [guard] });
    const result = await run(["skills", "install", "--client", "opencode"], t.env);
    expect(result.code).toBe(0);
    const file = join(t.base, "agents", "dpek.md");
    expect(readFileSync(file, "utf8")).toContain(`resource: "*${guard}*"\n    effect: deny`);
    expect(read(t.config).permission.bash[`*${guard}*`]).toBe("deny");
  });

  it.each([["1.19.6", "2.6.1", "agent", "agents", "opencode2"], ["2.6.1", "1.19.6", "agents", "agent", "opencode"]])(
    "keeps the active format %s -> %s with an edited former agent when opencode leaves PATH",
    async (from, to, oldDir, newDir, source) => {
      const t = home();
      await run(["skills", "install", "--client", "opencode"], { ...t.env, DPEK_OPENCODE_VERSION: from });
      const old = join(t.base, oldDir, "dpek.md");
      const edited = readFileSync(old, "utf8") + "\nUser rule.\n";
      put(old, edited);
      await run(["skills", "update", "--client", "opencode"], { ...t.env, DPEK_OPENCODE_VERSION: to });
      const unknown = { ...t.env, DPEK_OPENCODE_VERSION: "" };
      expect(opencodeAgentSource(unknown)).toBe(source);
      // A release from before the format record: count the actual intact files.
      rmSync(join(t.base, ".dpek-agent-format"));
      expect(opencodeAgentSource(unknown)).toBe(source);
      await run(["skills", "update", "--client", "opencode"], unknown);
      expect(readFileSync(old, "utf8")).toBe(edited);
      expect(existsSync(join(t.base, newDir, "dpek-runner.md"))).toBe(true);
      expect(existsSync(join(t.base, "plugins", "dpek", "tui.tsx"))).toBe(source === "opencode2");
    },
  );

  it.each([
    ["1.19.6", "2.6.1", "agent", "agents", "opencode", "opencode2"],
    ["2.6.1", "1.19.6", "agents", "agent", "opencode2", "opencode"],
  ])("keeps the previous agents and unknown-version fallback during a blocked migration %s -> %s", async (from, to, oldDir, newDir, previousSource, nextSource) => {
    const t = home();
    const previousEnv = { ...t.env, DPEK_OPENCODE_VERSION: from };
    const nextEnv = { ...t.env, DPEK_OPENCODE_VERSION: to };
    const unknown = { ...t.env, DPEK_OPENCODE_VERSION: "" };
    await run(["skills", "install", "--client", "opencode", "--default-agent", "off"], previousEnv);
    const old = join(t.base, oldDir);
    const target = join(t.base, newDir);
    const oldMain = readFileSync(join(old, "dpek.md"), "utf8");
    const oldManifest = readFileSync(join(old, MANIFEST), "utf8");
    // Upgrades from releases without a format record must also retain the previous format after a partial installation.
    rmSync(join(t.base, ".dpek-agent-format"));
    // A linked target root cannot be written (a junction on Windows).
    const external = join(t.h, "external-agents");
    mkdirSync(external);
    dirLink(external, target);
    let result = await run(["skills", "install", "--client", "opencode", "--default-agent", "on"], nextEnv);
    expect(result.out).toContain("previous agents kept");
    expect(readFileSync(join(old, "dpek.md"), "utf8")).toBe(oldMain);
    expect(readFileSync(join(old, MANIFEST), "utf8")).toBe(oldManifest);
    expect(existsSync(join(external, "dpek.md"))).toBe(false);
    expect(read(t.config).default_agent).toBeUndefined();
    expect(opencodeAgentSource(unknown)).toBe(previousSource);
    rmSync(target);
    // A directory at one expected worker path produces a partial set and must still block cleanup and default activation.
    put(join(target, "dpek-runner.md", "notes.txt"), "keep");
    result = await run(["skills", "update", "--client", "opencode"], nextEnv);
    expect(result.out).toContain("previous agents kept");
    expect(existsSync(join(target, "dpek.md"))).toBe(true);
    expect(readFileSync(join(old, MANIFEST), "utf8")).toBe(oldManifest);
    expect(read(t.config).default_agent).toBeUndefined();
    expect(opencodeAgentSource(unknown)).toBe(previousSource);
    expect(readFileSync(join(target, "dpek-runner.md", "notes.txt"), "utf8")).toBe("keep");
    rmSync(join(target, "dpek-runner.md"), { recursive: true });
    // The dry-run plans the now-possible migration while leaving both formats and settings unchanged.
    await run(["skills", "install", "--client", "opencode", "--dry-run"], nextEnv);
    expect(existsSync(join(old, "dpek.md"))).toBe(true);
    expect(existsSync(join(target, "dpek-runner.md"))).toBe(false);
    expect(read(t.config).default_agent).toBeUndefined();
    expect(opencodeAgentSource(unknown)).toBe(previousSource);
    // A succeeding retry completes the replacement and can clean up the old set, remember the new format, and set the default.
    await run(["skills", "install", "--client", "opencode"], nextEnv);
    expect(existsSync(join(old, "dpek.md"))).toBe(false);
    expect(existsSync(join(target, "dpek-runner.md"))).toBe(true);
    expect(read(t.config).default_agent).toBe("dpek");
    expect(opencodeAgentSource(unknown)).toBe(nextSource);
  });

  it("honours switching the default off when a replacement set is blocked and skips agent work with --no-agents", async () => {
    const t = home();
    const previousEnv = { ...t.env, DPEK_OPENCODE_VERSION: "1.19.6" };
    await run(["skills", "install", "--client", "opencode"], previousEnv);
    const old = join(t.base, "agent", "dpek.md");
    const saved = readFileSync(old, "utf8");
    put(join(t.base, "agents", MANIFEST, "notes.txt"), "keep");
    expect(read(t.config).default_agent).toBe("dpek");
    await run(["skills", "install", "--client", "opencode", "--default-agent", "off"], t.env);
    expect(read(t.config).default_agent).toBeUndefined();
    expect(readFileSync(old, "utf8")).toBe(saved);
    expect(opencodeAgentSource({ ...t.env, DPEK_OPENCODE_VERSION: "" })).toBe("opencode");
    await run(["skills", "install", "--client", "opencode", "--no-agents"], t.env);
    expect(existsSync(join(t.base, "agents", "dpek.md"))).toBe(false);
    expect(readFileSync(old, "utf8")).toBe(saved);
    expect(read(t.config).default_agent).toBeUndefined();
  });

  it("re-enables the default for an edited agent that was already installed in the same format", async () => {
    const t = home();
    await run(["skills", "install", "--client", "opencode", "--default-agent", "off"], t.env);
    const file = join(t.base, "agents", "dpek.md");
    const edit = readFileSync(file, "utf8") + "\nMy own rule.\n";
    put(file, edit);
    await run(["skills", "install", "--client", "opencode", "--default-agent", "on"], t.env);
    expect(readFileSync(file, "utf8")).toBe(edit);
    expect(read(t.config).default_agent).toBe("dpek");
  });

  it("a foreign target agent is kept without activating an incomplete first install", async () => {
    const t = home();
    put(join(t.base, "agents", "dpek.md"), "My own agent");
    await run(["skills", "install", "--client", "opencode"], t.env);
    expect(readFileSync(join(t.base, "agents", "dpek.md"), "utf8")).toBe("My own agent");
    expect(read(t.config).default_agent).toBeUndefined();
    expect(existsSync(join(t.base, ".dpek-agent-format"))).toBe(false);
  });

  it("keeps a v2-only sidebar and compact skills when --no-agents was used and opencode leaves PATH", async () => {
    const t = home();
    await run(["skills", "install", "--client", "opencode", "--no-agents"], t.env);
    const sidebar = join(t.base, "plugins", "dpek", "tui.tsx");
    const skill = join(t.base, "skills", "pr", "SKILL.md");
    const compact = readFileSync(skill, "utf8");
    expect(existsSync(sidebar)).toBe(true);
    expect(existsSync(join(t.base, "agents"))).toBe(false);
    const unknown = { ...t.env, DPEK_OPENCODE_VERSION: "" };
    expect(opencodeAgentSource(unknown)).toBe("opencode2");
    rmSync(join(t.base, ".dpek-agent-format"));
    expect(opencodeAgentSource(unknown)).toBe("opencode2");
    await run(["skills", "update", "--client", "opencode"], unknown);
    expect(readFileSync(skill, "utf8")).toBe(compact);
    expect(existsSync(sidebar)).toBe(true);
    expect(existsSync(join(t.base, "agents"))).toBe(false);
  });

  it("default-agent off on dry-run preserves settings and the live default agent", async () => {
    const t = home();
    put(join(t.env.DPEK_CONFIG_HOME, "settings.json"), '{"dpekIsDefaultAgent":true,"other":"keep"}\n');
    put(t.config, '{"default_agent":"dpek","theme":"mine"}\n');
    const before = readFileSync(t.config, "utf8");
    const settings = readFileSync(join(t.env.DPEK_CONFIG_HOME, "settings.json"), "utf8");
    await run(["skills", "install", "--client", "opencode", "--default-agent", "off", "--dry-run"], t.env);
    expect(readFileSync(t.config, "utf8")).toBe(before);
    expect(readFileSync(join(t.env.DPEK_CONFIG_HOME, "settings.json"), "utf8")).toBe(settings);
    expect(existsSync(join(t.base, "skills"))).toBe(false);
  });

  it("a dry-run never starts the Windows notification setup", async () => {
    const t = home();
    const start = vi.spyOn(notifySetup, "switchOnByDefault").mockReturnValue(undefined);
    try {
      await run(["skills", "install", "--client", "opencode", "--dry-run"], t.env);
      expect(start).not.toHaveBeenCalled();
      await run(["skills", "install", "--client", "opencode"], t.env);
      expect(start).toHaveBeenCalledTimes(1);
    } finally { start.mockRestore(); }
  });

  it("never adds an external-directory grant for a linked managed skills directory", async () => {
    const t = home();
    const outside = join(t.h, "private");
    mkdirSync(outside);
    mkdirSync(t.base, { recursive: true });
    dirLink(outside, join(t.base, "skills"));
    const result = await run(["skills", "install", "--client", "opencode"], t.env);
    expect(result.out).toContain("no grant for a managed linked directory");
    const permissions = read(t.config).permission;
    expect(permissions?.external_directory).toBeUndefined();
    expect(existsSync(join(outside, MANIFEST))).toBe(false);
  });

  it("uninstall removes only permissions actually added, including after a repeated install", async () => {
    const t = home();
    const own = skillsPattern(join(t.base, "skills"));
    const proposals = skillsPattern(join(t.env.DPEK_CONFIG_HOME, "stories", "proposals"));
    put(t.config, JSON.stringify({ permission: { external_directory: { "*": "ask", [own]: "allow", "/mine/**": "deny" } } }));
    await run(["skills", "install", "--client", "opencode"], t.env);
    expect(read(t.config).permission.external_directory[proposals]).toBe("allow");
    await run(["skills", "update", "--client", "opencode"], t.env);
    await run(["skills", "uninstall", "--client", "opencode"], t.env);
    expect(read(t.config).permission.external_directory).toEqual({ "*": "ask", [own]: "allow", "/mine/**": "deny" });
  });

  it("a legacy allow without ownership and an explicit deny stay on uninstall", async () => {
    const t = home();
    const own = skillsPattern(join(t.base, "skills"));
    const proposals = skillsPattern(join(t.env.DPEK_CONFIG_HOME, "stories", "proposals"));
    put(t.config, JSON.stringify({ permission: { external_directory: { [own]: "allow", [proposals]: "deny" } } }));
    await run(["skills", "install", "--client", "opencode"], t.env);
    expect(read(t.config).permission.external_directory).toEqual({ [own]: "allow", [proposals]: "deny" });
    await run(["skills", "uninstall", "--client", "opencode"], t.env);
    expect(read(t.config).permission.external_directory).toEqual({ [own]: "allow", [proposals]: "deny" });
  });

  it("restores a user string rule and never removes a changed permission", async () => {
    const t = home();
    put(t.config, JSON.stringify({ permission: { external_directory: "ask" } }));
    await run(["skills", "install", "--client", "opencode"], t.env);
    await run(["skills", "uninstall", "--client", "opencode"], t.env);
    expect(read(t.config).permission.external_directory).toBe("ask");
    await run(["skills", "install", "--client", "opencode"], t.env);
    const cfg = read(t.config);
    const own = skillsPattern(join(t.base, "skills"));
    cfg.permission.external_directory[own] = "deny";
    put(t.config, JSON.stringify(cfg));
    await run(["skills", "update", "--client", "opencode"], t.env);
    expect(read(t.config).permission.external_directory[own]).toBe("deny");
    await run(["skills", "uninstall", "--client", "opencode"], t.env);
    expect(read(t.config).permission.external_directory).toEqual({ "*": "ask", [own]: "deny" });
  });
});
