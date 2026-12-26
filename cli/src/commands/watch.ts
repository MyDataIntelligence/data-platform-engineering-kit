import { parse } from "../lib/args.js";
import type { Ctx } from "../lib/context.js";
import { DpekError } from "../lib/errors.js";
import { quietUntilOf, readWatchConfig, setNotifyMode, setQuiet } from "../lib/notifyPolicy.js";
import { ensureProtocol, listEvents } from "../lib/open.js";
import { parseDuration } from "../lib/pipeline.js";
import { MINE_ID, registerAtLogon, removeAtLogon, runDetachedMine, startMine } from "../lib/watchMine.js";
import { listWatches, runDetached, signInProblem, startWatch, stopWatches } from "../lib/watch.js";

/** dpek watch --run <id|link> | --robot <build> | --fabric-job <ws/item/job> [--notify]: follow one long run in the background; dpek watch --mine [--notify] [--interval 2m] [--at-logon] | --remove-at-logon | --pr N|--branch B [--until done|comment|vote] [--notify] [--client C] [--session S] | list | stop [--id X] | status | teams */
export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const sub = argv[0] && !argv[0].startsWith("-") ? argv[0] : undefined;
  if (sub === "config" || sub === "quiet") return watchSettings(sub, argv.slice(1), ctx);
  if (sub === "teams") return watchTeams(argv.slice(1), ctx);
  if (sub === "status") {
    const lines = (await import("../lib/notifySetup.js")).watchStatus(ctx);
    return void ctx.out(argv.includes("--json") ? JSON.stringify({ lines }) : lines.join("\n"));
  }
  const v = parse(sub ? argv.slice(1) : argv, {
    pr: { type: "string" },
    branch: { type: "string" },
    until: { type: "string" },
    notify: { type: "boolean" },
    timeout: { type: "string" },
    interval: { type: "string" },
    id: { type: "string" },
    client: { type: "string" },
    session: { type: "string" },
    mine: { type: "boolean" },
    run: { type: "string" },
    robot: { type: "string" },
    "fabric-job": { type: "string" },
    limit: { type: "string" },
    since: { type: "string" },
    "include-existing": { type: "boolean" },
    "at-logon": { type: "boolean" },
    "remove-at-logon": { type: "boolean" },
    json: { type: "boolean" },
  }).values;
  if (sub === "events") {
    const limit = v.limit === undefined ? 20 : Number(v.limit);
    if (!Number.isInteger(limit) || limit <= 0) throw new DpekError("--limit must be a positive number");
    const sinceMs = v.since === undefined ? undefined : parseDuration(v.since, 0, { flag: "--since", unitRequired: true });
    const rows = listEvents(ctx.env, { limit, sinceMs, now: ctx.now?.() });
    if (v.json) return void ctx.out(JSON.stringify(rows));
    return void ctx.out(rows.length ? rows.map((r) => `${r.at.slice(0, 16).replace("T", " ")}  ${r.message}  (${r.id})`).join("\n") : "no watch events recorded");
  }
  if (sub === "list") return void ctx.out(listWatches(ctx, { json: v.json }));
  if (sub === "stop") return void ctx.out(stopWatches(ctx, { id: v.id, json: v.json }));
  if (sub === "_run") {
    if (!v.id) throw new DpekError("watch _run needs --id");
    (await import("../lib/adoCache.js")).readLiveState();
    if (v.id === MINE_ID) return runDetachedMine(ctx);
    return runDetached(ctx, v.id);
  }
  if (v["remove-at-logon"]) {
    // the user's choice: notifications are never switched on again by themselves (notifySetup.ts)
    (await import("../lib/notifySetup.js")).writeChoice(ctx.env, { state: "off", at: (ctx.now ?? Date.now)() });
    return void ctx.out(removeAtLogon(undefined, undefined, ctx.env));
  }
  if (v.mine) {
    if (v.pr || v.branch || v.run || v.robot || v["fabric-job"])
      throw new DpekError("--mine watches everything that needs you; do not combine it with an explicit target");
    // at logon the network may not be up yet: the watch starts anyway and keeps trying; a missing sign-in is said now
    const warning = await signInProblem(ctx);
    const out = startMine(ctx, { notify: v.notify, interval: v.interval, client: v.client, session: v.session, includeExisting: v["include-existing"], json: v.json, warning }, undefined, undefined, () => ensureProtocol());
    ctx.out(out);
    if (v["at-logon"]) {
      ctx.out(registerAtLogon(ctx, v.interval ?? "2m"));
      (await import("../lib/notifySetup.js")).writeChoice(ctx.env, { state: "on", at: (ctx.now ?? Date.now)() });
    }
    return;
  }
  // a watch of one thing that cannot sign in would read nothing and end at its first look: say so now
  const signedIn = async (target?: string) => {
    const problem = await signInProblem(ctx, target);
    if (problem) throw new DpekError(`${problem} (no watch was started)`);
  };
  if (v.run || v.robot || v["fabric-job"]) {
    if (!v["fabric-job"]) await signedIn(v.run ?? v.robot);
    ctx.out(startWatch(ctx, { run: v.run, robot: v.robot, fabricJob: v["fabric-job"], pr: v.pr, branch: v.branch, notify: v.notify, timeout: v.timeout, interval: v.interval, client: v.client, session: v.session, json: v.json }, undefined, undefined, () => ensureProtocol()));
    return;
  }
  if (sub) throw new DpekError("usage: dpek watch --mine [--notify] [--interval 2m] [--at-logon] | watch --remove-at-logon | dpek watch --pr <n>|--branch <b> [--until done|comment|vote] [--notify] [--client opencode|codex|claude|copilot] [--session <id>] [--timeout 2h] | watch list | watch stop [--id X] | watch events [--limit N] [--since 2h] [--json] | watch status | watch teams [--webhook <url> | --test | --off]");
  await signedIn();
  ctx.out(
    startWatch(
      ctx,
      { pr: v.pr, branch: v.branch, until: v.until, notify: v.notify, timeout: v.timeout, interval: v.interval, client: v.client, session: v.session, json: v.json },
      undefined,
      undefined,
      () => ensureProtocol(),
    ),
  );
}

/** dpek watch config [--notify all|needed|off] | dpek watch quiet --for 1h | --until 18:00 | --off */
function watchSettings(sub: "config" | "quiet", rest: string[], ctx: Ctx): void {
  const v = parse(rest, { notify: { type: "string" }, for: { type: "string" }, until: { type: "string" }, off: { type: "boolean" }, json: { type: "boolean" } }).values;
  if (sub === "config") {
    const c = v.notify === undefined ? readWatchConfig(ctx.env) : setNotifyMode(ctx.env, v.notify);
    return void ctx.out(v.json ? JSON.stringify(c) : `watch.notify = ${c.notify} (all: every event; needed: only what needs you, the rest is in 'dpek watch events'; off: no toasts)`);
  }
  const now = ctx.now?.() ?? Date.now();
  if (v.off) return void ctx.out(setQuiet(ctx.env, undefined) && "quiet time ended");
  if (!v.for && !v.until) throw new DpekError("usage: dpek watch quiet --for 1h | --until 18:00 | --off");
  const until = quietUntilOf({ for: v.for, until: v.until }, now);
  setQuiet(ctx.env, until);
  ctx.out(`no toasts until ${new Date(until).toISOString().slice(0, 16).replace("T", " ")} (events are still recorded: dpek watch events)`);
}

/**
 * dpek watch teams --webhook <url> | --test | --off: the Teams chat that also gets what needs you now (a Workflows webhook;
 * docs/notifications.md). Without a flag: whether it is on. The URL is a secret: stored in the user's config home, shown masked.
 */
async function watchTeams(rest: string[], ctx: Ctx): Promise<void> {
  const v = parse(rest, { webhook: { type: "string" }, test: { type: "boolean" }, off: { type: "boolean" }, json: { type: "boolean" } }).values;
  const t = await import("../lib/teams.js");
  if ([v.webhook !== undefined, v.test, v.off].filter(Boolean).length > 1) throw new DpekError("pass one of --webhook <url>, --test or --off");
  if (v.off) return void ctx.out(t.teamsOff(ctx.env) ? "Teams messages are off; the webhook is removed from this PC" : "Teams messages were not on");
  if (v.webhook !== undefined) {
    const masked = t.setWebhook(ctx.env, v.webhook);
    return void ctx.out(`Teams messages are on (${masked}): what needs you now goes there too. Check it: dpek watch teams --test`);
  }
  if (v.test) {
    const r = await t.postTeams(ctx.env, { title: "dpek test", what: "Dit is een testbericht van dpek: meldingen komen in deze chat.", links: [] }, (ctx.now ?? Date.now)(), ctx.fetch as typeof fetch, true);
    if (r.skipped === "off") throw new DpekError("no Teams webhook set: dpek watch teams --webhook <url> (docs/notifications.md)");
    if (!r.ok) throw new DpekError(`the test message did not arrive: ${r.error ?? r.skipped}`);
    return void ctx.out("the test message was posted: look in the Teams chat of the webhook");
  }
  ctx.out(v.json ? JSON.stringify({ teams: t.readTeams(ctx.env).webhook ? (t.readTeams(ctx.env).paused ? "paused" : "on") : "off" }) : t.teamsLine(ctx.env));
}

