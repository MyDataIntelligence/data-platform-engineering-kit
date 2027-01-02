import type { Plugin } from "@opencode/plugin/tui"
import { createSignal } from "solid-js"
import { askFor, COLLEAGUE_ASK, cut, storyAside, type Action, type Sidebar } from "./view.ts"
import { caption, draft, finishAnswer, followUp, newPanel, newPicture, panelKey, parseDiagram, plain, visualPrompt, type Answer, type Facts, type Lens, type Page, type Panel, type Picture, type Selection } from "./panel.ts"

type Read = (dir: string, args: string[], input?: string) => Promise<string | undefined>

/** No persistence, background scans or assistant turns. Each tab keeps its own questions and selected picture. */
export function createExplorer(context: Plugin.Context, state: () => Sidebar | undefined, directory: () => string, read: Read, activity: (id: string) => string) {
  const { ui } = context
  const [panels, setPanels] = createSignal<Record<string, Panel>>({})
  const empty = newPanel()
  let serial = 0
  const shell = new Set<string>()
  const promptMode = (id: string, mode: string) => mode === "shell" ? shell.add(id) : shell.delete(id)
  const change = (key: string, update: (p: Panel) => Panel) => setPanels((all) => {
    const next = update(all[key] ?? empty)
    if (next === (all[key] ?? empty)) return all
    const entries = Object.entries(all).filter(([k]) => k !== key).slice(-11)
    return { ...Object.fromEntries(entries), [key]: next }
  })
  const forSession = (sessionID: string) => {
    const key = () => panelKey(sessionID, directory(), state())
    const here = (k: string) => {
      const current = ui.router.current()
      return current.type === "session" && current.sessionID === sessionID && k === key()
    }
    const panel = () => panels()[key()] ?? empty
    const answer = () => panel().history[panel().index]
    const picture = () => panel().picture
    const update = (patch: Partial<Panel>) => change(key(), (p) => ({ ...p, ...patch }))
    const page = (page: Page) => update({ page })
    const generate = async (prompt: string) => {
      const result = await context.client.session.generate({ sessionID, prompt })
      const text = plain(result?.text ?? "")
      if (!text) throw new Error("Het model gaf geen tekst terug.")
      return text
    }
    const pending = () => {
      const active = panel().pending
      if (active) {
        page(active.page)
        ui.toast.show({ message: "Een vraag is nog bezig. Je kunt het antwoord negeren en opnieuw beginnen." })
      }
      return !!active
    }
    const ask = async (a?: Action, previous?: Answer, about?: Picture) => {
      if (pending()) return
      const k = key()
      const dir = directory()
      const facts = state()
      let question = a?.label
      const free = !a || a.command === "btw"
      if (free) {
        question = (await ui.dialog.prompt({
          title: about ? "Vraag over dit beeld" : previous ? "Doorvragen" : "Tussendoor · eigen vraag",
          description: about ? caption(about) : previous ? cut(previous.question, 140) : "Vraag iets over dit gesprek. De agent werkt door.",
          placeholder: "Bijvoorbeeld: welke stap verandert het totaal?",
        }))?.trim()
      }
      if (!question || !here(k) || panel().pending) return
      const id = ++serial
      update({ page: "btw", pending: { id, page: "btw", message: question }, error: undefined })
      const active = () => panels()[k]?.pending?.id === id
      try {
        let prompt: string
        if (free) prompt = followUp(question, facts, previous, about)
        else if (a.command === "explain-colleague") prompt = COLLEAGUE_ASK
        else if (a.command === "story-explain") {
          const story = Number(a.text)
          const content = await read(dir, ["workitem", "get", "--id", String(story), "--full"])
          if (!content?.trim()) throw new Error(`Story #${story} kon niet worden opgehaald.`)
          prompt = storyAside(story, content.slice(0, 9000), facts)
        } else {
          const kind = a.command === "red" || a.command === "now" || a.command === "left" ? a.command : "how"
          let extra = kind === "now" ? activity(sessionID) : ""
          if (kind === "red") {
            const run = facts?.checks?.policies?.find((x) => x.kind === "build" && /failed|rejected|broken/i.test(x.status))?.buildId
            extra = (await read(dir, ["pipeline", "logs", "--failed", ...(run ? ["--run", String(run)] : [])])) ?? ""
            if (!extra.trim()) throw new Error("Geen foutregels opgehaald. Controleer de pipeline en je aanmelding.")
          }
          prompt = askFor(kind, facts, extra).prompt
        }
        if (!active()) return
        const text = (await generate(prompt)).slice(0, 6000)
        const source = about ? caption(about) : previous ? `Vervolg op ${cut(previous.question, 72)}` : undefined
        change(k, (p) => finishAnswer(p, id, { question, text, source }))
      } catch (e) {
        if (active()) change(k, (p) => ({ ...p, pending: undefined, error: cut(String(e), 240) }))
      }
    }

    const readFacts = async (selection: Selection, dir: string): Promise<Facts> => {
      const out = await read(dir, ["learn", "visual", "--stdin", "--json"], JSON.stringify(selection))
      const line = out?.split(/\r?\n/).find((l) => l.startsWith("{"))
      if (!line) throw new Error("Deze selectie is niet leesbaar. Controleer het pad en de worktree-set.")
      const facts: Facts = JSON.parse(line)
      if (!facts.repos?.length || facts.scope !== selection.scope) throw new Error("Geen bruikbare lokale gegevens.")
      return facts
    }
    const draw = async (input: Picture, remember = true, reload = false) => {
      if (pending()) return
      const id = ++serial
      const k = key()
      const s = state()
      const dir = directory()
      const pic = { ...input, error: undefined } as Picture
      const active = () => panels()[k]?.pending?.id === id
      const back = remember && picture().facts ? [...panel().back, picture()].slice(-5) : panel().back
      update({ page: "visual", picture: { ...pic, diagram: undefined }, back, pending: { id, page: "visual", message: "Lees de geselecteerde bestanden…" } })
      try {
        if (reload || !pic.facts) pic.facts = await readFacts(pic.selection, dir)
        if (!active()) return
        // Structural views stay completely local. Only a question, a focus or alternatives need a model.
        const enhance = pic.origin || pic.focus || pic.lens === "options" || pic.diagram
        if (enhance) {
          change(k, (p) => ({ ...p, picture: { ...pic, diagram: undefined }, pending: { id, page: "visual", message: "Werk het beeld uit…" } }))
          const model = parseDiagram(await generate(visualPrompt(pic, s)), pic.lens, pic.diagram)
          if (!model && (pic.diagram?.options.length ?? 0) > 1) throw new Error("De opties komen niet overeen met je eerdere vergelijking. Kies Terug voor de vorige weergave.")
          if (!model) throw new Error("Geen bruikbaar diagram ontvangen. De lokale gegevens staan hieronder.")
          pic.diagram = model
          pic.option = Math.min(pic.option, model.options.length - 1)
        }
      } catch (e) {
        pic.diagram = undefined
        pic.error = cut(String(e), 240)
      }
      if (active()) change(k, (p) => ({ ...p, picture: { ...pic }, pending: undefined }))
    }
    const visual = () => {
      page("visual")
      if (!picture().facts && !panel().pending && state()?.repo) void draw(picture(), false)
    }
    const fromAnswer = (lens: Lens) => draw({ ...newPicture(), lens, origin: answer() })
    const lens = (next: Lens) => {
      if (pending()) return
      const p = picture()
      if (p.diagram && (next !== "options" || p.diagram.options.length > 1)) update({ picture: { ...p, lens: next } })
      else void draw({ ...p, lens: next }, false)
    }
    const choose = (index: number) => {
      if (picture().diagram?.options[index] && !panel().pending) update({ picture: { ...picture(), option: index } })
    }
    const focus = async () => {
      if (pending()) return
      const k = key()
      const p = picture()
      const value = await ui.dialog.prompt({ title: "Specificeer wat je wilt zien", description: "Volg bijvoorbeeld één record of vergelijk twee eigen oplossingen. Leeg wist de focus.", value: p.focus, placeholder: "Volg K017 bij elke optie" })
      if (value === undefined || !here(k)) return
      void draw({ ...p, focus: value.trim() || undefined, diagram: value.trim() || (p.diagram?.options.length ?? 0) > 1 ? p.diagram : undefined })
    }
    const scope = async (next: Selection["scope"], preset?: string) => {
      if (pending()) return
      const k = key()
      const dir = directory()
      const p = picture()
      const repos = state()?.set?.repos ?? []
      const selection: Selection = { scope: next }
      let selected = preset
      if (next === "chain") {
        if (repos.length < 2) return void ui.toast.show({ message: "Hiervoor zijn minstens twee repo’s in dezelfde worktree-set nodig." })
        const chosen = new Set(p.selection.scope === "chain" ? p.selection.repos : repos.map((r) => r.name))
        while (here(k)) {
          const value = await ui.dialog.select({
            title: "Kies minstens twee repo’s",
            options: [
              { title: `Toon selectie (${chosen.size})`, value: -1, disabled: chosen.size < 2 },
              ...repos.map((r, i) => ({ title: `${chosen.has(r.name) ? "✓" : "○"} ${r.name}`, value: i, description: r.here ? "huidige repo" : "" })),
            ],
          })
          if (value === undefined) return
          if (value === -1 && chosen.size >= 2) break
          const row = repos[value]
          if (row) chosen.has(row.name) ? chosen.delete(row.name) : chosen.add(row.name)
        }
        selection.repos = repos.map((r) => r.name).filter((name) => chosen.has(name))
      } else if (next !== "solution") {
        if (repos.length > 1 && !selected) {
          selected = await ui.dialog.select({ title: "Kies één repo", current: p.selection.repos?.[0] ?? repos.find((r) => r.here)?.name, options: repos.map((r) => ({ title: r.name, value: r.name, description: r.here ? "huidige repo" : "" })) })
          if (!selected || !here(k)) return
        }
        if (selected) selection.repos = [selected]
        if (next === "item") {
          let files: string[] = []
          try {
            const reuse = p.selection.scope === "repo" && p.selection.repos?.[0] === selected
            const facts = reuse && p.facts ? p.facts : await readFacts({ scope: "repo", repos: selection.repos }, dir)
            files = facts.repos[0].items
          } catch (e) {
            if (here(k)) ui.toast.show({ variant: "error", message: cut(String(e), 160) })
            return
          }
          if (!here(k) || ui.panel.current()?.name !== "dpek") return
          const file = await ui.dialog.select({ title: "Kies een bestand, model, notebook of pipeline", placeholder: "Zoek op naam of pad", options: [{ title: "Zelf een relatief pad invoeren", value: "" }, ...files.map((f) => ({ title: f, value: f }))] })
          if (file === undefined || !here(k)) return
          selection.file = file || (await ui.dialog.prompt({ title: "Pad binnen de repo", placeholder: "models/segment.sql" }))?.trim()
          if (!selection.file) return
        }
      }
      if (here(k)) void draw({ selection, lens: p.lens, option: 0, origin: p.origin, focus: p.focus })
    }

    const editDraft = async (subject: string, text: string) => {
      const k = key()
      const value = await ui.dialog.prompt({ title: "Concept voor de hoofdchat", description: `${cut(subject, 92)}\nEnter voegt het concept toe aan je invoer. Je kunt het daar bewerken en zelf versturen.`, value: plain(text) })
      if (!value?.trim() || !here(k)) return
      ui.panel.close()
      // The host gives focus back to the editor after closing the dialog and panel. Only append to a normal chat prompt.
      setImmediate(() => {
        if (!here(k)) return
        const editor = context.renderer.currentFocusedEditor
        if (editor && !shell.has(sessionID) && context.keymap.mode.current() === "base" && context.keymap.commands().some((c) => c.id === "prompt.submit")) {
          const prefix = editor.plainText ? "\n\n" : ""
          editor.gotoBufferEnd()
          editor.insertText(prefix + plain(value))
          ui.toast.show({ message: "Concept toegevoegd aan de chat · nog niet verstuurd" })
          return
        }
        void ui.dialog.alert({ title: "Geen vrije chatinvoer · kopieer je concept", message: plain(value) })
      })
    }
    const asDraft = async (content?: Answer | Picture) => {
      if (!content || ("selection" in content && (pending() || content.error || !content.facts))) return
      const option = "selection" in content && content.diagram?.options[content.option]
      const subject = "selection" in content ? (option ? `${String.fromCharCode(65 + content.option)} · ${option.label}` : caption(content)) : content.question
      await editDraft(subject, draft(content))
    }
    return {
      panel, page, picture, answer, ask, visual, scope, lens, focus, fromAnswer, asDraft, editDraft, choose,
      cancel: () => update({ pending: undefined }),
      reset: () => update({ history: [], index: -1, pending: undefined, error: undefined, picture: newPicture(), back: [] }),
      history: (step: number) => update({ index: Math.max(0, Math.min(panel().history.length - 1, panel().index + step)) }),
      back: () => { if (panel().back.length && !panel().pending) update({ picture: panel().back.at(-1), back: panel().back.slice(0, -1) }) },
      clearFocus: () => draw({ ...newPicture(), selection: picture().selection }),
      reload: () => draw(picture(), !!picture().diagram, true),
    }
  }
  return { forSession, promptMode }
}

export type Explorer = ReturnType<ReturnType<typeof createExplorer>["forSession"]>
