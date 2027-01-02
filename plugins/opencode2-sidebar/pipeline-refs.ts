import type { Plugin } from "@opencode/plugin/tui"
import { changed, cliRead, deployRead, display, pipelineChoices, refDetails, safeBranch, safeFingerprint, safeSha, safeYaml, unavailable, validPlan, validRef, validStatus, type Cli, type DeployPlan, type DeployStatus, type PipelineCatalog, type PipelineRef } from "./deploy.ts"
import { reviewCode, type InspectCode } from "./deploy-review.ts"
import { validSession } from "./summary.ts"

interface Host {
  ui: Plugin.Context["ui"]
  cli: Cli
  inspectCode?: InspectCode
  current: (dir: string, id: string) => boolean
  branch: () => string | undefined
  saved: (id: string) => void
  validated: (id: string) => void
}
interface Ref extends PipelineRef {
  editable: boolean; branches: string[]; line: number; issue?: string
}
interface Report {
  file: string; branch: string; refs: Ref[]; written: boolean; previewed?: boolean; fingerprint: string
  changes: { alias: string; line: number; from: string; to: string }[]; notes: string[]; issues: string[]
}
type Catalog = { files: { file: string; kind: NonNullable<PipelineCatalog["kinds"]>[string] }[] }
type Pending = Map<string, string>
const topic = "Pipelinebranches"
const text = (value: unknown) => display(value).replace(/\s+/g, " ")
const list = (v: unknown) => Array.isArray(v) && v.every(x => typeof x === "string")
const self = (ref: Ref) => ref.alias.toLowerCase() === "self"
const editable = (ref: Ref) => !self(ref) && ref.editable
const brief = (ref: Ref) => [refDetails(ref).lines.join("\n"), ref.issue && text(ref.issue),
  self(ref) ? "Je actieve branch. Alleen een Azure-preview kan hier een andere bronbranch gebruiken." : !ref.editable ? "Alleen lezen." : ""].filter(Boolean).join("\n")
const short = (value: string) => value.replace(/^refs\/heads\//, "")
const flags = (pending: Pending, flag: string) => [...pending].flatMap(([alias, branch]) => [flag, alias + "=" + branch])
const mode = (online: boolean) => online ? "Azure DevOps" : "Lokale cache"
const validReport = (r: Report) => typeof r.branch === "string" && Array.isArray(r.refs) && r.refs.some(ref => ref?.alias === "self") &&
  r.refs.every(ref => validRef(ref) && /^[\w.-]+$/.test(ref.alias) && !ref.alias.startsWith("-") &&
    typeof ref.editable === "boolean" && Number.isSafeInteger(ref.line) && list(ref.branches)) &&
  new Set(r.refs.map(ref => ref.alias.toLowerCase())).size === r.refs.length && Array.isArray(r.changes) &&
  list(r.notes) && list(r.issues) && safeFingerprint(r.fingerprint) && typeof r.written === "boolean"

async function chooseFile({ ui, cli }: Host, dir: string, here: () => boolean) {
  // The local analysis lists YAMLs even outside feature branches, without looking up hosted definitions.
  const report = await cliRead<Catalog>(cli, dir, ["pipeline", "advise", "--all"])
  if (!here()) return
  if (!Array.isArray(report.files)) throw new Error(unavailable)
  const files = report.files.filter(row => safeYaml(row?.file))
  const choices = pipelineChoices({ files: files.map(row => row.file), kinds: Object.fromEntries(files.map(row => [row.file, row.kind])), pipelines: [] })
  const pick = await ui.dialog.select<string>({
    title: topic, placeholder: "Kies een lokale YAML in deze repo",
    options: [...choices, { title: "Zelf een YAML-pad invoeren", value: "manual" }],
  })
  if (!here() || !pick) return
  if (pick !== "manual") return choices.find(item => item.value === pick)?.value
  const path = (await ui.dialog.prompt({ title: "YAML-pad vanaf de repo-root", placeholder: "cicd/ci_pipeline.yaml" }))?.trim()
  if (path && !safeYaml(path)) throw new Error("Kies een relatief YAML-pad binnen de repo.")
  return path
}

/** A suggestion must also exist in this repo's branch list. Choosing it never changes the checkout. */
async function chooseBranch(ui: Host["ui"], ref: Ref, current: string, pending: Pending, here: () => boolean) {
  const source = self(ref)
  const names = [...new Set(ref.branches.filter(safeBranch))]
  const match = names.includes(current)
  const chosen = pending.get(ref.alias)
  const category = source ? "self" : ref.selected === current ? "al in YAML" : chosen === current ? "al gekozen" : "voorgesteld"
  const options = []
  if (match) options.push({ title: current, value: "branch:" + current, category: "Huidige branch · " + category })
  if (!match || (!source && ref.selected !== current)) options.push({
    title: source ? "Terug · self behouden" : "YAML behouden · " + text(ref.selected), value: "keep",
    category: match ? "Andere keuze" : "Niet in lijst · " + text(current),
  })
  for (const name of names) {
    if (name === current || (!source && name === ref.selected)) continue
    options.push({ title: name, value: "branch:" + name, category: "Andere branches", footer: chosen === name ? "gekozen" : "" })
  }
  options.push({ title: "Branchnaam invoeren", value: "type", category: "Meer" },
    { title: "Ref, herkomst en commit bekijken", value: "info", category: "Meer" })
  const value = await ui.dialog.select<string>({
    title: source ? "Azure-preview · bronbranch (self)" : text(ref.alias) + " · " + text(ref.name),
    placeholder: source ? "Gepushte YAML · geen checkout of run" : "YAML · " + text(ref.ref),
    current: match ? "branch:" + current : undefined, options,
  })
  if (!here() || !value) return
  if (value === "info") {
    await ui.dialog.alert({ title: text(ref.alias), message: brief(ref) })
    return
  }
  if (value === "keep") {
    if (!source) pending.delete(ref.alias)
    return
  }
  const branch = value === "type" ? (await ui.dialog.prompt({ title: "Branch voor " + text(ref.alias), placeholder: "feature/voorbeeld" }))?.trim()
    : names.find(name => value === "branch:" + name)
  if (!here() || !branch) return
  const name = short(branch)
  if (!safeBranch(name)) throw new Error("Vul een branchnaam in, bijvoorbeeld feature/voorbeeld.")
  if (source) return name
  if (name === ref.selected) pending.delete(ref.alias)
  else pending.set(ref.alias, name)
}

function actions(report: Report, pending: Pending, online: boolean) {
  const options = report.refs.map(ref => ({
    title: ref.alias + " · " + (text(ref.selected) || "onbekend") + (pending.has(ref.alias) ? " → " + pending.get(ref.alias) : ""),
    value: "ref:" + ref.alias, footer: self(ref) ? "actief" : !editable(ref) ? "alleen lezen" : (ref.issue ? "! " : "") + "regel " + ref.line,
  }))
  const add = (title: string, value: string) => options.push({ title, value, footer: "" })
  if (pending.size) {
    options.unshift({ title: "Eenmalig lokaal valideren", value: "test", footer: "tijdelijk" },
      { title: "YAML-wijziging bekijken", value: "review", footer: "voorstel" })
    add("Keuzes wissen", "clear")
  }
  add(online ? "Terug naar lokale cache" : "Branches ophalen uit Azure", online ? "cache" : "refresh")
  add("Azure-preview zonder run", "server")
  add("Bronnen, commits en meldingen", "details")
  return options
}

/** Every changed scalar must match the selected alias, original value and exact replacement. */
function review(initial: Report, proposal: Report, pending: Pending) {
  if (proposal.issues.length) throw new Error(text(proposal.issues[0]))
  if (proposal.changes.length !== pending.size || proposal.written) throw new Error(changed)
  return [...pending].map(([alias, branch]) => {
    const ref = initial.refs.find(r => r.alias === alias && editable(r))
    const resolved = proposal.refs.find(r => r.alias === alias && editable(r))
    const c = proposal.changes.find(row => row?.alias === alias)
    if (!ref || resolved?.name !== ref.name || resolved.selected !== branch || !safeSha(resolved.commit)) throw new Error(changed)
    if (!c || c.line !== ref.line || c.from !== ref.ref || typeof c.to !== "string" || short(c.to) !== branch) throw new Error(changed)
    return alias + " · regel " + c.line + " · " + text(ref.name) + "\n" + text(c.from) + " → " + text(c.to) + "\n" + resolved.commit
  }).join("\n")
}

/** An override belongs only to validation. Never pass it to apply, push, retry or a hosted run. */
async function validate(host: Host, dir: string, id: string, initial: Report, pending: Pending, online: boolean, here: () => boolean) {
  const args = ["--yaml", initial.file, ...flags(pending, "--repo-ref"), ...(online ? [] : ["--no-fetch"])]
  const plan = await deployRead<DeployPlan>(host.cli, dir, ["--dry-run", ...args])
  if (!here()) return
  if (!validPlan(plan)) throw new Error(unavailable)
  if (plan.issues.length && !plan.reviewRequired) throw new Error(text(plan.issues[0]))
  if (!plan.supported || plan.branch !== initial.branch || plan.yaml !== initial.file || !safeSha(plan.snapshot)) throw new Error(changed)
  const refs = [...pending].map(([alias, branch]) => {
    const r = plan.refs?.find(row => row.alias === alias)
    if (!r || r.selected !== branch || !safeSha(r.commit)) throw new Error(changed)
    return alias + " · " + branch + "\n" + r.commit
  })
  if (plan.issues.length || plan.reviewRequired) {
    const result = await reviewCode(host, dir, plan, here, pending, !online)
    if (!result) throw new Error(text(plan.issues[0]) || unavailable)
    return "review"
  }
  const yes = await host.ui.dialog.confirm({
    title: "Eenmalig lokaal valideren?",
    message: [initial.file, "self · " + text(plan.branch), plan.snapshot, mode(online), ...refs, "Alleen validatie. YAML en workspace blijven ongewijzigd."].join("\n"),
    label: { confirm: "Valideer", cancel: "Terug" },
  })
  if (!yes || !here()) return
  const result = await deployRead<DeployStatus>(host.cli, dir, ["validate", ...args, "--expect-snapshot", plan.snapshot,
    ...(plan.refFingerprint ? ["--expect-refs", plan.refFingerprint] : [])])
  if (!here()) return
  if (!validStatus(result) || !result.run || result.branch !== initial.branch) throw new Error(text(result?.issue) || unavailable)
  host.validated(id)
}

async function serverPreview(ui: Host["ui"], report: Report, pending: Pending, here: () => boolean, read: (args: string[]) => Promise<Report>) {
  const branch = await chooseBranch(ui, report.refs.find(self)!, report.branch, pending, here)
  if (!branch || !here()) return
  const definition = (await ui.dialog.prompt({ title: "Azure-preview zonder run", description: report.file + " · " + branch,
    placeholder: "Nummer van de DevOps-pipeline" }))?.trim()
  if (!definition || !here()) return
  if (!/^[1-9]\d{0,9}$/.test(definition)) throw new Error("Vul het nummer van de pipeline in.")
  const result = await read([...flags(pending, "--set"), "--set", "self=" + branch, "--preview", "--definition", definition])
  if (!here()) return
  if (!result.previewed || result.written) throw new Error(text(result.issues[0]) || unavailable)
  await ui.dialog.alert({ title: "Azure-preview", message: ["Geen run gestart.", ...result.refs.flatMap(r => refDetails(r).lines), ...result.notes.map(text)].join("\n") })
}

/** No background scans. Selection state lasts only for this dialog, one checkout and one YAML file. */
export function pipelineBranches(host: Host) {
  const { ui, cli } = host
  let open = false
  return async (dir: string, id: string) => {
    if (open || !validSession(id) || !host.current(dir, id)) return
    const branch = host.branch()
    const here = () => host.current(dir, id) && host.branch() === branch
    open = true
    try {
      const file = await chooseFile(host, dir, here)
      if (!file || !here()) return
      const read = async (args: string[]) => {
        const r = await cliRead<Report>(cli, dir, ["pipeline", "refs", "--file", file, ...args])
        if (!validReport(r)) throw new Error(unavailable)
        if (r.file !== file || (branch && r.branch !== branch)) throw new Error(changed)
        return r
      }
      let report = await read([])
      let online = false
      const pending: Pending = new Map()
      while (here()) {
        const options = actions(report, pending, online)
        const value: string | undefined = await ui.dialog.select<string>({ title: topic + " · " + mode(online), placeholder: file, options })
        if (!here() || !value || !options.some(o => o.value === value)) return
        const ref = report.refs.find(row => value === "ref:" + row.alias)
        if (ref && !editable(ref)) await ui.dialog.alert({ title: text(ref.alias), message: brief(ref) })
        else if (ref) await chooseBranch(ui, ref, report.branch, pending, here)
        else if (value === "clear") pending.clear()
        else if (value === "details") await ui.dialog.alert({ title: file, message: [...report.refs.map(brief), ...report.issues.map(text), ...report.notes.map(text)].join("\n\n") })
        else if (value === "refresh" || value === "cache") {
          online = value === "refresh"
          const next = await read(online ? ["--branches"] : [])
          if (next.branch !== report.branch || [...pending.keys()].some(alias => !next.refs.some(r => r.alias === alias && editable(r)))) throw new Error(changed)
          report = next
        } else if (value === "server") await serverPreview(ui, report, pending, here, read)
        else if (value === "test") {
          if (await validate(host, dir, id, report, pending, online, here) !== "review") return
        }
        else if (value === "review") {
          const args = [...flags(pending, "--set"), ...(online ? [] : ["--no-fetch"])]
          const proposal = await read(args)
          if (!here() || proposal.branch !== report.branch) return
          const diff = review(report, proposal, pending)
          const yes = await ui.dialog.confirm({ title: "YAML opslaan?",
            message: [file, "self · " + text(report.branch), mode(online), diff, "Sla open wijzigingen eerst op. Alleen dit bestand op schijf verandert. Geen commit, push of run."].join("\n"),
            label: { confirm: "Opslaan", cancel: "Terug" } })
          if (!yes || !here()) return
          const result = await read([...args, "--write", "--expect", proposal.fingerprint])
          if (!here()) return
          if (!result.written) throw new Error(text(result.issues[0]) || unavailable)
          ui.toast.show({ variant: "success", message: "Refs opgeslagen in " + file + ". Controleer de diff en valideer." })
          return host.saved(id)
        }
      }
    } catch (e) {
      if (here()) await ui.dialog.alert({ title: topic, message: e instanceof Error ? text(e.message) || unavailable : unavailable })
    } finally {
      open = false
    }
  }
}
