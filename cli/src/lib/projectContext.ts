import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { configHome } from "./configHome.js";
import type { Ctx } from "./context.js";
import { DpekError } from "./errors.js";
import { withFileLock, renameInPlace } from "./fileLock.js";
import { folderKey } from "./folderKey.js";
import { repoRoot } from "./git.js";
import { agentRuleFiles } from "./prefs.js";
import { trace } from "./trace.js";

type Choice = { agents?: boolean; skills?: boolean };
type Source = { file: string; project: boolean; blocked: boolean; hash: string };
type Report = { at: string; agents: Source[]; skills: unknown[] };

// The hook records the hash, never a copy of instructions. Only show matching local AGENTS.md files.
function sourceText(ctx: Ctx, root: string, source: Source) {
  try {
    const file = resolve(root, source.file);
    if (basename(file).toLowerCase() !== "agents.md") return;
    if (source.project) {
      const rel = relative(realpathSync(root), realpathSync(file));
      if (isAbsolute(source.file) || isAbsolute(rel) || rel === ".." || rel.startsWith(".." + sep)) return;
    } else if (!agentRuleFiles(ctx.env).includes(file)) return;
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.size > 512_000) return;
    const text = readFileSync(file, "utf8").trim();
    if (createHash("sha256").update(text).digest("hex") === source.hash) return text;
  } catch {
    // Removed or unreadable since the model request.
  }
}

export function projectContext(ctx: Ctx, session: string, change: Choice = {}) {
  if (!/^[\w-][\w.-]{0,79}$/.test(session)) throw new DpekError("choose a valid OpenCode session");
  const root = repoRoot(ctx.cwd);
  const base = join(configHome(ctx.env), "sessions", "context-" + folderKey(root));
  const file = base + ".json";
  const load = (): Choice => existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  const settings = Object.keys(change).length && !trace.dryRun ? withFileLock(file + ".lock", "project context", () => {
    const updated = { ...load(), ...change };
    const tmp = file + "." + process.pid + ".tmp";
    writeFileSync(tmp, JSON.stringify(updated), { mode: 0o600, flag: "wx" });
    renameInPlace(tmp, file);
    return updated;
  }) : load();
  const reportFile = base + "-" + session + ".json";
  const report: Report | undefined = existsSync(reportFile) ? JSON.parse(readFileSync(reportFile, "utf8")) : undefined;
  return {
    repo: basename(root), agents: settings.agents !== false, skills: settings.skills !== false,
    last: report && {
      at: report.at, skills: report.skills,
      agents: report.agents.map(s => ({ ...s, text: sourceText(ctx, root, s) })),
    },
  };
}
