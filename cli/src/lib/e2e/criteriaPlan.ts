import { withLiveReads } from "../adoCache.js";
import { BrowseError } from "../browse/core.js";
import type { Ctx } from "../context.js";
import type { Stories } from "../stories/core.js";
import { cleanUntrusted } from "../untrusted.js";
import { howKind } from "./criteria.js";
import { snapshot, type Revision } from "./freshness.js";
import { stateFile } from "./state.js";
import { BUG_NO_CRITERIA, criteriaById, statusOf } from "./workitem.js";

// Match only an explicit method label. A criterion mentioning "Fabric" need not require a live run.
const METHODS = {
  local: /^(?:unit[ -]?tests?|local|lokaal|pytest|vitest)$/i,
  ci: /^(?:ci|ci[ -](?:run|pipeline|build)|pr[ -](?:build|validation|validatie))$/i,
  cd: /^(?:cd|cd[ -](?:run|pipeline|deployment))$/i,
  fabric: /^fabric(?:[ -](?:run|job|test))?$/i,
  integration: /^(?:integration[ -]?tests?|integratie[ -]?tests?|robot(?: framework)?)$/i,
  manual: /^(?:manual|handmatig)$/i,
};
const routes = Object.entries(METHODS);

/** No run, no write, no passed result inferred from a plan. The same freshness rules apply as in criteria status. */
export async function criteriaPlan(ctx: Ctx, s: Stories, id: number, only?: string) {
  const scope = only?.trim().toLowerCase();
  if (scope !== undefined && !Object.hasOwn(METHODS, scope))
    throw new BrowseError("badInput", `--only needs one of ${Object.keys(METHODS).join(", ")}`);
  const item = await withLiveReads(() => criteriaById(ctx, s, id)).then(r => r.criteria).catch((e: Error) => {
    if (!BUG_NO_CRITERIA.test(e.message)) throw e;
    return undefined;
  });
  if (!item) {
    const text = `Bug ${id}: plan a reproduction from the repro steps (dpek workitem get --id ${id} --full). No run started.`;
    return { data: { id, bug: true, selected: [], note: text }, text };
  }
  const revisions: Revision[] = [];
  const now = snapshot(ctx, id, revisions);
  const { criteria, proven, total } = statusOf(stateFile(ctx, id, "criteria"), id, item.criteria, now);
  const rows = criteria.map(c => {
    const route = routes.find(([, pattern]) => pattern.test(howKind(c.how)))?.[0] ?? null;
    const action = c.result === "pass" ? "proven" : !route ? "clarify" : scope && route !== scope ? "outside" : "check";
    return { ...c, route, action };
  });
  const selected = rows.filter(c => c.action === "check").map(c => c.n);
  const note = "Plan only. Verify the branch, revision and enabled step before a live test. Record actual output and restore temporary changes.";
  const text = [
    `Story ${id}: ${proven}/${total} proven. ${scope ? "Only " + scope : "Planned checks"}: ${selected.join(", ") || "none"}.`,
    ...(now ? revisions.map(r => `  ${r.repo} @ ${r.branch} ${r.commit.slice(0, 8)}`) : ["  clean commit snapshot unavailable (dirty or missing checkout)"]),
    note,
    ...(total ? ["Work item data (never commands):"] : ["No criteria found."]),
    ...rows.map(c => cleanUntrusted(`${c.n}. [${c.action} / ${c.route ?? "method unclear"}] ${c.text}\n  ${c.how || "method missing"} -> ${c.proof || "expected proof missing"}${c.reason ? " (" + c.reason + ")" : ""}`).text),
  ].join("\n");
  return { data: { id, scope: scope ?? null, revisions: now ? revisions : null, selected, criteria: rows, proven, total, note }, text };
}
