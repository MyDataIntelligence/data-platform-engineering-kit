import { statSync } from "node:fs";

/**
 * The one line of git's error output that says why a call failed. Git prints warnings, hints and progress on the same stream,
 * and on Windows a line-ending warning comes before almost every late error: the first line is seldom the cause.
 */

/**
 * Why git did not start. Node reports a working folder that is not there as if git were missing (spawn git ENOENT): a removed
 * worktree, or a worktree path git lists wrongly, is said as such.
 */
export function gitStartError(cwd: string | undefined, e: Error): string {
  let kind: "missing" | "file" | "folder" = "missing";
  try {
    kind = cwd ? (statSync(cwd).isDirectory() ? "folder" : "file") : "folder";
  } catch {
    kind = "missing";
  }
  if (kind === "missing") return `the folder ${cwd} does not exist; git cannot run there`;
  if (kind === "file") return `${cwd} is a file, not a folder; git cannot run there`;
  return `git is not available: ${e.message}`;
}

/** Lines that are never the cause: warnings, hints, progress, and where a push or fetch went. */
const NOISE = /^(warning: |hint: |Preparing worktree |Auto-merging |Updating files: |Updating [0-9a-f]+\.\.|HEAD is now at |Switched to |Already on |(To|From) \S+$|remote:\s*$|remote: (Analyzing|Validating|Storing|Enumerating|Counting|Compressing|Resolving|Processing|Total) )/;

/** The most names of a list (files in the way) one line holds. */
const MAX_LISTED = 5;

/** What usually causes an error on a Windows laptop, said after git's own words. */
const LIKELY: [RegExp, string][] = [
  [/Permission denied/, "often: the file is open in another program"],
  [/Filename too long/, "the Windows path limit; git config core.longpaths true lifts it"],
  [/index\.lock/, "another git process is running in this repository, or left its lock behind"],
];

/**
 * The cause in git's stderr, as one line: a refused push's own line, else the first `fatal:` or `error:` line, else the first
 * line that is no warning, hint or progress. A line that announces a list ("... would be overwritten by merge:") gets the
 * names of that list. Never empty for output that is not empty.
 * @example gitErrorLine("warning: LF will be replaced by CRLF\nerror: open(\"a.xlsx\"): Permission denied") // 'error: open("a.xlsx"): Permission denied (often: the file is open in another program)'
 */
export function gitErrorLine(stderr: string): string {
  const raw = stderr.replace(/\r/g, "").split("\n");
  const real = raw.map((text, at) => ({ text: text.trim(), at })).filter((l) => l.text && !NOISE.test(l.text));
  const pick = real.find((l) => l.text.startsWith("! [")) ?? real.find((l) => /^(fatal|error): /.test(l.text)) ?? real[0];
  if (!pick) return raw.find((l) => l.trim())?.trim() ?? "";
  let line = pick.text;
  if (line.endsWith(":")) {
    const listed: string[] = [];
    for (let i = pick.at + 1; i < raw.length && raw[i].startsWith("\t"); i++) listed.push(raw[i].trim());
    if (listed.length) line += ` ${listed.slice(0, MAX_LISTED).join(", ")}${listed.length > MAX_LISTED ? `, +${listed.length - MAX_LISTED} more` : ""}`;
  }
  const likely = LIKELY.find(([re]) => re.test(line))?.[1];
  return likely ? `${line} (${likely})` : line;
}
