// dpek demo: show what a story made. One file per demo (demo.json) with the facts dpek read (story, criteria, pull requests,
// the Fabric items they changed, each with its portal link) and the words the agent wrote; two results from it: the slides
// of the sprint review (for users, no technology) and the page to show it live in Fabric to the team. docs/demo.md
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configHome } from "./configHome.js";
import { DpekError } from "./errors.js";
import { itemFolder } from "./fabric-testplan.js";
import { isDevOnlyFile } from "./prUserActions.js";
import { mdText } from "./storyBuildUp.js";

export type Lang = "nl" | "en";
export type For = "slides" | "live";

export interface Link {
  id?: string;
  name: string;
  type: string;
  url: string;
  /** false: the form of this link follows the pattern of the others and was not tried */
  verified: boolean;
}
export interface Facts {
  state: string;
  done: boolean;
  prs: { id: number; repo: string; title: string; status: string; url: string }[];
  criteria: { text: string; result: "pass" | "fail" | "notrun" }[];
  /** what the pull requests changed that has a place in Fabric; without a link: not in the workspace of this demo */
  items: { name: string; type: string; link?: Link }[];
  /** the dbt models they changed: tables to open in the lakehouse or warehouse */
  tables: string[];
  /** how the last run of a changed pipeline or notebook ended, as Fabric says */
  runs: { item: string; status: string; start?: string; end?: string }[];
  /** the text a number on a slide may come from */
  source: string;
}
/**
 * What there is to see: an item in Fabric, the outcome of its last run, the place in the repository, the outcome of the build,
 * or any other page (a report, the website).
 */
export type Kind = "item" | "run" | "repo" | "build" | "page";
/** One thing to open while you tell it, with a real screenshot of it. */
export interface Show {
  /** the name of its screenshot: images/<shot>.png */
  shot: string;
  kind: Kind;
  /** an item of the workspace: its name, or name.Type when two have that name */
  item?: string;
  /** or a page of its own */
  url?: string;
  /** for the team: what you point at there */
  point: string;
  /** also a slide of the sprint review */
  slide: boolean;
  /** on that slide: what the user sees in the picture */
  caption: string;
}
export interface DemoStory {
  id: number;
  url: string;
  /** false: nobody but the team notices it; one line in the sprint review */
  users: boolean;
  title: string;
  now: string;
  later: string;
  benefit: string;
  todo: string;
  live: string;
  /** why there is nothing to show to users; empty: the slides want a screenshot */
  noPicture: string;
  show: Show[];
  how: string;
  choice: string;
  watch: string;
  question: string;
  facts: Facts;
}
export interface Demo {
  slug: string;
  title: string;
  lang: Lang;
  workspace?: { id: string; name: string };
  /** technical words this team's users do know */
  allowWords: string[];
  /** a number that is not in the story: where it comes from */
  numbers: { value: string; source: string }[];
  stories: DemoStory[];
}

export const LIMITS = { title: 10, cell: 20, line: 16, pictures: 3 } as const;

export const shotFile = (x: Pick<Show, "shot">) => `images/${x.shot}.png`;
const isPng = (f: string) => existsSync(f) && readFileSync(f).subarray(1, 4).toString("latin1") === "PNG";
export const hasShot = (folder: string, x: Pick<Show, "shot">) => /^[\w-]+$/.test(x.shot ?? "") && isPng(join(folder, shotFile(x)));

export const demosHome = (env: NodeJS.ProcessEnv) => join(configHome(env), "demos");
export const demoFolder = (env: NodeJS.ProcessEnv, slug: string) => join(demosHome(env), slug);
export const demoFile = (env: NodeJS.ProcessEnv, slug: string) => join(demoFolder(env, slug), "demo.json");

export function readDemo(env: NodeJS.ProcessEnv, slug: string): Demo {
  const file = /^[a-z0-9-]+$/.test(slug) ? demoFile(env, slug) : "";
  if (!file || !existsSync(file)) throw new DpekError(`no demo '${slug}' on this PC: dpek demo list`);
  let d: Demo;
  try {
    d = JSON.parse(readFileSync(file, "utf8")) as Demo;
  } catch (e) {
    throw new DpekError(`${file} is not JSON: ${(e as Error).message}`);
  }
  if (!Array.isArray(d?.stories) || d.stories.some((s) => !s || typeof s !== "object" || !s.facts)) throw new DpekError(`${file} has no stories with their facts: dpek demo start makes it again`);
  return d;
}
export const writeDemo = (env: NodeJS.ProcessEnv, d: Demo) => writeFileSync(demoFile(env, d.slug), `${JSON.stringify(d, null, 2)}\n`, "utf8");

export const listDemos = (env: NodeJS.ProcessEnv): string[] => (existsSync(demosHome(env)) ? readdirSync(demosHome(env)).filter((s) => existsSync(demoFile(env, s))).sort() : []);

// ---- from the story ------------------------------------------------------------------------------------------------------

const one = (md: string) => mdText(md.replace(/==/g, "")).replace(/\s+/g, " ").trim();

/** The Nu | Straks table of a story, and what it brings (after "zodat"); "" where the story does not say it. */
export function fromStory(md: string): { now: string; later: string; benefit: string } {
  const lines = md.split("\n");
  const cells = (l: string) => l.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((c) => one(c));
  const head = lines.findIndex((l) => /^\s*\|/.test(l) && /^(nu\|straks|now\|later)$/i.test(cells(l).join("|")));
  const row = head < 0 ? [] : cells(lines.slice(head + 1).find((l) => /^\s*\|/.test(l) && !/^\s*\|\s*:?-/.test(l)) ?? "");
  const text = one(md.split(/^\s*\|/m)[0]);
  const why = /\b(?:zodat|so that)\s+([^.]+)/i.exec(text)?.[1].trim() ?? "";
  const placeholder = (s: string) => (/^<.*>$/.test(s) ? "" : s);
  return { now: placeholder(row[0] ?? ""), later: placeholder(row[1] ?? ""), benefit: why ? why[0].toUpperCase() + why.slice(1) : "" };
}

/** The Fabric items among the changed paths, each once: the item folders of git integration. */
export function changedItems(files: string[]): { name: string; type: string }[] {
  const seen = new Map<string, { name: string; type: string }>();
  for (const f of files) {
    const it = itemFolder(f);
    if (it) seen.set(`${it.name}.${it.type}`.toLowerCase(), { name: it.name, type: it.type });
  }
  return [...seen.values()];
}

export const changedTables = (files: string[]): string[] => [...new Set(files.flatMap((f) => /(?:^|\/)models\/(?:.*\/)?([^/]+)\.sql$/i.exec(f)?.[1] ?? []))];

/** What the agent captures at each kind of step. */
export const captureHint = (x: Show, type: string): string =>
  ({
    item: { DataPipeline: "the canvas with the activities", Notebook: "the cell that changed, with its output", Lakehouse: "the table with its rows", Warehouse: "the table with its rows", Report: "the visual that changed" }[type] ?? "what the story changed",
    run: "its recent runs: the last one with its status, time and duration",
    repo: "the folder with the changed files",
    build: "the stages with their result",
    page: "the part of the page that changed",
  })[x.kind] ?? "what the story changed";

/**
 * The steps to start from: how the changed items look and how their last run ended, the build, the place in the repository.
 * What users recognise (a pipeline, a table, a report) is marked for the slides; code, repository and build are for the team.
 */
export function proposedSteps(id: number, o: { items: Facts["items"]; build?: string; repo: string[] }): Show[] {
  const out: Omit<Show, "shot">[] = [];
  const add = (x: Partial<Show> & { kind: Kind }) => out.push({ point: "", slide: false, caption: "", ...x });
  for (const i of o.items.filter((x) => x.link).slice(0, 4)) {
    const item = `${i.name}.${i.type}`;
    add({ kind: "item", item, slide: i.type !== "Notebook" });
    if (i.type === "DataPipeline") add({ kind: "run", item, slide: true });
  }
  if (!out.some((x) => x.kind === "run")) {
    const nb = o.items.find((i) => i.link && i.type === "Notebook");
    if (nb) add({ kind: "run", item: `${nb.name}.${nb.type}` });
  }
  if (o.build) add({ kind: "build", url: o.build });
  for (const url of o.repo.slice(0, 2)) add({ kind: "repo", url });
  let pictures = 0;
  return out.map((x, i) => ({ shot: `${id}-${i + 1}`, ...x, slide: x.slide && ++pictures <= LIMITS.pictures }));
}

/** Where a change is in its repository: the item folder, or the folder of its first file, on the branch that holds it. */
export function repoUrl(prUrl: string, files: string[], branch: string): string | undefined {
  const first = files.find((f) => itemFolder(f)) ?? files.find((f) => !isDevOnlyFile(f)) ?? files[0];
  if (!first || !branch) return undefined;
  const folder = itemFolder(first)?.folder ?? first.split("/").slice(0, -1).join("/");
  return `${prUrl.replace(/\/pullrequest\/\d+$/, "")}?path=${encodeURIComponent(`/${folder}`)}&version=GB${encodeURIComponent(branch)}`;
}

export const usersNotice = (files: string[]): boolean => !files.length || files.some((f) => !isDevOnlyFile(f));

/** New facts below the words that were written already: a second `start` never throws text away. */
export function merge(old: Demo | undefined, next: Demo): Demo {
  if (!old) return next;
  const kept = next.stories.map((n) => {
    const o = old.stories.find((s) => s.id === n.id);
    return o ? { ...n, ...o, url: n.url, show: o.show?.length ? o.show : n.show, facts: n.facts } : n;
  });
  return { ...next, title: old.title, allowWords: old.allowWords ?? [], numbers: old.numbers ?? [], stories: [...kept, ...old.stories.filter((s) => !next.stories.some((n) => n.id === s.id))] };
}

// ---- links ---------------------------------------------------------------------------------------------------------------

/** The link of one step: its own https page, or the item of the workspace with that name (case does not matter). */
export function linkOf(s: Show, all: Link[]): Link | string {
  if (s.url) {
    try {
      if (/^https?:$/.test(new URL(s.url).protocol)) return { name: s.item || new URL(s.url).hostname, type: "", url: s.url, verified: true };
    } catch {
      // said below
    }
    return `'${s.url}' is not a web link`;
  }
  const want = (s.item ?? "").trim().toLowerCase();
  if (!want) return "a step needs an item (its name in the workspace) or a url";
  const hits = all.filter((i) => i.name.toLowerCase() === want || `${i.name}.${i.type}`.toLowerCase() === want);
  if (hits.length === 1) return hits[0];
  return hits.length ? `'${s.item}' is ${hits.map((h) => `${h.name}.${h.type}`).join(" and ")}: name one of them` : `'${s.item}' is not in the workspace (dpek demo items)`;
}

// ---- the check -----------------------------------------------------------------------------------------------------------

/** Words of the builders: on a slide for users they say nothing. */
const TECH =
  /\b(pipelines?|notebooks?|lakehouses?|warehouses?|workspaces?|pull ?requests?|prs?|commits?|branch(?:es)?|repo(?:sitor(?:y|ies))?s?|dbt|spark|delta|merge[dn]?|deploy\w*|sql|json|ya?ml|python|api|schema'?s?|bronze|silver|gold|etl|elt|refactor\w*|ci\/cd|unit ?tests?)\b/gi;
const CODE = /`|\b[a-z0-9]+_[a-z0-9_]+\b|\b\w+\.(?:py|sql|ya?ml|json|csv)\b/i;
const words = (t: string) => t.trim().split(/\s+/).filter(Boolean).length;
const digits = (t: string) => (t.match(/\d+(?:[.,]\d+)*/g) ?? []).map((n) => n.replace(/[.,]/g, ""));

export interface DemoCheck {
  errors: string[];
  notes: string[];
}

export function checkDemo(d: Demo, folder: string, all: Link[], what: For): DemoCheck {
  const errors: string[] = [];
  const notes: string[] = [];
  const allowed = new Set((d.allowWords ?? []).map((w) => w.toLowerCase()));
  const sourced = new Set((d.numbers ?? []).filter((n) => n.source?.trim()).flatMap((n) => digits(n.value)));
  for (const s of d.stories) {
    const at = `story ${s.id}`;
    const err = (m: string) => errors.push(`${at}: ${m}`);
    const say = (k: string, v: unknown, max: number): string => {
      const t = typeof v === "string" ? v.trim() : "";
      if (!t) err(`${k} is empty`);
      else if (words(t) > max) err(`${k} has ${words(t)} words, at most ${max}`);
      return t;
    };
    const shown: [string, string][] = [["title", say("title", s.title, LIMITS.title)]];
    const full = what === "live" || s.users;
    if (full) shown.push(["now", say("now", s.now, LIMITS.cell)], ["later", say("later", s.later, LIMITS.cell)]);
    if (what === "slides") {
      if (s.users) {
        shown.push(["benefit", say("benefit", s.benefit, LIMITS.line)], ["todo", say("todo", s.todo, LIMITS.line)]);
        const live = say("live", s.live, LIMITS.line);
        const open = s.facts.prs.filter((p) => p.status === "active");
        if (live && open.length && !/\b(nog niet|vanaf|binnenkort|not yet|from|soon)\b/i.test(live)) err(`live says '${live}', but pull request ${open.map((p) => `!${p.id}`).join(", ")} is not merged`);
        if (/\b(ik|mij|mijn|i|my)\b/i.test(s.benefit ?? "")) err("benefit is in the words of the story (ik, mijn): say it to the user");
        const pics = (s.show ?? []).filter((x) => x.slide);
        if (!pics.length && !s.noPicture?.trim()) err("no screenshot for users: set slide on a step of show (the pipeline, the outcome, the report, the website), or say in noPicture why there is nothing to see");
        if (pics.length > LIMITS.pictures) err(`${pics.length} screenshots on slides, at most ${LIMITS.pictures}: keep what the user recognises`);
        for (const x of pics) {
          if (!hasShot(folder, x)) err(`screenshot ${x.shot} is not made: dpek demo shots --id ${d.slug}`);
          shown.push([`caption of ${x.shot}`, say(`caption of ${x.shot}`, x.caption, LIMITS.line)]);
          const run = x.kind === "run" && s.facts.runs.find((r) => r.item === x.item);
          if (run && run.status !== "Completed") notes.push(`${at}: the last run of ${run.item} is '${run.status}': show a run that ended well, or say so`);
        }
      }
      for (const [k, v] of [...shown, ["live", s.users ? (s.live ?? "") : ""] as [string, string]]) {
        const tech = [...new Set([...v.matchAll(TECH)].map((m) => m[0].toLowerCase()))].filter((w) => !allowed.has(w));
        if (tech.length) err(`${k} has a technical word: ${tech.join(", ")} (say what the user sees; allowWords when your users do know it)`);
        else if (CODE.test(v)) err(`${k} has a code name: say what it is`);
      }
    } else {
      if (!Array.isArray(s.show) || !s.show.length) err("nothing to open in Fabric: show needs at least one step");
      (s.show ?? []).forEach((x, i) => {
        const l = linkOf(x, all);
        if (typeof l === "string") err(`step ${i + 1}: ${l}`);
        if (!x.point?.trim()) err(`step ${i + 1} (${x.kind}): point is empty: say what you point at there, or take the step out`);
        if (!hasShot(folder, x)) notes.push(`${at}: step ${i + 1} has no screenshot in reserve (${x.shot})`);
      });
      say("how", s.how, 40);
    }
    // a number nobody can point to is not shown; a date under live is not one of those
    const known = new Set([...digits(s.facts.source), ...sourced]);
    for (const [k, v] of shown) for (const n of digits(v)) if (!known.has(n)) err(`${k} has the number ${n}, which is not in the story: name its source under numbers, or leave it out`);
    const proven = s.facts.criteria.filter((c) => c.result === "pass").length;
    if (s.facts.criteria.length && proven < s.facts.criteria.length) notes.push(`${at}: ${proven} of ${s.facts.criteria.length} criteria recorded as proven on this PC`);
  }
  // one image under two names is a stand-in, not a screenshot of that step
  const seen = new Map<string, string>();
  for (const x of d.stories.flatMap((s) => s.show ?? []).filter((y) => hasShot(folder, y))) {
    const h = createHash("sha256").update(readFileSync(join(folder, shotFile(x)))).digest("hex");
    if (seen.has(h) && seen.get(h) !== x.shot) errors.push(`screenshots ${seen.get(h)} and ${x.shot} are the same image: each step has its own`);
    seen.set(h, x.shot);
  }
  return { errors, notes };
}
