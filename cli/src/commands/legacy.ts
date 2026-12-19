import { dirname } from "node:path";
import { parseArgs } from "node:util";
import type { Ctx } from "../lib/context.js";
import { DpekError } from "../lib/errors.js";
import { apply, GROUPS, scan, sweep, type Item, type Run } from "../lib/legacy.js";
import { AIHUB_RUN_NAME, aihubSettingsLine, scanAihub } from "../lib/legacyAihub.js";

const USAGE =
  "usage: dpek legacy remove [--dry-run] [--yes] [--keep-data] [--keep-settings] [--tracked] [--repos <dir>[,<dir>...]]...\n" +
  "  Takes back everything the two products before Data Platform Engineering Kit put on this machine:\n" +
  "  aihub 2.x (Data Platform Engineering Kit's name until 2.0.69): its skills, agents, commands and plugins in opencode, Codex, Claude Code and Copilot (per user,\n" +
  "  and in a repository after skills install --into-repo), its hooks, the rule of its game (gokje), its logon watcher,\n" +
  "  aihub:// link handler and notification identity, its VS Code extension and the npm package @ferronhooi/aihub;\n" +
  "  the old AI Context Hub (v1.x/2.x: Kotlin core, hub CLI package, VS Code extension, agent hooks).\n" +
  "  Without --yes (or with --dry-run) it only lists what it would remove, grouped; nothing is changed.\n" +
  "  Only what is provably theirs goes (install record with checksum, marker, generated shape, exact name); your own files, hooks and settings stay.\n" +
  "  No aihub settings are taken over or removed: they stay in <config>/aihub and ~/.aihub.\n" +
  "  --keep-data      keep the old Hub's settings, stories, logs and caches (%LOCALAPPDATA%\AIContextHub, .aihub folders)\n" +
  "  --keep-settings  keep the old aiContextHub.* and aihub.* keys in VS Code settings\n" +
  "  --tracked        in a repository, also delete aihub's unchanged files and hooks that git tracks (the team's copy; you commit the deletion)\n" +
  "  --repos <dir>    also clean the repositories in <dir> (the repositories of the old hub registry and the current one are always checked)";

/** One line for the skills of one folder, not one per skill. */
function collapse(items: Item[]): Item[] {
  const out: Item[] = [];
  const skills = new Map<string, Item[]>();
  for (const i of items) {
    if (!i.what.startsWith("delete skill ")) {
      out.push(i);
      continue;
    }
    const key = `${i.client}|${dirname(dirname(i.where))}`;
    skills.set(key, [...(skills.get(key) ?? []), i]);
  }
  for (const [, group] of skills)
    out.push({ ...group[0], what: `delete ${group.length} old Hub skill${group.length === 1 ? "" : "s"}: ${group.map((g) => g.what.replace("delete skill ", "")).join(", ")}`, where: dirname(dirname(group[0].where)) });
  return out;
}

export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const [sub, ...rest] = argv;
  if (sub !== "remove") throw new DpekError(USAGE);
  let v: Record<string, string | boolean | string[] | undefined>;
  try {
    v = parseArgs({ args: rest, options: { "dry-run": { type: "boolean" }, yes: { type: "boolean" }, "keep-data": { type: "boolean" }, "keep-settings": { type: "boolean" }, tracked: { type: "boolean" }, repos: { type: "string", multiple: true } } }).values;
  } catch (e) {
    throw new DpekError(`${(e as Error).message}\n${USAGE}`);
  }
  const act = !!v.yes && !v["dry-run"];
  const repos = ((v.repos as string[] | undefined) ?? []).flatMap((x) => x.split(",")).map((x) => x.trim()).filter(Boolean);
  const all0 = scan({ env: ctx.env, cwd: ctx.cwd, repos, spawn: ctx.spawn ? (c, a, cwd, t) => ctx.spawn!(c, a, cwd, t) as Run : undefined });
  // the old Hub's scan also finds two things that are aihub's (its 3.x extension has the old extension's id, its settings keys
  // are in the same files): they are counted and shown under aihub, so each product is named for what is removed
  const found = { ...all0, items: all0.items.filter((i) => !i.aihub) };
  const aihubFromHub = all0.items.filter((i) => i.aihub);

  const skipped = (i: Item) => (v["keep-data"] && i.data) || (v["keep-settings"] && i.settings);
  const todo = found.items.filter((i) => !skipped(i));
  if (!found.items.length) ctx.out("dpek legacy remove: nothing of the old AI Context Hub was found.");
  else ctx.out(`dpek legacy remove: ${todo.length} thing(s) of the old AI Context Hub ${act ? "to remove" : "would be removed"}.`);
  const show = (items: Item[]) => {
    for (const group of GROUPS) {
      const here = items.filter((i) => i.group === group);
      if (!here.length) continue;
      ctx.out(`${group}`);
      for (const i of collapse(here)) ctx.out(`  ${skipped(i) ? "keep  " : "remove"} ${i.client ? `[${i.client}] ` : ""}${i.what}\n         ${i.where}`);
    }
  };
  show(found.items);
  if (found.kept.length) {
    ctx.out("Found but not provably Hub-owned (left alone)");
    for (const k of found.kept) ctx.out(`  ${k}`);
  }
  for (const n of found.notes) ctx.out(`note: ${n}`);

  // aihub 2.x: Data Platform Engineering Kit under its old name. Looked for after the old Hub, whose own files it never claims.
  const aihub = scanAihub({ env: ctx.env, cwd: ctx.cwd, repos, tracked: !!v.tracked, spawn: ctx.spawn ? (c, a, cwd, t) => ctx.spawn!(c, a, cwd, t) as Run : undefined });
  aihub.items.unshift(...aihubFromHub);
  const aihubTodo = aihub.items.filter((i) => !skipped(i));
  if (!aihub.items.length) ctx.out("dpek legacy remove: nothing of aihub 2.x was found.");
  else ctx.out(`dpek legacy remove: ${aihubTodo.length} thing(s) of aihub 2.x (Data Platform Engineering Kit's name until 2.0.69) ${act ? "to remove" : "would be removed"}.`);
  show(aihub.items);
  if (aihub.kept.length) {
    ctx.out("Found but changed by you, tracked by git or not plain JSON (left alone)");
    for (const k of aihub.kept) ctx.out(`  ${k}`);
  }
  const settings = aihubSettingsLine(ctx.env);
  if (settings) ctx.out(`note: ${settings}`);

  // removed in the order found: first what the old Hub's scan found (the aihub extension and settings among it), then aihub's own
  const all = [...all0.items.filter((i) => !skipped(i)), ...aihubTodo.filter((i) => !i.aihub)];
  if (!act) {
    if (all.length) ctx.out(v["dry-run"] ? "dry-run: nothing was changed." : "Nothing was changed. Run again with --yes to remove the items marked remove.");
    return;
  }
  const result = apply(all);
  sweep(ctx.env);
  ctx.out(`removed ${result.done.length} of ${all.length}.`);
  if (result.done.some((i) => i.group === "Registry" && /PATH/.test(i.what))) ctx.out("Open a new terminal: the user PATH change applies to new processes only.");
  if (result.done.some((i) => i.group === "VS Code extension")) ctx.out("Reload open VS Code windows (Developer: Reload Window).");
  // the logon watcher is not taken over (a hard switch): without this line the notifications stop at the next sign-in, unsaid
  if (result.done.some((i) => i.group === "Registry" && i.where.endsWith(AIHUB_RUN_NAME))) ctx.out("The logon watcher of aihub is gone, and Data Platform Engineering Kit has none yet on this PC. Start Data Platform Engineering Kit's with: dpek watch --mine --notify --at-logon");
  if (result.done.some((i) => aihub.items.includes(i) && i.group === "Per-repo leftovers")) ctx.out("In the repository: dpek skills install --into-repo puts Data Platform Engineering Kit's own there, dpek hooks install --project its hooks.");
  if (result.done.some((i) => aihub.items.includes(i) && i.group === "Skills, agents and rules")) ctx.out("Now run: dpek skills install (Data Platform Engineering Kit's own skills, agents and commands in the places aihub's were).");
  if (result.failed.length) {
    for (const f of result.failed) ctx.err(`failed: ${f.item.what} (${f.item.where}): ${f.error}`);
    throw new DpekError(`${result.failed.length} item(s) could not be removed (see above); the rest was removed`);
  }
}
