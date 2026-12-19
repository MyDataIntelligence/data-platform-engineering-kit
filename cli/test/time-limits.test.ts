import { readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const CALL = /^(?:describe|it|test|beforeAll|beforeEach|afterAll|afterEach)\b/;
// a { timeout } option right after the title of a test or suite, in any of its forms (it.skipIf(x)(, test.each([..])(, ...)
const OPTION = /^(?:describe|it|test)\b[\w.]*(?:\([^)]*\))?\(\s*(["'`])(?:\\.|(?!\1).)*\1\s*,\s*\{[^}]*\btimeout\b/;
// what follows the body of a test, suite or hook: milliseconds, a constant, or { timeout }
const AFTER = String.raw`,\s*(?:\d[\d_]*|[A-Z][A-Z0-9_]*|\{[^}]*\btimeout\b[^}]*\})\s*\);$`;

/** The lines (1-based) of a test file that set a time limit by hand. */
function ownLimits(text: string): number[] {
  const lines = text.split(/\r?\n/);
  const indent = (l: string) => /^\s*/.exec(l)![0].length;
  return lines.flatMap((line, i) => {
    const t = line.trim();
    if (/\bvi\.setConfig\(/.test(t) || OPTION.test(t) || (CALL.test(t) && new RegExp(AFTER).test(t))) return [i + 1];
    // `}, 60_000);` counts when it closes a test, suite or hook opened at its indentation, not a setTimeout
    if (new RegExp(String.raw`^\}\)?\s*` + AFTER).test(t)) {
      const opener = lines.slice(0, i).reverse().find((l) => l.trim() && indent(l) === indent(line) && !/^[})\]]/.test(l.trim()));
      if (opener && CALL.test(opener.trim())) return [i + 1];
    }
    return [];
  });
}

describe("time limits of the tests", () => {
  it("are found in every form vitest takes, and a setTimeout or a timeout option of the code under test is no limit", () => {
    const limits = [
      "vi.setConfig({ testTimeout: 60_000 });",
      'it("a", { timeout: 60_000 }, async () => {',
      'it.skipIf(x)("a", { retry: 1, timeout: 60_000 }, () => {',
      'describe.sequential("a", { timeout: SLOW }, () => {',
      'test.each([1])("a %s", { timeout }, () => {',
      "beforeAll(() => build(), 60_000);",
      'it("a", async () => {\n  await x();\n}, 60_000);',
      'describe("a", () => {\n  it("b", () => {});\n}, SLOW);',
      'it("a", async () => {\n  await x();\n}, { timeout: 60_000 });',
    ];
    for (const text of limits) expect(ownLimits(text), text).not.toEqual([]);
    const none = [
      "setTimeout(() => {\n  done();\n}, 1000);",
      'it("a", () => {\n  const t = setInterval(() => {\n    tick();\n  }, 20_000);\n});',
      'it("a", () => expect(f(a, 1000)));',
      'it("passes { timeout: 5 } on", () => expect(x).toEqual({ timeout: 5 }));',
      'spawnSync("git", [], { timeout: 5000 });',
    ];
    for (const text of none) expect(ownLimits(text), text).toEqual([]);
  });

  it("come from vitest.config.ts alone: no test file sets its own", () => {
    const own = readdirSync(here)
      .filter((n) => n.endsWith(".ts") && n !== basename(fileURLToPath(import.meta.url)))
      .flatMap((n) => {
        const text = readFileSync(join(here, n), "utf8");
        return ownLimits(text).map((at) => `${n}:${at} ${text.split(/\r?\n/)[at - 1].trim()}`);
      });
    expect(own).toEqual([]);
  });
});
