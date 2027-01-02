import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { COPILOT_MAIN_MODEL, COPILOT_STRONG_MODEL } from "../src/lib/install.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8").replace(/\r\n/g, "\n");
const pkg = JSON.parse(read("cli/package.json")) as { name: string; version: string; repository: { url: string } };
const repo = /github\.com\/([^/]+\/[^/.]+)/.exec(pkg.repository.url)![1];

describe("the documented install works for a colleague without access to the repository", () => {
  it("README and onboarding start the install with npm; no step reads this repository", () => {
    for (const doc of ["README.md", "cli/README.md", "docs/onboarding.md"]) {
      const text = read(doc);
      const install = text.slice(text.search(/^## Install/m));
      expect(/```\w*\n([^`]*)```/.exec(install)?.[1].split("\n")[0], doc).toBe(`npm i -g ${pkg.name}`);
      // the repository is private: an anonymous read of its files is a 404
      expect(text, doc).not.toContain(`raw.githubusercontent.com/${repo}/`);
    }
  });

  it("the overview and release index point to the matching CLI and extension versions", () => {
    const editor = JSON.parse(read("vscode/package.json")) as { version: string };
    const index = read("docs/releases/README.md");
    for (const [file, notes, extension] of [
      ["README.md", "docs/releases/", "vscode/README.md"],
      ["docs/releases/README.md", "", "../../vscode/README.md"],
    ]) {
      const header = read(file).split(/^## /m)[0];
      expect(header, file).toContain(`[CLI ${pkg.version}](${notes}${pkg.version}.md)`);
      expect(header, file).toContain(`[VS Code ${editor.version}](${extension})`);
    }
    expect(read("vscode/README.md")).toContain(`Extension ${editor.version}`);
    for (const file of readdirSync(join(root, "docs/releases")).filter((f) => /^\d+\.\d+\.\d+\.md$/.test(f))) {
      expect(index, file).toContain(`](${file})`);
    }
  });

  it("README names no release but the package's, and says what the install does to the default agent and models", () => {
    const readme = read("README.md");
    for (const m of readme.matchAll(/Status: (\d+\.\d+\.\d+)|docs\/releases\/(\d+\.\d+\.\d+)\.md/g)) expect(m[1] ?? m[2]).toBe(pkg.version);
    for (const doc of ["README.md", "docs/agents.md"]) expect(read(doc), doc).not.toMatch(/default agent is (untouched|never touched)/i);
    expect(read("docs/agents.md")).toContain(`the main agent \`dpek\` and the cheap subagents get \`${COPILOT_MAIN_MODEL}\`, the second try \`${COPILOT_STRONG_MODEL}\``);
  });
});
