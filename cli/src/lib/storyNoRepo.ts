import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { configHome } from "./configHome.js";
import type { Ctx } from "./context.js";
import { DpekError } from "./errors.js";
import { renderSections, parseSections, headingsMatch } from "./templates.js";

/**
 * Commands that only need Azure DevOps (story show, refine, create, template; workitem state) must not need a git
 * repository: a colleague runs them from any folder. Without a clone the organisation comes from --org, DPEK_ADO_ORG or
 * the last one used; the project from --project, the saved choice, or the work item itself (one organisation-wide read).
 * The team template is then the team's Azure DevOps template or the built-in one.
 */

/** Errors that mean "this folder is not a clone of an Azure DevOps repository" (then the command works without one). */
export function isNoRepo(e: unknown): boolean {
  return /not a git repository|show-toplevel|is not an Azure DevOps remote|no remote|remote 'origin'|No such remote/i.test(String((e as Error)?.message ?? e));
}

export interface NoRepoOpts {
  org?: string;
  project?: string;
}

const hint = "run it from a clone of a repository of the project, or pass --org <organisation> --project <project> (or set DPEK_ADO_ORG)";

/** The story-browser context for one item (its own project) or for a project; a clear message when neither is known. */
export async function noRepoStories(ctx: Ctx, o: NoRepoOpts, id?: number) {
  const core = await import("./stories/core.js");
  let s;
  try {
    s = core.storiesOf(ctx, { org: o.org, project: o.project }, !id);
  } catch (e) {
    const what = /organisation/i.test((e as Error).message) ? "which Azure DevOps organisation and project?" : "which project?";
    throw new DpekError(`${what} ${hint}`);
  }
  if (id) s = await core.storiesForItem(ctx, s, id);
  if (!s.project) throw new DpekError(`which project? ${hint}`);
  return s;
}

const labelOf = (story: string, type: string) => (!type || type.toLowerCase() === story.toLowerCase() ? "Story" : type);

export async function storyShowNoRepo(ctx: Ctx, o: NoRepoOpts & { id: number; json?: boolean; askedProject?: string; draftFile?: string }): Promise<string> {
  const s = await noRepoStories(ctx, o, o.id);
  // an id is unique in the organisation: the item is shown from its own project; say so when --project named another
  if (o.askedProject && o.askedProject.toLowerCase() !== s.project.toLowerCase()) ctx.err(`note: work item ${o.id} is in project ${s.project}, not ${o.askedProject}; shown from ${s.project}`);
  const { readItem } = await import("./stories/read.js");
  const core = await import("./stories/core.js");
  const item = await readItem(s, o.id, core.me(s));
  const sections = item.sections.map((x) => ({ heading: x.heading, body: x.markdown }));
  // a Bug: its system info is a field of its own (its repro steps are the sections above)
  const sysInfo = /^bug$/i.test(item.type.trim()) && item.systemInfo?.markdown.trim() ? [{ heading: "System info", body: item.systemInfo.markdown.trim() }] : [];
  if (o.json) return JSON.stringify({ id: item.id, rev: item.rev, type: item.type, state: item.state, title: item.title, parent: item.parentItem?.id, url: item.url, project: s.project, sections, draftFile: o.draftFile, ...(sysInfo.length ? { bug: sysInfo } : {}), template: item.template });
  const head = `${labelOf(await core.storyTypeOf(s), item.type)} ${item.id} [${item.type}, ${item.state}] ${item.title}\n${item.url}${item.parentItem ? `\nparent: ${item.parentItem.id}` : ""}`;
  return `${head}${refinementPath(o.draftFile)}\n\n${renderSections([...sections.map((x) => ({ heading: x.heading, body: x.body || "(empty)" })), ...sysInfo])}`.trimEnd();
}

export async function storyRefineNoRepo(ctx: Ctx, o: NoRepoOpts & { id: number; body?: string; rev?: number; json?: boolean }): Promise<string> {
  const s = await noRepoStories(ctx, o, o.id);
  const { readItem } = await import("./stories/read.js");
  const core = await import("./stories/core.js");
  const { checkReviewedRevision, inTemplateHeadings, isGap } = await import("./story.js");
  const { DEFAULT_EMPTY } = await import("./templates.js");
  const item = await readItem(s, o.id, core.me(s));
  checkReviewedRevision(o.id, o.rev, item);
  const label = labelOf(await core.storyTypeOf(s), item.type);
  if (o.body === undefined) {
    const gaps = item.sections.filter((x) => isGap(x.markdown, DEFAULT_EMPTY)).map((x) => x.heading);
    if (o.json) return JSON.stringify({ id: item.id, type: item.type, title: item.title, gaps, template: item.template });
    return gaps.length ? `${label} ${item.id} '${item.title}': ${gaps.length} gap(s): ${gaps.join(", ")}; template: ${item.template}\n(no changes written; pass --body-file with the missing sections to update)` : `${label} ${item.id} '${item.title}': no gaps; template: ${item.template}`;
  }
  const patch = parseSections(o.body).sections;
  if (!patch.length) throw new DpekError("the body file has no '## ' sections; write one section per template heading");
  const { storyEdit } = await import("./stories/write.js");
  const r = await storyEdit(s, { id: o.id, rev: item.rev, sections: o.body });
  if (r.status === "conflict") throw new DpekError(`${label} ${o.id} was changed by someone else just now (rev ${r.rev}); nothing written, run it again`);
  const changed = inTemplateHeadings(patch, item.sections.map((x) => x.heading)).map((p) => item.sections.find((x) => headingsMatch(x.heading, p.heading))?.heading ?? p.heading);
  const notes = r.notes ?? [];
  return o.json
    ? JSON.stringify({ id: o.id, type: item.type, url: item.url, changed, ...(notes.length ? { notes } : {}), template: item.template })
    : `${label} ${o.id} refined: ${item.url} (${changed.join(", ")})${notes.map((n) => `; ${n}`).join("")}; template: ${item.template}`;
}

export async function storyCreateNoRepo(ctx: Ctx, o: NoRepoOpts & { title: string; body: string; parent?: number; type?: string; json?: boolean }): Promise<string> {
  const s = await noRepoStories(ctx, o);
  const { storyNew } = await import("./stories/write.js");
  const r = await storyNew(s, { type: o.type, title: o.title, sections: o.body, parent: o.parent });
  return o.json ? JSON.stringify({ id: r.id, url: r.url, type: r.type, project: s.project, template: r.template }) : `Story ${r.id} created: ${r.url}; template: ${r.template}\nproject ${s.project}`;
}

/** The path returned for a refinement is new. There is no second file to read. */
export function refinementPath(file?: string): string {
  return file ? `\nCreate a new file from the headings below. Keep unknown details open.\ndraft file: ${file}` : "";
}

/** Check the physical parent before creating anything. A worktree may have a .git file instead of a folder. */
function draftDirectory(ctx: Ctx): string {
  const dir = resolve(ctx.cwd, configHome(ctx.env), "stories", "drafts");
  let existing = dir;
  while (dirname(existing) !== existing && !lstatSync(existing, { throwIfNoEntry: false })) existing = dirname(existing);
  const check = (folder: string) => {
    const real = realpathSync(folder);
    for (let d = real; ; d = dirname(d)) {
      if (lstatSync(join(d, ".git"), { throwIfNoEntry: false })) {
        throw new DpekError("story drafts must be outside a Git working folder. Set DPEK_CONFIG_HOME to a private folder outside the repository");
      }
      if (d === dirname(d)) return real;
    }
  };
  if (existing === dir) return check(dir);
  check(existing);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return check(dir);
}

/** Only return a regular draft or an unused file name. A link could expose another file to the agent's next write. */
export function draftFile(ctx: Ctx, name: string, fresh = false): string {
  const base = (name || "story.md").replace(/[\\/:*?"<>|]+/g, "-");
  if (!base.trim() || /[\x00-\x1f]|[. ]$/.test(base) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(base))
    throw new DpekError("--name needs a file name");
  const dir = draftDirectory(ctx);
  const file = join(dir, base);
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new DpekError("story draft must be a regular file with a single link. Choose another --name");
  if (!stat || !fresh) return file;
  // Keep the address of an explicitly named draft stable. A new story must leave any previous default draft alone.
  const next = join(dir, `story-${randomUUID()}.md`);
  if (lstatSync(next, { throwIfNoEntry: false })) throw new DpekError("story draft already exists. Retry with another --name");
  return next;
}

interface TemplateOpts {
  json?: boolean;
  draft?: boolean;
  name?: string;
  language?: string;
}

/** One read returns the headings and optionally the path for the draft. Existing text is never overwritten. */
export function templateView(ctx: Ctx, t: { source: string; kind: string; text: string; warning?: string }, o: TemplateOpts): string {
  const language = o.language ? `\nWrite the title and content in ${o.language}. Keep these headings unchanged.` : "";
  const path = o.draft ? draftFile(ctx, o.name ?? "story.md", !o.name) : undefined;
  if (o.json) return JSON.stringify({ template: t.source, kind: t.kind, text: t.text, draftFile: path, warning: t.warning });
  return `template: ${t.source}${t.warning ? `\nwarning: ${t.warning}` : ""}${language}${path ? `\ndraft file: ${path}` : ""}\n\n${t.text.trimEnd()}`;
}

export async function storyTemplateNoRepo(ctx: Ctx, o: NoRepoOpts & TemplateOpts): Promise<string> {
  const s = await noRepoStories(ctx, o);
  const { templateOf } = await import("./stories/template.js");
  const core = await import("./stories/core.js");
  const t = await templateOf(s, await core.storyTypeOf(s));
  return templateView(ctx, { source: t.source, kind: "no-repository", text: t.text }, o);
}
