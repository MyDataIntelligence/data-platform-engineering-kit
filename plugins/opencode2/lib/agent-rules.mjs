// The CLI and the OpenCode plugin both apply accepted defaults immediately, under the same preferences lock.
import { accessSync, constants, existsSync, lstatSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { activeRules, ruleLine, PRIORITY } from "./preferences.mjs";
import { renameInPlace } from "./file-lock.js";

const START = "<!-- dpek personal rules: written by `dpek prefs`; change them with dpek prefs edit/remove -->";
const END = "<!-- end dpek personal rules -->";

export function agentRuleFiles(env) {
  const home = env.HOME || env.USERPROFILE;
  const opencode = env.OPENCODE_CONFIG_DIR || (env.XDG_CONFIG_HOME ? join(env.XDG_CONFIG_HOME, "opencode") : home && join(home, ".config", "opencode"));
  const codex = env.CODEX_HOME || (home && join(home, ".codex"));
  const claude = env.CLAUDE_CONFIG_DIR || (home && join(home, ".claude"));
  const out = [];
  if (opencode && existsSync(opencode)) out.push(join(opencode, "AGENTS.md"));
  if (codex && existsSync(codex)) out.push(join(codex, "AGENTS.md"));
  if (claude && existsSync(claude)) out.push(join(claude, "CLAUDE.md"));
  return out;
}

export function withBlock(current, rules) {
  const eol = current.includes("\r\n") ? "\r\n" : "\n";
  const i = current.indexOf(START);
  const j = current.indexOf(END);
  const block = [START, "## The user's own rules (every repository)", PRIORITY, "", ...rules.map((r) => `- ${r}`), END].join(eol);
  if (i < 0 && j < 0) {
    if (!rules.length) return current;
    // Keep the original line ending, including the absence of a final newline.
    const addLine = current && !current.endsWith("\n");
    return current + (current ? (addLine ? eol + eol : eol) : "") + block + (addLine ? "" : eol);
  }
  if (i < 0 || j < i || current.lastIndexOf(START) !== i || current.lastIndexOf(END) !== j) return current;
  const suffix = current.slice(j + END.length);
  const prefix = current.slice(0, i);
  if (rules.length) return prefix + block + suffix;
  return prefix.replace(suffix ? /\r?\n$/ : /(?:\r?\n){1,2}$/, "") + suffix.replace(/^\r?\n/, "");
}

/** Only the marked block belongs to dpek. Do not follow links or mistake an unreadable file for a new file. */
export function syncAgentFiles(env, p) {
  const rules = activeRules(p).map(ruleLine);
  const written = [];
  for (const f of agentRuleFiles(env)) {
    let cur = "";
    let mode = 0o600;
    try {
      const stat = lstatSync(f);
      if (!stat.isFile() || stat.nlink !== 1 || !(stat.mode & 0o222)) continue;
      accessSync(f, constants.W_OK);
      mode = stat.mode & 0o777;
      cur = readFileSync(f, "utf8");
      if (cur.includes("\0") || cur.includes("\uFFFD")) continue;
    } catch (e) {
      if (e.code !== "ENOENT") continue;
    }
    const next = withBlock(cur, rules);
    if (next === cur) continue;
    const unchanged = () => existsSync(f) ? lstatSync(f).isFile() && readFileSync(f, "utf8") === cur : cur === "";
    let tmp;
    try {
      if (!next) {
        if (!unchanged()) continue;
        unlinkSync(f);
      }
      else {
        // A crash must never leave a partially written user instruction file.
        const path = `${f}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
        writeFileSync(path, next, { mode, flag: "wx" });
        tmp = path;
        if (!unchanged()) continue;
        renameInPlace(tmp, f);
        tmp = undefined;
      }
      written.push(f);
    } catch {
      /* a file we may not write: guidelines show still carries the rules */
    } finally {
      if (tmp) try { unlinkSync(tmp); } catch { /* rename already removed it */ }
    }
  }
  return written;
}
