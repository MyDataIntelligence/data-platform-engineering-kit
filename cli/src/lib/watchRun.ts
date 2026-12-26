import type { AdoClient } from "./ado.js";
import { repoClient, repoClientAt, type Ctx } from "./context.js";
import { DpekError } from "./errors.js";
import { makeClient } from "../commands/fabric.js";
import { FabricHttpError, FabricUnreachableError } from "./fabric.js";
import { deliver } from "./notifyPolicy.js";
import { actUrl, storeEvent, toastOf, type Verb } from "./open.js";
import { tagOf } from "./toast.js";
import { summarize, type Build } from "./robot.js";
import { loadTeam } from "./team.js";
import { heartbeat } from "./jobs.js";
import { backoffRounds, cannotHeal, endsWatch, errorLine, LAST_LOOK_MS, LAST_LOOKS, logEvent, nextLookIn, osNotify, sameRunProject, type Notifier, type WatchSpec } from "./watch.js";
import { isNeverStoryBranch } from "./workitems.js";
import type { RawBuild } from "./pipelineView.js";

/**
 * `dpek watch --run <id> | --robot <build> | --fabric-job <workspace/item/job>`: follow one long run in the background
 * (detached like `watch --mine`) and tell the user the result with a toast. A failed run on a feature branch gets the Fix
 * button (`/fix ...` in the chat with the dpek agent). The agent says "I follow it in the background" instead of blocking.
 */
export type RunTarget = { kind: "run" | "robot"; build: number } | { kind: "fabric"; workspace: string; item: string; job: string };

export const targetLabel = (t: RunTarget): string => (t.kind === "fabric" ? `Fabric job ${t.workspace}/${t.item}/${t.job}` : `${t.kind === "robot" ? "Robot build" : "run"} ${t.build}`);

export function sameTarget(a: RunTarget | undefined, b: RunTarget): boolean {
  if (!a || a.kind !== b.kind) return false;
  return a.kind === "fabric" ? JSON.stringify(a) === JSON.stringify(b) : a.build === (b as { build: number }).build;
}

/** `--fabric-job ws/item/job`: three parts, a name may not contain a slash. */
export function parseFabricJob(s: string): RunTarget {
  const parts = s.split("/").map((p) => p.trim());
  if (parts.length !== 3 || parts.some((p) => !p)) throw new DpekError("--fabric-job needs <workspace>/<item>/<job id> (the id that 'dpek fabric run' printed)");
  return { kind: "fabric", workspace: parts[0], item: parts[1], job: parts[2] };
}

export interface RunWatchDeps {
  notifier?: Notifier;
  /** false (`dpek wait`): the outcome is only returned, not logged, stored as an event or notified. */
  record?: boolean;
  /** Test hook: how a Fabric job is read (default: the Fabric REST client). */
  fabricJob?: (t: Extract<RunTarget, { kind: "fabric" }>) => Promise<{ status: string; failure?: string }>;
  /** `dpek wait --first`: another thing already answered; stop after the current poll. */
  stop?: () => boolean;
  /** a run of another project (a run link): its client; no repository needed */
  client?: AdoClient;
  /** The detached watcher, before every poll (beatSpec in watch.ts): false when the watch was stopped or replaced. */
  beat?: () => boolean;
}

export type RunPhaseObservation = Pick<RawBuild, "id" | "status" | "result">;

interface Outcome {
  message: string;
  failed: boolean;
  /** `/fix ...` prompt for the chat, when a fix makes sense. */
  fix?: string;
  /** the run's web page */
  url?: string;
}

const FABRIC_DONE = /^(completed|failed|cancelled|canceled|deduped)$/i;

/**
 * A Fabric look that failed for a reason that may be over at the next look: no answer (network, VPN), a gateway or 429, or a
 * sign-in that failed only because az could not reach the network. Anything else (not signed in, no such workspace, item or
 * job, no access) fails the same way next time.
 */
const fabricMayHeal = (e: unknown): boolean =>
  !!(e as { transient?: boolean })?.transient || e instanceof FabricUnreachableError || (e instanceof FabricHttpError && (e.status === 408 || e.status === 429 || e.status >= 500));

async function fabricStatus(ctx: Ctx, t: Extract<RunTarget, { kind: "fabric" }>): Promise<{ status: string; failure?: string }> {
  const client = makeClient(ctx);
  const ws = await client.workspaceId({ name: t.workspace, environment: "DEV" } as never);
  const item = await client.resolveItem(ws, t.item);
  const j = await client.jobStatus(ws, item.id, t.job);
  return { status: j.status, failure: j.failureReason?.message };
}

/**
 * Follows one run until it ends. A read error that cannot heal ends it at once (`dpek wait`: it is thrown). `dpek wait`
 * (record false) never calls a failed read a failed run: reason `error` when the run was not read at all, `lastError` when
 * the last look before the time was up failed.
 */
export async function runTargetWatch(ctx: Ctx, spec: WatchSpec, deps: RunWatchDeps = {}): Promise<{ reason: string; outcome?: string; lastError?: string; lastBuild?: RunPhaseObservation }> {
  const target = spec.target;
  if (!target) throw new DpekError("this watch has no run to follow");
  const own = deps.client ? { root: ctx.cwd, client: deps.client } : repoClient(ctx);
  const root = own.root;
  let client = own.client;
  const now = ctx.now ?? Date.now;
  const sleep = ctx.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const notifier = deps.notifier ?? osNotify;
  const team = loadTeam(root);
  const start = now();
  let failures = 0;
  let failingSince = 0;
  // the polls to skip after a failed look in the background
  let skip = 0;
  let lastLooks = 0;
  let read = false;
  let lastError: string | undefined;
  let lastBuild: RunPhaseObservation | undefined;
  const logLabel = `run/${targetLabel(target).replace(/\s+/g, "-")}`;
  const projectChanged = (c: AdoClient) => !!spec.runProject && !sameRunProject(spec.runProject, c.remote);
  const stopForProjectChange = () => {
    logEvent(root, now(), logLabel, "watch stopped: this checkout no longer points to the run's project");
    return { reason: "stopped" };
  };
  if (projectChanged(client)) return stopForProjectChange();
  const finish = async (o: Outcome) => {
    if (deps.record === false) return { reason: o.failed ? "failed" : "done", outcome: o.message };
    logEvent(root, now(), logLabel, o.message);
    const id = `${spec.id}-done`;
    // a run the developer asked to follow: failed is level 1 (Fix, Herstart and Logs of a pipeline run), done level 2
    const kind = o.failed ? "run-failed" : "run-ok";
    const pipelineRun = target.kind !== "fabric" && o.failed ? { run: { id: target.build, ...(o.url ? { url: o.url } : {}) }, verbs: ["open", "quiet", "later", "logs", "rerun"] as Verb[] } : {};
    const ev = storeEvent(ctx.env, {
      id,
      repo: spec.repo ?? root,
      client: spec.client,
      session: spec.session,
      message: o.message,
      prompt: o.fix ?? `${o.message} — ga verder`,
      agent: o.fix ? "dpek" : undefined,
      at: now(),
      kind,
      openLabel: o.fix ? "Fix" : "Open",
      where: targetLabel(target),
      tag: tagOf(`run:${targetLabel(target)}`),
      group: "run",
      ...pipelineRun,
    });
    if (spec.notify) {
      const r = await deliver(ctx.env, now(), notifier, [{ message: o.message, needed: true, label: o.fix ? "Fix" : "Open", url: actUrl(ev, "open"), kind, toast: toastOf(ev) }], { bundle: false });
      if (r.failed.length) ctx.out(`${o.message}\n  open it with: dpek open --event ${id}`);
    }
    return { reason: o.failed ? "failed" : "done", outcome: o.message };
  };
  const readOk = () => {
    read = true;
    if (failures && deps.record !== false) logEvent(root, now(), logLabel, `the watch of ${targetLabel(target)} reads it again (after ${Math.round((now() - failingSince) / 60_000)} min)`);
    failures = 0;
    lastError = undefined;
  };
  for (;;) {
    if (deps.beat && !deps.beat()) return { reason: "stopped" };
    if (skip > 0) skip--;
    else try {
      if (target.kind === "fabric") {
        const j = await (deps.fabricJob ?? ((t) => fabricStatus(ctx, t)))(target);
        readOk();
        if (FABRIC_DONE.test(j.status)) {
          const failed = /^(failed)$/i.test(j.status);
          const label = targetLabel(target);
          return await finish({ failed, message: `${label} ${j.status.toLowerCase()}${j.failure ? `: ${j.failure.replace(/\s+/g, " ").slice(0, 160)}` : ""}`, fix: failed ? `/fix fabric ${target.workspace}/${target.item}/${target.job}` : undefined });
        }
      } else {
        const b = await client.get<Build & { sourceBranch?: string; definition?: { name?: string } }>(`build/builds/${target.build}`);
        if (b.id !== target.build && b.status === "completed")
          throw new DpekError(`Azure DevOps returned a different build for run ${target.build}`);
        readOk();
        if (deps.record === false)
          lastBuild = b.id === target.build ? { id: b.id, status: b.status, result: b.result } : undefined;
        if (b.status === "completed") {
          const failed = b.result !== "succeeded";
          const branch = (b.sourceBranch ?? "").replace(/^refs\/heads\//, "");
          const url = b._links?.web?.href ?? `${client.remote.orgUrl}/${encodeURIComponent(client.remote.project)}/_build/results?buildId=${b.id}`;
          const head = `${targetLabel(target)} (${b.definition?.name ?? b.buildNumber ?? ""}) ${b.result ?? "completed"}${branch ? ` on ${branch}` : ""}`.replace("  ", " ");
          let message = head;
          if (target.kind === "robot") message = (await summarize(client, b).catch(() => head)).split("\n").slice(0, 4).join(" | ");
          // never a Fix for a protected branch, a PR merge build or a build that was only cancelled
          const fixable = failed && b.result !== "canceled" && !!branch && !b.sourceBranch?.startsWith("refs/pull/") && !isNeverStoryBranch(team, branch);
          return await finish({ failed, message, fix: fixable ? `/fix ${url}` : undefined, url });
        }
      }
    } catch (e) {
      const waiting = deps.record === false;
      if (waiting && cannotHeal(e)) throw e;
      if (waiting && !read) return { reason: "error", outcome: errorLine(e) };
      // a watch in the background ends only on an answer that stays; else the next look waits longer, up to its timeout
      if (!waiting && (target.kind === "fabric" ? !fabricMayHeal(e) : endsWatch(e))) return await finish({ failed: true, message: `watch of ${targetLabel(target)} stopped: ${(e as Error).message}` });
      lastError = errorLine(e);
      if (!waiting) {
        if (!failures++) {
          failingSince = now();
          logEvent(root, failingSince, logLabel, `the watch of ${targetLabel(target)} could not read it (${lastError}); it keeps trying`);
        }
        skip = backoffRounds(failures, spec.intervalMs);
        // a sign-in that failed stays failed for the life of a client: the next look signs in afresh
        if (!deps.client && target.kind !== "fabric") {
          try {
            const fresh = repoClientAt(ctx, root).client;
            if (projectChanged(fresh)) return stopForProjectChange();
            client = fresh;
          } catch {
            /* the next look uses the client it had */
          }
        }
      }
    }
    if (now() - start >= spec.timeoutMs && deps.record === false)
      return { reason: "timeout", lastError, ...(lastError || !lastBuild ? {} : { lastBuild }) };
    // the last look failed (the PC slept and the network is not back yet): a few more looks before the time-out is the answer
    if (now() - start >= spec.timeoutMs && lastError !== undefined && deps.record !== false) {
      if (lastLooks++ < LAST_LOOKS) {
        skip = 0;
        await sleep(LAST_LOOK_MS);
        continue;
      }
      const message = `${targetLabel(target)} could not be read at the end (${lastError}); the watch stopped after ${Math.round(spec.timeoutMs / 60000)} min (start another with dpek watch ...)`;
      return await finish({ failed: false, message }).then((r) => ({ ...r, reason: "timeout", lastError }));
    }
    const at = now();
    if (at - start >= spec.timeoutMs) return await finish({ failed: false, message: `${targetLabel(target)} is still running after ${Math.round(spec.timeoutMs / 60000)} min; the watch stopped (start another with dpek watch ...)` }).then((r) => ({ ...r, reason: "timeout" }));
    // the subagent's job stays fresh on the board while it waits (dpek wait); a watch in the background is not the
    // subagent waiting: it would keep the job of a subagent that hangs fresh for hours
    if (deps.record === false) heartbeat(ctx, `waiting for ${targetLabel(target)}`);
    await sleep(deps.record === false ? nextLookIn(start, at, spec.intervalMs, spec.timeoutMs) : spec.intervalMs);
    if (deps.stop?.()) return { reason: "stopped" };
  }
}
