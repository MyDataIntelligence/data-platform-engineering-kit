import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The real Bar on a small fake of the vscode API, in a window with two repositories (a worktree set). `dpek` is not run:
 * every call of the runner is counted as one process start.
 */
const h = vi.hoisted(() => ({
  dpek: [] as string[],
  folders: [] as string[],
  editor: undefined as { document: { uri: { fsPath: string; scheme: string } } } | undefined,
  onEditor: [] as ((e: unknown) => void)[],
  onConfig: [] as ((e: { affectsConfiguration: (k: string) => boolean }) => void)[],
  items: [] as { text: string; shown: boolean }[],
  branch: {} as Record<string, string>,
}));

vi.mock("../src/cli", async (orig) => {
  const m = await orig<typeof import("../src/cli")>();
  return {
    ...m,
    makeRunner: () => async (args: string[], cwd: string) => {
      h.dpek.push(`${args.join(" ")} @${cwd.endsWith("b") ? "b" : "a"}`);
      const name = cwd.endsWith("b") ? "b" : "a";
      return args[0] === "--version" ? "99.0.0" : args[0] === "bar" ? JSON.stringify({ status: { repo: name, branch: h.branch[name], signedIn: true, pr: null }, checks: null, fabric: null, watching: false, events: [] }) : "{}";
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
    RelativePattern: class {},
    ProgressLocation: { Notification: 15 },
    ConfigurationTarget: { Global: 1 },
    QuickPickItemKind: { Separator: -1 },
    StatusBarAlignment: { Left: 1, Right: 2 },
    ThemeColor: class {},
    MarkdownString: class {},
    window: {
      createOutputChannel: () => ({ appendLine: () => undefined, dispose: () => undefined }),
      createStatusBarItem: () => {
        const item = { text: "", shown: false, show: () => void (item.shown = true), hide: () => void (item.shown = false), dispose: () => void (item.shown = false) };
        h.items.push(item);
        return item;
      },
      registerWebviewViewProvider: none,
      onDidChangeWindowState: none,
      onDidChangeActiveTextEditor: (f: (e: unknown) => void) => (h.onEditor.push(f), none()),
      get activeTextEditor() {
        return h.editor;
      },
      state: { focused: true },
    },
    commands: { registerCommand: none, executeCommand: async () => undefined },
    extensions: { getExtension: () => undefined },
    workspace: {
      get workspaceFolders() {
        return h.folders.map((f) => ({ uri: { fsPath: f, scheme: "file" } }));
      },
      workspaceFile: undefined,
      getConfiguration: () => ({ get: (_k: string, d: unknown) => d, update: async () => undefined }),
      getWorkspaceFolder: (u: { fsPath: string }) => {
        const f = h.folders.find((x) => u.fsPath.startsWith(x));
        return f ? { uri: { fsPath: f, scheme: "file" } } : undefined;
      },
      onDidChangeWorkspaceFolders: none,
      onDidChangeConfiguration: (f: (e: { affectsConfiguration: (k: string) => boolean }) => void) => (h.onConfig.push(f), none()),
      createFileSystemWatcher: () => ({ onDidChange: none, onDidCreate: none, onDidDelete: none, dispose: () => undefined }),
    },
    env: { clipboard: { writeText: async () => undefined } },
  };
});

import { Bar } from "../src/extension";

const realTimeout = setTimeout;

describe("the status bar in a window with several repositories", () => {
  let root: string;
  let a: string;
  let b: string;
  let bar: InstanceType<typeof Bar>;
  const reads = () => h.dpek.filter((c) => c.startsWith("bar"));
  // the clock is faked, file reads (.git/HEAD) are real: a moment of real time lets them end
  const rest = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
    await new Promise((r) => realTimeout(r, 60));
    await vi.advanceTimersByTimeAsync(0);
  };
  const open = async (file: string | undefined, stay = 3000) => {
    h.editor = file ? { document: { uri: { fsPath: file, scheme: "file" } } } : undefined;
    h.onEditor.forEach((f) => f(h.editor));
    await rest(stay);
  };
  const setting = async (key: string) => {
    h.onConfig.forEach((f) => f({ affectsConfiguration: (k) => k === "dpek" || k === key }));
    await rest(3000);
  };
  const story = () => h.items.filter((i) => i.shown).map((i) => i.text).find((t) => t.includes("feature/5-"));
  /** What `git checkout` leaves: the branch in .git/HEAD, and the branch dpek then answers. */
  const checkout = (dir: string, branch: string) => {
    mkdirSync(join(dir, ".git"), { recursive: true });
    writeFileSync(join(dir, ".git", "HEAD"), `ref: refs/heads/${branch}\n`);
    h.branch[dir === a ? "a" : "b"] = branch;
  };

  beforeEach(async () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-01T09:00:00Z"), toFake: ["setTimeout", "clearTimeout", "Date"] });
    root = mkdtempSync(join(tmpdir(), "dpek-bar-folders-"));
    [a, b] = ["a", "b"].map((n) => join(root, n));
    for (const d of [a, b]) checkout(d, `feature/5-${d === a ? "a" : "b"}`);
    Object.assign(h, { dpek: [], folders: [a, b], editor: undefined, onEditor: [], onConfig: [], items: [] });
    bar = new Bar({ subscriptions: [], globalState: { get: () => undefined, update: async () => undefined }, extensionUri: { fsPath: "" } } as never);
    bar.start();
    await rest(6000);
  });
  afterEach(() => {
    bar.dispose();
    vi.useRealTimers();
    rmSync(root, { recursive: true, force: true });
  });

  it("clicking through files of two repositories reads each repository once, then shows what it has", async () => {
    expect(reads()).toEqual(["bar --json @a"]);
    await open(join(b, "x.sql"));
    expect(reads()).toEqual(["bar --json @a", "bar --json @b"]);
    expect(story()).toContain("feature/5-b");
    for (const file of [join(a, "y.py"), join(b, "x.sql"), undefined, join(b, "x.sql"), join(a, "y.py")]) await open(file);
    expect(reads()).toHaveLength(2);
    // the answer that is kept is shown at once
    expect(story()).toContain("feature/5-a");
    await open(join(b, "x.sql"), 100);
    expect(story()).toContain("feature/5-b");
  });

  it("Settings, an image or a file outside the folders leaves the bar on its repository", async () => {
    await open(undefined);
    await open(join(tmpdir(), "elsewhere.txt"));
    expect(reads()).toEqual(["bar --json @a"]);
    expect(story()).toContain("feature/5-a");
  });

  it("fast clicking reads nothing until the user stays in a repository", async () => {
    for (let i = 0; i < 5; i++) await open(join(i % 2 ? a : b, "f.txt"), 400);
    expect(reads()).toEqual(["bar --json @a"]);
    await rest(2000);
    expect(reads()).toEqual(["bar --json @a", "bar --json @b"]);
  });

  it("an answer older than five minutes is read again when its repository is shown", async () => {
    await open(join(b, "x.sql"));
    await rest(6 * 60_000);
    await open(join(a, "y.py"));
    expect(reads()).toEqual(["bar --json @a", "bar --json @b", "bar --json @a"]);
  });

  it("a checkout in a repository that was not shown is read when the user comes back to it", async () => {
    await open(join(b, "x.sql"));
    checkout(a, "feature/5-a-second");
    await open(join(a, "y.py"));
    expect(reads()).toEqual(["bar --json @a", "bar --json @b", "bar --json @a"]);
    expect(story()).toContain("feature/5-a-second");
  });

  it("a setting the bar does not read from starts nothing; the CLI path and the time limit read again", async () => {
    await setting("dpek.set");
    await setting("dpek.performanceLog.level");
    await setting("dpek.worktrees.baseBranches");
    expect(reads()).toHaveLength(1);
    await setting("dpek.timeoutSeconds");
    expect(reads()).toHaveLength(2);
    await setting("dpek.cliPath");
    expect(reads()).toHaveLength(3);
  });

  it("Refresh is never delayed", async () => {
    await bar.refresh();
    expect(reads()).toHaveLength(2);
  });
});
