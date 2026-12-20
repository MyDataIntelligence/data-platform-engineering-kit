import { basename, dirname, extname } from "node:path";
import { changedFiles } from "./changes.js";
import type { Ctx } from "./context.js";
import { gitRaw, repoRoot } from "./git.js";
import { learnList, learnShow } from "./learnStore.js";
import { readSeenStories } from "./storyCache.js";
import { loadTeam } from "./team.js";
import { allRows, damagedIndex, isEnvironmentError, placeOfFolder, shareable, storyOfBranch } from "./workErrors.js";

export interface PreventionSuggestion {
  source: "errors" | "learn";
  id: string;
  reason: string;
  prevention: string;
  regression: string;
}

/** The changed paths of one repository of a story, relative to its root. */
export interface RepoPaths {
  name: string;
  root: string;
  paths: string[];
}

interface Scope {
  story?: number;
  title?: string;
  /** Paths of the repository of this folder; without them the changes of the branch are used. */
  paths?: string[];
  /** A story over several repositories: a path only matches evidence of its own repository. */
  repos?: RepoPaths[];
  lang?: "nl" | "en";
}

const TEXT = {
  en: {
    noTree: "Working tree changes unavailable.",
    noBranch: "Branch comparison unavailable. Only working tree changes were considered.",
    noGit: "Git changes unavailable. Only story evidence was considered.",
    otherStory: () => "The current branch belongs to another story. Its paths were excluded.",
    notOfStory: (story: number) => `The current branch does not belong to story ${story}. Its paths were excluded.`,
    damaged: "Local error index is damaged. Results may be incomplete.",
    noErrors: "Unable to read all saved errors.",
    noLesson: "A saved lesson could not be read.",
    noLessons: "Unable to read saved lessons.",
    nothing: "No story or changed files. Supply --story to check before editing.",
    story: "story",
    sameFile: "same file",
    stem: "file stem",
    terms: "story terms",
    seen: "seen",
    lesson: "saved lesson",
    fix: "Check the recorded fix: ",
    reproduce: (when: string, what: string) => `Reproduce ${when} in an isolated test. Verify the fix prevents ${what}.`,
    risk: "Review this recorded risk: ",
    previous: "Review the previous change: ",
    regression: "Add a regression test for the saved behavior: ",
  },
  nl: {
    noTree: "Wijzigingen in de werkmap zijn niet beschikbaar.",
    noBranch: "De vergelijking met de doelbranch is niet beschikbaar. Alleen wijzigingen in de werkmap zijn meegenomen.",
    noGit: "Git-wijzigingen zijn niet beschikbaar. Alleen het bewijs van de story is meegenomen.",
    otherStory: () => "De huidige branch hoort bij een andere story. De paden ervan zijn niet meegenomen.",
    notOfStory: (story: number) => `De huidige branch hoort niet bij story ${story}. De paden ervan zijn niet meegenomen.`,
    damaged: "De lokale foutenindex is beschadigd. De resultaten kunnen onvolledig zijn.",
    noErrors: "Niet alle opgeslagen fouten konden worden gelezen.",
    noLesson: "Een opgeslagen les kon niet worden gelezen.",
    noLessons: "De opgeslagen lessen konden niet worden gelezen.",
    nothing: "Geen story en geen gewijzigde bestanden. Geef --story mee om vooraf te controleren.",
    story: "story",
    sameFile: "zelfde bestand",
    stem: "bestandsnaam",
    terms: "woorden uit de story",
    seen: "gezien",
    lesson: "opgeslagen les",
    fix: "Controleer de vastgelegde oplossing: ",
    reproduce: (when: string, what: string) => `Reproduceer ${when} in een losse test. Controleer dat de oplossing ${what} voorkomt.`,
    risk: "Beoordeel dit vastgelegde risico: ",
    previous: "Beoordeel de eerdere wijziging: ",
    regression: "Voeg een regressietest toe voor het vastgelegde gedrag: ",
  },
} as const;
type Words = (typeof TEXT)["en" | "nl"];

/** The branch's changes against its target, plus what is staged, unstaged and untracked. */
function changed(ctx: Ctx, warnings: string[], T: Words): string[] {
  const paths: string[] = [];
  try {
    const root = repoRoot(ctx.cwd);
    const status = gitRaw(root, ["--no-optional-locks", "status", "--porcelain=v1", "--no-renames", "-z", "-uall"]);
    if (status.status) warnings.push(T.noTree);
    else paths.push(...status.stdout.split("\0").filter(Boolean).map(line => line.slice(3)));
    try {
      paths.push(...changedFiles(root, loadTeam(root), { env: ctx.env }).files);
    } catch {
      warnings.push(T.noBranch);
    }
  } catch {
    warnings.push(T.noGit);
  }
  return paths;
}

const generic = new Set("the this with into from voor van het een deze met new update change aanpassen fix story task test tests main model models config index pipeline pipelines data json yaml sql file load source".split(" "));
const words = (s: string) => new Set((s.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().match(/[\p{L}\d]+/gu) ?? []).filter(w => w.length >= 3 && !generic.has(w) && !/^\d+$/.test(w)));
const clean = (s: string) => shareable(s).replace(/[\x00-\x1f\x7f]+/g, " ").trim().slice(0, 220);

/**
 * File names every project of a kind has (each Fabric notebook is `<name>.Notebook/notebook-content.py`): the name
 * alone says nothing about the file, so evidence must name the folder with it.
 */
const STANDARD_NAMES = new Set([
  "notebook-content", "pipeline-content", "__init__", "__main__", "conftest", "dbt_project", "setup", "readme",
  "schema", "sources", "profiles", "packages", "requirements", "definition", "manifest", "azure-pipelines",
]);

interface Names {
  /** File names without extension that identify a file on their own. */
  stems: Set<string>;
  /** `<parent folder>/<name>` of the files with a standard name. */
  anchored: string[];
}

function namesOf(paths: string[]): Names {
  const names: Names = { stems: new Set(), anchored: [] };
  for (const path of paths) {
    const stem = basename(path, extname(path)).toLowerCase();
    const parent = basename(dirname(path)).toLowerCase();
    if (STANDARD_NAMES.has(stem)) {
      if (parent && parent !== ".") names.anchored.push(parent + "/" + stem);
    } else if (stem.length >= 4 && words(stem).size) names.stems.add(stem);
  }
  return names;
}

/** The name of a changed file that this evidence mentions, if any. */
function namedIn(text: string, names: Names): string | undefined {
  const lower = text.toLowerCase().replace(/\\/g, "/");
  const tokens = new Set(lower.match(/[\p{L}\d_-]+/gu) ?? []);
  return [...names.stems].find(s => tokens.has(s)) ?? names.anchored.find(a => lower.includes(a));
}

/** Local advice only. Never copy personal lesson text into published PRs or shared summaries. */
export function prevention(ctx: Ctx, scope: Scope = {}) {
  const T: Words = TEXT[scope.lang ?? "en"];
  const warnings: string[] = [];
  const place = placeOfFolder(ctx.cwd, ctx.env);
  const branchStory = storyOfBranch(place.branch);
  const story = scope.story ?? branchStory;
  const title = scope.title ?? (story ? readSeenStories(ctx.env)[story]?.title : undefined);
  const given = scope.paths !== undefined || scope.repos !== undefined;
  // a story named on a branch that is not its own (another story's, or main): that branch's changes say nothing about it
  const foreign = scope.story !== undefined && branchStory !== scope.story && !given;
  if (foreign) warnings.push(branchStory ? T.otherStory() : T.notOfStory(scope.story!));
  const repos: RepoPaths[] = scope.repos
    ?? [{ name: place.repo ?? "", root: ctx.cwd, paths: scope.paths ?? (foreign ? [] : changed(ctx, warnings, T)) }];
  // several repositories: a path is only itself with its repository in front (README.md of one is not that of another)
  const shown = (repo: RepoPaths, path: string) => (scope.repos ? repo.name + "/" + path : path);
  const paths = [...new Set(repos.flatMap(r => r.paths.map(p => shown(r, p))))].sort();
  const names = new Map(repos.map(r => [r, namesOf(r.paths)]));
  const terms = words(title ?? "");
  const ranked: { score: number; suggestion: PreventionSuggestion }[] = [];

  function match(sameStory: boolean, text: string, from: RepoPaths[], exactPath?: string) {
    if (sameStory) return { score: 4, why: T.story + " #" + story };
    if (exactPath) return { score: 3, why: T.sameFile + " " + clean(exactPath) };
    for (const repo of from) {
      const name = namedIn(text, names.get(repo)!);
      if (name) return { score: 2, why: T.stem + " " + clean(name) };
    }
    const evidence = words(text);
    const hits = [...terms].filter(t => evidence.has(t));
    if (hits.length >= 2) return { score: 1, why: T.terms + " " + clean(hits.slice(0, 4).join(", ")) };
  }

  try {
    if (damagedIndex(ctx.env)) warnings.push(T.damaged);
    for (const row of allRows(ctx.env)) {
      if (!row.cause || !row.fix || isEnvironmentError(row)) continue;
      // a local record of a known repository only says something about that repository's files
      const own = row.status !== "team" && row.repo ? repos.filter(r => r.name.toLowerCase() === row.repo!.toLowerCase()) : repos;
      if (!own.length) continue;
      const hit = match(!!story && row.story === story, [row.title, row.message, row.when, row.cause, row.fix].join(" "), own);
      if (!hit) continue;
      ranked.push({ score: hit.score, suggestion: {
        source: "errors", id: row.id, reason: hit.why + " · " + row.status + " · " + T.seen + " " + row.count + "x",
        prevention: T.fix + clean(row.fix),
        regression: T.reproduce(clean(row.when || row.cause), clean(row.title || row.message)),
      } });
    }
  } catch {
    warnings.push(T.noErrors);
  }

  const lessons = new Set<string>();
  for (const repo of repos) {
    // lessons are kept per repository: read them from the repository the paths are in
    const here = { ...ctx, cwd: repo.root };
    try {
      const pathSet = new Set(repo.paths);
      for (const meta of learnList(here)) {
        if (lessons.has(meta.id)) continue;
        try {
          const { facts, explanation } = learnShow(here, meta.id);
          const file = facts?.files.flatMap(f => [f.path, f.oldPath]).find(p => p && pathSet.has(p));
          const risk = Array.isArray(explanation.risks) && explanation.risks.find(r => typeof r === "string" && r.trim());
          const sameStory = !!story && storyOfBranch(meta.source.branch) === story;
          const hit = match(sameStory, [meta.title, risk || ""].join(" "), [repo], file ? shown(repo, file) : undefined);
          if (!hit) continue;
          lessons.add(meta.id);
          ranked.push({ score: hit.score, suggestion: {
            source: "learn", id: meta.id, reason: hit.why + " · " + T.lesson,
            prevention: risk ? T.risk + clean(risk) : T.previous + clean(meta.title),
            regression: T.regression + clean(String(explanation.after || meta.title)),
          } });
        } catch {
          warnings.push(T.noLesson);
        }
      }
    } catch {
      warnings.push(T.noLessons);
    }
  }
  if (!paths.length && !story && !title) warnings.push(T.nothing);
  const suggestions = ranked.sort((a,b) => b.score - a.score).slice(0, 5).map(r => r.suggestion);
  return { story, paths, warnings: [...new Set(warnings)], suggestions };
}
