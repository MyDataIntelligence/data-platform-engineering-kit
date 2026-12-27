import type { AdoClient } from "./ado.js";
import type { Ctx } from "./context.js";
import type { Lang } from "./e2e/criteria.js";
import { checkActionSections } from "./prActions.js";
import { completePass, evidenceOf, outcomeOf } from "./localTests.js";
import { checkNoise } from "./prNoise.js";
import { notRunLine, pendingFunctionalTest, type PendingTest } from "./prPendingTest.js";
import type { TeamConfig } from "./team.js";
import { compose, emptyFor, hasSections, headingsMatch, isEmptyText, keepMarkedLast, markLast, normHeading, parseSections, renderSections, type CodeValues, type ResolvedTemplate } from "./templates.js";

/**
 * The one rule for a pull request description, for `dpek pr create` and for a pull request made without a clone (Change
 * with Agent): the team template, the author's text (a summary or text without a heading goes into the first section; a
 * template without ## sections is used as it is, the text follows it), the values only code knows
 * (story link, commits, linked PRs), honest fallbacks for Changes and Tests, no technical noise, the action sections checked,
 * and for a story its acceptance criteria with their test status. Whether unproven criteria stop the PR is the caller's call.
 */
export interface DescribeInput {
  tpl: ResolvedTemplate | undefined;
  /** markdown with `##` sections written by the author (or the agent) */
  given: string;
  /** short prose for the first section of the template */
  summaryText?: string;
  code: CodeValues;
  fallback: { changes?: string; tests?: string };
  /** When in a checkout, use the same criteria snapshot for the pending test and the proof table. */
  checkout?: { root: string; branch: string; files: string[]; nl: boolean };
  /** keep sections that are not in the template and skip the checks */
  asIs?: boolean;
  /** the story: its criteria table goes in */
  storyId?: number;
  /** without a template: what follows the body */
  plainExtra?: string;
  /** the text checked for technical noise (default: given with the summary); pr create checks the author's text, not woven notes */
  noiseText?: string;
  /** how the PR is made, so the line above the criteria says what really happened: a draft, or not a draft at the user's request */
  draft?: boolean;
  anyway?: boolean;
  /** Apply the team's opt-in proof check to pr create and browse writes. */
  checkCriteria?: boolean;
  /** false: the criteria table and its "not proven" line are left out of this PR's description (team.yaml and settings.json are read here) */
  criteriaInDescription?: boolean;
  /** local test runs of this branch (dpek test changed --run): a run that names a criterion proves it, labelled as local */
  localRuns?: import("./localTests.js").LocalRun[];
}

export interface Described {
  description: string;
  filled: { heading: string; by: string }[];
  dropped: string[];
  emptyText: string;
  pending?: PendingTest;
  criteria?: { status: import("./e2e/workitem.js").CriteriaStatus; lang: Lang };
}

/**
 * An explicit summary wins over a body's summary, while an implicit commit subject only fills a missing summary.
 * Resolve the same heading the composer will use, so a body containing that heading does not become two sections.
 */
export function prBodyWithSummary(given: string, headings: string[], emptyText: string, summaryText?: string, fallback?: string): { given: string; summary?: string } {
  const parsed = parseSections(given);
  const first = headings[0] ?? parsed.sections.find((s) => ["summary", "samenvatting", "description", "beschrijving", "context"].some((h) => headingsMatch(s.heading, h)))?.heading;
  const section = first ? parsed.sections.find((s) => normHeading(s.heading) === normHeading(first)) ?? parsed.sections.find((s) => headingsMatch(s.heading, first)) : undefined;
  const own = section && !isEmptyText(section.body, emptyText) ? section.body : undefined;
  const summary = summaryText?.trim() || own || fallback?.trim();
  if (!summary || (!summaryText?.trim() && own)) return { given, summary };
  if (!first) return { given: [summary, given].filter(Boolean).join("\n\n"), summary };
  if (!section) return { given: `## ${first}\n${summary}\n\n${given}`, summary };
  const sections = parsed.sections.map((s) => s === section ? { heading: s.heading, body: summary } : s);
  return { given: [parsed.preamble, renderSections(sections)].filter(Boolean).join("\n\n"), summary };
}

/** Compose and validate the statically known PR text, before any story criteria or other network reads. */
export function checkedPrDescription(team: TeamConfig, o: DescribeInput): Omit<Described, "criteria"> {
  const emptyText = emptyFor(team);
  const given = o.summaryText?.trim() ? prBodyWithSummary(o.given, o.tpl ? parseSections(o.tpl.content).sections.map((s) => s.heading) : [], emptyText, o.summaryText).given : o.given;
  let description: string;
  let filled: Described["filled"] = [];
  let dropped: string[] = [];
  if (o.tpl && hasSections(o.tpl.content)) {
    const keepBody = (o.tpl as { blockHeadings?: string[] }).blockHeadings ?? [];
    const c = compose({ template: o.tpl.content, body: given, code: o.code, emptyText, fallback: o.fallback, dropExtra: !o.asIs, keepBody, uncapped: true });
    description = c.text;
    filled = c.filled;
    dropped = c.dropped;
  } else {
    // no template, or one without ## sections (a checklist, # or bold headings): that text as it is, then the author's
    description = [o.tpl?.content.trim() ?? "", given.trim(), o.plainExtra ?? ""].filter(Boolean).join("\n\n") + "\n";
  }
  if (!o.asIs) checkNoise(o.noiseText ?? given, "created");
  if (!o.asIs) checkActionSections({ description, configured: team.pullRequest?.actionSections, emptyText, template: o.tpl?.content, verb: "created" });
  return { description, filled, dropped, emptyText };
}

export async function describePr(ctx: Ctx, client: AdoClient, team: TeamConfig, o: DescribeInput): Promise<Described> {
  let criteria: Described["criteria"];
  const ps = o.storyId ? await import("./e2e/prSection.js") : undefined;
  if (o.storyId && ps) {
    const required = o.checkCriteria && ps.criteriaGateOn(team) && !o.draft && !o.anyway;
    criteria = required
      ? await ps.requiredPrCriteria(ctx, client, o.storyId, team)
      : await ps.prCriteria(ctx, client, o.storyId, team.language as string | undefined, team).catch(() => undefined);
    if (criteria && o.localRuns?.length) criteria = { ...criteria, status: withLocalRuns(criteria.status, o.localRuns, criteria.lang === "nl") };
    if (required && criteria && criteria.status.proven < criteria.status.total)
      throw ps.notProvenError(criteria.status, o.storyId, criteria.lang, "pr");
  }
  const local = o.checkout;
  const pending = local && pendingFunctionalTest(local.root, team, { ...local, storyId: o.storyId, criteria: criteria?.status.total });
  const prepared = checkedPrDescription(team, local ? { ...o, fallback: { ...o.fallback, tests: notRunLine(local.nl, pending) } } : o);
  let { description } = prepared;
  if (criteria && ps) {
    // The table is for the reviewer. Hiding it has no effect on the proof check above.
    const shown = o.criteriaInDescription !== false && ps.criteriaInDescription(team, (await import("./configHome.js")).readUserSettings(ctx.env));
    if (shown) description = ps.withCriteria(description, criteria.status, criteria.lang, { draft: o.draft, anyway: o.anyway });
  }
  // the block of a branch template ("Release metadata") stays the last part, below every result (templates.ts LAST_MARK)
  const block = (o.tpl as { blockHeadings?: string[] } | undefined)?.blockHeadings ?? [];
  description = block.length ? markLast(description, block) : keepMarkedLast(description);
  return { ...prepared, description, ...(criteria ? { criteria } : {}), ...(pending ? { pending } : {}) };
}

/** "Not run yet." in the team language. */
export const notRunYet = (team: TeamConfig) => (String(team.language ?? "").toLowerCase() === "nl" ? "Nog niet uitgevoerd." : "Not run yet.");

/** A criterion not proven yet that a passing local run names (test changed --run --criterion N) counts as proven, with the run as evidence. */
export function withLocalRuns(st: import("./e2e/workitem.js").CriteriaStatus, runs: import("./localTests.js").LocalRun[], nl: boolean): import("./e2e/workitem.js").CriteriaStatus {
  const criteria = st.criteria.map((c) => {
    if (c.result === "pass") return c;
    const r = runs.filter((x) => x.criterion === c.n).pop();
    if (r && !completePass(r)) return c;
    return r ? { ...c, result: "pass" as const, evidence: `${evidenceOf(r, nl)}: ${outcomeOf(r, nl)}`, reason: undefined } : c;
  });
  return { ...st, criteria, proven: criteria.filter((c) => c.result === "pass").length };
}
