import type { Plugin } from "@opencode/plugin/tui"
import { display } from "./deploy.ts"
import { validSession } from "./summary.ts"
import { firstJson } from "./view.ts"

type Tip = { rule: string; line: number; evidence: string; suggestion: string; verify: string; source?: string }
type Report = { files: { file: string; findings: Tip[] }[]; unavailable: string[] }
const line = (value: unknown) => display(value).replace(/\s+/g, " ")
const learn = /^https:\/\/learn\.microsoft\.com\/en-us\/azure\/devops\/pipelines\/[\w/-]+(?:\?view=azure-devops)?$/
const title = "Pipelineadvies · lokale YAML"
// Short menu labels fit beside the line number on a narrow terminal. The detail uses the CLI's actual wording.
const topics = new Map(Object.entries({
  "pr-policy": "PR-controle verifiëren", batch: "CI-runs bundelen", "duplicate-trigger": "Dubbele triggers voorkomen",
  "coverage-dependency": "Dekking voor SonarCloud", "template-version": "Templateversie controleren",
  "status-gate": "Voorwaarde bij een fout", "checkout-credentials": "Git-toegang na checkout",
  "failed-test-evidence": "Rapporten bij fouten bewaren", "parallel-limit": "Parallelle taken begrenzen",
  environment: "Doelomgeving instellen", "rolling-target": "Doel van rolling deployment",
  "group-deployments": "Deployments per omgeving", "job-capacity": "Agentcapaciteit controleren",
  "checkout-layout": "Paden bij meerdere repo’s", "dependency-cache": "Pakketten cachen", "no-steps": "Uitvoerbare stappen zoeken",
}))

/** Reuse the CLI's suggestions and checks verbatim. Keep unknown coverage separate from a clean report. */
function entries(report?: Report) {
  if (!Array.isArray(report?.files) || !Array.isArray(report.unavailable)) return
  const rows: { category: string; title: string; footer: string; message: string }[] = []
  for (const file of report.files) {
    const category = line(file?.file)
    if (!category || !Array.isArray(file.findings)) return
    for (const tip of file.findings) {
      if (!Number.isSafeInteger(tip?.line) || tip.line < 1) return
      const evidence = line(tip.evidence), suggestion = line(tip.suggestion), verify = line(tip.verify)
      if (!evidence || !suggestion || !verify) return
      const footer = "regel " + tip.line
      const source = tip.source && typeof tip.source === "string" && learn.test(tip.source) ? "\n\n" + tip.source : ""
      const message = category + " · " + footer + "\n" + evidence + "\n\nVoorstel\n" + suggestion + "\n\nToets in Azure DevOps\n" + verify + source
      rows.push({ category, title: topics.get(tip.rule) ?? evidence, footer, message })
    }
  }
  for (const issue of report.unavailable) {
    const message = line(issue)
    if (!message) return
    rows.push({ category: "Niet beoordeeld", title: message, footer: "", message })
  }
  return rows
}

/** One local read on demand. Browsing the result never opens a URL, changes a file or invokes the chat. */
export function pipelineAdvice(ui: Plugin.Context["ui"], run: (dir: string, args: string[]) => Promise<string | undefined>, current: (dir: string, id: string) => boolean, branch: () => string | undefined = () => undefined) {
  let open = false
  return async (dir: string, id: string) => {
    if (open || !validSession(id) || !current(dir, id)) return
    const start = branch()
    const here = () => current(dir, id) && branch() === start
    open = true
    try {
      const result = await run(dir, ["pipeline", "advise", "--all", "--json"])
      if (!here()) return
      const report = result ? firstJson<Report>(result) : undefined
      const rows = entries(report)
      if (!rows) return await ui.dialog.alert({ title, message: "Geen bruikbaar advies. Controleer je Git-repo en DPEK-versie." })
      if (!rows.length) return await ui.dialog.alert({ title, message: report?.files.length
        ? "Geen voorstellen voor deze lokale YAML. Controleer ook de ingestelde regels in Azure DevOps."
        : "Geen Azure Pipelines-YAML gevonden in deze repo." })
      const options = rows.map(({ category, title, footer }, value) => ({ category, title, footer, value }))
      const skipped = report?.unavailable.length
      const placeholder = "Zoek een advies · " + (skipped ? skipped + " niet beoordeeld" : "alleen lezen")
      let selected: number | undefined
      while (here()) {
        selected = await ui.dialog.select<number>({ title, placeholder, options, current: selected })
        if (!here() || selected === undefined || !rows[selected]) return
        const row = rows[selected]
        await ui.dialog.alert({ title: row.footer ? title : row.category, message: row.message })
      }
    } finally {
      open = false
    }
  }
}
