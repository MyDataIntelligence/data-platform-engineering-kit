import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { commands, main } from "../src/router.js";
import { deeperOf, optionTable, rowsFor, rowsFrom, rowsOf, SUBS, USAGES } from "../src/lib/commandTable.js";
import { formatHelp, HELP_MAX_BYTES, shortenUsageError, suggest } from "../src/lib/help.js";

// a folder without a repository: a usage error written to a journal would otherwise land in the clone that runs the tests
const here = mkdtempSync(join(tmpdir(), "dpek-help-"));

function ctx() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, ctx: { cwd: here, env: { DPEK_REPEAT_FILE: join(tmpdir(), `dpek-help-test-${process.pid}-${Math.random().toString(36).slice(2)}.json`), DPEK_COMMON_ROOTS: "none" }, fetch: fetch, out: (l: string) => out.push(l), err: (l: string) => err.push(l) } as never };
}

async function run(...argv: string[]) {
  const c = ctx();
  const code = await main(argv, c.ctx);
  return { code, out: c.out.join("\n"), err: c.err.join("\n") };
}

const bytes = (s: string) => Buffer.byteLength(s, "utf8");
const names = Object.keys(commands).filter((c) => c !== "fabric");
const src = join(__dirname, "..", "src", "commands");

/**
 * The subcommand lists the dispatchers themselves hold (`const SUBS = [...]`, `[...].includes(sub)`, `need(sub, [...])`),
 * read from their source: the table is held to them, not to itself.
 */
function dispatcherLists(): { owner: string; file: string; subs: string[] }[] {
  const PREFIX: Record<string, string> = { PR: "pr", STORY: "story", PIPELINE: "pipeline", WORKITEM: "workitem" };
  const FILE: Record<string, string> = { "wiki-update": "wiki update", "wiki-browse": "wiki browse" };
  const out: { owner: string; file: string; subs: string[] }[] = [];
  for (const f of readdirSync(src).filter((x) => x.endsWith(".ts") && !x.startsWith("fabric"))) {
    const text = readFileSync(join(src, f), "utf8");
    const base = f.replace(/\.ts$/, "");
    for (const m of text.matchAll(/(?:const ([A-Z0-9_]*SUBS) = |need\(sub, |if \(!sub \|\| !)\[([^\]]*)\]/g)) {
      const owner = (m[1] && PREFIX[m[1].split("_")[0]]) || FILE[base] || (commands[base] ? base : base.split("-")[0]);
      out.push({ owner, file: f, subs: [...m[2].matchAll(/"([a-z][a-z0-9-]*)"/g)].map((x) => x[1]) });
    }
  }
  return out;
}

describe("dpek <command> [<sub>] --help", () => {
  it.each(["hook", "hooks"])("gives only the requested %s action and its relevant options", async cmd => {
    const top = await run(cmd, "--help");
    expect(top.code).toBe(0);
    for (const sub of SUBS[cmd]) {
      const { code, out } = await run(cmd, sub, "--help");
      expect(code).toBe(0);
      expect(out).not.toBe(top.out);
      expect(out.startsWith(`dpek ${cmd} ${sub} `)).toBe(true);
      expect(out).toContain("--client");
      expect(out.includes("--project")).toBe(cmd === "hooks");
      expect(out.includes("--dry-run")).toBe(["install", "remove"].includes(sub));
      for (const flag of ["--command", "--delay"]) expect(out.includes(flag)).toBe(sub === "watch");
      expect(bytes(out)).toBeLessThan(bytes(top.out));
    }
  });

  it("every command has a row in the table, and the table names every subcommand its dispatcher lists", () => {
    expect(names.filter((n) => !USAGES[n] || !SUBS[n])).toEqual([]);
    expect(USAGES.fabric).toBeUndefined();
    const lists = dispatcherLists();
    // the lists this test must find, so a changed source pattern cannot make it pass on nothing
    expect(lists.map((l) => `${l.owner}:${l.file}`)).toEqual(expect.arrayContaining(["stories:stories.ts", "refine:refine.ts", "browse:browse.ts", "pr:pr-admin.ts", "pr:review.ts", "story:e2e.ts", "todo:todo.ts", "wiki update:wiki-update.ts"]));
    const missing = lists.filter((l) => !l.owner.includes(" ")).flatMap((l) => l.subs.filter((s) => !SUBS[l.owner]?.includes(s)).map((s) => `${l.owner} ${s} (${l.file})`));
    expect(missing).toEqual([]);
  });

  it.each(names)("%s: --help is short, and every subcommand answers --help with its own usage line", async (name) => {
    const top = await run(name, "--help");
    expect(top.code).toBe(0);
    expect(top.err).toBe("");
    expect(bytes(top.out)).toBeLessThanOrEqual(HELP_MAX_BYTES);
    expect(top.out).not.toMatch(/<sub>.*\bsub\b|\|sub\|/);
    for (const sub of SUBS[name]) {
      const one = await run(name, sub, "-h");
      expect(one.code, `${name} ${sub}`).toBe(0);
      expect(one.out, `${name} ${sub}`).not.toContain("no subcommand");
      expect(one.out.split("\n").some((l) => l.startsWith(`dpek ${name} ${sub} `) || l === `dpek ${name} ${sub}` || new RegExp(`^dpek ${name} <?[a-z|-]*\\b${sub}\\b`).test(l)), `${name} ${sub}:\n${one.out}`).toBe(true);
      expect(bytes(one.out), `${name} ${sub}`).toBeLessThanOrEqual(HELP_MAX_BYTES);
    }
  });

  it("the subcommands of wiki update and wiki browse answer with their own line", async () => {
    for (const l of dispatcherLists().filter((x) => x.owner.includes(" ")))
      for (const sub of l.subs) expect((await run(...l.owner.split(" "), sub, "--help")).out, `${l.owner} ${sub}`).toContain(`dpek ${l.owner} ${sub} `);
  });

  it("#786: refine and stories list their subcommands, and each one's flags are in its help", async () => {
    const refine = await run("refine", "--help");
    expect(refine.out).toContain("dpek refine <ask|write|show|list|context|comment|verdict|answer|request|send|take-back|approve|reopen|session> [flags]");
    expect((await run("refine", "context", "--help")).out).toContain("dpek refine context [--expand pr:<n>|story:<n>|all] [--refresh] [--budget <characters>]");
    expect((await run("stories", "list", "--help")).out).toMatch(/^dpek stories list --view mine\|sprint\|backlog \[--types a,b\] \[--search 123\|text\] \[--top 200\]\ndpek stories <sub> \[--org O\] \[--project P\] \[--team T\] \[--refresh\]/);
    expect((await run("stories", "comment", "--help")).out).toContain("dpek stories comment --id N --text-file f");
    expect((await run("pipeline", "since-green", "--help")).out).toContain("dpek pipeline since-green --run <id|link>");
    expect((await run("wiki", "update", "start", "--help")).out).toContain("dpek wiki update start --project P --wiki W");
  });

  it("fabric connections, gateways, kql and graphql answer --help with their own line, not 'unknown fabric command'", async () => {
    for (const sub of ["connections", "gateways", "kql", "graphql"]) {
      const h = await run("fabric", sub, "--help");
      expect(h.out, sub).toMatch(new RegExp(`^usage: dpek fabric ${sub} `));
    }
  });

  it("pipeline follow does not offer --json, which it does not print (status and runs do)", async () => {
    const follow = (await run("pipeline", "follow", "--help")).out.split("\n").find((l) => l.startsWith("dpek pipeline follow"))!;
    expect(follow).toContain("--timeout");
    expect(follow).not.toContain("[--json]");
    expect((await run("pipeline", "status", "--help")).out).toContain("dpek pipeline status|runs [--name P] [--branch B] [--pr <n>] [--run <id|link>] [--json]");
  });

  it("init --help is the usage, not 'Unknown option'; a sub shows only its own lines", async () => {
    expect((await run("init", "--help")).out).toMatch(/^dpek init \[--repo \.\]/);
    expect((await run("story", "refine", "--help")).out).toBe(
      'dpek story refine --id <n> --body-file story.md [--rev N] [--title "<t>"] [--attachment <file>]... [--comment-file <file>]... [--replace]\ndpek story refine with --attachment/--comment-file: {{attachment:<file name>}} and {{comment:<name without extension>}} in the text become their links; a check of the stored work item follows\ndpek story refine with the nu-straks build-up: a comment with the same heading is updated in place; someone else\'s story gets the text as a comment, --replace writes it and keeps the old text in a comment',
    );
    // the nu-straks build-up: one usage line per action
    expect((await run("story", "check", "--help")).out).toMatch(/^dpek story check --id <n> \[--json\]/);
    const start = await run("story", "start", "--help");
    expect(start.out).toContain("[--context | --work]");
    expect(start.out).toContain("can push and link a branch");
    expect(start.out).toContain("Preview with --dry-run");
    expect(start.out).toContain("Neither edits code nor opens a PR");
    expect((await run("story", "related", "--help")).out).toMatch(/^dpek story related --id <n> \[--json\]/);
    expect((await run("story", "refine-facts", "--help")).out).toMatch(/^dpek story refine-facts --id <n> \[--json\]/);
    expect((await run("story", "order", "--help")).out).toMatch(/^dpek story order --id <n> --after <m>\|--before <m> \[--json\]/);
    expect((await run("story", "build-up", "--help")).out).toMatch(/^dpek story build-up \[nu-straks\|team\] \[--json\]/);
    expect((await run("pr", "tests", "--help")).out).toContain("--from-run <build> | --from-robot <build>");
    // a command without subcommands takes a value there: its own help, not "no subcommand"
    expect((await run("explain", "pr", "--help")).out).toMatch(/^dpek explain /);
  });

  it("an unknown command or subcommand gets at most three suggestions, not the list of all", async () => {
    const a = await run("wrkitem");
    expect(a.code).toBe(2);
    expect(a.err).toBe("dpek: unknown command 'wrkitem'; did you mean: workitem? (dpek --help lists them all)");
    const b = await run("story", "refin");
    expect(b.code).toBe(1);
    expect(b.err).toBe("dpek: unknown subcommand 'refin' of dpek story; did you mean: refine, refine-facts?\nusage: dpek story refine --id <n> --body-file story.md [--rev N] [--title \"<t>\"] [--attachment <file>]... [--comment-file <file>]... [--replace]");
    expect((await run("pr", "creat", "--help")).out.split("\n")[0]).toContain("no subcommand 'creat'; did you mean: create?");
    // the placeholder of a usage text is no subcommand
    const c = await run("stories", "zzz-nope");
    expect(c.err).toContain("unknown subcommand 'zzz-nope' of dpek stories; subcommands: settings, projects,");
    expect(c.err).not.toMatch(/\bsub\b/);
  });

  it("dpek help <cmd> [sub] is <cmd> [sub] --help; a global flag before the command runs as if after it, any other option says where it goes", async () => {
    const help = await run("help", "pr", "update");
    expect(help.code).toBe(0);
    expect(help.out).toBe((await run("pr", "update", "--help")).out);
    expect((await run("help")).out).toMatch(/^dpek .*: Azure DevOps team workflows in one call\. Commands: /);
    // the to-do list of a chat: no git, no network
    const after = await run("todo", "list", "--json");
    const before = await run("--json", "todo", "list");
    expect(before).toEqual(after);
    expect(JSON.parse(before.out)).toMatchObject({ list: null });
    const other = await run("--org", "ferron-test", "pr", "list");
    expect(other.code).toBe(2);
    expect(other.err).toBe("dpek: options go after the command: dpek pr list --org ferron-test");
    expect((await run("--zz-nope")).err).toBe("dpek: options go after the command: dpek <command> --zz-nope (dpek --help lists the commands)");
  });

  it("a known subcommand is never 'unknown': its own usage message, or its lines", async () => {
    const a = await run("preflight", "accept");
    expect(a.code).toBe(1);
    expect(a.err).toBe('dpek: usage: dpek preflight accept "<read step name>"');
    const b = await run("wiki", "update", "strat");
    expect(b.err).not.toContain("unknown subcommand 'update'");
    // the action of a subcommand, too: its own usage line is passed on
    const c = await run("worktree", "groups", "remove");
    expect(c.code).toBe(1);
    expect(c.err).toBe("dpek: usage: dpek worktree groups remove <name>");
  });

  it("an action is 'unknown' only when neither the table nor the command's own message names it", async () => {
    const admin = `usage: ${(await import("../src/commands/pipeline-admin.js")).USAGE}`;
    expect(await shortenUsageError("pipeline", ["def", "lst"], admin)).toMatch(/^unknown subcommand 'lst' of dpek pipeline def; did you mean: list\?\nusage: dpek pipeline def list\|show/);
    // "timeline" is no action of def, but the message names it: the lines of def, not "unknown"
    const named = await shortenUsageError("pipeline", ["def", "timeline"], admin);
    expect(named).not.toContain("unknown");
    expect(named).toMatch(/^usage: dpek pipeline def list\|show\|create\|update\|delete/);
    // an action list the usage text does not show whole ("list|save <name> --repos a,b|remove <name>" is one word)
    expect(await shortenUsageError("worktree", ["groups", "zzz"], "usage: dpek worktree groups list|save <name> --repos a,b|remove <name>")).toBe("usage: dpek worktree groups list|save <name> --repos a,b|remove <name>");
  });

  it("the wiki flags are in the help of the page subcommands only: links, browse and the update flow refuse them", async () => {
    expect((await run("wiki", "read", "--help")).out).toContain("dpek wiki read [--wiki <name>] [--wiki-project <project>] [--project P] [--org O]");
    for (const at of [["links", "add"], ["links", "list"], ["update", "start"]]) expect((await run("wiki", ...at, "--help")).out, at.join(" ")).not.toContain("--wiki-project");
    const { options } = await optionTable();
    expect(options.wiki.read.has("--wiki-project")).toBe(true);
    expect(options.wiki.links.has("--wiki")).toBe(false);
  });

  it("wiki update --help keeps the rule that --confirmed comes only after the user's yes, next to the actions of the update flow", async () => {
    const h = await run("wiki", "update", "--help");
    expect(h.out).toContain("--confirmed after the yes");
    expect(h.out).toContain("dpek wiki update <start|read|write|diff|apply|discard|list> [flags]");
    expect(bytes(h.out)).toBeLessThanOrEqual(HELP_MAX_BYTES);
  });

  it("the subcommands agents looked up most show an example: browse file (the ref syntax), jobs update, policy create (also with a parse error)", async () => {
    const a = await run("browse", "file", "--help");
    expect(a.code).toBe(0);
    expect(a.out).toContain("dpek browse file --project P --repo R --path /file [--ref <branch|tag:T|commit:SHA>]");
    expect(a.out).toContain("example: dpek browse file --project test-project --repo test-consumer --path /src/app.py --ref commit:<sha>");
    expect((await run("jobs", "update", "--help")).out).toContain('example: dpek jobs update --job T1 --note "tests 12/12 green"');
    expect((await run("policy", "create", "--help")).out).toContain("flags: min-reviewers --count N");
    const d = await run("policy", "create", "--cout", "2");
    expect(d.code).toBe(1);
    expect(d.err).toContain("example: dpek policy create --type min-reviewers --branch main --count 2");
  });

  it("usage answers (a wrong flag or subcommand) never get the repeat suffix and never count", async () => {
    const file = join(tmpdir(), `dpek-help-usage-${process.pid}-${Math.random().toString(36).slice(2)}.json`);
    const one = () => {
      const c = ctx();
      (c.ctx as { env: Record<string, string> }).env.DPEK_REPEAT_FILE = file;
      return c;
    };
    for (let i = 0; i < 3; i++) {
      const h = one();
      expect(await main(["pr", "update", "--help"], h.ctx)).toBe(0);
      const u = one();
      expect(await main(["pr", "update", "--sectoin", "x"], u.ctx)).toBe(1);
      expect(u.err.join("\n")).not.toContain("same answer");
      const s = one();
      await main(["story", "refin"], s.ctx);
      expect(s.err.join("\n")).not.toContain("same answer");
    }
    expect(existsSync(file)).toBe(false);
  });

  it("a parse error shows the one usage line of its subcommand", async () => {
    const a = await run("pr", "update", "--sectoin", "x");
    expect(a.code).toBe(1);
    expect(a.err).toBe("dpek: Unknown option '--sectoin'\nusage: dpek pr update [--pr <url|N>] --section h (--append-text t | --append-file f | --replace-text t | --replace-file f) [--keep-rest]");
  });
  it("uses a recognised commit mode when a different flag fails to parse", async () => {
    const preview = await run("commit", "--preview", "--fiel");
    expect(preview.err).toContain("usage: dpek commit --preview");
    const selected = await run("commit", "--only", "private.py", "--ppush");
    expect(selected.err).toContain("--only <file>");
    expect(selected.err).not.toContain("private.py");
    expect(selected.err).not.toContain("--preview");
    const push = await run("commit", "--push", "--ppush");
    expect(push.code).toBe(1);
    expect(push.err).toContain('usage: dpek commit --type <type> --subject "<what changed>"');
    expect(push.err).not.toContain("--preview");
    const pr = await run("commit", "--pr", "--subject");
    expect(pr.code).toBe(1);
    expect(pr.err).toContain('usage: dpek commit --pr --subject "<what changed>"');
    expect(pr.err).toContain("--body-file");
    expect(pr.err).not.toContain("--preview");
    const set = await shortenUsageError("commit", ["--pr", "--all-repos", "--body-dir=private", "--mistake"], "Unknown option '--mistake'");
    expect(set).toContain('usage: dpek commit --pr --subject');
    expect(set).toContain("--body-dir <folder>");
    expect(set).not.toContain("private");
    const pushSet = await shortenUsageError("commit", ["--push", "--all-repos", "--mistake"], "Unknown option '--mistake'");
    expect(pushSet).toContain("usage: dpek commit --type");
    expect(pushSet).not.toContain("--body-dir");
  });

  it("keeps PR evidence syntax on a parse error in evidence mode", async () => {
    const a = await run("pr", "update", "--evidence-file=draft.md", "--evidnece-for", "AC-12");
    expect(a.code).toBe(1);
    expect(a.err).toContain('usage: dpek pr update [--pr <url|N>] --evidence-file f.md');
    expect(a.err).toContain("--evidence-for <label>");
    expect(a.err).not.toContain("--section");
  });

  it("uses only unambiguous options before the separator and never echoes payloads", async () => {
    const message = "Unknown option '--mistake'";
    const hint = (...args: string[]) => shortenUsageError("commit", args, message);
    const generic = await hint("--mistake");
    expect(await hint("--mistake", "--", "--pr")).toBe(generic);
    expect(await hint("--preview", "--pr", "--mistake")).toBe(generic);
    expect(await hint("--push", "--pr", "--mistake")).toBe(generic);
    const pr = await hint("--json", "--pr", "--body-file=tmp/private.md", "--mistake");
    expect(pr).toContain("usage: dpek commit --pr ");
    expect(pr).not.toContain("private.md");
  });
});

describe("the table holds what the dispatchers take", () => {
  // a home of its own: a command that reads its settings before its parser stops it reads these, not the developer's
  const home = join(here, "home");
  const env: Record<string, string | undefined> = { DPEK_COMMON_ROOTS: "none", DPEK_REPEAT_FILE: join(home, "repeat.json"), USERPROFILE: home, HOME: home, PATH: process.env.PATH, SystemRoot: process.env.SystemRoot };
  for (const k of ["DPEK_HOME", "DPEK_CONFIG_HOME", "DPEK_LEARN_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME", "OPENCODE_CONFIG_DIR", "CODEX_HOME", "COPILOT_HOME", "CLAUDE_CONFIG_DIR"]) env[k] = join(home, k.toLowerCase());
  beforeAll(() => {
    mkdirSync(home, { recursive: true });
    vi.stubEnv("USERPROFILE", home);
    vi.stubEnv("HOME", home);
  });
  afterAll(() => vi.unstubAllEnvs());

  /** The message a command throws for `argv`, called on its dispatcher (not through the router), with fetch and exec refused. */
  async function thrown(name: string, argv: string[]): Promise<string> {
    const refuse = () => {
      throw new Error("no network and no az in this test");
    };
    try {
      await commands[name](argv, { cwd: here, env, fetch: refuse, exec: refuse, out: () => {}, err: () => {}, sleep: async () => {} } as never);
      return "(no error)";
    } catch (e) {
      return (e as Error).message;
    }
  }

  // Every subcommand of the table (with its first deeper action), given an option no parser has: its dispatcher takes it on
  // (the parser names the option, or the command stops later) and never answers as it does to a word that is no subcommand.
  it.each(names.filter((n) => SUBS[n].length))("%s: every subcommand of the table reaches its dispatcher", async (name) => {
    const rows = (await rowsOf(name))!;
    const none = [await thrown(name, ["zz-no-sub", "--zz-nope"]), await thrown(name, ["zz-no-sub"])];
    const wrong: string[] = [];
    for (const sub of SUBS[name]) {
      const said = await thrown(name, [sub, ...deeperOf(rowsFor(rows, sub)).slice(0, 1), "--zz-nope"]);
      if (/unknown subcommand|no subcommand/.test(said) || (!said.includes("--zz-nope") && none.includes(said))) wrong.push(`${name} ${sub}: ${said.split("\n")[0]}`);
    }
    expect(wrong).toEqual([]);
  });
});

describe("help never drops a flag", () => {
  // the flags of usage lines, not of their explanations ("dpek x list   (see --y)")
  const flagsIn = (lines: string[]) => [...new Set(lines.map((l) => l.replace(/(?<=\S) {3,}\S.*$/gm, "")).join(" ").match(/--[a-z][a-z0-9-]*/g) ?? [])];

  it("wait --help names every flag and that one call waits at most 100 s", async () => {
    const h = await run("wait", "--help");
    for (const f of ["--run", "--board", "--first", "--all", "--until", "--max", "--background", "--tests", "--review", "--json"]) expect(h.out, f).toContain(f);
    expect(h.out).toContain("One call waits at most 100 s");
    expect(bytes(h.out)).toBeLessThanOrEqual(HELP_MAX_BYTES);
  });

  it("pr update compact help includes how to preserve other sections and supply evidence", async () => {
    const { code, out } = await run("pr", "update", "--help");
    expect(code).toBe(0);
    expect(bytes(out)).toBeLessThanOrEqual(HELP_MAX_BYTES);
    expect(out).toMatch(/--section .+\[--keep-rest\]/);
    expect(out).toContain("Input/result");
    expect(out).toContain("no heading");
    expect(out).toContain("--verify-head");
    expect(out).toContain("--tested-commit <sha>");
    expect(out).toContain("--all-repos: shared edits, no PR ref.");
    expect(out).toContain("Avoid concurrent edits.");
  });

  it("pr update keeps every form, errors learn its --error, browse change lists its actions; what was cut is named with the call that shows it", async () => {
    const pr = await run("pr", "update", "--help");
    for (const f of ["--section", "--remove-section", "--no-criteria", "--title", "--draft true|false", "--target"]) expect(pr.out, f).toContain(f);
    expect(pr.out).toContain("dpek pr update --help --full");
    const full = await run("pr", "update", "--help", "--full");
    expect(full.out).toContain("Changes ONE section and keeps the rest.");
    expect(full.out).toContain("does not lock the description");
    expect(full.out).toContain("--tested-commit implies --verify-head");
    expect(full.out).toContain("--evidence-for \"AC-12\"");
    expect((await run("errors", "learn", "--help")).out).toContain("--error");
    const change = await run("browse", "change", "--help");
    for (const a of ["start", "push", "apply", "list", "discard"]) expect(change.out).toMatch(new RegExp(`dpek browse change <[a-z|-]*\\b${a}\\b`));
    expect(change.out).toContain("flags of one: dpek browse change <sub> --help");
    expect((await run("browse", "change", "push", "--help")).out).toContain("dpek browse change push --id ID [--message-file M]");
  });

  it.each(names)("%s: every flag of a usage line is in the help of its command or subcommand, or of the deeper one it points to", async (name) => {
    const rows = (await rowsOf(name))!;
    const missing: string[] = [];
    // wiki --help is a list of what each subcommand does (LISTED in lib/help.ts); its flags are in each one's help
    const flagOnly = rows.filter((r) => !r.common && r.subs[0] === "");
    if (flagOnly.length && name !== "wiki") {
      const out = (await run(name, "--help")).out;
      missing.push(...flagsIn(flagOnly.map((r) => r.line)).filter((f) => !out.includes(f)).map((f) => `${name}: ${f}`));
    }
    for (const sub of SUBS[name]) {
      let out = (await run(name, sub, "--help")).out;
      const pointer = new RegExp(`dpek ${name} ${sub} <([a-z0-9|-]+)> \\[flags\\]`).exec(out);
      for (const deeper of pointer?.[1].split("|") ?? []) out += `\n${(await run(name, sub, deeper, "--help")).out}`;
      const own = rows.filter((r) => !r.common && r.subs.includes(sub)).map((r) => r.line);
      missing.push(...flagsIn(own).filter((f) => !out.includes(f)).map((f) => `${name} ${sub}: ${f}`));
    }
    expect(missing).toEqual([]);
  });
});

describe("help helpers (also for fabric)", () => {
  it("rows: one per subcommand, also the indented ones below a '<sub>' line; formatHelp: one sub, or the whole text when short, else the names", () => {
    const usage = "dpek x run --id N | list [--json]\n    lists them\ndpek x show --id N";
    const rows = rowsFrom("x", usage, ["run", "list", "show"]);
    expect(rows.map((e) => e.subs[0])).toEqual(["run", "list", "show"]);
    expect(formatHelp("x", rows, { sub: "list" })).toBe("dpek x list [--json]\n    lists them");
    expect(formatHelp("x", rows, { sub: "nope" })).toBeUndefined();
    expect(formatHelp("x", rows, { example: "dpek x run --id 1" })).toBe("dpek x run --id N\ndpek x list [--json]\n    lists them\ndpek x show --id N\nexample: dpek x run --id 1");
    const grouped = rowsFrom("y", "usage: dpek y <sub> [--org O]   (always JSON)\n  a --id N   one\n  b | c --top 5\n    more about c\n  (a note)", ["a", "b", "c"]);
    expect(grouped.map((e) => [e.subs.join(","), e.line, e.more.join("/")])).toEqual([
      ["", "dpek y <sub> [--org O]   (always JSON)", ""],
      ["a", "dpek y a --id N   one", ""],
      // the lines below "b | c" explain both
      ["b", "dpek y b", "    more about c/  (a note)"],
      ["c", "dpek y c --top 5", "    more about c/  (a note)"],
    ]);
  });

  it("a subcommand whose deeper actions do not fit: its other rows keep what fits of their text, the actions are named, a cut says so", () => {
    const flags = Array.from({ length: 12 }, (_, i) => `[--flag-${i}]`).join(" ");
    const usage = (note: string) => [`dpek z up --page P [--confirmed]   (${note})`, ...["start", "read", "write", "diff", "apply"].map((a) => `dpek z up ${a} --id ID ${flags}`)].join("\n");
    const fits = formatHelp("z", rowsFrom("z", usage("--confirmed only after the user's yes"), ["up"]), { sub: "up" })!;
    expect(fits).toBe("dpek z up --page P [--confirmed]   (--confirmed only after the user's yes)\ndpek z up <start|read|write|diff|apply> [flags]\nflags of one: dpek z up <sub> --help");
    const cut = formatHelp("z", rowsFrom("z", usage("x".repeat(600)), ["up"]), { sub: "up" })!;
    expect(cut.split("\n")).toEqual(["dpek z up --page P [--confirmed]", "dpek z up <start|read|write|diff|apply> [flags]", "flags of one: dpek z up <sub> --help", "(more: dpek z up --help --full)"]);
  });

  it("a '<a|b>' line below the rows of a and b: flags those two share, shown with each, not with their deeper actions; a first line of that form is a row", () => {
    const rows = rowsFrom("w", "dpek w read --page P\ndpek w update --page P | update start --id N\ndpek w <read|update> [--wiki W]\ndpek w <run|test> [--select S]", ["read", "update", "run", "test"]);
    expect(rows.map((r) => [r.subs.join(","), !!r.common])).toEqual([["read", false], ["update", false], ["update", false], ["read,update", true], ["run,test", false]]);
    expect(formatHelp("w", rows, { sub: "read" })).toBe("dpek w read --page P\ndpek w read [--wiki W]");
    expect(formatHelp("w", rows, { sub: "update", sub2: "start" })).toBe("dpek w update start --id N");
    expect(formatHelp("w", rows, { sub: "run" })).toBe("dpek w <run|test> [--select S]");
  });

  it("suggest: prefix, contained or close names, at most three", () => {
    expect(suggest("refin", ["show", "create", "refine", "template"])).toEqual(["refine"]);
    expect(suggest("wrkitem", Object.keys(commands))).toEqual(["workitem"]);
    expect(suggest("p", ["pr", "pipeline", "policy", "port", "probe"]).length).toBe(3);
    expect(suggest("zzz", ["pr", "story"])).toEqual([]);
    // two letters swapped is one slip of the keyboard
    expect(suggest("sohw", SUBS.story)).toEqual(["show"]);
    expect(suggest("pipelien", Object.keys(commands))).toEqual(["pipeline"]);
  });

  it("rowsOf reads every usage text without a placeholder for a subcommand", async () => {
    for (const n of names) expect(((await rowsOf(n)) ?? []).flatMap((r) => r.subs).filter((s) => s && !SUBS[n].includes(s)), n).toEqual([]);
  });
});

describe("--json is one line", () => {
  it("no command prints pretty-printed JSON to stdout (fabric excepted, it has its own owner)", async () => {
    const { readdirSync, readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const src = join(__dirname, "..", "src");
    const files = ["commands", "lib"].flatMap((d) => readdirSync(join(src, d)).filter((f) => f.endsWith(".ts") && !f.startsWith("fabric")).map((f) => join(src, d, f)));
    const pretty = files.filter((f) => /\bout\([^;]*JSON\.stringify\([^;]*,\s*(null|undefined),\s*\d\)/.test(readFileSync(f, "utf8")));
    expect(pretty).toEqual([]);
  });
});
