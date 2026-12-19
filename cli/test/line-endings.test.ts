import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

describe("line endings of a checkout", () => {
  it(".gitattributes gives the files LF, as CI sees them, whatever core.autocrlf says, and the Windows scripts CRLF", () => {
    const files = ["install.sh", "skills/start-here/SKILL.md", "cli/test/helpers.ts", "cli/package.json", "install.ps1", "Install-dpek.cmd"];
    const r = spawnSync("git", ["check-attr", "text", "eol", "--", ...files], { cwd: root, encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
    const eol = Object.fromEntries(r.stdout.split(/\r?\n/).filter((l) => l.includes(": eol: ")).map((l) => [l.split(": ")[0], l.split(": ")[2]]));
    expect(eol).toEqual({ "install.sh": "lf", "skills/start-here/SKILL.md": "lf", "cli/test/helpers.ts": "lf", "cli/package.json": "lf", "install.ps1": "crlf", "Install-dpek.cmd": "crlf" });
    expect(r.stdout).not.toContain("text: unset"); // none of them is taken for binary
  });
});
