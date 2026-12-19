import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { cliRunner, isolatedEnv, main, parseSmokeArgs } from "../scripts/live-smoke-run.mjs";
import { tmp } from "./helpers.js";

const cli = join(dirname(fileURLToPath(import.meta.url)), "..");
const ORG = "ferron-test";
const PROJECT = "test-project";
const SHA = "0123456789abcdef0123456789abcdef01234567";
const PREFIX = "live-smoke-a1b2c3";
const BRANCH = `feature/4200-${PREFIX}`;
const SCENARIOS = ["doctor", "repos clone", "story create", "story start --branch", "commit --push", "pr create", "pr show", "pr checks", "pr update (long text 1)", "pr update (long text 2)", "status --json", "--help"];

type Result = { status: number; stdout: string; stderr: string };
const ok = (data: unknown): Result => ({ status: 0, stdout: `${JSON.stringify(data)}\n`, stderr: "" });
const refused = (line: string): Result => ({ status: 1, stdout: "", stderr: `${line}\n` });

interface WorldOpts {
  /** false: the organisation refuses the sign-in (doctor's auth line is FIX) */
  signIn?: boolean;
  /** the answer of a command instead of what it does */
  fail?: Record<string, Result>;
  /** the command does its work, but its answer is lost (a dropped connection): this comes back instead */
  lost?: Record<string, Result>;
  /** the title a work item has when the cleanup reads it */
  titles?: Record<number, string>;
  /** repos clone finds a clone of the repository on this PC already, there */
  cloneAt?: string;
  /** pr update loses one line of the text (it is in neither the description nor the comment) */
  dropLine?: boolean;
  /** story start makes and pushes this branch, whatever --branch says */
  startBranch?: string;
}

/** The CLI as the smoke test calls it, with an organisation in memory: no network, no git. */
function world(o: WorldOpts = {}) {
  const calls: string[][] = [];
  const items = new Map<number, { title: string; body: string }>();
  const branches = new Set(["main", "staging"]);
  const prs = new Map<number, { source: string; status: string; description: string; comments: string[] }>();
  let head = "main";
  const flag = (args: string[], name: string) => args[args.indexOf(name) + 1];
  const work = (key: string, args: string[], cwd: string): Result => {
    switch (key) {
      case "doctor":
        return ok({
          ok: false,
          checks: [
            { name: "node", status: "OK", detail: "v22" },
            o.signIn === false ? { name: "auth", status: "FIX", detail: `${ORG} refuses the sign-in (az: smoke user)`, fix: "az login" } : { name: "auth", status: "OK", detail: `az: smoke user; ${ORG} accepts it (Smoke User)` },
            { name: "skills:opencode", status: "FIX", detail: "not installed", fix: "dpek skills install" },
          ],
        });
      case "repos clone": {
        if (o.cloneAt) return ok([{ repo: PROJECT, project: PROJECT, path: o.cloneAt, status: "already there" }]);
        const path = join(flag(args, "--root"), PROJECT);
        mkdirSync(path, { recursive: true });
        return ok([{ repo: PROJECT, project: PROJECT, path, status: "cloned" }]);
      }
      case "story create": {
        const id = 4200 + items.size;
        items.set(id, { title: flag(args, "--title"), body: readFileSync(flag(args, "--body-file"), "utf8") });
        return ok({ id, url: `https://example.invalid/${id}`, type: "Issue", emptySections: [], template: "default" });
      }
      case "story show": {
        const id = Number(flag(args, "--id"));
        const english: Record<string, string> = { Beschrijving: "Description", Acceptatiecriteria: "Acceptance criteria", "Technische notities": "Technical notes", "Buiten scope": "Out of scope" };
        const sections = items
          .get(id)!
          .body.split(/^## /m)
          .filter((s) => s.trim())
          .map((s) => {
            const [heading, ...rest] = s.split("\n");
            // Azure DevOps gives a list back as a check list
            return { heading: english[heading.trim()] ?? heading.trim(), body: rest.join("\n").trim().replace(/^- /gm, "- [ ] ") };
          });
        return ok({ id, type: "Issue", state: "To Do", title: items.get(id)!.title, sections });
      }
      case "story start":
        head = o.startBranch ?? flag(args, "--branch");
        branches.add(head);
        return ok({ story: Number(flag(args, "--id")), title: "", state: "Doing", repos: [{ repo: PROJECT, branch: head, base: "staging", created: true, pushed: true, linked: true, checkedOut: true }] });
      case "commit": {
        const change = readdirSync(join(cwd, "live-smoke")).map((f) => `live-smoke/${f}`);
        return ok({ sha: "abc1234", branch: head, pushed: true, files: change.length, paths: change, added: change, leftOut: { secrets: [".env"], prose: ["pr.md"], ignored: true } });
      }
      case "pr create": {
        const id = 900 + prs.size;
        prs.set(id, { source: head, status: "active", description: "## Summary\nAdds one file.\n\n## Tests\nNot run yet.\n\n## Acceptatiecriteria\n0/3 bewezen\n", comments: [] });
        return ok({ id, url: `https://example.invalid/pr/${id}`, action: "created", target: "staging", summary: "criteria 0/3 proven; story AB#4200 linked" });
      }
      case "pr show": {
        const id = Number(args[2]);
        const p = prs.get(id);
        return p ? ok({ id, title: "t", source: p.source, target: "staging", status: p.status }) : refused(`PR !${id} not found`);
      }
      case "pr checks":
        return ok({ pr: [...prs].find(([, p]) => p.source === head && p.status === "active")?.[0], status: "active", policies: [], blockers: [], canComplete: true });
      case "review show": {
        const id = Number(flag(args, "--pr"));
        const p = prs.get(id)!;
        return ok({ pr: id, description: p.description, threads: p.comments.map((text, i) => ({ threadId: i + 1, status: "closed", comments: [{ id: 1, author: "Smoke User", text }] })) });
      }
      case "pr update": {
        const id = Number(flag(args, "--pr"));
        const p = prs.get(id)!;
        const lines = readFileSync(flag(args, "--replace-file"), "utf8").trim().split("\n");
        p.description = `## ${flag(args, "--section")}\n${lines.slice(0, 20).join("\n")}\n\n_(Continued in the PR comment "Full description".)_\n\n## Tests\nNot run yet.\n`;
        // the comment is replaced, never a second one
        p.comments = [`**Full description**\n\n## Summary\n\n${lines.slice(o.dropLine ? 21 : 20).join("\n")}`];
        return ok({ id, url: "https://example.invalid", changed: [`section ${flag(args, "--section")}`, "description over 4000 characters, the rest is in a PR comment: https://example.invalid"] });
      }
      case "status": {
        const id = [...prs].find(([, p]) => p.source === head && p.status === "active")?.[0];
        return ok({ repo: PROJECT, branch: head, signedIn: true, pr: id ? { id, title: "t", status: "active" } : null });
      }
      case "pr list": {
        const b = flag(args, "--branch");
        return ok([...prs].filter(([, p]) => p.source === b && p.status === "active").map(([id, p]) => ({ id, repo: PROJECT, source: p.source, status: p.status })));
      }
      case "pr abandon": {
        const id = Number(flag(args, "--pr"));
        prs.get(id)!.status = "abandoned";
        return ok({ pr: id, status: "abandoned", changed: true });
      }
      case "repo branch list":
        return ok([...branches].filter((b) => b.startsWith(flag(args, "--filter"))).map((name) => ({ name, sha: "abc12345", locked: false })));
      case "repo branch delete":
        branches.delete(flag(args, "--name"));
        return ok({ branch: flag(args, "--name"), deleted: true });
      case "story search": {
        const word = args[2];
        return ok({ words: [word], stories: [...items].filter(([, i]) => i.title.includes(word)).map(([id, i]) => ({ id, state: "To Do", title: i.title })), journal: [] });
      }
      case "workitem get": {
        const id = Number(flag(args, "--id"));
        return items.has(id) ? ok({ id, title: o.titles?.[id] ?? items.get(id)!.title }) : refused(`work item ${id} does not exist`);
      }
      case "workitem delete":
        items.delete(Number(flag(args, "--id")));
        return ok({ id: Number(flag(args, "--id")), deleted: true });
    }
    return { status: 9, stdout: "", stderr: `the fake CLI does not know: ${args.join(" ")}\n` };
  };
  const run = (args: string[], cwd: string): Result => {
    calls.push(args);
    const words: string[] = [];
    for (const a of args.slice(0, 3)) {
      if (!/^[a-z]+$/.test(a)) break;
      words.push(a);
    }
    const key = words.join(" ");
    if (args.includes("--help")) return { status: 0, stdout: `dpek ${key} [flags]\n`, stderr: "" };
    if (o.fail?.[key]) return o.fail[key];
    const r = work(key, args, cwd);
    return o.lost?.[key] ?? r;
  };
  const called = (...words: string[]) => calls.filter((c) => words.every((w, i) => c[i] === w));
  return { run, calls, called, items, branches, prs };
}

/** git of the checkout and of the doctor's probe repository, without a process. */
function fakeGit(o: { dirty?: string; remote?: string } = {}) {
  const calls: { args: string[]; cwd: string }[] = [];
  const git = (args: string[], cwd: string): Result => {
    calls.push({ args, cwd });
    const said = (stdout: string): Result => ({ status: 0, stdout: `${stdout}\n`, stderr: "" });
    if (args[0] === "rev-parse") return said(SHA);
    if (args[0] === "remote" && args[1] === "get-url") return said(o.remote ?? "https://github.com/example-owner/example-repo.git");
    if (args[0] === "status") return said(o.dirty ?? "");
    return said("");
  };
  return { git, calls };
}

/** A Ctrl+C while the fake CLI runs the command with these first words (the console ends that call as well). */
interface Interrupts {
  at?: string[];
  /** the answer of the interrupted call: its process ended */
  ended?: Result;
  /** two Ctrl+C at once */
  twice?: boolean;
}

/** gh as the smoke test calls it: it sees the commit and may post statuses, unless an answer is given here. */
interface Gh {
  /** the answer to gh api repos/<repo>/commits/<sha> */
  read?: Result;
  /** the answer to posting the status with this state */
  post?: Record<string, Result>;
}

async function smoke(argv: string[], w = world(), git = fakeGit(), interrupt: Interrupts = {}, ghs: Gh = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const gh: string[][] = [];
  const order: string[] = [];
  const exits: number[] = [];
  let handler: (() => void) | undefined;
  const code = await main(argv, {
    cli: (args: string[], cwd: string) => {
      order.push(`dpek ${args[0]}`);
      const r = w.run(args, cwd);
      if (!interrupt.at?.includes(args.slice(0, 2).join(" ")) || args.includes("--help")) return r;
      handler?.();
      if (interrupt.twice) handler?.();
      return interrupt.ended ?? r;
    },
    git: git.git,
    gh: (args: string[]) => {
      gh.push(args);
      const state = args.find((a) => a.startsWith("state="))?.slice("state=".length);
      order.push(state ? `gh post ${state}` : "gh read");
      if (!state) return ghs.read ?? { status: 0, stdout: `${SHA}\n`, stderr: "" };
      return ghs.post?.[state] ?? { status: 0, stdout: "{}", stderr: "" };
    },
    build: () => (order.push("build"), { status: 0, stdout: "", stderr: "" }),
    out: (l: string) => out.push(l),
    err: (l: string) => err.push(l),
    rand: () => "a1b2c3",
    onInterrupt: (h: () => void) => ((handler = h), () => (handler = undefined)),
    exit: (c: number) => void exits.push(c),
  });
  return { code, out, err, gh, order, w, git, exits, listening: () => handler !== undefined };
}

const lineOf = (out: string[], start: string) => out.find((l) => l.startsWith(start));

describe("scripts/live-smoke.mjs and live-smoke-run.mjs (the fixed live smoke test before a release)", () => {
  it("runs every scenario against the organisation and project of the command line, one PASS line each, and cleans up what it made", async () => {
    const r = await smoke([ORG, PROJECT]);
    expect(r.err).toEqual([]);
    expect(r.out.filter((l) => /^(PASS|FAIL) /.test(l)).map((l) => /^(PASS|FAIL) (.+?)(: |$)/.exec(l)?.slice(1, 3).join(" "))).toEqual(SCENARIOS.map((s) => `PASS ${s}`));
    // the names come from the command line only, and every object it makes carries the run prefix
    expect(r.w.called("repos", "clone")[0]).toEqual(expect.arrayContaining(["--repos", `${PROJECT}/${PROJECT}`, "--org", ORG]));
    expect(r.w.called("story", "create")[0][r.w.called("story", "create")[0].indexOf("--title") + 1]).toContain(PREFIX);
    expect(r.w.called("story", "start")[0]).toEqual(expect.arrayContaining(["--branch", BRANCH]));
    expect(lineOf(r.out, "PASS story create")).toContain("3 criteria read back as written");
    expect(lineOf(r.out, "PASS commit --push")).toContain(".env and pr.md named as left out");
    expect(lineOf(r.out, "PASS pr create")).toContain("criteria 0/3");
    // the cleanup: the pull request, then its branch, then the work item; each one said
    expect(r.out.filter((l) => l.startsWith("cleanup: "))).toEqual([
      "cleanup: PR !900 abandoned",
      `cleanup: branch ${BRANCH} deleted`,
      "cleanup: work item 4200 deleted (to the recycle bin)",
      "cleanup: temp folder removed",
    ]);
    expect(r.out[r.out.length - 1]).toBe("result: 12/12 scenarios passed, cleanup complete");
    expect(r.code).toBe(0);
    expect(r.w.prs.get(900)?.status).toBe("abandoned");
    expect([...r.w.branches]).toEqual(["main", "staging"]);
    expect(r.w.items.size).toBe(0);
    // nothing posted and nothing built without --report-status; the temp folder (the clone) is gone
    expect(r.gh).toEqual([]);
    expect(r.order).not.toContain("build");
    expect(existsSync(r.w.called("repos", "clone")[0][r.w.called("repos", "clone")[0].indexOf("--root") + 1])).toBe(false);
  });

  it("states what was tested and where on its first line", async () => {
    const r = await smoke([ORG, PROJECT, "--repo", "other-repo"]);
    expect(r.out[0]).toMatch(new RegExp(`^live smoke: dpek \\d+\\.\\d+\\.\\d+\\S* of commit ${SHA.slice(0, 8)} against ${ORG}/${PROJECT}/other-repo, run prefix ${PREFIX}`));
    expect(r.w.called("repos", "clone")[0]).toEqual(expect.arrayContaining(["--repos", `${PROJECT}/other-repo`]));
  });

  it("a scenario that fails says why, the scenarios that need it are not run, and the cleanup still removes what was made", async () => {
    const r = await smoke([ORG, PROJECT], world({ fail: { "pr create": refused("TF401179: An active pull request for the source and target branch already exists.") } }));
    expect(lineOf(r.out, "FAIL pr create")).toBe("FAIL pr create: dpek pr create failed (exit 1): TF401179: An active pull request for the source and target branch already exists.");
    for (const s of ["pr show", "pr checks", "pr update (long text 1)", "status --json"]) expect(lineOf(r.out, `FAIL ${s}`)).toMatch(/: not run: it needs the pull request/);
    expect(lineOf(r.out, "PASS --help")).toBeDefined();
    expect(r.out.filter((l) => l.startsWith("cleanup: "))).toEqual([`cleanup: branch ${BRANCH} deleted`, "cleanup: work item 4200 deleted (to the recycle bin)", "cleanup: temp folder removed"]);
    expect(r.out[r.out.length - 1]).toBe("result: 6/12 scenarios passed (failed: pr create, pr show, pr checks, pr update (long text 1), pr update (long text 2), status --json), cleanup complete");
    expect(r.code).toBe(1);
  });

  it("a pull request whose answer was lost is found by the branch of this run and abandoned", async () => {
    const r = await smoke([ORG, PROJECT], world({ lost: { "pr create": refused("socket hang up") } }));
    expect(lineOf(r.out, "FAIL pr create")).toContain("socket hang up");
    expect(r.w.called("pr", "list")[0]).toEqual(expect.arrayContaining(["--branch", BRANCH, "--status", "active"]));
    expect(r.out).toContain("cleanup: PR !900 abandoned");
    expect(r.w.prs.get(900)?.status).toBe("abandoned");
    expect(r.code).toBe(1);
  });

  it("a work item whose answer was lost is found by its title, which has the run prefix, and deleted", async () => {
    const r = await smoke([ORG, PROJECT], world({ lost: { "story create": refused("socket hang up") } }));
    expect(lineOf(r.out, "FAIL story create")).toBe("FAIL story create: dpek story create failed (exit 1): socket hang up");
    expect(r.w.called("story", "search")[0]).toEqual(["story", "search", PREFIX, "--json"]);
    expect(r.out.filter((l) => l.startsWith("cleanup: "))).toEqual(["cleanup: work item 4200 deleted (to the recycle bin)", "cleanup: temp folder removed"]);
    expect(r.w.items.size).toBe(0);
    expect(r.out[r.out.length - 1]).toMatch(/, cleanup complete$/);
    expect(r.code).toBe(1);
  });

  it("a work item without an id that cannot be looked for is named, and the cleanup is not called complete", async () => {
    const r = await smoke([ORG, PROJECT], world({ lost: { "story create": refused("socket hang up") }, fail: { "story search": refused("TF400813: not authorized") } }));
    expect(r.out).toContain(`cleanup: FAIL story create gave no id and the work items could not be searched (TF400813: not authorized): a work item '${PREFIX} rooktest' may exist; look for '${PREFIX}'`);
    expect(r.out).not.toContain("cleanup: nothing was made in the organisation");
    expect(r.out[r.out.length - 1]).toMatch(/, cleanup INCOMPLETE$/);
    // nothing is deleted on a guess
    expect(r.w.called("workitem", "delete")).toEqual([]);
    expect(r.code).toBe(1);
  });

  it("a branch that story start pushed under another name than asked fails the scenario and is deleted as well", async () => {
    const pushed = `feature/4200-${PREFIX}-rooktest`;
    const r = await smoke([ORG, PROJECT], world({ startBranch: pushed }));
    expect(lineOf(r.out, "FAIL story start --branch")).toBe(`FAIL story start --branch: the branch is '${pushed}', not '${BRANCH}'`);
    expect(r.out.filter((l) => l.startsWith("cleanup: "))).toEqual([
      `cleanup: branch ${BRANCH} is not on origin: nothing to delete`,
      `cleanup: branch ${pushed} deleted`,
      "cleanup: work item 4200 deleted (to the recycle bin)",
      "cleanup: temp folder removed",
    ]);
    expect([...r.w.branches]).toEqual(["main", "staging"]);
    expect(r.code).toBe(1);
  });

  it("a cleanup part that throws is said, and the next parts, the temp folder and the result line still follow", async () => {
    const r = await smoke([ORG, PROJECT], world({ lost: { "pr create": refused("socket hang up") }, fail: { "pr list": ok([null]) } }));
    expect(r.out.filter((l) => l.startsWith("cleanup: "))).toEqual([
      expect.stringMatching(new RegExp(`^cleanup: FAIL the pull requests stopped \\(.+\\); look for '${PREFIX}' in the organisation$`)),
      `cleanup: branch ${BRANCH} deleted`,
      "cleanup: work item 4200 deleted (to the recycle bin)",
      "cleanup: temp folder removed",
    ]);
    expect(r.out[r.out.length - 1]).toMatch(/, cleanup INCOMPLETE$/);
    expect(r.code).toBe(1);
  });

  it("a Ctrl+C skips the scenarios that are left, and the cleanup still removes what was made", async () => {
    const r = await smoke([ORG, PROJECT], world(), fakeGit(), { at: ["pr create"], ended: { status: 1, stdout: "", stderr: "" } });
    expect(r.err).toEqual(["interrupted: the scenarios that are left are not run, the cleanup runs now; interrupt again to stop at once"]);
    expect(lineOf(r.out, "FAIL pr create")).toBe("FAIL pr create: interrupted (dpek pr create failed (exit 1): no output)");
    for (const s of SCENARIOS.slice(SCENARIOS.indexOf("pr show"))) expect(lineOf(r.out, `FAIL ${s}`), s).toBe(`FAIL ${s}: not run: interrupted`);
    // the pull request was made while its answer was lost: found by the branch of the run
    expect(r.out.filter((l) => l.startsWith("cleanup: "))).toEqual(["cleanup: PR !900 abandoned", `cleanup: branch ${BRANCH} deleted`, "cleanup: work item 4200 deleted (to the recycle bin)", "cleanup: temp folder removed"]);
    expect(r.out[r.out.length - 1]).toMatch(/^result: 5\/12 scenarios passed \(failed: pr create, .+\), cleanup complete$/);
    expect([r.code, r.exits]).toEqual([1, []]);
    // the run no longer listens once it has ended
    expect(r.listening()).toBe(false);
  });

  it("a second Ctrl+C, or one during the cleanup, stops at once and says the run prefix to look for", async () => {
    const twice = await smoke([ORG, PROJECT], world(), fakeGit(), { at: ["pr create"], twice: true });
    expect(twice.err[1]).toBe(`stopped: what this run made may still be there; look for '${PREFIX}' in ${ORG}/${PROJECT}; the temp folder is removed`);
    expect(twice.exits).toEqual([130]);
    const cleaning = await smoke([ORG, PROJECT], world(), fakeGit(), { at: ["pr create", "pr abandon"] });
    expect(cleaning.err[1]).toBe(`stopped during the cleanup: what this run made may still be there; look for '${PREFIX}' in ${ORG}/${PROJECT}; the temp folder is removed`);
    expect(cleaning.exits).toEqual([130]);
  });

  it("never touches an object it did not make: a work item without the run prefix stays, and the cleanup is incomplete", async () => {
    const r = await smoke([ORG, PROJECT], world({ titles: { 4200: "A story of someone else" } }));
    expect(r.out.filter((l) => l.startsWith("PASS ")).length).toBe(12);
    expect(r.out).toContain(`cleanup: FAIL work item 4200 has the title 'A story of someone else', without the run prefix ${PREFIX}: not touched`);
    expect(r.w.called("workitem", "delete")).toEqual([]);
    expect(r.w.items.has(4200)).toBe(true);
    expect(r.out[r.out.length - 1]).toBe("result: 12/12 scenarios passed, cleanup INCOMPLETE");
    expect(r.code).toBe(1);
    // the only deletes are of what this run recorded
    for (const c of [...r.w.called("repo", "branch", "delete"), ...r.w.called("workitem", "delete")]) expect(c.join(" ")).toContain(c[0] === "repo" ? BRANCH : "4200");
  });

  it("a sign-in the organisation refuses stops the run before anything is made", async () => {
    const r = await smoke([ORG, PROJECT], world({ signIn: false }));
    expect(lineOf(r.out, "FAIL doctor")).toBe(`FAIL doctor: auth: ${ORG} refuses the sign-in (az: smoke user); az login`);
    expect(lineOf(r.out, "FAIL repos clone")).toBe(`FAIL repos clone: not run: ${ORG} does not accept the sign-in (see doctor)`);
    expect(lineOf(r.out, "PASS --help")).toBeDefined();
    expect(r.w.calls.map((c) => c[0])).toEqual(["doctor", "pr", "pr", "story", "commit", "status", "repo"]);
    expect(r.out).toContain("cleanup: nothing was made in the organisation");
    expect(r.code).toBe(1);
  });

  it("works only in a clone of its own: a clone that is already on this PC is not used", async () => {
    const mine = tmp("dpek-users-clone-");
    const r = await smoke([ORG, PROJECT], world({ cloneAt: mine }));
    expect(lineOf(r.out, "FAIL repos clone")).toBe(`FAIL repos clone: already there (${mine}): the smoke test works only in a clone of its own, in its temp folder`);
    expect(r.w.called("story", "create")).toEqual([]);
    expect(r.w.called("commit").filter((c) => !c.includes("--help"))).toEqual([]);
    expect(r.code).toBe(1);
  });

  it("every line of a long text must come back in the description or the overflow comment", async () => {
    const r = await smoke([ORG, PROJECT], world({ dropLine: true }));
    expect(lineOf(r.out, "FAIL pr update (long text 1)")).toMatch(new RegExp(`^FAIL pr update \\(long text 1\\): 1 of 50 lines not found back in the description or the overflow comment, first: "- ${PREFIX} regel 1-021: `));
    expect(r.code).toBe(1);
  });

  it("--report-status checks gh and the commit, builds, posts pending, and posts success for the commit it tested after the run", async () => {
    const r = await smoke([ORG, PROJECT, "--report-status"]);
    // before anything is made: gh sees the pushed commit, the build of this checkout, and the right to post (pending)
    expect(r.order.slice(0, 4)).toEqual(["gh read", "build", "gh post pending", "dpek doctor"]);
    expect(r.order[r.order.length - 1]).toBe("gh post success");
    expect(r.gh[0]).toEqual(["api", `repos/example-owner/example-repo/commits/${SHA}`, "--jq", ".sha"]);
    expect(r.gh[1]).toEqual(["api", "--method", "POST", `repos/example-owner/example-repo/statuses/${SHA}`, "-f", "state=pending", "-f", "context=live-smoke", "-f", expect.stringMatching(/^description=dpek \S+: running$/)]);
    expect(r.gh[2]).toEqual(["api", "--method", "POST", `repos/example-owner/example-repo/statuses/${SHA}`, "-f", "state=success", "-f", "context=live-smoke", "-f", expect.stringMatching(/^description=dpek \S+: 12\/12 scenarios passed, cleanup complete$/)]);
    expect(r.out).toContain(`status live-smoke success posted on ${SHA.slice(0, 8)} of example-owner/example-repo`);
    expect(r.code).toBe(0);
  });

  it("--report-status posts failure when a scenario failed or the cleanup is incomplete", async () => {
    const failed = await smoke([ORG, PROJECT, "--report-status"], world({ fail: { status: refused("boom") } }));
    expect(failed.gh[failed.gh.length - 1]).toEqual(expect.arrayContaining(["state=failure", expect.stringMatching(/^description=dpek \S+: 11\/12 scenarios passed \(failed: status --json\), cleanup complete$/)]));
    expect(failed.code).toBe(1);
    const left = await smoke([ORG, PROJECT, "--report-status"], world({ titles: { 4200: "other" } }));
    expect(left.gh[left.gh.length - 1]).toEqual(expect.arrayContaining(["state=failure"]));
  });

  it("--report-status refuses a checkout with changes or untracked files, or without a GitHub origin, before anything runs", async () => {
    for (const dirty of [" M cli/src/run.ts", "?? skills/new-skill/SKILL.md"]) {
      const r = await smoke([ORG, PROJECT, "--report-status"], world(), fakeGit({ dirty }));
      expect(r.code, dirty).toBe(2);
      expect(r.err[0]).toBe(`--report-status needs a checkout without changes or untracked files: the status would name commit ${SHA.slice(0, 8)} while the run tests other files (${dirty.trim()}); commit, stash or remove them first`);
      expect(r.order).toEqual([]);
    }
    // untracked files are asked for: the build copies whole folders
    const clean = await smoke([ORG, PROJECT, "--report-status"]);
    expect(clean.git.calls.find((c) => c.args[0] === "status")?.args).toEqual(["status", "--porcelain"]);
    const other = await smoke([ORG, PROJECT, "--report-status"], world(), fakeGit({ remote: "https://dev.azure.com/ferron-test/test-project/_git/dpek" }));
    expect(other.code).toBe(2);
    expect(other.err[0]).toMatch(/^--report-status needs a GitHub origin/);
    expect(other.gh).toEqual([]);
  });

  it("--report-status refuses before the run when gh cannot see the commit or may not post a status", async () => {
    const unseen = await smoke([ORG, PROJECT, "--report-status"], world(), fakeGit(), {}, { read: refused(`gh: No commit found for SHA: ${SHA} (HTTP 422)`) });
    expect(unseen.code).toBe(2);
    expect(unseen.err).toEqual([`--report-status needs gh signed in with access to example-owner/example-repo and commit ${SHA.slice(0, 8)} pushed there; gh api repos/example-owner/example-repo/commits/${SHA} said: gh: No commit found for SHA: ${SHA} (HTTP 422); nothing was run`]);
    expect(unseen.order).toEqual(["gh read"]);
    const readOnly = await smoke([ORG, PROJECT, "--report-status"], world(), fakeGit(), {}, { post: { pending: refused("gh: Resource not accessible by integration (HTTP 403)") } });
    expect(readOnly.code).toBe(2);
    expect(readOnly.err).toEqual([`the status live-smoke could not be posted on ${SHA.slice(0, 8)} of example-owner/example-repo (gh: Resource not accessible by integration (HTTP 403)): gh needs the right to post commit statuses there; nothing was run`]);
    expect(readOnly.order).toEqual(["gh read", "build", "gh post pending"]);
    // nothing was made in the organisation
    expect(readOnly.w.calls).toEqual([]);
  });

  it("refuses to run without the organisation and the project (nothing of a team is in the repository)", async () => {
    for (const argv of [[], [ORG], [ORG, PROJECT, "extra"], ["--keep"]]) {
      const r = spawnSync(process.execPath, [join(cli, "scripts", "live-smoke.mjs"), ...argv], { encoding: "utf8" });
      expect(r.status, argv.join(" ")).toBe(2);
      expect(r.stdout).toBe("");
      expect(r.stderr).toContain("usage: node cli/scripts/live-smoke.mjs <organisation> <project> [--repo <name>] [--keep] [--report-status]");
    }
    expect(parseSmokeArgs([ORG, PROJECT])).toEqual({ org: ORG, project: PROJECT, repo: PROJECT, keep: false, reportStatus: false });
    expect(parseSmokeArgs([ORG, PROJECT, "--repo", "r", "--keep", "--report-status"])).toEqual({ org: ORG, project: PROJECT, repo: "r", keep: true, reportStatus: true });
    expect(() => parseSmokeArgs([ORG, PROJECT, "--repo"])).toThrow(/--repo needs a repository name/);
    expect(() => parseSmokeArgs([ORG, PROJECT, "--force"])).toThrow(/unknown option --force/);
  });

  it("runs when it is started through a symlink or junction: never an exit 0 without a run", async () => {
    const link = join(tmp("dpek-smoke-link-"), "scripts");
    symlinkSync(join(cli, "scripts"), link, "junction");
    const r = spawnSync(process.execPath, [join(link, "live-smoke.mjs")], { encoding: "utf8" });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("usage: node cli/scripts/live-smoke.mjs <organisation> <project>");
  });

  it("runs each CLI call as its own process, gives back its output and exit code, and ends a call that hangs or is interrupted", async () => {
    const dir = tmp("dpek-smoke-runner-");
    const fake = join(dir, "cli.js");
    // the arguments and the environment it got, then exit 3; "hang" waits until it is ended
    writeFileSync(fake, 'if (process.argv[2] === "hang") setInterval(() => {}, 1000); else { console.log(JSON.stringify({ args: process.argv.slice(2), home: process.env.DPEK_HOME })); console.error("a note"); process.exitCode = 3; }\n');
    const runner = cliRunner({ ...process.env, DPEK_HOME: join(dir, "home") }, fake, 20_000);
    const r = await runner.run(["status", "--json"], dir);
    expect([r.status, JSON.parse(r.stdout), r.stderr]).toEqual([3, { args: ["status", "--json"], home: join(dir, "home") }, "a note\n"]);
    const hung = runner.run(["hang"], dir);
    await new Promise((done) => setTimeout(done, 300));
    runner.stop();
    const ended = await hung;
    expect(ended.status).not.toBe(0);
    expect(ended.stderr).toBe("stopped: interrupted\n");
    const slow = await cliRunner(process.env, fake, 300).run(["hang"], dir);
    expect(slow.status).not.toBe(0);
    expect(slow.stderr).toBe("stopped after 0.3 seconds\n");
  });

  it("runs the CLI with every home in its temp folder, without the agent markers and dpek settings of the shell it is started from", async () => {
    const home = join(tmp(), "home");
    const env = isolatedEnv({ PATH: "/bin", USERPROFILE: "/u", DPEK_HOME: "/real", DPEK_POLL_MS: "1", DPEK_ADO_PAT: "pat", CLAUDECODE: "1", OPENCODE_SESSION_ID: "s", CODEX_HOME: "/real/codex" }, home, ORG);
    for (const k of ["DPEK_HOME", "DPEK_CONFIG_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME", "OPENCODE_CONFIG_DIR", "CODEX_HOME", "COPILOT_HOME", "CLAUDE_CONFIG_DIR", "DPEK_LEARN_HOME", "DPEK_COMMON_ROOTS"]) {
      expect(env[k], k).toBeDefined();
      expect(env[k]!.startsWith(home), k).toBe(true);
    }
    expect(env.DPEK_ADO_ORG).toBe(ORG);
    // the sign-in and the machine stay: az finds its login through the user's profile
    expect([env.PATH, env.USERPROFILE, env.DPEK_ADO_PAT]).toEqual(["/bin", "/u", "pat"]);
    expect([env.CLAUDECODE, env.OPENCODE_SESSION_ID, env.DPEK_POLL_MS]).toEqual([undefined, undefined, undefined]);
  });
});
