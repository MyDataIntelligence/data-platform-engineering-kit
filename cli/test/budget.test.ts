import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  budgetFile,
  budgetHint,
  defaultLimit,
  enterpriseHost,
  opencodeCopilotLogin,
  parsePercent,
  parseUsage,
  readUsage,
  usageEndpoint,
  vscodeEnterpriseHost,
} from "../src/lib/budget.js";
import { folderKey } from "../src/lib/newChat.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, sh, tmp, write } from "./helpers.js";

// Synthetic answers in the shape of copilot_internal/user (VS Code's defaultAccount.ts, opencode's Copilot provider).
const answer = (used: number, total = 1000, extra: Record<string, unknown> = {}) => ({
  copilot_plan: "enterprise",
  token_based_billing: true,
  quota_reset_date_utc: "2026-12-01T00:00:00.000Z",
  quota_snapshots: {
    chat: { unlimited: true, entitlement: 0 },
    completions: { unlimited: true },
    premium_interactions: { entitlement: total, quota_remaining: total - used, percent_remaining: ((total - used) / total) * 100, unlimited: false, overage_permitted: false, ...extra },
  },
});

/** A repository on a story branch with team language nl, a chat budget context, and a usage endpoint whose "used" the test moves. */
function world(o: { used?: number; total?: number } = {}) {
  const { dir } = makeRepo();
  write(dir, ".agents/skills/_shared/references/team.yaml", "language: nl\n");
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-m", "team"]);
  sh(dir, ["checkout", "-b", "feature/4711-orderexport"]);
  const state = { used: o.used ?? 100, total: o.total ?? 1000, status: 200 };
  const f = fakeFetch([{ match: /copilot_internal\/user/, respond: () => (state.status === 200 ? { body: answer(state.used, state.total) } : { status: state.status, body: { message: "x" } }) }]);
  const { ctx, lines } = ctxFor(dir, f.fn);
  let now = Date.UTC(2026, 10, 30, 9, 0);
  ctx.now = () => now;
  ctx.env.DPEK_COPILOT_TOKEN = "synthetic-copilot-token-0123456789";
  ctx.env.DPEK_COPILOT_USAGE_URL = "https://api.octo-example.ghe.com/copilot_internal/user";
  const later = (min = 3) => (now += min * 60_000);
  return { dir, ctx, lines, calls: f.calls, state, later };
}

/** What the opencode 2.0 plugin writes for the chat in `dir` (session id, cost of the session and its subagents). */
function size(configHome: string, dir: string, s: { sessionID?: string; costUsd?: number; subagentCostUsd?: number } = {}) {
  const f = join(configHome, "sessions", `${folderKey(dir)}.json`);
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, JSON.stringify({ schema: 1, directory: dir, sessionID: "ses_1", contextTokens: 1000, costUsd: 0, compactions: 0, turns: 1, updatedAt: new Date().toISOString(), ...s }));
}

describe("budget settings and input", () => {
  it("chatBudgetPercentOfMonthlyCopilot is off by default; a number above 0 is the limit of every chat", () => {
    const home = tmp("dpek-config-");
    expect(defaultLimit({ DPEK_CONFIG_HOME: home })).toBe(0);
    writeFileSync(join(home, "settings.json"), JSON.stringify({ chatBudgetPercentOfMonthlyCopilot: 5 }));
    expect(defaultLimit({ DPEK_CONFIG_HOME: home })).toBe(5);
    writeFileSync(join(home, "settings.json"), JSON.stringify({ chatBudgetPercentOfMonthlyCopilot: "5" }));
    expect(defaultLimit({ DPEK_CONFIG_HOME: home })).toBe(0);
  });

  it("parses 5%, 5 and 2,5 %; refuses 0, above 100 and words", () => {
    expect([parsePercent("5%"), parsePercent("5"), parsePercent(" 2,5 % ")]).toEqual([5, 5, 2.5]);
    for (const bad of ["0", "101%", "vijf", ""]) expect(() => parsePercent(bad)).toThrow(/percentage between 0 and 100/);
  });
});

describe("the usage answer", () => {
  it("premium requests with an allowance: used from quota_remaining", () => {
    const p = parseUsage(answer(240));
    expect(p).toEqual({ ok: true, usage: { quota: "premium_interactions", total: 1000, used: 240, resetAt: "2026-12-01T00:00:00.000Z" } });
  });

  it("a credits snapshot wins; numbers as strings; credits_used wins over remaining", () => {
    const p = parseUsage({ quota_snapshots: { premium_interactions: { entitlement: 300, remaining: 300 }, ai_credits: { entitlement: "3900", credits_used: "2418", quota_remaining: "1" } } });
    expect(p.ok && p.usage).toMatchObject({ quota: "ai_credits", total: 3900, used: 2418 });
  });

  it("only percent_remaining: used from it", () => {
    const p = parseUsage({ quota_snapshots: { premium_interactions: { entitlement: 200, percent_remaining: 25 } } });
    expect(p.ok && p.usage.used).toBe(150);
  });

  it("no allowance per user, unlimited, or another shape: a reason, never a number", () => {
    expect(parseUsage({ quota_snapshots: { premium_interactions: { entitlement: 0, credits_used: 1240 } } })).toEqual({ ok: false, why: expect.stringMatching(/shared pool/) });
    expect(parseUsage({ quota_snapshots: { chat: { unlimited: true }, premium_interactions: { unlimited: true } } })).toEqual({ ok: false, why: expect.stringMatching(/unlimited plan/) });
    expect(parseUsage({ billing_v3: {} })).toEqual({ ok: false, why: expect.stringMatching(/no quota_snapshots/) });
    expect(parseUsage({ quota_snapshots: { premium_interactions: { entitlement: 300 } } })).toEqual({ ok: false, why: expect.stringMatching(/no use against it/) });
  });
});

describe("where the CLI asks, and with which sign-in", () => {
  it("an enterprise host as VS Code accepts it", () => {
    expect(["octo-example", "octo-example.ghe.com", "https://octo-example.ghe.com/", "https://api.octo-example.ghe.com"].map(enterpriseHost)).toEqual(Array(4).fill("octo-example.ghe.com"));
    expect([enterpriseHost("https://github.com"), enterpriseHost("https://u:p@x.ghe.com"), enterpriseHost(""), enterpriseHost(3)]).toEqual([undefined, undefined, undefined, undefined]);
  });

  const vscodeSettings = (text: string) => {
    const home = tmp("dpek-home-");
    const env: NodeJS.ProcessEnv = process.platform === "win32" ? { APPDATA: join(home, "Roaming") } : { HOME: home };
    const file = process.platform === "win32" ? join(home, "Roaming", "Code", "User", "settings.json") : process.platform === "darwin" ? join(home, "Library", "Application Support", "Code", "User", "settings.json") : join(home, ".config", "Code", "User", "settings.json");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    return env;
  };

  it("VS Code's github-enterprise.uris (the list, the work-laptop case) wins over the older github-enterprise.uri", () => {
    expect(vscodeEnterpriseHost(vscodeSettings('{\n  // comment\n  "github-enterprise.uri": "",\n  "github-enterprise.uris": [\n    "https://octo-example.ghe.com"\n  ]\n}'))).toBe("octo-example.ghe.com");
    expect(vscodeEnterpriseHost(vscodeSettings('{ "github-enterprise.uris": ["https://a-example.ghe.com", "https://b-example.ghe.com"], "github-enterprise.uri": "https://c-example.ghe.com" }'))).toBe("a-example.ghe.com");
    expect(vscodeEnterpriseHost(vscodeSettings('{ "github-enterprise.uri": "https://c-example.ghe.com" }'))).toBe("c-example.ghe.com");
    expect(vscodeEnterpriseHost(vscodeSettings("{}"))).toBeUndefined();
  });

  it("without a home in the environment nothing of the machine is read (tests never see real settings)", () => {
    expect(vscodeEnterpriseHost({})).toBeUndefined();
  });

  it("the endpoint: env URL, then copilotEnterpriseHost, then the opencode login's host, then VS Code, then github.com", () => {
    const home = tmp("dpek-config-");
    const vs = vscodeSettings('{ "github-enterprise.uris": ["https://vs-example.ghe.com"] }');
    const login = { token: "x".repeat(30), host: "oc-example.ghe.com", source: "opencode" as const };
    expect(usageEndpoint({ ...vs, DPEK_CONFIG_HOME: home, DPEK_COPILOT_USAGE_URL: "http://127.0.0.1:9/copilot_internal/user" }, login).url).toBe("http://127.0.0.1:9/copilot_internal/user");
    writeFileSync(join(home, "settings.json"), JSON.stringify({ copilotEnterpriseHost: "own-example" }));
    expect(usageEndpoint({ ...vs, DPEK_CONFIG_HOME: home }, login).url).toBe("https://api.own-example.ghe.com/copilot_internal/user");
    writeFileSync(join(home, "settings.json"), "{}");
    expect(usageEndpoint({ ...vs, DPEK_CONFIG_HOME: home }, login)).toEqual({ url: "https://api.oc-example.ghe.com/copilot_internal/user", host: "oc-example.ghe.com", hostSource: "the opencode Copilot login" });
    expect(usageEndpoint({ ...vs, DPEK_CONFIG_HOME: home }).url).toBe("https://api.vs-example.ghe.com/copilot_internal/user");
    expect(usageEndpoint({ DPEK_CONFIG_HOME: home })).toEqual({ url: "https://api.github.com/copilot_internal/user", host: "github.com", hostSource: "github.com (default)" });
  });

  it("opencode 1.x: the Copilot login in auth.json (the GitHub token is in refresh; the enterprise host comes with it)", async () => {
    const data = tmp("dpek-data-");
    write(data, "opencode/auth.json", JSON.stringify({ openai: { type: "oauth", refresh: "r".repeat(40) }, "github-copilot-enterprise": { type: "oauth", refresh: "gho_" + "a".repeat(36), access: "x", expires: 0, enterpriseUrl: "octo-example.ghe.com" } }));
    expect(await opencodeCopilotLogin({ XDG_DATA_HOME: data })).toEqual({ token: "gho_" + "a".repeat(36), host: "octo-example.ghe.com", source: "opencode-legacy" });
    expect(await opencodeCopilotLogin({})).toBeUndefined();
  });

  it("opencode 2.0: the Copilot login in opencode.db (table credential), the active one first", async () => {
    let sqlite: any;
    try {
      sqlite = await import("node:sqlite" as string);
    } catch {
      return; // Node without node:sqlite: the CLI then reads only auth.json (tested above)
    }
    const data = tmp("dpek-data-");
    mkdirSync(join(data, "opencode"), { recursive: true });
    const db = new sqlite.DatabaseSync(join(data, "opencode", "opencode.db"));
    db.exec("CREATE TABLE credential (id TEXT, integration_id TEXT, label TEXT, value TEXT, connector_id TEXT, method_id TEXT, active INTEGER, time_created INTEGER, time_updated INTEGER)");
    const add = db.prepare("INSERT INTO credential (id, integration_id, label, value, active, time_created, time_updated) VALUES (?, ?, 'OAuth', ?, ?, 1, ?)");
    add.run("1", "openai", JSON.stringify({ type: "oauth", refresh: "r".repeat(40) }), 1, 5);
    add.run("2", "github-copilot", JSON.stringify({ type: "oauth", refresh: "gho_" + "o".repeat(36), access: "gho_old", expires: 0 }), 0, 9);
    add.run("3", "github-copilot", JSON.stringify({ type: "oauth", refresh: "gho_" + "n".repeat(36), access: "x", expires: 0, metadata: { enterpriseUrl: "octo-example.ghe.com", apiEndpoint: "https://copilot-api.octo-example.ghe.com" } }), 1, 7);
    db.close();
    expect(await opencodeCopilotLogin({ XDG_DATA_HOME: data })).toEqual({ token: "gho_" + "n".repeat(36), host: "octo-example.ghe.com", source: "opencode" });
  });

  it("the token: DPEK_COPILOT_TOKEN, COPILOT_GITHUB_TOKEN, opencode's login for that host, gh auth token; only in the header", async () => {
    const { ctx, calls } = world();
    delete ctx.env.DPEK_COPILOT_TOKEN;
    delete ctx.env.DPEK_COPILOT_USAGE_URL;
    const data = tmp("dpek-data-");
    ctx.env.XDG_DATA_HOME = data;
    write(data, "opencode/auth.json", JSON.stringify({ "github-copilot": { type: "oauth", refresh: "gho_" + "c".repeat(36), access: "x", expires: 0, enterpriseUrl: "octo-example.ghe.com" } }));
    const gh: string[][] = [];
    ctx.exec = (cmd: string, args: string[]) => {
      gh.push([cmd, ...args]);
      return "gho_" + "g".repeat(36);
    };
    const r = await readUsage(ctx, { fresh: true });
    expect(r.ok && r.usage).toMatchObject({ used: 100, url: "https://api.octo-example.ghe.com/copilot_internal/user", hostSource: "the opencode-legacy Copilot login", tokenSource: "the opencode-legacy Copilot login" });
    expect(calls.at(-1)!.headers.Authorization).toBe("Bearer gho_" + "c".repeat(36));
    expect(gh).toEqual([]);
    expect(readFileSync(join(ctx.env.DPEK_CONFIG_HOME!, "copilot-usage.json"), "utf8")).not.toContain("gho_");
    ctx.env.COPILOT_GITHUB_TOKEN = "cgt_" + "e".repeat(36);
    await readUsage(ctx, { fresh: true });
    expect(calls.at(-1)!.headers.Authorization).toBe("Bearer cgt_" + "e".repeat(36));
    delete ctx.env.COPILOT_GITHUB_TOKEN;
    write(data, "opencode/auth.json", "{}");
    const r2 = await readUsage(ctx, { fresh: true });
    expect(gh.at(-1)).toEqual(["gh", "auth", "token", "--hostname", "github.com"]);
    expect(r2.ok && r2.usage.tokenSource).toBe("gh auth token");
  });

  it("a failure says why and what to do, and is kept 10 minutes (no request per command)", async () => {
    const { ctx, calls, state, later } = world();
    state.status = 404;
    const r = await readUsage(ctx);
    expect(r).toMatchObject({ ok: false, why: "octo-example.ghe.com answered 404 with DPEK_COPILOT_TOKEN: no Copilot seat for this sign-in, or it lacks access" });
    later(5);
    await readUsage(ctx);
    expect(calls.length).toBe(1);
    later(6);
    await readUsage(ctx);
    expect(calls.length).toBe(2);
  });
});

describe("dpek budget: one chat at most N% of the month", () => {
  it("set 5%: the first reading of the chat; show: % of the allowance, the limit, the method and how exact it is", async () => {
    const { ctx, lines, state, later } = world();
    expect(await main(["budget", "set", "5%"], ctx)).toBe(0);
    expect(lines.at(-1)).toMatch(/^deze chat: 0,0% van je maandtegoed \(0,0 van 1000 premium requests\), grens 5,0% · maand: 10,0% gebruikt, reset 2026-12-01 · methode: verschil in 'used'/);
    expect(lines.at(-1)).toMatch(/subagents tellen mee, ander Copilot-gebruik in die tijd \(andere chat, de editor\) ook, dus een bovengrens/);
    state.used = 121;
    later();
    expect(await main(["budget"], ctx)).toBe(0);
    expect(lines.at(-1)).toMatch(/^deze chat: 2,1% van je maandtegoed \(21,0 van 1000 premium requests\), grens 5,0%/);
    expect(await main(["budget", "--json"], ctx)).toBe(0);
    const j = JSON.parse(lines.at(-1)!);
    expect(j.budget).toMatchObject({ sessionID: "manual", limit: 5, step: 5, base: { used: 100, total: 1000 } });
    expect(j.state).toMatchObject({ chatPercent: 2.1, measuredBy: "endpoint" });
  });

  it("without a budget nothing is asked: no request, no line", async () => {
    const { ctx, lines, calls } = world();
    expect(await main(["note", "add", "x"], ctx)).toBe(0);
    expect(calls).toEqual([]);
    expect(lines.join("\n")).not.toMatch(/Budget/);
    expect(await main(["budget"], ctx)).toBe(0);
    expect(lines.at(-1)).toMatch(/^geen budget voor deze chat/);
  });

  it("at 80% one warning after a finished step, at 100% once the stop with the handoff; ga door / zonder grens", async () => {
    const { ctx, lines, state, later, dir } = world();
    await main(["budget", "set", "5%"], ctx);
    state.used = 140; // 4.0% = 80% of the limit
    later();
    await main(["note", "add", "eerste stap"], ctx);
    expect(lines.filter((l) => /^Budget: deze chat heeft 4,0% van je maandelijkse Copilot-tegoed gebruikt, de grens is 5,0%\.$/.test(l))).toHaveLength(1);
    later();
    await main(["note", "add", "tweede stap"], ctx);
    expect(lines.filter((l) => /^Budget: /.test(l))).toHaveLength(1); // once per limit
    state.used = 152;
    later();
    await main(["note", "add", "derde stap"], ctx);
    const stop = lines.find((l) => /^Budget bereikt/.test(l))!;
    expect(stop).toMatch(/^Budget bereikt: deze chat heeft 5,2% van je maandelijkse Copilot-tegoed gebruikt \(grens 5,0%\)\. Overdracht: .+\. Nieuw gesprek: Ga verder met story 4711: draai eerst "dpek resume --id 4711" en ga door met de volgende stap\. Mag ik hier doorgaan\? "ga door" verhoogt de grens naar 10,0%, "ga door zonder grens" zet hem uit voor deze chat\.$/);
    expect(lines[lines.indexOf(stop) + 1]).toMatch(/^\(agent: finish the step you are in, then ask the user the question above, word for word, and wait/);
    const handoff = /Overdracht: (.+?)\. Nieuw gesprek/.exec(stop)![1];
    expect(existsSync(handoff)).toBe(true);
    later();
    await main(["note", "add", "vierde stap"], ctx);
    expect(lines.filter((l) => /^Budget bereikt/.test(l))).toHaveLength(1);
    // "ga door": the limit once more by the same step
    await main(["budget", "raise"], ctx);
    expect(lines.at(-1)).toMatch(/grens 10,0%/);
    // "ga door zonder grens"
    await main(["budget", "off"], ctx);
    expect(lines.at(-1)).toMatch(/grens uit/);
    state.used = 400;
    later();
    await main(["note", "add", "vijfde stap"], ctx);
    expect(lines.filter((l) => /^Budget/.test(l))).toHaveLength(2);
    expect(dir).toBeTruthy();
  });

  it("stops autopilot at exactly 5% and keeps the stop until the user raises the limit", async () => {
    const { ctx, lines, state } = world();
    ctx.env.DPEK_AUTOPILOT = "1";
    const action = async (...args: string[]) => {
      expect(await main(["budget", ...args, "--session", "ses_stop", "--json"], ctx)).toBe(0);
      return JSON.parse(lines.at(-1)!);
    };
    await action("set", "5%");
    state.used = 149;
    expect((await action("check")).budget.state.level).toBe("warning");
    state.used = 150;
    expect((await action("check")).budget).toMatchObject({ reached: 5, state: { level: "reached" } });
    state.used = 141;
    expect((await action("check")).budget.reached).toBe(5);
    expect((await action("raise")).budget.limit).toBe(10);
    expect((await action("check")).budget.reached).toBeUndefined();
  });

  it("never instructs an active goal to continue when the limit is reached", async () => {
    const { ctx, lines, state, later } = world();
    ctx.env.DPEK_AUTOPILOT = "1";
    await main(["budget", "set", "5%"], ctx);
    state.used = 150;
    later();
    await main(["note", "add", "stap"], ctx);
    expect(lines.join("\n")).toMatch(/Budget bereikt: .*Mag ik hier doorgaan/);
    expect(lines.join("\n")).not.toMatch(/doel loopt door|go on with the goal/);
  });

  it("the folder's budget file for the bar; dpek session status --folder shows it (no request)", async () => {
    const { ctx, lines, state, later, dir, calls } = world();
    await main(["budget", "set", "5%"], ctx);
    state.used = 141;
    later();
    await main(["note", "add", "stap"], ctx);
    const b = JSON.parse(readFileSync(budgetFile(ctx.env, dir), "utf8"));
    expect(b.state).toMatchObject({ level: "warning", chatPercent: 4.1 });
    const n = calls.length;
    await main(["session", "status", "--folder", dir, "--json"], ctx);
    expect(JSON.parse(lines.at(-1)!).budget).toMatchObject({ level: "warning", limit: 5, chatPercent: 4.1 });
    await main(["session", "status", "--folder", dir], ctx);
    expect(lines.at(-1)).toMatch(/budget warning: 4\.1% of the monthly Copilot allowance, limit 5%/);
    expect(calls.length).toBe(n);
  });

  it("an opencode 2.0 chat: its session is the chat; a new session starts at zero; subagents count", async () => {
    const { ctx, lines, state, later, dir } = world();
    size(ctx.env.DPEK_CONFIG_HOME!, dir, { sessionID: "ses_a" });
    await main(["budget", "set", "5%"], ctx);
    state.used = 130; // the chat's subagents spent 30 of the 1000 (they are on the same account)
    later();
    await main(["budget"], ctx);
    expect(lines.at(-1)).toMatch(/^deze chat: 3,0%/);
    size(ctx.env.DPEK_CONFIG_HOME!, dir, { sessionID: "ses_b" }); // a new chat in the same folder
    writeFileSync(join(ctx.env.DPEK_CONFIG_HOME!, "settings.json"), JSON.stringify({ chatBudgetPercentOfMonthlyCopilot: 5 }));
    later();
    await main(["budget"], ctx);
    expect(lines.at(-1)).toMatch(/^deze chat: 0,0%/);
    expect(JSON.parse(readFileSync(budgetFile(ctx.env, dir), "utf8")).sessionID).toBe("ses_b");
  });

  it("a chat that just started (the plugin wrote it with an empty updatedAt) is already that session, not 'manual'", async () => {
    const { ctx, dir } = world();
    size(ctx.env.DPEK_CONFIG_HOME!, dir, { sessionID: "ses_new", updatedAt: "" } as never);
    writeFileSync(join(ctx.env.DPEK_CONFIG_HOME!, "settings.json"), JSON.stringify({ chatBudgetPercentOfMonthlyCopilot: 1 }));
    ctx.now = () => Date.now();
    await main(["note", "add", "eerste stap"], ctx);
    expect(JSON.parse(readFileSync(budgetFile(ctx.env, dir), "utf8")).sessionID).toBe("ses_new");
  });

  it("opencode's cost of the session and its subagents is shown as an estimate; when the endpoint fails it measures (credits)", async () => {
    const { ctx, lines, state, later, dir } = world();
    state.total = 3900;
    size(ctx.env.DPEK_CONFIG_HOME!, dir, { sessionID: "ses_c", costUsd: 0.3, subagentCostUsd: 0.12 });
    ctx.env.DPEK_COPILOT_USAGE_URL = "https://api.octo-example.ghe.com/copilot_internal/user";
    const credits = (used: number) => ({ quota_reset_date: "2026-12-01", quota_snapshots: { ai_credits: { entitlement: 3900, credits_used: used } } });
    let body: unknown = credits(1000);
    ctx.fetch = (async () => (state.status === 200 ? new Response(JSON.stringify(body), { status: 200 }) : new Response("{}", { status: state.status }))) as unknown as typeof fetch;
    await main(["budget", "set", "5%"], ctx);
    body = credits(1050);
    later();
    await main(["budget"], ctx);
    expect(lines.at(-1)).toMatch(/^deze chat: 1,3% van je maandtegoed \(50,0 van 3900 credits\)/);
    expect(lines.at(-1)).toMatch(/opencode: \$0,42 voor deze sessie incl\. subagents \(schatting, ≈ 42 credits\)$/);
    state.status = 503;
    later(11);
    await main(["budget"], ctx);
    expect(lines.at(-1)).toMatch(/^deze chat: ±1,1% van je maandtegoed \(schatting uit de opencode-kosten, ≈ 42 credits\), grens 5,0% · methode: opencode-kosten .*usage-endpoint gaf geen antwoord \(octo-example\.ghe\.com answered 503\)/);
  });

  it("never an extra line after --json (a program reads that output)", async () => {
    const { ctx, lines, state, later } = world();
    await main(["budget", "set", "5%"], ctx);
    state.used = 160;
    later();
    const before = lines.length;
    await main(["note", "list", "--json"], ctx);
    expect(lines.slice(before).some((l) => /^Budget/.test(l))).toBe(false);
  });

  it("budgetHint on its own: nothing without a budget, nothing when off", async () => {
    const { ctx } = world();
    expect(await budgetHint(ctx)).toEqual([]);
  });
});

describe("the budget file with two writers (audit 2026-12-03)", () => {
  it("'zonder grens' while a finished step is still reading the usage: the reading never turns the limit back on", async () => {
    const { ctx, state, later } = world();
    await main(["budget", "set", "5%"], ctx);
    state.used = 160; // past the limit: the step would stop the chat
    later();
    const real = ctx.fetch;
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    let first = true;
    ctx.fetch = ((...a: Parameters<typeof fetch>) => {
      if (!first) return real(...a);
      first = false;
      return gate.then(() => real(...a)); // the step's reading answers late
    }) as typeof fetch;
    const step = budgetHint(ctx);
    await new Promise((r) => setTimeout(r, 20));
    await main(["budget", "off"], ctx); // the user, meanwhile
    open();
    expect(await step).toEqual([]);
    const f = budgetFile(ctx.env, ctx.cwd);
    expect(JSON.parse(readFileSync(f, "utf8"))).toMatchObject({ off: true, limit: 5 });
  });
});

describe("personal monthly USD budget and dollar limits", () => {
  function credits(used = 8300, total = 30000) {
    const w = world({ used, total });
    w.ctx.fetch = (async () => new Response(JSON.stringify({
      quota_snapshots: { ai_credits: { entitlement: w.state.total, credits_used: w.state.used } },
    }), { status: w.state.status })) as typeof fetch;
    return w;
  }

  it("edits a dollar limit in place, even when a different tab last ran in the same folder", async () => {
    const { ctx, dir, lines, state, later } = credits(8000);
    const command = async (id: string, ...args: string[]) => {
      expect(await main(["budget", ...args, "--session", id, "--json"], ctx)).toBe(0);
      return JSON.parse(lines.at(-1)!);
    };
    await main(["budget", "monthly", "200"], ctx);
    size(ctx.env.DPEK_CONFIG_HOME!, dir, { sessionID: "ses_a" });
    await main(["budget", "set", "--usd", "10"], ctx);
    state.used += 420;
    later();
    expect((await command("ses_b", "edit", "--usd", "4")).state).toMatchObject({ chatUsedUsd: 0, limitUsd: 4 });
    size(ctx.env.DPEK_CONFIG_HOME!, dir, { sessionID: "ses_b" });
    const a = await command("ses_a", "edit", "--usd", "12,50");
    expect(a.budget).toMatchObject({ sessionID: "ses_a", base: { used: 8000 }, stepUsd: 12.5 });
    expect(a.state).toMatchObject({ limitUsd: 12.5, chatUsedUsd: 4.2, limit: 6.25 });
    expect((await command("ses_b", "show")).state).toMatchObject({ chatUsedUsd: 0, limitUsd: 4 });
    expect((await command("ses_a", "off")).budget.off).toBe(true);
    await main(["budget", "show", "--json"], ctx);
    expect(JSON.parse(lines.at(-1)!).state).toMatchObject({ off: false, limitUsd: 4 });
    expect((await command("ses_a", "show")).budget.off).toBe(true);
    expect((await command("ses_a", "set", "--usd", "8")).state.chatUsedUsd).toBe(0);
  });

  it("keeps the original allowance reading on an edit and leaves it alone on invalid input or dry-run", async () => {
    const { ctx, dir, lines, state } = world();
    size(ctx.env.DPEK_CONFIG_HOME!, dir, { sessionID: "ses_x" });
    await main(["budget", "set", "5%"], ctx);
    state.used += 40;
    const before = readFileSync(budgetFile(ctx.env, dir), "utf8");
    for (const args of [["0"], ["1", "--session", "../bad"], ["2", "--session", "manual"], ["--usd", "1.555"], ["5%", "--usd", "1"]])
      expect(await main(["budget", "edit", ...args], ctx)).not.toBe(0);
    expect(await main(["budget", "monthly", "300", "--session", "ses_x"], ctx)).not.toBe(0);
    expect(await main(["budget", "edit", "5", "--dry-run"], ctx)).toBe(0);
    expect(readFileSync(budgetFile(ctx.env, dir), "utf8")).toBe(before);
    expect(await main(["budget", "edit", "4,5%", "--json"], ctx)).toBe(0);
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({ budget: { step: 4.5, state: { level: "warning" } }, state: { limit: 4.5, chatPercent: 4 } });
  });

  it("keeps an earlier timestamp during an offline edit, and resumes measuring from the same first credit", async () => {
    const { ctx, dir, lines, state, later } = credits(8000);
    await main(["budget", "monthly", "200"], ctx);
    ctx.env.OPENCODE_SESSION_ID = "ses_own";
    size(ctx.env.DPEK_CONFIG_HOME!, dir, { sessionID: "ses_other", costUsd: 99 });
    await main(["budget", "set", "--usd", "10"], ctx);
    state.used += 420;
    later();
    await main(["budget", "show", "--json"], ctx);
    const previous = JSON.parse(lines.at(-1)!).budget.state;
    expect(previous.chatUsedUsd).toBe(4.2);
    state.status = 503;
    later();
    await main(["budget", "edit", "--usd", "5", "--json"], ctx);
    const edited = JSON.parse(lines.at(-1)!);
    expect(edited.budget).toMatchObject({ sessionID: "ses_own", state: { chatUsedUsd: 4.2, level: "warning", at: previous.at, limitUsd: 5 } });
    expect(edited.state.chatUsedUsd).toBeUndefined();
    state.status = 200;
    state.used += 30;
    await main(["budget", "show", "--json"], ctx);
    expect(JSON.parse(lines.at(-1)!).state).toMatchObject({ chatUsedUsd: 4.5 });
  });

  it("retains a folder-only budget on upgrade and never displays it in another session's status", async () => {
    const { ctx, dir, lines } = credits(8000);
    const f = budgetFile(ctx.env, dir);
    mkdirSync(dirname(f), { recursive: true });
    const old = { sessionID: "ses_old", limit: 6, step: 6, state: { chatPercent: 4.2, level: "ok", at: "before" } };
    writeFileSync(f, JSON.stringify(old));
    await main(["budget", "edit", "5", "--session", "ses_new"], ctx);
    const status = join(dirname(f), `${folderKey(dir)}.agent.json`);
    for (const id of ["ses_old", "ses_new", "ses_blank"]) {
      writeFileSync(status, JSON.stringify({ schema: 1, directory: dir, session: id, state: "working" }));
      await main(["session", "status", "--folder", dir, "--json"], ctx);
      const note = JSON.parse(lines.at(-1)!).budget;
      if (id === "ses_blank") expect(note).toBeUndefined();
      else expect(note.limit).toBe(id === "ses_old" ? 6 : 5);
    }
  });

  it("saves the month in the personal settings, preserving other options, without a chat limit or a usage call", async () => {
    const { ctx, dir, lines, calls } = world();
    const settings = join(ctx.env.DPEK_CONFIG_HOME!, "settings.json");
    writeFileSync(settings, '{"other":true}');
    expect(await main(["budget", "monthly", "200", "--json"], ctx)).toBe(0);
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({ monthlyBudgetUsd: 200 });
    expect(JSON.parse(readFileSync(settings, "utf8"))).toEqual({ other: true, monthlyBudgetUsd: 200 });
    await main(["budget", "monthly"], ctx);
    expect(lines.at(-1)).toContain("$200,00");
    await main(["note", "add", "stap"], ctx);
    expect(existsSync(budgetFile(ctx.env, dir))).toBe(false);
    expect(await main(["budget", "monthly", "off"], ctx)).toBe(0);
    expect(JSON.parse(readFileSync(settings, "utf8"))).toEqual({ other: true });
    expect(calls).toHaveLength(0);
  });

  it("dry-run never changes the month or chat budget, even with no provider available", async () => {
    const { ctx, dir, lines, calls } = world();
    const settings = join(ctx.env.DPEK_CONFIG_HOME!, "settings.json");
    writeFileSync(settings, '{"other":true,"monthlyBudgetUsd":200}');
    for (const flags of [["monthly","50"], ["monthly","off"], ["set","--usd","10"], ["set","2%"], ["off"], ["raise"]]) {
      expect(await main(["budget", ...flags, "--dry-run", "--json"], ctx)).toBe(0);
      expect(JSON.parse(lines.at(-1)!)).toMatchObject({ dryRun: true, action: flags[0] });
      expect(readFileSync(settings,"utf8")).toBe('{"other":true,"monthlyBudgetUsd":200}');
      expect(existsSync(budgetFile(ctx.env, dir))).toBe(false);
    }
    expect(calls).toHaveLength(0);
  });

  it("converts locally, including a cent and an amount over the month, without writing chat state", async () => {
    const { ctx, dir, calls, lines } = world();
    await main(["budget", "monthly", "$200"], ctx);
    for (const [value, percent] of [["10", 5], ["$2.50", 1.25], ["0,01", 0.005], ["300", 150]] as const) {
      expect(await main(["budget", "convert", value, "--json"], ctx)).toBe(0);
      expect(JSON.parse(lines.at(-1)!)).toMatchObject({ monthlyBudgetUsd: 200, percent });
    }
    await main(["budget", "convert", "2,50"], ctx);
    expect(lines.at(-1)).toMatch(/\$2,50.*1,25%.*\$200,00/);
    expect(existsSync(budgetFile(ctx.env, dir))).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it("keeps cents exact in JSON and avoids a rounded one-percent example on a fractional month", async () => {
    const { ctx, lines, state } = credits(0);
    await main(["budget", "monthly", "100.50"], ctx);
    expect(lines.at(-1)).not.toContain("1% =");
    await main(["budget", "set", "--usd", "1"], ctx);
    state.used = 35;
    await main(["budget", "show", "--json"], ctx);
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({ state: { monthUsedUsd: 0.35, chatUsedUsd: 0.35, monthRemainingUsd: 100.15 } });
  });

  it("accepts a quoted dollar amount, USD, a decimal comma and a shell-safe --usd flag", async () => {
    const { ctx, lines } = credits();
    await main(["budget", "monthly", "200"], ctx);
    for (const args of [["$2.50"], ["2,50$"], ["2.50", "USD"], ["USD 2.50"], ["--usd", "2,50"]]) {
      expect(await main(["budget", "set", ...args, "--json"], ctx)).toBe(0);
      const j = JSON.parse(lines.at(-1)!);
      expect(j.budget).toMatchObject({ limit: 1.25, step: 1.25, limitUsd: 2.5, stepUsd: 2.5 });
      expect(j.state).toMatchObject({ limit: 1.25, limitUsd: 2.5, monthlyBudgetUsd: 200, chatUsedUsd: 0 });
    }
    await main(["budget", "set", "--usd", "2.50"], ctx);
    expect(lines.at(-1)).toMatch(/\$2,50.*1,25%.*\$200,00/);
  });

  it("refuses ambiguous or invalid inputs before changing settings, the limit or the first reading", async () => {
    const { ctx, calls, lines, dir } = world();
    expect(await main(["budget", "set", "$5"], ctx)).toBe(1);
    expect(existsSync(budgetFile(ctx.env, dir))).toBe(false);
    expect(await main(["budget", "convert", "5"], ctx)).toBe(1);
    await main(["budget", "monthly", "200"], ctx);
    for (const bad of ["0", "-1", "5.123", "3%", "5$", "1e2", "NaN", "1,000", "1.2.3", "100000000000000000", "$", ""]) {
      expect(await main(["budget", "set", "--usd", bad], ctx), bad).toBe(1);
    }
    for (const a of [["monthly", "0"], ["monthly", "1.001"], ["monthly", "5%"], ["set", "5", "--usd", "2"], ["set", "--usd", "1", "--usd", "2"], ["set", "10", "EUR"], ["off", "3"], ["set", "$201"]]) {
      expect(await main(["budget", ...a], ctx), a.join(" ")).toBe(1);
    }
    expect(calls).toHaveLength(0);
    expect(existsSync(budgetFile(ctx.env, dir))).toBe(false);
    await main(["budget", "monthly", "--json"], ctx);
    expect(JSON.parse(lines.at(-1)!)).toEqual({ monthlyBudgetUsd: 200 });
  });

  it("shows a known monthly credit total even without a chat limit and does not fabricate a session baseline", async () => {
    const { ctx, dir, lines } = credits(8000);
    await main(["budget", "monthly", "200"], ctx);
    await main(["budget", "show", "--json"], ctx);
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({ budget: null, monthly: { monthlyBudgetUsd: 200, monthUsedUsd: 80, monthPercent: 40, monthRemainingUsd: 120 } });
    expect(existsSync(budgetFile(ctx.env, dir))).toBe(false);
  });

  it("computes against the personal month even with another credit entitlement, warns at 80%, reaches at 100%, raises and switches off", async () => {
    const { ctx, dir, lines, state, later } = credits(8000);
    await main(["budget", "monthly", "200"], ctx);
    await main(["budget", "set", "--usd", "10"], ctx);
    state.used += 799;
    later();
    await main(["note", "add", "first"], ctx);
    expect(lines.filter(l => l.startsWith("Budget:"))).toHaveLength(0);
    state.used++;
    later();
    await main(["note", "add", "second"], ctx);
    await main(["note", "add", "third"], ctx);
    expect(lines.filter(l => l.startsWith("Budget:"))).toHaveLength(1);
    expect(lines.find(l => l.startsWith("Budget:"))).toMatch(/\$8,00.*4%.*\$10,00.*5%/);
    await main(["budget", "show", "--json"], ctx);
    expect(JSON.parse(lines.at(-1)!).state).toMatchObject({ limit: 5, chatPercent: 4, chatUsedUsd: 8, monthlyBudgetUsd: 200, monthPercent: 44, monthUsedUsd: 88, monthRemainingUsd: 112 });
    await main(["session", "status", "--folder", dir, "--json"], ctx);
    expect(JSON.parse(lines.at(-1)!).budget).toMatchObject({ level: "warning", limitUsd: 10, monthlyBudgetUsd: 200, chatUsedUsd: 8 });
    await main(["session", "status", "--folder", dir], ctx);
    expect(lines.at(-1)).toMatch(/\$8\.00.*4%.*\$10\.00.*5%/);
    state.used += 200;
    later();
    await main(["note", "add", "fourth"], ctx);
    const reached = lines.filter(l => l.startsWith("Budget bereikt"));
    expect(reached).toHaveLength(1);
    expect(reached[0]).toMatch(/\$10,00.*5%.*\$20,00.*10%/);
    await main(["budget", "raise", "--json"], ctx);
    expect(JSON.parse(lines.at(-1)!).budget).toMatchObject({ limitUsd: 20, stepUsd: 10, limit: 10, step: 5 });
    await main(["budget", "off", "--json"], ctx);
    expect(JSON.parse(lines.at(-1)!).state).toMatchObject({ off: true });
    state.used += 1500;
    later();
    await main(["note", "add", "last"], ctx);
    expect(lines.filter(l => l.startsWith("Budget bereikt"))).toHaveLength(1);
  });

  it("counts a positive OpenCode session cost with subagents when a dollar reading is unavailable, including the first reading", async () => {
    const { ctx, dir, lines, state } = world();
    size(ctx.env.DPEK_CONFIG_HOME!, dir, { costUsd: 3.25, subagentCostUsd: 0.75 });
    state.status = 503;
    await main(["budget", "monthly", "200"], ctx);
    await main(["budget", "set", "$5"], ctx);
    expect(lines.at(-1)).toMatch(/schatting/);
    await main(["budget", "--json"], ctx);
    const s = JSON.parse(lines.at(-1)!).state;
    expect(s).toMatchObject({ monthlyBudgetUsd: 200, limit: 2.5, chatUsedUsd: 4, chatPercent: 2, measuredBy: "opencode" });
    expect(s.monthPercent).toBeUndefined();
    await main(["note", "add", "near"], ctx);
    expect(lines.find(l => l.startsWith("Budget:"))).toContain("schatting");
  });

  it("does not price requests or claim zero dollars from missing data, but percent commands keep the quota semantics", async () => {
    const { ctx, lines, state, later } = world();
    await main(["budget", "monthly", "200"], ctx);
    await main(["budget", "set", "$10"], ctx);
    expect(lines.at(-1)).toMatch(/niet gemeten.*\$10,00.*5%/);
    state.used = 700;
    later();
    await main(["budget", "--json"], ctx);
    const j = JSON.parse(lines.at(-1)!);
    expect(j.budget.state.level).toBe("unmeasured");
    expect(j.state.chatUsedUsd).toBeUndefined();
    expect(j.state.monthUsedUsd).toBeUndefined();
    await main(["budget", "set", "5"], ctx);
    state.used = 710;
    await main(["budget", "--json"], ctx);
    const pct = JSON.parse(lines.at(-1)!);
    expect(pct.state).toMatchObject({ chatPercent: 1, limit: 5 });
    expect(pct.budget.limitUsd).toBeUndefined();
  });

  it("uses full precision for small limits and keeps dollar steps exact", async () => {
    const { ctx, lines, state, later } = credits(100);
    await main(["budget", "monthly", "200"], ctx);
    await main(["budget", "set", "$0.01"], ctx);
    expect(lines.at(-1)).toContain("0,005%");
    await main(["budget", "raise", "--json"], ctx);
    expect(JSON.parse(lines.at(-1)!).budget).toMatchObject({ limitUsd: 0.02, limit: 0.01 });
    state.used = 102;
    later();
    await main(["note", "add", "small"], ctx);
    expect(lines.filter(l => l.startsWith("Budget bereikt"))).toHaveLength(1);
  });

  it("reaches an exact 29-cent limit and stops an active goal", async () => {
    const { ctx, state, later, lines } = credits(101);
    ctx.env.DPEK_AUTOPILOT = "1";
    await main(["budget", "monthly", "150"], ctx);
    await main(["budget", "set", "$0.29"], ctx);
    state.used += 29;
    later();
    await main(["note", "add", "step"], ctx);
    const line = lines.find(l => l.startsWith("Budget bereikt"));
    expect(line).toMatch(/\$0,29.*Mag ik hier doorgaan/);
  });

  it("changing the personal month updates percentages, not the dollar step or a warning already given", async () => {
    const { ctx, state, later, lines } = credits();
    await main(["budget", "monthly", "200"], ctx);
    await main(["budget", "set", "$10"], ctx);
    state.used += 800;
    later();
    await main(["note", "add", "one"], ctx);
    await main(["budget", "monthly", "250"], ctx);
    await main(["note", "add", "two"], ctx);
    expect(lines.filter(l => l.startsWith("Budget:"))).toHaveLength(1);
    await main(["budget", "show", "--json"], ctx);
    expect(JSON.parse(lines.at(-1)!).state).toMatchObject({ chatPercent: 3.2, chatUsedUsd: 8, monthlyBudgetUsd: 250, limit: 4, limitUsd: 10 });
    await main(["budget", "raise", "--json"], ctx);
    expect(JSON.parse(lines.at(-1)!).budget).toMatchObject({ limitUsd: 20, stepUsd: 10, limit: 8, step: 4 });
  });

  it("keeps the existing dollar limit when monthly is removed, with no silent reset of its first reading", async () => {
    const { ctx, state, later, lines } = credits(100);
    await main(["budget", "monthly", "100"], ctx);
    await main(["budget", "set", "$10"], ctx);
    await main(["budget", "monthly", "off"], ctx);
    state.used = 150;
    later();
    await main(["budget", "--json"], ctx);
    expect(JSON.parse(lines.at(-1)!).state).toMatchObject({ chatUsedUsd: 0.5, limitUsd: 10, monthlyBudgetUsd: 100 });
    expect(await main(["budget", "set", "$5"], ctx)).toBe(1);
  });

  it("shows over-budget months and distinguishes a billing reset from new usage", async () => {
    const { ctx, state, lines } = credits(21000);
    let next = "2026-12-01";
    ctx.fetch = (async () => new Response(JSON.stringify({
      quota_reset_date: next, quota_snapshots: { ai_credits: { entitlement: state.total, credits_used: state.used } },
    }))) as typeof fetch;
    await main(["budget", "monthly", "200"], ctx);
    await main(["budget", "set", "$5"], ctx);
    expect(lines.at(-1)).toMatch(/105%.*\$10,00 te veel/);
    state.used = 21500;
    next = "2027-01-01";
    await main(["budget", "--json"], ctx);
    expect(JSON.parse(lines.at(-1)!).state).toMatchObject({ chatUsedUsd: 0, monthRemainingUsd: -15 });
  });

  it("handles English output, keeps the setting across folders and separates the scope of each chat", async () => {
    const { ctx, lines, dir, calls } = world();
    const other = { ...ctx, cwd: tmp() };
    await main(["budget", "monthly", "200"], ctx);
    await main(["budget", "convert", "5"], other);
    expect(lines.at(-1)).toBe("$5.00 = 2.5% of $200.00");
    expect(calls).toHaveLength(0);
    await main(["budget", "set", "--usd", "10"], other);
    expect(lines.at(-1)).toMatch(/not measured.*limit \$10.00 \(5% of \$200.00\)/);
    expect(existsSync(budgetFile(ctx.env, dir))).toBe(false);
  });

  it("refuses to change settings that are not a JSON object", async () => {
    const { ctx } = world();
    const file = join(ctx.env.DPEK_CONFIG_HOME!, "settings.json");
    for (const content of ['["keep"]', "{ /* keep */ }", "null"]) {
      writeFileSync(file, content);
      expect(await main(["budget", "monthly", "200"], ctx)).toBe(1);
      expect(readFileSync(file, "utf8")).toBe(content);
    }
  });
});

describe("OpenCode budget gate", () => {
  it("checks the root chat before model work, isolates other tabs and fails closed on a missing reading", async () => {
    const { budgetGuard } = await import("../../plugins/opencode2/dpek-session-size.js");
    const dir = tmp(), env = { DPEK_CONFIG_HOME: tmp() };
    const file = join(env.DPEK_CONFIG_HOME, "sessions", "budget-ses_A.json");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ sessionID: "ses_A", limit: 5 }));
    const calls: string[][] = [];
    let level = "warning";
    const parents: Record<string, string> = { ses_B: "ses_A", ses_C: "ses_B" };
    const gate = budgetGuard(dir, { get: async ({ sessionID }: { sessionID: string }) => ({ parentID: parents[sessionID] }) }, env,
      (_exe: string, args: string[], _opts: unknown, done: (error: unknown, text: string) => void) => {
        calls.push(args);
        done(null, JSON.stringify({ budget: { sessionID: "ses_A", limit: 5, state: { level } } }));
      });
    const check = (sessionID: string) => gate({ sessionID });
    await check("ses_D");
    expect(calls).toHaveLength(0);
    await check("ses_C");
    expect(calls[0]).toEqual(["budget", "check", "--session", "ses_A", "--json"]);
    level = "reached";
    await expect(check("ses_A")).rejects.toThrow("5%");
    await expect(check("ses_B")).rejects.toThrow("/dpek-budget");
    level = "unmeasured";
    await expect(check("ses_C")).rejects.toThrow("niet controleren");
    await expect(check("ses_&")).rejects.toThrow("niet controleren");
    writeFileSync(file, JSON.stringify({ sessionID: "ses_A", limit: 5, off: true }));
    await check("ses_C");
    expect(calls).toHaveLength(4);
  });
});

it("retains a matching chat cost when another tab owns the folder and never starts at zero on an outage", async () => {
  const { ctx, dir, state, lines, later } = world();
  const { tracker } = await import("../../plugins/opencode2/dpek-session-size.js");
  const check = async () => {
    expect(await main(["budget", "check", "--session", "ses_own", "--json"], ctx)).toBe(0);
    return JSON.parse(lines.at(-1)!).budget;
  };
  state.status = 503;
  await main(["budget", "monthly", "200"], ctx);
  await main(["budget", "set", "--usd", "10", "--session", "ses_own"], ctx);
  size(ctx.env.DPEK_CONFIG_HOME!, dir, { sessionID: "ses_other", costUsd: 99 });
  expect((await check()).state).toMatchObject({ level: "unmeasured", problem: expect.stringContaining("Copilot") });
  const t = tracker(dir, ctx.env, ctx.now);
  t.onEvent({ type: "session.usage.updated", location: { directory: dir }, data: { sessionID: "ses_own", cost: 1.15 } });
  size(ctx.env.DPEK_CONFIG_HOME!, dir, { sessionID: "ses_other", costUsd: 99 });
  expect((await check()).state).toMatchObject({ level: "ok", chatUsedUsd: 1.15, measuredBy: "opencode" });
  later(16);
  expect((await check()).state.level).toBe("unmeasured");
  state.status = 401;
  expect((await check()).state.problem).toContain("aanmelding");
});

it("reads the live root chat on every budget check even without a usage event or a Git folder", async () => {
  const { budgetGuard } = await import("../../plugins/opencode2/dpek-session-size.js");
  const { ctx, lines } = world();
  const dir = tmp();
  const id = "ses_live";
  const run = async (args: string[], env = ctx.env) => {
    expect(await main(args, { ...ctx, cwd: dir, env })).toBe(0);
    return lines.at(-1)!;
  };
  await run(["budget", "monthly", "200"]);
  await run(["budget", "set", "--usd", "3", "--session", id]);
  const check = ["budget", "check", "--session", id, "--json"];
  expect(JSON.parse(await run(check)).budget.state.problem).toContain("geen AI-credits");
  const retry = (session: string, cost: string) => run(check, { ...ctx.env, DPEK_COST_SESSION: session, DPEK_COST_USD: cost });
  expect(JSON.parse(await retry("ses_other", "2.29")).budget.state.level).toBe("unmeasured");
  expect(JSON.parse(await retry(id, "0")).budget.state.level).toBe("unmeasured");
  expect(JSON.parse(await retry(id, "2.29")).budget.state.chatUsedUsd).toBe(2.29);
  let cost = 2.29;
  const gate = budgetGuard(dir, { get: async ({ sessionID }: { sessionID: string }) =>
    sessionID === id ? { id, cost } : { id: sessionID, parentID: id, cost: 99 } }, ctx.env,
    async (_exe: string, args: string[], opts: { env: NodeJS.ProcessEnv }, done: (err: unknown, out: string) => void) =>
      done(null, await run(args, opts.env)));
  await gate({ sessionID: "ses_child" });
  expect(JSON.parse(lines.at(-1)!).budget.state).toMatchObject({ level: "ok", chatUsedUsd: 2.29, limitUsd: 3, measuredBy: "opencode" });
  cost = 3;
  await expect(gate({ sessionID: id })).rejects.toThrow("$3");
});
