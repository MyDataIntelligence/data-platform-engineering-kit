import type { Plugin } from "@opencode/plugin/tui"
import { validSession } from "./summary.ts"
import { cut, firstJson } from "./view.ts"

type AgentSource = { file: string; project: boolean; blocked: boolean; text?: string }
type Skill = { id: string; name: string; file?: string; project: boolean; blocked: boolean; loaded: boolean }
type Report = { repo: string; agents: boolean; skills: boolean; last?: { at: string; agents: AgentSource[]; skills: Skill[] } }
const clean = (s: string) => s.replace(/[\p{Cc}\p{Cf}]/gu, " ").trim()
const state = (enabled: boolean) => enabled ? "Aan" : "Uit"
const origin = (s: Skill | AgentSource) => s.project ? "Repo" : "Overig"
export const skillStatus = (s: Skill) => s.blocked ? "Uitgefilterd" : s.loaded ? "Geladen" : "Vermeld"

export function contextMenu(ui: Plugin.Context["ui"], run: (dir: string, args: string[]) => Promise<string | undefined>, current: (dir: string, id: string) => boolean) {
  let open = false
  return async (dir: string, id: string) => {
    const here = () => current(dir, id)
    if (open || !validSession(id) || !here()) return
    const read = async (...args: string[]) => {
      const out = await run(dir, ["prefs", "context", "--session", id, ...args, "--json"])
      return out && firstJson<Report>(out)
    }
    open = true
    try {
      let info = await read()
      while (here()) {
        if (!info) return ui.dialog.alert({ title: "Projectcontext", message: "Open een Git-repository en controleer je DPEK-versie." })
        const last = info.last
        const both = info.agents || info.skills
        const option = await ui.dialog.select<string>({
          title: "Projectcontext · " + cut(clean(info.repo), 29),
          placeholder: last ? "Laatste context · " + new Date(last.at).toLocaleString("nl-NL") : "Nog geen context gemeten in deze chat",
          options: [
            { title: "Bekijk AGENTS.md", value: "files", footer: String(last?.agents.length ?? 0) },
            { title: "Bekijk skills", value: "list", footer: last ? `${last.skills.filter(s => s.loaded).length} geladen` : "—" },
            { title: "AGENTS.md uit de repo", value: "agents", footer: state(info.agents) },
            { title: "Skills uit de repo", value: "skills", footer: state(info.skills) },
            { title: both ? "Beide uitschakelen" : "Beide inschakelen", value: "both" },
          ],
        })
        if (!here() || !option) return
        if (option === "files" || option === "list") {
          if (!last) {
            await ui.dialog.alert({ title: "Nog geen meting", message: "De OpenCode-plugin meet vanaf het volgende modelverzoek. Herstart OpenCode na installatie." })
            continue
          }
          const files = option === "files"
          const rows = files ? last.agents.map(s => ({
            title: clean(s.file).split(/[\\/]/).slice(-2).join("/"), footer: origin(s) + " · " + (s.blocked ? "Uit" : "Mee"),
            text: clean(s.file) + "\n\n" + (s.blocked ? "Uitgefilterd" : "In de context") + "\n\n" + (s.text ?? "Bron gewijzigd of niet leesbaar. De oorspronkelijke tekst is niet bewaard."),
          })) : last.skills.slice().sort((a, b) => Number(b.loaded) - Number(a.loaded) || Number(b.project) - Number(a.project) || a.name.localeCompare(b.name)).map(s => ({
            title: clean(s.name), footer: origin(s) + " · " + skillStatus(s),
            text: [s.id, s.file, s.blocked ? "Deze projectskill is uitgefilterd." : s.loaded ? "De inhoud van deze skill zat in een toolresultaat in de context." : "Alleen de vermelding is gezien. Dat zegt niet dat de inhoud is geladen."].filter(Boolean).join("\n\n"),
          }))
          while (here()) {
            const selected = await ui.dialog.select<string>({
              title: files ? "AGENTS.md · laatste context" : "Skills · laatste context",
              placeholder: rows.length ? "Zoek op naam of status" : "Geen bronnen gevonden · Esc gaat terug",
              options: rows.map((r, i) => ({ title: cut(r.title, 33), footer: r.footer, value: String(i) })),
              search: (q, opts) => opts.filter(o => (rows[Number(o.value)].title + " " + o.footer).toLowerCase().includes(q.toLowerCase())),
            })
            if (!here() || selected === undefined) break
            const row = rows[Number(selected)]
            if (!row) break
            const lines = row.text.split(/\r?\n/).flatMap(line => clean(line).match(/.{1,160}/gu) ?? [""])
            if (lines.join("\n").length < 420 && lines.length < 14) await ui.dialog.alert({ title: cut(row.title, 42), message: lines.join("\n") })
            else while (here()) {
              const line = await ui.dialog.select<string>({ title: cut(row.title, 42), placeholder: "Zoek in de bron · open een regel", options: lines.map((l, i) => ({ title: l, value: String(i) })).filter(o => o.title) })
              if (line === undefined || !here()) break
              await ui.dialog.alert({ title: cut(row.title, 42), message: lines[Number(line)] })
            }
          }
          continue
        }
        const enable = !(option === "both" ? both : option === "agents" ? info.agents : info.skills)
        const target = option === "both" ? "AGENTS.md en skills" : option === "agents" ? "AGENTS.md" : "Skills"
        const yes = await ui.dialog.confirm({
          title: target + (enable ? " inschakelen?" : " uitschakelen?"),
          message: `Voor alle chats in ${clean(info.repo)}, vanaf het volgende verzoek. Alleen automatische projectcontext in OpenCode. Globale instructies en skills blijven aan. Bestanden en eerdere berichten blijven staan. Start een nieuwe chat voor een schone context.`,
          label: { confirm: enable ? "Inschakelen" : "Uitschakelen", cancel: "Terug" },
        })
        if (yes && here()) info = await read(option, enable ? "on" : "off")
      }
    } finally {
      open = false
    }
  }
}
