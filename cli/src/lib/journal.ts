import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { dpekDir, ensureDir, gitFolders, headBranch } from "./dpekDir.js";
import { git } from "./git.js";
import { trace } from "./trace.js";

/**
 * One line per dpek command in `<git common dir>/dpek/journal.md`: local memory that is never committed, shared by all
 * worktrees of a repository. Format: `- <iso time> | <branch> | <command> | ok|failed | <result> | next: <hint>`.
 */
export const journalFile = (root: string): string => dpekDir(root, "journal.md");

export interface JournalEntry {
  at: string;
  branch: string;
  command: string;
  status: "ok" | "failed";
  result: string;
  next: string;
}

/** Commands that only read: they would drown the journal in noise. */
export const READ_ONLY = new Set(["wait", "bar", "status", "doctor", "watch", "update", "skills", "search", "repos", "open", "explain", "work", "probe", "research", "standup", "handoff", "resume", "budget", "library", "policy", "repo", "browse", "todo", "chats", "insights", "report"]);

export function isJournaled(name: string, args: string[]): boolean {
  if (args.includes("--help") || args.includes("--dry-run")) return false;
  if (READ_ONLY.has(name) || (name === "commit" && args.includes("--preview"))) return false;
  const sub = args[0];
  // Client callbacks can run between any two commands. Recording their own context would hide the last work step.
  // Requests and answers belong to a chat, never to the shared branch journal.
  if (name === "hook" || name === "chat" || (name === "goal" && sub === "suggest")) return false;
  if (name === "impact" || (name === "criteria" && sub === "plan") || (name === "workshop" && sub === "check")) return false;
  if (name === "wiki" && (sub === "read" || sub === "pages")) return false;
  if (name === "note") return sub === "add";
  if (name === "session") return sub !== "status";
  if (name === "jobs") return !["list", "card"].includes(sub ?? "");
  if (name === "guidelines") return sub === "init";
  // `story branches` without an action is the list the Stories view reads
  if (name === "story") return !["recall", "search", "template", "show", "context"].includes(sub ?? "") && !(sub === "branches" && (!args[1] || args[1].startsWith("-") || args[1] === "list"));
  if (name === "fabric") return !["failures", "logs"].includes(sub ?? "");
  if (name === "pr") return ["create", "update", "complete", "requeue", "abandon", "reopen"].includes(sub ?? "");
  if (name === "pipeline") return ["follow", "run", "rerun", "retry"].includes(sub ?? "");
  if (name === "comments") return sub === "reply";
  if (name === "test") return args.includes("--run");
  if (name === "preflight") return sub !== "steps";
  if (name === "prefs") return sub === "share";
  if (name === "wish") return false; // about dpek, not about the work on this branch
  if (name === "refine") return ["write", "approve"].includes(sub ?? "");
  if (name === "errors") return ["learn", "approve", "publish"].includes(sub ?? "");
  if (name === "worktree") return sub !== "list";
  return true;
}

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}...` : s);
const oneLine = (s: string): string => s.replace(/\s+/g, " ").replace(/ \| /g, " / ").trim();

/** What to do after a command, as far as the command alone tells (no network): the journal must stay cheap. */
export function nextHint(name: string, args: string[], ok: boolean, result: string): string {
  if (name === "commit" && args.some(a => a === "--only" || a.startsWith("--only=")))
    return ok ? "keep the remaining work separate" : "check the local commit and remote branch first. Keep the same file limits and avoid a duplicate commit";
  const sub = args[0] ?? "";
  const key = name === "story" || name === "pr" || name === "pipeline" || name === "comments" || name === "worktree" || name === "note" ? `${name} ${sub}` : name;
  // a push refused because origin's branch and this checkout went apart names its own way out (commit.ts originMovedText and
  // rewrittenText, branch.ts takeInOrigin): the same command alone is refused again. A commit pushes then with --push alone
  const way = ok ? undefined : /(?:Take them in(?: by hand)?|Publish them): (.+)$/m.exec(result)?.[1];
  if (way) return oneLine(way.replace(/then run again: dpek commit .*--push(?: --no-add)?$/, "then dpek commit --push").replace("then run again: ", "then "));
  if (!ok) return "read the error above, fix the cause, run the same command again";
  switch (key) {
    case "story start":
    case "worktree create":
      return "implement the story, then dpek test changed --run and dpek commit";
    case "story create":
      return "refine it (story-refine) or start it: dpek story start --id N";
    case "commit":
      // dpek commit --pr ends with its pull request line; "pushed" as a bare word also stands in a note and in "pushed":false
      if (/^PR !\d+ /.test(result)) return "dpek pipeline follow";
      return /\band pushed\b|^pushed /.test(result) ? "dpek pr create (or dpek pr update when the PR exists)" : "dpek commit --push, or dpek pr create";
    case "pr create":
      return "dpek pipeline follow";
    case "pr update":
      return "dpek pipeline follow";
    case "pipeline follow":
      return /green/.test(result) ? "dpek comments get (open review threads?), then report" : /failed|red/.test(result) ? "skill pipeline: dpek pipeline logs --failed" : "dpek pipeline follow again";
    case "comments reply":
      return "dpek pipeline follow";
    case "cherry-pick":
      return "dpek pipeline follow on the cherry-pick PR";
    case "story finish":
      return "done";
    default:
      return "dpek status";
  }
}

/** Lines a command prints around its result: notes, the hooks and Ruff of a commit, a choice made by autopilot. */
const BESIDE = /^\s*(note:|git hooks running|ruff on |guidelines: skipped|python: |chose: )/;

/** What `dpek commit --json` printed, as the line the text answer gives. */
function commitLineOf(json: string): string | undefined {
  try {
    const j = JSON.parse(json) as { id?: number; action?: string; url?: string; sha?: string; branch?: string; pushed?: boolean; files?: number; message?: string };
    if (j.id && j.action) return `PR !${j.id} ${j.action}: ${j.url ?? ""}`;
    if (!j.sha) return undefined;
    return j.files === 0 ? `pushed ${j.sha} on ${j.branch} (nothing new to commit)` : `committed ${j.sha} on ${j.branch}${j.pushed ? " and pushed" : ""}${j.message ? `: ${j.message}` : ""}`;
  } catch {
    return undefined;
  }
}

/**
 * The line of a command's output that says what it did, for "Last time" and the next step. Not simply the first line: a
 * commit prints Ruff, its hooks and notes before the commit line, a test run its plan before the verdict.
 */
export function tellingLine(name: string, outLines: string[]): string {
  const lines = outLines.flatMap((l) => l.split("\n")).filter((l) => l.trim());
  const backwards = [...lines].reverse();
  if (name === "commit") {
    const said = backwards.find((l) => /^(committed|pushed|PR !\d+) /.test(l)) ?? (lines.length ? commitLineOf(lines[lines.length - 1]) : undefined);
    if (said) return said;
  }
  // a test run ends with its verdict (a note and the Ruff report may follow it)
  if (name === "test") return backwards.find((l) => !BESIDE.test(l)) ?? backwards[0] ?? "";
  return lines.find((l) => !BESIDE.test(l)) ?? lines[0] ?? "";
}

/** Without starting git when the files tell the folder and the branch (gitFolders); otherwise git, remembered per command. */
export function appendJournal(cwd: string, name: string, args: string[], ok: boolean, outLines: string[], err: string, nowMs: number): void {
  // a dry run changed nothing: it is never a step that was done (the router takes --dry-run out of the arguments)
  if (trace.dryRun) return;
  try {
    const folders = gitFolders(cwd);
    const root = folders?.root ?? git(cwd, ["rev-parse", "--show-toplevel"]).trim();
    // The verified evidence has its own entry. Keep the reply outcome here without storing the answers.
    const combined = name === "comments" && args[0] === "reply" && args.some(a => /^--evidence-file(?:=|$)/.test(a));
    const said = ok ? tellingLine(name, combined ? outLines.flatMap(l => l.split("\n")).reverse() : outLines) : err;
    const result = clip(oneLine(said), 160);
    const command = combined ? "dpek comments reply (with PR evidence)" : clip(oneLine(`dpek ${name} ${args.join(" ")}`), 200);
    const at = new Date(nowMs).toISOString().replace(/\.\d+Z$/, "Z");
    const branch = oneLine((folders && headBranch(folders.gitDir)) ?? git(root, ["rev-parse", "--abbrev-ref", "HEAD"], { allowFail: true })) || "-";
    const f = journalFile(root);
    ensureDir(dirname(f));
    // the hint reads the whole error: what it asks for can stand after the 160 characters the journal keeps
    const next = combined && !ok ? "inspect the evidence and latest discussions before resuming unfinished replies" : nextHint(name, args, ok, ok ? result : said);
    appendFileSync(f, `- ${at} | ${branch} | ${command} | ${ok ? "ok" : "failed"} | ${result || "(no output)"} | next: ${next}\n`, "utf8");
  } catch {
    /* not in a repository, or the folder is read-only: the journal is a convenience, never a failure */
  }
}

export function readJournal(root: string): JournalEntry[] {
  let f: string;
  try {
    f = journalFile(root);
  } catch {
    return [];
  }
  if (!existsSync(f)) return [];
  const out: JournalEntry[] = [];
  for (const l of readFileSync(f, "utf8").replace(/\r\n/g, "\n").split("\n")) {
    const m = /^- (\S+) \| (.*?) \| (.*?) \| (ok|failed) \| (.*?) \| next: (.*)$/.exec(l);
    if (m) out.push({ at: m[1], branch: m[2], command: m[3], status: m[4] as "ok" | "failed", result: m[5], next: m[6] });
  }
  return out;
}
