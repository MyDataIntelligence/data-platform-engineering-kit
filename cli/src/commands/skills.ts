import { trace } from "../lib/trace.js";
import { parseArgs } from "node:util";
import type { Ctx } from "../lib/context.js";
import { DpekError } from "../lib/errors.js";
import { repoRoot } from "../lib/git.js";
import { neverTouchList } from "../lib/never-touch.js";
import { loadTeamNear } from "../lib/team.js";
import { diffClient } from "../lib/skillsDiff.js";
import { clientHasAgents, clientHasInstall, installClients, installedNeverTouch, parseClients, removedOldSkills, uninstallClients, updateClients, type ClientReport } from "../lib/install.js";
import { CLIENTS, opencodeAgentSource, opencodeVersion } from "../lib/clients.js";
import { RETIRED_SKILLS } from "../lib/retiredSkills.js";

/** Copilot's always-ask rules for what an agent must never do alone: complete a PR, start a pipeline, apply, run terraform. */
export const COPILOT_ASK = String.raw`"/^dpek (pr complete|pipeline (run|rerun|retry|run-again))\b/": false, "/--allow-apply\b/": false, "/\b(terraform|tofu|terragrunt)\b/": false`;
import { LEGACY_FIX, legacyFootprint } from "../lib/legacy.js";
import { aihubFootprint, aihubSettingsLine } from "../lib/legacyAihub.js";
import { writeUserSetting } from "../lib/configHome.js";
import { DEFAULT_AGENT_SETTING, defaultAgentState } from "../lib/opencodePermission.js";

export const USAGE =
  "usage: dpek skills install|update|diff|uninstall [--client opencode|github-copilot|codex|claude|all] [--into-repo] [--no-agents] [--default-agent on|off]\n" +
  "  install    copy the bundled skills and slash commands, and the optional dpek agents (opencode, github-copilot) into each client's global folder\n" +
  "  update     rewrite the copies of every client that has them from the bundled pack (files you edited stay)\n" +
  "  diff       show your edits to the installed skills (and copies behind the bundled pack)\n" +
  "  uninstall  remove only the files dpek wrote and you did not change\n" +
  "  --no-agents  install: skip the optional dpek and dpek-runner agents\n" +
  "  --default-agent on|off  opencode: a new chat starts with the dpek agent (on, the default) or with opencode's own agent (off); kept for later installs and updates. A default agent you set yourself always stays\n" +
  "  --into-repo  use the current repository instead of the global folders (for teams that keep skills in the repo)";

export function report(reports: ClientReport[], out: (l: string) => void): void {
  for (const r of reports) {
    const count = (a: string) => r.results.filter((x) => x.action === a).length;
    out(`${r.client}: ${r.dir}`);
    out(`  created ${count("created")}, updated ${count("updated")}, unchanged ${count("unchanged")}, removed ${count("removed")}, skipped ${count("skipped")}`);
    const old = removedOldSkills(r);
    if (old.length) out(`  removed old skills: ${old.join(", ")} (now in ${[...new Set(old.map((n) => RETIRED_SKILLS[n]))].join(", ")})`);
    for (const s of r.results.filter((x) => x.action === "skipped")) out(`  skipped ${s.path} (${s.reason})`);
  }
}

export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const [sub, ...rest] = argv;
  if (sub !== "install" && sub !== "update" && sub !== "uninstall" && sub !== "diff") throw new DpekError(USAGE);
  let v: Record<string, string | boolean | undefined>;
  try {
    v = parseArgs({ args: rest, options: { global: { type: "boolean" }, "into-repo": { type: "boolean" }, "no-agents": { type: "boolean" }, "default-agent": { type: "string" }, client: { type: "string" } } }).values;
  } catch (e) {
    throw new DpekError((e as Error).message);
  }
  let clients;
  try {
    clients = parseClients(v.client as string | undefined);
  } catch (e) {
    throw new DpekError((e as Error).message);
  }
  let opts: { global: boolean; root?: string } = { global: true };
  if (v["into-repo"]) {
    try {
      opts = { global: false, root: repoRoot(ctx.cwd) };
    } catch {
      throw new DpekError("--into-repo needs a git repository: cd into the repository first");
    }
  }
  if (sub === "diff") {
    let any = false;
    for (const c of clients) {
      const d = diffClient(ctx.env, c, opts);
      for (const f of d) {
        any = true;
        ctx.out(`${c}: ${f.rel} (${f.state === "edited" ? "edited by you" : f.state === "behind" ? "older than the bundled pack, dpek skills update refreshes it" : "deleted by you"})`);
        for (const l of f.diff) ctx.out(`  ${l}`);
      }
    }
    if (!any) ctx.out("no differences: installed skills match the bundled pack");
    return;
  }
  let defaultAgent: boolean | undefined;
  if (v["default-agent"] !== undefined) {
    const want = String(v["default-agent"]).toLowerCase();
    if (sub !== "install" || (want !== "on" && want !== "off")) throw new DpekError("--default-agent is on or off, with 'dpek skills install'");
    // remembered: a later install or update keeps the choice
    defaultAgent = want === "on";
    if (trace.dryRun) trace.plan(`would set ${DEFAULT_AGENT_SETTING} ${want}`);
    else writeUserSetting(ctx.env, DEFAULT_AGENT_SETTING, want === "off" ? false : undefined);
  }
  if (sub === "install") {
    const neverTouch = [...new Set([...neverTouchList(loadTeamNear(ctx.cwd)), ...(opts.global && clients.includes("opencode") ? installedNeverTouch(ctx.env) : [])])];
    report(installClients(clients, ctx.env, { ...opts, agents: !v["no-agents"], neverTouch, defaultAgent }), ctx.out);
    for (const line of installNotes(ctx, clients, defaultAgent)) ctx.out(line);
    // notifications on from the install, once (Windows; a choice of the user, on or off, stays): notifySetup.ts
    if (opts.global) {
      ctx.out("Personal preferences on this PC are available through dpek prefs profile. Use dpek prefs mode off to stop learning from chats.");
      if (!trace.dryRun) {
        const on = (await import("../lib/notifySetup.js")).switchOnByDefault(ctx, {}, true);
        if (on) ctx.out(on);
      }
    }
  }
  else if (sub === "uninstall") {
    // without --client also Claude Code (opt-in at install) when dpek put its files there: nothing of dpek stays behind
    const all = v.client === undefined && opts.global ? [...clients, ...CLIENTS.filter((c) => !clients.includes(c) && (clientHasInstall(ctx.env, c) || clientHasAgents(ctx.env, c)))] : clients;
    report(uninstallClients(all, ctx.env, opts), ctx.out);
  }
  else {
    if (!opts.global) throw new DpekError("'dpek skills update' refreshes the global copies; for the repository run 'dpek skills install --into-repo' again");
    const r = updateClients(clients, ctx.env);
    if (!r.length) throw new DpekError("no client has dpek skills yet; run 'dpek skills install'");
    report(r, ctx.out);
  }
  if (opts.global && !trace.dryRun && (sub === "install" || sub === "update")) {
    const { readPrefs, activeRules, syncAgentFiles, withPrefs } = await import("../lib/prefs.js");
    if (activeRules(readPrefs(ctx.env)).length) withPrefs(ctx.env, (p) => syncAgentFiles(ctx.env, p));
  }
}
/** Lines printed after `dpek skills install`: the old Hub still wins in the agents, and how each client auto-approves commands. */
function installNotes(ctx: Ctx, clients: string[], defaultAgent?: boolean): string[] {
  const out: string[] = [];
  try {
    const old = legacyFootprint(ctx.env, ctx.cwd);
    if (old.found.length) out.push(`warning: the old AI Context Hub is still installed (${old.found.join(", ")}); agents keep running 'hub call' instead of dpek. Run: ${LEGACY_FIX}`);
  } catch {
    /* never fail an install because of this check */
  }
  try {
    // aihub 2.x is Data Platform Engineering Kit under its old name: both installed means every skill, agent and command twice, and two watchers
    const aihub = aihubFootprint(ctx.env, ctx.cwd);
    if (aihub.found.length) {
      const settings = aihubSettingsLine(ctx.env);
      out.push(`warning: aihub (Data Platform Engineering Kit's name until 2.0.69) is still installed (${aihub.found.join(", ")}). Remove it, so nothing is there twice and its files do not keep Data Platform Engineering Kit's out: dpek legacy remove --yes, then dpek skills install again.${settings ? ` ${settings[0].toUpperCase()}${settings.slice(1)}.` : ""}`);
    }
  } catch {
    /* never fail an install because of this check */
  }
  if (clients.includes("opencode")) {
    const d = defaultAgentState(ctx.env);
    if (defaultAgent !== undefined) d.wanted = defaultAgent;
    if (d.wanted && d.state === "dpek") out.push("note: a new opencode chat now starts with the dpek agent (Tab switches the agent; opencode's own agent as the default again: dpek skills install --default-agent off)");
    else if (!d.wanted) out.push("note: dpek is not the default agent of a new opencode chat (your setting; on: dpek skills install --default-agent on)");
  }
  if (clients.includes("opencode") && opencodeVersion(ctx.env) === undefined) {
    const two = opencodeAgentSource(ctx.env) === "opencode2";
    out.push(
      two
        ? "note: opencode is not on the PATH of this shell: dpek kept the opencode 2 install of before (agents and the dpek plugin in the screen)"
        : "note: opencode is not on the PATH of this shell: installed for opencode 1.x. Using opencode 2? Run 'dpek skills install' again in a shell where 'opencode --version' works: then the dpek plugin for its screen comes along",
    );
  }
  if (clients.includes("opencode")) out.push("note: the opencode dpek agent runs commands without asking (git push to main/staging/release, force pushes and a short dangerous list are denied)");
  if (clients.includes("github-copilot")) out.push(`note: Copilot and VS Code ask before each terminal command; set "chat.tools.terminal.autoApprove" in your user settings, for example {"/^(dpek|git|az|npm|python|dbt)\\b/": true, "/^git push\\b.*(--force|\\s-f\\b)/": false, ${COPILOT_ASK}} (docs/agents.md). dpek cannot tell a Copilot agent from you in the VS Code terminal: these false rules make VS Code ask you for a PR completion, a pipeline start, --allow-apply and terraform`);
  if (clients.includes("codex")) out.push('note: Codex asks per session; use a profile with approval_policy = "never" and sandbox_mode = "workspace-write" (docs/agents.md)');
  if (clients.includes("claude")) out.push('note: Claude Code: add "permissions": {"allow": ["Bash(dpek:*)", "Bash(git:*)", "Bash(python:*)"], "deny": ["Bash(git push --force:*)", "Bash(terraform:*)", "Bash(tofu:*)", "Bash(terragrunt:*)"]} to settings.json (docs/agents.md)');
  return out;
}
