import { readLocalSet, RepoSetController } from "./repoSetUi";
import { reposetStatus } from "./repoSetModel";
import { windowSet } from "./storyModel";
import { registerStories } from "./storyUi";
import { RecentStore, registerRecents, rememberStory } from "./recentsUi";
import { AdvisorController } from "./advisorUi";
import { CleanupController } from "./cleanupUi";
import { RobotController } from "./robotUi";
import { existsSync, promises as fs, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import * as vscode from "vscode";
import { ACTIONS, actionById, actionsFor, isOpencodeTerminalName, pickTarget, type ChatSetting, type ChatTarget } from "./actions";
import { preferenceMenu, type Preferences } from "./preferences";
import { readJson, checkCli, CLI_VERSION_KEY, cliVersionStillKnown, CliError, INSTALL_COMMAND, makeRunner, type CachedCliVersion, type Runner } from "./cli";
import { chatOpenArgs, copilotAgentInstalled } from "./agents";
import { BarLoader } from "./data";
import { DeployController } from "./deployUi";
import { deployItem } from "./deployModel";
import { advisePipeline } from "./pipelineAdvice";
import { renderBody, renderError, renderPage } from "./html";
import { popupFor } from "./popups";
import { itemsForHead, statusItems, type BarError, type BarModel, type StatusItem, type Tone } from "./model";
import { FOCUS_STALE_MS, journalChangesBar, Refresher, RUNNING_WAITS_MS, type Result } from "./refresher";
import { registerAttention } from "./attention";
import { registerGitCommands } from "./gitUi";
import { SET_FILES, terminalRoot } from "./terminalRoot";
import { LearnController } from "./learnUi";
import { registerWorktreeCommands } from "./worktreeUi";
import { clearTrackedTimeout, count, trackedTimeout, trackedWatcher } from "./perf/probe";
import { startPerf, stopPerf } from "./perfUi";
import { registerBar } from "./bar/register";
import { opencodeInstalled, opencodeTakesAgentFlag } from "./bar/changeUi";
import { runPending } from "./bar/e2eUi";
import { infoText, openFacts } from "./bar/engine";
import { TEAM_YAML } from "./bar/repoStatus";
import { gitDirFor } from "../../cli/src/lib/machineScan";
import type { BarApi } from "./bar/types";

const cfg = () => vscode.workspace.getConfiguration("dpek");
const cfg2 = () => vscode.workspace.getConfiguration("dpek");

/** Ids PyCharm Git is published under (setting dpek.pycharmGitExtensionId adds one); installed or not, without activating it. */
const pycharmGitInstalled = (): boolean => ["ferron.pycharm-git", "FerronHooi.pycharm-git", cfg2().get<string>("pycharmGitExtensionId", "")].some((id) => !!id && vscode.extensions.getExtension(id) !== undefined);

/** Fabric is only read for a repository whose team.yaml has a `fabric:` section (a file read, no process). */
function hasFabricConfig(dir: string | undefined): boolean {
  if (!dir) return false;
  try {
    return /^fabric:/m.test(readFileSync(join(dir, TEAM_YAML), "utf8"));
  } catch {
    return false;
  }
}

/**
 * The folder whose repository the bar shows: the one of the active editor. Without a text editor (Settings, an image) or with
 * a file outside the folders it stays on the one it `shown`, else the first.
 */
function repoFolder(shown?: string): string | undefined {
  const folders = vscode.workspace.workspaceFolders ?? [];
  const ed = vscode.window.activeTextEditor?.document.uri;
  const f = (ed && vscode.workspace.getWorkspaceFolder(ed)) ?? folders.find((x) => x.uri.fsPath === shown) ?? folders[0];
  return f?.uri.fsPath;
}

/** What the bar keeps per repository of the window: its loader (with the Fabric answers it remembers) and its last answer. */
interface Kept {
  loader: BarLoader;
  last?: Result;
  at: number;
  tookMs: number;
}

/** Where opencode starts: the set folder of a worktree set, else the common root of the folders (terminalRoot), else the repo folder. */
function opencodeFolder(fallback: string | undefined): string | undefined {
  const file = vscode.workspace.workspaceFile;
  const active = vscode.window.activeTextEditor?.document.uri;
  const root = terminalRoot({
    folders: (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === "file").map((f) => f.uri.fsPath),
    workspaceFile: file?.scheme === "file" ? file.fsPath : undefined,
    activeFile: active?.scheme === "file" ? active.fsPath : undefined,
    platform: process.platform,
    home: homedir(),
    isSetFolder: (dir) => SET_FILES.some((f) => existsSync(join(dir, f))),
  });
  if (root) return root;
  // one folder open (terminalRoot answers only for several): a story set still starts opencode in the set folder, not in its repo
  const one = (vscode.workspace.workspaceFolders ?? []).find((f) => f.uri.scheme === "file")?.uri.fsPath;
  for (const dir of [file?.scheme === "file" ? dirname(file.fsPath) : undefined, one ? dirname(one) : undefined]) {
    if (dir && dir !== dirname(dir) && SET_FILES.some((f) => existsSync(join(dir, f)))) return dir;
  }
  return fallback;
}

export class Bar implements vscode.WebviewViewProvider, vscode.Disposable {
  private log = vscode.window.createOutputChannel("Data Platform Engineering Kit");
  private items = new Map<string, vscode.StatusBarItem>();
  /** The main entry for several repositories on one branch: next to the built-in branch item (priority 11000). */
  private reposetItem?: vscode.StatusBarItem;
  private view: vscode.WebviewView | undefined;
  private last: Result | undefined;
  private refresher: Refresher;
  private deploy: DeployController;
  private runner!: Runner;
  private loader!: BarLoader;
  private cliChecked = false;
  private cwd: string | undefined;
  private kept = new Map<string, Kept>();
  /** the repository the read that runs now is for */
  private reading: { cwd: string; at: number } | undefined;
  private folderDebounce: NodeJS.Timeout | undefined;
  private gitDebounce: NodeJS.Timeout | undefined;
  private subs: vscode.Disposable[] = [];
  /** Called after every successful read (the review threads follow the PR). */
  onModel: ((m: BarModel) => void) | undefined;
  /** Called after every read, ok or not (the activation timer waits for the first one). */
  onPublish: ((ok: boolean) => void) | undefined;

  constructor(private ctx: vscode.ExtensionContext) {
    this.deploy = new DeployController(ctx, {
      cwd: () => this.cwd,
      runner: () => this.runner,
      deployDir: async cwd => {
        const gitDir = gitDirFor(cwd);
        if (!gitDir) throw new Error("Open a Git repository first.");
        return join(dirname(await journalFileOf(gitDir)), "deploy");
      },
      redraw: () => { this.renderStatusBar(); this.renderView(); },
      log: line => this.logLine(line),
      draft: prompt => this.sendText(prompt, true),
    });
    this.refresher = new Refresher(
      async () => {
        const cwd = this.cwd;
        const loader = this.loader;
        this.reading = cwd ? { cwd, at: Date.now() } : undefined;
        if (!cwd) throw new CliError("no-repo", "Open a folder with a git repository to see its story, pull request and pipeline.");
        if (!this.cliChecked) await this.checkCliOnce(cwd);
        try {
          return await loader.load();
        } catch (e) {
          // gone or replaced: ask for the version again next time
          if (e instanceof CliError && e.kind === "missing") (this.cliChecked = false), void this.ctx.globalState.update(CLI_VERSION_KEY, undefined);
          throw e;
        }
      },
      (r) => this.publish(r),
      { minGapMs: () => this.intervalMs() },
    );
    // a window restored in the background gets no focus event: it reads at its first focus, not 5 s after the start
    this.refresher.focused = vscode.window.state.focused;
    this.configure();
    this.subs.push(
      vscode.window.registerWebviewViewProvider("dpek.bar", this, { webviewOptions: { retainContextWhenHidden: true } }),
      vscode.window.onDidChangeWindowState((s) => {
        count("event.windowState");
        this.refresher.focused = s.focused;
        this.deploy.visibility();
        if (s.focused) void this.refresher.request("focus");
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        // only a setting a read depends on reads again; dpek.set, which the bar writes itself after a checkout, only names the set
        if (["dpek.cliPath", "dpek.timeoutSeconds", "dpek.fabric.enabled", "dpek.refreshIntervalSeconds"].some((k) => e.affectsConfiguration(k))) {
          this.configure();
          void this.refresher.request("manual");
        } else if (e.affectsConfiguration("dpek.set")) this.renderReposetItem();
      }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => {
        const was = this.cwd;
        this.configure();
        if (this.cwd !== was) this.showFolder(this.cwd);
      }),
      vscode.window.onDidChangeActiveTextEditor(() => {
        count("event.activeEditor");
        const to = repoFolder(this.cwd);
        if (to !== this.cwd) this.showFolder(to);
      }),
    );
  }

  /** `dpek --version` at most once a day per CLI command: a known good version is remembered (one process less per window and settings change). */
  private async checkCliOnce(cwd: string) {
    const command = this.cliCommand();
    const known = this.ctx.globalState.get<CachedCliVersion>(CLI_VERSION_KEY);
    if (cliVersionStillKnown(known, command, Date.now())) {
      count("cli.versionCached");
    } else {
      const version = await checkCli(this.runner, cwd);
      void this.ctx.globalState.update(CLI_VERSION_KEY, { command, version, at: Date.now() } satisfies CachedCliVersion);
    }
    this.cliChecked = true;
  }

  private cliCommand() {
    return String(cfg().get("cliPath", "dpek")) || "dpek";
  }

  private intervalMs() {
    return Math.max(15, Number(cfg().get("refreshIntervalSeconds", 60))) * 1000;
  }

  /** (Re)builds the runner, the loaders and the git watcher from the settings. */
  private configure() {
    // background reads never wait for a sign-in window: without a credential they fail at once and the bar says so
    const quiet = { GCM_INTERACTIVE: "never", GIT_TERMINAL_PROMPT: "0" };
    this.runner = makeRunner({ command: this.cliCommand(), timeoutMs: Math.max(5, Number(cfg().get("timeoutSeconds", 30))) * 1000, env: quiet });
    this.cliChecked = false;
    this.kept.clear();
    // no polling: the bar reads after the window opened, when the branch of its folder changes, after dpek wrote a command of the
    // repository, while a pipeline of the branch runs, when the focus is back after 5 minutes, and after an action of its own
    this.point(repoFolder(this.cwd));
  }

  /** Points the bar at a repository of the window: its own loader, and the git watcher on its HEAD. */
  private point(cwd: string | undefined): Kept {
    this.cwd = cwd;
    this.deploy.bind(cwd);
    let k = this.kept.get(cwd ?? "");
    if (!k) {
      k = { loader: new BarLoader(this.runner, { cwd: cwd ?? "", fabric: () => !!cfg().get("fabric.enabled", true) && hasFabricConfig(cwd), fabricTtlMs: Math.max(180_000, this.intervalMs() * 3), combined: "auto" }), at: 0, tookMs: 0 };
      this.kept.set(cwd ?? "", k);
    }
    this.loader = k.loader;
    this.watchGit();
    return k;
  }

  /**
   * Another repository of the window (a click on one of its files): what it answered last is shown at once. It is read only
   * once the user stays there for a moment, and only when that answer is old or its branch changed meanwhile.
   */
  private showFolder(cwd: string | undefined) {
    const k = this.point(cwd);
    this.last = k.last;
    this.headBranch = undefined;
    if (k.last) {
      this.renderStatusBar();
    }
    else {
      // nothing known yet: the items of the other repository go, the branch comes from .git/HEAD
      for (const item of this.items.values()) item.dispose();
      this.items.clear();
      this.renderReposetItem();
      void this.renderEarly();
    }
    this.renderView();
    this.followRunning(undefined);
    clearTrackedTimeout(this.folderDebounce);
    this.folderDebounce = trackedTimeout("bar.folderDebounce", () => void this.readFolder(cwd, k), 1500);
  }

  private async readFolder(cwd: string | undefined, k: Kept) {
    if (this.cwd !== cwd) return;
    // a checkout made while another repository was shown: .git/HEAD says so (a file, no process)
    const head = cwd && k.last ? await readHeadBranch(cwd) : undefined;
    if (this.cwd !== cwd) return;
    const known = k.last?.ok ? k.last.model.branch : k.loader.deploy?.branch;
    const moved = !!head && !!known && head !== known;
    if (cwd && head && head === k.loader.deploy?.branch) this.deploy.combined(cwd, k.loader.deploy, k.at);
    if (moved) {
      this.headBranch = head;
      k.loader.invalidate();
      this.renderStatusBar();
    }
    // like the focus coming back: an answer younger than 5 minutes (longer after a slow read) is not asked again
    const fresh = !!k.last && Date.now() - k.at < Math.max(FOCUS_STALE_MS, Math.min(10 * k.tookMs, 600_000));
    if (!fresh || moved) return void this.refresher.request("folder");
    count("refresh.skip.folder.fresh");
    if (k.last?.ok) this.onModel?.(k.last.model);
    this.followRunning(k.last?.ok ? k.last.model : undefined);
  }

  /** The checked-out branch as .git/HEAD says it (set on every HEAD change); undefined until HEAD changed once. */
  private headBranch: string | undefined;
  private gitWatcher: vscode.FileSystemWatcher | undefined;
  private gitWatcherStats: ReturnType<typeof trackedWatcher> | undefined;
  private watchGit() {
    this.gitWatcher?.dispose();
    this.gitWatcherStats?.dispose();
    if (!this.cwd) return this.watchJournal(undefined);
    // only the file HEAD: a commit changes nothing the bar shows, a switch of branch does (a worktree's HEAD is in the clone's .git/worktrees)
    const glob = "HEAD";
    const gitDir = gitDirFor(this.cwd);
    this.watchJournal(gitDir);
    // no git here yet: the .git/HEAD that git init or a clone makes in the folder is its first branch
    const pattern = gitDir ? new vscode.RelativePattern(vscode.Uri.file(gitDir), glob) : new vscode.RelativePattern(vscode.Uri.file(this.cwd), ".git/HEAD");
    this.gitWatcher = vscode.workspace.createFileSystemWatcher(pattern);
    const stats = (this.gitWatcherStats = trackedWatcher("bar.gitBranch", gitDir ? glob : ".git/HEAD"));
    const fire = () => {
      stats.hit();
      if (!gitDir && gitDirFor(this.cwd ?? "")) this.watchGit();
      // the branch at once (a file read, no process): the items of the old branch go now, not when the window has the focus again
      void readHeadBranch(this.cwd ?? "").then((b) => {
        if (this.gitWatcherStats !== stats || b === this.headBranch) return;
        this.headBranch = b;
        this.deploy.bind(this.cwd);
        this.renderStatusBar();
        this.renderView();
      });
      clearTrackedTimeout(this.gitDebounce);
      this.gitDebounce = trackedTimeout("bar.gitDebounce", () => {
        this.loader.invalidate();
        void this.refresher.request("git");
      }, 1500);
    };
    this.gitWatcher.onDidChange(fire);
    this.gitWatcher.onDidCreate(fire);
  }

  private journalWatcher: vscode.FileSystemWatcher | undefined;
  private journalStats: ReturnType<typeof trackedWatcher> | undefined;
  private journalDebounce: NodeJS.Timeout | undefined;
  private journalWait: NodeJS.Timeout | undefined;
  /** The journal watched now: how far it was read, and when a command that the bar shows was written there and not read yet. */
  private journal: { file: string; seen: number; at?: number } | undefined;
  /**
   * dpek writes one line to the repository's journal per write command (a pull request, a pipeline run): the bar reads
   * again after one of this branch that changes what it shows. The folder of the journal comes from files, without git.
   */
  private watchJournal(gitDir: string | undefined) {
    this.journalWatcher?.dispose();
    this.journalStats?.dispose();
    this.journalWatcher = this.journalStats = undefined;
    clearTrackedTimeout(this.journalDebounce);
    clearTrackedTimeout(this.journalWait);
    const j = (this.journal = gitDir ? { file: "", seen: 0 } : undefined);
    if (!j || !gitDir) return;
    void journalFileOf(gitDir).then(async (file) => {
      j.file = file;
      // the lines already there are older than the next read, which answers them
      j.seen = await fs.stat(file).then((s) => s.size, () => 0);
      if (this.journal !== j) return;
      // one file in the folder that all worktrees share, never the git folder itself
      this.journalWatcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(dirname(file)), "journal.md"));
      const stats = (this.journalStats = trackedWatcher("bar.journal", "dpek/journal.md"));
      const fire = () => {
        stats.hit();
        const at = Date.now();
        // a burst of commands is one look at the new lines, 3 s after the last one
        clearTrackedTimeout(this.journalDebounce);
        this.journalDebounce = trackedTimeout("bar.journalDebounce", () => void this.journalLines(j, at), 3000);
      };
      this.journalWatcher.onDidChange(fire);
      this.journalWatcher.onDidCreate(fire);
    });
  }

  /** The lines added since the last look (a file read, no process): only a command that changes what the bar shows is read. */
  private async journalLines(j: { file: string; seen: number; at?: number }, at: number) {
    let added: string;
    try {
      const h = await fs.open(j.file, "r");
      try {
        const size = (await h.stat()).size;
        // a journal written anew is read from its start; never more than its last 64 KB
        const from = Math.max(size < j.seen ? 0 : j.seen, size - 65_536);
        const buf = Buffer.alloc(Math.max(0, size - from));
        await h.read(buf, 0, buf.length, from);
        added = buf.toString("utf8");
        j.seen = size;
      } finally {
        await h.close();
      }
    } catch {
      return;
    }
    const branch = this.journal === j ? await readHeadBranch(this.cwd ?? "") : undefined;
    if (this.journal !== j) return;
    if (!journalChangesBar(added.split(/\r?\n/), branch)) return void count("refresh.skip.journal.notShown");
    j.at = Math.max(j.at ?? 0, at);
    this.askJournal(j);
  }

  /** Not before the interval after the last read (longer after a slow one), and not at all when a read started after the command. */
  private askJournal(j: { at?: number }) {
    clearTrackedTimeout(this.journalWait);
    if (this.journal !== j || j.at === undefined) return;
    const wait = this.refresher.change(j.at);
    if (wait > 0) this.journalWait = trackedTimeout("bar.journalWait", () => this.askJournal(j), wait);
    else j.at = undefined;
  }

  private runningTimer: NodeJS.Timeout | undefined;
  private running: { key: string; step: number } | undefined;
  /** While a pipeline of the branch runs: one more read after 1, 2, 4 and then every 5 minutes (none without focus, longer after a slow read). */
  private followRunning(m: BarModel | undefined) {
    clearTrackedTimeout(this.runningTimer);
    if (m?.checks !== "running") return void (this.running = undefined);
    const key = `${this.cwd}|${m.branch}`;
    const step = this.running?.key === key ? this.running.step + 1 : 0;
    this.running = { key, step };
    const due = (ms: number) => {
      this.runningTimer = trackedTimeout("bar.pipelineRunning", () => {
        // a read meanwhile (of another repository of the window) set a new back-off: wait for it, a skipped re-read ends the chain
        const wait = this.refresher.waitMs("timer");
        if (wait > 0) due(wait);
        else void this.refresher.request("timer");
      }, ms);
    };
    due(Math.max(RUNNING_WAITS_MS[Math.min(step, RUNNING_WAITS_MS.length - 1)], this.refresher.waitMs("timer")));
  }

  start() {
    this.renderReposetItem();
    void this.renderEarly();
    // Silent by default: no popup, no panel opening. The status bar is the entry; the first read is delayed so startup stays fast.
    // after the window was usable, not in activate(); without focus it waits for the focus
    trackedTimeout("bar.firstRead", () => void this.refresher.request("start"), 5000);
  }

  /** The branch at once, from .git/HEAD (a file, no process): the full status follows when dpek answers. */
  private async renderEarly() {
    if (!this.cwd || this.last) return;
    const branch = await readHeadBranch(this.cwd);
    if (!branch || this.last) return;
    const item = (this.items.get("story") ?? this.items.set("story", vscode.window.createStatusBarItem("dpek.story", vscode.StatusBarAlignment.Left, 100)).get("story"))!;
    item.name = "DPEK: story";
    item.text = `$(git-branch) ${branch.length > 36 ? `${branch.slice(0, 35)}…` : branch}`;
    item.tooltip = "DPEK: reading story, pull request and pipeline...";
    item.command = "dpek.showBar";
    item.show();
  }

  refresh(): Promise<void> {
    this.loader.invalidate();
    return this.refresher.request("manual");
  }

  // ---- display ---------------------------------------------------------------------------------

  private publish(r: Result) {
    const read = this.reading;
    const k = read && this.kept.get(read.cwd);
    if (k) Object.assign(k, { last: r, at: Date.now(), tookMs: Date.now() - read.at });
    // the answer of a repository the user left meanwhile: kept for when it is shown again
    if (read && read.cwd !== this.cwd) return;
    this.last = r;
    if (read && (!this.headBranch || this.loader.deploy?.branch === this.headBranch)) this.deploy.combined(read.cwd, this.loader.deploy, read.at);
    if (r.ok) this.log.appendLine(`${new Date().toISOString()} ok ${r.model.branch} pr=${r.model.pr?.id ?? "-"} checks=${r.model.checks} threads=${r.model.openThreads} fabric=${r.model.fabric ? `${r.model.fabric.failed.length} failed` : "-"}`);
    else this.log.appendLine(`${new Date().toISOString()} ${r.error.kind}: ${r.error.message}`);
    this.renderStatusBar();
    this.renderView();
    this.onPublish?.(r.ok);
    if (r.ok) this.onModel?.(r.model);
    this.followRunning(r.ok ? r.model : undefined);
  }

  private renderReposetItem() {
    // the story or set of this window belongs in the title bar of PyCharm Git; without that extension this is the one info item
    if (!cfg2().get<boolean>("sidebarViews", false)) return this.renderInfoItem();
    const it = (this.reposetItem ??= vscode.window.createStatusBarItem("dpek.reposet", vscode.StatusBarAlignment.Left, 10999));
    it.name = "DPEK: Worktree Sets";
    // a set is local: also without a `dpek status` answer (no Azure DevOps remote, offline) it shows its branch
    const show = (set: Parameters<typeof reposetStatus>[0]) => {
      const v = reposetStatus(set);
      it.text = v.text;
      it.tooltip = new vscode.MarkdownString(v.tooltip);
    };
    // a menu like PyCharm's Open / Recent Projects: open a repo set, a new set, a story, or a recent one
    it.command = "dpek.reposet.menu";
    // the set of the status read; else what the workspace file says (also for switched checkouts, which have no set file)
    show((this.last?.ok ? this.last.model.set : null) ?? windowSet(cfg().get("set")));
    it.show();
    // only after a failed status read (never at activation): the set file next to the folder, read once per folder
    if (this.last && !this.last.ok) {
      const last = this.last;
      void readLocalSet(this.cwd).then((set) => set && this.last === last && show(set));
    }
  }

  /** One info item with the text PyCharm Git shows, only when PyCharm Git is not installed (checked without activating it). */
  private renderInfoItem() {
    if (pycharmGitInstalled()) return void this.reposetItem?.hide();
    const f = openFacts(this.cwd);
    const text = infoText(f);
    if (!text) return void this.reposetItem?.hide();
    const it = (this.reposetItem ??= vscode.window.createStatusBarItem("dpek.reposet", vscode.StatusBarAlignment.Left, 10999));
    it.name = "DPEK: story or set";
    it.text = text;
    it.tooltip = f.set ? `Worktree set on ${f.set.branch}: ${f.set.repos.map((r) => r.name).join(", ")}` : undefined;
    it.command = undefined;
    it.show();
  }

  private renderStatusBar() {
    this.renderReposetItem();
    const r = this.last;
    if (!r) return;
    const wanted: StatusItem[] = r.ok
      ? itemsForHead(statusItems(r.model), r.model.branch, this.headBranch)
      : // an item only when it says something: the CLI is missing or old (the user can fix that); "no status" says nothing
        r.error.kind === "missing" || r.error.kind === "old"
        ? [{ id: "story", text: `$(warning) dpek: ${r.error.kind === "missing" ? "not installed" : "update needed"}`, tooltip: r.error.message, tone: "warn", command: "dpek.showBar" }]
        : [];
    const badge = this.deploy.badge;
    if (badge) wanted.splice(1, 0, deployItem(badge));
    const keep = new Set(wanted.map((w) => w.id));
    for (const [id, item] of this.items) if (!keep.has(id as StatusItem["id"])) (item.dispose(), this.items.delete(id));
    wanted.forEach((w, i) => {
      let item = this.items.get(w.id);
      if (!item) {
        item = vscode.window.createStatusBarItem(`dpek.${w.id}`, vscode.StatusBarAlignment.Left, 100 - i);
        item.name = `DPEK: ${w.id}`;
        this.items.set(w.id, item);
      }
      item.text = w.text;
      item.tooltip = w.tooltip;
      item.command = w.command;
      item.color = toneColor(w.tone);
      item.backgroundColor = w.tone === "bad" ? new vscode.ThemeColor("statusBarItem.errorBackground") : w.tone === "warn" && w.id !== "story" ? new vscode.ThemeColor("statusBarItem.warningBackground") : undefined;
      item.show();
    });
  }

  resolveWebviewView(view: vscode.WebviewView) {
    this.view = view;
    const res = vscode.Uri.joinPath(this.ctx.extensionUri, "resources");
    view.webview.options = { enableScripts: true, localResourceRoots: [res] };
    view.webview.onDidReceiveMessage((m: { type: string; id?: string }) => void this.onMessage(m));
    const nonce = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
    view.webview.html = renderPage(this.bodyHtml(), nonce, view.webview.cspSource, view.webview.asWebviewUri(vscode.Uri.joinPath(res, "codicon.css")).toString());
    this.deploy.visibility(view.visible);
    view.onDidChangeVisibility(() => {
      this.deploy.visibility(view.visible);
      if (view.visible) void this.refresher.request("focus");
    });
    view.onDidDispose(() => {
      if (this.view === view) {
        this.view = undefined;
        this.deploy.visibility(false);
      }
    });
  }

  private bodyHtml(): string {
    const r = this.last;
    if (!r) return `<div class="muted">Reading status...</div>`;
    const badge = this.deploy.badge;
    return r.ok ? renderBody(r.model, Date.now(), badge) : renderError(r.error, this.loader?.preferences, badge);
  }

  private renderView() {
    void this.view?.webview.postMessage({ type: "render", html: this.bodyHtml() });
  }

  private async onMessage(m: { type: string; id?: string }) {
    switch (m.type) {
      case "chat":
        return void this.sendToChat(m.id ?? "");
      case "chip":
      case "menu":
        return this.showPopup(m.type === "menu" ? "menu" : (m.id ?? ""));
    }
  }

  /** Chips open a native pick list: details and secondary actions stay out of the bar. */
  private async showPopup(chip: string) {
    if (chip === "deploy") return void vscode.commands.executeCommand("dpek.deploy");
    if (chip === "preferences") return void vscode.commands.executeCommand("dpek.preferences");
    if (chip === "refresh") return void this.refresh();
    if (chip === "reposet") return void vscode.commands.executeCommand("dpek.reposet.open");
    if (chip === "installHelp") return void vscode.commands.executeCommand("dpek.installHelp");
    const model = this.model();
    if (!model) {
      const err = this.errorOf();
      return void vscode.window.showInformationMessage(err?.message ?? "No status yet.");
    }
    const popup = popupFor(chip, model);
    const items = popup.items.map((i) => (i.separator ? { label: "", kind: vscode.QuickPickItemKind.Separator } : { label: i.label, description: i.description, detail: i.detail, run: i.run }));
    const pick = (await vscode.window.showQuickPick(items as (vscode.QuickPickItem & { run?: (typeof popup.items)[number]["run"] })[], { title: popup.title, placeHolder: "Pick an action, or Esc" })) as { run?: (typeof popup.items)[number]["run"] } | undefined;
    if (!pick?.run) return;
    if (pick.run.kind === "chat") await this.sendToChat(pick.run.id);
    else if (pick.run.kind === "command") await vscode.commands.executeCommand(pick.run.id);
  }

  runnerNow(): Runner {
    return this.runner;
  }

  cwdNow(): string | undefined {
    return this.cwd;
  }

  model(): BarModel | undefined {
    return this.last?.ok ? this.last.model : undefined;
  }

  errorOf(): BarError | undefined {
    return this.last && !this.last.ok ? this.last.error : undefined;
  }

  logLine(line: string) {
    this.log.appendLine(`${new Date().toISOString()} ${line}`);
  }

  showLog() {
    this.log.show(true);
  }

  // ---- chat ------------------------------------------------------------------------------------

  /** Puts the action's text in the chat input. Never presses Enter; the user reads and sends it. */
  async sendToChat(actionId: string): Promise<void> {
    const action = actionById(actionId);
    if (!action) return;
    await this.sendText(action.text);
  }

  /** Puts any text in the chat input (an action, or a question about a selection). */
  async sendText(text: string, privateDraft = false): Promise<void> {
    const action = { text };
    const setting = cfg().get<ChatSetting>("chatTarget", "auto");
    const term = vscode.window.terminals.find((t) => isOpencodeTerminalName(t.name));
    const target: ChatTarget = pickTarget(setting, !!term);
    if (!privateDraft) this.log.appendLine(`${new Date().toISOString()} chat ${target}: ${action.text}`);
    if (target === "opencode") {
      const t = term ?? (await this.openOpencodeTerminal());
      if (!t) return void vscode.window.showInformationMessage("Could not start opencode. Install it, or set dpek.chatTarget to copilot.");
      t.show(false);
      t.sendText(action.text, false);
      return;
    }
    const name = String(cfg().get("chatAgentName", "dpek"));
    const installed = copilotAgentInstalled(name, this.cwd);
    const args = chatOpenArgs(action.text, { agentName: name, agentInstalled: installed, agentMode: !!cfg().get("chatAgentMode", true) });
    if (!privateDraft) this.log.appendLine(`${new Date().toISOString()} chat.open ${JSON.stringify(args)}`);
    try {
      await vscode.commands.executeCommand("workbench.action.chat.open", args);
    } catch {
      try {
        await vscode.commands.executeCommand("workbench.action.chat.open", { query: action.text, isPartialQuery: true });
      } catch (e) {
        // no chat in this VS Code (Copilot Chat missing or turned off): a click must not do nothing
        if (!privateDraft) this.log.appendLine(`${new Date().toISOString()} chat.open failed: ${(e as Error).message}`);
        const copy = "Copy text";
        const pick = await vscode.window.showInformationMessage("Could not open the chat (is Copilot Chat installed?). Copy the text, or set dpek.chatTarget to opencode.", copy);
        if (pick === copy) await vscode.env.clipboard.writeText(action.text);
        return;
      }
    }
    if (!installed) void this.offerAgentInstall(name);
  }

  /** Run End to End: the slash command goes to opencode (never Copilot) and is sent with Enter; the user chose Start. */
  async sendToOpencode(text: string, submit = true, fresh = false): Promise<boolean> {
    // fresh (a start after a stopped or ended run): the old opencode tab closes and a new one opens, so the run gets a new
    // session; typing /new into the old tab was not enough, the command after it got lost while the TUI switched
    if (fresh && submit) for (const t of vscode.window.terminals.filter((x) => isOpencodeTerminalName(x.name))) t.dispose();
    // a key without Enter (Stop sends Escape) never starts opencode
    const open = fresh && submit ? undefined : vscode.window.terminals.find((t) => isOpencodeTerminalName(t.name));
    const term = open ?? (submit ? await this.openOpencodeTerminal() : undefined);
    this.log.appendLine(`${new Date().toISOString()} opencode: ${submit ? text : "(key)"}`);
    if (!term) {
      // a key (Stop) when this window has no opencode tab: the agent runs elsewhere (the set's window); the caller says so
      if (submit) void vscode.window.showInformationMessage("Could not start opencode. Install it to run agent actions on a story.");
      return false;
    }
    term.show(false);
    term.sendText(text, submit);
    return true;
  }

  /** Once per machine: the dpek agent is not installed, so the chat opened with the default agent. */
  private async offerAgentInstall(name: string) {
    if (this.ctx.globalState.get("dpek.agentOfferShown")) return;
    await this.ctx.globalState.update("dpek.agentOfferShown", true);
    const copy = "Copy install command";
    const pick = await vscode.window.showInformationMessage(`The "${name}" chat agent is not installed, so the default agent was used. Install it with: dpek skills install`, copy);
    if (pick === copy) await vscode.env.clipboard.writeText("dpek skills install");
  }

  /** The opencode VS Code extension's command when it is installed, else a terminal named opencode that starts opencode with the dpek agent. */
  private async openOpencodeTerminal(): Promise<vscode.Terminal | undefined> {
    const cmds = await vscode.commands.getCommands(true);
    const open = ["opencode.openTerminal", "opencode.openNewTerminal"].find((c) => cmds.includes(c));
    if (open) {
      await vscode.commands.executeCommand(open);
      for (let i = 0; i < 10; i++) {
        const t = vscode.window.terminals.find((x) => isOpencodeTerminalName(x.name));
        if (t) return t;
        await new Promise((r) => setTimeout(r, 300));
      }
      return vscode.window.activeTerminal;
    }
    // without opencode the shell would get the slash command after 12 s: no terminal, the caller says to install it
    if (!(await opencodeInstalled())) return undefined;
    const name = String(cfg().get("chatAgentName", "dpek"));
    const cwd = opencodeFolder(this.cwd);
    const t = vscode.window.createTerminal({ name: "opencode", cwd });
    t.show(false);
    // YOLO in a story set (its .dpek-yolo.json): --auto approves what is not denied; the deny list of the set's opencode.json and the agent stays
    const auto = cwd && existsSync(join(cwd, ".dpek-yolo.json")) ? " --auto" : "";
    // the folder as an argument: `dpek chats close-idle` knows from the command line which folder's chat this program shows
    t.sendText(`${name && (await opencodeTakesAgentFlag()) ? `opencode --agent ${name}` : "opencode"}${auto}${cwd ? ` "${cwd}"` : ""}`, true);
    // give the TUI time to start before the text goes to its prompt
    await new Promise((r) => setTimeout(r, 12000));
    return t;
  }

  dispose() {
    clearTrackedTimeout(this.gitDebounce);
    clearTrackedTimeout(this.folderDebounce);
    clearTrackedTimeout(this.runningTimer);
    this.gitWatcher?.dispose();
    this.gitWatcherStats?.dispose();
    this.watchJournal(undefined);
    this.items.forEach((i) => i.dispose());
    this.reposetItem?.dispose();
    this.log.dispose();
    this.subs.forEach((s) => s.dispose());
  }
}

/** `<git common dir>/dpek/journal.md`, where the CLI writes: a linked worktree names its common folder in `commondir`. */
async function journalFileOf(gitDir: string): Promise<string> {
  const common = await fs.readFile(join(gitDir, "commondir"), "utf8").then((c) => resolve(gitDir, c.trim()), () => gitDir);
  return join(common, "dpek", "journal.md");
}

/** The checked-out branch from .git/HEAD of a checkout or linked worktree; undefined when detached or unreadable. */
export async function readHeadBranch(dir: string): Promise<string | undefined> {
  try {
    let gitdir = join(dir, ".git");
    if (!(await fs.stat(gitdir)).isDirectory()) gitdir = resolve(dir, /^gitdir:\s*(.+)$/m.exec(await fs.readFile(gitdir, "utf8"))?.[1].trim() ?? "");
    return /^ref: refs\/heads\/(.+)$/m.exec(await fs.readFile(join(gitdir, "HEAD"), "utf8"))?.[1].trim();
  } catch {
    return undefined;
  }
}

const toneColor =(t: Tone): vscode.ThemeColor | undefined => (t === "ok" ? new vscode.ThemeColor("charts.green") : t === "run" ? new vscode.ThemeColor("charts.blue") : undefined);

export function activate(ctx: vscode.ExtensionContext) {
  // first, so every command, notification and process after this is measured
  let bar: Bar | undefined;
  const act = startPerf(ctx, () => bar?.cwdNow());
  act.phase("bar (settings, panel, status bar listeners)");
  bar = new Bar(ctx);
  bar.onPublish = (ok) => act.firstRefresh(ok);
  act.phase("commands");
  const barApi = activateRest(ctx, bar, act.phase);
  act.done();
  // the buttons in the title bar (another extension) read the state and call the dpek.bar.* commands
  return { bar: barApi };
}

function activateRest(ctx: vscode.ExtensionContext, bar: Bar, phase: (name: string) => void): BarApi {
  ctx.subscriptions.push(
    bar,
    vscode.commands.registerCommand("dpek.pipeline.advise", (uri?: vscode.Uri) => advisePipeline(bar.runnerNow(), uri)),
    vscode.commands.registerCommand("dpek.preferences", async () => {
      try {
        // One fresh read on demand. The button itself comes from the regular, cached bar response.
        const p = await readJson<Preferences>(bar.runnerNow(), ["prefs", "profile"], bar.cwdNow() ?? homedir());
        const { title, items } = preferenceMenu(p);
        const row = await vscode.window.showQuickPick(items, { title, placeHolder: "Kies een voorkeur of wijzig de leermodus", matchOnDescription: true });
        if (!row) return;
        const choice = row.next ? await vscode.window.showQuickPick(row.next, { title: [row.label.replace(/^\$\([\w-]+\) /, ""), row.description].filter(Boolean).join(" · "), placeHolder: "Je keuze komt in de chat. Je verstuurt die zelf." }) : row;
        if (choice?.prompt) await bar.sendText(choice.prompt);
      } catch (e) {
        void vscode.window.showErrorMessage("Voorkeuren openen mislukt. " + (e as Error).message);
      }
    }),
    vscode.commands.registerCommand("dpek.refresh", () => bar.refresh()),
    vscode.commands.registerCommand("dpek.showBar", () => vscode.commands.executeCommand("dpek.bar.focus")),
    vscode.commands.registerCommand("dpek.openLog", () => bar.showLog()),
    vscode.commands.registerCommand("dpek.sendToChat", (id?: string) => (id ? bar.sendToChat(id) : vscode.commands.executeCommand("dpek.actions"))),
    vscode.commands.registerCommand("dpek.openPr", async () => {
      const url = bar.model()?.pr?.url;
      if (url) await vscode.env.openExternal(vscode.Uri.parse(url));
    }),
    vscode.commands.registerCommand("dpek.actions", async () => {
      const m = bar.model();
      if (!m) return void vscode.commands.executeCommand("dpek.showBar");
      const pick = await vscode.window.showQuickPick(
        actionsFor(m).map((a) => ({ label: `$(${a.icon}) ${a.label}`, description: a.text.length > 40 ? "" : a.text, id: a.id })),
        { placeHolder: "Puts the command in your chat; you press Enter" },
      );
      if (pick) await bar.sendToChat(pick.id);
    }),
    vscode.commands.registerCommand("dpek.installHelp", async () => {
      const copy = "Copy command";
      const choice = await vscode.window.showInformationMessage(`Install or update the dpek CLI with: ${INSTALL_COMMAND}`, copy);
      if (choice === copy) await vscode.env.clipboard.writeText(INSTALL_COMMAND);
    }),
  );
  for (const a of ACTIONS) ctx.subscriptions.push(vscode.commands.registerCommand(`dpek.chat.${a.id}`, () => bar.sendToChat(a.id)));
  const selection = (verb: string) => async () => {
    const ed = vscode.window.activeTextEditor;
    if (!ed || ed.selection.isEmpty) return;
    const rel = vscode.workspace.asRelativePath(ed.document.uri);
    const text = `${verb} in ${rel} lines ${ed.selection.start.line + 1}-${ed.selection.end.line + 1}: `;
    await bar.sendText(text);
  };
  ctx.subscriptions.push(vscode.commands.registerCommand("dpek.editor.ask", selection("Question about the code")), vscode.commands.registerCommand("dpek.editor.suggestFix", selection("Suggest a fix for the code")));
  phase("learn view");
  const learn = new LearnController(ctx, () => bar.runnerNow(), () => bar.cwdNow(), (l) => bar.logLine(l));
  learn.register(ctx);
  phase("branch menu");
  registerAttention(ctx,bar);
  registerGitCommands(ctx, (l) => bar.logLine(l), (id) => bar.sendToChat(id));
  phase("repos on branch");
  const reposet = new RepoSetController(ctx, { cwd: () => bar.cwdNow(), log: (l) => bar.logLine(l), refresh: () => (refreshSets(), void bar.refresh()) });
  reposet.register();
  phase("my stories");
  const recents = new RecentStore(ctx.globalState);
  // "My Stories" read lazily: only when a picker of New / Open Worktree Set is shown
  let stories: ReturnType<typeof registerStories> | undefined;
  const myStories = async () => (stories ? (await stories.view.stories(true)).map((s) => ({ id: s.id, title: s.title, repos: new Set(s.branches.map((b) => b.repo)).size })) : []);
  registerRecents(ctx, recents, reposet, (l) => bar.logLine(l), myStories);
  stories = registerStories(ctx, { cwd: () => bar.cwdNow(), log: (l) => bar.logLine(l), opened: (s) => rememberStory(recents, s) });
  phase("worktree sets view");
  let cleanupCtl: CleanupController | undefined;
  const refreshSets = registerWorktreeCommands(ctx, (l) => bar.logLine(l), (id) => bar.sendToChat(id), () => reposet.groups(), () => cleanupCtl?.show() ?? Promise.resolve(false));
  cleanupCtl = new CleanupController(ctx, () => bar.cwdNow(), () => refreshSets());
  cleanupCtl.register();
  phase("robot");
  new RobotController(ctx, () => bar.cwdNow()).register();
  phase("performance advisor");
  new AdvisorController(ctx, () => bar.cwdNow(), (l) => bar.logLine(l)).register();
  phase("status bar");
  bar.start();
  // the groups come from the CLI: ask again once the first status read is behind us
  trackedTimeout("worktreeSets.firstRefresh", () => refreshSets(), 4000);
  phase("bar commands");
  const handle = registerBar(ctx, { log: (l) => bar.logLine(l), extraPlaces: () => recents.get().sets.map((s) => s.id), toChat: (t) => bar.sendText(t), toOpencode: (t, submit, fresh) => bar.sendToOpencode(t, submit, fresh) });
  // a window that opened for a story's set with a pending agent action starts it (one small file read, a few seconds after start)
  trackedTimeout("e2e.pending", () => void runPending((t) => bar.sendToOpencode(t), (l) => bar.logLine(l)), 3000);
  // a window with one repository: the review comments follow the pull request the status bar read (no read while it has no open thread)
  bar.onModel = (m) => handle.comments.single(bar.cwdNow(), m.pr && m.pr.status === "active" && m.openThreads > 0 ? m.pr.id : undefined, m.pr?.url);
  return handle.api;
}

export function deactivate(): Promise<void> {
  return stopPerf();
}
