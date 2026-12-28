import { NEVER_TOUCH_KEY, neverTouchList } from "../lib/never-touch.js";
import { applyNeverTouchToOpencode } from "../lib/install.js";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "../lib/args.js";
import { withCommentChoice, type Ctx } from "../lib/context.js";
import { DpekError } from "../lib/errors.js";
import { repoRoot } from "../lib/git.js";
import { loadTeam, TEAM_FILE } from "../lib/team.js";
import { trace } from "../lib/trace.js";
import { detectAll } from "../lib/team-detect.js";
import { effective, parseValue, proposalYaml, questions, setKey, specOf, writeProposal, type Effective, type Question } from "../lib/team-guide.js";
import { teamLearn } from "../lib/teamLearn.js";
import { teamShow } from "../lib/teamSettings.js";
import { validateCmd, editCmd, initCmd } from "./team-settings.js";

export const TEAM_USAGE = [
  "dpek team setup [--refresh] [--json]   (detects what it can, writes a proposed team.yaml when there is none, lists only the open questions)",
  "dpek team set <key> <value>   (changes one key, keeps comments; lists: a,b)",
  "dpek team show [--missing] [--json [--no-detect]] [--repo <name>] [--refresh]   (effective values with their source; --json adds the Team settings page: which team.yaml applies, every key per repository, overrides, templates)",
  "dpek team validate [--file <team.yaml>] [--json] [--fix-typos]   (YAML errors, unknown keys and wrong values with line and fix; --fix-typos explicitly renames one unambiguous key in this repository's own file and validates again; --dry-run previews)",
  "dpek team preview --template pr|story|bug|commit [--repo <name>] [--json]   (the template filled with the data of this branch; nothing is created)",
  "dpek team edit [--template pr|story|bug|commit] [--repo <name>] [--content-file f --branch <feature/...> [--title t] [--base-commit sha] [--yes-comment]] [--json]   (where the file lives; with --content-file: a new branch and a pull request in the team repository, never main)",
  "dpek team init --from-pack [--repo <name>] [--yes-comment] | --team-repo <project>/<repo>|<folder> [--everywhere] [--json]   (create team.yaml from the team pack as a pull request, or point this set to the team repository)",
  'dpek team learn "<one sentence rule>" [--rule-file <file>] [--yes-comment] [--json]   (adds it to the team guidelines through a pull request)',
].join("\n");

const short = (v: unknown): string => {
  if (v === undefined) return "-";
  if (Array.isArray(v)) return v.map((x) => (x && typeof x === "object" ? (x as { name?: string }).name ?? "?" : String(x))).join(",");
  // a map (branches.targets): its entries, not "[object Object]"
  if (v && typeof v === "object") return Object.entries(v).map(([k, x]) => `${k}: ${x && typeof x === "object" ? "..." : String(x)}`).join(", ");
  return String(v);
};

const LABEL: Record<string, string> = {
  "azureDevOps.organization": "org",
  "azureDevOps.project": "project",
  "repositories[0].name": "repo",
  "repositories[0].defaultTarget": "target",
  "repositories[0].releaseBranches": "release",
  "pullRequest.template": "PR template",
  "workItems.storyType": "story type",
  "workItems.states.active": "start state",
  "workItems.states.finished": "finish state",
  "branches.feature": "branch pattern",
  "branches.protected": "protected",
  pipelines: "pipelines",
  "fabric.workspaces": "Fabric",
};

export function formatQuestions(qs: Question[]): string[] {
  if (!qs.length) return ["no open questions"];
  return ["ask the user, then run the command with the answer:", ...qs.map((q, i) => `${i + 1}. ${q.text} ${q.choices.join(" | ")} -> ${q.command}`)];
}

/** dpek team setup|set|show|learn */
export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const [sub, ...rest] = argv;
  if (sub === "learn") {
    const p = parse(rest, { "rule-file": { type: "string" }, "yes-comment": { type: "boolean" }, json: { type: "boolean" } }, true);
    const rule = p.values["rule-file"] ? readFileSync(p.values["rule-file"], "utf8") : p.positionals.join(" ");
    return void ctx.out(await teamLearn(withCommentChoice(ctx, p.values), { rule, json: p.values.json }));
  }
  if (sub === "set") {
    const [key, ...value] = rest;
    if (!key || !value.length) throw new DpekError("usage: dpek team set <key> <value>   (e.g. dpek team set workItems.states.active Doing)");
    // the wiki page of the known errors is one setting for every repository: outside a repository it is this PC's
    if (/^knownErrors\.wiki(Page)?$/i.test(key)) {
      let inRepo = true;
      try {
        repoRoot(ctx.cwd);
      } catch {
        inRepo = false;
      }
      if (!inRepo) {
        const { setLocalWiki } = await import("../lib/errorsWiki.js");
        return void ctx.out(`known errors wiki page on this PC, for every repository: ${setLocalWiki(ctx.env, value.join(" "))} (dpek errors wiki set does the same; dpek errors status shows it)`);
      }
    }
    const root = repoRoot(ctx.cwd);
    const v = parseValue(key, value);
    if (!existsSync(join(root, TEAM_FILE))) await setup(ctx); // the answer to a "missing team setting" also works before any team.yaml
    const r = setKey(root, key, v);
    ctx.out(`${key}: ${r.before === null || r.before === undefined ? "(not set)" : short(r.before)} -> ${short(v)} (${TEAM_FILE}; propose it with 'dpek init' or a pull request)`);
    if (key === NEVER_TOUCH_KEY && !trace.dryRun) {
      // the shell net in opencode right away (also done by dpek skills install), when opencode has dpek's config
      const list = neverTouchList({ fabric: { neverTouchWorkspaces: v } });
      const res = applyNeverTouchToOpencode(ctx.env, list);
      const done = res.filter((r) => r.action !== "skipped");
      ctx.out(`dpek never runs, writes, deletes or reads anything in ${list.join(", ")}${done.length ? `; opencode denies shell commands that name ${list.length > 1 ? "them" : "it"} (${done.length} file(s))` : ""}`);
      for (const r of res) if (r.action === "skipped" && r.reason) ctx.out(`note: ${r.reason}`);
    }
    return;
  }
  if (sub === "setup") {
    const p = parse(rest, { refresh: { type: "boolean" }, json: { type: "boolean" } });
    // a repository that already uses the team's team.yaml from the team repository gets no second, local one
    const root = repoRoot(ctx.cwd);
    if (!existsSync(join(root, TEAM_FILE)) && Object.keys(loadTeam(root)).length)
      return void ctx.out(`this repository uses the team's ${TEAM_FILE} from the team repository (dpek team init --team-repo): nothing written here; change a value there, or with dpek team set`);
    return void ctx.out((await setup(ctx, { refresh: !!p.values.refresh, json: !!p.values.json })).join("\n"));
  }
  if (sub === "validate") return validateCmd(rest, ctx);
  if (sub === "preview") {
    const p = parse(rest, { template: { type: "string" }, repo: { type: "string" }, json: { type: "boolean" } });
    const { teamPreview, parseKind } = await import("../lib/teamPreview.js");
    const r = await teamPreview(ctx, { kind: parseKind(p.values.template), repo: p.values.repo });
    if (p.values.json) return void ctx.out(JSON.stringify(r));
    ctx.out(`${r.kind} template (${r.template.source}) with the data of ${r.repo} ${r.branch}${r.title ? `
title: ${r.title.text}` : ""}

${r.markdown.trimEnd()}`);
    if (r.note) ctx.out(`
note: ${r.note}`);
    return;
  }
  if (sub === "edit") return editCmd(rest, ctx);
  if (sub === "init") return initCmd(rest, ctx);
  if (sub === "show") {
    const p = parse(rest, { missing: { type: "boolean" }, json: { type: "boolean" }, "no-detect": { type: "boolean" }, repo: { type: "string" }, refresh: { type: "boolean" } });
    if (p.values.json && !p.values.missing) {
      const page = await teamShow(ctx, { refresh: !!p.values.refresh, repo: p.values.repo });
      let compat: { values?: unknown; questions?: unknown } = {};
      if (!p.values["no-detect"]) {
        try {
          const eff = effective(loadTeam(repoRoot(ctx.cwd)), await detectAll(ctx, repoRoot(ctx.cwd)));
          compat = { values: eff, questions: questions(eff, 99) };
        } catch {
          compat = {};
        }
      }
      return void ctx.out(JSON.stringify({ ...compat, ...page }));
    }
    const root = repoRoot(ctx.cwd);
    const eff = effective(loadTeam(root), await detectAll(ctx, root));
    const qs = questions(eff, 99);
    const list = p.values.missing ? eff.filter((e) => e.source === "missing" || qs.some((q) => q.key === e.key)) : eff;
    if (p.values.json) return void ctx.out(JSON.stringify({ values: list, questions: qs }));
    for (const e of list) ctx.out(`${e.key} = ${short(e.value)}  (${sourceText(e)})`);
    if (p.values.missing && !list.length) ctx.out("nothing missing");
    return;
  }
  throw new DpekError(`usage: ${TEAM_USAGE.split("\n").map((l) => l.replace(/ {3}\(.*$/, "")).join(" | ")}`);
}

const sourceText = (e: Effective) => (e.source === "detected" ? `detected, ${e.confidence}: ${e.detail}` : e.source);

/**
 * dpek team setup (also `dpek init` without team.yaml): one compact report of what was detected, a proposed team.yaml
 * when the repository has none (never overwriting one), and only the questions dpek cannot answer itself.
 */
export async function setup(ctx: Ctx, o: { refresh?: boolean; json?: boolean; answered?: Record<string, unknown> } = {}): Promise<string[]> {
  const root = repoRoot(ctx.cwd);
  const file = join(root, TEAM_FILE);
  const had = existsSync(file);
  const team = loadTeam(root);
  const found = await detectAll(ctx, root, { refresh: o.refresh, storyType: team.workItems?.storyType });
  const eff = effective(team, found).map((e) => (o.answered && o.answered[e.key] !== undefined ? { ...e, value: o.answered[e.key], source: "team.yaml" as const } : e));
  const qs = questions(eff);
  if (!had) writeProposal(root, proposalYaml(eff));
  if (o.json) return [JSON.stringify({ file: TEAM_FILE, written: !had, values: eff, questions: qs })];
  const detected = eff
    .filter((e) => e.source === "detected" && e.confidence === "sure")
    .map((e) => `${LABEL[e.key] ?? e.key} ${short(e.value)}`)
    .join(", ");
  const lines = [
    had ? `${TEAM_FILE}: exists, kept as is` : `${TEAM_FILE}: none, wrote a proposal (not committed)`,
    `detected: ${detected || "nothing (no remote or no sign-in)"}`,
  ];
  const defaults = eff.filter((e) => e.source === "default" && !qs.some((q) => q.key === e.key) && specOf(e.key)?.ask);
  if (defaults.length) lines.push(`defaults: ${defaults.map((e) => `${LABEL[e.key] ?? e.key} ${short(e.value)}`).join(", ")}`);
  lines.push(...formatQuestions(qs));
  if (!had) lines.push("then: dpek init   (proposes the team pack as a pull request)");
  return lines;
}
