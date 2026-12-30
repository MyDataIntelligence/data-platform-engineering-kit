import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { parse } from "../lib/args.js";
import type { Ctx } from "../lib/context.js";
import { DpekError } from "../lib/errors.js";
import { repoRoot } from "../lib/git.js";
import { openTodos } from "../lib/todo.js";
import { criterionLines, goalStory, isSelfReferential, isTaskId, missingHint, opencodeGoal, openJobs, parseGoalId, readGoal, recordCommand, storyCheck, taskCheck, writeGoal, type Goal, type GoalCriterion } from "../lib/goal.js";

const USAGE =
  'usage: dpek goal suggest [--id <story>] [--text "<the request>"] [--kind <k> [--package <p>] [--form] [--with <ids or labels>] [--extra <text>]...] [--json] | set --text "<goal>" [--id <story>|task-<slug>] [--criterion "<c>"]... [--criteria-file f] | show | check | done | pause | resume | clear [--id …] [--json] | criterion --n <k> --result pass|fail [--evidence e] [--reason r]';

/** Criteria from a file: its list lines ("- …", "1. …", "- [ ] …"), else its non-empty lines. */
function criteriaOf(text: string): string[] {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).map((l) => l.trim());
  const list = lines.map((l) => /^(?:[-*]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)(.+)$/.exec(l)?.[1]).filter((x): x is string => !!x);
  return (list.length ? list : lines.filter((l) => l && !l.startsWith("#"))).slice(0, 20);
}

/**
 * dpek goal set|show|check|done|pause|resume|clear|criterion: the goal of a run, in its run state. A goal belongs to a story
 * (--id <story>) or to a free task without one (no --id: `task-<slug>` from the text, or the free task of this set). While it is
 * active the agent goes on until `goal check` says it is reached; a check that cannot decide something says so and never fails.
 */
export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const [sub, ...rest] = argv;
  const p = parse(
    rest,
    { id: { type: "string" }, kind: { type: "string" }, with: { type: "string" }, package: { type: "string" }, form: { type: "boolean" }, extra: { type: "string", multiple: true }, text: { type: "string" }, criterion: { type: "string", multiple: true }, "criteria-file": { type: "string" }, n: { type: "string" }, result: { type: "string" }, evidence: { type: "string" }, reason: { type: "string" }, json: { type: "boolean" } },
    true,
  );
  const v = p.values;
  if (sub === "suggest") return void ctx.out(await suggest(ctx, v.id, !!v.json, v.text ?? (p.positionals.join(" ") || undefined), { kind: v.kind, with: v.with, package: v.package, form: !!v.form, extra: v.extra }));
  if (!sub || !["set", "show", "check", "done", "pause", "resume", "clear", "criterion"].includes(sub)) throw new DpekError(USAGE);
  const text = sub === "set" ? (v.text ?? p.positionals.join(" ")).trim() : undefined;
  let id: ReturnType<typeof goalStory>;
  try {
    id = goalStory(ctx, parseGoalId(v.id), text);
  } catch (e) {
    // show/check with no dpek goal here is a fact, not an error: the chat's own goal (opencode /goal) may be the goal
    if ((sub !== "show" && sub !== "check") || !/^no goal here/.test((e as Error).message)) throw e;
    const oc = opencodeGoal(ctx);
    if (v.json) return void ctx.out(JSON.stringify({ id: null, goal: null, autopilot: false, ...(oc ? { opencodeGoal: oc } : {}) }));
    return void ctx.out(
      oc
        ? oc.status === "reached"
          ? `opencode goal reached${oc.reachedAt ? ` at ${oc.reachedAt}` : ""}: ${oc.text || "(no text)"}${oc.reason ? ` (opencode: ${oc.reason})` : ""}; nothing left to do for it (no dpek goal here)`
          : `opencode goal: ${oc.text || "(no text)"}, ${oc.status === "paused" ? "paused" : "active"} since ${oc.setAt}${oc.lastFollowUpAt ? `, last follow-up ${oc.lastFollowUpAt}` : ""} (opencode itself decides when it is reached; no dpek goal here)`
        : "no dpek goal here (no story on this branch, no goal set); a goal of the chat itself (opencode /goal) still applies: follow it",
    );
  }
  const what = isTaskId(id) ? `task ${id}` : `story ${id}`;
  const now = new Date((ctx.now ?? Date.now)()).toISOString();
  const show = (g: Goal | undefined, extra: Record<string, unknown> = {}) =>
    v.json ? JSON.stringify({ id, goal: g ?? null, autopilot: g?.state === "active", ...extra }) : g ? `${what} goal (${g.state}): ${g.text}${g.criteria?.length ? `\n${g.criteria.map((c, i) => `${i + 1}. [${c.result ?? "open"}] ${c.text}`).join("\n")}` : ""}` : `${what} has no goal`;

  if (sub === "set") {
    if (!text) throw new DpekError('dpek goal set needs the goal: --text "<what is done when it is reached>"');
    const listed = [...((v.criterion as string[] | undefined) ?? []), ...(v["criteria-file"] ? criteriaOf(readFileSync(v["criteria-file"], "utf8")) : [])];
    const given = listed.map((c) => c.trim()).filter(Boolean);
    // "dpek goal check confirms this is complete" can never pass before goal check itself does: it kept a goal open for good
    const dropped = given.filter(isSelfReferential);
    const kept = given.filter((c) => !isSelfReferential(c));
    const criteria: GoalCriterion[] | undefined = kept.length ? kept.map((c) => ({ text: c })) : undefined;
    // what the stored goal recorded is proof of that goal only: it stays when the same goal is set again while it is open. A
    // closed goal with another text was another piece of work, and a changed or reopened goal needs its criteria proven again
    let lost = "";
    const g = writeGoal(ctx, id, (cur) => {
      const old = criteria ? [] : (cur?.criteria ?? []);
      const same = cur?.text.trim() === text;
      const closed = cur?.state === "done";
      let carried: GoalCriterion[] | undefined;
      if (old.length && closed && !same) lost = `the ${old.length} criteria of the earlier goal (closed) were not carried over: name this goal's own with --criterion "<c>"`;
      else if (old.length && same && !closed) carried = old;
      else if (old.length) {
        carried = old.map((c) => ({ text: c.text }));
        const recorded = old.filter((c) => c.result).length;
        if (recorded) lost = `${closed ? "the goal was closed" : "the goal's text changed"}: the ${recorded} recorded result${recorded === 1 ? " of its criteria was" : "s of its criteria were"} reset; record each again when it is proven`;
      }
      return { text, state: "active", setAt: now, by: "user", ...(criteria ? { criteria } : carried ? { criteria: carried } : {}) };
    });
    const note = `${dropped.length ? `\nnote: left out ${dropped.length} criterion(s) that name goal check itself (${dropped.map((c) => `"${c.slice(0, 80)}"`).join(", ")}): goal check is what reads the criteria, it cannot be one; the goal is reached when every other criterion is passed` : ""}${lost ? `\nnote: ${lost}` : ""}`;
    return void ctx.out(v.json ? show(g, { ...(dropped.length ? { dropped } : {}), ...(lost ? { note: lost } : {}) }) : `${show(g)}${note}\nautopilot on: questions with a reversible default are answered with it (a chose: line); only sign-in, a real conflict, an irreversible step or a missing team setting still ask`);
  }
  if (sub === "show") return void ctx.out(show(readGoal(ctx, id)));

  if (sub === "criterion") {
    const n = Number(v.n);
    const result = v.result as "pass" | "fail" | undefined;
    if (!Number.isInteger(n) || n < 1) throw new DpekError("dpek goal criterion needs --n <number of the criterion>");
    if (result !== "pass" && result !== "fail") throw new DpekError("--result is pass or fail");
    if (result === "pass" && !v.evidence?.trim()) throw new DpekError("a passed criterion needs --evidence (a run link, a test name, a query and its outcome)");
    const g = writeGoal(ctx, id, (cur) => {
      if (!cur?.criteria?.[n - 1]) throw new DpekError(`${what}'s goal has ${cur?.criteria?.length ?? 0} criteria; there is no criterion ${n}`);
      if (cur.state === "done") throw new DpekError(`${what}'s goal is closed. To change it, run dpek goal resume --id ${id} first`);
      // Only the evidence and reason of this observation belong to its verdict.
      const criteria = cur.criteria.map((c, i) => (i === n - 1 ? { text: c.text, result, ...(v.evidence ? { evidence: v.evidence } : {}), ...(v.reason ? { reason: v.reason } : {}) } : c));
      return { ...cur, criteria };
    });
    return void ctx.out(show(g));
  }

  if (sub === "check") {
    let g = readGoal(ctx, id);
    let open = openJobs(ctx, id);
    // the to-do list of this chat (only when the user asked for one): an open point holds the goal open, like an open job
    let todo = openTodos(ctx);
    let by: string | undefined;
    let missing: string[] = [];
    let facts: string[] = [];
    if (g?.state === "active" && !open && !todo) {
      if (isTaskId(id) || g.criteria?.length) {
        // the goal's own criteria (a free task, or a story goal set with criteria), pushed, a PR when the goal asks for one;
        // what cannot be checked is a fact, not an error. Every criterion passed and nothing else open: the goal IS reached
        const t = await taskCheck(ctx, g);
        ({ missing, facts } = t);
        const n = g.criteria?.length ?? 0;
        if (t.reached) by = `${n}/${n} criteria passed${t.pushed ? ", pushed" : ""}`;
      } else {
        const s = await storyCheck(ctx, id);
        ({ by, missing, facts } = s);
      }
    }
    if (by) {
      // A slow remote read may finish after another chat changed the goal or added work.
      const checked = g;
      g = writeGoal(ctx, id, (cur) => {
        open = openJobs(ctx, id);
        todo = openTodos(ctx);
        if (!cur || !isDeepStrictEqual(cur, checked) || open || todo) {
          by = undefined;
          facts = [`the goal or its pending work changed during the check. Run dpek goal check --id ${id} again`];
          return cur;
        }
        return { ...cur, state: "done" };
      });
    }
    const own = g?.criteria ?? [];
    const reached = !g || g.state === "done";
    const passed = own.filter((c) => c.result === "pass").length;
    const count = own.length ? ` (${passed}/${own.length} criteria passed)` : "";
    const state = !g ? "no goal" : reached ? "reached" : g.state === "paused" ? "paused" : open ? `not reached: ${open} open task(s) on the board` : todo ? `not reached: ${todo} open point(s) on the to-do list (dpek todo list)` : "not reached";
    // one line that says how to go on: a paused goal (also one an earlier `dpek handoff --new-chat` paused) goes on with resume
    const next = !g ? `dpek goal set --id ${id} --text "<what is done when it is reached>"` : g.state === "paused" ? `dpek goal resume --id ${id}` : undefined;
    // the criteria that are not on record, apart from what dpek checks itself (pushed, the pull request)
    const others = missing.filter((m) => !/^criterion \d+ /.test(m));
    if (v.json)
      return void ctx.out(
        JSON.stringify({
          id,
          reached,
          state: g?.state ?? null,
          openJobs: open,
          ...(todo ? { openTodos: todo } : {}),
          goal: g?.text ?? null,
          ...(by ? { by } : {}),
          ...(own.length ? { criteria: own.map((c, i) => ({ n: i + 1, text: c.text, result: c.result ?? "open", ...(c.evidence ? { evidence: c.evidence } : {}), ...(c.reason ? { reason: c.reason } : {}), ...(c.result !== "pass" ? { record: recordCommand(id, i + 1) } : {}) })) } : {}),
          ...(missing.length ? { missing } : {}),
          ...(facts.length ? { facts } : {}),
          ...(next ? { next } : {}),
        }),
      );
    if (!g) return void ctx.out(`no goal set for ${what}: nothing to check. Set one: ${next}`);
    const head = `goal ${state}: ${g.text}${by ? ` (${by})` : reached ? "" : count}`;
    const lines = [head, ...(own.length ? criterionLines(id, own) : [])];
    if (g.state === "paused") lines.push(`paused${g.pausedForNewChat ? " by dpek handoff --new-chat" : ""}: nothing goes on by itself. To go on in this chat: ${next}`);
    else if (reached) lines.push(by ? "the goal is reached and closed (the same as dpek goal done): report the result to the user; nothing left to run for it" : "the goal is closed (dpek goal done): nothing left to run for it");
    else for (const m of others) lines.push(`missing: ${m}${missingHint(m, g.text)}`);
    return void ctx.out([...lines, ...facts.map((f) => `note: ${f}`)].join("\n"));
  }

  const g = writeGoal(ctx, id, (cur) => {
    if (sub === "clear") return undefined;
    if (!cur) throw new DpekError(`${what} has no goal; set one with dpek goal set --text "..."`);
    return { ...cur, state: sub === "done" ? "done" : sub === "pause" ? "paused" : "active" };
  });
  ctx.out(show(g));
}

/**
 * `dpek goal suggest`: the goal to start an end-to-end run with (the team's done: PR to the target with the template filled,
 * the integration test green, functional tests in the PR), with the `/goal` line for the chat and the `dpek goal set` line.
 */
async function suggest(ctx: Ctx, id: string | undefined, json: boolean, text?: string, menu: { kind?: string; with?: string; package?: string; form?: boolean; extra?: string[] } = {}): Promise<string> {
  const { basename } = await import("node:path");
  const { currentBranch, freshRefSha, git, workItemFromBranch } = await import("../lib/git.js");
  const { loadTeam } = await import("../lib/team.js");
  const { targetHere } = await import("../lib/baseBranch.js");
  const { teamLanguage } = await import("../lib/language.js");
  const { pendingFunctionalTest } = await import("../lib/prPendingTest.js");
  const { suggestGoal, formatGoalSuggestion, requestKind, noQuestions } = await import("../lib/goalSuggest.js");
  // A question or link can arrive before selecting a clone, or before the first commit in it.
  const plain = !id && !menu.kind && !menu.package && !menu.with && !menu.form && !menu.extra?.length ? text?.trim() : undefined;
  const place = plain && (await import("../lib/repoHere.js")).placeOf(ctx.cwd).kind;
  if (plain && (place === "none" || (place === "worktree" && !freshRefSha(ctx.cwd, "HEAD")))) {
    const request = plain;
    const k = requestKind(request, { branch: "" });
    const kind = k.kind === "question" ? "question" : "task";
    const next = /\/pullrequest\/\d+/i.test(request) ? "dpek pr explain --pr <url>"
      : /\bwiki\b|\/_wiki\//i.test(request) ? "dpek wiki read --page <link>"
      : /\/_workitems\/edit\/\d+/i.test(request) ? "dpek story context --id <url>"
      : /\/_build\//i.test(request) ? "dpek pipeline status --run <url>"
      : "dpek repos local";
    const reason = place === "none" ? "No repository selected." : "No commit could be verified in this checkout.";
    const line = kind === "question" ? k.line : `scope: respect the request and its exclusions. ${reason} Check the target first with ${next}. Choose the matching checkout before planning repository changes.`;
    return json ? JSON.stringify({ story: null, target: null, branch: null, pr: null, request, kind, line, next }) : line!;
  }
  const root = repoRoot(ctx.cwd);
  const team = loadTeam(root);
  const branch = currentBranch(root);
  const story = id ? Number(id) || undefined : workItemFromBranch(branch);
  // where the pull request goes: the open pull request's own target (as last seen here, no call), else team.yaml, the branch
  // point, staging when origin has it. Never a plain "main": the goal text is what the agent works to
  const target = targetHere(ctx, root, { branch, team }).target;
  let files: string[] = [];
  const lines = (s: string) => s.split("\n").map((l) => l.trim()).filter(Boolean);
  try {
    files = lines(git(root, ["diff", "--name-only", `origin/${target}...HEAD`]));
  } catch {
    /* no origin/<target> here: the integration test without the changed files */
  }
  // the team's language, English without one (as dpek team show says)
  const nl = String(teamLanguage(team) ?? "en").toLowerCase().startsWith("nl");
  // the PR this branch has already (dpek's own journal, local): the goal updates that one, it makes no second
  const { readJournal } = await import("../lib/journal.js");
  const made = readJournal(root).filter((e) => e.branch === branch && e.status === "ok" && /^dpek pr create/.test(e.command)).pop();
  const pr = made ? (/https?:\/\/\S+/.exec(made.result)?.[0] ?? made.result) : undefined;
  // linked wiki pages this branch touches (dpek wiki links): updating them is part of the goal
  const { allLinks, matchLinks } = await import("../lib/wikiLinks.js");
  const wiki = matchLinks(allLinks(ctx.env, root), { files, repo: basename(root) }).map((m) => ({ title: m.title, page: m.page }));
  const integration = pendingFunctionalTest(root, team, { files, branch, storyId: story, nl });
  // a request that only names concrete actions ("kun je committen en pushen en de integratietest starten?"): the
  // commands, no intake message and no "ja" (the user had to answer "ja" to an intake for a commit and a push). A question,
  // "ga verder", a free task ("gewoon doen", "vrij: ...") or a light change gets its own one line instead of the intake
  const { lastUserAsk } = await import("../lib/todo.js");
  const request = text?.trim() || (id ? undefined : lastUserAsk(ctx)?.text);
  const kind = requestKind(request, { branch, integration, pr, nl });
  if (kind.kind === "small" && !menu.kind) return json ? JSON.stringify({ story: story ?? null, branch, target, pr: pr ?? null, small: true, request, steps: kind.steps }) : kind.line!;
  // --id without --text asks for that story's goal (the story run): the chat's last question does not change that
  if (kind.line && !menu.kind && (text?.trim() || !id)) return json ? JSON.stringify({ story: story ?? null, branch, target, pr: pr ?? null, kind: kind.kind, request, line: kind.line }) : kind.line;
  // the intake (lib/goalMenu.ts): the task, then the approach (a package, or the form with a tab per subject); then the
  // checks, the plan and the goal. --json without --kind keeps the one goal below (tools read it)
  if (!json || menu.kind) {
    const m = await import("../lib/goalMenu.js");
    const { storyIsBug } = await import("../lib/goalBug.js");
    const { hasPreflight } = await import("../lib/preflight/config.js");
    let all: string[] = [];
    try {
      all = lines(git(root, ["ls-files"]));
    } catch {
      /* no file list: Fabric and Robot are not offered */
    }
    // earlier work here: real work in dpek's journal on this branch (a commit, a PR, a run; not a read), or a goal
    const { readGoal } = await import("../lib/goal.js");
    let goalHere = false;
    try {
      goalHere = !!readGoal(ctx, goalStory(ctx, story));
    } catch {
      /* no goal */
    }
    const earlier = goalHere || readJournal(root).some((e) => e.branch === branch && e.status === "ok" && /^dpek (commit|pr (create|update)|story start|fabric run|pipeline run)\b/.test(e.command));
    const facts = { story, branch, target, pr, wiki, integration, earlier, bug: story ? await storyIsBug(ctx, root, story) : false, ...m.repoFacts(all, { preflight: hasPreflight(team), dataChecks: !!(team as { dataChecks?: unknown }).dataChecks, robot: !!(team as { robot?: unknown }).robot }) };
    // "minimaal", "grondig", "snel" or a pipeline link in the request: that option is advised
    const said = request ?? "";
    // "direct" or "zonder vragen" in the request: nothing is asked, every question gets its advice
    const direct = noQuestions(request);
    const kindOf = menu.kind ? m.parseKind(menu.kind, { request, facts }) : direct ? m.adviceKind(request, facts) : undefined;
    if (!kindOf) return m.formatRoundOne(m.roundOne(facts, { nl, request }), facts, nl, request);
    // a kind without a second question: its one line (just do it, a look in the code, resuming)
    if (kindOf === "now" || kindOf === "search" || kindOf === "resume") return m.formatLaterRounds(kindOf, facts, nl, said);
    // the ticks: the form's, as ids or as the labels the question tool gives back (text that names no option is the user's
    // own: it joins --extra); else those of the package of question 2 (one this kind does not offer is refused, never an
    // empty goal); "direct": the advice
    const pack = menu.package !== undefined ? m.parsePackage(menu.package) : undefined;
    const picked =
      menu.with !== undefined
        ? m.resolveWith(menu.with.split(","))
        : pack && pack !== "form"
          ? { ids: m.packageTicks(kindOf, facts, pack, said), extra: [] }
          : direct && !menu.form && !pack
            ? { ids: m.recommendedWith(kindOf, facts, said), extra: [] }
            : undefined;
    // nothing picked yet: question 2 (one choice of a package), or the form when the user wants to tick every step
    if (!picked) return menu.form || pack === "form" ? m.formatLaterRounds(kindOf, facts, nl, said) : m.formatPackages(kindOf, facts, nl, said);
    const choice = { kind: kindOf, with: picked.ids, extra: [...picked.extra, ...(menu.extra ?? [])] };
    const g = m.goalFromChoice(facts, choice, nl);
    return json ? JSON.stringify({ story: story ?? null, branch, target, pr: pr ?? null, ...choice, ...g }) : m.formatChoiceIntake(g, choice, nl);
  }
  const g = suggestGoal({ story, branch, target, nl, pr, wiki, integration });
  // a Bug has no acceptance criteria: its criteria sentence becomes "the bug no longer reproduces" (lib/goalBug.ts)
  if (story && (await (await import("../lib/goalBug.js")).storyIsBug(ctx, root, story))) Object.assign(g, (await import("../lib/goalBug.js")).bugGoal(g));
  return json ? JSON.stringify({ story: story ?? null, branch, target, pr: pr ?? null, ...g }) : formatGoalSuggestion(g, nl, pr, wiki);
}

