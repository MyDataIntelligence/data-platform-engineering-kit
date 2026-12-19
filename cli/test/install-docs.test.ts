import { readFileSync } from "node:fs";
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
    for (const doc of ["README.md", "docs/onboarding.md"]) {
      const text = read(doc);
      const install = text.slice(text.search(/^## Install/m));
      expect(/```\w*\n([^`]*)```/.exec(install)?.[1].split("\n")[0], doc).toBe(`npm i -g ${pkg.name}`);
      // the repository is private: an anonymous read of its files is a 404
      expect(text, doc).not.toContain(`raw.githubusercontent.com/${repo}/`);
    }
  });

  it("README names no release but the package's, and says what the install does to the default agent and models", () => {
    const readme = read("README.md");
    for (const m of readme.matchAll(/Status: (\d+\.\d+\.\d+)|docs\/releases\/(\d+\.\d+\.\d+)\.md/g)) expect(m[1] ?? m[2]).toBe(pkg.version);
    for (const doc of ["README.md", "docs/agents.md"]) expect(read(doc), doc).not.toMatch(/default agent is (untouched|never touched)/i);
    expect(read("docs/agents.md")).toContain(`the main agent \`dpek\` and the cheap subagents get \`${COPILOT_MAIN_MODEL}\`, the second try \`${COPILOT_STRONG_MODEL}\``);
  });
});
