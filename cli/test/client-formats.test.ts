import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { COMMANDS, expectedCommand, lintAgents } from "../src/tools/lintSkills.js";
import { tmp } from "./helpers.js";

/**
 * The files each client reads: a front matter a strict YAML reader (Codex, Claude Code, VS Code) refuses is dropped or
 * mangled, and an agent whose text asks for a tool its client does not grant cannot do that step.
 */
const root = path.resolve(import.meta.dirname, "../..");
const frontMatter = (text: string) => parse(/^---\r?\n([\s\S]*?)\r?\n---/.exec(text)![1]) as Record<string, unknown>;

describe("client formats", () => {
  it("every generated slash command has valid YAML front matter that holds its description", () => {
    for (const kind of ["opencode", "copilot"] as const)
      for (const c of COMMANDS) expect(frontMatter(expectedCommand(kind, c)).description, `${kind} /${c.name}`).toBe(c.description);
  });

  it("a Claude agent that loads a skill has the Skill tool, one that asks with its question tool has AskUserQuestion; diagnose writes nothing", () => {
    const dir = path.join(root, "agents", "claude");
    for (const f of fs.readdirSync(dir)) {
      const text = fs.readFileSync(path.join(dir, f), "utf8").replace(/\r\n/g, "\n");
      const tools = String(frontMatter(text).tools).split(",").map((t) => t.trim());
      const body = text.split("\n---\n").slice(1).join("\n---\n");
      if (/question tool/.test(body)) expect(tools, f).toContain("AskUserQuestion");
      if (/\bskills?\b/.test(body)) expect(tools, f).toContain("Skill");
    }
    const diagnose = fs.readFileSync(path.join(dir, "dpek-diagnose.md"), "utf8");
    expect(String(frontMatter(diagnose).tools)).not.toMatch(/Write|Edit/);
    expect(frontMatter(fs.readFileSync(path.join(root, "agents", "copilot", "dpek-diagnose.agent.md"), "utf8")).tools).not.toContain("edit");
  });

  it("the lint names a Claude agent whose text needs a tool its front matter does not grant", () => {
    const agents = tmp();
    fs.mkdirSync(path.join(agents, "claude"));
    fs.writeFileSync(path.join(agents, "claude", "dpek-x.md"), '---\nname: dpek-x\ndescription: "x"\ntools: Bash, Read\n---\nLoad the skill `pr` and follow it; ask it with your question tool.\n');
    const errors = lintAgents(agents, ["pr"]).filter((e) => e.includes("dpek-x.md"));
    expect(errors.join("\n")).toMatch(/needs the Skill tool/);
    expect(errors.join("\n")).toMatch(/needs the AskUserQuestion tool/);
  });
});
