import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DpekError } from "./errors.js";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * The package folder (`cli/` in a checkout, `.../dpek` when installed): the nearest folder with a package.json,
 * at most two levels up. This code runs from `src/lib` (tests and a tsc build) or from `dist` (the bundle).
 */
export function packageDir(dir = here): string {
  for (const d of [dir, join(dir, ".."), join(dir, "..", "..")]) if (existsSync(join(d, "package.json"))) return d;
  return join(dir, "..", "..");
}

/** Directory that holds the bundled `skills/` and `commands/` (the repo root in a checkout, cli/pack in the npm package). */
export function packRoot(): string {
  const pkg = packageDir();
  for (const c of [join(pkg, ".."), join(pkg, "pack")]) {
    if (existsSync(join(c, "skills")) && existsSync(join(c, "commands"))) return c;
  }
  throw new DpekError("the bundled skills are missing from this installation; reinstall with 'npm i -g data-platform-engineering-kit'");
}

/**
 * Directory of the default team prompts. An installed package reads its `pack/prompts` first (what `npm i -g` ships); a
 * source checkout (src/ in the package folder) reads its own `prompts/` first, not the copy an earlier build left in pack/.
 * The other one is the fallback. A folder only counts when it holds the prompt files.
 */
export function promptsRoot(dirOfThisFile = here): string {
  const pkg = packageDir(dirOfThisFile);
  const order = [join(pkg, "pack", "prompts"), join(pkg, "..", "prompts")];
  if (existsSync(join(pkg, "src"))) order.reverse();
  for (const c of order) {
    if (existsSync(join(c, "story-run.md"))) return c;
  }
  throw new DpekError("the default prompts are missing from this installation (no prompts/story-run.md); reinstall with 'npm i -g data-platform-engineering-kit'");
}

export function cliVersion(): string {
  try {
    return (JSON.parse(readFileSync(join(packageDir(), "package.json"), "utf8")) as { version: string }).version;
  } catch {
    return "0.0.0";
  }
}

/** The oldest Node major the package promises (`engines.node`, ">=22"); null when its package.json could not be read. */
export function cliNodeMajor(pkg = packageDir()): number | null {
  try {
    const range = (JSON.parse(readFileSync(join(pkg, "package.json"), "utf8")) as { engines?: { node?: string } }).engines?.node;
    const m = /^>=\s*v?(\d+)/.exec(range ?? "");
    return m ? Number(m[1]) : null;
  } catch {
    return null;
  }
}

export function cliPackageName(): string {
  try {
    return (JSON.parse(readFileSync(join(packageDir(), "package.json"), "utf8")) as { name: string }).name;
  } catch {
    return "data-platform-engineering-kit";
  }
}

export const sha256 = (s: string): string => createHash("sha256").update(s, "utf8").digest("hex");

/** Relative POSIX paths of all files below dir, sorted. */
export function listFiles(dir: string, base = dir): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...listFiles(p, base));
    else out.push(p.slice(base.length + 1).replace(/\\/g, "/"));
  }
  return out;
}

export const readPackFile = (path: string): string => readFileSync(path, "utf8").replace(/^﻿/, "").replace(/\r\n/g, "\n");

/**
 * Mark a file as installed by dpek: `<!-- dpek <version> -->` in markdown (after the front matter, which must stay
 * first), `# dpek <version>` in other text files.
 */
export function stamp(rel: string, content: string, version: string): string {
  const isMd = rel.endsWith(".md");
  const isJs = /\.(m?js|tsx?)$/.test(rel);
  const mark = isMd ? `<!-- dpek ${version} -->` : isJs ? `// dpek ${version}` : `# dpek ${version}`;
  const fm = /^---\n[\s\S]*?\n---\n/.exec(content);
  if (isMd && fm) return `${fm[0]}${mark}\n${content.slice(fm[0].length)}`;
  return `${mark}\n${content}`;
}
