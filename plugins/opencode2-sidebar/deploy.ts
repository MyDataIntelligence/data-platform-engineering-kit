// Display projections only. The CLI owns snapshots, compatibility, remote identity and the worker.
import { cut, firstJson, isAdoUrl, type Tone } from "./view.ts"
import { plain } from "./panel.ts"

export type DeployStep = {
  index: number; name: string; status: string; level: string; file: string
  script?: string; fingerprint?: string; reason?: string; started?: string; finished?: string; diagnostic?: { line: number; message: string }
}
const kinds = ["ci", "cd", "pipeline", "template"] as const
type PipelineKind = typeof kinds[number]
export interface PipelineRef {
  alias: string; name: string; ref: string; selected: string; source: string
  commit?: string; actual?: string; actualCommit?: string
}
interface Source {
  scopeStatus?: "estimate" | "verified"; scopeFingerprint?: string; removals?: string[]
  repo: string; branch: string; workspace?: string; workspaceId?: string; snapshot?: string
  baseline?: string; dependencies?: Record<string, string>; changes?: string[]
  yaml?: string; route?: string[]; pipeline?: { name: string; definition: number; yaml?: string }
  kind?: PipelineKind; targetBranch?: string; remaining?: string[]
  refs?: PipelineRef[]; refFingerprint?: string
}
export interface PipelineCatalog {
  files: string[]; pipelines: { yaml: string; name: string; definition: number }[]; issue?: string
  kinds?: Record<string, PipelineKind>
}
export interface DeployRun extends Source {
  id: string; mode: "local" | "online" | "validate"; state: string; source: "worktree" | "commit"
  steps: DeployStep[]; started: string; finished?: string; error?: string; current?: number
  buildId?: number; url?: string; pushed?: boolean; partial?: boolean; lines?: string[]; issues?: string[]; notes?: string[]
}
export interface DeployStatus extends Source {
  supported: boolean; issue?: string; run?: DeployRun; updated?: string; message?: string
}
export interface DeployPlan extends Source {
  supported: boolean; issues: string[]; notes: string[]; steps: DeployStep[]
  reviewRequired?: boolean; fingerprint?: string; overrides?: Record<string, string>
}
export interface DeployView {
  target?: DeployStatus
  previous?: DeployRun
  log?: { id: string; lines: string[]; step?: number }
  plan?: DeployPlan
  review?: "saved" | "declined"
  alternate?: string
  checking?: boolean
  compatibility?: string
  pending?: string
  cancelling?: { id: string; message: string }
  error?: string
  stale?: boolean
}

const active = ["queued", "checking", "running", "waiting"]
const completed = ["succeeded", "failed", "cancelled", "partial", "interrupted", "unknown", "stopped"]
export const live = (r?: DeployRun) => !!r && !r.finished && active.includes(r.state)
export const shownRun = (v: DeployView) => v.previous ?? v.target?.run
export const firstFailure = (r: DeployRun) => r.steps.find(s => s.status === "failed") ?? r.steps.find(s => s.status === "blocked")
export const mode = (r: DeployRun) => r.kind === "ci" ? (r.mode === "online" ? "CI online" : "CI lokaal") :
  r.mode === "online" ? "Online" : r.mode === "validate" ? "Validatie" : "Lokaal"
export const source = (r: DeployRun) => r.source === "worktree" ? "Werkmap op schijf" : r.pushed ? "Gepushte commit" : "Commit"
export const shortSha = (s?: string) => safeSha(s) ? s.slice(0, 10) : "onbekend"
const states = new Map(Object.entries({
  queued: "wachtrij", checking: "controle", running: "bezig", waiting: "wacht", succeeded: "geslaagd", failed: "mislukt",
  partial: "deels uitgevoerd", cancelled: "geannuleerd", interrupted: "onderbroken", stopped: "volgen gestopt", unknown: "onbekend",
  pending: "gepland", skipped: "overgeslagen", blocked: "geblokkeerd",
}))
export const stateLabel = (state: string) => states.get(state) ?? "onbekend"
export const stateTone = (state: string): Tone =>
  state === "succeeded" ? "success" : state === "pending" || state === "skipped" ? "muted" :
  state === "failed" || state === "blocked" ? "error" : state === "running" ? "info" : "warning"

export function deployButton(v: DeployView): { label: string; tone: Tone } {
  const r = v.target?.run
  const label = r?.kind === "ci" ? mode(r) : r?.mode === "online" ? "Online" : r?.mode === "validate" ? "Test" : "Deploy"
  if (v.stale || v.error || (v.target?.issue && (!r || v.target.supported))) return { label: label + " !", tone: "warning" }
  if (r && live(r)) {
    const n = r.current && r.current > 0 && r.current <= r.steps.length ? r.current : undefined
    return { label: label + " " + (n ? `${n}/${r.steps.length}` : stateLabel(r.state)), tone: "info" }
  }
  if (v.checking || (v.pending && !r)) return { label: "Controle…", tone: "info" }
  if (r?.partial) return { label: label + " deels", tone: "warning" }
  if (r?.kind === "ci" && r.mode !== "online" && r.state === "succeeded" && r.remaining?.length) {
    return { label: "CI " + r.remaining.length + " open", tone: "warning" }
  }
  if (v.compatibility && (!r || r.state === "succeeded")) return { label: label + " !", tone: "warning" }
  if (!r) return { label, tone: "info" }
  return { label: label + " " + (r.state === "succeeded" ? "✓" : stateLabel(r.state)), tone: stateTone(r.state) }
}

export function devOpsLink(r?: DeployRun) {
  if (typeof r?.url !== "string" || !isAdoUrl(r.url) || !Number.isSafeInteger(r.buildId) || r.buildId! < 1) return
  try {
    const url = new URL(r.url)
    if (!url.pathname.endsWith("/_build/results") || url.searchParams.getAll("buildId").length !== 1 || url.searchParams.get("buildId") !== String(r.buildId)) return
    return url.origin + url.pathname + "?buildId=" + r.buildId
  } catch {
    return
  }
}

/** Shortcuts used only on the Deploy page. Stop following and cancelling in Azure are different actions. */
export function deployActions(v: DeployView) {
  const choices: { key: string; label: string }[] = []
  const add = (key: string, label: string) => choices.push({ key, label })
  const r = shownRun(v)
  const enabled = !v.previous && !live(r)
  const canChoose = v.target?.supported || v.target?.branch.startsWith("feature/")
  if (v.plan || v.previous || v.log) add("t", "Terug")
  if (v.stale) {
    add("r", "Ververs")
    return choices
  }
  // An alternate preview never turns the normal local publish button into an arbitrary YAML runner.
  if (v.plan && v.alternate) {
    if (enabled && canChoose && v.review === "saved" && safeYaml(v.plan.yaml)) add("2", "Valideer deze YAML")
    if (enabled && canChoose) add("y", "Andere pipeline kiezen")
    return choices
  }
  if (!v.previous) {
    if (v.target?.supported) add("1", "Preview")
    if (enabled && v.target?.supported) {
      add("2", "Valideer")
      add("3", "Lokaal")
      add("4", "Online")
    }
    if (enabled && canChoose) add("y", "Andere pipeline kiezen")
    if (enabled && v.target?.repo && !v.log) {
      add("q", "Pipelineadvies")
      add("=", "Pipelinebranches")
    }
    add("5", "Diagnose")
  }
  add("6", "Historie")
  if (r) {
    add("7", "Logs")
    const failed = !live(r) && firstFailure(r)
    if (failed) add("e", "Foutlog stap " + failed.index)
    if (devOpsLink(r)) add("p", "DevOps")
    if (live(r)) {
      if (v.cancelling?.id === r.id) return choices
      add("9", r.mode === "online" ? "Stop volgen" : "Annuleren")
      if (r.mode === "online" && r.buildId) add("c", "Annuleer in DevOps")
    } else if (r.state !== "succeeded") {
      if (r.mode !== "online" && !live(v.target?.run)) {
        add("8", "Opnieuw")
        if (r.mode === "local" && r.pushed && r.source === "commit") add("o", "Zelfde commit online")
      } else if (r.mode === "online" && !live(v.target?.run) && ["interrupted", "stopped", "unknown"].includes(r.state)) {
        add("8", "Volgen hervatten")
      }
      add("a", "AI-concept")
    }
  }
  return choices
}

// Do not forward arbitrary values through dpek.cmd or a chat command. Recheck the CLI's reply before any write.
export const safeWorkspace = (s?: string): s is string => typeof s === "string" && /^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,255}$/u.test(s) && s === s.trim()
export const safeId = (s: string) => typeof s === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(s)
export const safeSha = (s?: string): s is string => typeof s === "string" && /^(?:[\da-f]{40}|[\da-f]{64})$/i.test(s)
export const safeBranch = (value: string): boolean => /^[\p{L}\d_][\p{L}\d_./-]*$/u.test(value) && !safeSha(value) &&
  !/^(?:refs\/|HEAD$)|\.\.|\/\/|\/\.|\.lock(?:\/|$)|[./]$/i.test(value)
export const safeYaml = (path: unknown): path is string => typeof path === "string" && path.length <= 1024 &&
  !path.startsWith("-") && /\.ya?ml$/i.test(path) && path.split("/").every(part =>
    /^[\p{L}\p{N}_. -]{1,255}$/u.test(part) && part.toLowerCase() !== ".git" && !part.endsWith(".") && part === part.trim())
const strings = (v: unknown) => Array.isArray(v) && v.every(x => typeof x === "string")
const optionalText = (v: unknown) => v === undefined || typeof v === "string"
export const validRef = (r: PipelineRef) => !!r && [r.alias, r.name, r.ref, r.selected, r.source].every(v => typeof v === "string") &&
  [r.commit, r.actual, r.actualCommit].every(optionalText)
export const safeFingerprint = (s?: string): s is string => typeof s === "string" && /^[a-f0-9]{64}$/.test(s)
const steps = (v: unknown) => Array.isArray(v) && v.every(x => typeof x?.name === "string" && typeof x.status === "string" &&
  Number.isSafeInteger(x.index) && x.index > 0 && typeof x.level === "string" && typeof x.file === "string")
const scope = (s: Source) => typeof s?.repo === "string" && typeof s.branch === "string" &&
  (s.removals === undefined || strings(s.removals)) &&
  (s.scopeStatus === "verified" ? strings(s.removals) && strings(s.changes) && safeFingerprint(s.scopeFingerprint)
    : (s.scopeStatus === undefined || s.scopeStatus === "estimate") && s.scopeFingerprint === undefined) &&
  (s.refs === undefined || (Array.isArray(s.refs) && s.refs.every(validRef))) &&
  (s.refFingerprint === undefined || safeFingerprint(s.refFingerprint)) &&
  [s.workspace, s.workspaceId, s.snapshot, s.yaml, s.pipeline?.yaml, s.targetBranch].every(optionalText) &&
  (s.kind === undefined || kinds.includes(s.kind)) && (s.remaining === undefined || strings(s.remaining)) &&
  (s.dependencies === undefined || (s.dependencies !== null && typeof s.dependencies === "object" && !Array.isArray(s.dependencies) && strings(Object.values(s.dependencies)))) &&
  (s.changes === undefined || strings(s.changes)) && (s.route === undefined || strings(s.route)) && (s.pipeline === undefined ||
    (typeof s.pipeline?.name === "string" && Number.isSafeInteger(s.pipeline.definition) && s.pipeline.definition > 0))
export const validRun = (r: DeployRun) => scope(r) && safeId(r.id) && ["local", "online", "validate"].includes(r.mode) &&
  ["worktree", "commit"].includes(r.source) && (live(r) || completed.includes(r.state)) && steps(r.steps) &&
  typeof r.started === "string" && optionalText(r.finished) &&
  (r.buildId === undefined || (Number.isSafeInteger(r.buildId) && r.buildId > 0)) &&
  (r.current === undefined || (Number.isSafeInteger(r.current) && r.current > 0 && r.current <= r.steps.length)) &&
  (r.lines === undefined || strings(r.lines)) && (r.issues === undefined || strings(r.issues)) && (r.notes === undefined || strings(r.notes))
export const validStatus = (s?: DeployStatus): s is DeployStatus =>
  !!s && scope(s) && typeof s.supported === "boolean" && (s.run === undefined ||
    (validRun(s.run) && s.run.branch === s.branch && s.run.repo === s.repo && s.run.workspace === s.workspace &&
      (s.snapshot === undefined || s.run.snapshot === s.snapshot)))
export const validPlan = (p: DeployPlan) => scope(p) && typeof p.supported === "boolean" && strings(p.issues) && strings(p.notes) && steps(p.steps) &&
  (p.overrides === undefined || (p.overrides !== null && typeof p.overrides === "object" && !Array.isArray(p.overrides) && strings(Object.values(p.overrides))))

export const unavailable = "Geen bruikbaar antwoord van DPEK. Controleer je CLI-versie met dpek --version en herstart OpenCode na de update."
export const changed = "De branch, werkmap of run is gewijzigd. Ververs en kies opnieuw."
/** The CLI masks its logs and builds the investigation draft. Remove terminal controls and obvious credentials defensively. */
export const display = (s: unknown) => typeof s === "string" ? plain(s.replace(/\x1b\[[\d;]*[a-z]/gi, ""))
  .replace(/\b(https?|ssh):\/\/[^/\s@]+@/gi, "$1://")
  .replace(/\bBearer\s+[^\s]+/gi, "Bearer ***")
  .replace(/\b[\w-]*(?:password|secret|token|sig|pat|api[-_]?key|authorization|access[-_]?key|connectionstring)["']?\s*[:=]\s*.+/gi, "***")
  .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, "***") : ""

/** Some CLI versions also include the resolved path in notes. Show it once, in execution order. */
export function pipelineInfo(item?: DeployPlan | DeployRun) {
  const route = [...new Set(item?.route?.map(display).filter(Boolean))]
  const p = item?.pipeline
  const file = display(item?.yaml || p?.yaml)
  if (file && !route.some(line => line.includes(file))) route.unshift(file)
  const name = p ? display(p.name) + " · definitie " + p.definition : ""
  const unique = [...new Set(item?.notes?.map(display).filter(line => line && !route.includes(line) && line !== name))]
  const risk = /\b(delet\w*|remov\w*|side effects?|warning|risk|refus\w*|verwijder\w*|waarschuwing)\b/i
  const warnings = unique.filter(line => risk.test(line))
  const notes = unique.filter(line => !risk.test(line))
  const alternate = file && file !== "cicd/cd_pipeline.yaml" ? file : undefined
  const kind = item?.kind === "ci" ? "CI" : item?.kind === "cd" ? "CD" : item?.kind === "template" ? "Template" : ""
  const remaining = item && "mode" in item && item.mode === "online" ? [] : item?.remaining?.map(display).filter(Boolean) ?? []
  const summary = remaining.join(" · ")
  // The CLI appends a reason to each task. Keep task names together and include every reason in the details.
  const remainingSummary = summary.length <= 64 ? summary : cut(remaining.map(line => line.split(" · ")[0]).join(" · "), 64)
  const baselineLabel = item?.kind === "ci" ? "Vergelijkingsbasis" : "Laatste geslaagde snapshot"
  const refs = (item?.refs ?? []).map(refDetails)
  return { route, name, notes, warnings, alternate, kind, remaining, remainingSummary, baselineLabel, refs, targetBranch: display(item?.targetBranch) }
}

/** A published run can resolve a different revision. Keep both the selection and Azure's observation. */
export function refDetails(r: PipelineRef) {
  const selected = display(r.selected) || "onbekend"
  const alias = display(r.alias)
  const actual = display(r.actual)
  const temporary = alias !== "self" && r.source === "Temporary selection"
  const summary = alias + " · " + selected + (temporary ? " · eenmalig" : "") +
    (actual && actual !== selected && actual !== "refs/heads/" + selected ? " → Azure " + actual : "")
  const lines = [
    alias + " · " + display(r.name),
    r.alias !== "self" && r.ref ? "YAML · " + display(r.ref) : "",
    display(r.source) + " · " + selected + (r.commit ? " @" + display(r.commit) : ""),
    actual || r.actualCommit ? "Azure · " + (actual || "onbekend") + (r.actualCommit ? " @" + display(r.actualCommit) : "") : "",
  ].filter(Boolean)
  return { summary, lines, temporary }
}

/** The CLI classifies the repository's files. Keep paths intact for selection and CLI arguments. */
export function pipelineChoices(catalog: PipelineCatalog) {
  return [...new Set(catalog.files.filter(safeYaml))].map(value => {
    const raw = catalog.kinds?.[value]
    const kind = raw && kinds.includes(raw) ? raw : "pipeline"
    const prefix = kind === "template" ? "Template · bekijken · " : kind === "pipeline" ? "" : kind.toUpperCase() + " · "
    return { value, kind, title: prefix + value }
  }).sort((a, b) => kinds.indexOf(a.kind) - kinds.indexOf(b.kind))
}

export type Cli = (dir: string, args: string[]) => Promise<string | undefined>
export async function deployRead<T>(cli: Cli, dir: string, args: string[]): Promise<T> {
  return cliRead<T>(cli, dir, ["deploy", ...args])
}
export async function cliRead<T>(cli: Cli, dir: string, args: string[]): Promise<T> {
  const out = await cli(dir, [...args, "--json"])
  const data = out && firstJson<T & { error?: string | { message?: string } }>(out)
  if (!data) throw new Error(unavailable)
  if (data.error) throw new Error(cut(display(typeof data.error === "string" ? data.error : data.error.message), 700) || unavailable)
  return data
}
