import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { missingHint } from "../src/lib/goal.js";
import { smallRequest } from "../src/lib/goalSuggest.js";
import { ctxFor, fakeFetch, makeRepo, sh, write } from "./helpers.js";

/**
 * A next step the CLI or an agent text names is run as written by a small model: a usage error costs a process start and a
 * turn, and the model then invents the missing part or falls back to git. A bare `git push` is refused in opencode.
 */
const root = path.resolve(import.meta.dirname, "../..");

function repo() {
  const { dir, bare } = makeRepo();
  write(dir, ".agents/skills/_shared/references/team.yaml", 'branches:\n  protected: [main]\ncommits:\n  format: "{type}: {subject} (AB#{storyId})"\n  types: [feat, fix]\n');
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-m", "chore: team"]);
  sh(dir, ["push", "origin", "main"]);
  sh(dir, ["checkout", "-b", "feature/77-export"]);
  return { dir, bare };
}

/** The command of a hint, its placeholders filled the way a model fills them. */
const command = (hint: string) =>
  hint
    .replace(/^ -> /, "")
    .replace(/<type>/g, "fix")
    .match(/"[^"]*"|\S+/g)!
    .map((a) => a.replace(/^"|"$/g, "").replace(/^<what changed>$/, "export fixed"))
    .slice(1);

describe("next-step lines name commands that run as written", () => {
  it("goal check's hints for open changes and unpushed commits run without a usage error and push", async () => {
    const { dir, bare } = repo();
    const { ctx, errs } = ctxFor(dir, fakeFetch([]).fn);
    write(dir, "src/export.py", "x = 1\n");
    const open = missingHint("repo: uncommitted changes");
    expect(open).not.toMatch(/ -m /);
    expect(await main(command(open), ctx), errs.join("\n")).toBe(0);
    expect(sh(bare, ["rev-parse", "feature/77-export"])).toBe(sh(dir, ["rev-parse", "HEAD"]));
    write(dir, "src/export.py", "x = 2\n");
    sh(dir, ["commit", "-am", "fix: two"]);
    const ahead = missingHint("repo: 1 commit(s) not pushed");
    expect(ahead).not.toMatch(/git push/);
    expect(await main(command(ahead), ctx), errs.join("\n")).toBe(0);
    expect(sh(bare, ["rev-parse", "feature/77-export"])).toBe(sh(dir, ["rev-parse", "HEAD"]));
  });

  it("a small request to push names dpek commit --push, not the bare git push opencode refuses", () => {
    expect(smallRequest("push de fix en maak de PR", { branch: "feature/77-export" })?.steps).toEqual(["dpek commit --push", "dpek pr create"]);
  });

  it("every agent and skill line that names dpek errors learn gives the --cause and --fix it needs", () => {
    const files: string[] = [];
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(md|toml)$/.test(e.name)) files.push(p);
      }
    };
    for (const d of ["agents", "skills", "commands", "prompts"]) walk(path.join(root, d));
    const bad = files.flatMap((f) => [...fs.readFileSync(f, "utf8").matchAll(/`dpek errors learn[^`]*`/g)].filter((m) => !/--cause .*--fix /.test(m[0])).map((m) => `${path.relative(root, f)}: ${m[0]}`));
    expect(bad).toEqual([]);
  });
});
