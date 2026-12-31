// A budget change is a direct local CLI action. No chat message, model call or implicit monthly default.
import type { Plugin } from "@opencode/plugin/tui"
import { amount, type ChatBudget, validSession } from "./summary.ts"
import { firstJson } from "./view.ts"

type Choice = "usd" | "percent" | "month" | "off"

/** Only the normalized number goes to the CLI, also on Windows where dpek.cmd needs a shell. */
export function budgetInput(text: string, percent = false) {
  const clean = text.trim().replace(percent ? /\s*%$/ : /^\$\s*/, "").replace(",", ".")
  if (!(percent ? /^\d+(?:\.\d{1,8})?$/ : /^\d+(?:\.\d{1,2})?$/).test(clean)) return
  const n = Number(clean)
  if (n <= 0 || !Number.isFinite(n)) return
  if (percent ? n > 100 : !Number.isSafeInteger(Math.round(n * 100))) return
  return clean
}

export function budgetEditor(ui: Plugin.Context["ui"], run: (dir: string, args: string[]) => Promise<string | undefined>, current: (dir: string, id: string) => boolean, refresh: () => Promise<void>) {
  let editing = false
  return async (dir: string, id: string, budget?: ChatBudget) => {
    const here = () => current(dir, id)
    if (editing || !here() || !validSession(id)) return
    editing = true
    try {
      const command = async (...args: string[]) => {
        if (!here()) return
        const output = await run(dir, ["budget", ...args, "--json"])
        if (!here()) return
        const result = output && firstJson<{ monthlyBudgetUsd?: number | null; budget?: { sessionID?: string } }>(output)
        if (!result || (args[0] === "monthly" ? result.monthlyBudgetUsd === undefined : result.budget?.sessionID !== id)) {
          await ui.dialog.alert({ title: "Budget", message: "DPEK kon de budgetinstelling niet bevestigen. Controleer de CLI-versie en probeer opnieuw." })
          return
        }
        return result
      }
      if (budget?.stopped && !budget.progress) {
        const retry = await ui.dialog.confirm({
          title: "Budget onbekend · opnieuw meten?",
          message: (budget.problem ?? "De verbruiksmeting ontbreekt.") + "\n\nDe limiet blijft staan. Opnieuw meten stuurt geen chatbericht.",
          label: { confirm: "Opnieuw meten", cancel: "Instellingen" },
        })
        if (!here() || retry === undefined) return
        if (retry) {
          const raw = await run(dir, ["budget", "check", "--session", id, "--json"])
          if (!here()) return
          const result = raw ? firstJson<{ budget?: { sessionID: string; state?: { level: string; problem?: string } } }>(raw)?.budget : undefined
          await refresh()
          if (!here()) return
          const state = result?.sessionID === id ? result.state : undefined
          if (state && ["ok", "warning"].includes(state.level)) {
            ui.toast.show({ variant: "success", message: "Budget gemeten. Stuur je bericht opnieuw." })
            return
          }
          await ui.dialog.alert({
            title: state?.level === "reached" ? "Budget bereikt" : "Budget nog onbekend",
            message: state?.level === "reached" ? "Je limiet is bereikt. De harde stop blijft actief." : state?.problem ?? "Controleer of de nieuwste DPEK CLI beschikbaar is en of Copilot is aangemeld.",
          })
          return
        }
      }
      const settings = await command("monthly")
      if (!settings || !here()) return
      let month = settings.monthlyBudgetUsd
      const choice = await ui.dialog.select<Choice>({
        title: "Budget wijzigen",
        placeholder: "Kies een instelling",
        options: [
          { title: "Chatlimiet in dollars", value: "usd", footer: budget?.limitUsd ? amount(budget.limitUsd, true) : "USD" },
          { title: "Chatlimiet in % van Copilot", value: "percent", footer: budget?.limit ? amount(budget.limit, false) : "%" },
          { title: "Persoonlijk maandbudget", value: "month", footer: month ? amount(month, true) : "Instellen" },
          ...(budget ? [{ title: "Bewaking uit voor deze chat", value: "off" as const }] : []),
        ],
      })
      if (!choice || !here()) return
      const success = async (message: string) => {
        await refresh()
        if (here()) ui.toast.show({ variant: "success", message })
      }
      if (choice === "off") {
        const yes = await ui.dialog.confirm({ title: "Chatlimiet uitschakelen?", message: "Alleen de bewaking voor dit gesprek gaat uit. Je maandbudget blijft staan." })
        if (yes && await command("off", "--session", id)) await success("Chatlimiet uitgeschakeld")
        return
      }
      const prompt = async (kind: Exclude<Choice, "off">) => {
        const percent = kind === "percent"
        const old = kind === "month" ? month : percent ? budget?.limit : budget?.limitUsd
        const description = kind === "month"
          ? "Je eigen maandbedrag in USD, voor alle gesprekken. Bestaande dollargrenzen blijven gelijk."
          : percent ? "Bij dit percentage van je Copilot-tegoed stopt deze chat. Verhoog hier de limiet om verder te gaan."
          : `Deze chat stopt bij dit bedrag. Je maandbudget is ${amount(month!, true)}. Het gemeten verbruik blijft staan.`
        while (here()) {
          const raw = await ui.dialog.prompt({
            title: kind === "month" ? "Maandbudget in USD" : percent ? "Chatlimiet in %" : "Chatlimiet in USD",
            description: old ? `${description}\nHuidige instelling · ${amount(old, !percent)}` : description,
            placeholder: percent ? "Bijvoorbeeld 2,5" : "Bedrag in dollars, bijvoorbeeld 12,50",
          })
          if (raw === undefined || !raw.trim() || !here()) return
          const value = budgetInput(raw, percent)
          if (value && !(kind === "usd" && month && Number(value) > month)) return value
          await ui.dialog.alert({ title: "Controleer je invoer", message: percent ? "Kies een percentage boven 0 en maximaal 100." : value ? "De chatlimiet is hoger dan het maandbudget." : "Gebruik een positief bedrag met maximaal twee decimalen." })
        }
      }
      if (choice === "month" || (choice === "usd" && !month)) {
        const input = await prompt("month")
        if (!input || !here()) return
        const changed = await command("monthly", input)
        if (!changed?.monthlyBudgetUsd) return
        month = changed.monthlyBudgetUsd
        await success(`Maandbudget ${amount(month, true)}`)
        if (choice === "month") return
      }
      const input = await prompt(choice)
      if (!input || !here()) return
      const args = choice === "usd" ? ["--usd", input] : [input]
      if (await command("edit", ...args, "--session", id)) {
        const part = choice === "usd" && month ? ` · ${amount(Number(input) / month * 100, false)} van je maandbudget` : ""
        await success(`Chatlimiet ${amount(Number(input), choice === "usd")}${part}`)
      }
    } catch {
      if (here()) ui.toast.show({ variant: "error", message: "Budget wijzigen is niet gelukt" })
    } finally {
      editing = false
    }
  }
}
