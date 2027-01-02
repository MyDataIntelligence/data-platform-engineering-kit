import { lstatSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { getPr, shortBranch, type AdoClient } from "./ado.js";
import { findStoryBranchNames } from "./branches.js";
import { repoClient, type Ctx } from "./context.js";
import { ADO_PARALLEL, pool } from "./pool.js";
import { fieldFor, fieldsToSections, htmlToMd, isAcceptanceHeading, isGap, loadStoryTemplate, storyOf } from "./story.js";
import { clientForDir, resolveRepoDirs, type RepoDir } from "./repos.js";
import { tryGit } from "./gitx.js";
import { ACCEPTANCE_FIELD } from "./fieldLayout.js";
import { emptyFor, headingsMatch, parseSections, resultKindOf } from "./templates.js";
import { currentBranch } from "./git.js";
import { refTemplateSource, resolvePrTemplate } from "./prTemplate.js";
import { looksLikeSecretFile } from "./commitLeftOut.js";
import { loadTeam, teamTargetFor, type TeamConfig } from "./team.js";
import { readWorkItem, type WorkItemRead } from "./workitems.js";
import { prLanguage } from "./language.js";
import type { Tip } from "./pipelineAdvice.js";

export const CONTEXT_FILES = 15;
const MAX_FILES_SCANNED = 20_000;
const MAX_BYTES = 150_000;
const SKIP_DIR = /(^|\/)(node_modules|dist|build|out|vendor|\.git|\.venv|__pycache__|coverage|target|bin|obj)\//;
const SKIP_FILE = /\.(png|jpe?g|gif|ico|svg|pdf|zip|gz|jar|dll|exe|woff2?|ttf|lock|min\.js|map|snap)$|(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$/i;

const STOP = new Set(
  (
    "that this with from have will should would could when then than into your their about which there these those been being also only some such more most other " +
    "must need needs want wants user users story able allow allows make makes made using used shall each every after before over under between while where what " +
    "een het dat dit van voor met niet zijn wordt worden kunnen moet moeten willen zodat omdat als dan ook naar over door bij uit gebruiker gebruikers functie nieuwe nieuw alle deze die wat waar welke"
  ).split(/\s+/),
);

export interface RankedFile {
  repo: string;
  path: string;
  score: number;
  reason: string;
}

export interface StoryContext {
  story: { id: number; type: string; state: string; title: string; url: string };
  acceptanceCriteria: string;
  prs: { id: number; title: string; status: string }[];
  branches: string[];
  keywords: string[];
  files: RankedFile[];
  pipelineReview?: string;
  pipelineAdvice?: Tip[];
  prevention?: { count: number; matched: string[] };
  work?: { onStoryBranch: boolean; runner?: string; testHeading?: string };
}

/** Hints for one checked-out repository. Do not copy command arguments, body text
 * or arbitrary instructions from a template. Creation resolves the live target again. */
export function localWorkHints(root: string, team: TeamConfig, started?: Record<string, unknown>): NonNullable<StoryContext["work"]> {
  const hints: NonNullable<StoryContext["work"]> = { onStoryBranch: false };
  if (!started || (started.resumed !== true && typeof started.base !== "string")) return hints;
  try {
    if (currentBranch(root) !== started.branch) return hints;
    hints.onStoryBranch = true;
    const cmd = (team as { tests?: { command?: string } }).tests?.command;
    const runner = typeof cmd === "string" && /^(?:python3? -m (?:unittest|pytest)|pytest|node --test|npm test|vitest|dotnet test|go test)(?=\s|$)/.exec(cmd.trim());
    if (runner) hints.runner = runner[0];
    // A reused branch can already have a PR to another target. Do not fetch it
    // or infer the template from the base that would apply to a new branch.
    if (started.created !== true || typeof started.base !== "string" || typeof started.repo !== "string" || typeof started.branch !== "string") return hints;
    const target = teamTargetFor(team, started.repo, started.branch) ?? started.base;
    const tpl = resolvePrTemplate(target, refTemplateSource(root), team);
    if (tpl) {
      const candidates = parseSections(tpl.content).sections.filter(s => resultKindOf(s.heading) === "tests");
      const title = candidates[0]?.heading;
      if (candidates.length === 1 && /^(?:(?:functional|functionele) )?(?:tests?|testen|testing|validatie|validation|verification|verificatie|test results|testresultaten)(?: \((?:optional|optioneel)\))?$/i.test(title))
        hints.testHeading = title;
    }
  } catch { /* Missing local hints must never cause a successful start to be retried. */ }
  return hints;
}

const sub = (w: string) => w.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/[^A-Za-z0-9]+/).filter(Boolean);

/** Keywords of the story: words of the title weigh 3x; identifiers are also split (camelCase, snake_case). */
export function keywordsOf(title: string, rest: string, max = 12): string[] {
  const weight = new Map<string, number>();
  const add = (text: string, w: number) => {
    for (const raw of text.match(/[A-Za-z][A-Za-z0-9_-]{2,}/g) ?? []) {
      for (const part of sub(raw)) {
        const k = part.toLowerCase();
        if (k.length < 4 || STOP.has(k) || /^\d+$/.test(k)) continue;
        weight.set(k, (weight.get(k) ?? 0) + w);
      }
    }
  };
  add(title, 3);
  add(rest, 1);
  return [...weight.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, max).map(([k]) => k);
}

const tokensOfPath = (p: string) => sub(p).map((t) => t.toLowerCase());
const kwMatchesToken = (kw: string, tok: string) => tok === kw || (tok.length >= 4 && (tok.startsWith(kw) || kw.startsWith(tok)));

export interface FileInput {
  path: string;
  /** Lowercased file text, or undefined when it is not read. */
  text?: string;
  touchedBy: string[];
}

export function scoreFile(f: FileInput, keywords: string[]): { score: number; reason: string } {
  const toks = tokensOfPath(f.path);
  const pathHits = keywords.filter((k) => toks.some((t) => kwMatchesToken(k, t)));
  const contentHits = f.text ? keywords.filter((k) => !pathHits.includes(k) && f.text!.includes(k)) : [];
  const score = 5 * pathHits.length + 2 * contentHits.length + (f.touchedBy.length ? 8 : 0);
  const reason = [
    f.touchedBy.length ? `touched by ${f.touchedBy.join(", ")}` : "",
    pathHits.length ? `path matches ${pathHits.join(", ")}` : "",
    contentHits.length ? `mentions ${contentHits.slice(0, 5).join(", ")}` : "",
  ]
    .filter(Boolean)
    .join("; ");
  return { score, reason };
}

async function prFiles(client: AdoClient, id: number): Promise<{ title: string; status: string; files: string[] } | undefined> {
  try {
    const pr = await getPr(client, id);
    const its = await client.list<{ id: number }>(`${client.repoPath()}/pullrequests/${id}/iterations`);
    const last = its.sort((a, b) => b.id - a.id)[0];
    const files: string[] = [];
    if (last) {
      const r = await client.get<{ changeEntries?: { item?: { path?: string; isFolder?: boolean } }[] }>(`${client.repoPath()}/pullrequests/${id}/iterations/${last.id}/changes`);
      for (const e of r.changeEntries ?? []) if (e.item?.path && !e.item.isFolder) files.push(e.item.path.replace(/^\//, ""));
    }
    return { title: pr.title, status: pr.status, files };
  } catch {
    return undefined; // the PR belongs to another repository
  }
}

/** The index can still list files under a directory replaced locally by a link.
 * Check each parent once per scan, including junctions, before ranking or reading a file. */
function* listFiles(dir: string): Iterable<{ path: string; size: number }> {
  const out = tryGit(dir, ["ls-files", "-z"]).out.split("\0").filter(Boolean);
  const checked = new Set(["."]);
  let scanned = 0;
  for (const path of out) {
    if (SKIP_DIR.test(path) || SKIP_FILE.test(path) || /(?:^|\/)team\.ya?ml$/i.test(path) ||
        looksLikeSecretFile(path) || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(path)) continue;
    if (++scanned > MAX_FILES_SCANNED) break;
    try {
      const parent = posix.dirname(path);
      if (!checked.has(parent)) {
        let current = ".";
        for (const part of parent.split("/")) {
          current = posix.join(current, part);
          if (checked.has(current)) continue;
          if (!lstatSync(join(dir, current)).isDirectory()) break;
          checked.add(current);
        }
        if (!checked.has(parent)) continue;
      }
      const stat = lstatSync(join(dir, path));
      if (stat.isFile()) yield { path, size: stat.size };
    } catch { /* missing or unreadable local path */ }
  }
}

function readText(dir: string, rel: string, size: number, budget: { left: number }): string | undefined {
  try {
    if (size > Math.min(MAX_BYTES, budget.left)) return undefined;
    budget.left -= size;
    const buf = readFileSync(join(dir, rel));
    if (buf.includes(0)) return undefined;
    return buf.toString("utf8").toLowerCase();
  } catch {
    return undefined;
  }
}

export async function storyContext(ctx: Ctx, o: { id: number; repos?: string[]; top?: number; json?: boolean; project?: string }): Promise<string> {
  const { root, client } = repoClient(ctx);
  const team = loadTeam(root);
  // the story may live in another project than the repository: --project, else team.yaml workItems.project
  const storyProject = o.project ?? team.workItems?.project?.trim();
  const storyClient = storyProject && storyProject.toLowerCase() !== client.remote.project.toLowerCase() ? client.forProject(storyProject) : client;
  const raw = await readWorkItem(storyClient, o.id);
  const dirs: RepoDir[] = o.repos?.length ? resolveRepoDirs(o.repos, root, team) : [{ name: client.remote.repo, dir: root }];
  const details = await collectStoryContext(ctx, raw, { id: o.id, root, client, storyClient, team, dirs, top: o.top });
  return o.json ? JSON.stringify(details.context) : formatStoryContext(details);
}

export interface StoryContextDetails {
  context: StoryContext;
  /** Filled, real story sections apart from acceptance criteria. */
  description: string;
  /** The old context view's short goal line. */
  intro?: string;
  language: string;
  multi: boolean;
}

interface CollectOpts {
  id: number;
  root: string;
  client: AdoClient;
  storyClient: AdoClient;
  team: TeamConfig;
  dirs: RepoDir[];
  top?: number;
}

/** Context from an already read work item; no second story request or mutation. */
export async function collectStoryContext(ctx: Ctx, raw: WorkItemRead, o: CollectOpts): Promise<StoryContextDetails> {
  const { root, client, storyClient, team, dirs } = o;
  const story = storyOf(storyClient, o.id, { ...raw, fields: raw.fields ?? {} });
  const heads = parseSections(loadStoryTemplate(root, team)).sections.map((s) => s.heading);
  const isCriteria = (heading: string) => isAcceptanceHeading(heading) || fieldFor(team, heading) === ACCEPTANCE_FIELD;
  // A local template need not mention the separate ADO criteria field.
  if (!heads.some(isCriteria)) heads.push("Acceptance criteria");
  const sections = fieldsToSections(team, story.fields, heads);
  // the story's own words: the template's headings, an empty section's text and hints like <the user> are the same in every story
  const empty = emptyFor(team, team.workItems?.emptySection);
  const filled = sections.filter((s) => !isGap(s.body, empty));
  const ac = (filled.find((s) => isCriteria(s.heading)) ??
    filled.find((s) => headingsMatch(s.heading, "Acceptance criteria") || headingsMatch(s.heading, "Acceptatiecriteria")))?.body.trim() ?? "";
  // A local template can omit Description even though the work item has a
  // real preamble. Include those words too; never replace actual story text
  // with the template's prompts.
  const preamble = parseSections(htmlToMd(String(story.fields["System.Description"] ?? ""))).preamble;
  const hasPreamble = preamble && !isGap(preamble, empty) && !filled.some((s) => s.body.trim() === preamble);
  const rest = [...(hasPreamble ? [preamble] : []), ...filled.map((s) => s.body.replace(/<[^<>\n]*>/g, " "))].join("\n");
  const keywords = keywordsOf(story.title, rest);
  const topic = story.title + "\n" + rest;
  const pipelineWork = /\b(?:azure(?: devops)? pipelines?|ado pipelines?|ci\s*\/\s*cd|(?:ci|cd|yaml)[ _-]?pipelines?|pipelines?[ _-]?(?:ya?ml|aanpassingen?|wijzigingen?|changes?|refs?|templates?|branches?)|deploy(?:ments?|s)? (?:groeperen|grouping)|deployment jobs?|resources\.repositories|azure-pipelines?\.ya?ml)\b/i.test(topic);
  const candidates: RankedFile[] = [];

  const prIds = new Set<number>();
  const linkedBranches = new Set<string>();
  for (const rel of raw.relations ?? []) {
    if (rel.rel !== "ArtifactLink") continue;
    let u: string;
    try {
      u = decodeURIComponent(rel.url);
    } catch {
      continue; // a malformed artifact link is not a reason to lose the story text
    }
    const pm = /PullRequestId\/.*?(\d+)$/i.exec(u);
    if (pm) prIds.add(Number(pm[1]));
    const bm = /Git\/Ref\/.*?GB(.+)$/i.exec(u);
    if (bm) linkedBranches.add(bm[1]);
  }

  const linkedPrs = [...prIds];
  const prs: StoryContext["prs"] = [];
  const ranked: RankedFile[] = [];
  const seenPr = new Set<number>();
  const budget = { left: 80_000_000 };
  for (const r of dirs) {
    const rc = r.dir === root ? client : clientForDir(ctx, r.dir);
    const touched = new Map<string, string[]>();
    // the linked pull requests side by side (each its PR, iterations and changes one after the other); used in link order
    const infos = await pool(linkedPrs, ADO_PARALLEL, (id) => prFiles(rc, id));
    for (const [i, id] of linkedPrs.entries()) {
      const info = infos[i];
      if (!info) continue;
      if (!seenPr.has(id)) (seenPr.add(id), prs.push({ id, title: info.title, status: info.status }));
      for (const f of info.files) touched.set(f, [...(touched.get(f) ?? []), `PR !${id}`]);
    }
    for (const b of new Set([...linkedBranches, ...findStoryBranchNames(r.dir, o.id)])) {
      const base = tryGit(r.dir, ["rev-parse", "--verify", "--quiet", `origin/${b}`]).ok ? `origin/${b}` : tryGit(r.dir, ["rev-parse", "--verify", "--quiet", b]).ok ? b : "";
      if (!base) continue;
      const def = tryGit(r.dir, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]).out.replace(/^origin\//, "") || "main";
      const diff = tryGit(r.dir, ["diff", "--name-only", `origin/${def}...${base}`]);
      for (const f of diff.ok ? diff.out.split("\n").filter(Boolean) : []) {
        const label = `branch ${shortBranch(b)}`;
        if (!(touched.get(f) ?? []).includes(label)) touched.set(f, [...(touched.get(f) ?? []), label]);
      }
    }
    for (const { path, size } of listFiles(r.dir)) {
      const t = touched.get(path) ?? [];
      const text = keywords.length && budget.left > 0 ? readText(r.dir, path, size, budget) : undefined;
      const { score, reason } = scoreFile({ path, text, touchedBy: t }, keywords);
      if (pipelineWork && /\.ya?ml$/i.test(path) && (score > 0 || /(?:^|\/)(?:\.azuredevops|ci(?:cd)?|cd|pipelines?)\/|pipeline/i.test(path)))
        candidates.push({ repo: r.name, path, score, reason });
      if (score > 0) ranked.push({ repo: r.name, path, score, reason });
    }
  }
  ranked.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  const files = ranked.slice(0, o.top ?? CONTEXT_FILES);

  const result: StoryContext = {
    story: { id: story.id, type: story.type, state: story.state, title: story.title, url: story.url },
    acceptanceCriteria: ac,
    prs,
    branches: [...linkedBranches],
    keywords,
    files,
  };
  if (pipelineWork) {
    result.pipelineReview = "Use the pipeline skill. Check the entry YAML, templates and branch refs with dpek pipeline refs --file <yaml> and dpek pipeline advise --file <yaml>. Explain the relevant trade-off. Validate requested changes. Preserve approvals and branch policies.";
    const { localTips, pickTips } = await import("./pipelineAdvice.js");
    const ordered = candidates.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
    const named = ordered.filter(f => topic.toLowerCase().includes(f.path.toLowerCase()));
    const shortlist = (named.length ? named : ordered).slice(0, 30);
    const tips = pickTips(dirs.flatMap(r =>
      localTips(r.dir, shortlist.filter(f => f.repo === r.name).map(f => f.path))
        .map(t => dirs.length > 1 ? { ...t, file: r.name + "/" + t.file } : t)));
    if (tips.length) result.pipelineAdvice = tips;
  }
  // Story context may be reused elsewhere. Only expose matching words already in the story.
  try {
    const {preventionHint}=await import("./prevention.js");
    const hint=preventionHint(ctx.env,[story.title,...keywords].join(" "));
    if(hint) result.prevention=hint;
  } catch { /* local knowledge may be unavailable */ }
  const goal = filled.find((s) => /^(?:description|omschrijving|beschrijving|user story|gebruikersverhaal|doel|goal|context)$/i.test(s.heading.trim()));
  const intro = goal?.body.replace(/<!--[^]*?-->/g, "").replace(/\s+/g, " ").trim();
  const descriptionSections = filled
    .filter((s) => !isCriteria(s.heading) && !headingsMatch(s.heading, "Acceptance criteria") && !headingsMatch(s.heading, "Acceptatiecriteria"))
    .map((s) => {
      const body = s.body.replace(/<!--[^]*?-->/g, "").trim();
      return body ? `## ${s.heading}\n${body}` : "";
    })
    .filter(Boolean);
  if (hasPreamble) descriptionSections.unshift(`## Description\n${preamble}`);
  const description = descriptionSections.join("\n\n");
  return { context: result, description, intro, language: prLanguage(team), multi: dirs.length > 1 };
}

/** The standalone view retains its compact goal line. The start view includes the real story sections and no repeated heading. */
export function formatStoryContext(details: StoryContextDetails, start?: { branches: string[] }): string {
  const { context: result, description, intro, language, multi } = details;
  const { story, acceptanceCriteria: ac, prs, keywords, files } = result;
  const L = start ? [story.url] : [`Story ${story.id} [${story.type}, ${story.state}] ${story.title}`, story.url];
  if (start) {
    if (description) L.push("", "Story text:", description);
  } else if (intro) {
    L.push(`Story text: ${intro.length > 300 ? intro.slice(0, 299) + "…" : intro}`);
  }
  L.push(`PR language: ${language}`);
  const topic = result.prevention ? `"${result.prevention.matched.join(" ")}"` : "<topic>";
  const guidance = `dpek guidelines show --paths <files> --prevent ${topic}`;
  if (result.prevention && !result.work?.onStoryBranch) {
    const n = result.prevention.count;
    L.push(`Before editing, check the rules and ${n} local ${n === 1 ? "match" : "matches"} together with ${guidance}`);
  }
  L.push("", "Acceptance criteria:", ac || "(none written)");
  if (result.pipelineReview) {
    L.push("", result.pipelineReview);
    for (const t of result.pipelineAdvice ?? [])
      L.push(`- ${t.file}:${t.line} · ${t.evidence} ${t.suggestion} ${t.verify}`);
  }
  if (prs.length) L.push("", "Linked PRs:", ...prs.map((p) => `- !${p.id} [${p.status}] ${p.title}`));
  const otherBranches = start ? result.branches.filter((b) => !start.branches.includes(b)) : result.branches;
  if (otherBranches.length) L.push("", "Linked branches:", ...otherBranches.map((b) => `- ${b}`));
  if (result.work) {
    L.push("", `Relevant paths: ${files.map(f => multi ? `${f.repo}/${f.path}` : f.path).join(", ") || "(inspect repository)"}`);
    const { onStoryBranch, runner, testHeading } = result.work;
    if (!onStoryBranch) L.push("Verify the story branch before editing in each repository.");
    else {
      // Only chain on a known summary format. A wrapper such as npm test can run any test tool.
      const strict = runner && /^(?:python3? -m (?:unittest|pytest)|pytest|node --test|vitest)$/.test(runner);
      const tests = runner ? `dpek test changed --run --brief${strict ? " --require-pass" : ""} (configured runner: ${runner})` : "focused tests";
      const sequence = "Run the example in a separate successful shell.";
      // --work requests context. A start-only request still ends at branch setup.
      L.push('Setup only ("begin aan", "start", "klaarzetten")? STOP. Report branch and state. No file edits.',
        `Implement locally only if the user requested code changes. Read code and ${guidance} in one shell call.`,
        `Keep existing tests. Test boundary behavior separately. Run ${tests}. Verify required tests ran. Fix failures and retest. Run exact examples inline on final code. Print inputs and results. Check Git status, staged and unstaged diffs together. ${sequence}`);
      if (testHeading && !multi && start?.branches.length === 1) {
        L.push("Only on request for a PR with local changes. Use these steps for one repo, same branch and target, all edits tested and in scope. Otherwise, or for dbt or custom options, use the pr skill.",
          `In one shell call, first write a regular file outside the repo. For its content, start with "## ${testHeading}", then reuse observed inputs and outputs only for unchanged code. Redact secrets. Omit unit tests and logs.`,
          'Only if writing succeeded, run dpek commit --pr --subject "<what>" --summary-text "<why>" --body-file <path>',
          "Exit 5? Ask for an explicit choice per the pr skill. Unclear result? Check before retrying.");
      } else {
        L.push("Only on request for a PR, verify the test heading with the pr skill.");
      }
      L.push("Separate comments need an explicit request.");
    }
    return L.join("\n");
  }
  L.push("", `Keywords: ${keywords.join(", ") || "(none)"}`, "", `Most relevant files (top ${files.length}, no contents):`);
  if (!files.length) L.push("(no file matched; read the repository map with your own tools)");
  files.forEach((f, i) => L.push(`${String(i + 1).padStart(2)}. ${multi ? `${f.repo}:` : ""}${f.path}  (${f.reason})`));
  return L.join("\n");
}
