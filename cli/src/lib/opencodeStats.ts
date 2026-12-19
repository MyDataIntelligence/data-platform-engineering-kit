// `dpek insights`: what opencode itself counted for the same period (`opencode stats --days N --json`): sessions, steps,
// tokens, cost and the tools that failed most. One process per report; no opencode (or an older one): nothing, no error.
import { spawnSync } from "./proc.js";

interface Usage {
  name: string;
  calls: number;
  failed: number;
}
export interface OpencodeStats {
  sessions?: number;
  subagents?: number;
  steps?: number;
  tokens?: { input?: number; output?: number; reasoning?: number; cache?: { read?: number } };
  cost?: number;
  tools?: { totals?: { calls?: number; failed?: number }; usage?: Usage[] };
  models?: { model?: { id?: string; variant?: string }; steps?: number; cost?: number }[];
}

type Run = (cmd: string, args: string[], opts: object) => { status: number | null; stdout?: string | Buffer };

const k = (n = 0) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}K` : String(n));

/** opencode's own numbers of the last `days` days, read once; undefined when opencode is not there or says nothing. */
export function readOpencodeStats(env: NodeJS.ProcessEnv, days: number, run: Run = spawnSync as unknown as Run): OpencodeStats | undefined {
  try {
    const args = ["stats", "--days", String(Math.max(1, Math.ceil(days))), "--tools", "--models", "--cost", "--json"];
    const r = run("opencode", args, { env, encoding: "utf8", timeout: 20_000, windowsHide: true, shell: process.platform === "win32" });
    if (r.status !== 0 || !r.stdout) return undefined;
    const s = JSON.parse(String(r.stdout)) as OpencodeStats;
    return typeof s === "object" && s && (s.sessions ?? 0) > 0 ? s : undefined;
  } catch {
    return undefined;
  }
}

/** The lines for the report: one on use and cost, one on the tools that failed, one on the models. */
export function statsLines(s: OpencodeStats, nl: boolean): string[] {
  const t = s.tokens ?? {};
  const cost = typeof s.cost === "number" && s.cost > 0 ? `, ${nl ? "kosten" : "cost"} $${s.cost.toFixed(2)}` : "";
  const cache = t.cache?.read ? ` (${k(t.cache.read)} ${nl ? "uit de cache" : "from cache"})` : "";
  const lines = [`opencode: ${s.sessions ?? 0} ${nl ? "sessies" : "sessions"}${s.subagents ? ` (+${s.subagents} subagents)` : ""}, ${s.steps ?? 0} ${nl ? "stappen" : "steps"}, tokens ${k(t.input)} in / ${k(t.output)} out${cache}${cost}`];
  const failing = (s.tools?.usage ?? []).filter((u) => u.failed > 0).sort((a, b) => b.failed - a.failed).slice(0, 3);
  if (failing.length) lines.push(`${nl ? "tools die het vaakst faalden" : "tools that failed most"}: ${failing.map((u) => `${u.name} ${u.failed}/${u.calls}`).join(", ")}`);
  const models = (s.models ?? []).filter((m) => (m.steps ?? 0) > 0).sort((a, b) => (b.steps ?? 0) - (a.steps ?? 0)).slice(0, 3);
  const variant = (m: { model?: { variant?: string } }) => (m.model?.variant && m.model.variant !== "default" ? `#${m.model.variant}` : "");
  if (models.length) lines.push(`${nl ? "modellen" : "models"}: ${models.map((m) => `${m.model?.id ?? "?"}${variant(m)} (${m.steps} ${nl ? "stappen" : "steps"}${m.cost ? `, $${m.cost.toFixed(2)}` : ""})`).join(", ")}`);
  return lines;
}
