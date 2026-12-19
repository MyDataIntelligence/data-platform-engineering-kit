import { parse } from "../lib/args.js";
import type { Ctx } from "../lib/context.js";
import { DpekError } from "../lib/errors.js";
import { repoRoot } from "../lib/git.js";

/** The subcommands of dpek tf: reading only. Applying, destroying, importing and state do not exist here, on purpose. */
export const TF_SUBS = ["where", "whoami", "plan", "explain"];

/** Terraform commands that change something or show state or outputs: refused with one fixed text, never passed on. */
export const TF_REFUSED = ["apply", "destroy", "import", "state", "taint", "untaint", "force-unlock", "workspace", "console", "output", "show", "refresh", "login", "init", "run"];

export const TF_REFUSAL = "Dit commando bestaat niet, bewust. Toepassen gebeurt alleen in de pipeline, na goedkeuring.";

export const TF_USAGE = [
  "dpek tf where [<name>] [--json]   (where the Terraform of this repository is: folders, required_version, providers from the lock file, the state per environment, the environments, the pipeline that applies it; with a name: where it occurs here and in the local clones. Files only: no login, no terraform)",
  "dpek tf whoami [--json]   (who is signed in with az, the subscription this repository points at, whether a write role was found, and what is not checked: PIM, nested groups, Entra roles, ownership, Fabric, Azure DevOps)",
  "dpek tf plan --pr <id> [--json]   (the plan of the pull request's build, from its log: what disappears or is replaced and every change to identity and access first, then the rest as numbers; VEROUDERD when the build is of another commit. Never state, outputs or values beyond name, location, sku, role, scope, object id and type. No terraform, no own login. apply, destroy, import and state do not exist in dpek tf, on purpose)",
  "dpek tf explain [<address>]   (one line of the last plan read: what the symbol means, why, the consequence, one question for the review; without an address the lines under LET OP)",
].join("\n");

function rootOrNone(cwd: string): string | undefined {
  try {
    return repoRoot(cwd);
  } catch {
    return undefined;
  }
}

/** dpek tf where|whoami|plan|explain: Terraform read and explained; applying only in the pipeline (lib/tfRepo.ts, tfPlan.ts, tfPr.ts). */
export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const [sub, ...rest] = argv;
  if (sub && TF_REFUSED.includes(sub.toLowerCase())) throw new DpekError(TF_REFUSAL);
  const { values: v, positionals } = parse(rest, { pr: { type: "string" }, json: { type: "boolean" }, env: { type: "string" } }, true);
  if (sub === "where") {
    const root = rootOrNone(ctx.cwd);
    const tf = await import("../lib/tfRepo.js");
    const name = positionals.join(" ").trim();
    if (!name) {
      if (!root) throw new DpekError("dpek tf where reads the repository of this folder: run it inside a clone");
      const { repoNameAt } = await import("../lib/crossRepo.js");
      const w = tf.whereFacts(root, repoNameAt(root));
      return void ctx.out(v.json ? JSON.stringify(w) : tf.formatWhere(w));
    }
    // this repository and the clones dpek knows on this PC (the repos root and team.yaml), read from their files
    const { localRepos } = await import("../lib/repoPicker.js");
    const clones = root ? localRepos(ctx).repos : [];
    const dirs = new Map<string, string>();
    if (root) dirs.set((await import("../lib/crossRepo.js")).repoNameAt(root) ?? root.split(/[\\/]/).pop()!, root);
    // one clone once: on Windows the same folder can come back as a short (8.3) or differently cased path
    const { realpathSync } = await import("node:fs");
    const same = (p: string) => {
      try {
        return realpathSync.native(p).replace(/\\/g, "/").toLowerCase();
      } catch {
        return p.replace(/\\/g, "/").toLowerCase();
      }
    };
    const seen = new Set([...dirs.values()].map(same));
    for (const c of clones) {
      const k = same(c.path);
      if (seen.has(k)) continue;
      seen.add(k);
      dirs.set(c.name, c.path);
    }
    const hits = [...dirs].flatMap(([repo, dir]) => tf.findName(repo, dir, name));
    const pipelines = new Map([...new Set(hits.map((h) => h.repo))].map((r) => [r, tf.terraformPipelines(dirs.get(r)!)]));
    return void ctx.out(v.json ? JSON.stringify({ name, searched: dirs.size, hits }) : tf.formatNameHits(name, hits, dirs.size, pipelines));
  }
  if (sub === "whoami") {
    const w = await import("../lib/tfWhoami.js");
    const r = await w.whoami(ctx, rootOrNone(ctx.cwd));
    return void ctx.out(v.json ? JSON.stringify(r) : w.formatWhoami(r));
  }
  if (sub === "plan") {
    if (v.env) throw new DpekError("lokaal plannen (--env) bestaat nog niet; het plan van de PR-build lezen kan wel: dpek tf plan --pr <id>");
    const pr = v.pr ?? positionals[0];
    if (!pr) throw new DpekError("dpek tf plan needs --pr <id>: it reads the plan the PR build made (lokaal plannen bestaat nog niet)");
    return void ctx.out(await (await import("../lib/tfPr.js")).tfPlanPr(ctx, { pr, json: !!v.json }));
  }
  if (sub === "explain") return void ctx.out((await import("../lib/tfPr.js")).tfExplain(ctx, positionals.join(" ").trim() || undefined));
  throw new DpekError(`usage: ${TF_USAGE}`);
}
