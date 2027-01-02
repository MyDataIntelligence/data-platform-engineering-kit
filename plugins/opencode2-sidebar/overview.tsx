/** @jsxImportSource @opentui/solid */
import type { Plugin } from "@opencode/plugin/tui"
import { createMemo, createSignal, For, Show } from "solid-js"
import { composerParts, type ChatBudget, type overview } from "./summary.ts"
import { cut, type Criterion, type Tone } from "./view.ts"

type Overview = ReturnType<typeof overview>
export function overviewControls(context: Plugin.Context, color: (t: Tone) => Plugin.Context["theme"]["text"]["base"]) {
  const { theme } = context
  const muted = theme.text.muted
  const plain = theme.text.base
  const link = color("info")
  const Meter = (p: { parts: NonNullable<ChatBudget["progress"]>; tone: Tone }) => (
    <text fg={muted} wrapMode="none"><span style={{ fg: color(p.tone) }}>{p.parts.filled}</span>{p.parts.rest}</text>
  )
  const Progress = (p: { info: Overview; open: () => void; full?: boolean; detail: (c: Criterion) => void }) => (
    <Show when={p.info.progress}>
      <box paddingTop={1} flexDirection="column" maxWidth={36}>
        <box onMouseUp={p.open} flexDirection="column">
          <box flexDirection="row" justifyContent="space-between">
            <text fg={plain}><b>{p.info.todo ? "Chattaken" : p.full ? "Criteria" : "Voortgang"}</b></text><text fg={plain}>{p.info.count}</text>
          </box>
          <Meter parts={p.info.progress!} tone="success" />
          <Show when={p.info.todo}>{t => (
            <text fg={muted}>{t().open} open · {t().waiting} wachtend</text>
          )}</Show>
        </box>
        <For each={p.full ? [] : p.info.shown}>{c => (
          <box onMouseUp={() => p.detail(c)}>
            <text fg={plain} wrapMode="none">
              <span style={{ fg: color(c.result === "pass" ? "success" : c.result === "fail" ? "error" : "muted") }}>{c.result === "pass" ? "✓" : c.result === "fail" ? "✗" : "○"}</span>
              {" "}{cut(c.text, 34)}
            </text>
          </box>
        )}</For>
        <Show when={!p.full && p.info.hidden}>
          <box onMouseUp={p.open}><text fg={link}>+ {p.info.hidden} in overzicht</text></box>
        </Show>
      </box>
    </Show>
  )
  const timeOf = (at?: string) => {
    if (!at || !Number.isFinite(Date.parse(at))) return ""
    const date = new Date(at)
    const format = date.toDateString() === new Date().toDateString()
      ? date.toLocaleTimeString("nl-NL", { hour: "2-digit", minute: "2-digit" })
      : date.toLocaleDateString("nl-NL")
    return " · " + format
  }
  const Chats = (p: { inline?: boolean; stopped?: boolean; exit: () => void; start: (transfer: boolean) => void }) => (
    <box paddingTop={1} flexDirection={p.inline ? "row" : "column"} gap={p.inline ? 2 : 0} flexWrap="wrap">
      <box onMouseUp={() => p.start(false)}><text fg={link}>+ Nieuw gesprek (leeg)</text></box>
      <Show when={!p.stopped}><box onMouseUp={() => p.start(true)}><text fg={link}>↗ Verder met overdracht</text></box></Show>
      <box onMouseUp={p.exit}><text fg={p.stopped ? link : color("warning")}>{p.stopped ? "▷ Hervat gesprek" : "■ Stop gesprek"}</text></box>
    </box>
  )
  const Budget = (p: { budget?: ChatBudget; edit: () => void }) => (
    <box paddingTop={1} flexDirection="column" maxWidth={36} onMouseUp={p.edit}>
      <box flexDirection="row" justifyContent="space-between">
        <text fg={plain}><b>Chatbudget</b></text>
        <text fg={link}>{p.budget ? "[Wijzig]" : "[Instellen]"}</text>
      </box>
      <Show when={p.budget}>{b => (
        <>
          <box flexDirection="row" justifyContent="space-between" gap={1}>
            <text fg={plain} wrapMode="none" truncate flexShrink={1}>{b().line}</text>
            <text fg={color(b().tone)} flexShrink={0}>{b().share}</text>
          </box>
          <Show when={b().progress}><Meter parts={b().progress!} tone={b().tone} /></Show>
          <Show when={b().source}><text fg={muted}>{b().source}{timeOf(b().at)}</text></Show>
        </>
      )}</Show>
    </box>
  )
  const Composer = (p: { info: Overview; columns: number; exit: () => void; inspect: () => void; open: () => void; start: (transfer: boolean) => void; deploy: () => void; button: { label: string; tone: Tone } }) => {
    const [width, setWidth] = createSignal(0)
    const available = () => width() || p.columns - 4
    const parts = createMemo(() => composerParts(p.info, available(), p.button.label))
    return (
      <Show when={p.info.issue?.kind !== "waiting"}>
        <box flexDirection="row" alignItems="center" width="100%" gap={1} height={1}
          onSizeChange={function () { setWidth(this.width) }}>
          <box flexDirection="row" flexGrow={1} flexShrink={1} minWidth={0}>
            <box flexShrink={1} minWidth={0} onMouseUp={p.inspect}>
              <text wrapMode="none" truncate fg={plain}>
                <span style={{ fg: color(p.info.primary.tone) }}>{p.info.primary.mark}</span>{" "}{parts().status}
              </text>
            </box>
            <Show when={parts().extra}>{label => (
              <box onMouseUp={p.open}><text fg={plain} wrapMode="none">{label()}</text></box>
            )}</Show>
          </box>
          <box flexShrink={0} onMouseUp={p.open}><text fg={link}>{parts().menu}</text></box>
          <box flexShrink={0} onMouseUp={() => p.start(false)}><text fg={link}>{parts().fresh}</text></box>
          <box flexShrink={0} onMouseUp={() => p.start(true)}><text fg={link}>{parts().transfer}</text></box>
          <box flexShrink={0} onMouseUp={p.deploy}><text fg={color(p.button.tone)}>{parts().deploy}</text></box>
          <Show when={parts().stop}><box flexShrink={0} onMouseUp={p.exit}><text fg={color("warning")}>{parts().stop}</text></box></Show>
        </box>
      </Show>
    )
  }
  return { Progress, Budget, Composer, Chats }
}
