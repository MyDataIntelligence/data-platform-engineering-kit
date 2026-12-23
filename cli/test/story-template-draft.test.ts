import { existsSync, linkSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, write } from "./helpers.js";
import { setup } from "./storiesWorld.js";

describe("story template --draft-file", () => {
  it("returns exactly the template and external draft path of the separate commands and keeps existing text", async () => {
    const { dir } = makeRepo();
    const routes = fakeFetch([]);
    const c = ctxFor(dir, routes.fn);
    write(dir, ".agents/skills/_shared/references/team.yaml", "language: nl\nworkItems:\n  storyTemplate: .agents/skills/_shared/assets/story-template.md\n");
    write(dir, ".agents/skills/_shared/assets/story-template.md", "## User story\nAs a user\n\n## Criteria\n");
    const result = async (...argv: string[]) => {
      c.lines.length = 0;
      expect(await main(["story", ...argv, "--json"], c.ctx)).toBe(0);
      return JSON.parse(c.lines.join("\n"));
    };
    const separate = { ...await result("template"), ...await result("draft-file", "--name", "refined.md") };
    expect(basename(separate.draftFile)).toBe("refined.md");
    expect(existsSync(separate.draftFile)).toBe(false);
    writeFileSync(separate.draftFile, "existing draft");
    expect(await result("template", "--draft-file", "--name", "refined.md")).toEqual(separate);
    expect(readFileSync(separate.draftFile, "utf8")).toBe("existing draft");
    expect(routes.calls).toHaveLength(0);
    c.lines.length = 0;
    expect(await main(["story", "template", "--draft-file"], c.ctx)).toBe(0);
    expect(c.lines.join("\n")).toMatch(/in nl\..*\ndraft file: .+story\.md\n\n## User story/);
  });

  it("also combines them outside a repository", async () => {
    const c = setup();
    c.lines.length = 0;
    expect(await main(["story", "template", "--draft-file", "--json"], c.ctx)).toBe(0);
    const value = JSON.parse(c.lines.join("\n"));
    expect(value.kind).toBe("no-repository");
    expect(value.text.length).toBeGreaterThan(0);
    expect(value.draftFile.startsWith(c.ctx.cwd)).toBe(false);
    expect(basename(value.draftFile)).toBe("story.md");
    writeFileSync(value.draftFile, "Unfinished story");
    c.lines.length = 0;
    expect(await main(["story", "template", "--draft-file", "--json"], c.ctx)).toBe(0);
    const next = JSON.parse(c.lines.join("\n")).draftFile;
    expect(basename(next)).toMatch(/^story-[a-f0-9-]+\.md$/);
    expect(existsSync(next)).toBe(false);
    expect(readFileSync(value.draftFile, "utf8")).toBe("Unfinished story");
  });

  it("checks a worktree with a .git file before creating even the draft directory", async () => {
    const c = setup();
    const worktree = join(c.ctx.env.DPEK_CONFIG_HOME!, "worktree");
    mkdirSync(worktree);
    writeFileSync(join(worktree, ".git"), "gitdir: ../main/.git/worktrees/test");
    const home = join(worktree, "local", "config");
    c.ctx.env.DPEK_CONFIG_HOME = home;
    expect(await main(["story", "draft-file"], c.ctx)).not.toBe(0);
    expect(c.errs.join("\n")).toContain("outside a Git working folder");
    expect(existsSync(home)).toBe(false);
  });

  it("refuses a drafts folder redirected to a repository, including from outside that repository", async () => {
    const { dir } = makeRepo();
    const c = setup();
    const stories = join(c.ctx.env.DPEK_CONFIG_HOME!, "stories");
    mkdirSync(stories);
    symlinkSync(dir, join(stories, "drafts"), "junction");
    expect(await main(["story", "template", "--draft-file"], c.ctx)).not.toBe(0);
    expect(c.errs.join("\n")).toContain("outside a Git working folder");
    expect(existsSync(join(dir, "story.md"))).toBe(false);
  });

  it.each(["directory", "hard link", ...(process.platform !== "win32" ? ["symbolic link", "dangling link"] : [])])(
    "does not hand out an existing %s for the agent to write through", async kind => {
      const { dir } = makeRepo();
      const c = setup();
      const drafts = join(c.ctx.env.DPEK_CONFIG_HOME!, "stories", "drafts");
      mkdirSync(drafts, { recursive: true });
      const target = join(dir, "other.md");
      const file = join(drafts, "story.md");
      writeFileSync(target, "Existing work");
      if (kind === "directory") mkdirSync(file);
      else if (kind === "hard link") linkSync(target, file);
      else symlinkSync(kind === "dangling link" ? join(dir, "missing.md") : target, file);
      for (const command of [["draft-file"], ["template", "--draft-file"]]) {
        expect(await main(["story", ...command, "--json"], c.ctx)).not.toBe(0);
        expect(c.errs.join("\n")).toContain("regular");
      }
      expect(readFileSync(target, "utf8")).toBe("Existing work");
    },
  );

  it("combines story show with a fresh per-refinement path and leaves existing drafts intact", async () => {
    const c = setup();
    const show = async (...flags: string[]) => {
      c.lines.length = 0;
      expect(await main(["story", "show", "--id", "101", ...flags], c.ctx)).toBe(0);
      return c.lines.join("\n");
    };
    const separate = JSON.parse(await show("--json"));
    const { draftFile, ...story } = JSON.parse(await show("--json", "--draft-file"));
    expect(story).toEqual(separate);
    expect(draftFile.startsWith(c.ctx.cwd)).toBe(false);
    expect(basename(draftFile)).toMatch(/^refine-101-[a-f0-9-]+\.md$/);
    expect(existsSync(draftFile)).toBe(false);
    writeFileSync(draftFile, "existing draft");
    const text = await show("--draft-file");
    expect(text).toContain("Create a new file from the headings");
    expect(text).toContain("draft file: ");
    expect(text).not.toContain(draftFile);
    expect(readFileSync(draftFile, "utf8")).toBe("existing draft");
    expect(await show()).not.toContain("draft file: ");
  });

  it("does not accept an unused --name or a directory as draft name", async () => {
    const c = setup();
    for (const args of [["template", "--name", "file.md"], ...["..", ".", "NUL.md", "bad\nname", "name."].map(n => ["draft-file", "--name", n])])
      expect(await main(["story", ...args], c.ctx)).not.toBe(0);
  });
});
