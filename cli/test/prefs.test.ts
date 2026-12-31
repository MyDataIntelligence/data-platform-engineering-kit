import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { prefKey } from "../src/lib/prefs.js";
import { commands, main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, sh, tmp, write, type Route } from "./helpers.js";

// `prefs share` commits in a throw-away worktree with the developer's own git identity; CI has none
for (const k of ["AUTHOR", "COMMITTER"]) {
  process.env[`GIT_${k}_NAME`] = "Test User";
  process.env[`GIT_${k}_EMAIL`] = "test@example.com";
}

const plugin = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "plugins", "opencode2", "dpek-session-size.js");
type Plugin = { tracker: (d: string, env: NodeJS.ProcessEnv, now?: () => number) => { onEvent: (e: unknown) => void }; prefKey: (t: string) => string };
const PR_BASE = "/ferron-org/test-project/_apis/git/repositories/test-repo/pullrequests";

function world() {
  const { dir, bare } = makeRepo();
  write(dir, ".agents/skills/_shared/references/team.yaml", "language: en\nrepositories:\n  - name: test-repo\n    defaultTarget: main\n");
  write(dir, "src/export.py", "def export():\n    return 1\n");
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-m", "chore: team pack"]);
  sh(dir, ["push", "origin", "main"]);
  sh(dir, ["checkout", "-b", "feature/5-work"]);
  // the agents' global folders on this (synthetic) PC: opencode and Codex
  const home = tmp("dpek-home-");
  mkdirSync(join(home, ".config", "opencode"), { recursive: true });
  mkdirSync(join(home, ".codex"), { recursive: true });
  return { dir, bare, home };
}

describe("dpek prefs context", () => {
  it("keeps the two switches independent across sessions in a checkout and leaves another checkout alone", async () => {
    const api = fakeFetch([]);
    const { ctx, lines } = ctxFor(makeRepo().dir, api.fn);
    const context = async (session: string, ...args: string[]) => {
      lines.length = 0;
      expect(await main(["prefs", "context", "--session", session, ...args, "--json"], ctx)).toBe(0);
      return JSON.parse(lines.join("\n"));
    };
    expect(await context("ses_first", "agents", "off")).toMatchObject({ agents: false, skills: true });
    expect(await context("ses_next")).toMatchObject({ agents: false, skills: true });
    expect(await context("ses_next", "skills", "off")).toMatchObject({ agents: false, skills: false });
    const other = { ...ctx, cwd: makeRepo().dir };
    lines.length = 0;
    expect(await main(["prefs", "context", "--session", "ses_first", "--json"], other)).toBe(0);
    expect(JSON.parse(lines.join("\n"))).toMatchObject({ agents: true, skills: true });
    expect(await context("ses_first", "both", "on")).toMatchObject({ agents: true, skills: true });
    expect(api.calls).toEqual([]);
  });

  it("rejects a malformed session before saving any preference", async () => {
    const { ctx, lines, errs } = ctxFor(makeRepo().dir, fakeFetch([]).fn);
    expect(await main(["prefs", "context", "--session", "../other", "both", "off", "--json"], ctx)).toBe(1);
    expect(errs.join("\n")).toContain("valid OpenCode session");
    lines.length = 0;
    expect(await main(["prefs", "context", "--session", "ses_ok", "--json"], ctx)).toBe(0);
    expect(JSON.parse(lines.join("\n"))).toMatchObject({ agents: true, skills: true });
  });
});

describe("dpek prefs: a correction said in two chats becomes the user's own rule", () => {
  it("proposal after the second chat, said once; accept; guidelines show and every agent get it; share; a newer opposite rule wins", async () => {
    const { dir, bare, home } = world();
    const posted: any[] = [];
    const routes: Route[] = [
      { method: "POST", match: new RegExp(PR_BASE + "\\?"), respond: (c) => (posted.push(c.body), { body: { pullRequestId: 77 } }) },
      { match: new RegExp(PR_BASE + "\\?.*searchCriteria"), respond: () => ({ body: { value: [] } }) },
    ];
    const { ctx, lines } = ctxFor(dir, fakeFetch(routes).fn);
    ctx.env.HOME = home;
    ctx.now = () => Date.parse("2026-12-02T10:00:00Z");
    const dpek = async (...argv: string[]) => {
      lines.length = 0;
      expect(await main(argv, ctx, commands)).toBe(0);
      return lines.join("\n");
    };

    // two chats in opencode (the plugin), each with the same correction in other words
    const m = (await import(pathToFileURL(plugin).href)) as Plugin;
    const t = m.tracker(dir, { DPEK_CONFIG_HOME: ctx.env.DPEK_CONFIG_HOME! });
    const say = (session: string, text: string) => t.onEvent({ type: "session.inbox.enqueued", location: { directory: dir }, data: { sessionID: session, item: { type: "user", payload: { text } } } });
    say("ses_1", "Maak de export. Geen unit tests toevoegen.");
    say("ses_1", "geen unit tests toevoegen!"); // the same chat again: still one chat
    expect(await dpek("status", "--help")).not.toContain("you said this");
    expect(await dpek("guidelines", "show", "--paths", "src/export.py")).not.toMatch(/you said this|Your own rules/);
    say("ses_2", "kun je aub geen unit test toevoegen");

    // the next dpek command says it once, in one line, and does not stop the work; also when that command fails
    lines.length = 0;
    expect(await main(["guidelines", "show"], ctx, commands)).toBe(1);
    const first = lines.join("\n");
    expect(first).toContain('dpek: you said this in 2 chats: "kun je aub geen unit test toevoegen". Make it a standing rule? dpek prefs accept 1');
    expect(await dpek("guidelines", "show", "--paths", "src/export.py")).not.toContain("you said this");

    expect(await dpek("prefs", "accept", "1")).toContain("rule 1 is one of your own rules now");
    const shown = await dpek("guidelines", "show", "--paths", "src/export.py");
    expect(shown).toContain("Your own rules (dpek prefs; this PC, every repository; the repository wins on a conflict):\n- kun je aub geen unit test toevoegen");
    expect(JSON.parse(await dpek("guidelines", "show", "--paths", "src/export.py", "--json")).personal).toEqual(["kun je aub geen unit test toevoegen"]);
    // every agent on this PC, also one that does not know dpek: its global instruction file; never the repository
    for (const f of [join(home, ".config", "opencode", "AGENTS.md"), join(home, ".codex", "AGENTS.md")]) expect(readFileSync(f, "utf8")).toContain("- kun je aub geen unit test toevoegen\n<!-- end dpek personal rules -->");
    expect(existsSync(join(home, ".claude"))).toBe(false);
    expect(sh(dir, ["status", "--porcelain"]).trim()).toBe("");

    // to the team only on request: a pull request to the team's guideline file
    expect(await dpek("prefs", "share", "1")).toContain("proposed to the team in .agents/skills/_shared/references/team-knowledge.md");
    expect(posted).toHaveLength(1);
    expect(sh(bare, ["show", `${posted[0].sourceRefName.replace("refs/heads/", "")}:.agents/skills/_shared/references/team-knowledge.md`])).toContain("- kun je aub geen unit test toevoegen");

    // a newer rule that says the opposite wins; the old one is proposed for removal
    expect(await dpek("prefs", "add", "wel unit tests toevoegen")).toContain("it says the opposite of your older rule 1");
    expect(await dpek("prefs", "list")).toContain("rule 1 and 2 say the opposite; the newer (2) counts. Remove the old one: dpek prefs remove 1");
    expect(await dpek("guidelines", "show", "--paths", "src/export.py")).toMatch(/Your own rules[^\n]*\n- wel unit tests toevoegen$/);
    await dpek("prefs", "remove", "1");
    await dpek("prefs", "remove", "2");
    // no rules left: the block leaves the agents' files again
    expect(existsSync(join(home, ".codex", "AGENTS.md"))).toBe(false);
  });

  it("the plugin and the CLI recognise a rule by the same words (no model)", async () => {
    const m = (await import(pathToFileURL(plugin).href)) as Plugin;
    for (const s of ["Geen unit tests toevoegen.", "kun je aub geen unit-testmodule meenemen?", "Don't add a docs folder", "Bestaand bestand hergebruiken en hernoemen", "--no-verify bij een hook die niets met de wijziging te maken heeft"])
      expect(m.prefKey(s)).toBe(prefKey(s));
    expect(prefKey("Geen unit tests toevoegen!")).toBe(prefKey("geen unit test toevoegen aub"));
  });
});

it("can keep a reviewed project rule over stdin without creating a personal preference", async () => {
  const { dir, home } = world();
  const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
  ctx.env.HOME = home;
  const text = "Vergelijk voortaan bestaande modules.";
  ctx.stdin = () => text;
  expect(await main(["guidelines", "keep", "--stdin", "--topic", "workflow", "--json"], ctx, commands)).toBe(0);
  expect(readFileSync(join(dir, JSON.parse(lines.join("\n")).file), "utf8")).toContain(text);
  lines.length = 0;
  ctx.stdin = () => JSON.stringify([text]);
  expect(await main(["prefs", "scan", "--stdin", "--json"], ctx, commands)).toBe(0);
  expect(JSON.parse(lines.join("\n"))).toEqual({ suggestions: [], existing: 1 });
  lines.length = 0;
  expect(await main(["prefs", "list", "--json"], ctx, commands)).toBe(0);
  expect(JSON.parse(lines.join("\n")).active).toEqual([]);
});

it("reports the actual OpenCode instruction block and the linked file patterns on demand", async () => {
  const { dir, home } = world();
  const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
  ctx.env.HOME = home;
  ctx.env.OPENCODE_CONFIG_DIR = join(home, ".config", "opencode");
  const call = async (...args: string[]) => {
    lines.length = 0;
    expect(await main(args, ctx, commands)).toBe(0);
    return JSON.parse(lines.join("\n"));
  };
  await call("prefs", "add", "Keep answers short.", "--json");
  await call("prefs", "add", "Use a table.", "--for", "pipeline", "--json");
  await call("guidelines", "keep", "Check every input.", "--topic", "workflow", "--applies-to", "*.py", "--json");
  write(dir, ".github/instructions/second.instructions.md", '---\napplyTo: "src/**"\n---\nRead [workflow](../guidelines/workflow.md).');
  const view = () => call("prefs", "profile", "--project", "--json");
  const data = await view();
  expect(data.active).toMatchObject([{ included: true }, { included: true, scope: "pipeline" }]);
  const rule = data.project.find((r: { text: string }) => r.text === "Check every input.");
  expect(rule.patterns.sort()).toEqual(["*.py", "src/**"]);
  expect((await call("prefs", "profile", "--json")).project).toBeUndefined();
  write(dir, "AGENTS.md", "- Use this repository's release script.");
  write(home, ".config/opencode/AGENTS.md", "- Keep answers short.\n");
  expect((await view()).active).toMatchObject([{ included: false }, { included: false }]);
  expect((await view()).project).toContainEqual(expect.objectContaining({ file: "AGENTS.md", patterns: ["**"] }));
});
