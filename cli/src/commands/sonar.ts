import type { Ctx } from "../lib/context.js";
import { DpekError } from "../lib/errors.js";
import { optInt, parseFlags } from "../lib/cliargs.js";

export const SONAR_USAGE =
  "dpek sonar check [--staged | --base <ref>] [--json]   (before a PR: what Sonar finds in this change, through the SonarQube CLI: secrets always, code findings when the plan has its code analysis)\ndpek sonar issues [--pr <n>] [--json]   (the Sonar findings of the PR: its threads; with the SonarQube CLI signed in (or DPEK_SONAR_TOKEN) also the SonarCloud list)\ndpek sonar learn [--prs 30] [--json]   (the Sonar rules of earlier PRs; the frequent ones go into dpek guidelines show)\ndpek sonar setup [--client opencode,claude,codex,copilot] [--no-login] [--dry-run] [--json]   (SonarSource's tools in the agent clients: the SonarQube CLI, the sign-in, the agent plugin and sonar integrate per client on this PC; the installer runs it)";

/** Exit code of `sonar check` when it found something: the agent fixes it before the commit (the same as Sonar's own 51). */
export const SONAR_FOUND_EXIT = 51;

/** dpek sonar check|issues|learn|setup (lib/sonar.ts, lib/sonarSetup.ts). The to-do points of Sonar threads come with dpek status, pr update and wait --pr. */
/** dpek sonar setup: the SonarQube CLI, the sign-in, SonarSource's agent plugin and hooks per client (lib/sonarSetup.ts). */
async function setup(ctx: Ctx, v: Record<string, unknown>): Promise<string> {
  const s = await import("../lib/sonarSetup.js");
  const clients = typeof v.client === "string" ? (v.client.split(",").map((c) => c.trim().toLowerCase()) as import("../lib/sonarSetup.js").AgentClient[]) : undefined;
  const bad = (clients ?? []).filter((c) => !s.AGENT_CLIENTS.includes(c));
  if (bad.length) throw new DpekError(`--client: ${s.AGENT_CLIENTS.join(", ")} (not ${bad.join(", ")})`);
  // the organization to sign in to: team.yaml sonar.organization, when this is a team repository
  let org: string | undefined;
  try {
    const { repoRoot } = await import("../lib/git.js");
    const { loadTeam } = await import("../lib/team.js");
    const o = ((loadTeam(repoRoot(ctx.cwd)) as Record<string, unknown>).sonar as Record<string, unknown> | undefined)?.organization;
    org = typeof o === "string" && o.trim() ? o.trim() : undefined;
  } catch {
    /* no team repository here: the sign-in asks */
  }
  const steps = s.sonarSetup(ctx.env, { clients, login: !v["no-login"], dryRun: !!v["dry-run"], org });
  const failed = steps.filter((x) => x.state === "failed").length;
  const lines = s.stepLines(steps);
  if (v.json) return JSON.stringify({ steps, failed });
  return [...lines, failed ? `${failed} step(s) failed: see the lines above` : "check: dpek doctor (sonar), and in a chat /sonarqube:sonar-quality-gate"].join("\n");
}

export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const [sub, ...rest] = argv;
  const v = parseFlags(rest, { pr: { type: "string" }, prs: { type: "string" }, json: { type: "boolean" }, staged: { type: "boolean" }, base: { type: "string" }, client: { type: "string" }, "no-login": { type: "boolean" }, "dry-run": { type: "boolean" } });
  if (sub === "setup") return void ctx.out(await setup(ctx, v));
  const sonar = await import("../lib/sonar.js");
  if (sub === "check") {
    const r = await sonar.sonarCheck(ctx, { staged: !!v.staged, base: v.base as string | undefined, json: !!v.json });
    ctx.out(r.text);
    if (r.found && !v.json) throw Object.assign(new DpekError(`Sonar found ${r.found} thing(s) in this change (listed above): fix them, then dpek sonar check again`), { exitCode: SONAR_FOUND_EXIT });
    return;
  }
  if (sub === "issues") return void ctx.out(await sonar.sonarIssues(ctx, { pr: v.pr as string | undefined, json: !!v.json }));
  if (sub === "learn") return void ctx.out(await sonar.sonarLearn(ctx, { prs: optInt(v.prs, "--prs"), json: !!v.json }));
  throw new DpekError(`usage: ${SONAR_USAGE}`);
}
