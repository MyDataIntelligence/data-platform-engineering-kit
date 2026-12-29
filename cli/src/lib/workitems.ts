import { matchesAddress, type AdoClient } from "./ado.js";
import { DpekError } from "./errors.js";
import { slugify } from "./slug.js";
import { globMatch, isProtected, type TeamConfig } from "./team.js";
import { allowedBranch } from "./branchPrefix.js";

export interface WorkItem {
  id: number;
  type: string;
  /** the work item's own project: it may differ from the repository's project in the same organisation */
  project?: string;
  title: string;
  state: string;
  relations: { rel: string; url: string; attributes?: Record<string, unknown> }[];
}

/** One full Azure DevOps read, reusable by callers that also need the story's description and criteria. */
export interface WorkItemRead {
  id?: number;
  rev?: number;
  fields?: Record<string, any>;
  relations?: WorkItem["relations"];
}

export function readWorkItem(c: AdoClient, id: number): Promise<WorkItemRead> {
  return c.get<WorkItemRead>(`wit/workitems/${id}`, { $expand: "relations" });
}

export function workItemOf(id: number, r: WorkItemRead): WorkItem {
  return {
    id: r.id ?? id,
    type: r.fields?.["System.WorkItemType"] ?? "",
    ...(r.fields?.["System.TeamProject"] ? { project: r.fields["System.TeamProject"] } : {}),
    title: r.fields?.["System.Title"] ?? "",
    state: r.fields?.["System.State"] ?? "",
    relations: r.relations ?? [],
  };
}

export async function getWorkItem(c: AdoClient, id: number): Promise<WorkItem> {
  return workItemOf(id, await readWorkItem(c, id));
}

export async function setWorkItemState(c: AdoClient, id: number, state: string): Promise<void> {
  try {
    await c.jsonPatch("PATCH", `wit/workitems/${id}`, [{ op: "add", path: "/fields/System.State", value: state }]);
  } catch (e) {
    if (!(e instanceof DpekError) || !/not in the list of supported values/i.test(e.message)) throw e;
    // The process template names its states differently (Basic: To do/Doing/Done). Say which ones exist.
    let allowed = "";
    try {
      const wi = await c.get<{ fields?: Record<string, unknown> }>(`wit/workitems/${id}`, { fields: "System.WorkItemType" });
      const type = String(wi.fields?.["System.WorkItemType"] ?? "");
      const states = await c.get<{ value?: { name: string }[] }>(`wit/workitemtypes/${encodeURIComponent(type)}/states`);
      allowed = (states.value ?? []).map((x) => x.name).join(", ");
    } catch {
      /* keep it short: the list is a hint only */
    }
    throw new DpekError(
      `state '${state}' does not exist for work item ${id}${allowed ? ` (this project uses: ${allowed})` : ""}; set workItems.states.active / workItems.states.finished in team.yaml`,
    );
  }
}

/** Azure IDs ignore case. Git names after GB do not. Decode exactly once, including escaped slashes. */
export function artifactKey(url: string): string {
  let decoded: string;
  try {
    decoded = decodeURIComponent(url);
  } catch {
    throw new DpekError("Cannot verify a malformed Azure DevOps artifact link.");
  }
  const prefix = /^vstfs:\/\/\/Git\/(?:Ref|PullRequestId)\//i.exec(decoded)?.[0];
  if (prefix && !url.toLowerCase().startsWith(prefix.toLowerCase()))
    throw new DpekError("Cannot verify the prefix of an Azure DevOps artifact link.");
  const ref = /^(vstfs:\/\/\/Git\/Ref\/[^/]+\/[^/]+\/GB)(.+)$/i.exec(decoded);
  return ref ? ref[1].toLowerCase() + ref[2] : decoded.toLowerCase();
}

/** Adds an ArtifactLink unless the work item already has it. Returns true when added. */
export async function addArtifactLink(c: AdoClient, wi: WorkItem, url: string, name: string): Promise<boolean> {
  const key = artifactKey(url);
  if (wi.relations.some((r) => r.rel === "ArtifactLink" && artifactKey(r.url) === key)) return false;
  await c.jsonPatch("PATCH", `wit/workitems/${wi.id}`, [
    { op: "add", path: "/relations/-", value: { rel: "ArtifactLink", url, attributes: { name } } },
  ]);
  wi.relations.push({ rel: "ArtifactLink", url });
  return true;
}

export interface RepoInfo {
  id: string;
  projectId: string;
}

export async function repoInfo(c: AdoClient, verifyAddress = false): Promise<RepoInfo> {
  const r = await c.get<{ id: string; name?: string; project?: { id: string; name?: string } }>(c.repoPath());
  if (!r.id || !r.project?.id) throw new DpekError("Azure DevOps did not return the repository id");
  if (verifyAddress && (!matchesAddress(c.remote.repo, r.id, r.name) || !matchesAddress(c.remote.project, r.project.id, r.project.name)))
    throw new DpekError("cannot verify the repository and project for the policy check");
  return { id: r.id, projectId: r.project.id };
}

export const branchArtifact = (i: RepoInfo, branch: string) => `vstfs:///Git/Ref/${i.projectId}%2F${i.id}%2FGB${encodeURIComponent(branch)}`;
export const prArtifact = (i: RepoInfo, prId: number) => `vstfs:///Git/PullRequestId/${i.projectId}%2F${i.id}%2F${prId}`;

export { slugify } from "./slug.js";

export function storyBranchName(team: TeamConfig, id: number, title: string): string {
  const pattern = (team.branches as { feature?: string } | undefined)?.feature || "feature/{storyId}-{slug}";
  return allowedBranch(team, pattern.replace(/\{storyId\}/g, String(id)).replace(/\{slug\}/g, slugify(title)));
}

export interface StoryStates {
  active: string;
  finished: string;
}

/** The states of a work item type with their category (Proposed, InProgress, Resolved, Completed, Removed); undefined when Azure DevOps does not answer. */
export async function workItemTypeStates(c: AdoClient, type: string): Promise<{ name: string; category: string }[] | undefined> {
  try {
    const r = await c.get<{ value?: { name: string; category?: string }[] }>(`wit/workitemtypes/${encodeURIComponent(type)}/states`);
    const list = (r.value ?? []).map((x) => ({ name: x.name, category: x.category ?? "" }));
    return list.length ? list : undefined;
  } catch {
    return undefined;
  }
}

export function storyStates(team: TeamConfig): StoryStates {
  const s = ((team.workItems as { states?: Partial<StoryStates> } | undefined)?.states ?? {}) as Partial<StoryStates>;
  return { active: s.active || "Active", finished: s.finished || "Done" };
}

// The integration and release branches: never the branch of a story, whatever team.yaml protects (an empty list included)
const NEVER_STORY = ["main", "master", "develop", "staging", "release/*"];

/**
 * Is `branch` never a story or feature branch? The writers' rule (team.ts isProtected) plus the integration and release
 * branches. For the story checks, status and the Fix of a failed build; whether the CLI may write to a branch is
 * isProtected alone.
 */
export function isNeverStoryBranch(team: TeamConfig, branch: string): boolean {
  return isProtected(team, branch) || NEVER_STORY.some((p) => globMatch(p, branch));
}
