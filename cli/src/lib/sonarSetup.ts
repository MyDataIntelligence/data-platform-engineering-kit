// `dpek sonar setup`: SonarSource's own tools in the agent clients, in one go (the installer runs it too):
//   1 the SonarQube CLI (`sonar`), with SonarSource's install script, when it is not on this PC;
//   2 the sign-in (`sonar auth login`, a browser step of the user; team.yaml sonar.organization names the organization);
//   3 per agent client that is on this PC: SonarSource's agent plugin (skills: quality gate, issues, fixes) and
//     `sonar integrate <client>` (its secrets scanning hooks and the SonarQube MCP server);
//   4 a check of what is in place. Nothing of the user's own is changed; a step that cannot run says why and what to run.
// `sonar integrate git` is left out: `dpek commit` scans the staged files for secrets already.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "./proc.js";
import { clientDirs } from "./clients.js";
import { sonarAuth, sonarPath, SONAR_INSTALL, SONAR_INSTALL_UNIX } from "./sonarCli.js";

export type AgentClient = "opencode" | "claude" | "codex" | "copilot";
export const AGENT_CLIENTS: AgentClient[] = ["opencode", "claude", "codex", "copilot"];
export const SONAR_PLUGIN_OPENCODE = "github:SonarSource/sonarqube-agent-plugins#master";

export interface Step {
  what: string;
  state: "ok" | "done" | "todo" | "skipped" | "failed";
  detail?: string;
}

export interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** What the setup needs from the PC; tests give their own. */
export interface SetupDeps {
  /** a command on the PATH */
  has: (cmd: string) => boolean;
  /** a command, its output kept; `interactive`: the user's terminal (the browser sign-in) */
  run: (cmd: string, args: string[], o?: { interactive?: boolean }) => Run;
  /** where `sonar` is, after an install too */
  sonar: () => string | undefined;
  platform: NodeJS.Platform;
  /** a person at a terminal: the sign-in can open the browser */
  tty: boolean;
}

export function realDeps(env: NodeJS.ProcessEnv): SetupDeps {
  const shell = process.platform === "win32";
  const run = (cmd: string, args: string[], o: { interactive?: boolean } = {}): Run => {
    const r = spawnSync(cmd, args, { env, encoding: "utf8", shell, windowsHide: true, timeout: o.interactive ? 600_000 : 300_000, ...(o.interactive ? { stdio: "inherit" } : {}) });
    return { status: r.error ? null : r.status, stdout: String(r.stdout ?? ""), stderr: String(r.stderr ?? (r.error ? r.error.message : "")) };
  };
  return {
    has: (cmd) => {
      const r = run(process.platform === "win32" ? "where" : "which", [cmd]);
      return r.status === 0 && !!r.stdout.trim();
    },
    run,
    sonar: () => sonarPath(env),
    platform: process.platform,
    tty: !!process.stdin.isTTY && !!process.stdout.isTTY,
  };
}

const ok = (r: Run) => r.status === 0;
const said = (r: Run) => (r.stderr || r.stdout).split("\n").map((l) => l.trim()).filter(Boolean).slice(-1)[0] ?? `exit ${r.status}`;
/** "already installed" is no failure */
const fine = (r: Run) => ok(r) || /already|exists|is installed/i.test(`${r.stdout}\n${r.stderr}`);

/** Whether opencode's global config names SonarSource's plugin (a file read, no process). */
export function opencodeHasSonarPlugin(env: NodeJS.ProcessEnv): boolean {
  try {
    const dir = join(clientDirs("opencode", env, { global: true }).skills, "..");
    for (const f of ["opencode.json", "opencode.jsonc"]) {
      const file = join(dir, f);
      if (existsSync(file) && /sonarqube-agent-plugins/.test(readFileSync(file, "utf8"))) return true;
    }
  } catch {
    /* no opencode config */
  }
  return false;
}

const EXE: Record<AgentClient, string> = { opencode: "opencode", claude: "claude", codex: "codex", copilot: "copilot" };

/** The plugin of one client and its `sonar integrate`. */
function client(c: AgentClient, sonar: string, d: SetupDeps, env: NodeJS.ProcessEnv): Step[] {
  const steps: Step[] = [];
  if (c === "opencode") {
    if (opencodeHasSonarPlugin(env)) steps.push({ what: "opencode: Sonar agent plugin", state: "ok" });
    else {
      const r = d.run("opencode", ["plugin", "add", SONAR_PLUGIN_OPENCODE]);
      steps.push(fine(r) ? { what: "opencode: Sonar agent plugin", state: "done" } : { what: "opencode: Sonar agent plugin", state: "failed", detail: `${said(r)}; by hand: opencode plugin add '${SONAR_PLUGIN_OPENCODE}'` });
    }
  } else if (c === "claude") {
    const r = d.run("claude", ["plugin", "install", "sonarqube@claude-plugins-official"]);
    steps.push(fine(r) ? { what: "claude: Sonar agent plugin", state: "done" } : { what: "claude: Sonar agent plugin", state: "failed", detail: `${said(r)}; in Claude Code: /plugin install sonarqube@claude-plugins-official` });
  } else if (c === "codex") {
    const m = d.run("codex", ["plugin", "marketplace", "add", "SonarSource/sonarqube-agent-plugins"]);
    const r = fine(m) ? d.run("codex", ["plugin", "add", "sonarqube@sonar"]) : m;
    steps.push(fine(r) ? { what: "codex: Sonar agent plugin", state: "done" } : { what: "codex: Sonar agent plugin", state: "failed", detail: `${said(r)}; by hand: codex plugin marketplace add SonarSource/sonarqube-agent-plugins, then codex plugin add sonarqube@sonar` });
  } else {
    // Copilot CLI installs plugins inside a chat only
    steps.push({ what: "copilot: Sonar agent plugin", state: "todo", detail: "in a Copilot CLI chat: /plugin install sonarqube@awesome-copilot (the skills); the hooks and MCP come from the next step" });
  }
  const i = d.run(sonar, ["integrate", c, "--non-interactive"]);
  steps.push(ok(i) ? { what: `${c}: sonar integrate (secrets hooks, MCP server)`, state: "done" } : { what: `${c}: sonar integrate`, state: "failed", detail: `${said(i)}; by hand: sonar integrate ${c}` });
  return steps;
}

/** The whole setup; every step says what it did, or why not and what to run. */
export function sonarSetup(env: NodeJS.ProcessEnv, o: { clients?: AgentClient[]; login: boolean; dryRun: boolean; org?: string }, d: SetupDeps = realDeps(env)): Step[] {
  const steps: Step[] = [];
  // 1 the CLI
  let sonar = d.sonar();
  if (sonar) steps.push({ what: "SonarQube CLI", state: "ok", detail: sonar });
  else if (o.dryRun) steps.push({ what: "SonarQube CLI", state: "todo", detail: `would install it: ${d.platform === "win32" ? SONAR_INSTALL : SONAR_INSTALL_UNIX}` });
  else {
    const r = d.platform === "win32" ? d.run("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", SONAR_INSTALL]) : d.run("bash", ["-c", SONAR_INSTALL_UNIX]);
    sonar = d.sonar();
    steps.push(sonar ? { what: "SonarQube CLI", state: "done", detail: sonar } : { what: "SonarQube CLI", state: "failed", detail: `${said(r)}; by hand: ${d.platform === "win32" ? SONAR_INSTALL : SONAR_INSTALL_UNIX}` });
  }
  if (!sonar) return steps;
  // 2 the sign-in (the browser is the user's own step)
  const status = () => sonarAuth((args) => d.run(sonar!, args), process.cwd());
  let auth = status();
  const login = ["auth", "login", ...(o.org ? ["-o", o.org] : [])];
  if (!auth.connected && o.login && d.tty && !o.dryRun) {
    d.run(sonar, login, { interactive: true });
    auth = status();
  }
  steps.push(auth.connected ? { what: "sign-in", state: "ok", detail: `${auth.server ?? "SonarQube"}${auth.org ? ` (${auth.org})` : ""}` } : { what: "sign-in", state: "todo", detail: `sign in once in the browser: sonar ${login.join(" ")}; then dpek sonar setup again` });
  // 3 the agent clients on this PC
  const wanted = (o.clients ?? AGENT_CLIENTS).filter((c) => d.has(EXE[c]));
  const absent = (o.clients ?? AGENT_CLIENTS).filter((c) => !wanted.includes(c));
  for (const c of absent) if (o.clients) steps.push({ what: `${c}: not on this PC`, state: "skipped" });
  for (const c of wanted) {
    if (!auth.connected) steps.push({ what: `${c}: plugin and hooks`, state: "skipped", detail: "after the sign-in" });
    else if (o.dryRun) steps.push({ what: `${c}: plugin and hooks`, state: "todo", detail: `would add the Sonar agent plugin and run sonar integrate ${c}` });
    else steps.push(...client(c, sonar, d, env));
  }
  if (!wanted.length) steps.push({ what: "agent clients", state: "skipped", detail: "none of opencode, claude, codex, copilot is on this PC" });
  return steps;
}

const MARK: Record<Step["state"], string> = { ok: "ok", done: "done", todo: "to do", skipped: "skipped", failed: "FAILED" };
export const stepLines = (steps: Step[]) => steps.map((s) => `${MARK[s.state].padEnd(7)} ${s.what}${s.detail ? `: ${s.detail}` : ""}`);
