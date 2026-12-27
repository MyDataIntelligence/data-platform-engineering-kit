import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { AdoHttpError, type AdoClient } from "./ado.js";
import { DpekError } from "./errors.js";
import { dpekDir, ensureDir } from "./dpekDir.js";
import { ACCEPTANCE_FIELD, DEFAULT_LAYOUT, typeLayout, type FieldLayout } from "./fieldLayout.js";
import { readUtf8, type TeamConfig } from "./team.js";

/** Where a work item template lives in a team repository, in this order (after the path named in team.yaml). */
export const TEMPLATE_ASSET_DIRS = [".agents/skills/_shared/assets", "skills/_shared/assets"];

export interface FoundTemplate {
  text: string;
  /** For the one result line: a repo path, Azure DevOps "<name>", or built-in with the reason. */
  source: string;
  kind: "file" | "devops" | "built-in";
  warning?: string;
  /** the nu-straks story build-up (lib/storyBuildUp.ts) */
  buildUp?: boolean;
}

/** (a) the path in team.yaml, (b) the standard files of the repository. Undefined when neither exists. */
export function localTemplate(root: string, configured: string | undefined, fileName: string): FoundTemplate | undefined {
  const candidates = [configured, ...TEMPLATE_ASSET_DIRS.map((d) => `${d}/${fileName}`)].filter(Boolean) as string[];
  for (const c of candidates) {
    const p = join(root, c);
    if (!existsSync(p)) continue;
    try {
      const warning = configured && configured !== c ? CONFIGURED_TEMPLATE_MISSING : undefined;
      return { text: readUtf8(p), source: c, kind: "file", ...(warning ? { warning } : {}) };
    } catch {
      throw new DpekError("Could not read the work item template. Check that the selected template is a readable file.");
    }
  }
  return undefined;
}

const TTL_OK_MS = 24 * 60 * 60 * 1000;
const TTL_ABSENT_MS = 10 * 60 * 1000;

interface TemplateLookup {
  text?: string;
  name?: string;
  note?: string;
  failed?: true;
}
type CacheEntry = Omit<TemplateLookup, "failed"> & { at: number; ok: boolean };
type Cached = CacheEntry & { validatedText: true };

const cacheFile = (root: string) => dpekDir(root, "cache", "devops-templates.json");

function readCache(root: string): Record<string, Cached> {
  try {
    return JSON.parse(readFileSync(cacheFile(root), "utf8")) as Record<string, Cached>;
  } catch {
    return {};
  }
}

function writeCache(root: string, key: string, v?: CacheEntry): void {
  try {
    const f = cacheFile(root);
    const cache = readCache(root);
    if (v) cache[key] = { ...v, validatedText: true };
    else if (key in cache) delete cache[key];
    else return;
    ensureDir(dirname(f));
    writeFileSync(f, JSON.stringify(cache), "utf8");
  } catch {
    /* a cache that cannot be written only costs a later call */
  }
}

const htmlToMarkdown = (html: string): string =>
  html
    .replace(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/gi, "\n\n## $1\n\n")
    .replace(/<li[^>]*>/gi, "\n- ")
    .replace(/<\/(p|div|ul|ol)>|<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

/** The template's main text field (Description, or ReproSteps for a Bug) and acceptance criteria as markdown with `## ` sections; undefined without headings. */
export function devopsTemplateText(fields: Record<string, unknown>, layout: FieldLayout = DEFAULT_LAYOUT): string | undefined {
  const textField = (field: string) => {
    const value = fields[field];
    if (value === undefined || value === null) return "";
    if (typeof value !== "string") throw new DpekError("Invalid text field in the work item template.");
    return htmlToMarkdown(value);
  };
  const desc = textField(layout.primary);
  const ac = layout.acceptance === layout.primary ? "" : textField(ACCEPTANCE_FIELD);
  const text = [desc, ac && !/^##\s+acceptance/im.test(desc) ? `## Acceptance criteria\n\n${ac}` : ""].filter(Boolean).join("\n\n");
  return /^##\s+\S/m.test(text) ? `${text}\n` : undefined;
}

/**
 * (c) the work item template of the team in Azure DevOps for this type. Called only when (a) and (b) found nothing,
 * once per day per type (confirmed absence for ten minutes). Failed reads explain the fallback and are not cached.
 * Several templates: the one whose name contains the type or "story"; otherwise none is chosen and `note` says why.
 */
export async function devopsTemplate(root: string, client: AdoClient, team: TeamConfig, type: string, now = Date.now(), refresh = false): Promise<TemplateLookup> {
  const teamName = String((team.azureDevOps as { team?: string } | undefined)?.team ?? `${client.remote.project} Team`);
  const key = `${client.remote.org}/${client.remote.project}/${teamName}/${type}`;
  const hit = readCache(root)[key];
  // Older caches may contain strings produced by coercing malformed template fields.
  if (!refresh && hit?.ok && hit.validatedText === true && now - hit.at < (hit.text ? TTL_OK_MS : TTL_ABSENT_MS))
    return { text: hit.text, name: hit.name, note: hit.note };
  // the same lookup already on its way (the item and its criteria are read side by side): its answer, not a second read
  const flight = `${root}|${key}`;
  const same = asking.get(flight);
  if (same) return same;
  const p = askDevops(root, client, teamName, key, type, now);
  asking.set(flight, p);
  try {
    return await p;
  } finally {
    asking.delete(flight);
  }
}

const asking = new Map<string, Promise<TemplateLookup>>();

async function askDevops(root: string, client: AdoClient, teamName: string, key: string, type: string, now: number): Promise<TemplateLookup> {
  const tc = client.forTeam(teamName);
  let result: CacheEntry;
  try {
    const list = (await tc.get<{ value?: { id: string; name: string }[] }>("wit/templates", { workitemtypename: type }))?.value;
    if (!Array.isArray(list) || list.some(t => !t || typeof t.id !== "string" || !t.id || typeof t.name !== "string"))
      throw new DpekError("Invalid template list.");
    const want = (n: string) => n.toLowerCase().includes(type.toLowerCase()) || /story/i.test(n);
    const pick = list.length === 1 ? list[0] : list.filter((t) => want(t.name)).length === 1 ? list.find((t) => want(t.name)) : undefined;
    if (!pick) {
      result = { at: now, ok: true, note: list.length ? `Azure DevOps has ${list.length} templates for ${type} and none is clearly the one: ${list.map((t) => t.name).join(", ")}` : undefined };
    } else {
      const t = await tc.get<{ fields?: Record<string, unknown> }>(`wit/templates/${encodeURIComponent(pick.id)}`);
      if (!t?.fields || typeof t.fields !== "object" || Array.isArray(t.fields))
        throw new DpekError("Invalid template fields.");
      const text = devopsTemplateText(t.fields, await typeLayout(root, client, type, now));
      result = text ? { at: now, ok: true, text, name: pick.name } : { at: now, ok: true, note: `Azure DevOps template "${pick.name}" has no ## headings in its text` };
    }
  } catch (error) {
    // When an explicit refresh fails, do not bring back its previous cached answer on the next call.
    writeCache(root, key);
    const status = error instanceof AdoHttpError ? ` (HTTP ${error.status})` : "";
    return { failed: true, note: `could not read the Azure DevOps team template${status}; check access or connection and retry with --refresh-template` };
  }
  writeCache(root, key, result);
  return { text: result.text, name: result.name, note: result.note };
}

export interface FindOpts {
  root: string;
  client?: AdoClient;
  team: TeamConfig;
  type: string;
  configured?: string;
  fileName: string;
  builtIn: string;
  now?: number;
  /** Ask Azure DevOps again instead of using the cached answer (`--refresh-template`). */
  refresh?: boolean;
}

const CONFIGURED_TEMPLATE_MISSING = "The configured work item template was not found. Using the next available template.";

/** The fixed order: (a) team.yaml path, (b) repository files, (c) the team's Azure DevOps template, (d) built-in. */
export async function findWorkItemTemplate(o: FindOpts): Promise<FoundTemplate> {
  const local = localTemplate(o.root, o.configured, o.fileName);
  if (local) return local;
  const d = o.client ? await devopsTemplate(o.root, o.client, o.team, o.type, o.now, o.refresh) : {};
  const warning = o.configured ? CONFIGURED_TEMPLATE_MISSING : undefined;
  if (d.text) return { text: d.text, source: `Azure DevOps "${d.name}"`, kind: "devops", ...(warning ? { warning } : {}) };
  const why = d.note ?? "no team template found";
  const again = o.client && !o.refresh && !d.failed ? "; added one in Azure DevOps? run again with --refresh-template" : "";
  return { text: o.builtIn, source: `built-in (${why}; add ${TEMPLATE_ASSET_DIRS[0]}/${o.fileName} to use your own${again})`, kind: "built-in", ...(warning ? { warning } : {}) };
}
