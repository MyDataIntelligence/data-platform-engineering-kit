import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { clientDirs } from "../src/lib/clients.js";
import { clientSkills, editedBehind, skillEntries } from "../src/lib/install.js";
import { diffClient } from "../src/lib/skillsDiff.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, tmp } from "./helpers.js";

function fakeHome() {
  const h = tmp("dpek-home-");
  const env: NodeJS.ProcessEnv = { HOME: h, USERPROFILE: h, DPEK_OPENCODE_VERSION: "" };
  return { h, env };
}

async function run(args: string[], env: NodeJS.ProcessEnv, cwd = tmp()) {
  const { ctx, lines, errs } = ctxFor(cwd, fakeFetch([]).fn);
  ctx.env = env;
  const code = await main(args, ctx);
  return { code, lines, errs };
}

describe("dpek skills uninstall", () => {
  it("without --client also takes back the Claude Code files dpek installed (live: 100 files left behind)", async () => {
    const { h, env } = fakeHome();
    const claude = join(h, "claude-config");
    const e = { ...env, CLAUDE_CONFIG_DIR: claude };
    expect((await run(["skills", "install", "--client", "claude"], e)).code).toBe(0);
    expect(existsSync(join(claude, "skills", "start-here", "SKILL.md"))).toBe(true);
    expect((await run(["skills", "uninstall"], e)).code).toBe(0);
    expect(existsSync(join(claude, "skills", "start-here", "SKILL.md"))).toBe(false);
    expect(existsSync(join(claude, "agents", "dpek.md"))).toBe(false);
  });
});

describe("OpenCode 2 skill catalogue", () => {
  it("keeps the read-only export comparison discoverable by key without opening all the test references", () => {
    for (const compact of [false, true]) {
      const { content } = skillEntries(undefined, compact).find((entry) => entry.rel === "test/SKILL.md")!;
      const description = parseYaml(content.slice(4, content.indexOf("\n---\n"))).description;
      expect(description).toMatch(/JSON exports by key/i);
      expect(description).toContain("dpek data compare");
      expect(content).toContain("--before");
      expect(content).toContain("--after");
      expect(content).toContain("--key");
      expect(content).toContain("--json");
    }
  });

  it("shortens only the bundled descriptions and keeps the skill bodies and their references intact", () => {
    const { env } = fakeHome();
    env.DPEK_OPENCODE_VERSION = "2.6.1";
    const original = skillEntries();
    const compact = clientSkills(clientDirs("opencode", env, { global: true }), env);
    expect(compact.map((e) => e.rel)).toEqual(original.map((e) => e.rel));
    let before = 0;
    let after = 0;
    for (const [i, entry] of compact.entries()) {
      const full = original[i];
      if (!entry.rel.endsWith("/SKILL.md")) {
        expect(entry.content, entry.rel).toBe(full.content);
        continue;
      }
      const front = (s: string) => parseYaml(s.slice(4, s.indexOf("\n---\n"))) as { name: string; description: string };
      const a = front(full.content);
      const b = front(entry.content);
      expect(b.name).toBe(a.name);
      expect(b.description, entry.rel).toContain(a.description.split(". Use when ")[0]);
      expect(b.description, entry.rel).toContain(". Use when ");
      expect(entry.content.slice(entry.content.indexOf("\n---\n"))).toBe(full.content.slice(full.content.indexOf("\n---\n")));
      before += a.description.length;
      after += b.description.length;
    }
    expect(after).toBeGreaterThan(0);
    expect(after).toBeLessThan(before / 3);
    expect(compact.find((e) => e.rel === "pr/SKILL.md")!.content).toContain("one command: dpek pr create --summary-text");
    for (const client of ["codex", "github-copilot", "claude"] as const) {
      expect(clientSkills(clientDirs(client, env, { global: true }), env)).toEqual(original);
    }
    env.DPEK_OPENCODE_VERSION = "1.19.6";
    expect(clientSkills(clientDirs("opencode", env, { global: true }), env)).toEqual(original);
  });

  it.each([true, false])("install, diff, restore and keep local edits (global %s)", async (global) => {
    const { env } = fakeHome();
    env.DPEK_OPENCODE_VERSION = "2.6.1";
    const root = global ? tmp() : makeRepo().dir;
    const opts = { global, root };
    const dir = clientDirs("opencode", env, opts).skills;
    const args = ["skills", "install", global ? "--global" : "--into-repo", "--client", "opencode"];
    const full = { ...env, DPEK_OPENCODE_FULL_DESCRIPTIONS: "1" };
    const read = () => readFileSync(join(dir, "pr", "SKILL.md"), "utf8");
    expect((await run(args, full, root)).code).toBe(0);
    const long = read();
    expect((await run(args, env, root)).code).toBe(0);
    expect(read().length).toBeLessThan(long.length);
    expect(diffClient(env, "opencode", opts)).toEqual([]);
    if (global) expect(editedBehind(env, "opencode")).toEqual([]);
    expect((await run(args, full, root)).code).toBe(0);
    expect(read()).toBe(long);
    expect(diffClient(full, "opencode", opts)).toEqual([]);
    const userText = long + "\nMy rule.\n";
    writeFileSync(join(dir, "pr", "SKILL.md"), userText);
    expect((await run(args, env, root)).code).toBe(0);
    expect(read()).toBe(userText);
    expect(diffClient(env, "opencode", opts)).toMatchObject([{ rel: "pr/SKILL.md", state: "edited" }]);
  });
});

describe("dpek skills install --global", () => {
  it("installs skills and commands for every client into fake homes", async () => {
    const { h, env } = fakeHome();
    const r = await run(["skills", "install", "--global"], env);
    expect(r.errs).toEqual([]);
    expect(r.code).toBe(0);
    expect(existsSync(join(h, ".config", "opencode", "skills", "start-here", "SKILL.md"))).toBe(true);
    expect(existsSync(join(h, ".config", "opencode", "command", "pr.md"))).toBe(true);
    expect(existsSync(join(h, ".codex", "skills", "start-here", "SKILL.md"))).toBe(true);
    expect(existsSync(join(h, ".codex", "prompts", "pr.md"))).toBe(true);
    expect(existsSync(join(h, ".copilot", "skills", "pr", "SKILL.md"))).toBe(true);
    // marker after the front matter, which stays first
    const skill = readFileSync(join(h, ".copilot", "skills", "pr", "SKILL.md"), "utf8");
    expect(skill.startsWith("---\n")).toBe(true);
    expect(skill).toMatch(/\n---\n<!-- dpek \S+ -->\n/);
  });

  it("puts the Copilot slash commands in VS Code's user prompts when VS Code is there, and nowhere when it is not", async () => {
    const { h, env } = fakeHome();
    const user = join(tmp(), "Code", "User");
    mkdirSync(user, { recursive: true });
    const r = await run(["skills", "install", "--global", "--client", "github-copilot"], { ...env, DPEK_VSCODE_USER_DIR: user });
    expect(r.code).toBe(0);
    expect(existsSync(join(user, "prompts", "story-run.prompt.md"))).toBe(true);
    expect(existsSync(join(user, "prompts", "pr.prompt.md"))).toBe(true);
    const u = await run(["skills", "uninstall", "--global", "--client", "github-copilot"], { ...env, DPEK_VSCODE_USER_DIR: user });
    expect(u.code).toBe(0);
    expect(existsSync(join(user, "prompts", "story-run.prompt.md"))).toBe(false);
    // no VS Code user folder: skills only, no prompt files anywhere
    const none = await run(["skills", "install", "--global", "--client", "github-copilot"], { ...env, DPEK_VSCODE_USER_DIR: join(h, "no-vscode") });
    expect(none.code).toBe(0);
    expect(existsSync(join(h, "no-vscode"))).toBe(false);
  });
  it("respects OPENCODE_CONFIG_DIR, XDG_CONFIG_HOME and CODEX_HOME", async () => {
    const { h, env } = fakeHome();
    const oc = join(tmp(), "oc");
    const cx = join(tmp(), "cx");
    await run(["skills", "install", "--global", "--client", "opencode"], { ...env, OPENCODE_CONFIG_DIR: oc });
    expect(existsSync(join(oc, "skills", "start-here", "SKILL.md"))).toBe(true);
    const xdg = tmp();
    await run(["skills", "install", "--global", "--client", "opencode"], { ...env, XDG_CONFIG_HOME: xdg });
    expect(existsSync(join(xdg, "opencode", "command", "pr.md"))).toBe(true);
    await run(["skills", "install", "--global", "--client", "codex"], { ...env, CODEX_HOME: cx });
    expect(existsSync(join(cx, "prompts", "pr.md"))).toBe(true);
    expect(existsSync(join(h, ".codex"))).toBe(false);
  });

  it("is idempotent and never overwrites a file the user changed", async () => {
    const { h, env } = fakeHome();
    await run(["skills", "install", "--global", "--client", "opencode"], env);
    const file = join(h, ".config", "opencode", "skills", "pr", "SKILL.md");
    const second = await run(["skills", "install", "--global", "--client", "opencode"], env);
    expect(second.lines.join("\n")).toMatch(/created 0, updated 0/);
    writeFileSync(file, readFileSync(file, "utf8") + "\nMy team rule.\n", "utf8");
    const third = await run(["skills", "install", "--global", "--client", "opencode"], env);
    expect(readFileSync(file, "utf8")).toContain("My team rule.");
    expect(third.lines.join("\n")).toContain("changed by the user");
  });

  it("does not touch a foreign file with the same name", async () => {
    const { h, env } = fakeHome();
    const own = join(h, ".config", "opencode", "command", "pr.md");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(join(h, ".config", "opencode", "command"), { recursive: true });
    writeFileSync(own, "mine\n", "utf8");
    await run(["skills", "install", "--global", "--client", "opencode"], env);
    expect(readFileSync(own, "utf8")).toBe("mine\n");
    await run(["skills", "uninstall", "--global", "--client", "opencode"], env);
    expect(readFileSync(own, "utf8")).toBe("mine\n");
    expect(existsSync(join(h, ".config", "opencode", "skills"))).toBe(false);
  });

  it("uninstall removes only our unchanged files", async () => {
    const { h, env } = fakeHome();
    await run(["skills", "install", "--global"], env);
    const edited = join(h, ".codex", "skills", "pr", "SKILL.md");
    writeFileSync(edited, "changed\n", "utf8");
    writeFileSync(join(h, ".codex", "skills", "my-own.md"), "keep\n", "utf8");
    const r = await run(["skills", "uninstall", "--global"], env);
    expect(r.errs).toEqual([]);
    expect(existsSync(join(h, ".config", "opencode", "skills"))).toBe(false);
    expect(existsSync(join(h, ".copilot", "skills"))).toBe(false);
    expect(readFileSync(edited, "utf8")).toBe("changed\n");
    expect(existsSync(join(h, ".codex", "skills", "my-own.md"))).toBe(true);
    expect(existsSync(join(h, ".codex", "skills", "start-here"))).toBe(false);
  });

  it("--into-repo installs inside the repository", async () => {
    const { env } = fakeHome();
    const { dir } = makeRepo();
    const r = await run(["skills", "install", "--client", "github-copilot", "--into-repo"], env, dir);
    expect(r.errs).toEqual([]);
    expect(existsSync(join(dir, ".github", "skills", "start-here", "SKILL.md"))).toBe(true);
    expect(existsSync(join(dir, ".github", "prompts", "pr.prompt.md"))).toBe(true);
  });

  it("update rewrites old copies of installed clients only and keeps edited files", async () => {
    const { h, env } = fakeHome();
    await run(["skills", "install", "--global", "--client", "codex"], env);
    const old = join(h, ".codex", "skills", "pr", "SKILL.md");
    const edited = join(h, ".codex", "skills", "code", "SKILL.md");
    // simulate a copy written by an older dpek: same content, older marker, still unchanged since install
    const fs = await import("node:fs");
    const man = join(h, ".codex", "skills", ".dpek-manifest.json");
    const { createHash } = await import("node:crypto");
    const oldText = readFileSync(old, "utf8").replace(/dpek \S+ -->/, "dpek 0.0.1 -->");
    writeFileSync(old, oldText, "utf8");
    const m = JSON.parse(readFileSync(man, "utf8"));
    m.files["pr/SKILL.md"] = createHash("sha256").update(oldText, "utf8").digest("hex");
    writeFileSync(man, JSON.stringify(m), "utf8");
    writeFileSync(edited, readFileSync(edited, "utf8") + "\nMy rule.\n", "utf8");
    const r = await run(["skills", "update", "--global"], env);
    expect(r.errs).toEqual([]);
    expect(readFileSync(old, "utf8")).not.toContain("0.0.1");
    expect(readFileSync(edited, "utf8")).toContain("My rule.");
    expect(r.lines.join("\n")).toContain("changed by the user");
    expect(fs.existsSync(join(h, ".copilot"))).toBe(false); // not installed there, so not touched
  });

  it("update without any install explains what to do", async () => {
    const { env } = fakeHome();
    const r = await run(["skills", "update"], env);
    expect(r.code).toBe(1);
    expect(r.errs.join("")).toContain("dpek skills install");
  });
  it("rejects an unknown client", async () => {
    const { env } = fakeHome();
    const r = await run(["skills", "install", "--global", "--client", "nope"], env);
    expect(r.code).toBe(1);
    expect(r.errs.join("")).toContain("unknown client");
  });
});
