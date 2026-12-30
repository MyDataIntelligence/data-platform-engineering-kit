import { spawnSync } from "./proc.js";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { CLIENTS, clientDirs } from "./clients.js";
import type { Ctx } from "./context.js";
import { DpekError } from "./errors.js";
import { compareVersions, installedVersion, updateClients, type ClientReport } from "./install.js";
import { cliPackageName, cliVersion, packRoot } from "./pack.js";
import { fixShims, runningFrom } from "./shims.js";
import { isNextBuild, newerRelease, rememberTags } from "./updateCheck.js";

type Run = (cmd: string, args: string[]) => string;

/** npm is a .cmd file on Windows, so it needs a shell there; node by its path (spaces in Program Files) does not. */
const sysRun: Run = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: "utf8", shell: process.platform === "win32" && !isAbsolute(cmd), timeout: 300_000 });
  if (r.error || r.status !== 0) throw new Error(r.error?.message ?? ((r.stderr || r.stdout || "").trim().split("\n")[0] || `exit ${r.status}`));
  return r.stdout;
};

const runner = (ctx: Ctx): Run => (cmd, args) => (ctx.exec ? ctx.exec(cmd, args) : sysRun(cmd, args));

/** `## <version>` sections of CHANGELOG.md newer than `from` and not newer than the running CLI, as one line per bullet. */
export function changelogSince(from: string, text: string, current = cliVersion()): string[] {
  const out: string[] = [];
  let version = "";
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    const h = /^##\s+v?(\d+\.\d+\.\d+\S*)/.exec(line);
    if (h) {
      version = h[1];
      continue;
    }
    if (version && /^\s*[-*]\s+/.test(line) && compareVersions(version, from) > 0 && compareVersions(version, current) <= 0) {
      out.push(`  ${version}: ${line.replace(/^\s*[-*]\s+/, "")}`);
    }
  }
  return out;
}

function readChangelog(): string {
  try {
    const p = join(packRoot(), "CHANGELOG.md");
    return existsSync(p) ? readFileSync(p, "utf8") : "";
  } catch {
    return "";
  }
}

/** npm's global node_modules when this CLI is installed there, else undefined. */
export function globalRoot(ctx: Ctx, run: Run): string | undefined {
  try {
    const root = realpathSync(run("npm", ["root", "-g"]).trim());
    const raw = ctx.installPath ?? dirname(fileURLToPath(import.meta.url));
    const here = realpathSync(raw);
    return here.toLowerCase().startsWith((root + sep).toLowerCase()) ? root : undefined;
  } catch {
    return undefined;
  }
}

export const isGlobalInstall = (ctx: Ctx, run: Run): boolean => globalRoot(ctx, run) !== undefined;

function skillsLines(ctx: Ctx, current: string): string[] {
  const lines: string[] = [];
  for (const c of CLIENTS) {
    const v = installedVersion(clientDirs(c, ctx.env, { global: true }).skills);
    if (v) lines.push(`skills ${c}: dpek ${v}${compareVersions(v, current) < 0 ? ` (older than the CLI, 'dpek skills update' refreshes it)` : ""}`);
  }
  return lines.length ? lines : ["skills: not installed ('dpek skills install')"];
}

export interface UpdateOpts {
  check?: boolean;
  /** Internal: the old version, passed by the previous CLI after it installed this one. */
  after?: string;
  /** Tests: the version of the running CLI. */
  current?: string;
}

export interface UpdateResult {
  lines: string[];
  reports: ClientReport[];
  /** printed after the client reports: the changes, so a reader that cuts long output keeps the result */
  tail?: string[];
}

/** The newest changes `dpek update` shows; the rest is one line that says where they are. */
const SHOWN_CHANGES = 10;

export function runUpdate(ctx: Ctx, o: UpdateOpts): UpdateResult {
  const run = runner(ctx);
  const name = cliPackageName();
  const current = o.current ?? cliVersion();

  if (o.after !== undefined) {
    const lines = changelogSince(o.after, readChangelog(), current);
    const reports = updateClients([...CLIENTS], ctx.env);
    const more = lines.length - SHOWN_CHANGES;
    const tail = lines.length ? ["changes:", ...lines.slice(0, SHOWN_CHANGES), ...(more > 0 ? [`... ${more} more changes since ${o.after}: CHANGELOG.md in ${packRoot()}`] : [])] : ["no changelog entries for this range"];
    return { lines: [`dpek ${o.after} -> ${current}`], reports, tail };
  }

  let registry = "";
  try {
    registry = run("npm", ["config", "get", "registry"]).trim();
  } catch {
    /* npm missing: the next call reports it */
  }
  let latest: string;
  let next: string | undefined;
  // a test build (x.y.z-next.n) also reads the next tag: it follows newer test builds, never back to the older release
  const testBuild = isNextBuild(current);
  try {
    if (testBuild) {
      const tags = JSON.parse(run("npm", ["view", name, "dist-tags", "--json"])) as { latest?: string; next?: string };
      latest = String(tags.latest ?? "");
      next = tags.next;
    } else latest = run("npm", ["view", name, "version"]).trim();
  } catch (e) {
    throw new DpekError(`cannot read the latest version of ${name}${registry ? ` from ${registry}` : ""}: ${(e as Error).message}; check your .npmrc (registry and sign-in)`);
  }
  // doctor's cli line shows this answer from now on
  rememberTags(ctx.env, { latest, next }, registry, (ctx.now ?? Date.now)());
  const head = [`${name} ${current}${registry ? ` (registry ${registry})` : ""}`, `latest: ${latest}${testBuild && next ? `, next: ${next}` : ""}`];
  const target = newerRelease({ latest, next }, current);
  const newer = !!target;
  const root = globalRoot(ctx, run);
  const global = root !== undefined;
  const cmd = `npm i -g ${name}@${target?.tag ?? "latest"}`;

  if (o.check) {
    return {
      lines: [
        ...head,
        newer ? `update available: run 'dpek update'${global ? "" : ` (not a global npm install: run '${cmd}' yourself)`}` : "the CLI is up to date",
        ...skillsLines(ctx, current),
      ],
      reports: [],
    };
  }

  if (newer) {
    if (!global) {
      return { lines: [...head, `not detected as a global npm install, so run this yourself: ${cmd}`, "then run 'dpek update' again to refresh the skills"], reports: [] };
    }
    // an install that stops half-way on Windows leaves the dpek command moved aside (.dpek-* files): put back either way
    const shims = () => {
      try {
        return fixShims(ctx.installPath ?? runningFrom());
      } catch {
        return "";
      }
    };
    try {
      run("npm", ["i", "-g", `${name}@${target!.tag}`]);
    } catch (e) {
      const put = shims();
      if (put) ctx.err(put);
      throw e;
    }
    const put = shims();
    const done = [...head, `installed ${name}@${target!.version}`, ...(put ? [put] : [])];
    // the new CLI shows the changelog and refreshes the skills from its own bundled pack; started by its path, not as `dpek`
    // from the PATH (gone after a half-done update, or another dpek first there)
    try {
      const after = run(process.execPath, [join(root!, ...name.split("/"), "dist", "cli.js"), "update", "--after", current]);
      return { lines: [...done, ...after.trimEnd().split("\n")], reports: [] };
    } catch (e) {
      return { lines: [...done, `the skills were not refreshed (${(e as Error).message.split("\n")[0].trim()}): the next dpek command refreshes them, or run 'dpek skills update'`], reports: [] };
    }
  }
  const reports = updateClients([...CLIENTS], ctx.env);
  return { lines: [...head, "the CLI is up to date", reports.length ? "skills refreshed from the bundled pack:" : "no client has dpek skills yet ('dpek skills install')"], reports };
}
