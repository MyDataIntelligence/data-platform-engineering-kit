import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import { spawnSync } from "./proc.js";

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
  /** the code analysis did not run, and why (a plan without Vortex, a file it could not read) */
  codeNotRun?: string;
  failures: string[];
}

interface RawAnalyze {
  secrets?: { issues?: { ruleKey?: string; description?: string; file?: string; location?: { startLine?: number } }[] } | null;
  agentic?: {
    files?: { path?: string; file?: string; issues?: { ruleKey?: string; rule?: string; message?: string; line?: number; startLine?: number; textRange?: { startLine?: number }; location?: { startLine?: number } }[] }[];
    failures?: { path?: string; message?: string }[];
    globalError?: { kind?: string; message?: string };
  } | null;
}

/**
 * `sonar analyze --format json`: secrets and code findings as one list. Secrets come first: when there is one the CLI skips
 * the code analysis (`agentic: null`). A secret's value is never copied, only its kind.
 */
export function parseAnalyze(out: string): SonarCheck | undefined {
  const j = jsonOf<RawAnalyze>(out);
  if (!j || (!("secrets" in j) && !("agentic" in j))) return undefined;
  const findings: SonarFindingLine[] = [];
  for (const s of j.secrets?.issues ?? []) findings.push({ kind: "secret", file: s.file ?? "?", line: s.location?.startLine, rule: s.ruleKey ?? "secrets", message: s.description ?? "secret" });
  const a = j.agentic;
  for (const f of a?.files ?? [])
    for (const i of f.issues ?? [])
      findings.push({ kind: "code", file: f.path ?? f.file ?? "?", line: i.line ?? i.startLine ?? i.textRange?.startLine ?? i.location?.startLine, rule: i.ruleKey ?? i.rule ?? "?", message: i.message ?? "" });
  const forbidden = a?.globalError?.kind === "forbidden" || /vortex|403/i.test(a?.globalError?.message ?? "");
  const codeNotRun = a === null && findings.some((f) => f.kind === "secret")
    ? "skipped by Sonar while a secret is in the change"
    : forbidden
      ? "not in this SonarQube Cloud plan (the code analysis of the CLI needs Vortex); the code findings come with the pull request's scan: dpek sonar issues"
      : a?.globalError?.message;
  const failures = forbidden ? [] : (a?.failures ?? []).map((f) => `${f.path ?? "?"}: ${f.message ?? "failed"}`);
  return { findings, ...(codeNotRun ? { codeNotRun } : {}), failures };
}

/** One line per finding, for the agent: what, where, and what to do with a secret. */
export function findingLines(c: SonarCheck, wontFix: Record<string, string> = {}): string[] {
  const shown = c.findings.filter((f) => !(f.rule in wontFix));
  const lines = shown.map((f) =>
    f.kind === "secret"
      ? `secret: ${f.file}${f.line ? `:${f.line}` : ""}: ${f.message} (${f.rule}): take it out of the code (an environment variable or the key vault), never commit it`
      : `${f.file}${f.line ? `:${f.line}` : ""}: ${f.rule}: ${f.message}`,
  );
  const left = c.findings.length - shown.length;
  if (left) lines.push(`${left} finding(s) of rules the team does not fix (sonar.wontFix in team.yaml) left out`);
  return lines;
}
