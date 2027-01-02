import { lstatSync, watch, type FSWatcher } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Runner } from "./cli";
import { deployError, deployPlan, deployRead, deployStatus, inProgress, type DeployStatus } from "./deployModel";
import { clearTrackedTimeout, trackedTimeout, trackedWatcher } from "./perf/probe";

const CHECK_INTERVAL = 30 * 60_000;

/** Before the first deployment even the directory may not exist. Follow its creation without polling or making it. */
export function watchDeploySignal(dir: string, changed: () => void, since: number) {
  const stats = trackedWatcher("deploy.updated", "dpek/deploy/updated");
  let current: FSWatcher | undefined;
  let closed = false;
  function attach() {
    current?.close();
    if (closed) return;
    try {
      let base = dirname(dirname(dir));
      for (const folder of [dirname(dir), dir]) {
        const info = lstatSync(folder, { throwIfNoEntry: false });
        if (!info) break;
        if (!info.isDirectory()) return;
        base = folder;
      }
      const name = base === dir ? "updated" : basename(base === dirname(dir) ? dir : dirname(dir));
      current = watch(base, { persistent: false }, (_event, file) => {
        if (closed || file && file !== name) return;
        if (base !== dir) return attach();
        stats.hit();
        changed();
      });
      current.on("error", () => current?.close());
      if (base === dir && (lstatSync(join(dir, "updated"), { throwIfNoEntry: false })?.mtimeMs ?? 0) > since) changed();
    } catch { /* the visible panel can still follow an active run via status */ }
  }
  attach();
  return { dispose() { closed = true; current?.close(); stats.dispose(); } };
}

/**
 * An idle repository gets the status in the normal bar read. Workers signal changes via one file.
 * Only an open panel or log gets the extra fallback for a silent step or a missed filesystem event.
 */
export class DeployWatch {
  status?: DeployStatus;
  private cwd?: string;
  private epoch = 0;
  private active = false;
  private dirty = false;
  private due?: NodeJS.Timeout;
  private checked = 0;
  private nextRead = 0;
  private reading = false;

  constructor(
    private runner: () => Runner,
    private visibility: () => { focused: boolean; visible: boolean; details: boolean; logId?: string },
    private publish: (d?: DeployStatus) => void,
  ) {}

  /** Discard pending answers when the active editor, branch, CLI, or profile changes. */
  bind(cwd?: string) {
    this.epoch++;
    this.cwd = cwd;
    this.status = undefined;
    this.active = this.dirty = this.reading = false;
    this.checked = this.nextRead = 0;
    this.stop();
  }

  private stop() {
    clearTrackedTimeout(this.due);
    this.due = undefined;
  }

  /** A combined answer can arrive after a new command started. Keep the more recent run. */
  accept(cwd: string, value: DeployStatus, combined = false) {
    if (cwd !== this.cwd) return;
    if (combined && this.status?.run && this.status.branch === value.branch) {
      const current = this.status.run;
      if (!value.run || current.started > value.run.started || current.id === value.run.id && current.finished && !value.run.finished) return;
    }
    const before = this.status;
    this.status = value;
    this.active = inProgress(value.run);
    this.publish(value);
    this.stop();
    if (before?.branch !== value.branch) this.checked = 0;
    this.schedule();
  }

  changed() {
    this.dirty = true;
    this.schedule();
  }

  /** Visibility changes are debounced and do not replay a burst of missed updates. */
  visibilityChanged() {
    this.stop();
    if (this.active) this.dirty = true;
    this.schedule();
  }

  private schedule() {
    if (this.due || this.reading || !this.cwd || !this.status?.supported && !this.status?.run) return;
    const { focused, visible, details } = this.visibility();
    if (!focused || !visible) return;
    const wait = this.dirty ? 650 : this.active && details ? 5_000 : this.status.supported && !this.active && Date.now() - this.checked >= CHECK_INTERVAL ? 1500 : 0;
    if (!wait) return;
    this.due = trackedTimeout("deploy.refresh", () => {
      this.due = undefined;
      void this.refresh();
    }, Math.max(wait, this.nextRead - Date.now()));
  }

  private async refresh() {
    const { cwd, epoch, status } = this;
    const { focused, visible, details, logId } = this.visibility();
    if (!cwd || !status?.supported && !status?.run || !focused || !visible) return;
    const start = Date.now();
    const inspect = !this.dirty && !this.active;
    if (!inspect && !this.dirty && !details) return;
    const tail = this.active && logId && logId === status.run?.id ? ["--id", logId, "--tail", "300"] : [];
    this.reading = true;
    this.dirty = false;
    if (inspect) this.checked = start;
    try {
      const value = await deployRead(this.runner(), cwd, inspect ? ["inspect"] : ["status", ...tail]);
      if (epoch !== this.epoch || status !== this.status) return;
      if (inspect) {
        const plan = deployPlan(value);
        if (plan.branch === status.branch && plan.repo === status.repo) this.accept(cwd, { ...status, yaml: plan.yaml, issue: plan.issues[0] ?? status.issue });
      } else {
        this.accept(cwd, deployStatus(value));
      }
    } catch (e) {
      if (epoch === this.epoch && status === this.status) {
        this.status = { ...status, issue: deployError(e) };
        this.publish(this.status);
      }
    } finally {
      if (epoch === this.epoch) {
        this.reading = false;
        this.nextRead = Date.now() + Math.max(3000, Math.min(600_000, (Date.now() - start) * 10));
        this.schedule();
      }
    }
  }
}
