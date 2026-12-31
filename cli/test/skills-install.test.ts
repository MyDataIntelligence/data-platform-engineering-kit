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
    const implementation = compact.find((e) => e.rel === "code/SKILL.md")!.content;
    expect(implementation.split("\n---\n")[0]).toContain("'story 123 doen'");
    const story = compact.find((e) => e.rel === "story/SKILL.md")!.content;
    expect(story.split("\n---\n")[0]).toContain("'begin aan story 123'");
    expect(story.split("\n---\n")[0]).toContain("Runs stories");
    for (const text of [story, implementation]) {
      expect(text).toContain("`dpek story context --id 123`. Stay on branch. No start or remote writes.");
      expect(text.indexOf("dpek story context --id 123")).toBeLessThan(text.indexOf("dpek story start --id 123"));
    }
    expect(story).toContain("“Begin aan”, “start” or “klaarzetten” alone? Use Start and stop.");
    expect(implementation.split("## Steps")[0]).toContain("“Begin aan” or “start” alone? Use `story` and stop after branch setup.");
    expect(implementation).toContain("Keep original tests. Add boundary cases to the nearest suite.");
    expect(implementation).toContain("dpek impact --scope");
    expect(implementation.split("## Steps")[0]).toContain("Do not ask again for a requested commit, push or PR.");
    expect(implementation).toContain("After tests, only publish what was requested.");
    const research = compact.find((e) => e.rel === "research/SKILL.md")!.content;
    expect(research.split("## Steps")[0]).toContain("No probes, web, API calls or trial runs.");
    expect(research).toContain("quote the local source");
    expect(research.indexOf("No probes")).toBeLessThan(research.indexOf("dpek probe "));
    expect(implementation).not.toContain("Add boundary tests in a new file");
    expect(story).toContain("dpek workitem comment --id 123 --text-file");
    expect(story).toContain("`dpek story show --id 123 --draft-file`. Create the new draft at that exact path.");
    expect(story).toContain("Keep each `## ` heading. Turn known facts into verifiable criteria as bullets.");
    expect(story).toContain("`dpek story refine --id 123 --body-file <file> [--rev N]`");
    expect(implementation).toContain("Run exact example inputs. Print I/O and units.");
    expect(story).toContain("Any start can push and link, even with `--work` or `--context`.");
    expect(implementation).toContain("No start or remote writes. Even `--work` can push.");
    expect(story).toContain("dpek story start --id 123 --work");
    expect(story.indexOf("--work")).toBeLessThan(story.indexOf("### Start"));
    expect(story).toContain("Preparing a story for development uses Start.");
    expect(story.indexOf("“klaarzetten” alone?")).toBeLessThan(story.indexOf("### Start"));
    expect(implementation).toContain("Pure rename? Check diff and examples. No new files.");
    expect(story).toContain("Start alone sets branch, link and state");
    const review = compact.find((e) => e.rel === "review/SKILL.md")!.content;
    expect(review.split("\n---\n")[0]).toContain("'verwerk de review-comments'");
    expect(review).toContain("To handle your PR threads, push verified fixes to this PR and post replies. Honor narrower requests.");
    expect(review).toContain("Blocked? Cite the rule.");
    expect(review).toContain("Reuse current feedback and story. If either is missing or stale,");
    expect(review).toContain("If authorized, check Git status/diff/index in one call (stages all). Push separately");
    expect(review).toContain("No tests? Run an example before pushing.");
    expect(review).toContain("Chain short tests and Git checks with `&&`.");
    expect(review.indexOf("Chain short tests")).toBeLessThan(review.indexOf("Push separately"));
    expect(review).toContain("`dpek comments get --pr 42 --context`. Check file limits.");
    expect(review).toContain("Reuse verified HEAD if unchanged.");
    expect(review).toContain("Requested PR proof? Only observed I/O.");
    expect(review).toContain("Pure rename? Verify without new files. Behavior change? Add regression tests.");
    expect(review).toContain("Use `fixed` only after verifying the pushed fix.");
    expect(review).toContain("Never claim a change in a reply until confirmed on the PR branch.");
    expect(review).toContain("Include the cause in the observation if asked.");
    expect(review).toContain("If publication fails, stop and check before retrying.");
    expect(review).toMatch(/dpek comments reply --pr 42 --reply "7@[a-f0-9]{12}:fixed:/);
    expect(review).toMatch(/--reply "8@[a-f0-9]{12}::/);
    expect(review).toContain("replyRef");
    expect(review).toContain("Never resend");
    expect(review).toContain("Leave those open");
    expect(review).toContain("Local edits only? No commit, push, PR update or reply.");
    expect(review).toContain("CI repair alone never authorizes review work");
    expect(review).toContain("Apply requested edits even without a thread.");
    expect(review).toContain("Inspect only? Read open threads now. No writes or waiting.");
    expect(review).toMatch(/Verify the diff, even for renames\..*\n3\. After editing, test\./);
    const pipeline = compact.find((e) => e.rel === "pipeline/SKILL.md")!.content;
    expect(pipeline).toContain("Report new feedback and stop unless the user requested review work.");
    expect(pipeline).toContain('For a requested push use `dpek commit --type fix --subject "<fix>" --push`');
    expect(pipeline).toContain("Omit `--push` for commit only. No raw Git push.");
    expect(pipeline).toContain("Topic branch and PR only on request. A push alone excludes PR edits.");
    expect(pipeline).toContain("Check status/diff/index in one call. Commit stages all.");
    expect(pipeline).toContain("CI logs alone do not prove local failure.");
    expect(pipeline).toContain("Story scope defines the feature. A requested CI fix may need a dependency outside it. Fix only the proven cause.");
    expect(pipeline).toContain("Respect user and team file limits. Blocked? Ask before editing.");
    const beforeCi = pipeline.split(/`dpek (?:wait|pipeline) /, 1)[0];
    expect(beforeCi).toContain("Given logs? Grep errors with context first.");
    expect(beforeCi).toContain("No CI indicated? Skip CI calls.");
    expect(beforeCi).toContain("Diagnosis? Explain run, step, error and code. Redact secrets. Stop.");
    expect(beforeCi).toContain("Repair? Reproduce locally. Find and run the existing test BEFORE editing, even on a clean tree. Fix and retest.");
    expect(beforeCi).toContain("Once logs pinpoint the failure, group reads and reproduction.");
    expect(beforeCi).toContain("Chain short tests and Git checks with `&&`. Inspect before publishing.");
    expect(beforeCi).toContain("`dpek test changed --run` needs `--require-pass`");
    expect(pipeline).toContain("CI without logs? `dpek pipeline logs --failed`");
    expect(implementation).toContain("Check status/diff/index first in one call.");
    for (const text of [implementation, review, pipeline]) expect(text).toContain("Mixed? Add `--only <file>` per file.");
    expect(implementation).toContain("Reread stale or partial feedback.");
    expect(implementation).toContain("Preserve unrelated work.");
    expect(implementation).toContain("PR proof if asked?");
    expect(implementation).toMatch(/If asked, push separately[^\n]*--evidence-file \S+ --verify-head/);
    expect(implementation).toContain("Verify they passed before publishing.");
    expect(implementation).toContain("Only if the entire set was requested");
    expect(implementation).toContain('--all-repos --subject "<what>" --body-dir');
    expect(implementation).toContain("For `&&` add `--require-pass`");
    expect(implementation).toContain("Apply requested PR fixes even without a thread.");
    for (const text of [implementation, review]) expect(text).toContain("Test changed and unchanged cases. Fix failures");
    expect(review).toContain("New spec? Update your tests.");
    expect(review).toContain("Run exact examples inline on final code. Print inputs and actual outputs.");
    expect(review).toContain("After a verified push, chain proof `&&` replies if both requested.");
    expect(review).toMatch(/2\. Apply requested edits.*\n3\. After editing, test\..*Add regression tests\..*Fix failures\..*Rerun tests.*\n4\. Check the results first\. Stop on failure\. If authorized, check Git status\/diff\/index .*Push separately/);
    const testing = compact.find((e) => e.rel === "test/SKILL.md")!.content;
    for (const text of [implementation, review, testing]) {
      const proof = text.split("\n").find((line) => line.includes("--evidence-file"));
      expect(proof).toContain("Only observed I/O. No headings, counts or logs.");
    }
    expect(testing).toContain("dpek criteria plan --id 123 --only cd");
    expect(testing).toContain("Use existing local checks. One component's output or export? Run its test.");
    expect(testing).toContain("Components together? Run the chain. Never guess paths.");
    expect(testing).toContain("Omit sensitive data. Keep short, safe output intact with version. Save only requested I/O");
    expect(testing).toContain("Only for requested PR evidence");
    expect(testing).toContain("Add `--verify-head` after pushing a fix.");
    expect(testing).toContain("For `&&` add `--require-pass`");
    expect(implementation).toContain("Comments need consent");
    expect(review).toContain("Batch requested replies");
    expect(review).toContain("Name the fix and its SHA.");
    expect(review).toContain("`replyRef` from text or JSON");
    expect(review).toContain("dpek test changed --run --require-pass");
    expect(review).toContain("Chain short tests and Git checks with `&&`. Use `dpek test changed --run --require-pass --brief`.");
    const pr = compact.find((e) => e.rel === "pr/SKILL.md")!.content;
    const header = pr.split("\n---\n")[0];
    expect(header).toContain("Local changes use dpek commit --pr. Tested? Include --body-file <tmp> with test heading and observed I/O.");
    expect(header).toMatch(/one command: dpek pr create --summary-text .*for committed work/);
    expect(pr).toMatch(/dpek pr update --pr 42 --section .*--append-file .*--keep-rest/);
    expect(pr).toContain("`dpek wait --pr 42 --until vote` or `--until comment`");
    expect(pr).toContain("--until merged");
    expect(pr).toContain("dpek status --delivery --all-repos");
    expect(pr).toContain("dpek pr comment --pr 42 --file");
    expect(pr).toContain("Repeat only if running or after a push.");
    expect(pr).toContain("Open feedback now? `dpek comments get --pr 42 --context`. Read only.");
    expect(pr.indexOf("Open feedback now?")).toBeLessThan(pr.indexOf("--until comment"));
    expect(pr).toMatch(/--evidence-file .*After push add `--verify-head`/);
    expect(pr).toContain("explicitly requested set use `--all-repos --body-dir");
    expect(pr).toMatch(/Extra comment only on explicit request .*--yes-comment/);
    expect(pr).toContain("Check status/diff/index. Reuse current `--work` PR steps only if one repo, all edits tested and in scope, else `code`.");
    for (const text of [pr, implementation]) {
      const file = text.indexOf("First write a regular file outside the repo");
      const arg = text.indexOf("Add `--body-file <path>`");
      expect(file).toBeGreaterThan(0);
      expect(file).toBeLessThan(arg);
      expect(text.slice(file, arg)).toContain("test heading and exact observed I/O");
    }
    expect(pr).toMatch(/Committed\?.*Add `--title` or `--work-item` only on request\./);
    expect(pr).toContain("Failed tests? Stop. Tested?");
    expect(pr).toContain("exact observed I/O for unchanged code.");
    expect(pr.indexOf("Add `--body-file <path>`")).toBeLessThan(pr.indexOf("\ndpek pr create --summary-text"));
    expect(pr).toContain("Wait for their explicit choice. Silence or cancellation never authorizes a retry.");
    expect(implementation).toMatch(/Swap `--push` for `--pr .*never with `--only`/);
    expect(implementation).toContain("Never repeat a successful write.");
    expect(review).toContain("Previews are incomplete.");
    expect(review).toContain("Use `--json` instead only if PR stories are current.");
    expect(review).toContain("reviewed `replyRef` from text or JSON (complete `wait` too).");
    expect(review).toContain("Recheck latest build and threads.");
    expect(review).toContain("Thread changed or missing? Reread feedback, replies and status.");
    expect(review).toContain("Never resend a posted answer or drop a reference.");
    for (const name of ["pipeline", "pr"]) {
      expect(compact.find((e) => e.rel === `${name}/SKILL.md`)!.content).toContain("dpek wait --pr 42 --after-push");
    }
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
