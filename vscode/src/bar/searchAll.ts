import { spawn, type ChildProcess } from "../proc";
import { killTree, withCliStart, type CliStart } from "../cli";

/**
 * Search Everywhere over Azure DevOps (`dpek.bar.searchAll`): one `dpek search all <text> --stream --json` process per
 * search. Each kind (repositories, files, text, branches, work items, pull requests, wiki, pipelines) arrives as one
 * `{"part":{...}}` line on stderr as soon as it is ready, so the popup fills group by group. Only one search runs: a newer
 * search stops the older process (the user typed on). The JSON shape is in docs/cli-json.md ("Search Everywhere").
 */

export const SEARCH_ALL_KINDS = ["repos", "files", "text", "branches", "workitems", "prs", "wiki", "pipelines", "logs"] as const;
export type SearchAllKind = (typeof SEARCH_ALL_KINDS)[number];

export interface SearchAllArg {
  text: string;
  kinds?: SearchAllKind[];
  top?: number;
  project?: string;
  org?: string;
  refresh?: boolean;
  /** logs only: days back, only failed runs, a pipeline (id or part of its name), a branch, step logs per search */
  since?: number;
  failed?: boolean;
  pipeline?: string;
  branch?: string;
  maxLogs?: number;
  /** a command of the caller, run with `{ text, part }` for every kind as soon as it is ready */
  onPart?: string;
}

export function searchAllArgs(a: SearchAllArg): string[] {
  const text = typeof a?.text === "string" ? a.text.trim() : "";
  if (!text) throw new Error("a search text is needed ({ text })");
  const out = ["search", "all", "--text", text];
  const kinds = (a.kinds ?? []).filter((k) => (SEARCH_ALL_KINDS as readonly string[]).includes(k));
  if (kinds.length) out.push("--kinds", kinds.join(","));
  if (a.top) out.push("--top", String(a.top));
  if (a.project) out.push("--project", a.project);
  if (a.org) out.push("--org", a.org);
  if (a.refresh) out.push("--refresh");
  if (a.since) out.push("--since", `${Math.round(a.since)}d`);
  if (a.failed) out.push("--failed");
  if (a.pipeline) out.push("--pipeline", a.pipeline);
  if (a.branch) out.push("--branch", a.branch);
  if (a.maxLogs) out.push("--max-logs", String(a.maxLogs));
  out.push("--stream", "--json");
  return out;
}

/** The parts in a piece of stderr (one JSON line each: {"part":{...}}); other lines are skipped. */
export function partLines(text: string): unknown[] {
  const out: unknown[] = [];
  for (const l of text.split(/\r?\n/)) {
    if (!l.startsWith('{"part"')) continue;
    try {
      out.push((JSON.parse(l) as { part: unknown }).part);
    } catch {
      /* a cut line */
    }
  }
  return out;
}

export interface Streamed {
  done: Promise<{ code: number; stdout: string; stderr: string; stopped: boolean }>;
  /** The process has really ended (after a stop: once the kill reached it), or none was started. */
  ended: Promise<void>;
  stop(): void;
}

/** One dpek process whose stderr is read while it runs: the same command as the other calls, started the same way (cliStart: never text for cmd.exe). */
export function streamCli(command: string, args: string[], cwd: string, onErr: (lines: string) => void, spawnFn: typeof spawn = spawn, base: NodeJS.ProcessEnv = process.env): Streamed {
  let child: ChildProcess | undefined;
  let stopped = false;
  let answer: (r: { code: number; stdout: string; stderr: string; stopped: boolean }) => void = () => undefined;
  let end: () => void = () => undefined;
  const ended = new Promise<void>((r) => (end = r));
  const done = new Promise<{ code: number; stdout: string; stderr: string; stopped: boolean }>((resolve) => {
    answer = resolve;
    const env = { ...base, GCM_INTERACTIVE: "never", GIT_TERMINAL_PROMPT: "0", NO_COLOR: "1" };
    const begin = (start: CliStart) => {
      // stopped while dpek was looked up: nothing is started
      if (stopped) return end();
      const p = spawnFn(start.file, start.args, { cwd, windowsHide: true, windowsVerbatimArguments: start.verbatim, env });
      p.on("error", end);
      p.on("close", end);
      child = p;
      let stdout = "";
      let stderr = "";
      let pending = "";
      p.stdout?.on("data", (b: Buffer) => (stdout += b.toString()));
      p.stderr?.on("data", (b: Buffer) => {
        const text = pending + b.toString();
        const cut = text.lastIndexOf("\n");
        pending = cut >= 0 ? text.slice(cut + 1) : text;
        if (cut >= 0 && !stopped) onErr(text.slice(0, cut));
        stderr += b.toString();
      });
      p.on("error", (e) => resolve({ code: 1, stdout, stderr: `${stderr}\n${e.message}`, stopped }));
      p.on("close", (code) => {
        if (pending && !stopped) onErr(pending);
        resolve({ code: code ?? 1, stdout, stderr, stopped });
      });
    };
    withCliStart(command, args, cwd, env, begin, (e) => (end(), resolve({ code: 1, stdout: "", stderr: e.message, stopped })));
  });
  return {
    done,
    ended,
    stop: () => {
      if (stopped) return;
      stopped = true;
      if (child) killTree(child);
      // answered at once: a process that survives the stop keeps the pipes open, and the end of the call would never come
      answer({ code: 1, stdout: "", stderr: "", stopped });
    },
  };
}

/** Only the newest search runs: starting one stops the one before. */
export class LatestOnly {
  private current: Streamed | undefined;

  start(s: Streamed): Streamed {
    this.current?.stop();
    this.current = s;
    void s.done.finally(() => {
      if (this.current === s) this.current = undefined;
    });
    return s;
  }

  stop(): void {
    this.current?.stop();
    this.current = undefined;
  }
}
