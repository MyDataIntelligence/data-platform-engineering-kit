import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The real Bar on a small fake of the vscode API, in a window with one repository, while you work in it: the agent runs dpek
 * commands (their lines in the repository's journal) and a pipeline of the branch runs. `dpek` is not run: every call of
 * the runner is counted as one process start.
 */
const h = vi.hoisted(() => ({
  dpek: [] as string[],
  folders: [] as string[],
  focused: true,
  onFocus: [] as ((s: { focused: boolean }) => void)[],
  watchers: [] as { base: string; glob: string; fire: (() => void)[] }[],
  checks: "none",
  /** how long one `dpek bar` takes (the slow VM: 10-30 s) */
  readMs: 0,
  /** when each `dpek bar` started */
  readAt: [] as number[],
  /** what a `dpek bar` writes to the journal while it runs (the parts of an older CLI) */
  during: undefined as (() => void) | undefined,
}));

vi.mock("../src/cli", async (orig) => {
  const m = await orig<typeof import("../src/cli")>();
  return {
    ...m,
    makeRunner: () => async (args: string[], cwd: string) => {
      h.dpek.push(args.join(" "));
      if (args[0] === "bar") {
        h.readAt.push(Date.now());
        if (h.readMs) await new Promise((r) => setTimeout(r, h.readMs / 2));
        h.during?.();
        if (h.readMs) await new Promise((r) => setTimeout(r, h.readMs / 2));
      }
      if (args[0] === "bar" && !existsSync(join(cwd, ".git", "HEAD"))) return JSON.stringify({ status: { error: "not a git repository" } });
      return args[0] === "--version" ? "99.0.0" : args[0] === "bar" ? JSON.stringify({ status: { repo: "a", branch: "feature/5-a", signedIn: true, pr: null, checks: h.checks }, checks: null, fabric: null, watching: false, events: [] }) : "{}";
    },
  };
});

vi.mock("vscode", () => {
  const none = () => ({ dispose: () => undefined });
  class EventEmitter {
    event = none;
    fire() {}
    dispose() {}
  }
  return {
    EventEmitter,
    Uri: { file: (p: string) => ({ fsPath: p, scheme: "file" }), joinPath: (u: { fsPath: string }, ...p: string[]) => ({ fsPath: [u.fsPath, ...p].join("/") }) },
    RelativePattern: class {
      constructor(
        public base: { fsPath: string },
        public pattern: string,
      ) {}
    },
    StatusBarAlignment: { Left: 1, Right: 2 },
    ThemeColor: class {},
    MarkdownString: class {},
    window: {
      createOutputChannel: () => ({ appendLine: () => undefined, dispose: () => undefined }),
      createStatusBarItem: () => ({ show: () => undefined, hide: () => undefined, dispose: () => undefined }),
      registerWebviewViewProvider: none,
      onDidChangeWindowState: (f: (s: { focused: boolean }) => void) => (h.onFocus.push(f), none()),
      onDidChangeActiveTextEditor: none,
      activeTextEditor: undefined,
      get state() {
        return { focused: h.focused };
      },
    },
    commands: { registerCommand: none, executeCommand: async () => undefined },
    extensions: { getExtension: () => undefined },
    workspace: {
      get workspaceFolders() {
        return h.folders.map((f) => ({ uri: { fsPath: f, scheme: "file" } }));
      },
      workspaceFile: undefined,
      getConfiguration: () => ({ get: (_k: string, d: unknown) => d, update: async () => undefined }),
      getWorkspaceFolder: () => undefined,
      onDidChangeWorkspaceFolders: none,
      onDidChangeConfiguration: none,
      createFileSystemWatcher: (p: { base: { fsPath: string }; pattern: string }) => {
        const w = { base: p.base.fsPath, glob: p.pattern, fire: [] as (() => void)[] };
        h.watchers.push(w);
        const on = (f: () => void) => (w.fire.push(f), none());
        return { onDidChange: on, onDidCreate: on, onDidDelete: none, dispose: () => void h.watchers.splice(h.watchers.indexOf(w), 1) };
      },
    },
    env: { clipboard: { writeText: async () => undefined } },
  };
});

import { Bar } from "../src/extension";

const realTimeout = setTimeout;

describe("the status bar while you work in its repository", () => {
  let root: string;
  let bar: InstanceType<typeof Bar>;
  const reads = () => h.dpek.filter((c) => c.startsWith("bar")).length;
  /** Fake time, then a moment of real time for the file reads it started (the journal, .git/HEAD). */
  const rest = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
    for (let i = 0; i < 3; i++) {
      await new Promise((r) => realTimeout(r, 20));
      await vi.advanceTimersByTimeAsync(0);
    }
  };
  /** Minute by minute: each look at the journal (a real file read) gets its moment, so a chain of reads would show. */
  const minutes = async (n: number) => {
    for (let i = 0; i < n; i++) await rest(60_000);
  };
  /**
   * What a dpek command leaves (`dpek pr create` by default): one more line in `<git common dir>/dpek/journal.md`,
   * and the watcher's event.
   */
  const command = (line = "dpek pr create --draft", branch = "feature/5-a") => {
    const w = h.watchers.find((x) => x.glob === "journal.md");
    expect(w?.base).toBe(join(root, ".git", "dpek"));
    mkdirSync(w!.base, { recursive: true });
    appendFileSync(join(w!.base, "journal.md"), `- 2026-12-01T09:00:00Z | ${branch} | ${line} | ok | done | next: dpek status\n`);
    w!.fire.forEach((f) => f());
  };
  const focus = (focused: boolean) => {
    h.focused = focused;
    h.onFocus.forEach((f) => f({ focused }));
  };

  beforeEach(async () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-01T09:00:00Z"), toFake: ["setTimeout", "clearTimeout", "Date"] });
    root = mkdtempSync(join(tmpdir(), "dpek-bar-working-"));
    mkdirSync(join(root, ".git"), { recursive: true });
    writeFileSync(join(root, ".git", "HEAD"), "ref: refs/heads/feature/5-a\n");
    Object.assign(h, { dpek: [], folders: [root], focused: true, onFocus: [], watchers: [], checks: "none", readMs: 0, readAt: [], during: undefined });
    bar = new Bar({ subscriptions: [], globalState: { get: () => undefined, update: async () => undefined }, extensionUri: { fsPath: "" } } as never);
    bar.start();
    await rest(6000);
  });
  afterEach(() => {
    bar.dispose();
    vi.useRealTimers();
    rmSync(root, { recursive: true, force: true });
  });

  it("a window that opens without the focus (restored in the background) reads nothing until it gets the focus", async () => {
    bar.dispose();
    Object.assign(h, { dpek: [], focused: false, onFocus: [], watchers: [] });
    bar = new Bar({ subscriptions: [], globalState: { get: () => undefined, update: async () => undefined }, extensionUri: { fsPath: "" } } as never);
    bar.start();
    await rest(60_000);
    expect(h.dpek).toEqual([]);
    focus(true);
    await rest(100);
    expect(reads()).toBe(1);
  });

  it("a folder that becomes a repository (git init) is read at once, and its journal is watched from then on", async () => {
    bar.dispose();
    rmSync(join(root, ".git"), { recursive: true, force: true });
    Object.assign(h, { dpek: [], onFocus: [], watchers: [] });
    bar = new Bar({ subscriptions: [], globalState: { get: () => undefined, update: async () => undefined }, extensionUri: { fsPath: "" } } as never);
    bar.start();
    await rest(6000);
    expect(reads()).toBe(1);
    mkdirSync(join(root, ".git"));
    writeFileSync(join(root, ".git", "HEAD"), "ref: refs/heads/main\n");
    h.watchers.find((w) => w.base === root && w.glob === ".git/HEAD")!.fire.forEach((f) => f());
    await rest(2000);
    expect(reads()).toBe(2);
    expect(h.watchers.map((w) => [w.base, w.glob])).toEqual([
      [join(root, ".git"), "HEAD"],
      [join(root, ".git", "dpek"), "journal.md"],
    ]);
  });

  it("reads again once after the agent ran dpek commands, also for a burst of them", async () => {
    expect(reads()).toBe(1);
    await rest(60_000);
    for (let i = 0; i < 3; i++) command();
    await rest(1000);
    command();
    expect(reads()).toBe(1);
    await rest(3500);
    expect(reads()).toBe(2);
    await rest(10 * 60_000);
    expect(reads()).toBe(2);
  });

  it("a command right after a read waits for the interval after that read (60 s by default)", async () => {
    command();
    await rest(4000);
    expect(reads()).toBe(1);
    await rest(50_000);
    expect(reads()).toBe(1);
    await rest(10_000);
    expect(reads()).toBe(2);
  });

  it("without focus a command starts nothing; the focus coming back reads it", async () => {
    await rest(60_000);
    focus(false);
    command();
    await rest(2 * 60_000);
    expect(reads()).toBe(1);
    // back within 5 minutes of the last read: a focus alone would read nothing
    focus(true);
    await rest(100);
    expect(reads()).toBe(2);
  });

  it("while a pipeline runs it reads again after 1, 2 and 4 minutes, and stops once it is done", async () => {
    h.checks = "running";
    await bar.refresh();
    expect(reads()).toBe(2);
    await rest(61_000);
    expect(reads()).toBe(3);
    await rest(121_000);
    expect(reads()).toBe(4);
    h.checks = "red";
    await rest(241_000);
    expect(reads()).toBe(5);
    await rest(30 * 60_000);
    expect(reads()).toBe(5);
  });

  it("its own reads do not wake it: the lines of the bar's parts and of the Stories view (older CLIs wrote them) start no read", async () => {
    h.readMs = 2000;
    await rest(10 * 60_000);
    // an older CLI journals `fabric failures` and `fabric logs` of `dpek bar --fabric` while the bar reads
    h.during = () => {
      command("dpek fabric failures --json");
      command("dpek fabric logs --workspace W --since 24h --top 8 --json");
    };
    void bar.refresh();
    await rest(5000);
    expect(reads()).toBe(2);
    command("dpek story branches --json");
    await minutes(30);
    expect(reads()).toBe(2);
    // the agent's pull request in another worktree of the clone (another branch) is not this bar's either
    command("dpek pr create --draft", "feature/6-b");
    await minutes(5);
    expect(reads()).toBe(2);
    command("dpek pr create --draft");
    await rest(4000);
    expect(reads()).toBe(3);
    await minutes(30);
    expect(reads()).toBe(3);
  });

  it("a command written during a slow read reads once more after that read's back-off, never right after it", async () => {
    h.readMs = 20_000;
    await rest(10 * 60_000);
    h.during = () => {
      h.during = undefined;
      command();
    };
    void bar.refresh();
    // the line at 10 s, its look 3 s later while the read still runs
    await rest(14_000);
    await rest(11_000);
    expect(reads()).toBe(2);
    // a read of 20 s: an automatic one waits 10x as long after it
    await rest(190_000);
    expect(reads()).toBe(2);
    await rest(10_000);
    expect(reads()).toBe(3);
    await minutes(30);
    expect(reads()).toBe(3);
  });

  it("while a pipeline runs on the slow VM (reads of 20 s), the reads go on, each after the back-off of the one before", async () => {
    h.checks = "running";
    h.readMs = 20_000;
    await rest(10 * 60_000);
    h.readAt = [];
    void bar.refresh();
    await rest(30 * 60_000);
    expect(h.readAt.length).toBeGreaterThanOrEqual(6);
    // 10x the 20 s of a read, after its end
    for (const [i, at] of h.readAt.slice(1).entries()) expect(at - h.readAt[i]).toBeGreaterThanOrEqual(220_000);
  });

  it("a running pipeline is not read while the window has no focus, but at once when the focus is back", async () => {
    h.checks = "running";
    await bar.refresh();
    focus(false);
    await rest(2 * 60_000);
    expect(reads()).toBe(2);
    h.checks = "green";
    focus(true);
    await rest(100);
    expect(reads()).toBe(3);
    await rest(30 * 60_000);
    expect(reads()).toBe(3);
  });
});
