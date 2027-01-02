import { AdoClient, parseRemote, type FetchFn } from "./ado.js";
import { makeAuth, type Exec } from "./auth.js";
import { remoteUrl, repoRoot } from "./git.js";
import { clientReadsFor } from "./prTarget.js";

/** Everything a command needs from its environment; injectable for tests. */
export interface Ctx {
  /** One explicit choice for this publication, never persisted as a default. */
  deployment?: import("./deploy/push.js").Push;
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** A budget command from a specific OpenCode tab, even before its first turn. */
  budgetSession?: string;
  fetch: FetchFn;
  exec?: Exec;
  /** Token cache file override (tests). */
  tokenCache?: string;
  /** Where this CLI is installed (tests); default is the folder of the running code. */
  installPath?: string;
  /** Test hooks for polling commands. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Test hook: the text piped to stdin (for --secret-from-stdin). */
  stdin?: () => string;
  /** Test hook: runs a read-only SQL query against a Fabric SQL endpoint (default: tedious). */
  /** Test hook: starts the reaper that closes a warm Livy session after its idle time (default: a detached dpek process). */
  spawnReaper?: (args: string[]) => void;
  /** Test hook: starts `dpek test background-run` (default: a detached dpek process with its output in a file). */
  spawnBackground?: (args: string[]) => void;
  sql?: (endpoint: { host: string; port: number; database: string }, query: string, maxRows: number, timeoutSeconds: number, accessToken: string, readOnly?: boolean) => Promise<{ columns: string[]; rows: unknown[][]; rowsAffected?: number }>;
  /** Test hook: runs a local program without a shell (dbt). */
  spawn?: (cmd: string, args: string[], cwd: string, timeoutMs: number) => { status: number; stdout: string; stderr: string };
  /** Test hook: the measured facts of `dpek doctor --perf` (default: real probes). */
  perfFacts?: (repoRoots: string[]) => import("./perfAdvisor.js").Facts;
  /** story start ran in a worktree dpek chose (outside a repository, or in a bare clone): give the story its own worktree */
  storyWorktree?: boolean;
  /** Only the parsed --yes-comment of the current command can authorize its separate PR comment. */
  yesComment?: boolean;
  /** Targets cannot start a nested batch. A retry cannot use the approval saved with the original command. */
  batch?: "run" | "retry";
  /** One repository in --all-repos. The parent decides whether to cross-link after all children finish. */
  allRepos?: {
    prId?: number;
    uncertainCreate?: boolean;
    body?: { file: string; text: string };
    createdPr?: { url: string; sourceRef: string };
  };
  /** a poll (the parts of `dpek bar`): no journal line, and its errors never count as the same answer asked again */
  poll?: boolean;
  out: (line: string) => void;
  err: (line: string) => void;
}

/** Give this invocation its own choice, also when a caller runs several commands in one process. */
export function withCommentChoice(ctx: Ctx, values: Readonly<Record<string, unknown>>): Ctx {
  return { ...ctx, yesComment: values["yes-comment"] === true && ctx.batch !== "retry" };
}

export interface RepoClient {
  root: string;
  client: AdoClient;
}

export function repoClient(ctx: Ctx): RepoClient {
  return repoClientAt(ctx, repoRoot(ctx.cwd));
}

/** The client for a repository root the caller already knows. */
export function repoClientAt(ctx: Ctx, root: string): RepoClient {
  const remote = parseRemote(remoteUrl(root));
  const auth = makeAuth({ env: ctx.env, exec: ctx.exec, cacheFile: ctx.tokenCache });
  const client = new AdoClient(remote, auth, ctx.fetch);
  // the open pull request of a branch this client reads is remembered in this clone (its target, for the offline commands)
  clientReadsFor(client, root);
  return { root, client };
}
