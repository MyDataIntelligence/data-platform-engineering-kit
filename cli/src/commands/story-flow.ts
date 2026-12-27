import { afterPrOffer } from "../lib/learnProfile.js";
import type { Ctx } from "../lib/context.js";
import { DpekError } from "../lib/errors.js";
import { list, parseFlags, posInt, repoList } from "../lib/cliargs.js";
import { finishStory, linkStory, startStory } from "../lib/story-flow.js";

export const STORY_FLOW_SUBS = ["start", "link", "finish"];

/**
 * `story start --repos a,b` while the story has a set on this PC (the one this runs in, else the one found on this PC): the
 * repositories that are not in the set get their worktree there, on the set's branch. The lines to print; never a failure of
 * the start (the branches exist and are linked by then): a repository that cannot join is one line with the command.
 */
async function joinStorySet(ctx: Ctx, id: number, repos: string[]): Promise<string[]> {
  try {
    const { findSet } = await import("../lib/setInfo.js");
    const here = findSet(ctx.cwd, ctx.env);
    const folder = here?.story === id ? undefined : (await import("../lib/storyBranches.js")).storySetOnThisPc(ctx, id)?.folder;
    if (here?.story !== id && !folder) return [];
    const { addToSet } = await import("../lib/repoSet.js");
    const r = addToSet(folder ? { ...ctx, cwd: folder } : ctx, { repos, existing: "reuse" });
    const rows = r.repos.filter((x) => x.state !== "already-on");
    if (!rows.length) return [];
    (await import("../lib/machineScan.js")).forgetScan(ctx.env);
    return [...rows.map((x) => `${x.repo}: ${x.ok ? `in the set of story ${id} on ${x.branch} (${x.path})` : `not added to the set of story ${id}: ${x.note}; try: dpek worktree add --repos ${x.repo}`}`), `set of story ${id}: ${r.folder} (open it: dpek story open --id ${id})`];
  } catch (e) {
    return [`the set of story ${id} was left as it is: ${(e as Error).message.split("\n")[0]}; add a repository with: dpek worktree add --repos <name>`];
  }
}

/** dpek story start|link|finish (create|refine|show live in the story command of the stories flow). */
export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const [sub, ...args] = argv;
  // `story start 123` works like `story start --id 123`, the same as show and refine
  const rest = args.length && /^(AB#|!)?\d+$/i.test(args[0]) ? ["--id", ...args] : args;
  const v = parseFlags(rest, {
    id: { type: "string" },
    repos: { type: "string" },
    base: { type: "string" },
    root: { type: "string" },
    branch: { type: "string" },
    checkout: { type: "boolean" },
    "no-checkout": { type: "boolean" },
    "dry-run": { type: "boolean" },
    "no-state": { type: "boolean" },
    json: { type: "boolean" },
    context: { type: "boolean" },
    work: { type: "boolean" },
    "active-state": { type: "string" },
    paths: { type: "string" },
  });
  if (!STORY_FLOW_SUBS.includes(sub ?? "")) throw new DpekError("usage: dpek story start|link|finish --id <story> [flags]");
  // a flag the sub-command does not use is an error, never silently ignored
  const used: Record<string, string[]> = {
    start: ["id", "repos", "base", "root", "branch", "checkout", "no-checkout", "dry-run", "no-state", "json", "active-state", "paths", "context", "work"],
    link: ["id", "branch", "dry-run", "json"],
    finish: ["id", "repos", "root", "dry-run", "no-state", "json"],
  };
  const unused = Object.keys(v).filter((k) => v[k] !== undefined && !used[sub!].includes(k));
  if (unused.length) throw new DpekError(`dpek story ${sub} does not use ${unused.sort((a, b) => a.localeCompare(b)).map((k) => `--${k}`).join(", ")}`);
  if (v.checkout && v["no-checkout"]) throw new DpekError("--checkout and --no-checkout cannot go together: pass one of them");
  if (v.context && v.work) throw new DpekError("--context and --work cannot go together: --work already includes the story context");
  if (v["no-state"] && v["active-state"]) throw new DpekError("--no-state and --active-state cannot go together: pass one of them");
  const id = posInt(v.id, "--id");
  const json = !!v.json;
  if (sub === "start") {
    let started: string | undefined;
    try {
      ctx.out(
        await startStory(ctx, {
          id,
          repos: repoList(v.repos),
          base: v.base as string | undefined,
          root: v.root as string | undefined,
          branch: v.branch as string | undefined,
          checkout: v.checkout as boolean | undefined,
          noCheckout: v["no-checkout"] as boolean | undefined,
          json,
          context: !!v.context,
          work: !!v.work,
          activeState: v["active-state"] as string | undefined,
          noState: !!v["no-state"],
        }),
      );
    } catch (e) {
      // a start that stopped half-way: a program that reads --json gets what was done and the cause as JSON too
      const partial = (e as { partial?: unknown }).partial;
      if (json && partial) ctx.out(JSON.stringify(partial));
      throw e;
    }
    // the story has a set on this PC: a repository of --repos that is not in it yet joins it on the set's branch (a worktree
    // in the set folder), so the set has every repository of the story and `story open` opens them all
    // a dry run stops here: the set and the story's worktree are made by a real start only
    const dry = !!v["dry-run"];
    const wanted = repoList(v.repos);
    if (wanted.length && !dry) {
      for (const l of await joinStorySet(ctx, id, wanted)) if (!json) ctx.out(l);
    }
    // started outside a repository or in a bare clone: the story gets its own worktree (its set), never the user's checkout
    if (ctx.storyWorktree && !dry) {
      const { openStory } = await import("../lib/storyBranches.js");
      const r = await openStory(ctx, { id, mode: "worktree", window: "none", existing: "reuse" });
      const paths = r.repos.filter((x) => x.ok && x.path).map((x) => x.path as string);
      if (!json) ctx.out(`work on in: ${paths.join(", ") || r.folder}`);
      started = paths[0];
    }
    // --paths: the files the story will change; their guidelines come with the start, so the build needs no separate call
    const planned = list(v.paths);
    if (planned.length && !json) {
      try {
        ctx.out((await import("../lib/guidelines.js")).guidelinesShow(ctx, { paths: planned, cwd: started }));
      } catch (e) {
        ctx.out(`guidelines: ${(e as Error).message}`);
      }
    }
  } else if (sub === "link") {
    ctx.out(await linkStory(ctx, { id, branch: v.branch as string | undefined, json }));
  } else {
    ctx.out(
      await finishStory(ctx, {
        id,
        repos: repoList(v.repos),
        root: v.root as string | undefined,
        dryRun: !!v["dry-run"],
        noState: !!v["no-state"],
        json,
      }),
    );
    if (!json && !v["dry-run"]) {
      const offer = afterPrOffer(ctx);
      if (offer) ctx.out(offer);
    }
  }
}
