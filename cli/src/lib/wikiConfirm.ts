import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configHome } from "./configHome.js";
import { DpekError } from "./errors.js";
import { parseWikiLink, safeDecode } from "./wiki.js";

/**
 * Before dpek writes a wiki page an agent picked itself, the user says it is the page they mean. An agent once edited a
 * page with the right name in the wrong wiki; a path or a title it found is a guess, the user's own link is not.
 * No question when: the user named the page in their own words in this chat (its link or its path), the user said yes to
 * this page in the last 12 hours, or the call carries --confirmed (only after the user's yes).
 */

export const CONFIRM_HOURS = 12;
/** Exit code of the question: the agent asks the user one question and runs the command it names (as for a missing team setting). */
export const CONFIRM_EXIT = 3;

export interface PageRef {
  org: string;
  project: string;
  wiki: string;
  path: string;
  /** the browser address of the page (or of the page above a new one) */
  url: string;
}

const norm = (p: string) => safeDecode(p).replace(/-/g, " ").replace(/\/+$/, "").trim().toLowerCase();
const keyOf = (p: PageRef) => [p.org, p.project, p.wiki, norm(p.path)].map((x) => x.toLowerCase()).join("|");
const file = (env: NodeJS.ProcessEnv) => join(configHome(env), "wiki-confirmed.json");

/**
 * The user named this page in their own words: the exact value the agent passed (a link or a path, never a bare name:
 * "Runbooks" is in many sentences), a wiki link to the same page, or its path.
 */
export function namedByUser(asks: string[], page: PageRef, raw?: string): boolean {
  const want = norm(page.path);
  const exact = raw && raw.length > 3 && raw.includes("/") ? raw : undefined;
  for (const a of asks) {
    if (exact && a.includes(exact)) return true;
    for (const m of a.match(/https?:\/\/\S+/g) ?? []) {
      const l = parseWikiLink(m.replace(/[)>\].,;]+$/, ""));
      if (l?.path && norm(l.path) === want) return true;
    }
    // the whole path as text ("/Team/Bekende fouten"), not just the page's name: a name alone is what went wrong
    if (want.includes("/") && want.split("/").filter(Boolean).length > 1 && norm(a).includes(want)) return true;
  }
  return false;
}

function readAll(env: NodeJS.ProcessEnv): Record<string, number> {
  try {
    const j = JSON.parse(readFileSync(file(env), "utf8")) as Record<string, number>;
    return j && typeof j === "object" ? j : {};
  } catch {
    return {};
  }
}

/** The user said yes to this page in the last 12 hours. */
export function confirmedBefore(env: NodeJS.ProcessEnv, page: PageRef, now = Date.now()): boolean {
  const at = readAll(env)[keyOf(page)];
  return typeof at === "number" && now - at < CONFIRM_HOURS * 3_600_000;
}

/** Remembers the user's yes for this page (also after the user named it), old entries dropped. */
export function rememberConfirmed(env: NodeJS.ProcessEnv, page: PageRef, now = Date.now()): void {
  const all = Object.fromEntries(Object.entries(readAll(env)).filter(([, at]) => now - at < CONFIRM_HOURS * 3_600_000));
  all[keyOf(page)] = now;
  try {
    mkdirSync(configHome(env), { recursive: true });
    writeFileSync(file(env), JSON.stringify(all), "utf8");
  } catch {
    /* not remembered: the question comes once more */
  }
}

export type WriteKind = "update" | "create" | "move" | "delete";

/**
 * The question, or nothing. `again` is the same command; the answer names the page's browser link so the user sees at once
 * whether it is the page they mean, and the command to run after their yes. `another`: how this command takes another
 * page (default: a link in --page).
 */
export function confirmPage(o: { kind: WriteKind; page: PageRef; raw?: string; asks: string[]; confirmed: boolean; again: string; another?: string; env: NodeJS.ProcessEnv; now?: number }): void {
  const { page } = o;
  if (o.confirmed || namedByUser(o.asks, page, o.raw)) return rememberConfirmed(o.env, page, o.now);
  // a move or delete always asks once more for this page: undoing it is not one command
  if (o.kind !== "move" && o.kind !== "delete" && confirmedBefore(o.env, page, o.now)) return;
  const what =
    o.kind === "create"
      ? `a new page ${page.path} would be made under this page`
      : o.kind === "move"
        ? `page ${page.path} would be moved`
        : o.kind === "delete"
          ? `page ${page.path} would be deleted`
          : `page ${page.path} would be changed`;
  throw Object.assign(
    new DpekError(
      [
        `nothing was written: ${what} (wiki ${page.wiki}, project ${page.project}), and the user has not named this page. Ask the user first, with the link, in one line:`,
        `  "Is dit de pagina die je bedoelt? ${page.url}"`,
        `After their yes: ${o.again} --confirmed`,
        `Another page: ${o.another ?? 'ask for its link from the browser and run the command with --page "<that link>"'}.`,
      ].join("\n"),
    ),
    { exitCode: CONFIRM_EXIT, confirm: { page: page.path, url: page.url } },
  );
}

/**
 * The question as the JSON commands answer it: kind needsConfirm with the page and its link, so a caller with its own UI
 * can ask and run the same command with --confirmed. Undefined for any other failure.
 */
export function confirmJson(e: unknown): { error: { kind: "needsConfirm"; message: string; page: string; url: string; confirm: "--confirmed" } } | undefined {
  const c = (e as { confirm?: { page: string; url: string } })?.confirm;
  if (!c || (e as { exitCode?: number }).exitCode !== CONFIRM_EXIT) return undefined;
  return { error: { kind: "needsConfirm", message: String((e as Error).message).replace(/^dpek:\s*/, ""), page: c.page, url: c.url, confirm: "--confirmed" } };
}

/** The browser address of a page by its path (the form Azure DevOps opens for any wiki). */
export const pageUrlOf = (orgUrl: string, project: string, wiki: string, path: string): string =>
  `${orgUrl.replace(/\/+$/, "")}/${encodeURIComponent(project)}/_wiki/wikis/${encodeURIComponent(wiki)}?pagePath=${encodeURIComponent(path.startsWith("/") ? path : `/${path}`)}`;

/** The same command again, for the question's "after their yes" (quoted where needed, without --confirmed and --json). */
export function againLine(words: string[]): string {
  const q = (a: string) => (/^[\w@%+=:,./\-]+$/.test(a) ? a : `"${a.replace(/"/g, '\\"')}"`);
  return `dpek ${words.filter((w) => w !== "--confirmed" && w !== "--json").map(q).join(" ")}`;
}
