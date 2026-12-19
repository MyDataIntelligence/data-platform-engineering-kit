import { CliError } from "./cli";
import type { BarError, BarModel } from "./model";
import { count, span } from "./perf/probe";

/**
 * folder: another repository of the window is shown and its last answer is old (the bar decides that per repository).
 * journal: dpek wrote a command of this repository (a pull request, a pipeline run). timer: a pipeline of the branch still runs.
 */
export type Reason = "start" | "focus" | "git" | "journal" | "timer" | "folder" | "manual";

/** The window gets focus back: read again only when the last read is older than this (or something changed while it had no focus). */
export const FOCUS_STALE_MS = 5 * 60_000;
/** A failed read is remembered this long: no automatic trigger tries again before. */
export const FAILED_MEMORY_MS = 5 * 60_000;
/** While a pipeline of the branch runs the bar reads again after these waits; the last one repeats. */
export const RUNNING_WAITS_MS = [60_000, 120_000, 240_000, 300_000];

/** Commands that change what the bar shows: a pull request, a push, a pipeline run, a reply, a story. */
const SHOWN = new Set(["pr", "pipeline", "commit", "cherry-pick", "comments", "story", "goal", "crossrepo", "release", "workitem"]);

/**
 * Whether lines of the journal (`- <time> | <branch> | dpek <command> | ...`) hold a command of this branch that changes
 * what the bar shows. Never the reads the extension makes itself, which older CLIs also wrote there: the parts of
 * `dpek bar --fabric` and the Stories view's `dpek story branches`.
 */
export function journalChangesBar(lines: string[], branch: string | undefined): boolean {
  return lines.some((l) => {
    const m = /^- \S+ \| (.*?) \| dpek (\S+) ?(\S*) ?(\S*)/.exec(l);
    if (!m || (branch && m[1] !== branch && m[1] !== "-")) return false;
    const [, , name, sub, next] = m;
    // of Fabric the bar shows the failed runs: a run, or a run cancelled
    if (name === "fabric") return sub === "run" || (sub === "job" && next === "cancel");
    if (name === "story" && sub === "branches") return !!next && !next.startsWith("-") && next !== "list";
    return SHOWN.has(name);
  });
}

export type Result = { ok: true; model: BarModel } | { ok: false; error: BarError; last?: BarModel };

/**
 * Decides when the bar reads again. One read at a time; a trigger that arrives meanwhile is folded into the next one.
 * Triggers that are not manual are dropped while the window is not focused or when the last read is still fresh.
 * After a slow read, automatic triggers back off: they wait up to 10x the read's duration (capped at 10 minutes).
 */
export class Refresher {
  private inFlight: Promise<void> | undefined;
  private pending = false;
  private lastAt = 0;
  private lastStartedAt = 0;
  private lastDurationMs = 0;
  private last: BarModel | undefined;
  private failedAt = 0;
  /** something changed (the branch) while the window had no focus: the next focus reads, however young the last read is */
  dirty = false;
  focused = true;

  constructor(
    private load: () => Promise<BarModel>,
    private publish: (r: Result) => void,
    private opts: { minGapMs: () => number; now?: () => number },
  ) {}

  private now() {
    return (this.opts.now ?? Date.now)();
  }

  /** Resolves when the read this call caused (or joined) is done. */
  async request(reason: Reason): Promise<void> {
    if (reason !== "manual") {
      // never without focus: what changed meanwhile is read when the focus is back
      if (!this.focused) {
        if (reason !== "focus") this.dirty = true;
        return void count(`refresh.skip.${reason}.unfocused`);
      }
      // a read that failed is not tried again by itself for 5 minutes (it may be of another repository than the one shown now)
      if (reason !== "git" && reason !== "folder" && this.failedAt && this.now() - this.failedAt < FAILED_MEMORY_MS && !this.dirty) return void count(`refresh.skip.${reason}.failed`);
      if ((reason === "focus" || reason === "timer") && !this.dirty && this.waitMs(reason) > 0) {
        return void count(this.now() - this.lastAt < this.floorMs(reason) ? `refresh.skip.${reason}.fresh` : `refresh.skip.${reason}.backoff`);
      }
    }
    const changed = this.dirty;
    this.dirty = false;
    if (this.inFlight) {
      // the read that runs answers a focus, a start or a due re-read; a change (branch, folder, journal, Refresh) reads once more after it
      if (changed || (reason !== "focus" && reason !== "timer" && reason !== "start")) this.pending = true;
      count(`refresh.skip.${reason}.joined`);
      return this.inFlight;
    }
    this.inFlight = this.run(reason).finally(() => {
      this.inFlight = undefined;
      if (this.pending) {
        this.pending = false;
        void this.request("manual");
      }
    });
    return this.inFlight;
  }

  /**
   * dpek wrote a command of this repository at `at` (its journal): read once, unless a read started since, and not before the
   * interval after the last read is over. Returns how long to wait before asking again (0: read or not needed).
   */
  change(at: number): number {
    if (this.lastStartedAt >= at) return (count("refresh.skip.journal.read"), 0);
    // a read that started before it runs: ask again after it, when the interval counts from its end (never a read right after)
    if (this.inFlight) return this.opts.minGapMs();
    const wait = this.waitMs("journal");
    if (wait > 0) return wait;
    void this.request("journal");
    return 0;
  }

  /** How long an automatic read of this reason still waits after the last read (0: it may run now). */
  waitMs(reason: "focus" | "timer" | "journal"): number {
    // Back off after a slow read: wait up to 10x its duration, capped at 10 minutes.
    const gap = Math.max(this.floorMs(reason), Math.min(10 * this.lastDurationMs, 600_000));
    return Math.max(0, this.lastAt + gap - this.now());
  }

  private floorMs(reason: "focus" | "timer" | "journal"): number {
    return reason === "focus" ? FOCUS_STALE_MS : reason === "timer" ? this.opts.minGapMs() / 2 : this.opts.minGapMs();
  }

  private async run(reason: Reason): Promise<void> {
    const end = span("refresh", "status", { reason });
    const started = (this.lastStartedAt = this.now());
    let r: Result;
    try {
      const model = await this.load();
      this.last = model;
      end(true);
      this.failedAt = 0;
      r = { ok: true, model };
    } catch (e) {
      const kind = e instanceof CliError ? e.kind : "failed";
      end(false, { error: kind });
      this.failedAt = this.now();
      r = { ok: false, error: { kind, message: (e as Error).message }, last: this.last };
    }
    // before it is published: what the answer arms (the re-read of a running pipeline) waits for the back-off of this read
    const finished = this.now();
    this.lastDurationMs = finished - started;
    this.lastAt = finished;
    this.publish(r);
  }
}
