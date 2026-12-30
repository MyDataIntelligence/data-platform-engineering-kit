import { git } from "../git.js";
import { findSet } from "../setInfo.js";
import type { Ctx } from "../context.js";
import { storySetFolder } from "./state.js";

export type Snapshot = Record<string,string>;
export interface Revision { repo: string; branch: string; commit: string }
export function snapshot(ctx: Ctx, id: number, revisions?: Revision[]): Snapshot | undefined {
  try {
    const folder = storySetFolder(ctx,id);
    const set = folder ? findSet(folder,ctx.env) : undefined;
    if (folder && (!set || set.story !== id || set.total !== set.repos.length)) return;
    const entries = (set?.repos ?? [{name: ".",path:ctx.cwd}]).map(({name,path}) => {
      const [first, ...changes] = git(path, ["status","--porcelain=v2","--branch","--untracked-files=normal"]).split("\n");
      const sha = /^# branch\.oid ([a-f0-9]{40,64})$/.exec(first)?.[1];
      if (!sha || changes.some(l=>l && !l.startsWith("# "))) throw Error("not clean");
      if (revisions) revisions.push({ repo: name, branch: changes.find(l => l.startsWith("# branch.head "))?.slice(14) ?? "unknown", commit: sha });
      return [name,sha] as const;
    });
    if (entries.length && new Set(entries.map(([n])=>n)).size===entries.length) return Object.fromEntries(entries);
  } catch { /* a missing worktree must not masquerade as an unchanged one */ }
}
export function validity(before?: Snapshot, now?: Snapshot) {
  if (!before || !now || !Object.keys(before).length || !Object.keys(now).length) return "unknown";
  return Object.keys(before).length === Object.keys(now).length && Object.keys(before).every(k=>before[k]===now[k]) ? "current" : "stale";
}
