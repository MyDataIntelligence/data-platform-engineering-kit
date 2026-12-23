import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * The i-have-adhd ruleset (extras/, third party) is applied after the agent text. OpenCode 2 has a compact always-on
 * version of the reviewed ruleset, but the original full body still applies on manual invocation and to local edits.
 */
const root = path.resolve(import.meta.dirname, "../..");
const ruleset = fs.readFileSync(path.join(root, "extras", "i-have-adhd", "skills", "i-have-adhd", "SKILL.md"), "utf8").replace(/\r\n/g, "\n");
const agent = fs.readFileSync(path.join(root, "agents", "opencode2", "dpek.md"), "utf8").replace(/\r\n/g, "\n");
const fullBody = ruleset.replace(/^---\n[\s\S]*?\n---\n/, "").trimEnd();
const vendor = path.join(root, "extras", "i-have-adhd");

type ContextEvent = { system: { type: string; text: string }[] };
type Skill = { id: string; content: string; path: string };
type Request = { sessionID: string; prompt: { text?: string }; delivery?: string };
type Command = { name: string; execute: (request: Request) => unknown };
type V1Hooks = {
  config: (config: { skills?: { paths: string[] }; command?: Record<string, unknown> }) => Promise<void>;
  "experimental.chat.system.transform": (input: unknown, output: { system: string[] }) => Promise<void>;
};
type Plugin = {
  setup: (ctx: unknown) => Promise<void>;
  server: () => Promise<V1Hooks>;
};
const fixtures: string[] = [];

afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of fixtures.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

async function fixture(existingSkill?: Skill) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dpek-adhd-"));
  fixtures.push(dir);
  const config = path.join(dir, "config");
  fs.mkdirSync(path.join(config, "opencode"), { recursive: true });
  vi.stubEnv("XDG_CONFIG_HOME", config);
  const copied = path.join(dir, "vendor");
  fs.cpSync(vendor, copied, { recursive: true });
  const skillPath = path.join(copied, "skills", "i-have-adhd", "SKILL.md");
  const flag = path.join(config, "opencode", ".i-have-adhd-always");
  const mod = await import(pathToFileURL(path.join(copied, ".opencode", "plugins", "i-have-adhd.mjs")).href) as { default: Plugin };
  const skills: Skill[] = [];
  const commands: Command[] = [];
  const prompts: unknown[] = [];
  let hook: ((event: ContextEvent) => void) | undefined;
  await mod.default.setup({
    skill: {
      transform: async (run: (editor: { get: (name: string) => Skill | undefined; add: (value: Skill) => void }) => void) =>
        run({ get: () => existingSkill, add: (value) => void skills.push(value) }),
    },
    command: {
      transform: async (run: (editor: { add: (value: Command) => void }) => void) =>
        run({ add: (value) => void commands.push(value) }),
    },
    session: {
      hook: async (kind: string, fn: (event: ContextEvent) => void) => {
        expect(kind).toBe("context");
        hook = fn;
      },
      prompt: (request: unknown) => void prompts.push(request),
    },
  });
  const injection = () => {
    const event: ContextEvent = { system: [{ type: "text", text: "existing system context" }] };
    expect(hook).toBeDefined();
    hook!(event);
    expect(event.system[0].text).toBe("existing system context");
    return event.system[1]?.text;
  };
  return { flag, skillPath, plugin: mod.default, skills, commands, prompts, injection };
}

describe("the always-on ADHD ruleset does not contradict the main agent", () => {
  it("a to-do list only when asked: the ruleset does not tell the model to use its task or plan tool", () => {
    expect(agent).toContain('To-do list only when asked ("takenlijst")');
    expect(ruleset).not.toMatch(/task or plan tool, use it/);
  });

  it("done is plain facts, no question: no good example of the ruleset ends with a question to the reader", () => {
    expect(agent).toContain("Done: plain facts, no question");
    const good = [...ruleset.matchAll(/^Good: "(.*)"$/gm)].map((m) => m[1]);
    expect(good.length).toBeGreaterThan(3);
    expect(good.filter((g) => /\?$/.test(g))).toEqual([]);
    expect(ruleset).not.toContain("offer the second as a separate question");
  });
});

describe("OpenCode ADHD always-on context", () => {
  it("uses compact automatic V2 instructions only while the flag exists and the reviewed skill matches", async () => {
    const t = await fixture();
    expect(t.injection()).toBeUndefined();
    fs.writeFileSync(t.flag, "");
    const compact = t.injection()!;
    // The fingerprint is exercised here: a changed shipped skill must be reviewed with its summary.
    expect(compact).toContain("ADHD MODE ACTIVE (always-on)");
    expect(compact).not.toContain("# i-have-adhd");
    expect(compact.length).toBeLessThan(fullBody.length / 3);
    expect(compact.split("\n\n")[1].length).toBeLessThanOrEqual(1600);
    for (const rule of [
      "Persist across turns and topics", '"stop adhd mode"', '"normal mode"', "confirm once",
      "command/path/snippet first", "bounded actions", "Restate state each turn", "concrete wins",
      "under two minutes", "Resolve mid-work questions yourself", "concrete units", "cause and fix",
      "five items per group", "completeness matters", "never limit analysis", "Confirm destructive actions first",
      "rm -rf, force push, schema migration, drop table", "three consecutive still-broken turns", "one diagnostic question", "real ambiguity", "2–4 ranked choices",
      "Task and harness take priority", "announce tools if required", "do the work yourself", "keep real uncertainty",
    ]) expect(compact).toContain(rule);
    fs.unlinkSync(t.flag);
    expect(t.injection()).toBeUndefined();
  });

  it("keeps the full registered skill and manual command when always-on is off", async () => {
    const t = await fixture();
    expect(t.skills).toEqual([{ id: "i-have-adhd", name: "i-have-adhd", description: expect.any(String), path: t.skillPath, content: fullBody }]);
    expect(t.injection()).toBeUndefined();
    expect(t.commands.map((command) => command.name)).toEqual(["i-have-adhd"]);
    await t.commands[0].execute({ sessionID: "test-session", prompt: { text: "my request" }, delivery: "queued" });
    expect(t.prompts).toEqual([{
      sessionID: "test-session", delivery: "queued",
      text: expect.stringMatching(/^Use the `i-have-adhd` skill[\s\S]*\n\nmy request$/),
    }]);
  });

  it("keeps existing manual skill registrations and uses the full locally extended rules on the next V2 context", async () => {
    const t = await fixture({ id: "i-have-adhd", content: "user skill", path: "user skill" });
    expect(t.skills).toEqual([]);
    fs.writeFileSync(t.flag, "");
    expect(t.injection()).not.toContain("# i-have-adhd");
    const customization = "\n\n## Local preference\nKeep all headings in Dutch.\n";
    fs.appendFileSync(t.skillPath, customization);
    expect(t.injection()).toContain(fullBody);
    expect(t.injection()).toContain("Keep all headings in Dutch.");
    // A CRLF checkout alone is not a substantive change.
    fs.writeFileSync(t.skillPath, ruleset.replace(/\n/g, "\r\n"));
    expect(t.injection()).not.toContain("# i-have-adhd");
  });

  it("preserves the full V1 always-on body and leaves a V1 user command intact", async () => {
    const t = await fixture();
    const v1 = await t.plugin.server();
    const config = { command: { "i-have-adhd": { template: "user command" } } };
    await v1.config(config);
    expect(config.command["i-have-adhd"]).toEqual({ template: "user command" });
    const off = { system: ["existing system context"] };
    await v1["experimental.chat.system.transform"]({}, off);
    expect(off.system).toEqual(["existing system context"]);
    fs.writeFileSync(t.flag, "");
    const on = { system: ["existing system context"] };
    await v1["experimental.chat.system.transform"]({}, on);
    expect(on.system).toHaveLength(1);
    expect(on.system[0]).toContain(fullBody);
    expect(on.system[0]).toContain("existing system context");
  });
});
