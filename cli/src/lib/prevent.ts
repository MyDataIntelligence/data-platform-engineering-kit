import { basename, extname } from "node:path";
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

interface Scope { story?: number; paths?: string[]; title?: string }

function changed(ctx: Ctx, warnings: string[]): string[] {
  const paths: string[] = [];
  try {
    const root = repoRoot(ctx.cwd);
    const status = gitRaw(root, ["--no-optional-locks", "status", "--porcelain=v1", "--no-renames", "-z", "-uall"]);
    if (status.status) warnings.push("Working tree changes unavailable.");
    else paths.push(...status.stdout.split("\0").filter(Boolean).map(line => line.slice(3)));
    try {
      paths.push(...changedFiles(root, loadTeam(root), { env: ctx.env }).files);
    } catch {
      warnings.push("Branch comparison unavailable. Only working tree changes were considered.");
    }
  } catch {
    warnings.push("Git changes unavailable. Only story evidence was considered.");
  }
  return paths;
}

const generic = new Set("the this with into from voor van het een deze met new update change aanpassen fix story task test tests main model models config index pipeline pipelines data json yaml sql file load source".split(" "));
const words = (s: string) => new Set((s.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().match(/[\p{L}\d]+/gu) ?? []).filter(w => w.length >= 3 && !generic.has(w) && !/^\d+$/.test(w)));
const clean = (s: string) => shareable(s).replace(/[\x00-\x1f\x7f]+/g, " ").trim().slice(0, 220);

/** Local advice only. Never copy personal lesson text into published PRs or shared summaries. */
export function prevention(ctx: Ctx, scope: Scope = {}) {
  const warnings: string[] = [];
  const place = placeOfFolder(ctx.cwd, ctx.env);
  const branchStory = storyOfBranch(place.branch);
  const story = scope.story ?? branchStory;
  const title = scope.title ?? (story ? readSeenStories(ctx.env)[story]?.title : undefined);
  const mismatch = story && branchStory && story !== branchStory && !scope.paths;
  if (mismatch) warnings.push("The current branch belongs to another story. Its paths were excluded.");
  const paths = [...new Set(scope.paths ?? (mismatch ? [] : changed(ctx, warnings)))].sort();
  const stems = new Set(paths.map(p => basename(p, extname(p)).toLowerCase()).filter(s => s.length >= 4 && words(s).size));
  const terms = words(title ?? "");
  const ranked: { score: number; suggestion: PreventionSuggestion }[] = [];
  function match(sameStory: boolean, text: string, exactPath?: string) {
    if (sameStory) return { score: 4, why: "story #" + story };
    if (exactPath) return { score: 3, why: "same file " + clean(exactPath) };
    const tokens = new Set(text.toLowerCase().match(/[\p{L}\d_-]+/gu) ?? []);
    const stem = [...stems].find(s => tokens.has(s));
    if (stem) return { score: 2, why: "file stem " + clean(stem) };
    const evidence = words(text);
    const hits = [...terms].filter(t => evidence.has(t));
    if (hits.length >= 2) return { score: 1, why: "story terms " + clean(hits.slice(0, 4).join(", ")) };
  }
  try {
    if (damagedIndex(ctx.env)) warnings.push("Local error index is damaged. Results may be incomplete.");
    for (const row of allRows(ctx.env)) {
      if (!row.cause || !row.fix || isEnvironmentError(row)) continue;
      if (row.status !== "team" && row.repo && row.repo.toLowerCase() !== place.repo?.toLowerCase()) continue;
      const hit = match(!!story && row.story === story, [row.title, row.message, row.when, row.cause, row.fix].join(" "));
      if (!hit) continue;
      ranked.push({ score: hit.score, suggestion: {
        source: "errors", id: row.id, reason: hit.why + " · " + row.status + " · seen " + row.count + "x",
        prevention: "Check the recorded fix: " + clean(row.fix),
        regression: "Reproduce " + clean(row.when || row.cause) + " in an isolated test. Verify the fix prevents " + clean(row.title || row.message) + ".",
      } });
    }
  } catch {
    warnings.push("Unable to read all saved errors.");
  }
  try {
    const pathSet = new Set(paths);
    for (const meta of learnList(ctx)) {
      try {
        const { facts, explanation } = learnShow(ctx, meta.id);
        const file = facts?.files.flatMap(f => [f.path, f.oldPath]).find(p => p && pathSet.has(p));
        const risk = Array.isArray(explanation.risks) && explanation.risks.find(r => typeof r === "string" && r.trim());
        const hit = match(!!story && storyOfBranch(meta.source.branch) === story, [meta.title, risk || ""].join(" "), file);
        if (!hit) continue;
        ranked.push({ score: hit.score, suggestion: {
          source: "learn", id: meta.id, reason: hit.why + " · saved lesson",
          prevention: risk ? "Review this recorded risk: " + clean(risk) : "Review the previous change: " + clean(meta.title),
          regression: "Add a regression test for the saved behavior: " + clean(String(explanation.after || meta.title)),
        } });
      } catch {
        warnings.push("A saved lesson could not be read.");
      }
    }
  } catch {
    warnings.push("Unable to read saved lessons.");
  }
  if (!paths.length && !story && !title) warnings.push("No story or changed files. Supply --story to check before editing.");
  const suggestions = ranked.sort((a,b) => b.score - a.score).slice(0, 5).map(r => r.suggestion);
  return { story, paths, warnings: [...new Set(warnings)], suggestions };
}
