// The same facts feed the sidebar and composer. No chat text, model request or extra provider call.
import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { blocker, buildsToList, checksLine, cut, goalCount, heading, jobLine, liveJobs, nextStep, type AgentLine, type Sidebar, type Tone } from "./view.ts"

type Tasks = Awaited<ReturnType<typeof savedTasks>>
export function overview(s: Sidebar | undefined, agent: AgentLine, tasks?: Tasks) {
  const issue = blocker(s, agent)
  const builds = buildsToList(s?.checks)
  const build = s?.pr && (!s.checks?.status || s.checks.status === "active")
    ? builds.find(b => b.status === "running") ?? builds.find(b => b.status === "queued")
    : undefined
  const working = liveJobs(s).find(j => j.state === "running")
  const pipeline = build && `Pipeline${build.buildId ? ` ${build.buildId}` : ""} ${build.status === "queued" ? "in de wachtrij" : "draait"}`
  const primary: AgentLine = issue ?? (pipeline ? { mark: "●", text: pipeline, tone: "warning" } : working ? jobLine(working) : agent)
  const criteria = s?.goal?.criteria ?? []
  // Keep failed and unfinished work visible even when the first few criteria all passed.
  const selected = [...criteria.filter(c => c.result === "fail"), ...criteria.filter(c => c.result !== "fail" && c.result !== "pass"), ...criteria.filter(c => c.result === "pass")].slice(0, 3)
  const shown = criteria.filter(c => selected.includes(c))
  const todo = !criteria.length && tasks ? tasks : undefined
  const count = goalCount(s) || (todo ? `${todo.done}/${todo.total}` : "")
  const action = nextStep(s, issue)
  const next = build && action === "Volg pipeline" ? build.status === "queued" && s?.checks?.draft ? "Bekijk draft-PR" : "Controleer de build" : action
  const prStatus = s?.checks?.status === "completed" ? "Gemerged" : s?.checks?.status === "abandoned" ? "Afgebroken" : s?.checks?.draft ? "Draft" : ""
  const checks = s?.checks?.status && s.checks.status !== "active" ? undefined : checksLine(s?.checks)
  const badge = [prStatus, build && !issue && checks === "1●" ? "" : checks].filter(Boolean).join(" · ")
  const title = heading(s).replace(/^DPEK(?: #\d+)?(?: · )?/, "")
  return {
    title, issue, primary, build: !issue ? build : undefined, count, next, badge, todo,
    progress: criteria.length ? meter(criteria.filter(c => c.result === "pass").length, criteria.length) : todo ? meter(todo.done, todo.total) : undefined,
    shown, hidden: criteria.length - shown.length,
    job: !issue && !build ? working : undefined,
  }
}

/** Leave a visible gap until a target is actually reached. */
export function meter(n: number, total: number) {
  const width = 36
  const used = n >= total ? width : Math.min(width - 1, Math.max(0, Math.round(width * (n / total))))
  return { filled: "━".repeat(used), rest: "━".repeat(width - used) }
}

/** Reserve room for the actions before cutting text. The composer can be narrower than the terminal. */
export function composerParts(info: ReturnType<typeof overview>, columns: number) {
  const compact = columns < 72
  const menu = compact ? "[DPEK]" : "[Overzicht]"
  const fresh = columns < 50 ? "[+]" : "[+ Nieuw]"
  const available = Math.max(1, columns - menu.length - fresh.length - 4) // mark, space and two gaps
  const extra = info.count ? ` · ${info.count}${compact ? "" : info.todo ? " taken" : " criteria"}` : ""
  const run = info.build?.buildId
  const shortened = run && info.primary.text.length > available ? `Run ${run}` : info.primary.text
  const status = cut(shortened, available)
  return { status, extra: status.length + extra.length <= available ? extra : "", menu, fresh }
}

export interface ChatBudget {
  line: string
  limit?: number
  limitUsd?: number
  share?: string
  progress?: ReturnType<typeof meter>
  tone: Tone
  at?: string
  source?: string
}
interface StoredBudget {
  sessionID?: string
  off?: boolean
  limit?: number
  limitUsd?: number
  state?: { level?: string; chatUsedUsd?: number; chatPercent?: number; measuredBy?: string; at?: string }
}

const decimal = (n: number, min = 0) => n.toLocaleString("nl-NL", { minimumFractionDigits: min, maximumFractionDigits: min || 4, useGrouping: false })
export const amount = (n: number, usd: boolean) => usd
  ? n > 0 && n < 0.01 ? "<$0,01" : "$" + decimal(n, Number.isInteger(n) ? 0 : 2)
  : n > 0 && n < 0.0001 ? "<0,0001%" : decimal(n) + "%"

export function budgetSummary(b: StoredBudget | undefined, sessionID: string): ChatBudget | undefined {
  if (!sessionID || !b || b.sessionID !== sessionID || b.off || b.state?.level === "off") return
  const usd = b.limitUsd !== undefined
  const limit = usd ? b.limitUsd : b.limit
  if (typeof limit !== "number" || !Number.isFinite(limit) || limit <= 0) return
  const value = usd ? b.state?.chatUsedUsd : b.state?.chatPercent
  const setting = usd ? { limitUsd: limit } : { limit }
  const cap = amount(limit, usd)
  if (b.state?.level === "unmeasured" || typeof value !== "number" || !Number.isFinite(value) || value < 0 || !Number.isFinite(value / limit * 100))
    return { ...setting, line: `Niet gemeten · limiet ${cap}`, tone: "muted" }
  const ratio = value / limit * 100
  const estimated = b.state?.measuredBy === "opencode"
  // Truncate only the fractional tenth so the bar never says 100% before the limit.
  const share = Math.floor(ratio * 10 + 1e-9) / 10
  return {
    ...setting,
    line: `${estimated ? "≈ " : ""}${amount(value, usd)} van ${cap}`,
    share: `${ratio > 0 && ratio < 1 ? "<1" : decimal(share)}%`,
    progress: meter(value, limit),
    tone: ratio >= 100 ? "error" : ratio >= 80 ? "warning" : "info",
    at: b.state?.at, source: estimated ? "Schatting OpenCode" : b.state?.measuredBy === "endpoint" ? "Copilot-account" : undefined,
  }
}

export const validSession = (id: string) => typeof id === "string" && /^[\w-][\w.-]{0,79}$/.test(id) && id !== "manual"

// Installed separately from the server plugin. Keep the same file names as cli/src/lib/budget.ts.
export async function savedBudget(home: string, directory: string, sessionID: string) {
  if (!validSession(sessionID)) return
  let path = resolve(directory).replace(/\\/g, "/").replace(/\/+$/, "")
  if (process.platform === "win32" || /^[a-z]:\//i.test(path)) path = path.toLowerCase()
  const key = createHash("sha1").update(path).digest("hex").slice(0, 16)
  for (const file of [`budget-${sessionID}.json`, `${key}.budget.json`]) {
    try {
      const raw = await readFile(join(home, "sessions", file), "utf8")
      return budgetSummary(JSON.parse(raw.replace(/^\uFEFF/, "")), sessionID)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return
    }
  }
}

/** Only this chat's aggregate counts. Never read or display the original requests or follow the pointer to another file. */
export async function savedTasks(home: string, sessionID: string) {
  if (!/^[\w.-]{1,80}$/.test(sessionID)) return
  try {
    const raw = await readFile(join(home, "sessions", `todo-${sessionID}.json`), "utf8")
    const t = JSON.parse(raw.replace(/^\uFEFF/, ""))
    if (t?.sessionID !== sessionID || t.key !== `chat-${sessionID}` || t.schema !== 1) return
    const { total, done, waiting, open } = t
    if (![total, done, waiting, open].every(n => Number.isSafeInteger(n) && n >= 0) || total < 1 || total !== done + waiting + open) return
    return { total: Number(total), done: Number(done), waiting: Number(waiting), open: Number(open) }
  } catch {
    return undefined
  }
}

/** Only on an explicit click. The pointer already lists open items, so it never needs to redirect a read. */
export async function taskDetails(home: string, sessionID: string) {
  if (!validSession(sessionID)) return []
  try {
    const raw = await readFile(join(home, "sessions", `todo-${sessionID}.json`), "utf8")
    const t = JSON.parse(raw.replace(/^\uFEFF/, ""))
    if (t?.sessionID !== sessionID || t.key !== `chat-${sessionID}` || t.schema !== 1 || !Array.isArray(t.lines)) return []
    return (t.lines as unknown[]).filter((l): l is string => typeof l === "string").slice(0, 12).map(l => cut(l, 140))
  } catch {
    return []
  }
}

/** Map a tool to a fixed label, never to its arguments (which can include commands or secrets). */
export function activity(tool: string | undefined) {
  switch (tool) {
    case "edit": case "write": case "apply_patch": return "Bestanden aanpassen"
    case "read": case "glob": case "grep": case "search": return "Project onderzoeken"
    case "shell": case "bash": return "Opdracht uitvoeren"
    case "task": case "agent": return "Werk verdelen"
    case "webfetch": case "websearch": return "Bronnen raadplegen"
  }
}
