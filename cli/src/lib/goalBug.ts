import type { AdoClient } from "./ado.js";
import { repoClientAt, type Ctx } from "./context.js";
import type { GoalSuggestion } from "./goalSuggest.js";

/**
 * The goal of a Bug. A Bug has no acceptance criteria (`dpek criteria status` says so), yet the suggested goal asked for
 * "every acceptance criterion proven": a criterion that can never pass. For a Bug that sentence becomes what does prove it:
 * the repro steps no longer show the bug.
 */

const SWAPS: [RegExp, (id: number) => string][] = [
  [/Every acceptance criterion of story #(\d+) proven/g, (id) => `The bug no longer reproduces: the repro steps give the expected result (bug #${id}; the steps: dpek workitem get --id ${id} --full)`],
  [/Elk acceptatiecriterium van story #(\d+) bewezen/g, (id) => `De bug reproduceert niet meer: de reprostappen geven het verwachte resultaat (bug #${id}; de stappen: dpek workitem get --id ${id} --full)`],
];
const SHORT: [RegExp, string][] = [
  [/\bcriteria proven\b/g, "the bug no longer reproduces"],
  [/\bcriteria bewezen\b/g, "de bug reproduceert niet meer"],
];

/** The suggestion with the criteria sentence of a story replaced by the one of a Bug (nothing else changes). */
export function bugGoal(g: GoalSuggestion): GoalSuggestion {
  const long = (s: string) => SWAPS.reduce((t, [re, to]) => t.replace(re, (_m, id: string) => to(Number(id))), s);
  const short = (s: string) => SHORT.reduce((t, [re, to]) => t.replace(re, to), s);
  return { ...g, criteria: g.criteria.map(long), set: long(g.set), slash: short(g.slash) };
}

/** Is the work item of this branch a Bug? One small read; no Azure DevOps remote, not signed in, offline or not found: no (the story goal stays). */
export async function storyIsBug(ctx: Ctx, root: string, id: number): Promise<boolean> {
  try {
    const client: AdoClient = repoClientAt(ctx, root).client;
    const w = await client.get<{ fields?: Record<string, unknown> }>(`wit/workitems/${id}`, { fields: "System.WorkItemType" });
    return /^bug$/i.test(String(w.fields?.["System.WorkItemType"] ?? "").trim());
  } catch {
    return false;
  }
}
