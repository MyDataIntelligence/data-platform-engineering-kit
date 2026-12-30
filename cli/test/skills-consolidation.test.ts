import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { COMMANDS, parseFrontMatter } from "../src/tools/lintSkills.js";

/**
 * The skills went from 39 to 14 (docs/skills-consolidation.md), and in 1.2.0 `explain` was split again, so `wiki` is its
 * own skill once more. Nothing may get lost: every old skill name, slash command and trigger phrase must still lead
 * somewhere. The fixture is the pack of 1.15.0, before the consolidation.
 */
const root = path.resolve(import.meta.dirname, "../..");
const old = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "fixtures", "skills-1.15.json"), "utf8")) as { skills: Record<string, string>; commands: Record<string, string> };

/** Old skill -> the skill that holds it now. An old name not listed here still is its own skill. */
export const MOVED: Record<string, string> = {
  resume: "start-here",
  standup: "start-here",
  implement: "code",
  "code-guidelines": "code",
  commit: "code",
  "pr-create": "pr",
  "pr-update": "pr",
  "pr-watch": "pr",
  evidence: "pr",
  "story-create": "story",
  "story-refine": "story",
  "story-start": "story",
  "story-finish": "story",
  "story-run": "story",
  "voice-notes": "story",
  "review-process": "review",
  "pr-review": "review",
  "pipeline-fix": "pipeline",
  "pipeline-author": "pipeline",
  "preflight": "test",
  "test-run": "test",
  "cross-repo": "repos",
  "remote-repos": "repos",
  "devops-repos": "repos",
  "branch-sync": "repos",
  "release": "repos",
  "devops-boards": "admin",
  "devops-admin": "admin",
  "team-settings": "admin",
  "pr-explain": "explain",
  "learn": "explain",
  "feasibility": "research",
  "terraform": "research",
};

/** Keep a single owner when a trigger was shared or moved to another workflow. */
export const MOVED_PHRASES: Record<string, string> = {
  "waar was ik gebleven": "start-here",
  "werk story 123 uit": "story",
  "start met de story": "story",
};

const skillsDir = path.join(root, "skills");
const current = fs.readdirSync(skillsDir, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith("_")).map((e) => e.name);
const description = (s: string) => parseFrontMatter(fs.readFileSync(path.join(skillsDir, s, "SKILL.md"), "utf8"))!.data.description;
const target = (s: string) => MOVED[s] ?? s;
// the quoted phrases of a description: 'waar was ik', '/standup', ...
const phrases = (d: string) => [...d.matchAll(/(?<=^|[\s(:])'([^']+)'(?=[,.;)\s]|$)/g)].map((m) => m[1]);
const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ");

describe("skills consolidation: nothing gets lost", () => {
  it("every old skill leads to a skill that exists", () => {
    for (const s of Object.keys(old.skills)) expect(current, `${s} -> ${target(s)}`).toContain(target(s));
    for (const [from, to] of Object.entries(MOVED)) expect(current, `${from} is moved, its folder must be gone`).not.toContain(from);
  });

  it("every trigger phrase of an old description is in the description of the skill that holds it now", () => {
    const missing: string[] = [];
    for (const [s, d] of Object.entries(old.skills)) {
      for (const p of phrases(d)) {
        const holder = MOVED_PHRASES[norm(p)] ?? target(s);
        if (!norm(description(holder)).includes(norm(p))) missing.push(`${s} -> ${holder}: '${p}'`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("no quoted trigger phrase is in two descriptions: one phrase, one skill", () => {
    const seen = new Map<string, string>();
    const twice: string[] = [];
    for (const s of current)
      for (const p of new Set(phrases(description(s)).map(norm))) {
        if (seen.has(p)) twice.push(`'${p}': ${seen.get(p)} and ${s}`);
        else seen.set(p, s);
      }
    expect(twice).toEqual([]);
  });

  it("every old slash command still exists and leads to a skill that exists, or runs the CLI", () => {
    for (const [name, skill] of Object.entries(old.commands)) {
      const c = COMMANDS.find((x) => x.name === name);
      expect(c, `/${name}`).toBeDefined();
      if (c!.run) expect(c!.run, `/${name}`).toMatch(/`dpek [a-z]/);
      else expect(c!.skill, `/${name} (was ${skill})`).toBe(target(skill));
    }
  });

  it("no agent, command, prompt or skill text names a skill that is gone", () => {
    const gone = Object.keys(MOVED);
    const files: string[] = [];
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(md|toml)$/.test(e.name)) files.push(p);
      }
    };
    for (const d of ["agents", "commands", "prompts", "skills"]) walk(path.join(root, d));
    const hits: string[] = [];
    for (const f of files) {
      const t = fs.readFileSync(f, "utf8");
      for (const g of gone) {
        // skill names are lower case; a table label such as "Wiki" is not one
        const re = new RegExp(`([Ss]kills? \`?${g}\\b|skills/${g}/|\\| ${g} \\|)`);
        if (re.test(t)) hits.push(`${path.relative(root, f)}: ${g}`);
      }
    }
    expect(hits).toEqual([]);
  });
});

it("keeps daily checks in the existing skills and links the detailed read-only paths", () => {
  const skill = (name: string, file = "SKILL.md") => fs.readFileSync(path.join(root, "skills", name, file), "utf8");
  for (const [name, needle] of Object.entries({
    "start-here": "dpek budget convert", code: "--no-new", pipeline: "dpek pipeline verify",
    workshop: "--like", pr: "--after-merge", admin: "one field", fabric: "dpek fabric auth status",
    story: "--dry-run", test: "dpek pipeline verify",
  })) expect(skill(name), name).toContain(needle);
  expect(skill("pipeline")).toContain("exact error code and failing line, redacted");
  expect(skill("pipeline")).toContain("grep -inC2 error");
  expect(skill("pipeline")).toContain("Match local builds to branch and commit.");
  expect(skill("test")).toContain("Copy it verbatim.");
  expect(skill("pipeline").split("## Steps")[0]).toContain("For a requested push use `dpek commit");
  expect(skill("test")).toContain("Run its test. Stop at that component.");
  const scope = skill("test").split("## Steps")[0];
  expect(scope).toContain("Choose one unless asked for both.");
  expect(scope).toContain("Stop at that component. No chain.");
  expect(scope).toContain("Run the component directly");
  expect(skill("research")).toContain("Separate support from live verification");
  expect(skill("test")).toContain("Omit for plain text.");
  expect(skill("pr")).toContain("general observation or plain text");
  expect(skill("pr").split("## Steps")[0]).toContain("Run a safe local check for requested proof.");
  expect(skill("pr")).toContain("Missing image? Ask.");
  expect(skill("review").split("## Steps")[0]).toContain("PR proof only? Use `pr`.");
  expect(skill("review")).toContain("Save `result.md`");
  expect(skill("review")).toContain("--evidence-file result.md --verify-head");
  for (const [name, file, needles] of [
    ["code", "impact", ["--references", "--keep", "--only"]],
    ["test", "preflight", ["baseline", "temporary", "restore"]],
    ["story", "details", ["--dry-run", "revision", "attachment"]],
    ["pr", "watch", ["--after-merge", "verified"]],
    ["pipeline", "diagnose", ["401", "403", "dpek pipeline permissions", "service connection"]],
    ["fabric", "fabric-commands", ["dpek fabric workspace roles", "401", "403"]],
  ] as const) {
    const ref = `references/${file}.md`;
    expect(skill(name)).toContain(ref);
    for (const needle of needles) expect(skill(name, ref), name).toContain(needle);
  }
});
