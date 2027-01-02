import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Where an action's text goes when its chat is not there: the real Bar on a small fake of the vscode API, with a PATH
 * without opencode and a VS Code without Copilot Chat.
 */
const h = vi.hoisted(() => ({
  terminals: [] as { name: string; sent: string[]; show?: () => void; sendText?: (text: string, enter: boolean) => void }[],
  infos: [] as string[],
  answer: undefined as string | undefined,
  clipboard: "",
  chatTarget: "auto",
  chatOpen: 0,
  chatArgs: [] as unknown[],
  output: [] as string[],
}));

vi.mock("vscode", () => {
  const none = () => ({ dispose: () => undefined });
  return {
    EventEmitter: class {
      event = none;
      fire() {}
      dispose() {}
    },
    Uri: { file: (p: string) => ({ fsPath: p, scheme: "file" }), joinPath: (u: { fsPath: string }, ...p: string[]) => ({ fsPath: [u.fsPath, ...p].join("/") }) },
    RelativePattern: class {},
    StatusBarAlignment: { Left: 1, Right: 2 },
    ThemeColor: class {},
    MarkdownString: class {},
    window: {
      createOutputChannel: () => ({ appendLine: (line: string) => h.output.push(line), dispose: () => undefined }),
      createStatusBarItem: () => ({ show: () => undefined, hide: () => undefined, dispose: () => undefined }),
      registerWebviewViewProvider: none,
      onDidChangeWindowState: none,
      onDidChangeActiveTextEditor: none,
      activeTextEditor: undefined,
      state: { focused: true },
      get terminals() {
        return h.terminals;
      },
      createTerminal: (o: { name: string }) => {
        const t = { name: o.name, sent: [] as string[], show: () => undefined, sendText: (s: string) => void t.sent.push(s), dispose: () => undefined };
        h.terminals.push(t);
        return t;
      },
      showInformationMessage: async (m: string) => (h.infos.push(m), h.answer),
    },
    commands: {
      registerCommand: none,
      getCommands: async () => [],
      executeCommand: async (id: string, arg?: unknown) => {
        if (id === "workbench.action.chat.open") {
          h.chatOpen++;
          h.chatArgs.push(arg);
          throw new Error("command 'workbench.action.chat.open' not found");
        }
      },
    },
    extensions: { getExtension: () => undefined },
    workspace: {
      workspaceFolders: [],
      workspaceFile: undefined,
      getConfiguration: () => ({ get: (k: string, d: unknown) => (k === "chatTarget" ? h.chatTarget : d), update: async () => undefined }),
      getWorkspaceFolder: () => undefined,
      onDidChangeWorkspaceFolders: none,
      onDidChangeConfiguration: none,
      createFileSystemWatcher: () => ({ onDidChange: none, onDidCreate: none, onDidDelete: none, dispose: () => undefined }),
    },
    env: { clipboard: { writeText: async (t: string) => void (h.clipboard = t) } },
  };
});

import { opencodeInstalled } from "../src/bar/changeUi";
import { Bar } from "../src/extension";

describe("an action whose chat is not there", () => {
  let bar: InstanceType<typeof Bar>;
  let empty: string;
  const path = process.env.PATH;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    Object.assign(h, { terminals: [], infos: [], answer: undefined, clipboard: "", chatTarget: "auto", chatOpen: 0, chatArgs: [], output: [] });
    // a PATH with one empty folder: no opencode on it
    empty = mkdtempSync(join(tmpdir(), "dpek-no-opencode-"));
    process.env.PATH = empty;
    bar = new Bar({ subscriptions: [], globalState: { get: () => undefined, update: async () => undefined }, extensionUri: { fsPath: "" } } as never);
  });
  afterEach(() => {
    bar.dispose();
    process.env.PATH = path;
    vi.useRealTimers();
    rmSync(empty, { recursive: true, force: true });
  });

  it("Run End to End without opencode: no terminal, nothing typed into a shell, and it says so", async () => {
    const sent = bar.sendToOpencode("/dpek-story 4711", true);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await sent).toBe(false);
    expect(h.terminals).toEqual([]);
    expect(h.infos).toEqual(["Could not start opencode. Install it to run agent actions on a story."]);
  });

  it("chatTarget opencode without opencode: the same message, no terminal", async () => {
    h.chatTarget = "opencode";
    const sent = bar.sendText("/dpek-pr");
    await vi.advanceTimersByTimeAsync(15_000);
    await sent;
    expect(h.terminals).toEqual([]);
    expect(h.infos).toEqual(["Could not start opencode. Install it, or set dpek.chatTarget to copilot."]);
  });

  it("no chat in VS Code (Copilot Chat missing): one line with Copy text instead of nothing", async () => {
    h.answer = "Copy text";
    await bar.sendText("/dpek-pr");
    expect(h.chatOpen).toBe(2);
    expect(h.infos[0]).toContain("dpek.chatTarget");
    expect(h.clipboard).toBe("/dpek-pr");
  });

  it.each([
    ["auto", false, "copilot"], ["auto", true, "opencode"], ["copilot", true, "copilot"], ["opencode", true, "opencode"],
  ] as const)("keeps a private diagnostic draft out of logs with chatTarget %s and terminal %s", async (setting, terminal, expected) => {
    const sendText = vi.fn();
    h.chatTarget = setting;
    if (terminal) h.terminals.push({ name: "OpenCode", sent: [], show() {}, sendText });
    const text = "Investigate the type on line 2. Suggest a change.";
    await bar.sendText(text, true);
    if (expected === "copilot") {
      expect(h.chatArgs[0]).toMatchObject({ query: text, isPartialQuery: true });
      expect(sendText).not.toHaveBeenCalled();
    } else {
      expect(sendText).toHaveBeenCalledWith(text, false);
      expect(h.chatOpen).toBe(0);
    }
    expect(h.output.join("\n")).not.toContain(text);
  });

  // last: a yes is kept for the window (the module)
  it("finds opencode on PATH as npm installs it on Windows (a .cmd in a folder with spaces) and elsewhere", async () => {
    const dir = join(empty, "Program Files", "nodejs");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "opencode.cmd"), "@echo off\r\n");
    expect(await opencodeInstalled({ PATH: `C:\\nowhere;"${dir}"`, PATHEXT: ".COM;.EXE;.BAT;.CMD" }, "win32")).toBe(true);
    // A drive letter would split a synthetic POSIX PATH in the middle.
    const relative = mkdtempSync("dpek-posix-path-");
    try {
      writeFileSync(join(relative, "opencode"), "#!/bin/sh\n");
      expect(await opencodeInstalled({ PATH: `/nowhere:${relative}` }, "linux")).toBe(true);
    } finally { rmSync(relative, { recursive: true, force: true }); }
  });
});
