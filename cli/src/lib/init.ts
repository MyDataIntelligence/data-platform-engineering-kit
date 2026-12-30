import { refTemplateSource } from "./prTemplate.js";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parse } from "yaml";
import { repoClientAt, type Ctx } from "./context.js";
import { DpekError } from "./errors.js";
import { git, hasRef, pushIfNeeded, repoRoot } from "./git.js";
import { fallbackTarget } from "./target.js";
import { listFiles, packRoot, readPackFile } from "./pack.js";
import { createPr } from "./pr.js";
import { sonarBeforePublish } from "./sonar.js";
import { trace } from "./trace.js";
import { agentsBlock, detectAreas, GUIDELINES_DIR, instructionFile, instructionsReadme, planAgentsMd, starterInstruction, starterTopics, trackedFiles } from "./initExtras.js";
import { readUtf8, TEAM_FILE } from "./team.js";
import { setup } from "../commands/team.js";
import { PROPOSAL_MARK, setKey } from "./team-guide.js";
import { resolveTemplate } from "./templates.js";

export type Language = "nl" | "en";
// feature/: the only prefixes dpek uses in a team's repository are those of branches.allowedPrefixes (feature, hotfix, release)
export const PACK_BRANCH = "feature/dpek-team-pack";
export const GUIDELINES_BRANCH = "feature/dpek-guidelines";
export const STORY_TEMPLATE = ".agents/skills/_shared/assets/story-template.md";
export const COMMIT_TEMPLATE = ".agents/skills/_shared/assets/commit-template.txt";
export const PR_TEMPLATE = ".azuredevops/pull_request_template.md";

export interface InitOpts {
  repo?: string;
  noPr?: boolean;
  language?: string;
  /** Also write the slash commands into the repository (.opencode/command, .github/prompts); by default only team knowledge goes in. */
  intoRepo?: boolean;
  /** Skip the .github/instructions skeletons. */
  noInstructions?: boolean;
  /** Skip the AGENTS.md block. */
  noAgentsMd?: boolean;
}

export interface Planned {
  path: string;
  content: string;
  /** The file exists: this is its new content (a dpek block appended), written only for AGENTS.md. */
  append?: boolean;
  /** With `append`: the block aihub (Data Platform Engineering Kit's old name) wrote there was replaced by Data Platform Engineering Kit's. */
  replaced?: boolean;
  /** The untracked team.yaml proposal of `dpek team setup`: committed as it is. */
  proposal?: boolean;
}

export interface InitResult {
  created: string[];
  /** existing files that got a dpek block appended (AGENTS.md) */
  updated: string[];
  /** those of `updated` where the block of aihub (Data Platform Engineering Kit's old name) was replaced by Data Platform Engineering Kit's */
  replaced?: string[];
  skipped: { path: string; reason: string }[];
  branch?: string;
  pr?: string;
  /** No team.yaml yet and open questions: the setup report, nothing else was done. */
  questions?: string[];
  /** what the user still does by hand */
  hints?: string[];
}

export function parseLanguage(v: string | undefined): Language {
  if (!v) return "en";
  if (v === "nl" || v === "en") return v;
  throw new DpekError(`--language must be nl or en, not '${v}'`);
}

/** The team pack files (the single source: team-pack/ in the repository, pack/team-pack in the npm package). */
export function teamPackDir(): string {
  return join(packRoot(), "team-pack");
}

/** Where Azure DevOps already finds a PR template for the target branch, or undefined. */
export function existingPrTemplate(root: string, target: string): string | undefined {
  return resolveTemplate(target, refTemplateSource(root))?.path;
}

/** Everything `dpek init` would like to have in the repository (before skipping what exists). */
export function planFiles(root: string, o: { target: string; language: Language; intoRepo?: boolean; teamYaml: string; noInstructions?: boolean; noAgentsMd?: boolean }): { plan: Planned[]; skips: Record<string, string> } {
  const pack = packRoot();
  const dir = teamPackDir();
  const en = o.language === "en";
  // team-pack holds Dutch files and `name.en.ext` English variants; the repository gets the plain name either way
  const read = (rel: string) => {
    const enRel = rel.replace(/(\.[^./]+)$/, ".en$1");
    return readPackFile(join(dir, en && existsSync(join(dir, enRel)) ? enRel : rel));
  };
  const found = existingPrTemplate(root, o.target);
  const plan: Planned[] = [
    { path: TEAM_FILE, content: o.teamYaml, proposal: true },
    { path: STORY_TEMPLATE, content: read(STORY_TEMPLATE) },
    { path: COMMIT_TEMPLATE, content: read(COMMIT_TEMPLATE) },
  ];
  if (!found) plan.push({ path: PR_TEMPLATE, content: read(PR_TEMPLATE) });  if (o.intoRepo) {
    for (const f of listFiles(join(pack, "commands", "opencode"))) {
      plan.push({ path: `.opencode/command/${f}`, content: readPackFile(join(pack, "commands", "opencode", f)) });
    }
    for (const f of listFiles(join(pack, "commands", "copilot"))) {
      plan.push({ path: `.github/prompts/${f}`, content: readPackFile(join(pack, "commands", "copilot", f)) });
    }
  }
  const skips: Record<string, string> = found ? { [PR_TEMPLATE]: `a pull request template already exists (${found})` } : {};
  if (!o.noInstructions) {
    const files = trackedFiles(root);
    const starters = starterTopics(files);
    // a file type with a starter guideline gets that (rules plus the instruction that links to it), the others an empty skeleton
    for (const a of detectAreas(files)) if (a.key !== "python" || !starters.some((t) => t.key === "python")) plan.push(instructionFile(a, o.language));
    plan.push(...starterPlan(files, o.language));
    plan.push(instructionsReadme(o.language));
  }
  if (!o.noAgentsMd) {
    const prTemplate = found && !found.includes("/branches/") ? found : PR_TEMPLATE;
    const a = planAgentsMd(root, agentsBlock(o.language, { prTemplate, teamFile: TEAM_FILE, instructions: !o.noInstructions, pullRequestGuideline: !o.noInstructions }));
    if ("skip" in a) skips["AGENTS.md"] = a.skip;
    else plan.push({ path: "AGENTS.md", content: a.content, append: a.append, ...(a.replaced ? { replaced: true } : {}) });
  }
  return { plan, skips };
}

/** The starter guidelines for `topics` (default: those the repository's files call for), each with its instruction. */
export function starterPlan(files: string[], language: Language, only?: string[]): Planned[] {
  const dir = teamPackDir();
  const en = language === "en";
  const out: Planned[] = [];
  for (const t of starterTopics(files, only)) {
    const rel = `${GUIDELINES_DIR}/${t.key}.md`;
    const enRel = rel.replace(/\.md$/, ".en.md");
    out.push({ path: rel, content: readPackFile(join(dir, en && existsSync(join(dir, enRel)) ? enRel : rel)) });
    if (t.instruction !== false) out.push(starterInstruction(t, files, language));
  }
  return out;
}

/** Write planned files that do not exist yet; never touches an existing file. */
export function writePlanned(root: string, plan: Planned[], skipExtra: Record<string, string> = {}): InitResult {
  const res: InitResult = { created: [], updated: [], skipped: [] };
  for (const [path, reason] of Object.entries(skipExtra)) res.skipped.push({ path, reason });
  for (const p of plan) {
    const abs = join(root, p.path);
    if (existsSync(abs) && !p.append && !p.proposal) {
      res.skipped.push({ path: p.path, reason: "exists" });
      continue;
    }
    if (trace.dryRun) trace.plan(`would write ${abs}`);
    else if (!(p.proposal && existsSync(abs))) {
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, p.content, "utf8");
    }
    (p.append ? res.updated : res.created).push(p.path);
    if (p.append && p.replaced) (res.replaced ??= []).push(p.path);
  }
  return res;
}

/** The files for the pull request text: a folder with more than 6 of them (the slash commands) is one line, so every new command does not make the text longer than Azure DevOps takes. */
function byFolder(files: string[], nl: boolean): string[] {
  const dir = (f: string) => f.slice(0, f.lastIndexOf("/") + 1);
  const count = new Map<string, number>();
  for (const f of files) count.set(dir(f), (count.get(dir(f)) ?? 0) + 1);
  const many = (f: string) => dir(f) !== "" && count.get(dir(f))! > 6;
  return [...new Set(files.map((f) => (many(f) ? `${dir(f)} (${count.get(dir(f))} ${nl ? "bestanden" : "files"})` : f)))];
}

function prBody(language: Language, r: InitResult): string {
  const nl = language === "nl";
  const list = (xs: string[]) => (xs.length ? xs.map((x) => `- \`${x}\``).join("\n") : nl ? "- geen" : "- none");
  return [
    `## ${nl ? "Samenvatting" : "Summary"}`, // the first heading of the bundled PR templates, so the text lands in the template instead of an extra section
    "",
    nl
      ? "Voorstel van `dpek init` voor het teampakket: teambestand, sjablonen, instructieskeletten en een AGENTS.md-blok. Bestaande bestanden zijn niet aangepast (AGENTS.md krijgt alleen een dpek-blok als er nog geen dpek-regel in staat). Controleer de waarden in `team.yaml` voor het mergen."
      : "Proposal from `dpek init` for the team pack: team file, templates, instruction skeletons and an AGENTS.md block. Existing files were not changed (AGENTS.md only gets a dpek block when it has no dpek line). Check the values in `team.yaml` before merging.",
    "",
    nl ? "Aangemaakt:" : "Created:",
    list(byFolder(r.created, nl)),
    "",
    ...(r.updated.length ? [r.replaced?.length ? (nl ? "Bijgewerkt (het blok van aihub vervangen door het dpek-blok, de rest ongewijzigd):" : "Updated (the block of aihub replaced by the dpek block, the rest unchanged):") : nl ? "Bijgewerkt (dpek-blok toegevoegd, de rest ongewijzigd):" : "Updated (dpek block appended, the rest unchanged):", list(r.updated), ""] : []),
    nl ? "Overgeslagen (bestond al):" : "Skipped (already existed):",
    list(r.skipped.map((s) => s.path)),
    "",
  ].join("\n");
}

export async function runInit(ctx: Ctx, o: InitOpts): Promise<InitResult> {
  parseLanguage(o.language);
  const root = repoRoot(resolve(ctx.cwd, o.repo ?? "."));
  const target = fallbackTarget(root);
  const teamPath = join(root, TEAM_FILE);
  // the pack branch of an earlier run whose pull request was not made: only the pull request is left to do
  const earlier = o.noPr ? undefined : earlierBranch(root, PACK_BRANCH, PACK_SUBJECT);
  if (earlier) return resumePr(ctx, root, PACK_BRANCH, PACK_SUBJECT, target, "dpek init", (r) => prBody(parseLanguage(o.language ?? branchLanguage(root, earlier.ref)), r), earlier);
  if (!existsSync(teamPath)) {
    // no team.yaml: the guided setup first; the pack follows once nothing is left to ask
    const lines = await setup({ ...ctx, cwd: root }, { answered: o.language ? { language: o.language } : undefined });
    if (lines.some((l) => /^\d+\. /.test(l))) return { created: [], updated: [], skipped: [], questions: lines };
  }
  let text = existsSync(teamPath) ? readUtf8(teamPath) : "";
  // an untracked proposal of `dpek team setup` goes into the pack as it is; any other existing team.yaml is never touched
  const isProposal = text.startsWith(PROPOSAL_MARK) && !git(root, ["ls-files", "--", TEAM_FILE], { allowFail: true }).trim();
  let teamLang = (parse(text || "{}") as { language?: string } | null)?.language;
  // the proposal left the language open: the one given here goes into it, so the pack's team.yaml carries it
  if (isProposal && o.language && teamLang !== "nl" && teamLang !== "en") {
    setKey(root, "language", parseLanguage(o.language));
    text = trace.dryRun ? text : readUtf8(teamPath);
    teamLang = parseLanguage(o.language);
  }
  const proposal = isProposal ? text : "";
  // the templates are written in the team language: it is asked, never assumed
  if (!o.language && teamLang !== "nl" && teamLang !== "en")
    return { created: [], updated: [], skipped: [], questions: ["1. Language of stories, PR text and comments? nl | en -> dpek team set language nl", "then: dpek init"] };
  const language = parseLanguage(o.language ?? (teamLang === "nl" ? "nl" : undefined));
  return writeOrPr(ctx, root, o, { target, language, teamYaml: proposal });
}

async function writeOrPr(ctx: Ctx, root: string, o: InitOpts, base: { target: string; language: Language; teamYaml: string }): Promise<InitResult> {
  const { target, language } = base;
  const info = { ...base, intoRepo: !!o.intoRepo, noInstructions: !!o.noInstructions, noAgentsMd: !!o.noAgentsMd };
  const filter = (p: { plan: Planned[]; skips: Record<string, string> }) => (base.teamYaml ? p : { ...p, plan: p.plan.map((x) => (x.path === TEAM_FILE ? { ...x, proposal: false } : x)) });

  if (o.noPr) {
    const p = filter(planFiles(root, info));
    return writePlanned(root, p.plan, p.skips);
  }

  const original = git(root, ["rev-parse", "--abbrev-ref", "HEAD"]).trim();
  if (writesSomething(root, filter(planFiles(root, info)).plan)) await readyForPr(ctx, root, PACK_BRANCH, "dpek init --no-pr");
  const back = () => {
    if (original !== "HEAD") git(root, ["switch", original], { allowFail: true });
  };
  if (hasRef(root, `refs/heads/${PACK_BRANCH}`) || git(root, ["ls-remote", "--heads", "origin", PACK_BRANCH], { allowFail: true }).trim()) {
    throw new DpekError(`branch '${PACK_BRANCH}' already exists; merge or delete it first, or run 'dpek init --no-pr'`);
  }
  git(root, ["switch", "-c", PACK_BRANCH, hasRef(root, `origin/${target}`) ? `origin/${target}` : "HEAD"]);
  try {
    const p = filter(planFiles(root, info));
    const result = writePlanned(root, p.plan, p.skips);
    result.branch = PACK_BRANCH;
    const touched = [...result.created, ...result.updated];
    if (!touched.length) {
      back();
      git(root, ["branch", "-D", PACK_BRANCH], { allowFail: true });
      result.branch = undefined;
      return result;
    }
    git(root, ["add", "--", ...touched]);
    git(root, ["commit", "-m", PACK_SUBJECT, "--", ...touched]);
    result.pr = await openPr(ctx, root, PACK_BRANCH, PACK_SUBJECT, prBody(language, result), target, "dpek init");
    back();
    return result;
  } catch (e) {
    back();
    throw e;
  }
}

/** The pull request guideline has no instruction: AGENTS.md links to it. Without that link, say which line to add. */
function linkHint(root: string, r: InitResult): InitResult {
  const pr = `${GUIDELINES_DIR}/pull-requests.md`;
  const agents = join(root, "AGENTS.md");
  const linked = existsSync(agents) && readUtf8(agents).includes(pr);
  if (r.created.includes(pr) && !linked) r.hints = [`add to AGENTS.md: "- Pull requests: [pull request guidelines](${pr})." (AGENTS.md links to it; it has no instruction)`];
  return r;
}

/**
 * dpek guidelines init: the generic starter guidelines for the topics this repository has (or `only`), each with its
 * instruction; never overwrites a file. A pull request on feature/dpek-guidelines, or with `noPr` only the files.
 */
export async function runGuidelinesInit(ctx: Ctx, o: { repo?: string; noPr?: boolean; language?: string; only?: string[] }): Promise<InitResult> {
  const root = repoRoot(resolve(ctx.cwd, o.repo ?? "."));
  const teamPath = join(root, TEAM_FILE);
  const teamLang = existsSync(teamPath) ? (parse(readUtf8(teamPath) || "{}") as { language?: string } | null)?.language : undefined;
  if (!o.language && teamLang !== "nl" && teamLang !== "en")
    return { created: [], updated: [], skipped: [], questions: ["1. Language of the guidelines? nl | en -> dpek team set language nl (or pass --language)", "then: dpek guidelines init"] };
  const language = parseLanguage(o.language ?? teamLang);
  const files = trackedFiles(root);
  let plan: Planned[];
  try {
    plan = starterPlan(files, language, o.only);
  } catch (e) {
    throw new DpekError((e as Error).message);
  }
  if (o.noPr) return linkHint(root, writePlanned(root, plan));
  const target = fallbackTarget(root);
  // the branch of an earlier run whose pull request was not made: only the pull request is left to do
  const earlier = earlierBranch(root, GUIDELINES_BRANCH, GUIDELINES_SUBJECT);
  if (earlier) return resumePr(ctx, root, GUIDELINES_BRANCH, GUIDELINES_SUBJECT, target, "dpek guidelines init", (r) => guidelinesBody(language, r), earlier);
  const original = git(root, ["rev-parse", "--abbrev-ref", "HEAD"]).trim();
  if (writesSomething(root, plan)) await readyForPr(ctx, root, GUIDELINES_BRANCH, "dpek guidelines init --no-pr");
  if (hasRef(root, `refs/heads/${GUIDELINES_BRANCH}`) || git(root, ["ls-remote", "--heads", "origin", GUIDELINES_BRANCH], { allowFail: true }).trim())
    throw new DpekError(`branch '${GUIDELINES_BRANCH}' already exists; merge or delete it first, or run 'dpek guidelines init --no-pr'`);
  git(root, ["switch", "-c", GUIDELINES_BRANCH, hasRef(root, `origin/${target}`) ? `origin/${target}` : "HEAD"]);
  const back = () => {
    if (original !== "HEAD") git(root, ["switch", original], { allowFail: true });
  };
  try {
    const result = writePlanned(root, plan);
    linkHint(root, result);
    if (!result.created.length) {
      back();
      git(root, ["branch", "-D", GUIDELINES_BRANCH], { allowFail: true });
      return result;
    }
    result.branch = GUIDELINES_BRANCH;
    git(root, ["add", "--", ...result.created]);
    git(root, ["commit", "-m", GUIDELINES_SUBJECT, "--", ...result.created]);
    result.pr = await openPr(ctx, root, GUIDELINES_BRANCH, GUIDELINES_SUBJECT, guidelinesBody(language, result), target, "dpek guidelines init");
    back();
    return result;
  } catch (e) {
    back();
    throw e;
  }
}

export function reportInit(r: InitResult): string[] {
  if (r.questions) return [...r.questions.filter((l) => !l.startsWith("then:")), "then run 'dpek init' again: it proposes the team pack as a pull request"];
  const lines = [
    ...r.created.map((p) => `created  ${p}`),
    ...r.updated.map((p) => `updated  ${p} (${r.replaced?.includes(p) ? "the block of aihub replaced by the dpek block" : "dpek block appended"})`),
    ...r.skipped.map((s) => `skipped  ${s.path} (${s.reason})`),
  ];
  if (!r.created.length && !r.updated.length) lines.push("nothing to create: the team pack is already in place");
  lines.push(...(r.hints ?? []));
  if (r.pr) lines.push(r.pr);
  else if ((r.created.length || r.updated.length) && !r.branch) lines.push("files written, no pull request (--no-pr): review, commit and push them yourself");
  return lines;
}

const PACK_SUBJECT = "chore: dpek team pack";
const GUIDELINES_SUBJECT = "chore: dpek starter guidelines";

function guidelinesBody(language: Language, result: InitResult): string {
  const nl = language === "nl";
  return [
    `## ${nl ? "Samenvatting" : "Summary"}`,
    "",
    nl
      ? "Generieke richtlijnen van `dpek guidelines init`, met per onderwerp een instructie die de bestanden kiest. Vul de `TODO:`-plekken in met wat alleen het team weet (helpers, mappen, labels) en schrap wat niet bij jullie past. Bestaande bestanden zijn niet aangepast."
      : "Generic guidelines from `dpek guidelines init`, each with an instruction that selects its files. Fill in the `TODO:` places with what only the team knows (helpers, folders, labels) and delete what does not fit. Existing files were not changed.",
    "",
    nl ? "Aangemaakt:" : "Created:",
    ...result.created.map((x) => `- \`${x}\``),
    "",
    ...(result.skipped.length ? [nl ? "Overgeslagen (bestond al):" : "Skipped (already existed):", ...result.skipped.map((s) => `- \`${s.path}\``), ""] : []),
  ].join("\n");
}

interface BranchPr {
  pullRequestId: number;
  status?: string;
  lastMergeSourceCommit?: { commitId: string };
}

/**
 * Before a branch is made for a pull request: origin is an Azure DevOps repository and the sign-in works (one read of the
 * open pull requests of the branch); an open one means the branch is proposed already. Nothing is made when this fails.
 * `all` also returns the closed ones, for a rerun that goes on from an earlier branch.
 */
async function readyForPr(ctx: Ctx, root: string, branch: string, noPr: string, status: "active" | "all" = "active"): Promise<{ prs: BranchPr[]; url: (id: number) => string } | undefined> {
  // a dry run makes nothing that could be left half-done
  if (trace.dryRun) return undefined;
  let client;
  try {
    client = repoClientAt(ctx, root).client;
  } catch (e) {
    throw new DpekError(`this opens a pull request in Azure DevOps and origin is not an Azure DevOps repository (${(e as Error).message.split("\n")[0]}): run '${noPr}' to write the files`);
  }
  const prs = await client.list<BranchPr>(`${client.repoPath()}/pullrequests`, { "searchCriteria.sourceRefName": `refs/heads/${branch}`, "searchCriteria.status": status });
  const open = prs.find((p) => (p.status ?? "active") === "active");
  if (open) throw new DpekError(`branch '${branch}' has its pull request already: ${client.prUrl(open.pullRequestId)}; merge or abandon it first`);
  return { prs, url: (id) => client.prUrl(id) };
}

/** The commit an earlier run left on its branch: where it is, its tip and its files. */
interface Earlier {
  ref: string;
  tip: string;
  files: string[];
  local: boolean;
}

/** The branch an earlier run made, when its tip is that run's commit (dpek's subject); undefined: none, or not dpek's. Creates nothing. */
function earlierBranch(root: string, branch: string, subject: string): Earlier | undefined {
  const local = hasRef(root, `refs/heads/${branch}`);
  // pushed by a run on another PC, or the local branch was deleted
  if (!local) git(root, ["fetch", "origin", branch], { allowFail: true });
  const ref = local ? branch : hasRef(root, `refs/remotes/origin/${branch}`) ? `origin/${branch}` : "";
  if (!ref || git(root, ["log", "-1", "--format=%s", ref], { allowFail: true }).trim() !== subject) return undefined;
  const files = git(root, ["show", "--name-only", "--format=", ref]).split("\n").map((l) => l.trim()).filter(Boolean);
  return { ref, tip: git(root, ["rev-parse", ref]).trim(), files, local };
}

/** The target has the earlier run's work: its commit is in the target, or the target holds the same files (a squash merge). */
function mergedInto(root: string, e: Earlier, target: string): boolean {
  const base = hasRef(root, `refs/remotes/origin/${target}`) ? `origin/${target}` : hasRef(root, `refs/heads/${target}`) ? target : "";
  if (!base || !e.files.length) return false;
  try {
    if (git(root, ["rev-list", "--count", `${base}..${e.ref}`]).trim() === "0") return true;
    return !git(root, ["diff", "--name-only", base, e.ref, "--", ...e.files]).trim();
  } catch {
    return false;
  }
}

/** Would writePlanned write a file: one that is not there yet, an appended block or the proposal. */
const writesSomething = (root: string, plan: Planned[]): boolean => plan.some((p) => p.append || p.proposal || !existsSync(join(root, p.path)));

/** The language in the team.yaml of a branch (en when it has none). */
function branchLanguage(root: string, ref: string): string {
  const lang = (parse(git(root, ["show", `${ref}:${TEAM_FILE}`], { allowFail: true }) || "{}") as { language?: string } | null)?.language;
  return lang === "nl" ? "nl" : "en";
}

/**
 * Opens the pull request of a branch an earlier run made and pushed: the checks first, then on the branch and back. A branch
 * whose work is in the target already, or whose commit went through a pull request, stops with the command that deletes it.
 */
async function resumePr(ctx: Ctx, root: string, branch: string, subject: string, target: string, rerun: string, body: (r: InitResult) => string, e: Earlier): Promise<InitResult> {
  const del = e.local ? `git branch -D ${branch}` : `git push origin --delete ${branch}`;
  if (mergedInto(root, e, target)) throw new DpekError(`branch '${branch}' of an earlier '${rerun}' is merged into ${target} already: delete it (${del}), then run '${rerun}' again`);
  const ready = await readyForPr(ctx, root, branch, `${rerun} --no-pr`, "all");
  const done = ready?.prs.find((p) => p.lastMergeSourceCommit?.commitId === e.tip);
  if (done)
    throw new DpekError(
      done.status === "abandoned"
        ? `the pull request of branch '${branch}' was abandoned (${ready!.url(done.pullRequestId)}): reactivate it in Azure DevOps, or delete the branch (${del}) and run '${rerun}' again`
        : `branch '${branch}' of an earlier '${rerun}' went through pull request ${ready!.url(done.pullRequestId)} already: delete it (${del}), then run '${rerun}' again`,
    );
  const original = git(root, ["rev-parse", "--abbrev-ref", "HEAD"]).trim();
  const result: InitResult = { created: e.files, updated: [], skipped: [], branch };
  git(root, ["switch", branch]);
  try {
    result.pr = await openPr(ctx, root, branch, subject, body(result), target, rerun);
    return result;
  } finally {
    if (original !== "HEAD") git(root, ["switch", original], { allowFail: true });
  }
}

/** Pushes the branch and opens its pull request; when that fails after the push, the message says the branch is there. */
async function openPr(ctx: Ctx, root: string, branch: string, title: string, body: string, target: string, rerun: string): Promise<string> {
  const sonar = await sonarBeforePublish(ctx, { root, branch, target });
  pushIfNeeded(root, branch);
  try {
    return await withBodyFile(branch === PACK_BRANCH ? "dpek-init-" : "dpek-guidelines-", body, (bodyFile) =>
      createPr({ ...ctx, cwd: root }, { title, bodyFile, target }, { templates: new Map(), explicitTarget: target, sonar }));
  } catch (e) {
    const m = (e as Error).message;
    throw Object.assign(new DpekError(`${m}; the branch ${branch} with the ${branch === PACK_BRANCH ? "team pack" : "guidelines"} is pushed: run '${rerun}' again once that is fixed; it only opens the pull request`), { exitCode: (e as { exitCode?: number }).exitCode });
  }
}

/** The pull request body goes to createPr as a file; its temp folder is removed afterwards, also when the PR fails. */
async function withBodyFile<T>(prefix: string, text: string, fn: (bodyFile: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    const bodyFile = join(dir, "body.md");
    writeFileSync(bodyFile, text, "utf8");
    return await fn(bodyFile);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
