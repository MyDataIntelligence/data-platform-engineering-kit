import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { optionTable } from "../src/lib/commandTable.js";
import { checkCommandLines } from "../src/tools/lintSkills.js";

const repo = join(__dirname, "..", "..");

function walk(dir: string, name: RegExp, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", "dist", "build", ".git"].includes(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, name, out);
    else if (name.test(e.name)) out.push(p);
  }
  return out;
}

describe("every dpek line in the texts names what the command has", () => {
  it("skills, agents, slash commands, prompts, the team pack and the CLI's own strings: subcommands and options of the command table", async () => {
    const table = await optionTable();
    const texts = ["skills", "agents", "commands", "prompts", "guidelines", "team-pack"].flatMap((d) => walk(join(repo, d), /\.(md|ya?ml|toml|json|txt)$/));
    const guides = ["README.md", "cli/README.md", "vscode/README.md", "docs/releases/README.md", "docs/onboarding.md"];
    const files = [...texts, ...guides.map((guide) => join(repo, guide)), ...walk(join(repo, "cli", "src"), /\.ts$/)];
    expect(files.length).toBeGreaterThan(400);
    const errors: string[] = [];
    for (const f of files) checkCommandLines(relative(repo, f).replace(/\\/g, "/"), readFileSync(f, "utf8"), table, errors);
    expect(errors).toEqual([]);
  });

  it("finds a subcommand or an option the command does not have, and leaves prose and the global options alone", async () => {
    const table = await optionTable();
    const errors: string[] = [];
    const text = [
      "Follow it with `dpek pr watch`.",
      "Then `dpek pipeline logs --run 12 --faild --json`.",
      "dpek browse needs --repo (prose of an error message)",
      "# dpek team pack",
      "`dpek watch --pr 42` and `dpek team show --json` and `dpek stories list --view sprint --project test-project --fresh`",
      // the wiki flags belong to the page subcommands: wiki links parses its own
      "`dpek wiki read --page /Home --wiki-project test-project` and `dpek wiki links add --page /Home --wiki test-project.wiki`",
    ].join("\n");
    checkCommandLines("x.md", text, table, errors);
    expect(errors).toEqual(["x.md: dpek pr has no subcommand 'watch' (dpek pr --help)", "x.md: dpek pipeline logs has no option --faild (dpek pipeline logs --help)", "x.md: dpek wiki links has no option --wiki (dpek wiki links --help)"]);
  });
});
