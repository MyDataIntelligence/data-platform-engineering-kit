/** @jsxImportSource @opentui/solid */
import type { Plugin } from "@opencode/plugin/tui"
import { For, Show } from "solid-js"
import type { Explorer } from "./explore.ts"
import { caption, evidence, pages, scopes, shortcut, views, type Lens, type Page, type Selection } from "./panel.ts"
import { cut, type Action, type Group, type Sidebar } from "./view.ts"

interface Choice { key: string; label: string; run: () => void; active?: boolean }
const letters = (n: number) => String.fromCharCode(65 + n)

/** The same command objects drive clicks and keys. Numeric work commands never run on another page. */
export function pageControls(context: Plugin.Context, x: Explorer, state: () => Sidebar | undefined, actions: () => Action[], press: (a: Action) => void, narrow: () => boolean, deploy: () => void) {
  const { theme, ui } = context
  const info = theme.text.feedback.info?.base ?? theme.text.base
  const page = () => x.panel().page
  const pic = x.picture
  const current = () => pic().diagram?.options[pic().option]
  const nav = (): Choice[] => (Object.keys(pages) as Page[]).filter(id => id !== "deploy" || state()?.deploy?.supported || state()?.branch?.startsWith("feature/") || page() === "deploy").map((id, i) => ({
    key: ["0", "b", "l", "m", "."][i],
    label: narrow() ? { werk: "Werk", btw: "/btw", visual: "Beeld", meer: "Meer", deploy: "Deploy" }[id] : pages[id],
    active: page() === id,
    run: id === "deploy" ? deploy : () => id === "visual" ? x.visual() : x.page(id),
  }))
  const answers = (): Choice[] => {
    const p = x.panel()
    const answer = x.answer()
    const choices: Choice[] = []
    if (answer) choices.push(
      { key: "1", label: "Doorvragen", run: () => void x.ask(undefined, answer) },
      { key: "2", label: "Visualiseer dit", run: () => void x.fromAnswer("overview") },
      { key: "3", label: "Vergelijk opties", run: () => void x.fromAnswer("options") },
      { key: "4", label: "Als concept in chat", run: () => void x.asDraft(answer) },
    )
    if (p.index > 0) choices.push({ key: "5", label: "Vorige", run: () => x.history(-1) })
    if (p.index + 1 < p.history.length) choices.push({ key: "6", label: "Volgende", run: () => x.history(1) })
    if (p.history.length) choices.push({ key: "7", label: "Wis vragen en beelden", run: () => {
      void ui.dialog.confirm({ title: "Wis vragen en beelden?", message: "Verwijder de zijvragen en beelden van deze sessie uit het geheugen." }).then((yes) => { if (yes) x.reset() })
    } })
    choices.push({ key: "8", label: "Open /btw van opencode", run: () => {
      ui.panel.close()
      setImmediate(() => context.keymap.dispatch("session.aside"))
    } })
    if (answer) choices.push({ key: "9", label: "Kopieer antwoord", run: () => {
      process.stdout.write(`\x1b]52;c;${Buffer.from(answer.text, "utf8").toString("base64")}\x07`)
      ui.toast.show({ message: "Kopieerverzoek naar je terminal gestuurd" })
    } })
    return choices
  }
  const scopeButtons = () => (Object.keys(scopes) as Selection["scope"][]).map((s, i) => ({
    key: String(i + 1), label: scopes[s], active: pic().selection.scope === s, run: () => void x.scope(s),
  }))
  const viewButtons = () => (Object.keys(views) as Lens[]).map((lens, i) => ({
    key: String(i + 5), label: views[lens], active: pic().lens === lens, run: () => x.lens(lens),
  }))
  const tools = (): Choice[] => [
    { key: "8", label: "Specificeer", run: () => void x.focus() },
    { key: "9", label: "Vraag hierover", run: () => void x.ask(undefined, undefined, pic()) },
    ...(!x.panel().pending && !pic().error && pic().facts ? [{ key: "z", label: "Als concept in chat", run: () => void x.asDraft(pic()) }] : []),
    ...(x.panel().back.length ? [{ key: "q", label: "Terug", run: x.back }] : []),
    ...(pic().focus || pic().origin ? [{ key: "y", label: "Zonder vraag", run: () => void x.clearFocus() }] : []),
  ]
  const controls = (): Choice[] => [
    ...nav(),
    ...(x.panel().pending ? [{ key: "-", label: "Antwoord negeren", run: x.cancel }] : []),
    ...(page() === "btw" ? answers() : page() === "visual" && state()?.repo ? [...scopeButtons(), ...viewButtons(), ...tools()] : []),
  ]
  const invoke = (key: string) => {
    const selected = controls().find((button) => button.key === key)
    if (selected) return selected.run()
    const a = shortcut(page(), actions(), key)
    if (a) press(a)
  }
  const Pick = (p: { list: Choice[] }) => (
    <box flexDirection="row" flexWrap="wrap">
      <For each={p.list}>{(b) => (
        <box onMouseUp={b.run} paddingRight={1}>
          <text fg={b.active ? info : theme.text.base}>{b.active ? <b>[{b.key} {b.label}]</b> : `[${b.key} ${b.label}]`}</text>
        </box>
      )}</For>
    </box>
  )
  const Row = (p: { group: Group; title?: string }) => (
    <Show when={actions().some((a) => a.group === p.group)}>
      <box flexDirection="column">
        <Show when={p.title}><text fg={theme.text.muted}>{p.title}</text></Show>
        <Pick list={actions().filter((a) => a.group === p.group).map((a) => ({ key: a.key!, label: a.label, run: () => press(a) }))} />
      </box>
    </Show>
  )
  const Pending = () => (
    <Show when={x.panel().pending?.page === page()}>
      <text fg={info}>● {x.panel().pending?.message}</text>
      <Pick list={controls().filter((b) => b.key === "-")} />
    </Show>
  )
  const Questions = () => (
    <box flexDirection="column" gap={1}>
      <box>
        <text fg={theme.text.muted}>Tussendoor · zoals /btw · de hoofdchat blijft ongemoeid</text>
        <Row group="btw" />
      </box>
      <Pending />
      <Show when={x.panel().error}><text fg={theme.text.feedback.error.base}>{x.panel().error}</text></Show>
      <Show when={x.answer()}>
        {(entry) => (
          <box flexDirection="column">
            <text fg={info}>{x.panel().index + 1}/{x.panel().history.length} · <b>{entry().question}</b></text>
            <Show when={entry().source}><text fg={theme.text.muted}>{entry().source}</text></Show>
            <text fg={theme.text.base}>{entry().text}</text>
          </box>
        )}
      </Show>
      <Pick list={answers()} />
      <text fg={theme.text.muted}>Alleen de laatste tien antwoorden blijven in dit paneel bewaard tot je opencode sluit.</text>
    </box>
  )
  const Diagram = () => (
    <Show when={pic().diagram}>
      {(d) => (
        <box flexDirection="column">
          <text fg={info}><b>{d().title}</b> · voorstel van het model</text>
          <Show when={d().options.length > 1}>
            <text fg={theme.text.muted}>← → kies een optie · er wordt niets uitgevoerd</text>
            <For each={d().options}>{(o, i) => (
              <box onMouseUp={() => x.choose(i())} flexDirection="column">
                <text fg={i() === pic().option ? info : theme.text.base}>{i() === pic().option ? "›" : " "} <b>{letters(i())} · {o.label}</b></text>
                <Show when={pic().lens === "options"}>
                  <text fg={theme.text.base}>{"  "}{o.steps.join(" → ")}</text>
                  <text fg={theme.text.base}>{"  "}<span style={{ fg: theme.text.feedback.success.base }}>+</span> {o.benefit}</text>
                  <text fg={theme.text.base}>{"  "}<span style={{ fg: theme.text.feedback.warning.base }}>!</span> {o.risk}</text>
                </Show>
              </box>
            )}</For>
          </Show>
          <Show when={current()}>
            {(item) => (
              <box flexDirection="column">
                <Show when={pic().lens === "overview"}>
                  <text fg={theme.text.base}>{item().steps.join(" → ")}</text>
                </Show>
                <Show when={pic().lens === "delta"}>
                  <text fg={theme.text.muted}>Voor   {item().before.join(" → ") || "onbekend"}</text>
                  <text fg={theme.text.base}>Na     {item().after.join(" → ") || "onbekend"}</text>
                </Show>
                <Show when={item().detail}><text fg={theme.text.base}>{letters(pic().option)} · {item().detail}</text></Show>
              </box>
            )}
          </Show>
        </box>
      )}
    </Show>
  )
  const Visual = () => (
    <Show when={state()?.repo} fallback={<text fg={theme.text.muted}>Open een Git-repo om de oplossing of bestanden te visualiseren.</text>}>
      <box flexDirection="column" gap={1}>
        <box flexDirection="column">
          <text fg={theme.text.muted}>Wat wil je zien?</text>
          <Pick list={scopeButtons()} />
          <text fg={theme.text.muted}>Hoe wil je het zien?</text>
          <Pick list={viewButtons()} />
        </box>
        <box flexDirection="column">
          <text fg={info}><b>{caption(pic())}</b></text>
          <Show when={pic().origin}><text fg={theme.text.muted}>Uit Tussendoor · {cut(pic().origin?.question, 120)}</text></Show>
          <Show when={pic().focus}><text fg={theme.text.base}>Focus · {pic().focus}</text></Show>
          <Pick list={tools()} />
        </box>
        <Pending />
        <Show when={pic().error}><text fg={theme.text.feedback.error.base}>{pic().error}</text></Show>
        <Diagram />
        <Show when={pic().facts}>
          {(facts) => (
            <box flexDirection="column">
              <text fg={theme.text.muted}>Uit de lokale bestanden · statische analyse</text>
              <For each={evidence(facts(), pic().lens)}>{(group) => (
                <box flexDirection="column">
                  <box onMouseUp={() => {
                    if (pic().selection.scope === "chain" && facts().repos.some((r) => r.name === group.name)) void x.scope("repo", group.name)
                    else if (pic().selection.scope === "repo") void x.scope("item", pic().selection.repos?.[0])
                  }}>
                    <text fg={theme.text.base}><b>{group.name}</b>
                      <span style={{ fg: theme.text.muted }}>{pic().selection.scope === "repo" ? " · kies onderdeel ›" : pic().selection.scope === "chain" && facts().repos.some((r) => r.name === group.name) ? " · open repo ›" : ""}</span>
                    </text>
                  </box>
                  <For each={group.lines}>{(line) => <text fg={theme.text.base}>{line}</text>}</For>
                </box>
              )}</For>
            </box>
          )}
        </Show>
      </box>
    </Show>
  )
  const Navigation = () => <Pick list={nav()} />
  const Work = () => <Row group="werk" />
  const More = () => (
    <box flexDirection="column" gap={1}>
      <Row group="gesprek" title="Gesprek" />
      <Row group="leren" title="Leren en uitleg" />
      <Row group="openen" title="Openen" />
      <Row group="instellen" title="Instellingen" />
    </box>
  )
  return { Navigation, Questions, Visual, Work, More, invoke }
}
