import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AdoClient } from "./ado.js";
import type { Ctx } from "./context.js";
import { DpekError } from "./errors.js";
import { gitFolders } from "./gitFiles.js";
import type { TeamConfig } from "./team.js";
import { clientDirs } from "./clients.js";
import { opencodeHasSonarPlugin } from "./sonarSetup.js";
import { actionableFindings, CODE_NOT_IN_PLAN, findingLines, jsonOf, parseAnalyze, runSonar, sonarAuth, sonarPath, SONAR_FOUND_EXIT, SONAR_INSTALL, type SonarRunner } from "./sonarCli.js";
import { trace } from "./trace.js";

/**
 * SonarCloud / SonarQube comments in a pull request. The bot posts one thread per issue (severity, message, file and line, a
 * link to the issue) and often one Quality Gate summary. dpek recognises them by the bot's name (team.yaml `sonar.bots`) or
 * by the fixed form of the comment (a rule id such as `python:S1192`, a sonarcloud/sonarqube link, a severity), so the
 * review to-do list (lib/reviewTodos.ts) can say "Sonar" and remember which rules come back. Reading those comments is local.
 * Explicit checks and publication use the SonarQube CLI when available. CI determines the Quality Gate.
 *
 *   sonar:
 *     bots: [SonarCloud]                  # display names of the bot in pull request threads (default below)
 *     host: https://sonarcloud.io         # SonarCloud or your SonarQube server, for `dpek sonar issues`
 *     projectKey: my-org_my-repo          # default: read from the link in the bot's comments
 *     wontFix: { "python:S1192": "SQL fragments stay literal" }   # rules the team never fixes, with the reason
 *     rules: ["python:S3776"]             # rules always in the guidelines, beside the ones learned from earlier PRs
 */

export const DEFAULT_BOTS = ["SonarCloud", "SonarQube", "SonarQube Cloud", "SonarCloud Service"];
export const DEFAULT_HOST = "https://sonarcloud.io";

export interface SonarSettings {
  bots: string[];
  host: string;
  projectKey?: string;
  wontFix: Record<string, string>;
  rules: string[];
}

const strs = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : typeof v === "string" && v.trim() ? [v.trim()] : []);

export function sonarSettings(team: TeamConfig): SonarSettings {
  const s = ((team as Record<string, unknown>).sonar ?? {}) as Record<string, unknown>;
  const wontFix: Record<string, string> = {};
  if (s.wontFix && typeof s.wontFix === "object") for (const [k, v] of Object.entries(s.wontFix as Record<string, unknown>)) wontFix[k] = String(v ?? "").trim();
  const bots = strs(s.bots);
  return {
    bots: bots.length ? bots : DEFAULT_BOTS,
    host: (typeof s.host === "string" && s.host.trim() ? s.host.trim() : DEFAULT_HOST).replace(/\/+$/, ""),
    projectKey: typeof s.projectKey === "string" && s.projectKey.trim() ? s.projectKey.trim() : undefined,
    wontFix,
    rules: strs(s.rules),
  };
}

export interface SonarFinding {
  kind: "issue" | "gate";
  rule?: string;
  severity?: string;
  message: string;
  link?: string;
  projectKey?: string;
  /** gate: passed or failed */
  gate?: string;
}

/**
 * The rules a team meets most, with the guideline line that prevents them. The bot's comment often has no rule id (only the
 * message and a link): the message tells which rule it is. The language comes from the file.
 */
export const KNOWN_RULES: { id: string; message: RegExp; rule: string }[] = [
  { id: "S1192", message: /duplicating this literal/i, rule: "A string literal used 3 or more times becomes one named constant." },
  { id: "S3776", message: /cognitive complexity/i, rule: "Keep a function's cognitive complexity at 15 or less: return early, split it into named helper functions." },
  { id: "S1481", message: /unused local variable/i, rule: "No unused local variables (use `_` for a value you must take)." },
  { id: "S1172", message: /unused (function |method )?parameter/i, rule: "No unused function parameters." },
  { id: "S125", message: /commented.out code/i, rule: "Delete commented-out code." },
  { id: "S1135", message: /TODO/, rule: "No TODO comment without its work item; finish it or name the item." },
  { id: "S107", message: /has \d+ parameters, which is greater than/i, rule: "At most 7 parameters per function; group related ones in a dataclass." },
  { id: "S117", message: /rename this (local variable|parameter|variable)/i, rule: "Variable and parameter names follow the language's naming convention (snake_case in Python)." },
  { id: "S1542", message: /rename (this )?function/i, rule: "Function names follow the language's naming convention (snake_case in Python)." },
  { id: "S1066", message: /merge this if statement with the enclosing one/i, rule: "Merge a nested if into the outer one when there is no else." },
  { id: "S5754", message: /specify an exception class to catch|bare except/i, rule: "Never a bare `except:`; name the exception class." },
  { id: "S112", message: /replace this generic exception|more specific exception/i, rule: "Raise a specific exception class, never `Exception` itself." },
  { id: "S3457", message: /f-string|format string|replacement field/i, rule: "No f-string without replacement fields; format strings match their arguments." },
  { id: "S108", message: /(remove or fill|empty) (this )?block/i, rule: "No empty blocks; a comment says why one must stay empty." },
  { id: "S1871", message: /same implementation/i, rule: "No two branches with the same code: merge their conditions." },
  { id: "S2068", message: /password|credential|secret/i, rule: "No passwords, keys or secrets in code; read them from the environment or a key vault." },
];

const LANG_BY_EXT: Record<string, string> = { py: "python", ts: "typescript", tsx: "typescript", js: "javascript", jsx: "javascript", cs: "csharp", java: "java", sql: "tsql", yml: "yaml", yaml: "yaml", sh: "shell", ps1: "powershell", kt: "kotlin", go: "go" };
const GLOBS_BY_LANG: Record<string, string> = { python: "**/*.py", typescript: "**/*.ts,**/*.tsx", javascript: "**/*.js,**/*.jsx", csharp: "**/*.cs", java: "**/*.java", tsql: "**/*.sql", plsql: "**/*.sql", yaml: "**/*.yml,**/*.yaml", shell: "**/*.sh", kotlin: "**/*.kt", go: "**/*.go" };

const RULE_RE = /\b([a-z][a-z0-9]*):(S\d{2,5})\b/i;
const LINK_RE = /https?:\/\/[^\s)\]"']*(?:sonarcloud\.io|sonarqube|\/project\/issues|\/coding_rules|\/dashboard\?id=)[^\s)\]"']*/i;
const SEVERITY_RE = /\b(BLOCKER|CRITICAL|MAJOR|MINOR|INFO|HIGH|MEDIUM|LOW)\b/;
const GATE_RE = /quality gate\b[^\n]*?\b(passed|failed|pass|fail|ok|error)\b/i;

/** The language of a file by its extension (undefined for an unknown one). */
export const languageOf = (file?: string): string | undefined => LANG_BY_EXT[(file ?? "").split(".").pop()?.toLowerCase() ?? ""];

/** The rule of a finding: the id in the comment, else the known rule its message matches (with the file's language). */
export function ruleOf(message: string, file?: string): string | undefined {
  const m = RULE_RE.exec(message);
  if (m) return `${m[1].toLowerCase()}:${m[2].toUpperCase()}`;
  const k = KNOWN_RULES.find((r) => r.message.test(message));
  return k ? `${languageOf(file) ?? "common"}:${k.id}` : undefined;
}

const plain = (t: string) =>
  t
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ") // badges and icons
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "") // "See it in SonarCloud"
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[*_`]+/g, "")
    .replace(/\s*[•|]\s*/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** A Sonar comment (the first of the thread), or undefined for a person's comment. */
export function sonarOf(t: { file?: string; comments: { author: string; text: string }[] }, s: Pick<SonarSettings, "bots">): SonarFinding | undefined {
  const first = t.comments[0];
  if (!first) return undefined;
  const text = first.text ?? "";
  const byBot = s.bots.some((b) => first.author.toLowerCase().includes(b.toLowerCase()));
  const link = LINK_RE.exec(text)?.[0];
  const ruleId = RULE_RE.exec(text);
  const gate = GATE_RE.exec(text);
  // the form alone: a Sonar link with a rule id, a severity or a gate; or a rule id with a severity (a SonarQube export)
  const byForm = (!!link && (!!ruleId || SEVERITY_RE.test(text) || !!gate)) || (!!ruleId && SEVERITY_RE.test(text));
  if (!byBot && !byForm) return undefined;
  const projectKey = link ? /[?&]id=([^&#\s]+)/.exec(link)?.[1] : undefined;
  const base = { ...(link ? { link } : {}), ...(projectKey ? { projectKey: decodeURIComponent(projectKey) } : {}) };
  if (gate) return { kind: "gate", gate: /pass|ok/i.test(gate[1]) ? "passed" : "failed", message: plain(text).slice(0, 300), ...base };
  const severity = SEVERITY_RE.exec(text.replace(/https?:\/\/\S*(severity|type)[^\s)]*/gi, (u) => ` ${/(BLOCKER|CRITICAL|MAJOR|MINOR|INFO)/i.exec(u)?.[1]?.toUpperCase() ?? ""} `))?.[1];
  const message = plain(text).replace(RULE_RE, "").replace(SEVERITY_RE, "").replace(/^\W+/, "").trim();
  return { kind: "issue", message: message.slice(0, 400), ...(severity ? { severity: severity.toUpperCase() } : {}), ...(ruleOf(text, t.file) ? { rule: ruleOf(text, t.file) } : {}), ...base };
}

// ---- what dpek remembers per repository: the Sonar threads seen and the rules the user declined --------------------

export interface SonarStore {
  /** "<pr>/<thread>": the rule (or "?") and the file */
  seen: Record<string, { rule: string; file?: string }>;
  /** rule: the reason the user gave for not fixing it */
  declined: Record<string, string>;
}

const MAX_SEEN = 1000;
const storeFile = (cwd: string, env: NodeJS.ProcessEnv): string | undefined => {
  const g = gitFolders(cwd, env);
  return g ? join(g.commonDir, "dpek", "sonar.json") : undefined;
};

export function readSonarStore(cwd: string, env: NodeJS.ProcessEnv): SonarStore {
  const f = storeFile(cwd, env);
  try {
    const v = f ? (JSON.parse(readFileSync(f, "utf8")) as Partial<SonarStore>) : {};
    return { seen: v.seen ?? {}, declined: v.declined ?? {} };
  } catch {
    return { seen: {}, declined: {} };
  }
}

/** Changes the store; writes only when `edit` says it changed something. */
export function changeSonarStore(cwd: string, env: NodeJS.ProcessEnv, edit: (s: SonarStore) => boolean): void {
  const f = storeFile(cwd, env);
  if (!f) return;
  const s = readSonarStore(cwd, env);
  if (!edit(s)) return;
  const keys = Object.keys(s.seen);
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_SEEN))) delete s.seen[k];
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, JSON.stringify(s, null, 1) + "\n", "utf8");
}

/** Remembers Sonar threads (pr/thread -> rule); a thread seen before is not counted twice. */
export function rememberSonar(s: SonarStore, pr: number, threads: { threadId: number; file?: string; finding: SonarFinding }[]): boolean {
  let changed = false;
  for (const t of threads) {
    if (t.finding.kind !== "issue") continue;
    const key = `${pr}/${t.threadId}`;
    if (s.seen[key]) continue;
    s.seen[key] = { rule: t.finding.rule ?? "?", ...(t.file ? { file: t.file } : {}) };
    changed = true;
  }
  return changed;
}

/** The rules seen most often (at least `min` times), most frequent first. */
export function topRules(s: SonarStore, max = 5, min = 2): { rule: string; count: number }[] {
  const n = new Map<string, number>();
  for (const v of Object.values(s.seen)) if (v.rule !== "?") n.set(v.rule, (n.get(v.rule) ?? 0) + 1);
  return [...n.entries()]
    .filter(([, c]) => c >= min)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, max)
    .map(([rule, count]) => ({ rule, count }));
}

const ruleLine = (rule: string): string | undefined => KNOWN_RULES.find((k) => k.id === rule.split(":")[1])?.rule;

/**
 * The guideline topics of the Sonar rules: the team's `sonar.rules` and the ones learned from earlier PRs, one topic per
 * language (its files as applyTo), in the form of the builtin guideline files. A rule without a known line is left out.
 */
export function sonarGuidelines(team: TeamConfig, store: SonarStore): { topic: string; text: string }[] {
  const s = sonarSettings(team);
  const counts = new Map(topRules(store).map((r) => [r.rule, r.count]));
  const rules = [...new Set([...s.rules, ...counts.keys()])].filter((r) => !s.wontFix[r] && !store.declined[r]);
  const byLang = new Map<string, string[]>();
  for (const r of rules) {
    const line = ruleLine(r);
    if (!line) continue;
    const lang = r.split(":")[0];
    const where = counts.get(r) ? `${r}, ${counts.get(r)}x in earlier PRs` : r;
    byLang.set(lang, [...(byLang.get(lang) ?? []), `- ${line} (Sonar ${where})`]);
  }
  return [...byLang.entries()].map(([lang, lines]) => ({
    topic: `sonar-${lang}`,
    text: [...(GLOBS_BY_LANG[lang] ? ["---", `applyTo: "${GLOBS_BY_LANG[lang]}"`, "---"] : []), `# Sonar (${lang})`, "", "## Rules", "", ...lines, ""].join("\n"),
  }));
}

// ---- dpek sonar learn | issues ---------------------------------------------------------------------------------

/** Reads the threads of the last `prs` pull requests of the repository and remembers their Sonar findings. */
export async function sonarLearn(ctx: Ctx, o: { prs?: number; json?: boolean }): Promise<string> {
  const [{ repoClient }, { getThreads }, { loadTeam }] = await Promise.all([import("./context.js"), import("./comments.js"), import("./team.js")]);
  const { root, client } = repoClient(ctx);
  const settings = sonarSettings(loadTeam(root));
  const top = Math.min(Math.max(o.prs ?? 30, 1), 200);
  const prs = await client.list<{ pullRequestId: number }>(`${client.repoPath()}/pullrequests`, { "searchCriteria.status": "all", $top: String(top) });
  let found = 0;
  const per: { pr: number; threads: { threadId: number; file?: string; finding: SonarFinding }[] }[] = [];
  for (const p of prs.slice(0, top)) {
    const threads = await getThreads(client, p.pullRequestId, undefined, true);
    const sonar = threads.flatMap((t) => {
      const finding = sonarOf(t, settings);
      return finding?.kind === "issue" ? [{ threadId: t.threadId, file: t.file, finding }] : [];
    });
    found += sonar.length;
    if (sonar.length) per.push({ pr: p.pullRequestId, threads: sonar });
  }
  changeSonarStore(root, ctx.env, (s) => per.map((x) => rememberSonar(s, x.pr, x.threads)).some(Boolean));
  const store = readSonarStore(root, ctx.env);
  const rules = topRules(store, 10, 1);
  if (o.json) return JSON.stringify({ prs: Math.min(prs.length, top), findings: found, rules, guidelines: sonarGuidelines(loadTeam(root), store).map((g) => g.topic) });
  if (!found && !Object.keys(store.seen).length) return `no Sonar comments in the last ${prs.length} pull request(s); nothing to learn`;
  return [
    `${found} Sonar finding(s) in the last ${prs.length} pull request(s); most frequent rules:`,
    ...rules.map((r) => `  ${String(r.count).padStart(3)}x ${r.rule}${ruleLine(r.rule) ? `: ${ruleLine(r.rule)}` : ""}`),
    "Rules seen twice or more are now in dpek guidelines show for those files (team.yaml sonar.wontFix leaves one out).",
  ].join("\n");
}

interface ApiIssue {
  key: string;
  rule: string;
  severity?: string;
  message: string;
  component: string;
  line?: number;
  impacts?: { severity?: string }[];
}

/** The token the user set for SonarCloud (never in a repository): DPEK_SONAR_TOKEN, else the standard SONAR_TOKEN. */
export const sonarToken = (env: NodeJS.ProcessEnv): string | undefined => env.DPEK_SONAR_TOKEN?.trim() || env.SONAR_TOKEN?.trim() || undefined;

/** The open issues of a pull request from the SonarCloud Web API (api/issues/search?pullRequest=...). */
export async function sonarApiIssues(fetchFn: Ctx["fetch"], o: { host: string; projectKey: string; pr: number; token: string }): Promise<ApiIssue[]> {
  const url = `${o.host}/api/issues/search?componentKeys=${encodeURIComponent(o.projectKey)}&pullRequest=${o.pr}&resolved=false&ps=100`;
  const r = await fetchFn(url, { headers: { Authorization: `Bearer ${o.token}`, Accept: "application/json" } });
  if (r.status === 401 || r.status === 403) throw new DpekError(`SonarCloud refused the token (HTTP ${r.status}): make a new token at ${o.host}/account/security and set DPEK_SONAR_TOKEN`);
  if (!r.ok) throw new DpekError(`SonarCloud answered HTTP ${r.status} for project ${o.projectKey}, PR ${o.pr}: check sonar.projectKey (and sonar.host) in team.yaml`);
  return (((await r.json()) as { issues?: ApiIssue[] }).issues ?? []).slice(0, 100);
}

/**
 * dpek sonar issues [--pr n]: the Sonar findings of the branch's PR. With a token: from the SonarCloud API (rule, severity,
 * file:line, link); without: from the bot's threads in the PR. Rules are remembered for the guidelines either way.
 */
export async function sonarIssues(ctx: Ctx, o: { pr?: string; json?: boolean; /** the SonarQube CLI to use; null: none (tests) */ cli?: SonarRunner | null }): Promise<string> {
  const [{ repoClient }, { getThreads }, { resolvePr }, { loadTeam }] = await Promise.all([import("./context.js"), import("./comments.js"), import("./pr.js"), import("./team.js")]);
  const { root, client } = repoClient(ctx);
  const settings = sonarSettings(loadTeam(root));
  const pr = (await resolvePr(ctx, client, root, o.pr)).pullRequestId;
  const threads = await getThreads(client, pr, undefined, true);
  const sonar = threads.flatMap((t) => {
    const finding = sonarOf(t, settings);
    return finding ? [{ threadId: t.threadId, status: t.status, file: t.file, line: t.line, finding }] : [];
  });
  const gate = sonar.find((x) => x.finding.kind === "gate")?.finding.gate;
  const issues = sonar.filter((x) => x.finding.kind === "issue");
  changeSonarStore(root, ctx.env, (s) => rememberSonar(s, pr, issues));
  const token = sonarToken(ctx.env);
  const projectKey = settings.projectKey ?? sonar.find((x) => x.finding.projectKey)?.finding.projectKey;
  let api: ApiIssue[] | undefined;
  let note = "";
  if (token && projectKey) {
    api = await sonarApiIssues(ctx.fetch, { host: settings.host, projectKey, pr, token });
    changeSonarStore(root, ctx.env, (s) => {
      let changed = false;
      for (const i of api!) if (!s.seen[`api:${pr}/${i.key}`]) (s.seen[`api:${pr}/${i.key}`] = { rule: i.rule, file: i.component.split(":").pop() }), (changed = true);
      return changed;
    });
  } else if (o.cli !== null && (o.cli ?? cliRunner(ctx.env))) {
    // the SonarQube CLI signed in on this PC: the same issues without a token of dpek's own (its project key when known,
    // else the CLI finds it from the folder)
    const run = (o.cli ?? cliRunner(ctx.env))!;
    const r = run(["list", "issues", ...(projectKey ? ["-p", projectKey] : []), "--pull-request", String(pr), "--statuses", "OPEN,CONFIRMED,REOPENED", "--page-size", "100", "--format", "json"], root);
    const j = jsonOf<{ issues?: ApiIssue[] }>(r.stdout);
    if (j) {
      api = (j.issues ?? []).slice(0, 100);
      changeSonarStore(root, ctx.env, (s) => {
        let changed = false;
        for (const i of api!) if (!s.seen[`api:${pr}/${i.key}`]) (s.seen[`api:${pr}/${i.key}`] = { rule: i.rule, file: i.component.split(":").pop() }), (changed = true);
        return changed;
      });
    } else note = `the SonarQube CLI gave no issues list: ${firstLine(r.stderr || r.stdout) || "no answer"} (signed in? sonar auth status)`;
  } else if (token) note = "no project key: set sonar.projectKey in team.yaml (the bot's link has none)";
  else note = "only the PR threads (for the SonarCloud details: the SonarQube CLI signed in on this PC, see dpek doctor; or DPEK_SONAR_TOKEN)";
  if (o.json) return JSON.stringify({ pr, gate, threads: issues.map((x) => ({ threadId: x.threadId, status: x.status, file: x.file, line: x.line, ...x.finding })), ...(api ? { api: api.map((i) => ({ key: i.key, rule: i.rule, severity: i.impacts?.[0]?.severity ?? i.severity, file: i.component.split(":").pop(), line: i.line, message: i.message, link: `${settings.host}/project/issues?id=${encodeURIComponent(projectKey!)}&pullRequest=${pr}&open=${i.key}` })) } : {}), ...(note ? { note } : {}) });
  const lines = [`PR !${pr}: ${issues.length} Sonar thread(s)${gate ? `, Quality Gate ${gate}` : ""}`];
  for (const x of issues) lines.push(`[${x.threadId}] ${x.status} ${x.file ?? "(general)"}${x.line ? `:${x.line}` : ""} ${x.finding.rule ?? "?"} ${x.finding.severity ?? ""} ${x.finding.message}`.replace(/\s+/g, " "));
  if (api) {
    lines.push(`SonarCloud (${projectKey}): ${api.length} open issue(s)`);
    for (const i of api) lines.push(`  ${i.rule} ${i.impacts?.[0]?.severity ?? i.severity ?? ""} ${i.component.split(":").pop()}${i.line ? `:${i.line}` : ""} ${i.message}`.replace(/\s+/g, " "));
  }
  if (note) lines.push(note);
  return lines.join("\n");
}

function usesSonar(root: string, team: TeamConfig, env: NodeJS.ProcessEnv): boolean {
  return (team as Record<string, unknown>).sonar !== undefined || existsSync(join(root, "sonar-project.properties"))
    || existsSync(join(root, ".sonarcloud.properties")) || Object.keys(readSonarStore(root, env).seen).length > 0;
}

/** Advice for `dpek speed check` in a repository that uses Sonar. */
export function sonarIdeAdvice(root: string, team: TeamConfig, env: NodeJS.ProcessEnv): string | undefined {
  if (!usesSonar(root, team, env)) return undefined;
  return "Sonar: the VS Code extension SonarQube for IDE in connected mode with SonarCloud shows the findings while you type (code --install-extension SonarSource.sonarlint-vscode, then 'SonarQube: Connect to SonarQube Cloud'); only on your word";
}


const firstLine = (s: string): string => s.trim().split(/\r?\n/).find((l) => l.trim())?.trim() ?? "";

/** The SonarQube CLI of this PC as a runner, when it is there (a file check, no process). */
export const cliRunner = (env: NodeJS.ProcessEnv): SonarRunner | undefined => {
  const exe = sonarPath(env);
  return exe ? runSonar(exe, env) : undefined;
};

function analyzeChange(run: SonarRunner, root: string, base: string | undefined, settings: SonarSettings) {
  const r = run(["analyze", ...(base === undefined ? ["--staged"] : ["--base", base]), ...(settings.projectKey ? ["-p", settings.projectKey] : []), "--format", "json"], root);
  const check = parseAnalyze(r.stdout);
  if (check?.missingFindings || (r.status === SONAR_FOUND_EXIT && !check?.findings.length))
    throw Object.assign(new DpekError("Sonar reported findings without readable details. Review the change with dpek sonar check before publishing."), { exitCode: SONAR_FOUND_EXIT });
  const findings = check ? actionableFindings(check, settings.wontFix) : [];
  return { r, check, findings };
}

/**
 * dpek sonar check [--staged] [--base <ref>] [--json]: what Sonar says about this change before there is a pull request, through
 * the SonarQube CLI (`sonar analyze`): secrets always (also on the free plan), code findings when the plan has the CLI's code
 * analysis. Without --staged the change is everything since the branch left its target. Rules in sonar.wontFix are left out.
 */
export async function sonarCheck(ctx: Ctx, o: { staged?: boolean; base?: string; json?: boolean; cli?: SonarRunner | null }): Promise<{ text: string; found: number }> {
  const [{ repoRoot }, { loadTeam }, { targetHere }] = await Promise.all([import("./git.js"), import("./team.js"), import("./baseBranch.js")]);
  const root = repoRoot(ctx.cwd);
  const run = o.cli === null ? undefined : (o.cli ?? cliRunner(ctx.env));
  if (!run) throw new DpekError(`the SonarQube CLI (sonar) is not on this PC: nothing was checked. Install it (only on the user's word): ${SONAR_INSTALL} ; then sign in: sonar auth login`);
  const team = loadTeam(root);
  const settings = sonarSettings(team);
  const base = o.staged ? undefined : o.base ?? `origin/${targetHere(ctx, root, { team }).target}`;
  const { r, check: c, findings } = analyzeChange(run, root, base, settings);
  if (!c) {
    const why = firstLine(r.stdout + "\n" + r.stderr);
    if (/not authenticated|auth login/i.test(why)) throw new DpekError("the SonarQube CLI is not signed in: nothing was checked. The user signs in once: sonar auth login (a browser opens)");
    throw new DpekError(`sonar analyze gave no result: ${why || `exit ${r.status}`}`);
  }
  const lines = findingLines(c, settings.wontFix);
  const found = findings.length;
  if (o.json) return { text: JSON.stringify({ base: base ?? "staged", findings, ...(c.codeNotRun ? { codeNotRun: c.codeNotRun } : {}), failures: c.failures }), found };
  const what = o.staged ? "the staged files" : `the change since ${base}`;
  const head = found ? `Sonar: ${found} finding(s) in ${what}:` : `Sonar: nothing found in ${what}`;
  return { text: [head, ...lines, ...(c.codeNotRun ? [`code analysis: ${c.codeNotRun}`] : []), ...c.failures.map((f) => `not analysed: ${f}`)].join("\n"), found };
}

/** Only carried from push to PR in a single command. A changed target needs its own scan. */
export interface PublicationScan {
  root: string;
  head: string;
  base: string;
  targetSha?: string;
}

/** Check the committed branch, including earlier commits. Keep other local edits out of Sonar. */
export async function sonarBeforePublish(ctx: Ctx, o: {
  root: string; team?: TeamConfig; head?: string; branch: string; target?: string; previous?: PublicationScan | false;
  /** A story or release may publish a branch other than the one checked out here. */
  sourceRef?: string;
}): Promise<PublicationScan | false> {
  if (trace.dryRun || o.previous === false) return false;
  const { root, branch, previous } = o;
  const team = o.team ?? (await import("./team.js")).loadTeam(root);
  const run = cliRunner(ctx.env);
  const note = (text: string) => ctx.err(`note: Sonar: ${text}`);
  if (!run) {
    if (ctx.env.DPEK_SONAR_CLI || usesSonar(root, team, ctx.env)) note("not checked. SonarQube CLI missing. The user can run dpek sonar setup.");
    return false;
  }
  const { freshRefSha, freshBranchRef, git, withTempWorktree, canReuseGitObjects } = await import("./git.js");
  const { targetHere } = await import("./baseBranch.js");
  const ref = o.sourceRef ?? "HEAD";
  const head = o.head ?? freshRefSha(root, ref);
  if (!head) throw new DpekError(`Cannot determine the commit of ${ref} for the Sonar check. Check the branch before publishing.`);
  const base = `origin/${targetHere(ctx, root, { branch, team, flag: o.target }).target}`;
  const targetSha = freshRefSha(root, base);
  const source = freshBranchRef(root);
  const verify = () => {
    if (freshRefSha(root, ref) !== head || freshBranchRef(root) !== source || freshRefSha(root, base) !== targetSha)
      throw new DpekError("The branch, commit or target changed during the Sonar check. Inspect the checkout before retrying.");
  };
  verify();
  if (targetSha && previous?.root === root && previous.head === head && previous.base === base && previous.targetSha === targetSha && canReuseGitObjects(root))
    return previous;
  const scan = { root, head, base, targetSha };
  const settings = sonarSettings(team);
  const analyze = (dir: string) => analyzeChange(run, dir, base, settings);
  const separate = o.sourceRef || git(root, ["status", "--porcelain", "--untracked-files=normal"]);
  const result = separate ? await withTempWorktree(root, head, analyze, false) : analyze(root);
  verify();
  note(publicationResult(scan, result));
  return scan;
}

/** Only show actionable findings and known diagnostics in a publication command. */
function publicationResult({ base, targetSha }: PublicationScan, { r, check, findings }: ReturnType<typeof analyzeChange>): string {
  if (!check) {
    const why = /not authenticated|auth login/i.test(r.stdout + r.stderr) ? "not signed in. The user can run sonar auth login" : "no usable result. Run dpek doctor";
    return `not checked against ${base}: ${why}.`;
  }
  if (findings.length) {
    const lines = findingLines({ ...check, findings });
    throw Object.assign(new DpekError([
      `Sonar found ${findings.length} issue(s) against ${base}. Fix them before publishing:`,
      ...lines.slice(0, 10), ...(lines.length > 10 ? [`See all findings: dpek sonar check --base ${base}`] : []),
    ].join("\n")), { exitCode: SONAR_FOUND_EXIT });
  }
  if (!targetSha) return `could not verify ${base}. Fetch the target and run dpek sonar check.`;
  if (check.codeNotRun === CODE_NOT_IN_PLAN) return `code analysis against ${base}: ${CODE_NOT_IN_PLAN}`;
  if (check.codeNotRun || check.failures.length || (r.status !== 0 && r.status !== SONAR_FOUND_EXIT))
    return `incomplete analysis against ${base}. Run dpek sonar check --base ${base}.`;
  return `no findings to fix against ${base}`;
}

/** For dpek doctor: whether the SonarQube CLI is there and signed in (only when this repository uses Sonar, or the CLI is there). */
export function sonarDoctorLine(root: string, team: TeamConfig, env: NodeJS.ProcessEnv, run?: SonarRunner): { ok: boolean; text: string; fix?: string } | undefined {
  const used = usesSonar(root, team, env);
  const exe = sonarPath(env);
  if (!exe && !run) return used ? { ok: false, text: "this repository gets Sonar findings, and the SonarQube CLI is not on this PC (dpek sonar check needs it)", fix: "dpek sonar setup" } : undefined;
  const a = sonarAuth(run ?? runSonar(exe!, env), root);
  // signed in: SonarSource's agent plugin in opencode too (its config, a file read), when this PC has opencode's config
  const plugin = a.connected && existsSync(join(clientDirs("opencode", env, { global: true }).skills, "..")) && !opencodeHasSonarPlugin(env);
  if (plugin) return { ok: false, text: "the SonarQube CLI is signed in, and opencode has no Sonar agent plugin yet (quality gate and fixes in the chat)", fix: "dpek sonar setup" };
  return a.connected ? { ok: true, text: `SonarQube CLI signed in to ${a.server ?? "SonarQube"}${a.org ? ` (organization ${a.org})` : ""}: dpek sonar check, dpek sonar issues` } : { ok: false, text: "the SonarQube CLI is on this PC but not signed in", fix: "sonar auth login (a browser opens; the user does this once)" };
}

/**
 * Before a commit: the secrets of the staged files, when the SonarQube CLI is on this PC (one process, well under a second;
 * no process at all without it). A secret stops the commit; a CLI that is not signed in or fails is no reason to stop.
 */
export function stagedSecrets(root: string, files: string[], env: NodeJS.ProcessEnv, run?: SonarRunner): string[] {
  const r = run ?? cliRunner(env);
  if (!r || !files.length) return [];
  const out = r(["analyze", "--staged", "--format", "json"], root);
  const c = parseAnalyze(out.stdout);
  return c ? findingLines({ ...c, findings: c.findings.filter((f) => f.kind === "secret") }) : [];
}
