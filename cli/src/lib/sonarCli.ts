import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import { spawnSync } from "./proc.js";

/** The SonarQube CLI's findings exit, also used by dpek sonar check and before publishing. */
export const SONAR_FOUND_EXIT = 51;
export const CODE_NOT_IN_PLAN = "not in this SonarQube Cloud plan (Vortex). Check the pull request with dpek sonar issues.";

/**
 * The SonarQube CLI (`sonar`, SonarSource's own command line tool): dpek uses it when it is on this PC and signed in, and
 * never installs it or signs in itself. What it gives, as tried against SonarQube Cloud:
 * - `sonar analyze secrets` / the secrets part of `sonar analyze`: runs locally, also on the free plan;
 * - the code analysis of `sonar analyze` ("Agentic Analysis", Vortex): only on a paid plan; else a 403 in `agentic.globalError`;
 * - `sonar list issues --pull-request N --format json`: the findings of a pull request (the shape of api/issues/search),
 *   with the CLI's own sign-in instead of a token.
 */

export const SONAR_INSTALL = "irm https://raw.githubusercontent.com/SonarSource/sonarqube-cli/refs/heads/master/user-scripts/install.ps1 | iex";
export const SONAR_INSTALL_UNIX = "curl -o- https://raw.githubusercontent.com/SonarSource/sonarqube-cli/refs/heads/master/user-scripts/install.sh | bash";

/** Where `sonar` is: DPEK_SONAR_CLI, else its install folder, else a folder of the PATH. Files only, no process. */
export function sonarPath(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | undefined {
  const own = env.DPEK_SONAR_CLI?.trim();
  if (own) return existsSync(own) ? own : undefined;
  const exe = platform === "win32" ? "sonar.exe" : "sonar";
  const dirs = [
    ...(platform === "win32" && env.LOCALAPPDATA ? [join(env.LOCALAPPDATA, "sonarqube-cli", "bin")] : []),
    // SonarSource's install.sh (Linux, macOS) puts it here
    ...(env.HOME ? [join(env.HOME, ".local", "share", "sonarqube-cli", "bin"), join(env.HOME, ".local", "bin")] : []),
    ...(env.PATH ?? env.Path ?? "").split(delimiter).filter(Boolean),
  ];
  for (const d of dirs) if (existsSync(join(d, exe))) return join(d, exe);
  return undefined;
}

export interface SonarRun {
  status: number | null;
  stdout: string;
  stderr: string;
}

export type SonarRunner = (args: string[], cwd: string) => SonarRun;

/** Runs `sonar` (no shell, no window); a CLI that cannot start gives status null. */
export const runSonar =
  (exe: string, env: NodeJS.ProcessEnv = process.env): SonarRunner =>
  (args, cwd) => {
    // a .js file (DPEK_SONAR_CLI of a test) runs with this node
    const [cmd, all] = exe.endsWith(".js") ? [process.execPath, [exe, ...args]] : [exe, args];
    const r = spawnSync(cmd, all, { cwd, env, encoding: "utf8", timeout: 300_000, windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
    return { status: r.error ? null : r.status, stdout: String(r.stdout ?? ""), stderr: String(r.stderr ?? "") };
  };

/** The first `{` to the end: the CLI prints "Using project key: ..." and download lines before its JSON. */
export function jsonOf<T>(out: string): T | undefined {
  const i = out.indexOf("{");
  if (i < 0) return undefined;
  try {
    return JSON.parse(out.slice(i)) as T;
  } catch {
    return undefined;
  }
}

export interface SonarAuth {
  connected: boolean;
  server?: string;
  org?: string;
}

/** `sonar auth status --format json`. */
export function sonarAuth(run: SonarRunner, cwd: string): SonarAuth {
  const r = run(["auth", "status", "--format", "json"], cwd);
  const j = jsonOf<{ status?: string; server?: string; org?: string }>(r.stdout);
  return { connected: j?.status === "connected", server: j?.server, org: j?.org };
}

export interface SonarFindingLine {
  kind: "secret" | "code";
  file: string;
  line?: number;
  rule: string;
  message: string;
}

export interface SonarCheck {
  findings: SonarFindingLine[];
  /** The summary reports more issues than we could read. They cannot be waived by rule. */
  missingFindings?: boolean;
  /** the code analysis did not run, and why (a plan without Vortex, a file it could not read) */
  codeNotRun?: string;
  failures: string[];
}

interface RawAnalyze {
  secrets?: { issues?: { ruleKey?: string; description?: string; file?: string; location?: { startLine?: number } }[]; summary?: { totalIssues?: number } } | null;
  agentic?: {
    files?: { path?: string; file?: string; issues?: { ruleKey?: string; rule?: string; message?: string; line?: number; startLine?: number; textRange?: { startLine?: number }; location?: { startLine?: number } }[] }[];
    failures?: { path?: string; message?: string }[];
    skipped?: unknown[];
    summary?: { totalIssues?: number; totalFailures?: number; totalSkipped?: number };
    globalError?: { kind?: string; message?: string };
  } | null;
}

function codeAnalysisNotice(a: RawAnalyze["agentic"], secrets: number, files: number): string | undefined {
  if (a === null && secrets > 0) return "skipped by Sonar while a secret is in the change";
  const error = a?.globalError;
  if (error?.kind === "forbidden" || /vortex|403/i.test(error?.message ?? "")) return CODE_NOT_IN_PLAN;
  if (error) return error.message || "code analysis failed";
  if (!files) return "Sonar reported no analysed files";
  return undefined;
}

/**
 * `sonar analyze --format json`: secrets and code findings as one list. Secrets come first: when there is one the CLI skips
 * the code analysis (`agentic: null`). A secret's value is never copied, only its kind.
 */
export function parseAnalyze(out: string): SonarCheck | undefined {
  const j = jsonOf<RawAnalyze>(out);
  if (!j || typeof j !== "object" || (!("secrets" in j) && !("agentic" in j))) return undefined;
  // Keep the readable findings, even when another row or list in the same report is malformed.
  let unreadable = false;
  function rows<T>(items?: T[]): T[] {
    const valid = Array.isArray(items) ? items.filter(item => item && typeof item === "object" && !Array.isArray(item)) : [];
    if (!Array.isArray(items) || valid.length !== items.length) unreadable = true;
    return valid;
  }
  const findings: SonarFindingLine[] = [];
  for (const s of rows(j.secrets?.issues)) findings.push({ kind: "secret", file: s.file ?? "?", line: s.location?.startLine, rule: s.ruleKey ?? "secrets", message: s.description ?? "secret" });
  const secrets = findings.length;
  const a = j.agentic;
  const files = rows(a?.files ?? []);
  for (const f of files)
    for (const i of rows(f.issues))
      findings.push({ kind: "code", file: f.path ?? f.file ?? "?", line: i.line ?? i.startLine ?? i.textRange?.startLine ?? i.location?.startLine, rule: i.ruleKey ?? i.rule ?? "?", message: i.message ?? "" });
  const missingFindings = (j.secrets?.summary?.totalIssues ?? 0) > secrets || (a?.summary?.totalIssues ?? 0) > findings.length - secrets;
  const codeNotRun = codeAnalysisNotice(a, secrets, files.length);
  const forbidden = codeNotRun === CODE_NOT_IN_PLAN;
  const failures = forbidden ? [] : rows(a?.failures ?? []).map((f) => `${f.path ?? "?"}: ${f.message ?? "failed"}`);
  if (unreadable || (!forbidden && (a?.skipped?.length || a?.summary?.totalSkipped || (a?.summary?.totalFailures ?? 0) > failures.length)))
    failures.push("one or more files skipped or unreadable");
  return { findings, ...(missingFindings ? { missingFindings } : {}), ...(codeNotRun ? { codeNotRun } : {}), failures };
}

/** Team exceptions only apply to code. Never hide a secret. */
export function actionableFindings(c: SonarCheck, wontFix: Record<string, string>): SonarFindingLine[] {
  return c.findings.filter(f => f.kind === "secret" || !Object.hasOwn(wontFix, f.rule));
}

/** One line per finding, for the agent: what, where, and what to do with a secret. */
export function findingLines(c: SonarCheck, wontFix: Record<string, string> = {}): string[] {
  const shown = actionableFindings(c, wontFix);
  const lines = shown.map((f) =>
    f.kind === "secret"
      ? `secret: ${f.file}${f.line ? `:${f.line}` : ""}: ${f.message} (${f.rule}): take it out of the code (an environment variable or the key vault), never commit it`
      : `${f.file}${f.line ? `:${f.line}` : ""}: ${f.rule}: ${f.message}`,
  );
  const left = c.findings.length - shown.length;
  if (left) lines.push(`${left} finding(s) of rules the team does not fix (sonar.wontFix in team.yaml) left out`);
  return lines;
}
