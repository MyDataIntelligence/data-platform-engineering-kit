import { num, parse } from "../lib/args.js";
import type { Ctx } from "../lib/context.js";
import { DpekError } from "../lib/errors.js";
import { ERROR_SOURCES, allRows, damagedIndex, errorsDir, forget, keptLogs, learn, readSummary, recentError, rowById, searchRows, type ErrorRow, type ErrorSource } from "../lib/workErrors.js";

export const ERRORS_USAGE = `dpek errors list [--source pipeline|fabric-job|notebook|robot|pytest|dbt|test] [--status new|draft|approved|team] [--top N] [--json]   (the errors of your work this PC saw, most seen first; never errors of dpek)
dpek errors search "<error text or words>" [--json]
dpek errors show <id> [--json]
dpek errors learn <id> --cause "<why, one line>" --fix "<what to do, 1-3 lines>" [--when "<when it happens>"] [--title T] [--area fabric|cicd|dbt|tests|environment|<own>] [--link <story|PR|commit>]... [--yes-comment] | learn --error "<error line>" [--source S] --cause ... --fix ... [--yes-comment]   (shares a work fix through the branch PR, section "Fixed errors", in a repository; saved on this PC, after the merge on the wiki and in the team list when a team repository is set. For private verified notes use dpek insights remember. An error of this PC's setup, such as a missing module without a virtual environment, is area environment and stays in the local list only. Without an id: only when one error was logged in the last hour here, else it lists the last 3 and asks which, exit 3)
dpek errors publish [--team-repo <project>/<repo>] [--json]   (now instead of within the hour: the wiki pages per category. No team repository, the default: written from this PC's errors that have a cause and a fix, nothing is asked. With one: fixes of merged pull requests go to its list first)
dpek errors status [--json]   (does it run: the mode (team repository or none), the wiki page, the last run and wiki update, what waits for a merge, the last failure)
dpek errors wiki set <link of the page|"/Bekende fouten"|off|default> [--wiki-project P] [--wiki-name W] | wiki show [--json]   (the wiki page of the known errors on this PC; says whether the page exists; a page that is not there is made at the first publish)
dpek errors approve <id>... [--team-repo <project>/<repo>] [--json]   (only with a team repository and when the user says so: one pull request there with the item, its index and the FAQ; without a team repository it says it is not needed)
dpek errors publish --wiki ["/Page"] [--wiki-project P] [--wiki-name W]   (with a team repository: its older FAQ onto an EXISTING wiki page)
dpek errors sync [--team-repo <project>/<repo>]   (with a team repository: fetch the team's approved errors to this PC)
dpek errors forget <id>   (remove one error from this PC's log)`;

/** `errors learn` without an id while several errors were logged: the agent asks which one (exit 3), nothing is written. */
class WhichError extends DpekError {
  readonly exitCode = 3;
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/** Fixes in the team pack's known-fixes.md that match the query (by the error line, or every word); none outside a repository. */
async function olderFixes(ctx: Ctx, query: string): Promise<{ error: string; fix: string }[]> {
  try {
    const { repoRoot } = await import("../lib/git.js");
    const { KNOWN_FIXES, parseKnownFixes, matchFixes } = await import("../lib/knownFixes.js");
    const { currentTeamFile } = await import("../lib/teamPropose.js");
    const fixes = parseKnownFixes(currentTeamFile(repoRoot(ctx.cwd), KNOWN_FIXES));
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const near = new Set(matchFixes(fixes, query).map((m) => m.fix));
    const { sameWords } = await import("../lib/workErrors.js");
    return fixes.filter((f) => near.has(f) || words.every((w) => `${f.error} ${f.fix}`.toLowerCase().includes(w)) || sameWords(query, f.error)).map((f) => ({ error: f.error, fix: f.fix }));
  } catch {
    return [];
  }
}
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 3)}...` : s);

function rowLine(r: ErrorRow): string {
  const known = r.cause ? ` | ${clip(oneLine(r.cause), 70)}` : "";
  return `${r.id}  ${String(r.count).padStart(3)}x  ${r.last.slice(0, 10)}  ${r.status.padEnd(8)} ${r.source.padEnd(10)} ${clip(r.title || r.message, 90)}${known}`;
}

function showRow(r: ErrorRow, teamRepo: boolean): string {
  return [
    `${r.id} (${r.source}, ${r.status}): ${r.title || clip(r.message, 100)}`,
    `error: ${r.message}`,
    `seen: ${r.count}x, first ${r.first.slice(0, 10)}, last ${r.last.slice(0, 10)}${r.repo ? `, last in ${r.repo}${r.branch ? ` on ${r.branch}` : ""}` : ""}`,
    ...(r.when ? [`when: ${r.when}`] : []),
    r.cause ? `cause: ${r.cause}` : 'cause: not written down yet (dpek errors learn ' + r.id + ' --cause "..." --fix "...")',
    ...(r.fix ? [`fix: ${r.fix}`] : []),
    ...(r.links?.length ? [`links: ${r.links.join(", ")}`] : []),
    ...(r.pr ? [`proposed to the team: ${r.pr}`] : []),
    ...(r.status === "draft" && r.fix ? [teamRepo ? `a draft on this PC; to the team only when the user says so: dpek errors approve ${r.id}` : "kept on this PC; on the wiki after the merge of its pull request, or now: dpek errors publish"] : []),
  ].join("\n");
}

/** dpek errors: the log and knowledge base of work errors (pipelines, Fabric jobs and notebooks, tests). */
export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const [sub, ...rest] = argv;
  const p = parse(
    rest,
    {
      source: { type: "string" },
      status: { type: "string" },
      top: { type: "string" },
      json: { type: "boolean" },
      cause: { type: "string" },
      "yes-comment": { type: "boolean" },
      fix: { type: "string" },
      when: { type: "string" },
      title: { type: "string" },
      area: { type: "string" },
      link: { type: "string", multiple: true },
      error: { type: "string" },
      "team-repo": { type: "string" },
      wiki: { type: "boolean" },
      "wiki-project": { type: "string" },
      "wiki-name": { type: "string" },
    },
    true,
  );
  const v = p.values;
  const pos = p.positionals;
  const source = v.source as ErrorSource | undefined;
  if (source && !ERROR_SOURCES.includes(source)) throw new DpekError(`--source is one of ${ERROR_SOURCES.join(", ")}`);
  const now = (ctx.now ?? Date.now)();

  if (sub === "list" || sub === "search") {
    if (sub === "search" && !pos.length) throw new DpekError('dpek errors search needs the error text or words: dpek errors search "<text>"');
    let rows = allRows(ctx.env);
    if (sub === "search") rows = searchRows(rows, pos.join(" "));
    if (source) rows = rows.filter((r) => r.source === source);
    if (v.status) rows = rows.filter((r) => r.status === v.status);
    const total = rows.length;
    rows = rows.slice(0, num(v.top, "--top") ?? 20);
    // a damaged log is not an empty one: the answer names the file instead of "nothing logged"
    const damaged = damagedIndex(ctx.env);
    if (v.json) return void ctx.out(JSON.stringify({ total, errors: rows, ...(sub === "list" ? { summarisedMonths: Object.keys(readSummary(ctx.env)).length } : {}), ...(damaged ? { unreadableLog: damaged.file } : {}) }));
    if (damaged) ctx.out(`the error log cannot be read: ${damaged.file} is damaged (no valid JSON), so this PC's own errors are not shown. The file stays as it is; the next logged error or dpek errors learn starts a new log and keeps this one next to it as ${damaged.copy.replace(/^.*[\\/]/, "")}`);
    // search also reads the older team file of `dpek fix remember` (known-fixes.md in the team pack), so no fix is lost
    const older = sub === "search" ? await olderFixes(ctx, pos.join(" ")) : [];
    if (sub === "search" && older.length) {
      if (v.json) return void ctx.out(JSON.stringify({ total, errors: rows, knownFixes: older }));
      if (rows.length) {
        ctx.out(`${total} error(s): id, count, last seen, status, source, error | cause`);
        for (const r of rows) ctx.out(rowLine(r));
      }
      for (const o of older) ctx.out(`known fix (known-fixes.md): ${clip(oneLine(o.error), 100)} | ${clip(oneLine(o.fix), 160)}`);
      return;
    }
    const kept = sub === "list" ? keptLogs(ctx.env).pop() : undefined;
    const keptLine = kept ? `an earlier log that could not be read is kept: ${kept} (its causes and fixes are not in this list)` : "";
    if (!rows.length) {
      if (!damaged) ctx.out(sub === "search" ? "no logged error matches (this PC, the team's approved errors and known-fixes.md were searched)" : `no work errors logged on this PC yet (${errorsDir(ctx.env)})`);
      if (keptLine) ctx.out(keptLine);
      return;
    }
    ctx.out(`${total} error(s)${total > rows.length ? `, the ${rows.length} most seen` : ""}: id, count, last seen, status, source, error | cause`);
    for (const r of rows) {
      ctx.out(rowLine(r));
      // a search is asked to find the fix: it is shown whole (draft: written down on this PC, not shared with the team yet)
      if (sub === "search" && r.fix) ctx.out(`  fix (${r.status === "team" ? "approved by the team" : r.status === "draft" ? "saved on this PC, not shared with the team yet" : r.status}): ${oneLine(r.fix)}`);
    }
    if (keptLine) ctx.out(keptLine);
    return;
  }
  if (sub === "show") {
    if (!pos[0]) throw new DpekError("dpek errors show needs an id (dpek errors list shows them)");
    const r = rowById(allRows(ctx.env), pos[0]);
    if (!r) throw new DpekError(`no logged error with id '${pos[0]}' (dpek errors list shows them)`);
    return void ctx.out(v.json ? JSON.stringify(r) : showRow(r, !!(await import("../lib/workErrorsTeam.js")).teamRepoName(ctx)));
  }
  if (sub === "learn") {
    if (!v.cause?.trim() || !v.fix?.trim()) throw new DpekError('dpek errors learn needs --cause "<why it failed, one line>" and --fix "<what to do, 1-3 lines>"');
    if (v.fix.trim().split("\n").length > 3) throw new DpekError("--fix is 1 to 3 lines: say what to do, not the whole story (the story or pull request goes in --link)");
    let e;
    // the branch the fix is on: its pull request carries it (none outside a repository, or on a detached head)
    let branch: string | undefined;
    try {
      const { currentBranch, repoRoot } = await import("../lib/git.js");
      branch = currentBranch(repoRoot(ctx.cwd)) || undefined;
    } catch {
      branch = undefined;
    }
    // no id and no error line: only the one error of the last hour on this branch, never "the one logged last" (a guess)
    let id = pos[0];
    if (!id && !v.error) {
      const r = recentError(ctx.env, branch, now);
      const unreadable = damagedIndex(ctx.env);
      if (unreadable) throw new DpekError(`the error log cannot be read (${unreadable.file} is damaged), so the error of the last hour is not known; pass the line itself: dpek errors learn --error "<error line>" --cause "..." --fix "..."`);
      if (!r.last.length) throw new DpekError('no error is logged yet; pass the line itself: dpek errors learn --error "<error line>" --cause "..." --fix "..."');
      if (!r.one)
        throw new WhichError(
          [
            "which error is this fix for? Nothing was written. The errors logged last (id, when, source, error):",
            ...r.last.map((x) => `  ${x.id}  ${x.last.slice(0, 16).replace("T", " ")}  ${x.source}  ${clip(oneLine(x.message), 80)}`),
            'which one? dpek errors learn <id> --cause "..." --fix "..."   (an error that is not in the list: --error "<error line>")',
          ].join("\n"),
        );
      id = r.one.id;
    }
    const teamRepo = (await import("../lib/workErrorsTeam.js")).teamRepoName(ctx);
    const damaged = damagedIndex(ctx.env);
    // an id of the damaged log cannot be found in a new one: said before anything is written
    if (damaged && id) throw new DpekError(`the error log cannot be read (${damaged.file} is damaged), so error ${id} is not known; nothing was saved. Pass the line itself: dpek errors learn --error "<error line>" --cause "..." --fix "..." (that starts a new log and keeps the damaged one as ${damaged.copy})`);
    try {
      e = learn(ctx.env, { id, error: v.error, source, cause: v.cause, fix: v.fix, when: v.when, title: v.title, area: v.area, links: v.link, fixedOn: branch }, now);
    } catch (err) {
      throw err instanceof DpekError ? err : new DpekError((err as Error).message);
    }
    if (damaged && !v.json) ctx.out(`the error log could not be read (damaged): kept as ${damaged.copy}, a new log was started with the errors and counts of this PC's monthly raw logs; the causes and fixes of the old one are in that file only`);
    let pr = "";
    if (branch) {
      const { repoClient, withCommentChoice } = await import("../lib/context.js");
      const { loadTeam } = await import("../lib/team.js");
      const rc = (() => {
        try {
          return repoClient(ctx);
        } catch {
          return undefined;
        }
      })();
      if (rc) pr = await (await import("../lib/errorsWiki.js")).attachToPr(rc.client, ctx.env, branch, (await import("../lib/language.js")).prLanguage(loadTeam(rc.root)) === "nl", undefined, !!teamRepo, withCommentChoice(ctx, v).yesComment);
    }
    if (v.json) return void ctx.out(JSON.stringify({ ...e, ...(pr ? { pullRequest: pr } : {}) }));
    ctx.out(`fix saved for error ${e.id} (on this PC): ${clip(e.message, 100)}${id && !pos[0] ? `   (the only error logged in the last hour here; another one: dpek errors learn <id> ..., dpek errors list)` : ""}`);
    // an error of this PC's setup: the local list only, and the answer says so (and how to say it is the work after all)
    if (e.area === "environment") {
      ctx.out(`an error of this PC's setup (environment), not a fix of the work: kept in this PC's list only, not in the pull request and not on the wiki. It is a fix of this branch's work after all: dpek errors learn ${e.id} --area <fabric|cicd|dbt|tests> --cause "..." --fix "..."`);
      if (pr) ctx.out(pr);
      return;
    }
    ctx.out(
      pr ||
        (teamRepo
          ? `the next time it comes by, its cause and fix are shown. To the team: in a repository it goes with the pull request of the branch; else: dpek errors approve ${e.id}`
          : "the next time it comes by, its cause and fix are shown. On the wiki: after the merge of the branch's pull request, or now: dpek errors publish"),
    );
    return;
  }
  if (sub === "forget") {
    if (!pos[0]) throw new DpekError("dpek errors forget needs an id");
    const unreadable = damagedIndex(ctx.env);
    if (unreadable) throw new DpekError(`the error log cannot be read (${unreadable.file} is damaged), so error ${pos[0]} is not known; nothing was removed (dpek errors list)`);
    return void ctx.out(forget(ctx.env, pos[0]) ? `error ${pos[0]} removed from this PC's log` : `no logged error with id '${pos[0]}'`);
  }
  if (sub === "approve") {
    const r = await (await import("../lib/workErrorsTeam.js")).approveErrors(ctx, pos, { teamRepo: v["team-repo"] });
    if (v.json) return void ctx.out(JSON.stringify(r));
    // no team repository: approve has nothing to do, and never asks for one
    if (r.status === "notNeeded")
      return void ctx.out(
        `no team repository: approve is not needed, nothing was proposed. The fix (${r.items.map((i) => i.id).join(", ")}) is kept on this PC and goes on the wiki after the merge of its pull request, or now: dpek errors publish (a team list: dpek team init --team-repo <project>/<repo>)`,
      );
    if (r.status === "unchanged") return void ctx.out(`already in the team repository (${r.repo}) with this text; nothing to propose`);
    ctx.out(`proposed to ${r.repo}: ${r.pr?.webUrl ?? `branch ${r.branch}`}`);
    for (const i of r.items) ctx.out(`  ${i.file}: ${clip(i.title, 80)}`);
    ctx.out(`also in the pull request: the index of the area and ${r.faq}. Nothing is shared until it is merged.`);
    return;
  }
  if (sub === "status") {
    const { loadTeamNear } = await import("../lib/team.js");
    const { readStatus, statusLines, wikiSetting } = await import("../lib/errorsWiki.js");
    const team = (() => {
      try {
        return loadTeamNear(ctx.cwd) as Record<string, unknown>;
      } catch {
        return undefined;
      }
    })();
    const teamRepo = (await import("../lib/workErrorsTeam.js")).teamRepoName(ctx);
    const damaged = damagedIndex(ctx.env);
    // a damaged wiki.json is one line of the status, as in the text: the rest is still known
    const wiki = (() => {
      try {
        return wikiSetting(ctx.env, team);
      } catch (err) {
        return { from: "this PC", problem: (err as Error).message };
      }
    })();
    // wiki: the setting (or why it cannot be read); lastRunWiki: the page the last run used, which may be another one
    const { wiki: lastRunWiki, ...status } = readStatus(ctx.env);
    if (v.json) return void ctx.out(JSON.stringify({ mode: teamRepo ? "team repository" : "no team repository", ...(teamRepo ? { teamRepository: teamRepo } : {}), wiki, ...status, ...(lastRunWiki ? { lastRunWiki } : {}), ...(damaged ? { unreadableLog: damaged.file } : {}) }));
    for (const l of statusLines(ctx.env, team, now, teamRepo)) ctx.out(l);
    if (damaged) ctx.out(`error log: cannot be read: ${damaged.file} is damaged; what waits here is not known (dpek errors list)`);
    return;
  }
  if (sub === "wiki") {
    const { setLocalWiki, wikiChoice, wikiSetting } = await import("../lib/errorsWiki.js");
    if (pos[0] === "set") {
      if (!pos[1]) throw new DpekError('which page? dpek errors wiki set "/Bekende fouten"');
      const text = pos.slice(1).join(" ");
      const o = { project: v["wiki-project"], wiki: v["wiki-name"] };
      // is the page there? Asked before it is saved: a link whose page is in no wiki is refused, a new path is said
      const { loadTeamNear } = await import("../lib/team.js");
      const team = (() => {
        try {
          return loadTeamNear(ctx.cwd) as Record<string, unknown>;
        } catch {
          return undefined;
        }
      })();
      const choice = wikiChoice(text, o);
      const s = (await import("../lib/workErrors.js")).settingsOf(team);
      const checked = await (await import("../lib/workErrorsTeam.js")).checkWikiPage(ctx, { ...choice.store, project: choice.store.project ?? s.wikiProject, wiki: choice.store.wiki ?? s.wikiName });
      const page = setLocalWiki(ctx.env, text, o);
      ctx.out(/^(off|the default)/.test(page) ? `known errors on the wiki: ${page}` : `wiki page for the known errors on this PC, for every repository: ${page} (a page per category below it, made at the first merged fix; a page dpek did not make is never overwritten: the pages go below it)`);
      if (checked) ctx.out(checked);
      return;
    }
    if (pos[0] === "show" || !pos[0]) {
      const { loadTeamNear } = await import("../lib/team.js");
      const team = (() => {
        try {
          return loadTeamNear(ctx.cwd) as Record<string, unknown>;
        } catch {
          return undefined;
        }
      })();
      const w = wikiSetting(ctx.env, team);
      const { describeWiki } = await import("../lib/errorsWiki.js");
      return void ctx.out(v.json ? JSON.stringify(w) : describeWiki(w));
    }
    throw new DpekError('usage: dpek errors wiki set "/Bekende fouten" | wiki show [--json]');
  }
  if (sub === "publish" && !v.wiki) {
    const r = await (await import("../lib/errorsWiki.js")).publishMerged(ctx, { teamRepo: v["team-repo"], force: true });
    // a run that stopped says what it did and ends as a failure (exit 1) with its cause, also with --json
    if (v.json) ctx.out(JSON.stringify(r));
    else for (const l of r.lines.length ? r.lines.filter((x) => x !== r.failed) : ["nothing to publish: no fix waits for a merge, the wiki is up to date"]) ctx.out(l);
    if (r.failed) throw new DpekError(r.failed);
    return;
  }
  if (sub === "publish") {
    const r = await (await import("../lib/workErrorsTeam.js")).publishFaq(ctx, { page: pos[0], wikiProject: v["wiki-project"], wikiName: v["wiki-name"], teamRepo: v["team-repo"] });
    return void ctx.out(v.json ? JSON.stringify(r) : `FAQ published (${r.entries} known error(s)) on ${r.page} of wiki ${r.wiki}: ${r.webUrl}`);
  }
  if (sub === "sync") {
    const r = await (await import("../lib/workErrorsTeam.js")).syncTeam(ctx, { teamRepo: v["team-repo"] });
    return void ctx.out(v.json ? JSON.stringify(r) : `${r.entries} approved error(s) of the team (${r.from}) are on this PC now`);
  }
  throw new DpekError(`usage:\n${ERRORS_USAGE}`);
}
