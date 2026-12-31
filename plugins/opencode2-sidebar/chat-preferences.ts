import type { Plugin } from "@opencode/plugin/tui"
import { cut, firstJson } from "./view.ts"

type Suggestion = { text: string; source: string; reason: string; scope?: string; conflict?: string; project?: boolean; selected?: boolean }
type Scan = { suggestions: Suggestion[]; existing: number }
type Run = (directory: string, args: string[], input: string) => Promise<string | undefined>

export function userMessages(messages: readonly { type: string; text?: string }[]) {
  return messages.flatMap(m => m.type === "user" && m.text && m.text.length <= 800 && !m.text.startsWith("Overdracht van het vorige gesprek") ? [m.text] : [])
}

const destination = (r: Suggestion) => r.project ? "Project" : r.scope ? "/" + r.scope : "Persoonlijk"

/** Returns true only when the caller can continue to a new conversation. */
export function preferenceReview(ui: Plugin.Context["ui"], run: Run, current: (dir: string, id: string) => boolean, refresh: () => void) {
  let busy = false
  return async (dir: string, id: string, messages: string[], leaving = false) => {
    const here = () => current(dir, id)
    if (busy || !here()) return false
    busy = true
    try {
      const result = messages.length ? await run(dir, ["prefs", "scan", "--stdin", "--json"], JSON.stringify(messages)) : '{"suggestions":[],"existing":0}'
      if (!here()) return false
      const scan = result && firstJson<Scan>(result)
      if (!scan || !Array.isArray(scan.suggestions)) {
        ui.toast.show({ message: "Voorkeuren niet gecontroleerd. Controleer je DPEK-versie." })
        return leaving
      }
      const rows = scan.suggestions
      if (!rows.length && !leaving) await ui.dialog.alert({
        title: "Voorkeuren uit deze chat",
        message: "Geen nieuwe voorkeuren herkend." + (scan.existing ? " Bekende of afgewezen voorkeuren zijn overgeslagen." : ""),
      })
      while (here() && rows.length) {
        const selected = rows.filter(r => r.selected)
        const option = await ui.dialog.select<string>({
          title: `Voorkeuren uit deze chat · ${selected.length} van ${rows.length} gekozen`,
          placeholder: "Kies een regel om te bekijken of te wijzigen",
          options: [
            ...rows.map((r, i) => ({ title: `${r.selected ? "☑" : "☐"} ${r.conflict ? "⚠ " : ""}${cut(r.text, 48)}`, value: String(i), footer: destination(r) })),
            ...(selected.length ? [{ title: `Opslaan (${selected.length})`, value: "save" }] : []),
            { title: leaving ? "Verder zonder opslaan" : "Annuleren", value: "skip" },
          ],
        })
        if (!here() || option === undefined) return false
        if (option === "skip") return leaving
        if (option === "save") {
          for (const row of selected) {
            if (!here()) return false
            const project = row.project
            const message = [row.text, row.conflict, project ? "Schrijft een richtlijn in deze repository. Kan met de volgende commit worden gedeeld." : "Geldt op deze pc in alle projecten binnen het gekozen bereik."].filter(Boolean).join("\n\n")
            if (!await ui.dialog.confirm({ title: destination(row) + " · Opslaan?", message, label: { confirm: "Opslaan", cancel: "Terug" } }) || !here()) break
            const args = project ? ["guidelines", "keep", "--topic", "workflow"] : ["prefs", "add", ...(row.scope ? ["--for", row.scope] : [])]
            const output = await run(dir, [...args, "--stdin", "--json"], row.text)
            const saved = output && firstJson<{ file?: string; active?: unknown[] }>(output)
            if (!saved || !(project ? saved.file : saved.active)) {
              if (here()) await ui.dialog.alert({ title: "Niet bevestigd", message: "Controleer de regel en de gekozen opdracht of projectmap. Eerdere bevestigingen blijven geldig." })
              break
            }
            rows.splice(rows.indexOf(row), 1)
            refresh()
            if (here()) ui.toast.show({ variant: "success", message: project ? "Projectregel opgeslagen in " + saved.file : "Voorkeur opgeslagen" })
          }
          if (!selected.some(r => rows.includes(r))) return here()
          continue
        }
        const row = rows[Number(option)]
        if (!row) return false
        while (here()) {
          const action = await ui.dialog.select<string>({
            title: cut(row.text, 40) + " · " + destination(row),
            placeholder: "Kies een actie",
            options: [
              { title: row.selected ? "Deselecteren" : "Selecteren", value: "toggle" },
              { title: "Bron en uitleg bekijken", value: "source", footer: row.conflict ? "Let op conflict" : row.reason },
              { title: "Tekst wijzigen", value: "edit" },
              { title: "Persoonlijk · alle projecten", value: "personal" },
              { title: "Alleen dit project · richtlijn in repository", value: "project" },
              { title: "Alleen voor een opdracht", value: "command" },
              { title: "Terug", value: "back" },
            ],
          })
          if (!here()) return false
          if (!action || action === "back") break
          if (action === "toggle") {
            row.selected = !row.selected
            break
          }
          if (action === "source") {
            await ui.dialog.alert({ title: row.reason, message: [row.text, row.conflict, "Je schreef\n" + row.source].filter(Boolean).join("\n\n") })
          } else if (action === "edit") {
            const text = (await ui.dialog.prompt({ title: "Voorkeur wijzigen", description: row.text, placeholder: "Nieuwe formulering" }))?.trim()
            if (text) row.text = text
          } else if (action === "command") {
            const scope = (await ui.dialog.prompt({ title: "Welke DPEK-opdracht?", placeholder: "Bijvoorbeeld pr of pipeline" }))?.trim().toLowerCase().replace(/^\//, "")
            if (!scope) continue
            if (!/^[a-z][a-z0-9-]{0,60}$/.test(scope)) {
              ui.toast.show({ message: "Vul alleen de naam van de opdracht in." })
              continue
            }
            row.scope = scope
            row.project = false
          } else {
            row.scope = undefined
            row.project = action === "project"
          }
        }
      }
      return here()
    } finally {
      busy = false
    }
  }
}
