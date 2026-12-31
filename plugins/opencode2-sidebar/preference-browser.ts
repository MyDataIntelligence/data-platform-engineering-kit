import type { Plugin } from "@opencode/plugin/tui"
import { cut, firstJson, preferenceRows, type Preference, type Sidebar } from "./view.ts"

type Project = { file: string; line: number; text: string; patterns: string[] }
type Profile = NonNullable<Sidebar["preferences"]> & { project: Project[] }
const filters = ["Alle voorkeuren", "Algemeen", "Per opdracht", "Dit project", "Openstaande voorstellen"] as const
type Filter = typeof filters[number]
type Entry = {
  group: Filter
  title: string
  when: string
  details: string
  id?: number
  actions: { label: string; action: string }[]
}
const clean = (s: string) => s.replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim()

export function preferenceEntries(profile: Profile): Entry[] {
  const personal = preferenceRows({ ...profile, observed: [] }).map((r): Entry => {
    const group = r.ask ? filters[4] : r.scope ? filters[2] : filters[1]
    const command = r.scopeLabel ?? r.scope
    const when = r.ask ? "Nog niet actief" : command ? "Bij " + command : "Alle chats"
    const applies = r.ask
      ? "Dit voorstel geldt pas na acceptatie." + (command ? " Daarna alleen bij " + command + "." : "")
      : command ? `Alleen bij ${command}. Deze keuze gaat daar voor op een algemene voorkeur.`
      : "Standaard in alle chats en projecten op deze pc. Een specifieke opdrachtregel kan hiervan afwijken."
    const prompt = r.ask ? "" : r.included
      ? "Staat in de algemene AGENTS.md van OpenCode. De tekst kan bij elk modelverzoek meegaan, ook als de regel alleen voor één opdracht geldt."
      : "Niet aangetroffen in de algemene AGENTS.md van OpenCode. Meesturen met de prompt is niet bevestigd."
    const details = [applies, prompt, r.ask ? "" : "Je huidige verzoek en projectregels gaan voor. Een voorkeur verleent geen toestemming.", `#${r.id} · ${r.why}`].filter(Boolean).join("\n\n")
    return { group, title: r.nl, when, details, id: r.id, actions: r.choices }
  })
  const project = profile.project.map((r): Entry => {
    const patterns = r.patterns.map(clean)
    const files = patterns.includes("**") ? "Alle bestanden" : patterns.join(", ")
    const applies = files ? "Bij richtlijncontrole voor " + files + "." : "Geen gekoppeld bestandspatroon gevonden. Controleer de bron."
    return {
      group: filters[3], title: clean(r.text), when: files || "Bereik onbekend", actions: [],
      details: `Alleen in dit project. ${applies}\n\nGeen persoonlijke standaard voor elke prompt. De client kan projectinstructies zelf laden.\n\nBron · ${clean(r.file)}:${r.line}`,
    }
  })
  return [...personal.filter(r => r.group !== filters[4]), ...project, ...personal.filter(r => r.group === filters[4])]
}

export function visiblePreferences(entries: Entry[], filter: Filter, query = "") {
  const terms = query.toLowerCase().trim().split(/\s+/)
  return entries.filter(r => {
    if (filter === filters[0] ? r.group === filters[4] : r.group !== filter) return false
    const text = [r.group, r.title, r.when, r.details].join(" ").toLowerCase()
    return terms.every(t => text.includes(t))
  })
}

export function preferenceBrowser(ui: Plugin.Context["ui"], read: (dir: string, args: string[]) => Promise<string | undefined>,
  current: (dir: string, id: string) => boolean, change: (id: number, action: string, session: string, expected: Preference) => Promise<void>) {
  let open = false
  return async (dir: string, session: string, proposals = false) => {
    const here = () => current(dir, session)
    if (open || !here()) return
    open = true
    let filter: Filter = proposals ? filters[4] : filters[0]
    try {
      while (here()) {
        const output = await read(dir, ["prefs", "profile", "--project", "--json"])
        if (!here()) return
        const profile = output && firstJson<Profile>(output)
        if (!profile || !Array.isArray(profile.project)) {
          await ui.dialog.alert({ title: "Voorkeuren", message: "Overzicht niet beschikbaar. Controleer je project en de DPEK-versie." })
          return
        }
        const entries = preferenceEntries(profile)
        while (here()) {
          const rows = visiblePreferences(entries, filter)
          const value = await ui.dialog.select<string>({
            title: `${filter} (${rows.length})`,
            placeholder: rows.length ? "Zoek op tekst, opdracht of bestand" : "Geen resultaten · kies een ander filter",
            options: [
              { title: "Filter wijzigen", value: "filter", footer: filter },
              ...rows.map((r, i) => ({ title: cut(r.title, 37), value: String(i), footer: cut(r.when, 17) })),
            ],
            search(query, options) {
              if (!query.trim()) return options
              const matches = new Set(visiblePreferences(rows, filter, query))
              return options.filter(o => matches.has(rows[Number(o.value)]))
            },
          })
          if (!here() || value === undefined) return
          if (value === "filter") {
            filter = await ui.dialog.select<Filter>({
              title: "Filter op toepassingsgebied",
              placeholder: "Kies een overzicht",
              options: filters.map(f => ({ title: f, value: f, footer: String(visiblePreferences(entries, f).length) })),
            }) ?? filter
            continue
          }
          const row = rows[Number(value)]
          if (!row) return
          const show = () => ui.dialog.alert({ title: row.group + " · " + cut(row.when, 30), message: row.title + "\n\n" + row.details })
          if (!row.id) {
            await show()
            continue
          }
          const action = await ui.dialog.select<string>({
            title: cut(row.title, 50), placeholder: row.when,
            options: [
              { title: "Wanneer geldt dit?", value: "details", footer: cut(row.when, 20) },
              ...row.actions.map(a => ({ title: a.label, value: a.action })),
              { title: "Terug", value: "back" },
            ],
          })
          if (!here()) return
          if (!action || action === "back") continue
          if (action === "details") {
            await show()
            continue
          }
          if (action === "remove" && !await ui.dialog.confirm({ title: "Voorkeur vergeten?", message: row.title })) continue
          const expected = [...profile.active, ...profile.proposed].find(r => r.id === row.id)
          if (here() && expected) await change(row.id, action, session, expected)
          break
        }
      }
    } finally {
      open = false
    }
  }
}
