import { withLiveReads } from "./adoCache.js";
import { readWorkItem } from "./workitems.js";
import { matchesWorkItemUrl, unlinkRelation } from "./workitemUnlink.js";
import { refuseDelete } from "./refusedDeletes.js";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { trace } from "./trace.js";
import { AdoHttpError, AdoWriteUncertain, type AdoClient } from "./ado.js";
import type { Ctx } from "./context.js";
import { DpekError } from "./errors.js";
import { confirmDelete, cut, day, emit, encode, table, top, type Flags } from "./devops.js";
import { ADO_PARALLEL, pool } from "./pool.js";
import { mdToHtml } from "./story.js";
import { bugSections, imageTexts, inlineImages, type InlineImage } from "./bugFields.js";

/** A change computed from the revision read: refused (409/412) when someone changed the item since, instead of overwriting it. */
const sameRev = (w: { rev?: number }) => (w.rev ? [{ op: "test", path: "/rev", value: w.rev }] : []);

/** Short field names accepted by `workitem update --field name=value`. */
export const FIELD_ALIASES: Record<string, string> = {
  title: "System.Title",
  state: "System.State",
  reason: "System.Reason",
  "assigned-to": "System.AssignedTo",
  assignee: "System.AssignedTo",
  area: "System.AreaPath",
  iteration: "System.IterationPath",
  tags: "System.Tags",
  description: "System.Description",
  priority: "Microsoft.VSTS.Common.Priority",
  severity: "Microsoft.VSTS.Common.Severity",
  "story-points": "Microsoft.VSTS.Scheduling.StoryPoints",
  effort: "Microsoft.VSTS.Scheduling.Effort",
  "remaining-work": "Microsoft.VSTS.Scheduling.RemainingWork",
  "original-estimate": "Microsoft.VSTS.Scheduling.OriginalEstimate",
  acceptance: "Microsoft.VSTS.Common.AcceptanceCriteria",
  "repro-steps": "Microsoft.VSTS.TCM.ReproSteps",
};

const LINKS: Record<string, string> = {
  parent: "System.LinkTypes.Hierarchy-Reverse",
  child: "System.LinkTypes.Hierarchy-Forward",
  related: "System.LinkTypes.Related",
  predecessor: "System.LinkTypes.Dependency-Reverse",
  successor: "System.LinkTypes.Dependency-Forward",
  duplicate: "System.LinkTypes.Duplicate-Forward",
  "duplicate-of": "System.LinkTypes.Duplicate-Reverse",
  "tested-by": "Microsoft.VSTS.Common.TestedBy-Forward",
  tests: "Microsoft.VSTS.Common.TestedBy-Reverse",
};
const LINK_NAME = (rel: string) => Object.entries(LINKS).find(([, r]) => r === rel)?.[0] ?? rel;

const plain = (html: string | undefined) =>
  (html ?? "")
    .replace(/<br\s*\/?>|<\/p>|<\/div>|<\/li>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

const shown = (x: any): string => (x && typeof x === "object" ? who(x) || JSON.stringify(x) : String(x ?? ""));
const who = (x: any) => (typeof x === "string" ? x : x?.displayName ?? "");
const idOf = (url: string) => Number(/workItems\/(\d+)/i.exec(url)?.[1] ?? NaN);

interface Wi {
  id: number;
  rev?: number;
  fields?: Record<string, any>;
  relations?: { rel: string; url: string; attributes?: Record<string, any> }[];
}

async function getFull(c: AdoClient, id: number): Promise<Wi> {
  return c.get<Wi>(`wit/workitems/${id}`, { $expand: "all" });
}

export function fieldRef(name: string): string {
  return FIELD_ALIASES[name.toLowerCase()] ?? name;
}

export async function itemGet(c: AdoClient, ctx: Ctx, v: Flags, id: number): Promise<void> {
  const w = await getFull(c, id);
  const f = w.fields ?? {};
  const rels = (w.relations ?? []).filter((r) => /WorkItems\/\d+/i.test(r.url) || /Hierarchy|Related|Dependency|Duplicate|TestedBy/.test(r.rel));
  const links = rels.map((r) => ({ type: LINK_NAME(r.rel), id: idOf(r.url) }));
  const prs = (w.relations ?? []).filter((r) => r.rel === "ArtifactLink" && /PullRequestId/.test(decodeURIComponent(r.url))).map((r) => Number(decodeURIComponent(r.url).split("/").pop()));
  const attachments = (w.relations ?? []).filter((r) => r.rel === "AttachedFile").map((r) => r.attributes?.name);
  // a Bug: its repro steps and system info (own fields), and the screenshots pasted into its texts
  const bug = bugSections(f, plain);
  const images = inlineImages(imageTexts(f));
  const data = {
    id,
    type: f["System.WorkItemType"],
    state: f["System.State"],
    title: f["System.Title"],
    assignedTo: who(f["System.AssignedTo"]),
    area: f["System.AreaPath"],
    iteration: f["System.IterationPath"],
    tags: f["System.Tags"] ?? "",
    priority: f["Microsoft.VSTS.Common.Priority"],
    description: plain(f["System.Description"]),
    acceptance: plain(f["Microsoft.VSTS.Common.AcceptanceCriteria"]),
    ...(bug.length ? { reproSteps: bug.find((s) => s.heading === "Repro steps")?.body ?? "", systemInfo: bug.find((s) => s.heading === "System info")?.body ?? "" } : {}),
    links,
    pullRequests: prs,
    attachments,
    ...(images.length ? { inlineImages: images.map((i) => ({ name: i.name, in: i.in })) } : {}),
    url: c.workItemUrl(id),
  };
  const text = [
    `AB#${id} ${data.type} [${data.state}] ${data.title}`,
    `  assigned ${data.assignedTo || "-"}; area ${data.area}; iteration ${data.iteration}${data.tags ? `; tags ${data.tags}` : ""}`,
    ...(links.length ? [`  links ${links.map((l) => `${l.type} AB#${l.id}`).join(", ")}`] : []),
    ...(prs.length ? [`  pull requests ${prs.map((p) => `!${p}`).join(", ")}`] : []),
    ...(attachments.length ? [`  attachments ${attachments.join(", ")}`] : []),
    ...(images.length ? [`  inline images ${images.map((i) => `${i.name} (${i.in})`).join(", ")}; save them: dpek workitem attachments --id ${id} --inline --out <dir>`] : []),
    ...(data.description ? ["", cut(data.description, v.full ? 100000 : 600)] : []),
    // with --full the steps keep their lines (one step per line); the short view is one cut line, like the description
    ...bug.flatMap((s) => ["", `## ${s.heading}`, v.full ? s.body : cut(s.body, 600)]),
    ...(data.acceptance ? ["", "Acceptance:", cut(data.acceptance, v.full ? 100000 : 600)] : []),
  ].join("\n");
  emit(ctx, v, data, text);
}

export async function itemUpdate(c: AdoClient, ctx: Ctx, v: Flags, id: number, fields: string[]): Promise<void> {
  const ops: any[] = [];
  for (const f of fields) {
    const i = f.indexOf("=");
    if (i < 1) throw new DpekError(`--field takes name=value, got '${f}'`);
    const name = fieldRef(f.slice(0, i).trim());
    let value: string = f.slice(i + 1);
    if (value.startsWith("@")) {
      try {
        value = readFileSync(value.slice(1), "utf8");
      } catch (e) {
        throw new DpekError(`cannot read ${value.slice(1)}: ${(e as Error).message}`);
      }
    }
    // an html field gets markdown as html; a title, a state or a number stays as it was given
    ops.push({ op: "add", path: `/fields/${name}`, value: HTML_FIELDS.test(name) ? asHtml(value, !!v.html) : value });
  }
  if (!ops.length) throw new DpekError("give at least one --field name=value (names: " + Object.keys(FIELD_ALIASES).join(", ") + ", or a full reference name; value @file reads a file)");
  await c.jsonPatch("PATCH", `wit/workitems/${id}`, ops);
  emit(ctx, v, { id, changed: ops.map((o) => o.path.replace("/fields/", "")) }, `${trace.dryRun ? "dry-run: would update" : "updated"} AB#${id}: ${ops.map((o) => o.path.replace("/fields/", "")).join(", ")}`);
}

/**
 * A work item to another project of the organisation (and its area and iteration there): the board it belongs on. Azure
 * DevOps keeps the id, the history and the links. An area or iteration path starts with its project; without one the
 * project's own root is used.
 */
export async function itemMove(c: AdoClient, ctx: Ctx, v: Flags, id: number): Promise<void> {
  const to = typeof v.to === "string" ? v.to.trim() : "";
  if (!to) throw new DpekError('dpek workitem move needs --to "<project>" (the project of the board it belongs on; --area and --iteration for a path below it)');
  const path = (given: unknown, what: string) => {
    const p = typeof given === "string" && given.trim() ? given.trim() : to;
    if (p.split("\\")[0].toLowerCase() !== to.toLowerCase()) throw new DpekError(`--${what} '${p}' is not a path of project ${to}: it starts with the project, e.g. "${to}\\<team>"`);
    return p;
  };
  const area = path(v.area, "area");
  const iteration = path(v.iteration, "iteration");
  await c.jsonPatch("PATCH", `wit/workitems/${id}`, [
    { op: "add", path: "/fields/System.TeamProject", value: to },
    { op: "add", path: "/fields/System.AreaPath", value: area },
    { op: "add", path: "/fields/System.IterationPath", value: iteration },
  ]);
  const url = `${c.remote.orgUrl}/${encodeURIComponent(to)}/_workitems/edit/${id}`;
  emit(ctx, v, { id, project: to, areaPath: area, iterationPath: iteration, url }, `${trace.dryRun ? "dry-run: would move" : "moved"} AB#${id} to project ${to}, area ${area}: ${url}`);
}

/** Deleting a work item: blocked until the user's override for this one delete (--override, refusedDeletes.ts); it goes to the recycle bin. */
export async function itemDelete(c: AdoClient, ctx: Ctx, v: Flags, id: number): Promise<void> {
  refuseDelete("work items", v.override);
  confirmDelete(v, `work item ${id} (it goes to the recycle bin)`);
  await c.del(`wit/workitems/${id}`);
  emit(ctx, v, { id, deleted: !trace.dryRun }, `${trace.dryRun ? "dry-run: would move" : "moved"} AB#${id} to the recycle bin (restore: dpek workitem restore --id ${id})`);
}

export async function itemRestore(c: AdoClient, ctx: Ctx, v: Flags, id: number): Promise<void> {
  await c.patch(`wit/recyclebin/${id}`, { IsDeleted: false }, { "api-version": "7.1-preview.2" });
  emit(ctx, v, { id, restored: !trace.dryRun }, `${trace.dryRun ? "dry-run: would restore" : "restored"} AB#${id}`);
}

const COMMENTS = { "api-version": "7.1-preview.4" };

/** Text that is html already (it starts with a tag and closes one) goes as it is; anything else is markdown. */
export const looksLikeHtml = (t: string) => /^\s*<([a-z][a-z0-9]*)\b[^>]*>/i.test(t) && /<\/[a-z][a-z0-9]*\s*>/i.test(t);
/** Markdown as the html Azure DevOps shows; html as it is (--html: always as it is). */
export const asHtml = (t: string, raw = false) => (raw || looksLikeHtml(t) ? t : mdToHtml(t));

/** The fields Azure DevOps keeps as html: markdown written to them is converted. A title or a state stays plain text. */
const HTML_FIELDS = /^(System\.Description|System\.History|Microsoft\.VSTS\.Common\.AcceptanceCriteria|Microsoft\.VSTS\.TCM\.(ReproSteps|SystemInfo|Steps)|.*\.(Description|Notes|Details|Analysis|Resolution))$/i;

function commentText(v: Flags): string {
  const text = typeof v["text-file"] === "string" ? readFileSync(v["text-file"], "utf8") : typeof v.text === "string" ? v.text : "";
  if (!text.trim()) throw new DpekError("--text <comment> or --text-file <file> is required (markdown; html is sent as it is)");
  return text;
}

/** A comment from markdown (or html): the comment id and its link come back, so it can be updated or linked to later. */
export async function commentAdd(c: AdoClient, ctx: Ctx, v: Flags, id: number): Promise<void> {
  const text = commentText(v);
  const r = await c.post<{ id?: number }>(`wit/workItems/${id}/comments`, { text: asHtml(text, !!v.html) }, COMMENTS);
  const url = c.workItemUrl(id);
  const commentId = r?.id;
  emit(
    ctx,
    v,
    { id, commented: !trace.dryRun, commentId: commentId ?? null, url },
    trace.dryRun ? `dry-run: would comment on AB#${id} (${text.length} chars)` : `commented on AB#${id}: comment ${commentId ?? "?"} (${url}); update it: dpek workitem comment-update --id ${id} --comment-id ${commentId ?? "<id>"} --text-file <file>`,
  );
}

/** A comment replaced with new text (markdown or html): the same comment, no second one. */
export async function commentUpdate(c: AdoClient, ctx: Ctx, v: Flags, id: number): Promise<void> {
  const commentId = Number(v["comment-id"]);
  if (!Number.isInteger(commentId) || commentId < 1) throw new DpekError("--comment-id <n> is required: the id dpek workitem comment printed, or the #n of dpek workitem comments");
  const text = commentText(v);
  await c.patch(`wit/workItems/${id}/comments/${commentId}`, { text: asHtml(text, !!v.html) }, COMMENTS);
  emit(ctx, v, { id, commentId, updated: !trace.dryRun, url: c.workItemUrl(id) }, `${trace.dryRun ? "dry-run: would update" : "updated"} comment ${commentId} on AB#${id} (${text.length} chars)`);
}

export async function commentsList(c: AdoClient, ctx: Ctx, v: Flags, id: number): Promise<void> {
  type Raw = { id: number; text: string; createdBy?: { displayName?: string }; createdDate?: string };
  // the API gives at most 200 per page and a continuationToken for the next: --top above 200 reads on
  const want = top(v, 50);
  const got: Raw[] = [];
  let token: string | undefined;
  for (let page = 0; page < 50 && got.length < want; page++) {
    const r = await c.get<{ comments?: Raw[]; continuationToken?: string }>(`wit/workItems/${id}/comments`, { ...COMMENTS, $top: Math.min(200, want - got.length), ...(token ? { continuationToken: token } : {}) });
    got.push(...(r.comments ?? []));
    token = r.continuationToken;
    if (!token || !(r.comments ?? []).length) break;
  }
  const rows = got.slice(0, want).map((x) => ({ id: x.id, by: x.createdBy?.displayName, date: day(x.createdDate), text: plain(x.text) }));
  emit(ctx, v, rows, rows.length ? rows.map((x) => `#${x.id} ${x.date} ${x.by}: ${cut(x.text, 300)}`).join("\n") : `AB#${id} has no comments`);
}

export async function history(c: AdoClient, ctx: Ctx, v: Flags, id: number): Promise<void> {
  const r = await c.get<{ value?: { rev: number; revisedBy?: { displayName?: string }; revisedDate?: string; fields?: Record<string, { oldValue?: any; newValue?: any }> }[] }>(`wit/workItems/${id}/updates`, { $top: top(v, 50) });
  const noise = /^System\.(Rev|AuthorizedDate|RevisedDate|ChangedDate|Watermark|AuthorizedAs|PersonId|ChangedBy|CommentCount|Id|AreaId|IterationId|NodeName|AreaLevel\d|IterationLevel\d|CreatedDate|CreatedBy|IsDeleted|TeamProject|StateChangeDate|Reason)$/;
  const rows = (r.value ?? [])
    .map((u) => ({
      rev: u.rev,
      by: u.revisedBy?.displayName,
      date: day(u.revisedDate),
      changes: Object.entries(u.fields ?? {})
        .filter(([k]) => !noise.test(k))
        .map(([k, x]) => `${k.replace(/^.*\./, "")}: ${cut(shown(x.oldValue), 30)} -> ${cut(shown(x.newValue), 40)}`),
    }))
    .filter((x) => x.changes.length > 0);
  const text = rows.map((x) => `r${x.rev} ${x.date} ${x.by} | ${x.changes.slice(0, 6).join("; ")}${x.changes.length > 6 ? `; ... ${x.changes.length - 6} more` : ""}`);
  emit(ctx, v, rows, text.length ? text.join("\n") : `AB#${id} has no history`);
}

/**
 * One link between two work items of the kind `type` (parent, predecessor, successor, ...), unless the item has it already.
 * True when it was added. The story order of the nu-straks build-up uses it (`dpek story order`), after the user's yes.
 */
export async function addLink(c: AdoClient, id: number, type: keyof typeof LINKS | string, to: number, comment = ""): Promise<boolean> {
  const rel = LINKS[type];
  if (!rel) throw new DpekError(`--type must be one of ${Object.keys(LINKS).join(", ")}`);
  const w = await c.get<Wi>(`wit/workitems/${id}`, { $expand: "relations" });
  if ((w.relations ?? []).some((r) => r.rel === rel && idOf(r.url) === to)) return false;
  await c.jsonPatch("PATCH", `wit/workitems/${id}`, [{ op: "add", path: "/relations/-", value: { rel, url: `${c.remote.orgUrl}/_apis/wit/workItems/${to}`, attributes: { comment } } }]);
  return true;
}

export async function link(c: AdoClient, ctx: Ctx, v: Flags, id: number, add: boolean): Promise<void> {
  const type = String(v.type ?? "related");
  const rel = LINKS[type];
  if (!rel) throw new DpekError(`--type must be one of ${Object.keys(LINKS).join(", ")}`);
  const to = Number(String(v.to ?? "").replace(/^AB#/i, ""));
  if (!Number.isInteger(to) || to <= 0) throw new DpekError("--to <work item number> is required");
  const url = `${c.remote.orgUrl}/_apis/wit/workItems/${to}`;
  if (add) {
    await c.jsonPatch("PATCH", `wit/workitems/${id}`, [{ op: "add", path: "/relations/-", value: { rel, url, attributes: { comment: typeof v.comment === "string" ? v.comment : "" } } }]);
  } else {
    const item = await withLiveReads(() => readWorkItem(c, id));
    const removed = await unlinkRelation(c, id, item, (r) => r.rel === rel && matchesWorkItemUrl(c, r.url, to));
    if (!removed) throw new DpekError(`AB#${id} has no ${type} link to AB#${to}`);
  }
  emit(ctx, v, { id, type, to, linked: add }, `${trace.dryRun ? "dry-run: would " : ""}${add ? "link" : "unlink"} AB#${id} ${type} AB#${to}`);
}

export async function tags(c: AdoClient, ctx: Ctx, v: Flags, id: number, add: boolean): Promise<void> {
  const want = typeof v.tags === "string" ? v.tags.split(/[;,]/).map((s) => s.trim()).filter(Boolean) : [];
  if (!want.length) throw new DpekError("--tags <a,b> is required");
  const w = await c.get<Wi>(`wit/workitems/${id}`, { fields: "System.Tags" });
  const have = String(w.fields?.["System.Tags"] ?? "").split(";").map((s) => s.trim()).filter(Boolean);
  const next = add ? [...have, ...want.filter((t) => !have.some((h) => h.toLowerCase() === t.toLowerCase()))] : have.filter((h) => !want.some((t) => t.toLowerCase() === h.toLowerCase()));
  await c.jsonPatch("PATCH", `wit/workitems/${id}`, [...sameRev(w), { op: "add", path: "/fields/System.Tags", value: next.join("; ") }]);
  emit(ctx, v, { id, tags: next }, `${trace.dryRun ? "dry-run: would set" : "set"} tags of AB#${id}: ${next.join(", ") || "(none)"}`);
}

function publicAttachmentUrl(raw: string): string {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" ? `${url.origin}${url.pathname}` : "";
  } catch {
    return "";
  }
}

function inspectAttachments(c: AdoClient, id: number): string {
  const { org, project } = c.remote;
  if (/^[A-Za-z0-9-]+$/.test(org) && /^[A-Za-z0-9_. -]+$/.test(project) && !project.startsWith("-")) {
    return `Check dpek workitem attachments --id ${id} --org ${org} --project "${project}" before deciding how to recover.`;
  }
  return `Check dpek workitem attachments --id ${id} from the item's project (${c.workItemUrl(id)}) before deciding how to recover.`;
}

async function attachmentLinked(c: AdoClient, id: number, publicUrl: string): Promise<boolean> {
  if (!publicUrl) return false;
  try {
    const w = await c.get<Wi>(`wit/workitems/${id}`, { $expand: "relations" });
    return w.id === id && typeof w.fields?.["System.TeamProject"] === "string" &&
      w.fields["System.TeamProject"].toLowerCase() === c.remote.project.toLowerCase() &&
      (w.relations ?? []).some((r) => r.rel === "AttachedFile" && publicAttachmentUrl(r.url) === publicUrl);
  } catch {
    return false;
  }
}

/** One file uploaded and attached to a work item; its name and the address that links to it come back. */
export async function uploadAttachment(c: AdoClient, id: number, file: string, o: { name?: string; comment?: string } = {}): Promise<{ name: string; url: string; bytes: number }> {
  let bytes: Buffer;
  try {
    bytes = readFileSync(file);
  } catch (e) {
    throw new DpekError(`cannot read ${file}: ${(e as Error).message}`);
  }
  if (bytes.length > 60 * 1024 * 1024) throw new DpekError("an attachment may be at most 60 MB");
  const name = o.name ?? basename(file);
  let up: { url?: string };
  try {
    up = await c.sendBytes<{ url?: string }>("POST", "wit/attachments", new Uint8Array(bytes), { fileName: name });
  } catch (e) {
    if (!(e instanceof AdoWriteUncertain)) {
      throw new DpekError((e as Error).message.replace(/https?:\/\/[^\s<>"')]+/g, (url) => url.split(/[?#]/, 1)[0]));
    }
    throw new DpekError(`The upload of '${name}' for AB#${id} is unconfirmed; no link was attempted. Do not retry the upload blindly. ${inspectAttachments(c, id)}`);
  }
  if (!trace.dryRun && (typeof up?.url !== "string" || !up.url.trim())) throw new DpekError(`Azure DevOps did not return the attachment address for '${name}'; the upload may already exist. No link was attempted. Do not retry the upload blindly. ${inspectAttachments(c, id)}`);
  const publicUrl = publicAttachmentUrl(up?.url ?? "");
  try {
    await c.jsonPatch("PATCH", `wit/workitems/${id}`, [{ op: "add", path: "/relations/-", value: { rel: "AttachedFile", url: up.url ?? "", attributes: { comment: o.comment ?? "", name } } }]);
  } catch (e) {
    const uncertain = e instanceof AdoWriteUncertain;
    if (!uncertain || !await attachmentLinked(c, id, publicUrl)) {
      const status = e instanceof AdoHttpError || e instanceof AdoWriteUncertain ? e.status : undefined;
      const trouble = uncertain ? "link not confirmed" : "link refused";
      throw new DpekError(`Uploaded '${name}'${publicUrl ? ` (${publicUrl})` : ""} for AB#${id}; ${trouble}${status ? ` (HTTP ${status})` : ""}. Do not upload it again. ${inspectAttachments(c, id)}`);
    }
  }
  return { name, url: up.url ?? "", bytes: bytes.length };
}

export async function attach(c: AdoClient, ctx: Ctx, v: Flags, id: number): Promise<void> {
  if (typeof v.file !== "string") throw new DpekError("--file <path> is required");
  const a = await uploadAttachment(c, id, v.file, { name: typeof v.name === "string" ? v.name : undefined, comment: typeof v.comment === "string" ? v.comment : undefined });
  const url = publicAttachmentUrl(a.url);
  emit(ctx, v, { id, name: a.name, bytes: a.bytes, url }, `${trace.dryRun ? "dry-run: would attach" : "attached"} ${a.name} (${a.bytes} bytes) to AB#${id}${url ? `: ${url}` : ""}`);
}

/** The images pasted into the texts and the comments of a work item (the comments are one more read; unreadable: without them). */
async function inlineOf(c: AdoClient, id: number, f: Record<string, any>): Promise<InlineImage[]> {
  let comments: { id: number; text?: string }[] = [];
  try {
    comments = (await c.get<{ comments?: { id: number; text?: string }[] }>(`wit/workItems/${id}/comments`, { ...COMMENTS, $top: 200 })).comments ?? [];
  } catch {
    comments = [];
  }
  return inlineImages([...imageTexts(f), ...comments.map((x) => ({ where: `comment #${x.id}`, html: String(x.text ?? "") }))]);
}

export async function attachments(c: AdoClient, ctx: Ctx, v: Flags, id: number): Promise<void> {
  // the fields come with the relations: an image pasted into a text (description, repro steps, a comment) is listed as "inline"
  const w = await c.get<Wi>(`wit/workitems/${id}`, { $expand: "relations" });
  const files = (w.relations ?? []).filter((r) => r.rel === "AttachedFile").map((r) => ({ name: String(r.attributes?.name ?? ""), url: r.url, size: Number(r.attributes?.resourceSize ?? 0), kind: "attachment", in: "" }));
  const inline = (await inlineOf(c, id, w.fields ?? {})).map((i) => ({ name: i.name, url: i.url, size: 0, kind: "inline", in: i.in }));
  const list = [...files, ...inline];
  const save = async (a: { name: string; url: string }, out: string): Promise<{ name: string; file: string; bytes: number }> => {
    const bytes = await c.fetchBytes(a.url);
    const file = join(out, a.name.replace(/[^\w.-]/g, "_"));
    writeFileSync(file, bytes);
    return { name: a.name, file, bytes: bytes.length };
  };
  if (typeof v.download === "string") {
    const a = list.find((x) => x.name === v.download);
    if (!a) throw new DpekError(`AB#${id} has no attachment '${v.download}'; it has: ${list.map((x) => x.name).join(", ") || "none"}`);
    if (trace.dryRun) return emit(ctx, v, { name: a.name }, `dry-run: would download ${a.name}`);
    const out = resolve(typeof v.out === "string" ? v.out : ".");
    mkdirSync(out, { recursive: true });
    const done = await save(a, out);
    return emit(ctx, v, done, `downloaded ${done.name} (${done.bytes} bytes) to ${done.file}`);
  }
  // --inline --out <dir>: every pasted image saved (signed in, like --download)
  if (v.inline && typeof v.out === "string") {
    if (!inline.length) return emit(ctx, v, [], `AB#${id} has no inline images (its texts and comments hold no picture)`);
    if (trace.dryRun) return emit(ctx, v, inline.map((a) => ({ name: a.name })), `dry-run: would download ${inline.map((a) => a.name).join(", ")}`);
    const out = resolve(v.out);
    mkdirSync(out, { recursive: true });
    const done: { name: string; file: string; bytes: number }[] = [];
    const failed: string[] = [];
    // one picture that cannot be fetched (an address outside Azure DevOps, a removed file) does not stop the others
    for (const a of inline) {
      try {
        done.push(await save(a, out));
      } catch (e) {
        failed.push(`${a.name} (${(e as Error).message.split("\n")[0]})`);
      }
    }
    if (!done.length) throw new DpekError(`no inline image of AB#${id} could be downloaded: ${failed.join("; ")}`);
    return emit(ctx, v, { downloaded: done, failed }, [`downloaded ${done.length} inline image(s) of AB#${id} to ${out}:`, ...done.map((d) => `  ${d.file} (${d.bytes} bytes)`), ...(failed.length ? [`not downloaded: ${failed.join("; ")}`] : [])].join("\n"));
  }
  const shown = v.inline ? inline : list;
  const hint = inline.length ? `\nsave the inline image(s): dpek workitem attachments --id ${id} --inline --out <dir>` : "";
  const size = (a: { size: number }) => (a.size ? `${Math.round(a.size / 1024)} KB` : "");
  // without a pasted image the list is the files, as before; with one, each row says what it is and where it sits
  const rows = inline.length ? [["attachment", "kind", "in", "size"], ...shown.map((a) => [a.name, a.kind, a.in, size(a)])] : [["attachment", "size"], ...shown.map((a) => [a.name, size(a)])];
  emit(ctx, v, shown, shown.length ? table(rows) + hint : `AB#${id} has no attachments${v.inline ? "" : " and no inline images"}`);
}

export async function types(c: AdoClient, ctx: Ctx, v: Flags): Promise<void> {
  const r = await c.get<{ value?: { name: string; description?: string; states?: { name: string; category?: string }[] }[] }>("wit/workitemtypes");
  const rows = (r.value ?? []).map((t) => ({ name: t.name, states: (t.states ?? []).map((s) => s.name) }));
  emit(ctx, v, rows, rows.map((t) => `${t.name}: ${t.states.join(" > ")}`).join("\n"));
}

/** Batch-fetch a few fields for many ids (WIQL answers ids only). */
export async function fetchItems(c: AdoClient, ids: number[], fields: string[] = ["System.Id", "System.WorkItemType", "System.State", "System.Title", "System.AssignedTo", "System.IterationPath"]): Promise<Record<string, any>[]> {
  const chunks: number[][] = [];
  for (let i = 0; i < ids.length; i += 200) chunks.push(ids.slice(i, i + 200));
  const pages = await pool(chunks, ADO_PARALLEL, (ch) => c.post<{ value?: { fields?: Record<string, any> }[] }>("wit/workitemsbatch", { ids: ch, fields }));
  return pages.flatMap((r) => (r.value ?? []).map((x) => x.fields ?? {}));
}

export const itemLine = (f: Record<string, any>) => `AB#${f["System.Id"]} ${String(f["System.WorkItemType"] ?? "").padEnd(10)} ${String(f["System.State"] ?? "").padEnd(8)} ${cut(f["System.Title"], 70)}${f["System.AssignedTo"] ? `  (${who(f["System.AssignedTo"])})` : ""}`;
export { encode };
