import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The background check of the Performance Advisor (the real AdvisorController on a small fake of the vscode API): it
 * measures with `dpek doctor --perf` (a dozen process starts, one PowerShell call), so it runs once a day for all windows
 * together, only in a window that has the focus, and a failure in the background is no popup.
 */
const h = vi.hoisted(() => ({
  cli: [] as string[][],
  fail: false,
  focused: true,
  state: new Map<string, unknown>(),
  popups: [] as string[],
}));

vi.mock("../src/cli", () => ({
  makeRunner: () => async (args: string[]) => {
    h.cli.push(args);
    if (h.fail) throw new Error("dpek: unknown option --perf");
    return JSON.stringify({ findings: [], applied: [] });
  },
  readJson: async (run: (a: string[], cwd: string) => Promise<string>, args: string[], cwd: string) => JSON.parse(await run([...args, "--json"], cwd)),
}));

vi.mock("vscode", () => {
  const popup = async (m: string) => void h.popups.push(m);
  return {
    window: {
      get state() {
        return { focused: h.focused };
      },
      showInformationMessage: popup,
      showWarningMessage: popup,
      showErrorMessage: popup,
    },
    commands: { registerCommand: () => ({ dispose: () => undefined }) },
    workspace: {
      workspaceFolders: [{ name: "a", uri: { fsPath: "C:/no/such/folder" } }],
      getConfiguration: () => ({ get: (_k: string, d: unknown) => d }),
    },
  };
});

import { AdvisorController } from "../src/advisorUi";

describe("the Performance Advisor's background check", () => {
  const ctx = () => ({
    subscriptions: [] as { dispose(): void }[],
    globalState: { get: (k: string) => h.state.get(k), update: async (k: string, v: unknown) => void h.state.set(k, v) },
  });
  const window = () => {
    const c = ctx();
    const a = new AdvisorController(c as never, () => "C:/no/such/folder");
    a.register();
    return { a, c };
  };
  const measured = () => h.cli.filter((a) => a[0] === "doctor").length;

  beforeEach(() => {
    vi.useFakeTimers({ now: Date.parse("2026-12-01T09:00:00Z"), toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    Object.assign(h, { cli: [], fail: false, focused: true, state: new Map(), popups: [] });
  });
  afterEach(() => vi.useRealTimers());

  it("measures once a day for all windows: a second window or a restart that day starts no process", async () => {
    const one = window();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(measured()).toBe(1);
    const two = window();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    one.a.dispose();
    two.a.dispose();
    const restart = window();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(measured()).toBe(1);
    restart.a.dispose();
  });

  it("a window that stays open measures again the next day, not every other day; without the focus then, at the next hour with it", async () => {
    const w = window();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(measured()).toBe(1);
    await vi.advanceTimersByTimeAsync(24 * 3_600_000);
    expect(measured()).toBe(1);
    h.focused = false;
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(measured()).toBe(1);
    h.focused = true;
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(measured()).toBe(2);
    w.a.dispose();
  });

  it("measures nothing in a window without the focus", async () => {
    h.focused = false;
    const w = window();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(h.cli).toEqual([]);
    w.a.dispose();
  });

  it("a failed check in the background shows no popup; the command still measures every time", async () => {
    h.fail = true;
    const w = window();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(measured()).toBe(1);
    expect(h.popups).toEqual([]);
    h.fail = false;
    await w.a.findings();
    await w.a.findings();
    expect(measured()).toBe(3);
    w.a.dispose();
  });
});
