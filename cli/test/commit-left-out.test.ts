import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { filesLine, isProseForCli, looksLikeSecretFile } from "../src/lib/commitLeftOut.js";
import { hasWorkToCommit } from "../src/lib/gitx.js";
import { ctxFor, fakeFetch, makeRepo, sh, write } from "./helpers.js";

const repoTop = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** A repository without a .gitignore, on a story branch, with one tracked file. */
function setup() {
  const { dir } = makeRepo();
  sh(dir, ["config", "user.name", "Test"]);
  sh(dir, ["config", "user.email", "test@example.invalid"]);
  write(dir, "src/calc.py", "x = 1\n");
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-m", "chore: base"]);
  sh(dir, ["checkout", "-b", "feature/88-sweep"]);
  return dir;
}

const committed = (dir: string) => sh(dir, ["show", "--name-only", "--format=", "HEAD"]).split("\n").filter(Boolean).sort();
const commit = async (dir: string, ...more: string[]) => {
  const { ctx, lines, errs } = ctxFor(dir, fakeFetch([]).fn);
  const code = await main(["commit", "--type", "fix", "--subject", "pas het totaal aan", ...more], ctx);
  return { code, out: lines.join("\n"), err: errs.join("\n") };
};

describe("dpek commit takes every changed and new file, except what is no work", () => {
  it("a new .env or key file is left out, named, and ignored in this clone from then on; git add -f commits one on purpose", async () => {
    const dir = setup();
    write(dir, "src/calc.py", "x = 2\n");
    write(dir, ".env", "API_KEY=synthetic\n");
    write(dir, "deploy/id_rsa", "synthetic\n");
    write(dir, ".env.example", "API_KEY=\n");
    const first = await commit(dir);
    expect(first.code).toBe(0);
    expect(committed(dir)).toEqual([".env.example", "src/calc.py"]);
    expect(first.out).toContain("left out of this commit: .env, deploy/id_rsa (new, and named like a local secret: git ignores them in this clone from now on (.git/info/exclude); to commit one all the same (only when the user says so): git add -f <file>, then dpek commit again)");
    // git ignores them here now: a clean status, nothing left to commit, and the next commit says nothing about them
    expect(sh(dir, ["status", "--porcelain"])).toBe("");
    expect(hasWorkToCommit(dir)).toBe(false);
    write(dir, "src/calc.py", "x = 3\n");
    const second = await commit(dir);
    expect(second.out).not.toContain("left out");
    expect(committed(dir)).toEqual(["src/calc.py"]);

    // on purpose: the user's own git add -f
    sh(dir, ["add", "-f", ".env"]);
    const third = await commit(dir);
    expect(third.code).toBe(0);
    expect(committed(dir)).toEqual([".env"]);
    expect(third.out).not.toContain("left out");
  });

  it("the text files the skills have the agent write for a dpek command stay out, unstaged and not ignored; the same name in a folder, or tracked, is work", async () => {
    const dir = setup();
    write(dir, "pr.md", "tracked on purpose\n");
    sh(dir, ["add", "pr.md"]);
    sh(dir, ["commit", "-m", "docs: a tracked pr.md"]);
    write(dir, "pr.md", "tracked on purpose, changed\n");
    write(dir, "src/calc.py", "x = 2\n");
    for (const f of ["add.md", "bug.md", "replies.yaml", "report.md", "story-1.md"]) write(dir, f, "text for the CLI\n");
    write(dir, "docs/report.md", "a report that is work\n");
    const r = await commit(dir);
    expect(r.code).toBe(0);
    expect(committed(dir)).toEqual(["docs/report.md", "pr.md", "src/calc.py"]);
    expect(r.out).toContain('left out of this commit: add.md, bug.md, replies.yaml, report.md, story-1.md (new, and named like text written for a dpek command: not staged, the files stay here; to commit them all the same (only when the user says so): dpek commit --type fix --subject "pas het totaal aan" --skip-hooks left-out)');
    // only unstaged: info/exclude is shared by every worktree of the clone, where a report.md may be work
    expect(sh(dir, ["status", "--porcelain"]).split("\n")).toEqual(["?? add.md", "?? bug.md", "?? replies.yaml", "?? report.md", "?? story-1.md"]);
    expect(readFileSync(join(dir, ".git", "info", "exclude"), "utf8")).not.toMatch(/add\.md|report\.md/);
    // --json: the same facts as fields; the next commit names them again
    write(dir, "src/calc.py", "x = 3\n");
    write(dir, "s.md", "a section\n");
    const j = await commit(dir, "--json");
    const parsed = JSON.parse(j.out);
    expect(parsed.leftOut).toEqual({ secrets: [], prose: ["add.md", "bug.md", "replies.yaml", "report.md", "s.md", "story-1.md"], ignored: false });
    expect(parsed.paths).toEqual(["src/calc.py"]);
    // the user says they belong in the commit
    const kept = await commit(dir, "--skip-hooks", "left-out");
    expect(kept.code).toBe(0);
    expect(committed(dir)).toEqual(["add.md", "bug.md", "replies.yaml", "report.md", "s.md", "story-1.md"]);
  });

  it("--no-add: a text file the caller staged by name is committed; a staged secret stops the commit, nothing unstaged or ignored", async () => {
    const dir = setup();
    // the extension's file list: git add -- <files>, then dpek commit --no-add --push --json
    write(dir, "report.md", "the report the user wants in the repository\n");
    write(dir, "add.md", "not picked\n");
    sh(dir, ["add", "--", "report.md"]);
    const picked = await commit(dir, "--no-add", "--push", "--json");
    expect(picked.code).toBe(0);
    expect(JSON.parse(picked.out)).toMatchObject({ pushed: true, files: 1, paths: ["report.md"], added: ["report.md"] });
    expect(committed(dir)).toEqual(["report.md"]);
    expect(sh(dir, ["status", "--porcelain"])).toBe("?? add.md");

    write(dir, ".env", "API_KEY=synthetic\n");
    write(dir, "src/calc.py", "x = 2\n");
    sh(dir, ["add", "--", ".env", "src/calc.py"]);
    const head = sh(dir, ["rev-parse", "HEAD"]);
    const secret = await commit(dir, "--no-add", "--push", "--json");
    expect(secret.code).toBe(1);
    expect(secret.err).toBe('dpek: not committed: .env is new, staged and named like a local secret. Unstage: git restore --staged -- .env, then run the same command again; to commit it (only when the user says so): dpek commit --type fix --subject "pas het totaal aan" --push --no-add --skip-hooks left-out');
    expect(sh(dir, ["rev-parse", "HEAD"])).toBe(head);
    expect(sh(dir, ["diff", "--cached", "--name-only"]).split("\n")).toEqual([".env", "src/calc.py"]);
    expect(readFileSync(join(dir, ".git", "info", "exclude"), "utf8")).not.toContain("/.env");
    expect((await commit(dir, "--no-add", "--skip-hooks", "left-out")).code).toBe(0);
    expect(committed(dir)).toEqual([".env", "src/calc.py"]);
  });

  it("a push of commits that are there names what it left out too", async () => {
    const dir = setup();
    write(dir, "src/calc.py", "x = 2\n");
    sh(dir, ["commit", "-qam", "fix: unpushed"]);
    write(dir, ".env", "API_KEY=synthetic\n");
    const text = await commit(dir, "--push");
    expect(text.code).toBe(0);
    expect(text.out.split("\n")).toEqual([expect.stringMatching(/^pushed \w+ on feature\/88-sweep \(nothing new to commit\)$/), expect.stringMatching(/^left out of this commit: \.env \(new, and named like a local secret: git ignores it/)]);

    write(dir, "src/calc.py", "x = 3\n");
    sh(dir, ["commit", "-qam", "fix: unpushed again"]);
    write(dir, "pr.md", "a pull request text\n");
    const json = JSON.parse((await commit(dir, "--push", "--json")).out);
    expect(json).toMatchObject({ pushed: true, files: 0, leftOut: { secrets: [], prose: ["pr.md"], ignored: false } });
  });

  it("dpek commit --push alone: open work asks for the message before anything is staged; text left for dpek is no work", async () => {
    const dir = setup();
    write(dir, "src/calc.py", "x = 2\n");
    sh(dir, ["commit", "-qam", "fix: unpushed"]);
    write(dir, "pr.md", "a pull request text\n");
    const { ctx, lines, errs } = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["commit", "--push"], ctx)).toBe(0);
    expect(lines.join("\n")).toContain('pr.md (new, and named like text written for a dpek command: not staged, the file stays here; to commit it all the same (only when the user says so): dpek commit --subject "<what changed>" --push --skip-hooks left-out)');

    write(dir, "src/calc.py", "x = 3\n");
    write(dir, "notes/new.md", "new\n");
    expect(await main(["commit", "--push"], ctx)).toBe(1);
    expect(errs.join("\n")).toContain('--subject "<what changed>" is required');
    expect(sh(dir, ["diff", "--cached", "--name-only"])).toBe("");
    expect(sh(dir, ["status", "--porcelain", "--untracked-files=all"]).split("\n")).toEqual(["M src/calc.py", "?? notes/new.md", "?? pr.md"]);
  });

  it("only what was left out is new: nothing is committed and the answer says why", async () => {
    const dir = setup();
    write(dir, "add.md", "text for the CLI\n");
    const r = await commit(dir);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/nothing to commit: no staged or changed files\nleft out of this commit: add\.md/);
    expect(sh(dir, ["log", "-1", "--format=%s"])).toBe("chore: base");
  });

  it("the answer names the files of the commit, new ones first and marked", async () => {
    const dir = setup();
    write(dir, "src/calc.py", "x = 2\n");
    write(dir, "notes/new.md", "new\n");
    write(dir, "build/out.txt", "output\n");
    const r = await commit(dir);
    expect(r.out.split("\n")).toEqual([expect.stringMatching(/^committed \w+ on feature\/88-sweep: /), "files (3): build/out.txt (new), notes/new.md (new), src/calc.py"]);
    sh(dir, ["rm", "-q", "build/out.txt"]);
    write(dir, "src/calc.py", "x = 3\n");
    const j = JSON.parse((await commit(dir, "--json")).out);
    expect(j.files).toBe(2);
    expect(j.paths).toEqual(["build/out.txt", "src/calc.py"]);
    expect(j.added).toEqual([]);
    expect(j.deleted).toEqual(["build/out.txt"]);

    const many = Array.from({ length: 14 }, (_, i) => `src/m${String(i).padStart(2, "0")}.py`);
    expect(filesLine(["a.py", ...many], many.slice(0, 12), [])).toBe(`files (15): ${many.slice(0, 10).map((f) => `${f} (new)`).join(", ")}, and 5 more (2 new): git show --stat HEAD`);
    expect(filesLine(["a.py", "b.py"], [], ["b.py"])).toBe("files (2): a.py, b.py (deleted)");
  });

  it("what counts as a local secret, and as text for a dpek command (only at the top, or in the folder the command runs in)", () => {
    for (const f of [".env", ".env.local", "app/.env.production", "prod.env", "certs/server.pem", "keys/private.key", "store.pfx", "id_ed25519", ".netrc", ".pypirc", ".git-credentials", "conf/credentials.json"]) expect(looksLikeSecretFile(f), f).toBe(true);
    for (const f of [".env.example", ".env.sample", "example.env", "src/env.py", "docs/environment.md", "src/credentials.py", "keyboard.md", "id_rsa.pub"]) expect(looksLikeSecretFile(f), f).toBe(false);
    expect(isProseForCli("add.md")).toBe(true);
    expect(isProseForCli("docs/add.md")).toBe(false);
    expect(isProseForCli("cli/add.md", "cli")).toBe(true);
    expect(isProseForCli("README.md")).toBe(false);
  });

  it("every file name the skills, prompts and slash commands give to a text flag is one dpek commit leaves out", () => {
    const texts: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.md$/.test(name)) texts.push(readFileSync(p, "utf8"));
      }
    };
    for (const d of ["skills", "prompts", "commands", "agents"]) walk(join(repoTop, d));
    const flag = /--(?:body|append|replace|replies|text|details|notes|sections|content)-file\s+([A-Za-z0-9_-]+\.(?:md|ya?ml|txt))\b/g;
    const research = /research (?:save --file|template >)\s+([A-Za-z0-9_-]+\.md)\b/g;
    const names = new Set(texts.flatMap((t) => [...t.matchAll(flag), ...t.matchAll(research)].map((m) => m[1])));
    expect([...names]).toContain("add.md");
    expect([...names]).toContain("replies.yaml");
    expect([...names]).toContain("report.md");
    expect([...names].filter((n) => !isProseForCli(n))).toEqual([]);
  });
});
