import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { addPending, agentConfigText, externalTerminal, helpTakesAgentFlag, opencodeLine, parseChangeStart, PENDING_TTL_MS, progressLines, removeStoppedCopy, startArgs, takePending, verifyArgs, workingCopyTask } from "../src/bar/change";
import { BAR_COMMANDS } from "../src/bar/types";
import { vscodeRipgrep } from "../src/bar/browse";

describe("change with agent in the bar: the argument and the calls", () => {
  it("needs a repository and a prompt; remote and the panel by default", () => {
    expect(parseChangeStart({ repo: "r", prompt: "x" })).toEqual({ problem: "which repository? ({ project, repo })" });
    expect(parseChangeStart({ project: "p", repo: "r" })).toEqual({ problem: "what should change? ({ prompt })" });
    expect(parseChangeStart({ project: "p", repo: "r", prompt: "x", mode: "cloud" })).toEqual({ problem: "mode is remote or workingCopy" });
    expect(parseChangeStart({ project: "p", repo: "r", prompt: "x", where: "tab" })).toEqual({ problem: "where is panel, newWindow or terminal" });
    expect(parseChangeStart({ project: "p", repo: "r", prompt: " Filter actieve klanten ", selection: { path: "/n/load.py", startLine: 16, endLine: 23 }, story: "4711" })).toMatchObject({
      project: "p",
      repo: "r",
      prompt: "Filter actieve klanten",
      mode: "remote",
      where: "panel",
      story: 4711,
      selection: { path: "/n/load.py", startLine: 16, endLine: 23 },
    });
  });

  it("builds dpek browse change start; the prompt goes in a file", () => {
    const a = parseChangeStart({ project: "test-project", repo: "orders-ingest", branch: "main", newBranch: "feature/4711-x", story: 4711, paths: ["/n/load.py"], selection: { path: "/n/load.py", startLine: 16, endLine: 23 }, prompt: "x" }) as never;
    expect(startArgs(a, "C:/t/prompt.txt")).toEqual(["browse", "change", "start", "--project", "test-project", "--repo", "orders-ingest", "--ref", "main", "--branch", "feature/4711-x", "--story", "4711", "--paths", "/n/load.py", "--selection", "/n/load.py:16-23", "--prompt-file", "C:/t/prompt.txt"]);
  });

  it("writes the task of a working copy with the fixed limits", () => {
    const t = workingCopyTask(parseChangeStart({ project: "p", repo: "orders-ingest", prompt: "Filter actieve klanten", paths: ["/n/load.py"] }) as never, "feature/4711-x", "main");
    expect(t).toContain("Filter actieve klanten");
    expect(t).toContain("on the new branch feature/4711-x, made from main");
    expect(t).toContain("Do not push");
    expect(t).toContain("Run the tests");
  });

  it("starts opencode with a prompt that survives pwsh and cmd, in Windows Terminal or a console window", () => {
    expect(opencodeLine('Read "TASK.md"\nnow', "dpek")).toBe(`opencode --agent dpek --prompt "Read 'TASK.md' now"`);
    expect(externalTerminal("C:/w", "go", { hasWt: true, platform: "win32" })).toEqual({ command: "wt.exe", args: ["-d", "C:/w", "cmd", "/k", 'opencode --prompt "go"'] });
    expect(externalTerminal("C:/w", "go", { hasWt: false, platform: "win32" })).toEqual({ command: "cmd.exe", args: ["/c", "start", "opencode", "/D", "C:/w", "cmd", "/k", 'opencode --prompt "go"'] });
    expect(externalTerminal("/w", "go", { hasWt: false, platform: "linux" })).toBeUndefined();
  });

  it("an opencode whose chat has no --agent (2.0 preview) starts without the flag; its folder's opencode.json picks the agent", () => {
    const help = (name: string) => readFileSync(join(__dirname, "fixtures", name), "utf8");
    expect(helpTakesAgentFlag(help("opencode-help-1.19.6.txt"))).toBe(true);
    expect(helpTakesAgentFlag(help("opencode-help-2.0-preview.txt"))).toBe(false);
    const ask = "Read TASK.md and answer the question. Read only: do not change, commit or push anything.";
    expect(opencodeLine(ask, "dpek", true)).toBe(`opencode --agent dpek --prompt "${ask}"`);
    expect(opencodeLine(ask, "dpek", false)).toBe(`opencode --prompt "${ask}"`);
    expect(externalTerminal("C:/Users/test-user/.dpek/asks/a1", "go", { hasWt: true, platform: "win32", agent: "dpek", agentFlag: false })?.args.at(-1)).toBe('opencode --prompt "go"');
    expect(externalTerminal("C:/Users/test-user/.dpek/asks/a1", "go", { hasWt: true, platform: "win32", agent: "dpek" })?.args.at(-1)).toBe('opencode --agent dpek --prompt "go"');
    expect(JSON.parse(agentConfigText("dpek"))).toMatchObject({ default_agent: "dpek" });
  });

  it("a new window takes its own start once; an old one is dropped", () => {
    const env = { DPEK_CONFIG_HOME: mkdtempSync(join(tmpdir(), "dpek-cfg-")) } as NodeJS.ProcessEnv;
    expect(takePending(env, "C:/w/a", 1000)).toBeUndefined();
    addPending(env, { folder: "C:/w/a", line: "opencode --prompt \"a\"", at: 1000 });
    addPending(env, { folder: "C:/w/b", line: "opencode --prompt \"b\"", at: 1000 });
    expect(takePending(env, "c:\\w\\A\\", 2000)?.line).toBe('opencode --prompt "a"');
    expect(takePending(env, "C:/w/a", 2000)).toBeUndefined();
    expect(takePending(env, "C:/w/b", 1000 + PENDING_TTL_MS + 1)).toBeUndefined();
    expect(JSON.parse(readFileSync(join(env.DPEK_CONFIG_HOME!, "changes", "pending-agent.json"), "utf8"))).toEqual([]);
  });

  it("every change command is in the contract", () => {
    for (const id of ["changeStart", "changeState", "changePush", "changeDiscard", "changeStop", "changeVerify", "changeToWorkingCopy", "askStart", "askState", "askAllow", "askApply", "askOpenAsSet", "askDiscard"]) expect((BAR_COMMANDS as Record<string, string>)[id]).toBe(`dpek.bar.${id}`);
  });
});

describe("text in files: VS Code's own ripgrep for the local fallback", () => {
  it("finds rg in node_modules, else in node_modules.asar.unpacked", () => {
    const seen = (want: string) => (p: string) => p.replace(/\\/g, "/") === want;
    expect(vscodeRipgrep("C:/vsc/resources/app", seen("C:/vsc/resources/app/node_modules/@vscode/ripgrep/bin/rg.exe"), "win32")?.replace(/\\/g, "/")).toBe("C:/vsc/resources/app/node_modules/@vscode/ripgrep/bin/rg.exe");
    expect(vscodeRipgrep("/opt/vsc/app", seen("/opt/vsc/app/node_modules.asar.unpacked/@vscode/ripgrep/bin/rg"), "linux")?.replace(/\\/g, "/")).toBe("/opt/vsc/app/node_modules.asar.unpacked/@vscode/ripgrep/bin/rg");
    expect(vscodeRipgrep("/x", () => false, "linux")).toBeUndefined();
  });
});

describe("Run Checks (temporary copy)", () => {
  it("lint by default, tests on request, always with progress", () => {
    expect(verifyArgs({ id: "c1" })).toEqual(["browse", "change", "verify", "--id", "c1", "--progress"]);
    expect(verifyArgs({ id: "c1", tests: true })).toEqual(["browse", "change", "verify", "--id", "c1", "--tests", "--progress"]);
    expect(verifyArgs({ id: "c1", lint: false, tests: true })).toEqual(["browse", "change", "verify", "--id", "c1", "--tests-only", "--progress"]);
    expect(() => verifyArgs({ id: "c1", lint: false })).toThrow(/nothing to check/);
    expect(() => verifyArgs({})).toThrow(/which change/);
  });
  it("reads the progress lines out of stderr and skips the rest", () => {
    const text = ['{"progress":{"id":"c1","step":"clone","n":1,"total":5,"message":"copying"}}', "a warning", '{"progress":{"id":"c1","step":"lint","n":4,'].join("\n");
    expect(progressLines(text)).toEqual([{ id: "c1", step: "clone", n: 1, total: 5, message: "copying" }]);
  });

  it("a stopped Run Checks removes the copy its CLI named, and only a copy in the temp folder", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "dpek-stopped-"));
    try {
      const copy = join(tmp, "dpek-verify-Ab12Cd");
      mkdirSync(join(copy, ".git", "objects"), { recursive: true });
      writeFileSync(join(copy, ".git", "objects", "pack"), "x");
      const line = JSON.stringify({ progress: { id: "c1", step: "clone", n: 1, total: 5, message: "copying", copy } });
      expect(progressLines(line)[0].copy).toBe(copy);
      const elsewhere = join(tmp, "work", "dpek-verify-Xy34Zw");
      const repo = join(tmp, "orders-api");
      for (const d of [elsewhere, repo]) mkdirSync(d, { recursive: true });
      expect(await removeStoppedCopy(elsewhere, tmp)).toBe(false);
      expect(await removeStoppedCopy(repo, tmp)).toBe(false);
      // an older CLI names no copy
      expect(await removeStoppedCopy(undefined, tmp)).toBe(false);
      expect(await removeStoppedCopy(copy, tmp)).toBe(true);
      expect([existsSync(copy), existsSync(elsewhere), existsSync(repo)]).toEqual([false, true, true]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
