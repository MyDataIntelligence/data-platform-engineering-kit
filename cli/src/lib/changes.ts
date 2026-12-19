import { DpekError } from "./errors.js";
import { git, hasRef } from "./git.js";
import { type TeamConfig } from "./team.js";
import { targetHere } from "./baseBranch.js";

/** Files changed on `branch` (default HEAD) compared with the target branch (merge-base diff). */
export function changedFiles(
  cwd: string,
  team: TeamConfig,
  opts: { branch?: string; target?: string; env?: NodeJS.ProcessEnv } = {},
): { files: string[]; target: string; branch: string } {
  const branch = opts.branch ?? "HEAD";
  const label = branch === "HEAD" ? git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"], { allowFail: true }).trim() || "HEAD" : branch;
  // --target, else the branch's target as every command names it (baseBranch.ts targetHere)
  const target = targetHere({ env: opts.env ?? process.env }, cwd, { flag: opts.target, branch: label === "HEAD" ? "" : label, team }).target;
  const tref = hasRef(cwd, `origin/${target}`) ? `origin/${target}` : target;
  if (!hasRef(cwd, tref)) throw new DpekError(`target branch '${target}' not found; fetch it or pass --target`);
  const bref = branch !== "HEAD" && !hasRef(cwd, branch) && hasRef(cwd, `origin/${branch}`) ? `origin/${branch}` : branch;
  const out = git(cwd, ["diff", "--name-only", `${tref}...${bref}`]);
  return { files: out.split("\n").map((s) => s.trim()).filter(Boolean), target, branch: label };
}
