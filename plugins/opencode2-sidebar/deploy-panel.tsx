/** @jsxImportSource @opentui/solid */
import type { Plugin } from "@opencode/plugin/tui"
import type { ScrollBoxRenderable } from "@opentui/core"
import type { InspectCode } from "./deploy-review.ts"
import { createMemo, For, Show } from "solid-js"
import { deployActions, display, mode, pipelineInfo, safeSha, shortSha, shownRun, source, stateLabel, stateTone, type DeployView } from "./deploy.ts"
import type { Tone } from "./view.ts"

const time = (s?: string) => s && Number.isFinite(Date.parse(s)) ? new Date(s).toLocaleString("nl-NL") : ""
const duration = (start?: string, end?: string) => {
  const ms = start && end ? Date.parse(end) - Date.parse(start) : NaN
  return Number.isFinite(ms) && ms >= 0 ? " · " + (ms / 1000).toFixed(1) + " s" : ""
}

/** A scrollable inspection precedes the separate trust confirmation. Escape closes without saving. */
export function codeInspection(context: Plugin.Context, color: (t: Tone) => Plugin.Context["theme"]["text"]["base"]): InspectCode | undefined {
  // OpenCode 2.6.1 has no workspace trust API. Respect restricted host options when provided.
  if (context.options?.restricted === true || context.options?.trusted === false) return
  const dialog = context.ui.dialog
  return sections => new Promise(resolve => {
    let scroll: ScrollBoxRenderable | undefined
    const next = () => {
      resolve(true)
      dialog.clear()
    }
    dialog.show(() => {
      context.keymap.layer(() => ({
        mode: "global", priority: 100,
        commands: [
          { id: "dpek.review.next", title: "dpek: naar bevestiging", bind: "v", run: next },
          { id: "dpek.review.pageup", bind: "pageup", run: () => scroll?.scrollBy(-0.9, "viewport") },
          { id: "dpek.review.pagedown", bind: "pagedown", run: () => scroll?.scrollBy(0.9, "viewport") },
        ],
      }))
      return (
        <box flexDirection="column" gap={1} paddingLeft={1} paddingRight={1}>
          <box flexDirection="column">
            <text fg={color("base")}><b>Controle vóór lokaal gebruik</b></text>
            <text fg={color("warning")}>Controleer code, imports en pakketten. Ze draaien met jouw rechten, zonder sandbox.</text>
          </box>
          <scrollbox ref={el => { scroll = el }} height={Math.min(26, Math.max(5, context.renderer.height - 16))} focused>
            <For each={sections}>{section => (
              <box flexDirection="column" paddingBottom={1}>
                <text fg={color(section.warning ? "warning" : "info")}><b>{section.title}</b></text>
                <For each={section.lines}>{line => <text fg={color("base")}>{line}</text>}</For>
              </box>
            )}</For>
          </scrollbox>
          <box flexDirection="row" flexWrap="wrap" gap={1}>
            <text fg={color("muted")}>↑↓ scroll</text>
            <box onMouseUp={() => dialog.clear()}><text fg={color("base")}>[esc Terug]</text></box>
            <box onMouseUp={next}><text fg={color("info")}>[v Verder]</text></box>
          </box>
        </box>
      )
    }, () => resolve(false))
    dialog.set({ size: "large", centered: true })
  })
}

/** Same page for a worker launched here, by another editor or by a push. No row starts its own process. */
export function deployPanel(context: Plugin.Context, color: (t: Tone) => Plugin.Context["theme"]["text"]["base"]) {
  const muted = color("muted")
  const text = color("base")
  const error = color("error")
  const warning = color("warning")
  return (p: { view: DeployView; invoke: (key: string) => void }) => {
    const run = () => shownRun(p.view)
    const plan = () => p.view.plan
    const details = () => plan() ?? run()
    const target = () => details() ?? p.view.target
    const pipeline = createMemo(() => pipelineInfo(details()))
    const remaining = () => pipeline().remaining
    const actions = () => deployActions(p.view)
    return (
      <box flexDirection="column" gap={1}>
        <box flexDirection="column">
          <text fg={text}><b>{p.view.previous ? "Historie" : plan() ? "Plan" : "Deploy"}</b>{target() ? " · " + display(target()?.repo) + " · " + display(target()?.branch) : ""}</text>
          <Show when={details()?.kind !== "ci" && details()?.kind !== "template"}>
            <text fg={text}>{display(target()?.workspace) || "Geen workspace bevestigd"}</text>
            <Show when={target()?.workspaceId}><text fg={muted}>{display(target()?.workspaceId)}</text></Show>
          </Show>
          <Show when={pipeline().targetBranch}>{branch => <text fg={text}>Doelbranch · {branch()}</text>}</Show>
          <Show when={!plan() && !p.view.stale && run()}>{r => (
            <box>
              <text fg={r().state === "succeeded" && remaining().length ? warning : color(stateTone(r().state))}><b>{mode(r())} · {stateLabel(r().state)}</b>{r().current ? ` · stap ${r().current}/${r().steps.length}` : ""}</text>
              <Show when={r().current}>{n => <text fg={text}>{display(r().steps[n() - 1]?.name)}</text>}</Show>
              <text fg={text}>{source(r())} · {shortSha(r().snapshot)}</text>
              <Show when={pipeline().alternate}>{file => <text fg={text}>Deze run · {file()}</text>}</Show>
              <text fg={muted}>{r().id}{r().buildId ? " · build " + r().buildId : ""} · {time(r().started)}{duration(r().started, r().finished)}</text>
              <Show when={r().pushed && r().state === "failed"}><text fg={warning}>Push geslaagd, deployment mislukt.</text></Show>
              <Show when={r().error}><text fg={error}>{display(r().error)}</text></Show>
              <Show when={r().partial}><text fg={warning}>Controleer wat al is geschreven en of extern werk nog loopt.</text></Show>
              <Show when={p.view.cancelling?.id === r().id && p.view.cancelling?.message}>{msg => <text fg={warning}>{msg()}</text>}</Show>
            </box>
          )}</Show>
          <Show when={plan() || !run()}><text fg={muted}>Snapshot · {shortSha(target()?.snapshot)}</text></Show>
          <Show when={plan() && p.view.alternate}>{file => <text fg={text}>Eenmalig · {file()}</text>}</Show>
          <Show when={p.view.review === "saved"}><text fg={color("success")}>Controle opgeslagen. Nog geen run gestart.</text></Show>
          <Show when={p.view.review === "declined" && !p.view.error}>
            <text fg={warning}>Nog niet vertrouwd. {p.view.alternate ? "Kies de YAML opnieuw via [y]." : "Bekijk het plan opnieuw via [1 Preview]."}</text>
          </Show>
          <Show when={!p.view.stale && remaining().length > 0}>
            <text fg={warning}>Nog online · {remaining().length} · {pipeline().remainingSummary}</text>
          </Show>
          <Show when={p.view.stale}><text fg={warning}>Geen actuele status. Ververs om door te gaan.</text></Show>
          <Show when={!p.view.stale && !plan() && !p.view.previous && pipeline().alternate && p.view.target?.supported && actions().some(a => a.key === "2")}>
            <text fg={muted}>Nieuwe acties 1–4 · standaardpipeline</text>
          </Show>
          <Show when={!p.view.stale && !plan() && p.view.target && !p.view.target.supported && actions().some(a => a.key === "y")}>
            <text fg={warning}>Geen standaardpipeline. Kies een ander YAML-bestand.</text>
          </Show>
          <Show when={p.view.error || (!plan() && (p.view.target?.supported || !p.view.target?.branch.startsWith("feature/")) && p.view.target?.issue) || (!plan() && p.view.compatibility)}>{msg => <text fg={error}>{display(msg())}</text>}</Show>
          <Show when={p.view.pending || p.view.checking}><text fg={color("info")}>{p.view.pending || "Controleer compatibiliteit"}…</text></Show>
        </box>
        <box flexDirection="row" flexWrap="wrap">
          <For each={actions()}>{a => (
            <box paddingRight={1} onMouseUp={() => p.invoke(a.key)}>
              <text fg={p.view.pending ? muted : ["9", "c"].includes(a.key) ? warning : color("info")}>[{a.key} {a.label}]</text>
            </box>
          )}</For>
        </box>
        <Show when={!p.view.stale}><Show when={p.view.log?.id === run()?.id && p.view.log} fallback={
          <box flexDirection="column" gap={1}>
            <Show when={details()}>{v => (
              <box flexDirection="column">
                <Show when={pipeline().name || pipeline().route.length}>
                  <text fg={text}><b>Pipeline-YAML</b>{[pipeline().kind, pipeline().name].filter(Boolean).map(s => " · " + s).join("")}</text>
                  <For each={pipeline().route}>{line => <text fg={text}>{line}</text>}</For>
                </Show>
                <Show when={pipeline().refs.length}>
                  <text fg={text}><b>Branches</b></text>
                  <For each={pipeline().refs}>{r => <text fg={r.temporary ? color("info") : text}>{r.summary}</text>}</For>
                  <Show when={pipeline().refs.some(r => r.temporary)}>
                    <text fg={muted}>Nieuwe acties gebruiken weer de refs uit YAML.</text>
                  </Show>
                </Show>
                <Show when={plan() && !p.view.alternate}><text fg={muted}>Lokaal gebruikt de werkmap op schijf. Online start een nieuwe run op de remote commit.</text></Show>
                <Show when={plan() && p.view.alternate}><text fg={muted}>De standaardpipeline blijft ongewijzigd.</text></Show>
                <For each={v().issues?.filter(issue => p.view.review !== "declined" && issue !== run()?.error && issue !== p.view.error)}>{line => <text fg={error}>{display(line)}</text>}</For>
                <For each={pipeline().warnings}>{line => <text fg={warning}>{line}</text>}</For>
              </box>
            )}</Show>
            <Show when={details()}>{item => (
              <>
                <box flexDirection="column">
                  <Show when={item().baseline}><text fg={muted}>{pipeline().baselineLabel} · {shortSha(item().baseline)}</text></Show>
                  <For each={Object.entries(item().dependencies ?? {}).filter(([name]) => !item().refs?.some(r => r.alias === name))}>{([name, sha]) => <text fg={muted}>{display(name)} · {shortSha(sha)}</text>}</For>
                </box>
                <box flexDirection="column">
                  <For each={item().steps}>{s => (
                    <box flexDirection="column">
                      <text fg={text}><span style={{ fg: color(stateTone(s.status)) }}>{s.index} · {stateLabel(s.status)}</span> {display(s.name)}{duration(s.started, s.finished)}</text>
                      <text fg={muted}>{[s.level, s.file, s.script].map(display).filter(Boolean).join(" · ")}</text>
                      <Show when={s.reason}><text fg={color(stateTone(s.status))}>{display(s.reason)}</text></Show>
                      <Show when={s.diagnostic && Number.isSafeInteger(s.diagnostic.line)}><text fg={error}>Regel {s.diagnostic?.line} · {display(s.diagnostic?.message)}</text></Show>
                    </box>
                  )}</For>
                </box>
                <Show when={item().changes?.length}>
                  <box flexDirection="column">
                    <text fg={text}>Wijzigingen · {item().changes?.length}</text>
                    <For each={item().changes}>{line => <text fg={text}>{display(line)}</text>}</For>
                  </box>
                </Show>
                <Show when={safeSha(item().snapshot)}><text fg={muted}>Snapshot · {item().snapshot}</text></Show>
                <Show when={pipeline().refs.length}>
                  <box flexDirection="column">
                    <text fg={text}><b>Refs per repo</b></text>
                    <For each={pipeline().refs}>{r => <For each={r.lines}>{(line, i) => <text fg={i() ? muted : text}>{line}</text>}</For>}</For>
                  </box>
                </Show>
                <Show when={remaining().join(" · ").length > 64}>
                  <box flexDirection="column">
                    <text fg={warning}>Nog online · alle controles</text>
                    <For each={remaining()}>{line => <text fg={text}>· {line}</text>}</For>
                  </box>
                </Show>
                <For each={pipeline().notes}>{line => <text fg={muted}>{line}</text>}</For>
              </>
            )}</Show>
          </box>
        }>{log => (
          <box flexDirection="column">
            <text fg={muted}>{log().step ? "Foutlog stap " + log().step : "Log"} · {log().lines.length ? "nieuwste bovenaan" : "Nog geen logregels."}</text>
            <For each={log().lines.slice().reverse()}>{line => <text fg={text}>{display(line)}</text>}</For>
          </box>
        )}</Show></Show>
      </box>
    )
  }
}
