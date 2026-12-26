import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { DpekError } from "./errors.js";
import { repoNameOf } from "./target.js";
import { checkPrText } from "./prOpen.js";
import { shellSafeText } from "./prNoise.js";
import { teamOrStop } from "./team.js";

/** Consume only the directory of a set publication. Pass all other flags through unchanged. */
export function takeBodyDir(args: string[], mode: "commit" | "create" = "commit"): { dir: string; rest: string[] } {
  const starts = args.flatMap((arg, i) => arg === "--body-dir" || arg.startsWith("--body-dir=") ? [i] : []);
  const i = starts[0];
  const separate = args[i] === "--body-dir";
  const dir = separate ? args[i + 1] : args[i]?.slice("--body-dir=".length);
  const publishes = mode === "commit" ? args.includes("--pr") : args[0] === "create";
  if (!publishes || starts.length !== 1 || !dir?.trim() || (separate && dir.startsWith("-")) || args.includes("--"))
    throw new DpekError(`use dpek ${mode === "commit" ? "commit --pr" : "pr create"} --all-repos --body-dir <folder> with one folder of PR texts`);
  return { dir, rest: args.filter((_, n) => n !== i && (!separate || n !== i + 1)) };
}

function checkFolder(folder: string): void {
  for (let p = folder; ; p = dirname(p)) {
    if (basename(p).toLowerCase() === ".git" || existsSync(join(p, ".git")))
      throw new DpekError("save --body-dir outside all repositories so no evidence can be committed with the code");
    if (dirname(p) === p) break;
  }
}

/** Freeze the bodies before any repository starts staging or publishing. Never reuse another repository's text. */
export function setPrBodies(folder: string, repos: { name: string; dir: string }[], changed: (dir: string) => number) {
  const input = resolve(folder);
  checkFolder(input);
  let entries: Set<string>;
  try {
    if (!lstatSync(input).isDirectory()) throw new Error();
    checkFolder(realpathSync(input));
    entries = new Set(readdirSync(input));
  } catch (e) {
    if (e instanceof DpekError) throw e;
    throw new DpekError("--body-dir must be a readable directory outside all repositories, not a link");
  }
  const names = new Set<string>();
  const bodies = new Map<string, { file: string; text: string }>();
  const unused = new Map<string, string>();
  for (const { name, dir } of repos) {
    const key = name.normalize("NFC").toLowerCase();
    if (!name.trim() || /[\\/:*?"<>|\x00-\x1f]/.test(name) || name === "." || name === ".." ||
        names.has(key) || repoNameOf(dir) !== name)
      throw new DpekError("--body-dir requires distinct repository names matching the checkouts. Use --body-file per repository.");
    names.add(key);
    const filename = name + ".md";
    if (!changed(dir)) {
      if (entries.has(filename)) unused.set(dir, filename);
      continue;
    }
    const file = join(input, filename);
    let text: string;
    try {
      if (!entries.has(filename)) throw new Error();
      const stat = lstatSync(file);
      if (!stat.isFile() || stat.nlink > 1) throw new Error();
      const bytes = readFileSync(file);
      const bom = bytes.subarray(0, 2).toString("hex");
      const encoding = bom === "fffe" ? "utf-16le" : bom === "feff" ? "utf-16be" : "utf-8";
      text = new TextDecoder(encoding, { fatal: true }).decode(bytes).replace(/\r\n/g, "\n");
      if (!text.trim() || text.includes("\0")) throw new Error();
    } catch {
      throw new DpekError("--body-dir requires a readable, non-empty file named " + filename + " (UTF-8 or UTF-16 with BOM, exact case, no links)");
    }
    try {
      checkPrText(teamOrStop(dir, "no pull request made or changed"), undefined, shellSafeText(text, "created"), filename + " in --body-dir");
    } catch (e) {
      if (e instanceof DpekError) e.message = `--body-dir ${filename}: ${e.message}`;
      throw e;
    }
    bodies.set(dir, { file, text });
  }
  return { bodies, unused };
}
