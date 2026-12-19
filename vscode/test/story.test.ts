import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { linkBranch, readStoryWorktrees, storyWorktreesFile, updateStoryWorktrees, emptyStoryWorktrees } from "../../cli/src/lib/storyWorktrees";
import { NOT_A_STORY_EXIT } from "../../cli/src/lib/errors";
import { copyFile, sourceFile } from "../../cli/src/lib/teamSource";
import { autoLinkStoryId, branchFacts, itemView, lastReflog, overlay, starQuestion, storyChildren, storyPatternIn, windowSet, type StoryJson } from "../src/storyModel";

const story: StoryJson = {
  id: 7,
  title: "Export bouwen",
  state: "Doing",
  branches: [
    { repo: "developers", branch: "feature/7-export", linked: "both", status: "current", local: true, pushed: true, ahead: 0, dirty: false },
    { repo: "developers", branch: "feature/7-export-v2", linked: "ado", status: "parked", local: true, pushed: false, ahead: 0, dirty: true, worktree: "/wt/7-export/developers--export-v2" },
    { repo: "pipelines", branch: "feature/7-export", linked: "local", status: "current", local: true, pushed: true, ahead: 2, dirty: false, pr: { id: 41, draft: true, status: "active" } },
  ],
};

describe("My Stories: the tree", () => {
  it("story -> repository -> branches, the star first and an old branch dimmed", () => {
    const repos = storyChildren({ kind: "story", story }, [story]);
    expect(repos.map((r) => (r.kind === "repo" ? r.repo : ""))).toEqual(["developers", "pipelines"]);
    const local = { developers: { "feature/7-export-v2": { storyId: 7, branch: "feature/7-export-v2", status: "current" as const, created: "x", label: "second try" }, "feature/7-export": { storyId: 7, branch: "feature/7-export", status: "old" as const, created: "x" } } };
    const s2 = overlay([story], local)[0];
    const rows = storyChildren(storyChildren({ kind: "story", story: s2 }, [s2])[0], [s2]);
    const views = rows.map(itemView);
    expect(views.map((v) => v.label)).toEqual(["★ feature/7-export-v2", "feature/7-export"]);
    expect(views[0].description).toBe("“second try” · uncommitted work · local only");
    expect(views[1]).toMatchObject({ dim: true, icon: "history", contextValue: "dpekStoryBranch-old" });
    expect(views[0].contextValue).toBe("dpekStoryBranch-current-wt");
  });

  it("says what matters about a branch in a few words", () => {
    expect(branchFacts(story.branches[2])).toBe("2 to push · PR !41 draft · not linked in Azure DevOps");
    expect(itemView({ kind: "story", story }).label).toBe("#7 Export bouwen");
  });
});

describe("the status bar after opening a set", () => {
  it("reads dpek.set from the workspace file, also for switched checkouts", () => {
    expect(windowSet({ story: 7, branch: "feature/7-export", mode: "switch", repos: [{ name: "a", branch: "feature/7-export" }, { name: "b", branch: "feature/7-export" }] })).toEqual({ story: 7, group: undefined, branch: "feature/7-export", total: 2, repos: ["a", "b"] });
    expect(windowSet(undefined)).toBeNull();
    expect(windowSet({ branch: "x", repos: [] })).toBeNull();
  });
});

describe("commits and checkouts from the reflog", () => {
  it("tells a commit, a checkout and the rest apart", () => {
    expect(lastReflog("a b T <t@example.invalid> 1 +0100\tcommit: fix")).toEqual({ kind: "commit" });
    expect(lastReflog("a b T <t@example.invalid> 1 +0100\tcommit (amend): fix")).toEqual({ kind: "commit" });
    expect(lastReflog("a b T <t@example.invalid> 1 +0100\tcheckout: moving from main to feature/7-export-v2")).toEqual({ kind: "checkout", to: "feature/7-export-v2" });
    expect(lastReflog("a b T <t@example.invalid> 1 +0100\treset: moving to HEAD~1")).toEqual({ kind: "other" });
  });

  it("asks in plain words", () => {
    expect(starQuestion({ storyId: 7, branch: "feature/7-export-v2", current: "feature/7-export", reason: "most activity", score: 12 })).toBe("You mostly work in feature/7-export-v2. Mark it as the current ★ for story 7?");
  });
});

describe("which branch is linked to a story without a question", () => {
  it("only a name that starts with the story number; a version, a date or a dependency is no story", () => {
    for (const b of ["feature/4711-x", "4711-x", "feature/4711", "bugfix/4711_y", "users/me/feature/4711"]) expect(autoLinkStoryId(b), b).toBe(4711);
    expect(autoLinkStoryId("bugfix/US-77_y")).toBe(77);
    for (const b of ["release/2026-12", "fix/python-3-upgrade", "chore/node-20", "hotfix/v2-1", "hotfix/4711-x", "renovate/typescript-5-x", "dependabot/npm_and_yarn/lodash-4", "feature/x-4711", "feature/4711a", "release/2026.11", "main", ""]) expect(autoLinkStoryId(b), b).toBeUndefined();
  });

  it("a base branch is never a story branch", () => {
    expect(autoLinkStoryId("2026-staging", undefined, ["2026-staging", "main"])).toBeUndefined();
    expect(autoLinkStoryId("2026-staging")).toBe(2026);
  });

  it("the team's pattern decides when there is one", () => {
    const pattern = "^story/(\\d+)_";
    expect(autoLinkStoryId("feature/4711-x", pattern)).toBeUndefined();
    expect(autoLinkStoryId("story/7_x", pattern)).toBe(7);
    // not a regular expression: no link rather than a guess
    expect(autoLinkStoryId("feature/4711-x", "(")).toBeUndefined();
  });

  it("reads worktrees.storyPattern from team.yaml", () => {
    expect(storyPatternIn("language: nl\nworktrees:\n  root: ../wt\n  storyPattern: '^story/(\\d+)_'\nfabric:\n  x: 1\n")).toBe("^story/(\\d+)_");
    expect(storyPatternIn('worktrees:\r\n  storyPattern: "^story/(\\\\d+)_"  # ours\r\n')).toBe("^story/(\\d+)_");
    expect(storyPatternIn("worktrees:\n  storyPattern: ^US-(\\d+) # ours\n")).toBe("^US-(\\d+)");
    // saved by an editor that writes a byte order mark
    expect(storyPatternIn("﻿worktrees:\n  storyPattern: '^story/(\\d+)_'\n")).toBe("^story/(\\d+)_");
    expect(storyPatternIn("language: nl\nworktrees:\n  root: ../wt\n")).toBeUndefined();
    expect(storyPatternIn("")).toBeUndefined();
    // there is one, but not in a form this reads: null, and then nothing is linked by itself
    expect(storyPatternIn("worktrees:\n  storyPattern: >\n    ^story/(\\d+)_\n")).toBeNull();
    expect(storyPatternIn("worktrees: { storyPattern: '^story/(\\d+)_' }\n")).toBeNull();
    expect(storyPatternIn("worktrees:\n  storyPattern: '('\n")).toBeNull();
  });

  it("reads storyPattern without backtracking, also from a long line", () => {
    // spaces around the value, a comment after a space or a tab, a # inside the value
    expect(storyPatternIn("worktrees:\n  storyPattern:    ^US-(\\d+)  \t \n")).toBe("^US-(\\d+)");
    expect(storyPatternIn("worktrees:\n  storyPattern: ^US-(\\d+)\t # ours # more\n")).toBe("^US-(\\d+)");
    expect(storyPatternIn("worktrees:\n  storyPattern: ^US#(\\d+) # ours\n")).toBe("^US#(\\d+)");
    expect(storyPatternIn("worktrees:\n  storyPattern: # none yet\n")).toBeUndefined();
    expect(storyPatternIn("worktrees:\n  storyPattern:   \n")).toBeUndefined();
    // a carriage return inside the value: not a line this reads
    expect(storyPatternIn("worktrees:\n  storyPattern: ^a\rb(\\d+)\n")).toBeNull();
    const spaces = " ".repeat(100_000);
    const t0 = Date.now();
    expect(storyPatternIn(`worktrees:\n  storyPattern: ^a${spaces}(\\d+)${spaces}\n`)).toBe(`^a${spaces}(\\d+)`);
    expect(storyPatternIn(`worktrees:\n  storyPattern: ^a(\\d+)${spaces}# ours\n`)).toBe("^a(\\d+)");
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});

// ---- the tracker against a fake vscode: simulated saves -> one question -> the answer lands in the file ----

const h = vi.hoisted(() => ({
  setting: "ask" as string,
  answers: [] as (string | undefined)[],
  infos: [] as string[],
  folders: [] as { uri: { fsPath: string; scheme: string } }[],
  listeners: {} as Record<string, (e: any) => void>,
  cli: [] as string[][],
  refuse: undefined as string | undefined,
  refuseCode: undefined as number | undefined,
}));

vi.mock("vscode", () => {
  const on = (name: string) => (f: (e: any) => void) => ((h.listeners[name] = f), { dispose() {} });
  return {
    workspace: {
      getConfiguration: () => ({ get: (k: string, d: unknown) => (k === "storyWorktrees.autoMarkCurrent" ? h.setting : d) }),
      get workspaceFolders() {
        return h.folders;
      },
      getWorkspaceFolder: (u: { fsPath: string }) => h.folders.find((f) => u.fsPath.startsWith(f.uri.fsPath)),
      onDidSaveTextDocument: on("save"),
      onDidChangeTextDocument: on("change"),
      onDidChangeWorkspaceFolders: on("folders"),
      createFileSystemWatcher: () => ({ onDidChange() {}, onDidCreate() {}, dispose() {} }),
    },
    window: {
      state: { focused: false },
      activeTextEditor: undefined,
      onDidChangeWindowState: on("window"),
      onDidChangeActiveTextEditor: on("editor"),
      showInformationMessage: vi.fn(async (m: string) => (h.infos.push(m), h.answers.shift())),
    },
    Uri: { file: (p: string) => ({ fsPath: p, scheme: "file" }) },
    RelativePattern: class {},
    EventEmitter: class {
      event = () => ({ dispose() {} });
      fire() {}
    },
  };
});

vi.mock("../src/cli", () => ({
  makeRunner: () => async (args: string[]) => {
    h.cli.push(args);
    if (h.refuse) throw Object.assign(new Error(h.refuse), { exitCode: h.refuseCode });
    return "{}";
  },
  readJson: async () => ({}),
}));

const { StarTracker, teamStoryPattern } = await import("../src/storyUi");

function worktree(branch: string) {
  const root = mkdtempSync(join(tmpdir(), "story-ui-"));
  const common = join(root, "repo", ".git");
  mkdirSync(join(common, "worktrees", "wt"), { recursive: true });
  const dir = join(root, "wt");
  mkdirSync(dir);
  writeFileSync(join(dir, ".git"), `gitdir: ${join(common, "worktrees", "wt")}\n`);
  writeFileSync(join(common, "worktrees", "wt", "commondir"), "../..\n");
  writeFileSync(join(common, "worktrees", "wt", "HEAD"), `ref: refs/heads/${branch}\n`);
  return { dir, file: storyWorktreesFile(common) };
}

describe("the star follows where you work (tracker, simulated events)", () => {
  let t = Date.parse("2026-11-20T09:00:00Z");
  beforeEach(() => {
    h.answers = [];
    h.infos = [];
    h.setting = "ask";
  });

  const setup = () => {
    const w = worktree("feature/7-export-v2");
    updateStoryWorktrees(w.file, (d) => linkBranch(linkBranch(d, { storyId: 7, branch: "feature/7-export", current: true }, t - 5 * 86_400_000), { storyId: 7, branch: "feature/7-export-v2" }, t - 5 * 86_400_000));
    h.folders = [{ uri: { fsPath: w.dir, scheme: "file" } }];
    const tracker = new StarTracker({ cwd: () => w.dir, log: () => {} }, () => t);
    tracker.start();
    const saves = (n: number) => {
      for (let i = 0; i < n; i++) {
        t += 60_000;
        h.listeners.save({ uri: { fsPath: join(w.dir, "a.ts"), scheme: "file" } });
      }
    };
    return { w, tracker, saves };
  };

  it("ask: one question; Yes moves the star in the shared file", async () => {
    const { w, tracker, saves } = setup();
    h.answers.push("Yes");
    saves(12);
    tracker.flush();
    await new Promise((r) => setTimeout(r, 10));
    expect(h.infos).toEqual(["You mostly work in feature/7-export-v2. Mark it as the current ★ for story 7?"]);
    const d = readStoryWorktrees(w.file);
    expect(d.branches["feature/7-export-v2"].status).toBe("current");
    expect(d.branches["feature/7-export"].status).toBe("old");
    tracker.dispose();
  });

  it("No is remembered: no new question until the pattern is clearly stronger", async () => {
    const { w, tracker, saves } = setup();
    h.answers.push("No");
    saves(12);
    tracker.flush();
    await new Promise((r) => setTimeout(r, 10));
    expect(readStoryWorktrees(w.file).branches["feature/7-export-v2"].declinedScore).toBeGreaterThan(8);
    saves(2);
    tracker.flush();
    await new Promise((r) => setTimeout(r, 10));
    expect(h.infos).toHaveLength(1);
    tracker.dispose();
  });

  it("auto: moves the star itself and says so with Undo; off: never", async () => {
    const a = setup();
    h.setting = "auto";
    a.saves(12);
    a.tracker.flush();
    await new Promise((r) => setTimeout(r, 10));
    expect(h.infos[0]).toContain("★ moved to feature/7-export-v2");
    expect(readStoryWorktrees(a.w.file).branches["feature/7-export-v2"].status).toBe("current");
    a.tracker.dispose();
    h.infos = [];
    const b = setup();
    h.setting = "off";
    b.saves(30);
    b.tracker.flush();
    await new Promise((r) => setTimeout(r, 10));
    expect(h.infos).toEqual([]);
    expect(readStoryWorktrees(b.w.file).branches["feature/7-export"].status).toBe("current");
    b.tracker.dispose();
  });

  it("writes nothing for a branch that is not linked to a story", async () => {
    const w = worktree("main");
    h.folders = [{ uri: { fsPath: w.dir, scheme: "file" } }];
    const tracker = new StarTracker({ cwd: () => w.dir, log: () => {} }, () => t);
    tracker.start();
    h.listeners.save({ uri: { fsPath: join(w.dir, "a.ts"), scheme: "file" } });
    tracker.flush();
    expect(readStoryWorktrees(w.file)).toEqual(emptyStoryWorktrees());
    tracker.dispose();
  });
});

describe("a branch is linked to its story when the window opens (tracker)", () => {
  const open = async (branch: string, teamYaml?: string) => {
    const w = worktree(branch);
    if (teamYaml) {
      mkdirSync(join(w.dir, ".agents", "skills", "_shared", "references"), { recursive: true });
      writeFileSync(join(w.dir, ".agents", "skills", "_shared", "references", "team.yaml"), teamYaml);
    }
    h.folders = [{ uri: { fsPath: w.dir, scheme: "file" } }];
    h.cli = [];
    const tracker = new StarTracker({ cwd: () => w.dir, log: () => {} }, () => Date.parse("2026-12-01T09:00:00Z"));
    tracker.start();
    await tracker.linksDone();
    tracker.dispose();
    return { linked: readStoryWorktrees(w.file).branches, cli: h.cli };
  };

  it("a story branch: linked here and, by one dpek call, in Azure DevOps", async () => {
    const r = await open("feature/4711-orders");
    expect(r.linked["feature/4711-orders"]).toMatchObject({ storyId: 4711, status: "current" });
    expect(r.cli).toEqual([["story", "branches", "link", "--id", "4711", "--branch", "feature/4711-orders", "--current", "--json"]]);
  });

  it("only after the CLI linked it: a work item that is no story, or no answer, links nothing here either", async () => {
    h.refuse = "work item 4711 is a Task, not a story (User Story, Product Backlog Item, Requirement, Issue, Bug): link the branch to its story; nothing was linked";
    try {
      const r = await open("feature/4711-orders");
      expect(r.cli).toHaveLength(1);
      expect(r.linked).toEqual({});
    } finally {
      h.refuse = undefined;
    }
  });

  it("a work item that is no story is not asked again at the next start; no answer (offline) is asked again after a day", async () => {
    let t = Date.parse("2026-12-01T09:00:00Z");
    const kept = new Map<string, unknown>();
    const store = { get: <T,>(k: string) => kept.get(k) as T | undefined, update: async (k: string, v: unknown) => void kept.set(k, v) };
    const task = worktree("feature/4711-orders");
    const story = worktree("feature/4712-orders");
    /** a window start: a new tracker on the same globalState */
    const start = async (w: { dir: string }) => {
      h.folders = [{ uri: { fsPath: w.dir, scheme: "file" } }];
      const tracker = new StarTracker({ cwd: () => w.dir, log: () => {} }, () => t, store);
      tracker.start();
      await tracker.linksDone();
      tracker.dispose();
    };
    h.cli = [];
    try {
      Object.assign(h, { refuse: "work item 4711 is a Task, not a story (User Story, Bug): link the branch to its story; nothing was linked", refuseCode: NOT_A_STORY_EXIT });
      await start(task);
      t += 3 * 86_400_000;
      await start(task);
      expect(h.cli).toHaveLength(1);
      Object.assign(h, { refuse: "Azure DevOps could not be reached: check the network or VPN", refuseCode: 1 });
      await start(story);
      t += 3_600_000;
      await start(story);
      expect(h.cli).toHaveLength(2);
      Object.assign(h, { refuse: undefined, refuseCode: undefined });
      t += 86_400_000;
      await start(story);
      expect(h.cli).toHaveLength(3);
      expect(readStoryWorktrees(story.file).branches["feature/4712-orders"]).toMatchObject({ storyId: 4712 });
      expect(readStoryWorktrees(task.file).branches).toEqual({});
    } finally {
      Object.assign(h, { refuse: undefined, refuseCode: undefined });
    }
  });

  it("a release, a version or a date in the name: nothing is linked and no dpek process starts", async () => {
    for (const branch of ["release/2026-12", "fix/python-3-upgrade", "chore/node-20", "main"]) {
      const r = await open(branch);
      expect(r.linked, branch).toEqual({});
      expect(r.cli, branch).toEqual([]);
    }
  });

  it("the team's pattern in team.yaml decides", async () => {
    const team = "worktrees:\n  storyPattern: '^story/(\\d+)_'\n";
    expect((await open("feature/4711-orders", team)).linked).toEqual({});
    const r = await open("story/7_orders", team);
    expect(r.linked["story/7_orders"]).toMatchObject({ storyId: 7 });
    expect(r.cli).toEqual([["story", "branches", "link", "--id", "7", "--branch", "story/7_orders", "--current", "--json"]]);
  });

  describe("a repository without team.yaml: the team repository's copy decides, as for the CLI (dpek team init --team-repo)", () => {
    const was = process.env.DPEK_CONFIG_HOME;
    let env: NodeJS.ProcessEnv;
    const teamRepo = { project: "test-project", repo: "team-config" };
    const sources = (s: object) => {
      mkdirSync(env.DPEK_CONFIG_HOME!, { recursive: true });
      writeFileSync(sourceFile(env), JSON.stringify(s));
    };
    const copy = (content: string) => {
      mkdirSync(dirname(copyFile(env, teamRepo)), { recursive: true });
      writeFileSync(copyFile(env, teamRepo), JSON.stringify({ content, commit: "c1", branch: "main", path: "team.yaml", readAt: "2026-12-01T09:00:00Z" }));
    };
    beforeEach(() => {
      env = { DPEK_CONFIG_HOME: join(mkdtempSync(join(tmpdir(), "story-ui-config-")), "dpek") };
      process.env.DPEK_CONFIG_HOME = env.DPEK_CONFIG_HOME;
    });
    afterEach(() => {
      rmSync(dirname(env.DPEK_CONFIG_HOME!), { recursive: true, force: true });
      if (was === undefined) delete process.env.DPEK_CONFIG_HOME;
      else process.env.DPEK_CONFIG_HOME = was;
    });

    it("the pattern of the team repository for every repository refuses a branch the default rule would link", async () => {
      sources({ default: teamRepo });
      copy("language: en\nworktrees:\n  storyPattern: '^story/(\\d+)_'\n");
      for (const branch of ["feature/2026-12-banner", "feature/4711-orders"]) {
        const r = await open(branch);
        expect(r.linked, branch).toEqual({});
        expect(r.cli, branch).toEqual([]);
      }
      expect((await open("story/7_orders")).linked["story/7_orders"]).toMatchObject({ storyId: 7 });
    });

    it("the team repository of the set the worktree is in", async () => {
      copy("worktrees:\n  storyPattern: '^story/(\\d+)_'\n");
      // the set folder holds the worktree (worktree() makes <root>/wt): its set file is one folder up
      const w = worktree("feature/4711-orders");
      const set = dirname(w.dir);
      writeFileSync(join(set, ".dpek-set.json"), "{}");
      sources({ sets: { [set.toLowerCase()]: teamRepo } });
      expect(await teamStoryPattern(w.dir)).toBe("^story/(\\d+)_");
      // another set's folder, nothing for every repository: the CLI's defaults
      sources({ sets: { [join(set, "other").toLowerCase()]: teamRepo } });
      expect(await teamStoryPattern(w.dir)).toBeUndefined();
    });

    it("a team repository is set but its copy cannot be read: nothing is linked by itself", async () => {
      sources({ default: teamRepo });
      const r = await open("feature/4711-orders");
      expect(r.linked).toEqual({});
      expect(r.cli).toEqual([]);
    });

    it("no team repository set: one file that is not there, and the default rule", async () => {
      const r = await open("feature/4711-orders");
      expect(r.linked["feature/4711-orders"]).toMatchObject({ storyId: 4711 });
    });
  });
});
