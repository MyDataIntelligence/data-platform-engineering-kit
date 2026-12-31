import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { filterProject, projectRoot } from "../../plugins/opencode2/lib/project-context.mjs";
import { contextMenu } from "../../plugins/opencode2-sidebar/project-context.ts";
import { folderKey } from "../src/lib/folderKey.js";
import { projectContext } from "../src/lib/projectContext.js";
import { ctxFor, fakeFetch, makeRepo, sh, write } from "./helpers.js";

function sample(root: string) {
  const catalog = [
    { id: "local", name: "local", path: join(root, ".agents/skills/local/SKILL.md") },
    { id: "global", name: "global", path: join(root + "-other", "SKILL.md") },
  ];
  const instructions = "Instructions from: " + join(root, "AGENTS.md") + "\nPrivate repo rule\n\nInstructions from: " + join(root + "-other", "AGENTS.md") + "\nKeep the default.";
  const skills = "<skill><id>local</id></skill>\n<skill><id>global</id></skill>";
  const sources = [{ key: "core/instructions", text: instructions }, { key: "core/skill-guidance", text: skills }];
  const input = {
    system: [{ text: "base\n" + instructions + "\n" + skills + "\nend", metadata: { experimental: { instructions: sources } } }],
    messages: [
      { role: "system", content: [{ type: "text", text: "New skills are available\n" + skills + "\nNew instructions apply from:\n" + instructions }] },
      { role: "user", content: [{ type: "text", text: instructions }] },
      { role: "tool", content: [{ type: "tool-result", name: "skill", result: { type: "text", value: '<skill_content name="local">private skill</skill_content>' } }] },
    ],
  };
  return { input, catalog, instructions };
}

describe("OpenCode repository context", () => {
  it.each([[true, true], [false, true], [true, false], [false, false]])("applies AGENTS=%s and skills=%s to the generated context, never user text", (agents, skills) => {
    const root = join(process.cwd(), "repo");
    const { input, catalog, instructions } = sample(root);
    const report = filterProject(input, root, catalog, { agents, skills });
    for (const text of [input.system[0].text, input.messages[0].content[0].text!]) {
      expect(text.includes("Private repo rule")).toBe(agents);
      expect(text.includes("<id>local")).toBe(skills);
      expect(text).toContain("<id>global");
      expect(text).toContain("Keep the default.");
    }
    expect(input.messages[1].content[0].text).toBe(instructions);
    expect(input.messages[2].content[0].result!.value.includes("private skill")).toBe(skills);
    expect(report.skills).toMatchObject([{ project: true, blocked: !skills, loaded: skills }, { project: false, blocked: false, loaded: false }]);
    expect(JSON.stringify(report)).not.toContain("Private repo rule");
    expect(JSON.stringify(report)).not.toContain("private skill");
  });

  it("uses the same checkout from a subfolder, verifies the source hash, and leaves repository files unchanged", () => {
    const { dir } = makeRepo();
    const { ctx } = ctxFor(dir, fakeFetch([]).fn);
    write(dir, "AGENTS.md", "Private repo rule\n");
    const before = sh(dir, ["status", "--porcelain"]);
    const { input, catalog } = sample(dir);
    const report = filterProject(input, dir, catalog, {});
    expect(projectRoot(join(dir, "nested"))).toBe(dir);
    const session = "ses_test";
    const file = "sessions/context-" + folderKey(dir) + "-" + session + ".json";
    write(ctx.env.DPEK_CONFIG_HOME!, file, JSON.stringify(report));
    const data = projectContext(ctx, session, { agents: false });
    expect(data.last?.agents[0].text).toBe("Private repo rule");
    expect(data).toMatchObject({ agents: false, skills: true });
    expect(projectContext(ctx, session, { skills: false })).toMatchObject({ agents: false, skills: false });
    expect(projectContext(ctx, "another").last).toBeUndefined();
    expect(() => projectContext(ctx, "../bad")).toThrow();
    expect(sh(dir, ["status", "--porcelain"])).toEqual(before);
    expect(existsSync(join(dir, "sessions"))).toBe(false);
    expect(readFileSync(join(dir, "AGENTS.md"), "utf8")).toBe("Private repo rule\n");
    write(dir, "AGENTS.md", "A later change.");
    expect(projectContext(ctx, session).last?.agents[0].text).toBeUndefined();
  });

  it("only sends the confirmed toggle for the original tab", async () => {
    for (const decision of ["yes", "cancel", "switch"]) {
      let active = true;
      const calls: string[][] = [], options = ["both"];
      const ui = { dialog: { select: async () => options.shift(), confirm: async () => {
        if (decision === "switch") active = false;
        return decision !== "cancel";
      } } };
      const menu = contextMenu(ui as unknown as Parameters<typeof contextMenu>[0], async (_, args) => {
        calls.push(args);
        return JSON.stringify({ repo: "example", agents: true, skills: true });
      }, () => active);
      await menu("repo", "ses_a");
      expect(calls.slice(1)).toEqual(decision === "yes" ? [["prefs", "context", "--session", "ses_a", "both", "off", "--json"]] : []);
    }
  });
});
