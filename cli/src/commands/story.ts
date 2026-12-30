import { num, parse } from "../lib/args.js";
import type { Ctx } from "../lib/context.js";
import { DpekError } from "../lib/errors.js";
import { repoRoot } from "../lib/git.js";
import { checkReviewedRevision, findStoryTemplate, storyCreate, storyRefine, storyShow } from "../lib/story.js";
import { clientForDir } from "../lib/repos.js";
import { loadTeam, readUtf8, type TeamConfig } from "../lib/team.js";
import { readSettings } from "../lib/stories/core.js";

/**
 * The project of the user's own stories board (dpek stories settings, saved per organisation), when it is not the
 * repository's: a team whose stories live in another project than its code gets a new story on its own board, also
 * before team.yaml names that project.
 */
function savedStoriesProject(ctx: Ctx): string | undefined {
  try {
    const remote = clientForDir(ctx, repoRoot(ctx.cwd)).remote;
    const saved = readSettings(ctx.env, remote.org).project?.trim();
    return saved && saved.toLowerCase() !== remote.project.toLowerCase() ? saved : undefined;
  } catch {
    return undefined;
  }
}

/** team.yaml `workItems.project` of the repository here, when it names another project than the repository's. */
function teamStoriesProject(ctx: Ctx): string | undefined {
  try {
    const root = repoRoot(ctx.cwd);
    const named = loadTeam(root).workItems?.project?.trim();
    if (!named) return undefined;
    return named.toLowerCase() === clientForDir(ctx, root).remote.project.toLowerCase() ? undefined : named;
  } catch {
    return undefined;
  }
}

/** A clone of an Azure DevOps repository here (one git call); otherwise the commands work without one. */
function hasRepo(ctx: Ctx): boolean {
  try {
    clientForDir(ctx, repoRoot(ctx.cwd));
    return true;
  } catch {
    return false;
  }
}

/** team.yaml of the repository here ({} outside one), with this PC's choice of the nu-straks build-up over it. */
async function teamHere(ctx: Ctx): Promise<{ team: TeamConfig; template?: string }> {
  const { withBuildUp } = await import("../lib/storyBuildUp.js");
  let root: string | undefined;
  try {
    root = repoRoot(ctx.cwd);
  } catch {
    root = undefined;
  }
  const team = withBuildUp(root ? loadTeam(root) : {}, ctx.env);
  const { localTemplate } = await import("../lib/workItemTemplate.js");
  return { team, template: root ? localTemplate(root, undefined, "story-template.md")?.text : undefined };
}

type Where = { org?: unknown; project?: string };

/**
 * The build-up's part of a refine with a body: language, limits, the related stories, --replace. Undefined when not selected,
 * and for a work item that is not a story (a Bug or a Task keeps its own template and is refined as before).
 */
async function buildUpRun(ctx: Ctx, v: Record<string, unknown>, id: number, where: Where, body: string | undefined) {
  const b = await import("../lib/storyBuildUp.js");
  const { team, template } = await teamHere(ctx);
  if (!b.buildUpOn(team)) {
    if (v.replace) throw new DpekError("--replace belongs to the nu-straks build-up (dpek story build-up nu-straks); nothing written");
    return undefined;
  }
  if (body === undefined || v.json) return undefined;
  const { noRepoStories } = await import("../lib/storyNoRepo.js");
  const { storyTypeOf } = await import("../lib/stories/core.js");
  const { STORY_TYPES } = await import("../lib/storyType.js");
  const { devopsClient } = await import("../lib/devops.js");
  const { client } = devopsClient(ctx, { org: v.org, project: v.project } as never);
  // the stories of the team (for the story type and the related stories); without them the story types of the processes
  const s = await noRepoStories(ctx, where as never, id).catch(() => undefined);
  const type = String((await client.get<{ fields?: Record<string, unknown> }>(`wit/workitems/${id}`, { fields: "System.WorkItemType" })).fields?.["System.WorkItemType"] ?? "");
  const story = s ? await storyTypeOf(s) : team.workItems?.storyType;
  const isStory = !type || (story ? type.toLowerCase() === story.toLowerCase() : STORY_TYPES.some((t) => t.toLowerCase() === type.toLowerCase()));
  if (!isStory) {
    if (v.replace) throw new DpekError(`--replace belongs to the nu-straks build-up of a story; AB#${id} is a ${type}; nothing written`);
    return undefined;
  }
  const related = async () => {
    if (!s) return [];
    const { findRelated } = await import("../lib/storyRelated.js");
    return (await findRelated(s, id)).found;
  };
  return { lang: b.buildUpLang(team, template, body), limits: b.limitsOf(team), related, replace: !!v.replace };
}

/**
 * story refine: the sections of the body file; with --title, --attachment or --comment-file also those, the placeholders
 * in the text filled in and a check of the stored work item at the end (lib/refineExtras.ts).
 */
async function refineAll(ctx: Ctx, v: Record<string, unknown>, id: number, where: Where, refine: (bodyFile: string | undefined, rev?: number) => Promise<string>): Promise<string> {
  const rev = v.rev === undefined ? undefined : num(v.rev, "--rev");
  const { hasExtras, refineWithExtras } = await import("../lib/refineExtras.js");
  const extras = { title: typeof v.title === "string" && v.title.trim() ? v.title.trim() : undefined, attachments: (v.attachment as string[] | undefined) ?? [], commentFiles: (v["comment-file"] as string[] | undefined) ?? [] };
  const bodyFile = typeof v["body-file"] === "string" ? v["body-file"] : undefined;
  // the nu-straks build-up: every refine with a body goes through the extras, for its comments, links and read-back
  const bu = await buildUpRun(ctx, v, id, where, bodyFile ? readUtf8(bodyFile) : undefined);
  if (!hasExtras(extras) && !bu) return refine(bodyFile, rev);
  if (v.json) throw new DpekError("story refine --json takes no --title, --attachment or --comment-file");
  const { devopsClient } = await import("../lib/devops.js");
  const { client } = devopsClient(ctx, { org: v.org, project: v.project } as never);
  // Comments and attachment links can advance the work item's revision themselves.
  // Check the reviewed starting point before any of these separate writes.
  if (rev !== undefined) {
    const { withLiveReads } = await import("../lib/adoCache.js");
    const current = await withLiveReads(() => client.get<{ id?: number; rev?: number }>(`wit/workitems/${id}`, { fields: "System.Id" }));
    checkReviewedRevision(id, rev, current);
  }
  const fieldsFirst = !bu && !extras.attachments.length && !extras.commentFiles.length;
  return refineWithExtras(client, id, extras, bodyFile, f => refine(f, fieldsFirst ? rev : undefined), bu, fieldsFirst && !bodyFile ? rev : undefined);
}

/** `dpek story check --id <n>`: the read-back of the build-up on what Azure DevOps holds; writes nothing, anyone's story. */
async function storyCheck(ctx: Ctx, v: Record<string, unknown>, id: number, where: Where): Promise<string> {
  const b = await import("../lib/storyBuildUp.js");
  const { checkStory, readStored } = await import("../lib/storyCheck.js");
  const { devopsClient } = await import("../lib/devops.js");
  const { client } = devopsClient(ctx, { org: v.org, project: v.project } as never);
  const { team, template } = await teamHere(ctx);
  const st = await readStored(client, id);
  const lang = b.buildUpLang(team, template, st.description);
  const checks = checkStory(st, lang, b.limitsOf(team));
  const rel = await relatedOf(ctx, id, where);
  const { openOf, verdictLine } = await import("../lib/refineFacts.js");
  const open = openOf(st.description);
  if (v.json) return JSON.stringify({ id, url: st.url, language: lang, checks: checks.map((l) => l.trim()), related: rel.found.map((r) => ({ id: r.id, title: r.title, state: r.state, shared: r.shared, order: r.order ?? null })), notes: rel.notes, openQuestions: open.questions, openCount: open.count, verdict: verdictLine(open.count, lang) });
  const { overlapLine } = await import("../lib/storyRelated.js");
  return [`AB#${id} ${String(st.fields["System.Title"] ?? "")}: check of the nu-straks build-up (read only)`, ...checks, ...rel.found.map(overlapLine), ...rel.notes.map((n) => `  i ${n}`), verdictLine(open.count, lang)].join("\n");
}

/**
 * `dpek story refine-facts --id <n> [--json]`: round 0 of a refine with questions in one call. The story, its check, the
 * related stories and a code search on its term, read here; the class, the blocks known / guess / open, the budget of
 * questions and every lookup with its outcome (a failed one says why; Fabric, dbt and pipelines are named for the agent).
 * Writes nothing.
 */
async function storyRefineFacts(ctx: Ctx, v: Record<string, unknown>, id: number, where: Where): Promise<string> {
  const b = await import("../lib/storyBuildUp.js");
  const F = await import("../lib/refineFacts.js");
  const { checkStory, readStored, sameUser } = await import("../lib/storyCheck.js");
  const { factsOf, titleLikeness } = await import("../lib/storyRelated.js");
  const { devopsClient } = await import("../lib/devops.js");
  const { client } = devopsClient(ctx, { org: v.org, project: v.project } as never);
  const { team, template } = await teamHere(ctx);
  const lookups: import("../lib/refineFacts.js").Lookup[] = [];
  const st = await readStored(client, id);
  lookups.push({ name: "story show", state: "ok", command: `dpek story show --id ${id}` });
  const f = st.fields;
  const lang = b.buildUpLang(team, template, st.description);
  const on = b.buildUpOn(team);
  const checks = on ? checkStory(st, lang, b.limitsOf(team)).map((l) => l.trim()) : [];
  lookups.push(on ? { name: "story check", state: "ok", command: `dpek story check --id ${id}` } : { name: "story check", state: "skipped", command: `dpek story check --id ${id}`, why: "the nu-straks build-up is off here (dpek story build-up)" });
  const rel = await relatedOf(ctx, id, where);
  const relFailed = rel.notes.find((n) => /could not be read/.test(n));
  lookups.push(relFailed ? { name: "story related", state: "failed", command: `dpek story related --id ${id}`, why: relFailed } : { name: "story related", state: "ok", command: `dpek story related --id ${id}`, ...(rel.notes.length ? { why: rel.notes.join("; ") } : {}) });
  // the code search on the story's own term, in every repository of the project
  const term = F.searchTermOf(`${st.description}\n${st.criteria}`);
  let found = F.foundOf(term, undefined);
  const searchCmd = `dpek search code --text "${term ?? "<term>"}" --all-repos`;
  if (!term) lookups.push({ name: "search code", state: "skipped", command: searchCmd, why: "no search term in the story: no 'zoek op' under Waar, no code span, table or file" });
  else
    try {
      const r = await client.forService("almsearch").post<{ count?: number; results?: { repository?: { name?: string }; path?: string; matches?: Record<string, unknown[]> }[] }>("search/codesearchresults", { searchText: term, $skip: 0, $top: 200, filters: { Project: [client.remote.project] }, includeFacets: false }, { "api-version": "7.1" });
      const rows = (r.results ?? []).map((x) => ({ repository: x.repository?.name, path: x.path, matches: Object.values(x.matches ?? {}).flat().length }));
      found = F.foundOf(term, rows, r.count);
      lookups.push({ name: "search code", state: "ok", command: searchCmd });
    } catch (e) {
      lookups.push({ name: "search code", state: "failed", command: searchCmd, why: (e as Error).message.split("\n")[0] });
    }
  lookups.push(Object.keys(team).length ? { name: "team", state: "ok", command: "dpek team show" } : { name: "team", state: "skipped", command: "dpek team show", why: "no team.yaml here (outside a repository of the team)" });
  // who wrote it: someone else's story gets the question whether you know what they mean
  const by = f["System.CreatedBy"] as { id?: string; uniqueName?: string; displayName?: string } | undefined;
  const mine = st.me && by ? sameUser(by, st.me) : undefined;
  const text = { title: String(f["System.Title"] ?? ""), description: st.description, criteria: st.criteria, comments: st.comments.map((c) => c.text) };
  const facts = factsOf(`${st.description}\n${st.criteria}`);
  const tables = [...facts].filter(([, k]) => k === "table").map(([x]) => x);
  const files = [...facts].filter(([, k]) => k === "file").map(([x]) => x);
  const cls = F.classify(text, tables.length);
  const blocks = F.blocksOf(text, found, rel.found);
  const budget = F.budgetOf(cls.class, blocks, found, rel.found, lang);
  const open = F.openOf(st.description);
  lookups.push(...F.agentLookups(cls.class, tables, files).map((l) => ({ ...l, command: l.command.replace("<n>", String(id)) })));
  const out = {
    id,
    title: text.title,
    url: st.url,
    type: String(f["System.WorkItemType"] ?? ""),
    state: String(f["System.State"] ?? ""),
    language: lang,
    buildUp: on,
    author: { name: by?.displayName ?? null, mine: mine ?? null },
    class: cls.class,
    className: F.CLASS_NAMES[cls.class][lang],
    classWhy: cls.why,
    blocks,
    found,
    tables,
    files,
    related: rel.found.map((r) => ({ id: r.id, title: r.title, state: r.state, shared: r.shared, order: r.order ?? null, nearSame: r.shared.some((x) => x.kind === "title") || titleLikeness(text.title, r.title) >= 0.5 })),
    triggers: F.triggersOf(text),
    openQuestions: open.questions,
    openCount: open.count,
    verdict: F.verdictLine(open.count, lang),
    budget,
    summary: F.summaryLine(found, rel.found, budget, lang),
    checks,
    lookups,
  };
  if (v.json) return JSON.stringify(out);
  const pad = (s: string) => `  ${s}`;
  return [
    `AB#${id} ${out.title}: round 0 of a refine with questions (read only)`,
    `class ${cls.class} (${out.className}): ${cls.why}`,
    out.summary,
    "blocks:",
    ...blocks.map((x) => pad(`${x.state.padEnd(5)} ${x.block} (${x.source})${x.value ? `: ${x.value}` : ""}`)),
    `rounds (${budget.why}):`,
    ...budget.rounds.map((r) => pad(`${r.ask ? "ask " : "skip"} ${r.round} ${r.name}: ${r.why}`)),
    ...(mine === false ? [`someone else's story: ${out.author.name ?? "?"}`] : []),
    ...(open.questions.length || open.count ? ["open questions:", ...open.questions.map((q, i) => pad(`${i + 1}. ${q}`)), ...(open.count > open.questions.length ? [pad(`+${open.count - open.questions.length} more per the Omvang line (open-vragen.md)`)] : [])] : []),
    out.verdict,
    "lookups:",
    ...lookups.map((l) => pad(`${l.state.padEnd(7)} ${l.command}${l.why ? `   (${l.why})` : ""}`)),
  ].join("\n");
}

/** The related stories, or none with a note when they cannot be read (the check still answers). */
async function relatedOf(ctx: Ctx, id: number, where: Where) {
  const { noRepoStories } = await import("../lib/storyNoRepo.js");
  const { findRelated } = await import("../lib/storyRelated.js");
  try {
    return await findRelated(await noRepoStories(ctx, where as never, id), id);
  } catch (e) {
    return { found: [], states: [] as string[], read: 0, notes: [`the other stories could not be read: ${(e as Error).message.split("\n")[0]}`] };
  }
}

/** `dpek story related --id <n>`: the stories before the work that share facts with this one; writes nothing. */
async function storyRelated(ctx: Ctx, v: Record<string, unknown>, id: number, where: Where): Promise<string> {
  const { noRepoStories } = await import("../lib/storyNoRepo.js");
  const r = await import("../lib/storyRelated.js");
  const b = await import("../lib/storyBuildUp.js");
  const s = await noRepoStories(ctx, where as never, id);
  const got = await r.findRelated(s, id);
  const { team, template } = await teamHere(ctx);
  const line = r.togetherLine(got.found, b.buildUpLang(team, template));
  if (v.json) return JSON.stringify({ id, states: got.states, read: got.read, related: got.found, line: line ?? null, notes: got.notes });
  const head = `AB#${id}: ${got.found.length} of ${got.read} stories before the work (${got.states.join(", ") || "-"}) share facts with it`;
  const order = got.found.length ? `\nAn order the user agrees to becomes a real link: dpek story order --id ${id} --after <n> (or --before <n>)` : "";
  return [head, ...got.found.map(r.relatedRow), ...(line ? [`under ${b.LABELS[b.buildUpLang(team, template)].references} > ${b.LABELS[b.buildUpLang(team, template)].related}:\n${line}`] : []), ...got.notes.map((n) => `note: ${n}`)].join("\n") + order;
}

/** `dpek story order --id <n> --after <m>`: the Predecessor/Successor link in Azure DevOps; only after the user's yes. */
async function storyOrder(ctx: Ctx, v: Record<string, unknown>, id: number): Promise<string> {
  const after = num(v.after as string | undefined, "--after");
  const before = num(v.before as string | undefined, "--before");
  if (!after === !before) throw new DpekError("dpek story order needs one of --after <n> (this story follows n) or --before <n> (n follows this story)");
  const { addLink } = await import("../lib/workitemAdmin.js");
  const { devopsClient } = await import("../lib/devops.js");
  const { client } = devopsClient(ctx, { org: v.org, project: v.project } as never);
  const other = (after ?? before)!;
  const added = await addLink(client, id, after ? "predecessor" : "successor", other);
  const what = after ? `AB#${id} follows AB#${other} (predecessor)` : `AB#${other} follows AB#${id} (successor)`;
  if (v.json) return JSON.stringify({ id, [after ? "after" : "before"]: other, linked: added });
  return `${added ? "linked" : "already linked"}: ${what}`;
}

/** `dpek story build-up [nu-straks|team]`: this PC's choice of the build-up, and where the current one comes from. */
async function storyBuildUp(ctx: Ctx, v: Record<string, unknown>, value: string | undefined): Promise<string> {
  const b = await import("../lib/storyBuildUp.js");
  const { readUserSettings } = await import("../lib/configHome.js");
  if (value !== undefined) {
    if (value !== b.BUILD_UP && value !== "team") throw new DpekError("dpek story build-up nu-straks|team (team: what team.yaml workItems.storyTemplate says)");
    b.setBuildUp(ctx.env, value);
  }
  let team: TeamConfig = {};
  try {
    team = loadTeam(repoRoot(ctx.cwd));
  } catch {
    /* outside a repository only this PC's setting counts */
  }
  const from = b.buildUpFrom(team, readUserSettings(ctx.env), ctx.env);
  if (v.json) return JSON.stringify({ buildUp: from ? b.BUILD_UP : "team-template", from: from ?? null, setting: b.BUILD_UP_SETTING });
  if (from === "personal") return `nu-straks build-up: on, for the stories you refine on this PC (settings.json ${b.BUILD_UP_SETTING}); back to the team's template: dpek story build-up team`;
  if (from === "team") return "nu-straks build-up: on, the team's story template (team.yaml workItems.storyTemplate)";
  if (from === "default") return "nu-straks build-up: on (the default); off on this PC: dpek story build-up team";
  return "nu-straks build-up: off, the team's story template; on for this PC: dpek story build-up nu-straks";
}

/** Accepts `--id 123` and the positional form `story show 123` used by the skills. */
function idOf(v: { id?: string }, pos: string[]): number {
  const id = num(v.id ?? pos[0], "--id");
  if (!id) throw new DpekError("pass the story id: --id <number>");
  return id;
}

export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const [sub, ...rest] = argv;
  const p = parse(
    rest,
    { id: { type: "string" }, rev: { type: "string" }, title: { type: "string" }, after: { type: "string" }, before: { type: "string" }, replace: { type: "boolean" }, "body-file": { type: "string" }, attachment: { type: "string", multiple: true }, "comment-file": { type: "string", multiple: true }, parent: { type: "string" }, type: { type: "string" }, json: { type: "boolean" }, "refresh-template": { type: "boolean" }, "draft-file": { type: "boolean" }, org: { type: "string" }, project: { type: "string" }, name: { type: "string" } },
    true,
  );
  const v = p.values;
  // a flag the sub-command does not use is an error, never silently ignored
  const used: Record<string, string[]> = {
    show: ["id", "json", "refresh-template", "org", "project", "draft-file"],
    create: ["title", "body-file", "parent", "type", "json", "refresh-template", "org", "project"],
    refine: ["id", "rev", "title", "body-file", "attachment", "comment-file", "replace", "json", "refresh-template", "org", "project"],
    check: ["id", "json", "org", "project"],
    "refine-facts": ["id", "json", "org", "project"],
    related: ["id", "json", "org", "project"],
    order: ["id", "after", "before", "json", "org", "project"],
    "build-up": ["json"],
    template: ["json", "refresh-template", "org", "project", "draft-file", "name"],
    "draft-file": ["name", "json"],
  };
  const unused = sub && used[sub] ? Object.keys(v).filter((k) => v[k as keyof typeof v] !== undefined && !used[sub].includes(k)) : [];
  if (unused.length) throw new DpekError(`dpek story ${sub} does not use ${unused.map((k) => `--${k}`).join(", ")}`);
  if (v.rev !== undefined && (!/^[1-9]\d*$/.test(v.rev) || !Number.isSafeInteger(Number(v.rev))
    || rest.filter(a => a === "--rev" || a.startsWith("--rev=")).length !== 1))
    throw new DpekError("give --rev once with the reviewed positive revision number");
  // a draft of a story or a refinement goes outside the repository's working folder, into dpek's own stories folder
  if (sub === "build-up") return void ctx.out(await storyBuildUp(ctx, v, p.positionals[0]));
  if (sub === "template" && v.name !== undefined && !v["draft-file"]) throw new DpekError("dpek story template --name needs --draft-file");
  if (sub === "draft-file") {
    const f = (await import("../lib/storyNoRepo.js")).draftFile(ctx, typeof v.name === "string" ? v.name : "story.md");
    return void ctx.out(v.json ? JSON.stringify({ draftFile: f }) : f);
  }
  // the project of the team's stories: --project, else team.yaml workItems.project (when it is not the repository's)
  const teamProject = !v.project ? teamStoriesProject(ctx) : undefined;
  // a new story also goes to the project of the user's saved stories board; reading one by its id needs no such guess
  const project = v.project ?? teamProject ?? (sub === "create" ? savedStoriesProject(ctx) : undefined);
  const where = { org: v.org, project };
  if (sub === "check") return void ctx.out(await storyCheck(ctx, v, idOf(v, p.positionals), where));
  if (sub === "related") return void ctx.out(await storyRelated(ctx, v, idOf(v, p.positionals), where));
  if (sub === "refine-facts") return void ctx.out(await storyRefineFacts(ctx, v, idOf(v, p.positionals), where));
  if (sub === "order") return void ctx.out(await storyOrder(ctx, v, idOf(v, p.positionals)));
  // only Azure DevOps is needed: outside a clone (or in another project) the work item's own project answers, no git
  const noRepo = await import("../lib/storyNoRepo.js");
  const repo = hasRepo(ctx);
  const inRepo = !project && repo;
  // the team story template as written in the repo: the headings (and hints) a story body must use
  if (sub === "template" && !inRepo) return void ctx.out(await noRepo.storyTemplateNoRepo(ctx, { ...where, json: v.json, draft: v["draft-file"], name: v.name }));
  if (sub === "show") {
    const id = idOf(v, p.positionals);
    const draftFile = v["draft-file"] ? noRepo.draftFile(ctx, `refine-${id}-${(await import("node:crypto")).randomUUID()}.md`) : undefined;
    const show = { id, json: v.json, draftFile };
    return void ctx.out(inRepo
      ? await storyShow(ctx, { ...show, refreshTemplate: v["refresh-template"] })
      : await noRepo.storyShowNoRepo(ctx, { ...where, ...show, askedProject: v.project }));
  }
  if (sub === "refine" && !inRepo)
    return void ctx.out(await refineAll(ctx, v, idOf(v, p.positionals), where, (bodyFile, rev) => noRepo.storyRefineNoRepo(ctx, { ...where, rev, id: idOf(v, p.positionals), body: bodyFile ? readUtf8(bodyFile) : undefined, json: v.json })));
  if (sub === "create" && !inRepo && !(repo && !v.org)) {
    if (!v.title) throw new DpekError("dpek story create needs --title");
    if (!v["body-file"]) throw new DpekError("dpek story create needs --body-file <file.md>");
    return void ctx.out(await noRepo.storyCreateNoRepo(ctx, { ...where, title: v.title, body: readUtf8(v["body-file"]), parent: num(v.parent, "--parent"), type: v.type, json: v.json }));
  }
  if (sub === "template") {
    const root = repoRoot(ctx.cwd);
    let client;
    try {
      client = clientForDir(ctx, root);
    } catch {
      client = undefined; // no Azure DevOps remote: the repository files and the built-in template still answer
    }
    const team = (await import("../lib/storyBuildUp.js")).withBuildUp(loadTeam(root), ctx.env);
    const t = await findStoryTemplate(root, client, team, v["refresh-template"]);
    return void ctx.out(noRepo.templateView(ctx, t, { json: v.json, draft: v["draft-file"], name: v.name, language: typeof team.language === "string" ? team.language : undefined }));
  }
  if (sub === "create") {
    return void ctx.out(await storyCreate(ctx, { title: v.title, bodyFile: v["body-file"], parent: num(v.parent, "--parent"), type: v.type, json: v.json, refreshTemplate: v["refresh-template"], project }));
  }
  if (sub === "refine") return void ctx.out(await refineAll(ctx, v, idOf(v, p.positionals), where, (bodyFile, rev) => storyRefine(ctx, { rev, id: idOf(v, p.positionals), bodyFile, json: v.json, refreshTemplate: v["refresh-template"] })));
  throw new DpekError("usage: dpek story show|create|refine|template|check|refine-facts|related|order|build-up [flags]");
}
