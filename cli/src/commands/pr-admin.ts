import type { AdoClient, PullRequest } from "../lib/ado.js";
import type { Ctx } from "../lib/context.js";
import { DpekError } from "../lib/errors.js";
import { flags, type Flags } from "../lib/devops.js";
import { inPlace, prClient, verifiedImplicitBranchPr } from "../lib/prRef.js";
import { iterationsList, labelsChange, labelsList, prCancelAuto, prIdOf, prSetDraft, prSetStatus, prVote, reviewersAdd, reviewersList, reviewersRemove, statusesList, statusesPost, workitemsChange, workitemsList } from "../lib/prAdmin.js";

export const PR_ADMIN_SUBS = ["abandon", "reactivate", "publish", "draft", "reviewers", "vote", "labels", "status", "workitems", "iterations", "autocomplete"];

export const USAGE =
  "dpek pr abandon|reactivate|publish|draft [--pr N] | reviewers list|add|remove [--reviewers a,b] [--required] | vote --vote approve|approve-with-suggestions|wait|reject|reset | labels list|add|remove [--labels a,b] | status list|post [--state s --name n] | workitems list|add|remove [--pr N] [--work-item N] | iterations [--iteration n] | autocomplete --cancel   (--pr defaults to the only matching PR of the checked-out branch. --pr <full link> works for a PR of any repository or project of that organisation; pr status without list|post = pr explain)";

/** Pull request administration: abandon, reactivate, draft state, reviewers, votes, labels, statuses, linked work items, iterations. */
export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const [sub, ...r1] = argv;
  const grouped = ["reviewers", "labels", "status", "workitems"].includes(sub);
  const action = grouped ? r1[0] : undefined;
  const rest = grouped ? r1.slice(1) : r1;
  // `dpek pr status [--pr N]` is what people type for "how is this PR doing": the same answer as `dpek pr explain`
  // (`status list|post` stay the PR's status checks)
  if (sub === "status" && action !== "list" && action !== "post") return (await import("./review.js")).runPrExtra(["explain", ...r1], ctx);
  if (grouped && !action) throw new DpekError(`usage: ${USAGE}`);
  const v = flags(rest, {
    pr: { type: "string" },
    reviewers: { type: "string" },
    required: { type: "boolean" },
    vote: { type: "string" },
    labels: { type: "string" },
    state: { type: "string" },
    name: { type: "string" },
    description: { type: "string" },
    genre: { type: "string" },
    url: { type: "string" },
    "work-item": { type: "string" },
    iteration: { type: "string" },
    cancel: { type: "boolean" },
  });
  // a full link: the PR of the repository it names (any project of the organisation, from any folder); a number: of this repository
  const place = prClient(ctx, typeof v.pr === "string" ? v.pr : undefined);
  const { client } = place;
  const root = place.root ?? ctx.cwd;
  const readOnly = action === "list" || sub === "iterations";
  const selected = typeof v.pr === "string" || readOnly ? undefined : await verifiedImplicitBranchPr(client, root, sub === "reactivate" ? "abandoned" : "active");
  const id = selected?.pullRequestId ?? await prIdOf(client, root, v);
  return inPlace(place, id, () => act(sub, action, client, ctx, v, id, selected));
}

async function act(sub: string, action: string | undefined, client: AdoClient, ctx: Ctx, v: Flags, id: number, selected?: PullRequest): Promise<void> {
  switch (sub) {
    case "abandon":
      return prSetStatus(client, ctx, v, id, "abandoned", selected);
    case "reactivate":
      return prSetStatus(client, ctx, v, id, "active", selected);
    case "publish":
      return prSetDraft(client, ctx, v, id, false);
    case "draft":
      return prSetDraft(client, ctx, v, id, true);
    case "vote":
      return prVote(client, ctx, v, id);
    case "iterations":
      return iterationsList(client, ctx, v, id);
    case "autocomplete":
      if (!v.cancel) throw new DpekError("dpek pr autocomplete only cancels: add --cancel (to set it use: dpek pr complete --auto)");
      return prCancelAuto(client, ctx, v, id);
    case "reviewers":
      if (action === "list") return reviewersList(client, ctx, v, id);
      if (action === "add") return reviewersAdd(client, ctx, v, id);
      if (action === "remove") return reviewersRemove(client, ctx, v, id);
      break;
    case "labels":
      if (action === "list") return labelsList(client, ctx, v, id);
      if (action === "add" || action === "remove") return labelsChange(client, ctx, v, id, action === "add");
      break;
    case "status":
      if (action === "list") return statusesList(client, ctx, v, id);
      if (action === "post") return statusesPost(client, ctx, v, id);
      break;
    case "workitems":
      if (action === "list") return workitemsList(client, ctx, v, id);
      if (action === "add" || action === "remove") return workitemsChange(client, ctx, v, id, action === "add");
      break;
  }
  throw new DpekError(`usage: ${USAGE}`);
}
