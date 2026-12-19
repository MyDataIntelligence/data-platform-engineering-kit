// dpek report: one local file a colleague can hand over when something went wrong (versions, doctor, settings keys, the
// last commands and errors). Secrets and a few known names are replaced, the rest is read by the user first. Nothing is sent.
import { spawnSync } from "../lib/proc.js";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname, release, userInfo } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { parse } from "../lib/args.js";
import { parseRemote } from "../lib/ado.js";
import { CLIENTS, clientDirs, opencodeVersion } from "../lib/clients.js";
import { configHome, readUserSettings } from "../lib/configHome.js";
import type { Ctx } from "../lib/context.js";
import { runChecksAsync } from "../lib/doctor.js";
import { DpekError, repeatFile } from "../lib/errors.js";
import { remoteUrl, repoRoot } from "../lib/git.js";
import { installedVersion } from "../lib/install.js";
import { readJournal } from "../lib/journal.js";
import { cliVersion } from "../lib/pack.js";
import { readIndex, shareable } from "../lib/workErrors.js";

/** What the file has replaced and what stays: said in the usage, in the file and in the line printed. */
const SCRUBBED = "secrets, e-mail addresses, your home folder, this repository's organisation, project and name, your user and machine name are replaced; branch names, titles and other names stay";

export const REPORT_USAGE = `dpek report [--days 3] [--out <file>]   (writes one file to hand over when something went wrong: versions, doctor, the names of your settings, the failed and last commands and errors of the last days; ${SCRUBBED}, so read it first; nothing is sent)`;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** shareable() (secrets, the home folder, e-mail addresses) and the names of this PC, its user and the repository's remote. */
function cleaner(ctx: Ctx, root: string | undefined): (text: string) => string {
  const names: [string, string][] = [];
  if (root) {
    try {
      const r = parseRemote(remoteUrl(root));
      names.push([r.org, "<org>"], [r.project, "<project>"], [r.repo, "<repo>"]);
    } catch {
      /* no Azure DevOps remote */
    }
  }
  let user = "";
  try {
    user = userInfo().username;
  } catch {
    /* no user record */
  }
  for (const u of [user, ctx.env.USERNAME, ctx.env.USER]) if (u) names.push([u, "<user>"]);
  for (const m of [hostname(), ctx.env.COMPUTERNAME]) if (m) names.push([m, "<machine>"]);
  const known = names.filter(([n]) => n.length >= 3).sort((a, b) => b[0].length - a[0].length);
  const re = known.length ? new RegExp(`(?<![\\p{L}\\p{N}])(${known.map(([n]) => escape(n)).join("|")})(?![\\p{L}\\p{N}])`, "giu") : undefined;
  const to = new Map(known.map(([n, p]) => [n.toLowerCase(), p]));
  return (text) => {
    const s = shareable(text);
    return re ? s.replace(re, (m) => to.get(m.toLowerCase()) ?? "<name>") : s;
  };
}

function shell(env: NodeJS.ProcessEnv): string {
  if (env.MSYSTEM) return `Git Bash (${env.MSYSTEM})`;
  if (env.PSModulePath && process.platform === "win32" && !env.PROMPT) return "PowerShell";
  if (process.platform === "win32") return env.PROMPT ? "cmd.exe" : "not known";
  return env.SHELL ? env.SHELL.replace(/^.*\//, "") : "not known";
}

function gitVersion(): string {
  const r = spawnSync("git", ["--version"], { encoding: "utf8", timeout: 10_000 });
  return r.status === 0 ? String(r.stdout).trim() : "git could not be started";
}

/** The dpek failures of the last 12 hours this PC remembers (the "same answer again" file), in this repository when there is one. */
function lastFailures(env: NodeJS.ProcessEnv, root: string | undefined): { cwd: string; command: string; message: string; n: number; first: number }[] {
  const inRoot = (cwd: string) => {
    if (!root) return true;
    const r = relative(root, cwd);
    return r === "" || (!r.startsWith("..") && !isAbsolute(r));
  };
  try {
    const seen = JSON.parse(readFileSync(repeatFile(env), "utf8")) as Record<string, { n: number; first: number }>;
    return Object.entries(seen)
      .map(([k, v]) => {
        const [cwd = "", command = "", ...rest] = k.split("|");
        return { cwd, command, message: rest.join("|").replace(/\|[0-9a-f]{12}$/, ""), n: v.n, first: v.first };
      })
      .filter((f) => inRoot(f.cwd))
      .sort((a, b) => b.first - a.first);
  } catch {
    return [];
  }
}

export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const flags = parse(argv, { days: { type: "string" }, out: { type: "string" } }).values;
  const days = flags.days === undefined ? 3 : Number(flags.days);
  if (!Number.isFinite(days) || days <= 0) throw new DpekError("--days is a number of days, e.g. --days 3");
  const now = (ctx.now ?? Date.now)();
  const since = now - days * 24 * 3600_000;
  let root: string | undefined;
  try {
    root = repoRoot(ctx.cwd);
  } catch {
    /* outside a repository: no journal */
  }
  const clean = cleaner(ctx, root);
  const lines: string[] = [`# dpek report`, "", `Written ${new Date(now).toISOString()} for the last ${days} day(s): ${SCRUBBED}. Nothing was sent: read it, then hand it over.`, ""];

  lines.push("## Versions", "");
  lines.push(`- dpek ${cliVersion()}`, `- node ${process.version}, ${process.platform} ${process.arch} (${release()})`, `- shell: ${shell(ctx.env)}`, `- ${gitVersion()}`);
  lines.push(`- opencode: ${opencodeVersion(ctx.env) ?? "not found"}`);
  for (const c of CLIENTS) {
    const v = installedVersion(clientDirs(c, ctx.env, { global: true }).skills);
    lines.push(`- skills ${c}: ${v ? `dpek ${v}` : "not installed"}`);
  }
  lines.push("");

  // the checks of `dpek doctor --offline --json`: no request to the organisation
  lines.push("## Doctor (dpek doctor --offline --json)", "", "```json");
  try {
    const checks = await runChecksAsync(ctx);
    const safe = checks.map((c) => ({ ...c, detail: clean(c.detail), ...(c.fix ? { fix: clean(c.fix) } : {}) }));
    lines.push(JSON.stringify({ ok: checks.every((c) => c.status === "OK"), checks: safe }, null, 1));
  } catch (e) {
    lines.push(clean(JSON.stringify({ error: (e as Error).message })));
  }
  lines.push("```", "");

  const keys = Object.keys(readUserSettings(ctx.env));
  lines.push("## Settings", "", `- ${clean(join(configHome(ctx.env), "settings.json"))}: ${keys.length ? `keys ${keys.join(", ")} (values left out)` : existsSync(join(configHome(ctx.env), "settings.json")) ? "no keys, or not plain JSON" : "none"}`, "");

  const journal = root ? readJournal(root).filter((e) => Date.parse(e.at) >= since) : [];
  const row = (e: (typeof journal)[number]) => clean(`- ${e.at} | ${e.branch} | ${e.command} | ${e.status} | ${e.result}`);
  lines.push("## Commands that failed (journal of this repository)", "");
  const failed = journal.filter((e) => e.status === "failed");
  lines.push(...(root ? (failed.length ? failed.slice(-20).map(row) : ["- none"]) : ["- not in a repository: no journal read"]), "");
  lines.push("## Last commands (journal of this repository)", "");
  lines.push(...(root ? (journal.length ? journal.slice(-15).map(row) : ["- none"]) : ["- not in a repository: no journal read"]), "");

  lines.push(`## Last dpek errors (12 hours${root ? ", this repository" : ", every folder"})`, "");
  const fails = lastFailures(ctx.env, root);
  lines.push(...(fails.length ? fails.slice(0, 15).map((f) => clean(`- ${new Date(f.first).toISOString()} dpek ${f.command}: ${f.message}${f.n > 1 ? ` (${f.n}x)` : ""}`)) : ["- none"]), "");

  lines.push("## Work errors seen (pipelines, tests, Fabric)", "");
  const seen = Object.values(readIndex(ctx.env).entries ?? {})
    .filter((e) => Date.parse(e.last) >= since)
    .sort((a, b) => Date.parse(b.last) - Date.parse(a.last));
  lines.push(...(seen.length ? seen.slice(0, 15).map((e) => clean(`- ${e.last} ${e.source}: ${e.message} (${e.count}x)`)) : ["- none"]), "");

  const out = flags.out ? resolve(ctx.cwd, String(flags.out)) : join(configHome(ctx.env), "reports", `dpek-report-${new Date(now).toISOString().slice(0, 19).replace(/[:T]/g, "-")}.md`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, lines.join("\n"), "utf8");
  ctx.out(`wrote ${out}: versions, doctor, settings keys, the last commands and errors; ${SCRUBBED}. Nothing was sent: read it, then hand it over.`);
}
