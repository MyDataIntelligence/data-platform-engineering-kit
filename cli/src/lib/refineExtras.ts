// `dpek story refine` with what a refinement needs besides its sections, in one command: the title, attachments and
// comments, links to them in the story text, and a check afterwards of what Azure DevOps really holds.
//   --title "<t>"            System.Title
//   --attachment <file>      uploaded and attached; {{attachment:<file name>}} in the text becomes its link
//   --comment-file <file>    posted as a comment (markdown); {{comment:<file name without extension>}} becomes its link
// Every placeholder must name a file that is given: otherwise nothing is written.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import { AdoWriteUncertain, type AdoClient } from "./ado.js";
import { DpekError } from "./errors.js";
import { trace } from "./trace.js";
import { asHtml, uploadAttachment } from "./workitemAdmin.js";
import { LABELS, withReference, type Lang, type StoryLimits } from "./storyBuildUp.js";
import { checkStory, commentName, commentsOf, readStored, sameUser, signedIn, type Who } from "./storyCheck.js";
import { overlapLine, togetherLine, withTogether, relationText, type Related } from "./storyRelated.js";

export interface RefineExtras {
  title?: string;
  attachments: string[];
  commentFiles: string[];
}

const PLACEHOLDER = /\{\{\s*(attachment|comment)\s*:\s*([^}]+?)\s*\}\}/g;
const COMMENTS = { "api-version": "7.1-preview.4" };

/** With the nu-straks build-up selected (lib/storyBuildUp.ts): what the refine adds and checks besides the extras. */
export interface BuildUpRun {
  lang: Lang;
  limits: StoryLimits;
  /** the other stories before the work that share facts with this one (lib/storyRelated.ts) */
  related?: () => Promise<Related[]>;
  /** write someone else's story anyway (its old description is kept in a comment first) */
  replace?: boolean;
}

/** The comment that keeps the old description of someone else's story, by its placeholder name in either language. */
const ORIGINAL_KEYS = ["oorspronkelijke-tekst", "original-text"];

export const hasExtras = (x: RefineExtras) => !!x.title || x.attachments.length > 0 || x.commentFiles.length > 0;

/** The key a placeholder uses for a file: an attachment by its file name, a comment by its name without extension. */
const attachmentKey = (f: string) => basename(f).toLowerCase();
const commentKey = (f: string) => basename(f, extname(f)).toLowerCase();

/** Every placeholder in the texts that names no given file; checked before anything is written. */
export function unknownPlaceholders(texts: string[], x: RefineExtras, made: string[] = []): string[] {
  const att = new Set(x.attachments.map(attachmentKey));
  const com = new Set([...x.commentFiles.map(commentKey), ...made]);
  const out: string[] = [];
  for (const t of texts)
    for (const m of t.matchAll(PLACEHOLDER)) {
      const key = m[2].toLowerCase();
      if (m[1] === "attachment" ? !att.has(key) && !att.has(attachmentKey(key)) : !com.has(key) && !com.has(commentKey(key))) out.push(m[0]);
    }
  return [...new Set(out)];
}

/** The placeholders replaced by the addresses that were made. */
export function fillPlaceholders(text: string, links: { attachments: Map<string, string>; comments: Map<string, string> }): string {
  return text.replace(PLACEHOLDER, (all, kind: string, name: string) => {
    const key = name.toLowerCase();
    const url = kind === "attachment" ? (links.attachments.get(key) ?? links.attachments.get(attachmentKey(key))) : (links.comments.get(key) ?? links.comments.get(commentKey(key)));
    return url ?? all;
  });
}

const read = (f: string) => {
  try {
    return readFileSync(f, "utf8");
  } catch (e) {
    throw new DpekError(`cannot read ${f}: ${(e as Error).message}`);
  }
};

/** A link put under Verwijzingen > Toelichting of a body (the group is made when there is none). */
export const withDetailsLink = (body: string, link: string, lang: Lang = "nl"): string => withReference(body, "explanation", [`- ${link}`], lang);

/**
 * The extras around the section refine: attachments and comments first (the story text links to them), then the sections
 * through `refine` with the placeholders filled in, then the title; at the end a check of the work item as it is stored.
 * With the build-up (`bu`): a comment that exists by its heading ("Aanpak") is updated in place, never posted twice; the
 * group Gerelateerd of Verwijzingen names the related stories; someone else's story gets the short version as a comment and keeps its text
 * (with `replace`: its old text is kept in a comment first); the check reads the build-up back.
 */
export async function refineWithExtras(c: AdoClient, id: number, x: RefineExtras, bodyFile: string | undefined, refine: (bodyFile: string | undefined) => Promise<string>, bu?: BuildUpRun, titleRev?: number): Promise<string> {
  let body = bodyFile ? read(bodyFile) : undefined;
  const comments = x.commentFiles.map((f) => ({ file: f, text: read(f) }));
  const unknown = unknownPlaceholders([body ?? "", ...comments.map((k) => k.text)], x, bu?.replace ? ORIGINAL_KEYS : []);
  if (unknown.length) throw new DpekError(`no file for ${unknown.join(", ")}: give it with --attachment <file> or --comment-file <file>; nothing written`);
  for (const f of x.attachments) read(f);

  const itemUrl = c.workItemUrl(id);
  const lines: string[] = [];
  // the build-up: the related stories (one read), whose story it is, and the comments there are (to update in place)
  let related: Related[] = [];
  let stored: Stored | undefined;
  let theirs = false;
  // the signed-in user: whose story it is, and which comments may be updated (Azure DevOps lets only the author edit one).
  // Unknown counts as someone else's: the text stays and every comment is posted anew.
  const me: Who | undefined = bu ? await signedIn(c) : undefined;
  if (bu) {
    related = bu.related ? await bu.related().catch(() => []) : [];
    if (body !== undefined) {
      stored = await c.get<Stored>(`wit/workitems/${id}`, { $expand: "relations" });
      theirs = !sameUser(stored.fields?.["System.CreatedBy"] as Who | undefined, me);
      body = withTogether(body, togetherLine(related, bu.lang), bu.lang);
    }
  }
  const existing = bu ? await commentsOf(c, id) : [];
  const L = bu ? LABELS[bu.lang] : LABELS.en;
  const writeComment = async (html: string, existingId?: number): Promise<number | "?"> => {
    const route = `wit/workItems/${id}/comments`;
    const inspect = `Check the existing comments on ${itemUrl} before retrying. Earlier steps may already be saved.`;
    try {
      const receipt = existingId === undefined
        ? await c.post<{ id?: number }>(route, { text: html }, COMMENTS)
        : await c.patch<{ id?: number }>(`${route}/${existingId}`, { text: html }, COMMENTS);
      if (trace.dryRun) return existingId ?? "?";
      if (typeof receipt?.id === "number" && Number.isSafeInteger(receipt.id)
          && receipt.id > 0 && (existingId === undefined || receipt.id === existingId)) return receipt.id;
      throw new DpekError(`The comment update was not confirmed. ${inspect}`);
    } catch (e) {
      if (!(e instanceof AdoWriteUncertain)) throw e;
      throw new DpekError(`${e.message}. ${inspect}`);
    }
  };
  /**
   * A comment by its name: updated in place when the signed-in user already wrote one with that heading, else posted. A
   * comment of that name by someone else is left as it is (only its author may edit it): a new one of the user's own.
   */
  const upsert = async (html: string): Promise<{ id: number | string; updated: boolean; others: number }> => {
    const name = commentName(html).toLowerCase();
    const same = bu && name ? existing.filter((e) => commentName(e.text).toLowerCase() === name) : [];
    const have = same.find((e) => sameUser(e.by, me));
    const others = same.filter((e) => !sameUser(e.by, me)).length;
    if (have) {
      return { id: await writeComment(html, have.id), updated: true, others };
    }
    return { id: await writeComment(html), updated: false, others };
  };
  const othersNote = (r: { others: number }) => (r.others ? `; ${r.others} comment(s) of that name by someone else left as they are` : "");

  const links = { attachments: new Map<string, string>(), comments: new Map<string, string>() };
  for (const f of x.attachments) {
    const a = await uploadAttachment(c, id, f);
    links.attachments.set(attachmentKey(a.name), a.url);
    lines.push(`attachment ${a.name}: ${a.url || "(dry-run)"}`);
  }
  // someone else's story replaced on request: its description as it was, kept verbatim in a comment (once), linked from Verwijzingen
  if (bu && body !== undefined && theirs && bu.replace) {
    const old = String(stored?.fields?.["System.Description"] ?? "");
    const have = existing.find((e) => commentName(e.text).toLowerCase() === L.original.toLowerCase());
    const kept = have ? { id: have.id } : old.trim() ? { id: await writeComment(`<h2>${L.original}</h2>${old}`) } : undefined;
    for (const k of ORIGINAL_KEYS) links.comments.set(k, itemUrl);
    if (kept) {
      if (!/\{\{\s*comment\s*:\s*(oorspronkelijke-tekst|original-text)\s*\}\}/i.test(body)) body = withDetailsLink(body, `[${L.original} (${bu.lang === "nl" ? "reactie" : "comment"})](${itemUrl})`, bu.lang);
      lines.push(`comment ${L.original}: ${kept.id ?? "?"} (${have ? "kept from an earlier refine" : "the description before this refine, verbatim"})`);
    }
  }
  for (const k of comments) {
    // a comment may link to an attachment; a link to another comment is the work item, where the comments are
    let text = fillPlaceholders(k.text, links);
    // more related stories than Gerelateerd holds: the rest in the Aanpak comment
    if (bu && related.length > 3 && [LABELS.nl.approach, LABELS.en.approach].some((n) => n.toLowerCase() === commentName(asHtml(text)).toLowerCase())) text += `\n\n**${L.related}:** ${related.slice(3).map((r) => relationText(r, bu.lang)).join(" · ")}`;
    const r = await upsert(asHtml(text));
    links.comments.set(commentKey(k.file), itemUrl);
    lines.push(`comment ${commentKey(k.file)}: ${r.id} (${itemUrl})${r.updated ? ", updated in place" : ""}${othersNote(r)}; update it: dpek workitem comment-update --id ${id} --comment-id ${r.id} --text-file ${k.file}`);
  }

  let result = "";
  // someone else's story: the short version goes on as a comment, the author's text and title stay as they are
  if (bu && body !== undefined && theirs && !bu.replace) {
    const r = await upsert(asHtml(`## ${L.proposal}\n\n${fillPlaceholders(body, links)}`));
    lines.push(`comment ${L.proposal}: ${r.id} (${itemUrl})${r.updated ? ", updated in place" : ""}${othersNote(r)}`);
    const who = (stored?.fields?.["System.CreatedBy"] as { displayName?: string } | undefined)?.displayName || "someone else";
    result = `AB#${id} is ${who}'s story: the short version is comment ${r.id}, its text and title are untouched; to replace them: run it again with --replace (the old text is kept in a comment "${L.original}")`;
    if (!trace.dryRun) lines.push(...(await verify(c, id, { attachments: x.attachments, commentFiles: x.commentFiles })));
    return [result, ...lines].join("\n");
  }
  if (body !== undefined) {
    const dir = mkdtempSync(join(tmpdir(), "dpek-refine-"));
    try {
      const filled = join(dir, basename(bodyFile!));
      writeFileSync(filled, fillPlaceholders(body, links), "utf8");
      result = await refine(filled);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  if (x.title) {
    const guard = titleRev === undefined ? [] : [{ op: "test", path: "/rev", value: titleRev }];
    await c.jsonPatch("PATCH", `wit/workitems/${id}`, [...guard, { op: "add", path: "/fields/System.Title", value: x.title }]);
    lines.push(`title: ${x.title}`);
  }
  if (!trace.dryRun) {
    lines.push(...(await verify(c, id, x, body)));
    // the build-up read back: every part in its place and inside its limits; the related stories as information
    if (bu && body !== undefined) lines.push(...checkStory(await readStored(c, id), bu.lang, bu.limits), ...related.map(overlapLine));
  }
  return [result || `AB#${id} refined: ${itemUrl}`, ...lines].join("\n");
}

type Stored = { fields?: Record<string, unknown>; relations?: { rel: string; url: string; attributes?: { name?: string } }[] };

/** What Azure DevOps holds after the refine, one line per check: ✓ when it holds, ✗ with what differs. */
export async function verify(c: AdoClient, id: number, x: RefineExtras, body?: string): Promise<string[]> {
  const w = await c.get<Stored>(`wit/workitems/${id}`, { $expand: "relations" });
  const f = w.fields ?? {};
  const texts = Object.entries(f).filter(([, v]) => typeof v === "string").map(([k, v]) => [k, String(v)] as const);
  const all = texts.map(([, v]) => v).join("\n");
  const out: string[] = ["check:"];
  const ok = (good: boolean, yes: string, no: string) => out.push(good ? `  ✓ ${yes}` : `  ✗ ${no}`);
  if (x.title) ok(String(f["System.Title"] ?? "") === x.title, "title updated", `title is '${String(f["System.Title"] ?? "")}'`);
  if (body !== undefined) {
    const fences = (body.match(/^\s*(```|~~~)\s*[\w+-]*\s*$/gm) ?? []).length / 2;
    const pres = (all.match(/<pre\b/gi) ?? []).length;
    if (fences >= 1) ok(pres >= Math.floor(fences), `${Math.floor(fences)} code block(s) kept`, `${Math.floor(fences)} code block(s) in the text, ${pres} in the work item`);
    const ac = /^##\s+(acceptatiecriteria|acceptance criteria)\s*$/im.test(body);
    if (ac) ok(String(f["Microsoft.VSTS.Common.AcceptanceCriteria"] ?? "").trim() !== "", "acceptance criteria in their own field", "the acceptance criteria field is empty");
    ok(!/```|^\s*#{1,6}\s/m.test(all.replace(/<pre\b[\s\S]*?<\/pre>/gi, "")), "no raw markdown left", "raw markdown (``` or # headings) left in a field");
  }
  const attached = new Set((w.relations ?? []).filter((r) => r.rel === "AttachedFile").map((r) => String(r.attributes?.name ?? "").toLowerCase()));
  if (x.attachments.length) ok(x.attachments.every((a) => attached.has(attachmentKey(a))), `${x.attachments.length} attachment(s) attached`, `missing attachment(s): ${x.attachments.filter((a) => !attached.has(attachmentKey(a))).map((a) => basename(a)).join(", ")}`);
  if (x.commentFiles.length) out.push(`  ✓ ${x.commentFiles.length} comment(s) published`);
  const left = (all.match(PLACEHOLDER) ?? []).length;
  if (body !== undefined || x.commentFiles.length) ok(left === 0, "all placeholders resolved", `${left} placeholder(s) left`);
  return out;
}
