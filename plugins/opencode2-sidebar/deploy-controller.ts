import type { Plugin } from "@opencode/plugin/tui"
import { stat } from "node:fs/promises"
import { isAbsolute } from "node:path"
import { changed, deployActions, deployRead, devOpsLink, display, firstFailure, live, mode, pipelineChoices, safeSha, safeWorkspace, shortSha, shownRun, stateLabel, unavailable, validPlan, validRun, validStatus, type Cli, type DeployPlan, type DeployRun, type DeployStatus, type DeployView, type PipelineCatalog } from "./deploy.ts"
import { validSession } from "./summary.ts"
import { reviewCode, type InspectCode } from "./deploy-review.ts"
import { cut } from "./view.ts"

interface Host {
  ui: Plugin.Context["ui"]
  cli: Cli
  inspectCode?: InspectCode
  current: (dir: string, session: string) => boolean
  visible: (session: string, push?: boolean) => boolean
  show: (view: DeployView) => void
  link: (url: string) => void
  advice: (dir: string, session: string) => Promise<void>
  branches: (dir: string, session: string) => Promise<void>
  draft: (session: string, text: string, fix: boolean) => Promise<void>
  commit: (session: string, args: string) => Promise<void>
  refresh: () => void
}

interface Focus {
  dir: string
  session: string
  branch?: string
  readAt: number
  marker?: number
  checked?: number
}

const CHECK_MS = 30 * 60_000
const POLL_MS = 3_000
const tail = ["--tail", "60"]
const problem = (e: unknown) => e instanceof Error ? display(e.message) || unavailable : unavailable
const historyTime = (when: string) => Number.isFinite(Date.parse(when)) ? new Date(when).toLocaleTimeString("nl-NL", {
  hour: "2-digit", minute: "2-digit", second: "2-digit",
}) : "—"
const ref = (r: DeployRun) => ["--id", r.id]
const targetName = (s: DeployStatus | DeployPlan | DeployRun) => [s.branch, s.workspace].filter(Boolean).map(display).join("\n")
const wrongTarget = (s: Focus, r: DeployStatus | DeployPlan, was?: DeployStatus) =>
  (s.branch && r.branch !== s.branch) || (was && (was.repo !== r.repo || was.branch !== r.branch || (was.workspace && r.workspace !== was.workspace)))
const marker = async (path?: string) => {
  if (typeof path !== "string" || !isAbsolute(path) || /^[/\\]{2}/.test(path) || !/[/\\]dpek[/\\]deploy[/\\]updated$/.test(path)) return
  return stat(path).then(s => s.mtimeMs, () => 0)
}

/** The visible tab has one controller. A new session or branch abandons in-flight UI reads, never the CLI worker. */
export function deployment(host: Host) {
  let scope: Focus | undefined
  let view: DeployView = {}
  let timer: ReturnType<typeof setTimeout> | undefined
  let revision = 0
  let focused = true
  const here = (s: Focus) => scope === s && host.current(s.dir, s.session)
  const set = (patch: Partial<DeployView>) => host.show(view = {
    ...view, ...(Object.hasOwn(patch, "plan") || (patch.error && view.review === "saved") ? { review: undefined } : {}), ...patch,
  })
  const schedule = (delay = POLL_MS, fresh = false) => {
    clearTimeout(timer)
    if (focused && scope && !view.pending && (view.target?.supported || live(view.target?.run) ||
      (view.target?.updated && view.target.branch.startsWith("feature/")))) timer = setTimeout(() => void poll(fresh), delay)
  }
  const status = (s: Focus, args: string[] = ["status"]) => deployRead<DeployStatus>(host.cli, s.dir, args).then(result => {
    const issue = display(result?.issue)
    if (!validStatus(result)) throw new Error(issue || unavailable)
    if (wrongTarget(s, result, view.target)) {
      if (here(s)) host.refresh()
      throw new Error(changed)
    }
    // Looking up one run can succeed even on a branch without the default pipeline.
    const specific = args[0] !== "status" || args.includes("--id")
    return specific && view.target?.supported === false ? { ...result, supported: false, issue: view.target.issue } : result
  })
  const plan = async (s: Focus, args: string[]) => {
    const p = await deployRead<DeployPlan>(host.cli, s.dir, args)
    if (!validPlan(p)) throw new Error(unavailable)
    if (wrongTarget(s, p, view.target)) throw new Error(changed)
    return p
  }
  // Only retry a read. A timeout after queueing can still mean that Azure accepted the run.
  const previewPlan = async (s: Focus, key: string, args: string[], current: () => boolean) => {
    if (key === "5") return plan(s, ["doctor"])
    let message: string | undefined
    try {
      const preview = await plan(s, [...args, "--dry-run"])
      message = preview.issues.find(issue => issue.includes("--definition"))
      if (!message || key !== "4" || args.includes("--definition")) return preview
    } catch (e) {
      message = problem(e)
      if (key !== "4" || !message.includes("--definition") || args.includes("--definition")) throw e
    }
    if (!current()) return
    const choice = (await host.ui.dialog.prompt({ title: "Kies de DevOps-pipeline", description: display(message), placeholder: "Nummer van de definitie" }))?.trim()
    if (!choice || !current()) return
    if (!/^[1-9]\d{0,9}$/.test(choice)) throw new Error("Vul het nummer van de pipeline in.")
    args.push("--definition", choice)
    return plan(s, [...args, "--dry-run"])
  }
  const receive = (next: DeployStatus) => {
    const log = view.log && !view.log.step && next.run?.id === view.log.id && Array.isArray(next.run.lines) ? { id: view.log.id, lines: next.run.lines } :
      view.previous || next.run?.id === view.log?.id ? view.log : undefined
    const switched = next.run?.id !== view.target?.run?.id || next.supported !== view.target?.supported
    const cancelling = !switched && live(next.run) ? view.cancelling : undefined
    set({ target: next, cancelling, log, error: undefined, stale: undefined, ...(switched ? { plan: undefined, alternate: undefined, compatibility: undefined } : {}) })
  }
  // An idle repo only needs a local stat for deployments started elsewhere. No shell, API or scripts for compatibility.
  const poll = async (fresh = false) => {
    const s = scope
    if (!s || !here(s) || !focused || view.pending) return
    const id = ++revision
    const current = () => here(s) && id === revision && focused
    const started = Date.now()
    let delay = POLL_MS
    let reread = false
    try {
      const stamp = await marker(view.target?.updated)
      if (!current()) return
      const updated = s.marker === undefined ? stamp !== undefined && stamp >= s.readAt : stamp !== s.marker
      if (fresh || updated || live(view.target?.run)) {
        const run = view.target?.run
        const follow = run && view.log?.id === run.id && host.visible(s.session) && !view.previous && live(run)
        const next = await status(s, ["status", ...(follow ? [...ref(run), ...tail] : [])])
        if (!current()) return
        if (follow && next.run?.id !== run.id) throw new Error(changed)
        // A second editor may already have started a successor while the log was pinned to this ID.
        reread = !!follow && !live(next.run)
        receive(next)
      }
      s.marker = stamp
      if (view.target?.supported && !live(view.target.run) && (!s.checked || Date.now() - s.checked >= CHECK_MS)) {
        s.checked = Date.now()
        set({ checking: true })
        const result = await plan(s, ["inspect"])
        if (current()) set({ compatibility: result.issues[0], ...(!view.target.run && !view.plan && !view.previous ? { plan: result } : {}) })
      }
    } catch (e) {
      if (current()) set({ error: problem(e), stale: true })
      delay = 15_000
    } finally {
      if (current()) {
        if (view.checking) set({ checking: false })
        schedule(Math.min(60_000, Math.max(delay, 2 * (Date.now() - started))), reread)
      }
    }
  }
  const attach = (dir: string, session: string, branch?: string, initial?: DeployStatus, readAt = Date.now()) => {
    if (scope?.dir === dir && scope.session === session && scope.branch === branch) {
      if (!view.target && validStatus(initial) && !wrongTarget(scope, initial)) {
        scope.readAt = readAt
        receive(initial)
        schedule(400)
      }
      return
    }
    clearTimeout(timer)
    revision++
    scope = session && validSession(session) ? { dir, session, branch, readAt } : undefined
    host.show(view = {})
    if (scope && validStatus(initial) && !wrongTarget(scope, initial)) {
      receive(initial)
      schedule(400)
    } else if (scope && initial?.issue) set({ error: display(initial.issue) })
  }
  const focus = (on: boolean) => {
    if (on === focused) return
    focused = on
    if (!view.pending) {
      revision++
      if (view.checking) set({ checking: false })
    }
    schedule(400, true)
  }

  type Decision = {
    s: Focus
    current: () => boolean
    confirm: (title: string, message: string, label: string) => Promise<boolean>
    apply: (args: string[]) => Promise<void>
  }

  const pushChanges = async ({ s, current, confirm }: Decision, target: DeployStatus, markerCommit: boolean) => {
    if (!target.supported) return await host.commit(s.session, "--push")
    if (!safeWorkspace(target.workspace)) throw new Error(target.issue || "Onbekend doel. Open Deploy en controleer de workspace.")
    const answer = await host.ui.dialog.select<string>({
      title: "Push · " + display(target.branch),
      placeholder: display(target.workspace),
      options: [
        { title: "Annuleren", value: "stop", description: "Geen wijzigingen · " + display(target.workspace) },
        { title: "Push + lokale deploy", value: "local", description: "[skip ci] · vanaf deze pc" },
        { title: "Push + online deploy", value: "online", description: "Run volgen in Azure DevOps" },
      ],
    })
    if (!current() || !["local", "online"].includes(answer ?? "")) return
    const extra = markerCommit ? " Als een marker nodig is, mag DPEK een lege markercommit maken." : ""
    if (answer === "local" && !await confirm("Push + lokale deploy?", targetName(target) +
      "\n\nJe pusht naar Azure DevOps. Daarna publiceert deze pc de gepushte commit in de Fabric-workspace hierboven." +
      "\nOok eerder gecommitteerde verwijderingen kunnen meegaan." +
      "\n\n[skip ci] kan alle gewone CI-triggers onderdrukken. PR-controles kunnen wel starten." + extra, "Push en deploy")) return
    const latest = await status(s)
    if (!current()) return
    if (!latest.supported || latest.snapshot !== target.snapshot || latest.run?.id !== target.run?.id) throw new Error(changed)
    await host.commit(s.session, answer === "online" ? "--push --deploy online" :
      `--push --deploy local --confirm-workspace "${target.workspace}"` + (markerCommit ? " --marker-commit" : ""))
  }

  const history = async ({ s, current }: Decision) => {
    const { runs } = await deployRead<{ runs: DeployRun[] }>(host.cli, s.dir, ["history"])
    if (!current()) return
    if (!Array.isArray(runs) || !runs.every(validRun)) throw new Error(unavailable)
    const options = runs.filter(row => row.branch === view.target?.branch && row.repo === view.target?.repo && row.workspace === view.target?.workspace)
    if (!options.length) return void host.ui.toast.show({ message: "Geen runs op deze branch." })
    const pick = await host.ui.dialog.select({
      title: "Historie · " + display(view.target?.branch),
      options: options.map(row => ({
        title: `${historyTime(row.started)} · ${mode(row)} · ${stateLabel(row.state)} · ${shortSha(row.snapshot)}`,
        description: display(row.started).slice(0, 10) + " · " + row.id, value: row.id,
      })),
    })
    const row = options.find(row => row.id === pick)
    if (!row || !current()) return
    const selected = await status(s, ["status", ...ref(row)])
    if (!current()) return
    if (selected.run?.id !== pick) throw new Error(changed)
    const latest = pick === view.target?.run?.id
    if (latest) receive(selected)
    set({ previous: latest ? undefined : selected.run, plan: undefined, log: undefined })
  }

  const launch = async ({ s, current, confirm, apply }: Decision, key: string, yaml?: string, definition?: number) => {
    const online = key === "4" || !!definition
    const args = [...(online ? ["--remote"] : []), ...(definition ? ["--definition", String(definition)] : []), ...(yaml ? ["--yaml", yaml] : [])]
    let preview = await previewPlan(s, key, args, current)
    if (!preview || !current()) return
    if (yaml && [preview.yaml, preview.pipeline?.yaml].some(path => path && path !== yaml)) throw new Error(changed)
    if (definition && preview.pipeline && preview.pipeline.definition !== definition) throw new Error(changed)
    const number = args.includes("--definition") ? " · definitie " + args[args.indexOf("--definition") + 1] : ""
    const alternate = yaml ? yaml + number : undefined
    if (!online && key !== "5" && preview.reviewRequired === true) {
      const result = await reviewCode(host, s.dir, preview, current)
      if (!current()) return
      if (result === "declined") {
        set({ plan: preview, review: "declined", alternate, log: undefined })
        return
      }
      if (result) {
        set({ plan: result, review: "saved", alternate, log: undefined, compatibility: undefined })
        return
      }
    }
    if (key === "3" && !online && preview.scopeStatus === "estimate" && preview.supported && !preview.issues.length &&
        preview.kind !== "ci" && !preview.notes.some(note => note.startsWith("No active write step."))) {
      const verified = await plan(s, ["doctor", ...args])
      if (!current()) return
      if (verified.snapshot !== preview.snapshot || verified.yaml !== preview.yaml || verified.workspace !== preview.workspace ||
          verified.repo !== preview.repo || verified.branch !== preview.branch || !verified.issues.length && verified.scopeStatus !== "verified") throw new Error(changed)
      preview = verified
    }
    set({ plan: preview, alternate, log: undefined })
    if (key === "1" || key === "5") return
    if (preview.kind === "template") throw new Error("Dit is een template. Kies een pipeline om te starten.")
    if (!preview.supported || !safeSha(preview.snapshot)) throw new Error("Geen vaste snapshot. Controleer het plan en de diagnose.")
    if (preview.issues.length || preview.reviewRequired) throw new Error(preview.issues[0] || unavailable)
    const path = alternate ?? (display(preview.yaml || preview.route?.[0]) + number)
    const ci = preview.kind === "ci"
    const branch = preview.targetBranch ? "Doelbranch · " + display(preview.targetBranch) : ""
    const goal = [ci ? display(preview.branch) : targetName(preview), branch, path, alternate || online ? preview.snapshot : shortSha(preview.snapshot)].filter(Boolean).join("\n")
    const onlyChecks = key === "3" && (ci || preview.notes.some(note => note.startsWith("No active write step.")))
    if (key === "2" || onlyChecks) {
      const notice = onlyChecks ? "Dit plan heeft geen schrijfstap. " : ""
      const more = preview.remaining?.length ? "\nNog online · " + preview.remaining.length + " controles" : ""
      if (await confirm(ci ? "CI lokaal valideren?" : "Werkmap valideren?", goal + "\n" + notice + "Voert de validators uit in een aparte kopie. Geen publicatie." + more, "Valideer")) {
        await apply(["validate", ...args, "--expect-snapshot", preview.snapshot])
      }
      return
    }
    if (!online && !safeWorkspace(preview.workspace)) throw new Error("Geen veilig bevestigd doel. Controleer de workspace.")
    const scope = !online && preview.scopeFingerprint ? ["--expect-scope", preview.scopeFingerprint] : []
    const removals = preview.removals ?? []
    const risk = removals.length ? `\nControleer verwijderingen (${removals.length}) · ${removals.slice(0, 3).map(display).join(", ")}${removals.length > 3 ? " …" : ""}` : ""
    const effect = online ? "Start op de Azure DevOps-server één run voor de remote commit. Dit kan agenttijd kosten." :
      `Schrijft naar Fabric (${preview.changes?.length ?? 0} wijzigingen). Geen commit of push.` +
      (scope.length ? risk : "\nOok eerder gecommitteerde verwijderingen kunnen meegaan.")
    if (await confirm(online ? "Online starten?" : "Lokaal deployen?", goal + "\n\n" + effect, "Start")) {
      await apply([...args, "--expect-snapshot", preview.snapshot, ...(!online ? ["--confirm-workspace", preview.workspace!, ...scope] : [])])
    }
  }

  const choosePipeline = async (task: Decision) => {
    const catalog = await deployRead<PipelineCatalog>(host.cli, task.s.dir, ["pipelines"])
    const { files, pipelines, issue } = catalog
    if (!task.current()) return
    if (!Array.isArray(files) || !Array.isArray(pipelines)) throw new Error(unavailable)
    const choices = pipelineChoices(catalog)
    if (!choices.length) throw new Error(display(issue) || "Geen bruikbare pipeline-YAML gevonden in de werkmap.")
    if (issue) host.ui.toast.show({ variant: "warning", message: /not signed in to Azure DevOps/i.test(display(issue))
      ? "Online vereist az login. Lokaal testen kan wel." : cut(display(issue), 180) })
    const yaml = await host.ui.dialog.select({
      title: "Andere pipeline kiezen", placeholder: "Zoek een YAML-bestand voor deze actie",
      options: choices.map(({ title, value }) => ({ title, value })),
    })
    const selectedFile = choices.find(option => option.value === yaml)
    if (!task.current() || !yaml || !selectedFile) return
    if (selectedFile.kind === "template") return launch(task, "1", yaml)
    const matching = pipelines.filter(p => p?.yaml === yaml && typeof p.name === "string" && Number.isSafeInteger(p.definition) && p.definition > 0)
    const options = [
      { title: "Preview werkmap", value: "local-preview", key: "1", definition: undefined },
      { title: selectedFile.kind === "ci" ? "CI lokaal valideren" : "Lokaal valideren", value: "local-validate", key: "2", definition: undefined },
      ...matching.flatMap(({ name, definition }) => [
        { title: "Preview online · " + definition, description: display(name), value: "online-preview-" + definition, key: "1", definition },
        { title: "Online starten · " + definition, description: display(name), value: "online-start-" + definition, key: "4", definition },
      ]),
    ]
    const selected = await host.ui.dialog.select({
      title: yaml, placeholder: matching.length ? "Eenmalig · online draait op de server" :
        issue ? "Online niet gecontroleerd · lokaal testen kan" : "Geen bijbehorende DevOps-pipeline gevonden",
      options,
    })
    const choice = options.find(option => option.value === selected)
    if (task.current() && choice) await launch(task, choice.key, yaml, choice.definition)
  }

  const forRun = async ({ s, current, confirm, apply }: Decision, r: DeployRun, key: string, label: string) => {
    if (key === "p") {
      const url = devOpsLink(r)
      if (url) host.link(url)
    } else if (key === "7" || key === "e") {
      const step = key === "e" ? firstFailure(r)?.index : undefined
      if (key === "e" && !step) throw new Error(changed)
      const args = ["logs", ...ref(r), ...(step ? ["--step", String(step)] : [])]
      const log = await deployRead<NonNullable<DeployView["log"]>>(host.cli, s.dir, args)
      if (log.id !== r.id || step !== log.step || !Array.isArray(log.lines) || !log.lines.every(line => typeof line === "string")) throw new Error(unavailable)
      if (current()) set({ log: { id: r.id, step, lines: log.lines.slice(live(r) ? -60 : -200) }, plan: undefined, alternate: undefined })
    } else if (key === "a") {
      const choice = await host.ui.dialog.select({
        title: "AI-concept voor de chat", placeholder: "Je bekijkt het concept en verstuurt het zelf",
        options: [
          { title: "Onderzoek met AI", description: "Oorzaak en voorstel", value: "analyse" },
          { title: "Laat AI oplossen en testen", description: "Alleen lokaal", value: "fix" },
        ],
      })
      if (!current() || (choice !== "fix" && choice !== "analyse")) return
      const { prompt } = await deployRead<{ prompt: string }>(host.cli, s.dir, ["investigate", ...ref(r), ...(choice === "fix" ? ["--fix"] : [])])
      if (!display(prompt)) throw new Error(unavailable)
      if (current()) await host.draft(s.session, display(prompt), choice === "fix")
    } else {
      const goal = targetName(r) + "\n" + r.id + " · " + (key === "o" && safeSha(r.snapshot) ? r.snapshot : shortSha(r.snapshot)) + "\n\n"
      if (key === "8" || key === "o") {
        if (!safeWorkspace(r.workspace) || !safeSha(r.snapshot)) throw new Error(changed)
        if (r.mode === "online") {
          if (await confirm(label + "?", goal + "Volgt de bestaande build en start geen nieuwe run.", label)) await apply(["retry", ...ref(r)])
          return
        }
        const partial = r.partial || ["interrupted", "partial", "unknown"].includes(r.state)
        const remote = ["--remote", ...ref(r)]
        let effect = "Controleert het doel opnieuw en herhaalt dezelfde snapshot."
        if (key === "o") {
          const preview = await previewPlan(s, "4", remote, current)
          if (!preview || !current()) return
          if (preview.issues.length) throw new Error(preview.issues[0])
          if (!preview.supported || preview.snapshot !== r.snapshot) throw new Error(changed)
          effect = [display(preview.yaml || preview.route?.[0]), "Start één nieuwe DevOps-run op dezelfde gepushte commit. Dit kost agenttijd."].filter(Boolean).join("\n")
        }
        const warning = partial ? "\nControleer eerdere wijzigingen en lopende externe taken voordat je bevestigt." : ""
        if (await confirm(label + "?", goal + effect + warning, partial ? "Gecontroleerd" : "Start")) {
          await apply(key === "o" ? [...remote, "--expect-snapshot", r.snapshot] :
            ["retry", ...ref(r), "--confirm-workspace", r.workspace, ...(partial ? ["--acknowledge-partial"] : [])])
        }
      } else if (key === "9" || key === "c") {
        const effect = key === "c" ? "Vraagt Azure DevOps om deze build te annuleren. Wijzigingen blijven staan." :
          r.mode === "online" ? "Alleen stoppen met volgen. De online run gaat door." : "Geen nieuwe stappen. Extern werk kan doorlopen en wijzigingen blijven staan."
        if (await confirm(label + "?", goal + effect, label)) await apply(["cancel", ...ref(r), ...(key === "c" ? ["--remote"] : [])])
      }
    }
  }

  const act = async (session: string, key: string, markerCommit = false) => {
    const s = scope
    if (!s || s.session !== session || !here(s) || view.pending) return
    const action = deployActions(view).find(x => x.key === key)
    const push = key === "push"
    if (!action && !push && key !== "refresh") return
    if (!host.visible(session, push)) return
    if (key === "q") return host.advice(s.dir, session)
    if (key === "=") return host.branches(s.dir, session)
    const id = ++revision
    const current = () => id === revision && here(s) && host.visible(session, push)
    const r = shownRun(view)
    const confirm = async (title: string, message: string, label: string) => current() &&
      await host.ui.dialog.confirm({ title, message, label: { confirm: label, cancel: "Terug" } }) === true && current()
    const apply = async (args: string[]) => {
      if (!current()) return
      const next = await status(s, args)
      if (!here(s)) return
      if (!next.run) throw new Error(next.issue || unavailable)
      receive(next)
      if (args[0] === "cancel" && live(next.run)) {
        set({ cancelling: { id: next.run.id, message: display(next.message) || "Annulering aangevraagd. Wacht op bevestiging." } })
      }
      set({ previous: undefined, log: undefined, plan: undefined, alternate: undefined, compatibility: undefined })
    }
    const task = { s, current, confirm, apply }
    clearTimeout(timer)
    set({ pending: action?.label ?? (push ? "Push voorbereiden" : "Verversen"), error: view.stale ? view.error : undefined, checking: false })
    try {
      if (key === "t") {
        set({ log: undefined, plan: undefined, alternate: undefined, ...(!view.log ? { previous: undefined } : {}) })
        return
      }
      if (key === "refresh" || key === "r" || push) {
        const target = await status(s)
        if (!current()) return
        receive(target)
        if (push) return await pushChanges(task, target, markerCommit)
        if (!target.supported || live(target.run)) return
        const inspected = await plan(s, ["inspect"])
        if (current()) {
          s.checked = Date.now()
          set({ compatibility: inspected.issues[0], plan: target.run ? undefined : inspected, alternate: undefined, previous: undefined, log: undefined })
        }
        return
      }
      if (key === "6") return await history(task)
      if (key === "y") return await choosePipeline(task)
      // Only a newly approved local alternate can offer this shortcut. Preview it again before asking to run.
      if (key === "2" && view.alternate && view.review === "saved" && view.plan?.yaml) return await launch(task, key, view.plan.yaml)
      if (["1", "2", "3", "4", "5"].includes(key)) return await launch(task, key)
      if (r && validRun(r) && action) await forRun(task, r, key, action.label)
    } catch (e) {
      if (here(s)) {
        const message = problem(e)
        const stale = key === "refresh" || key === "r" || message === unavailable || message === changed || message.startsWith("DPEK ontbreekt")
        set({ error: message, stale })
        if (push || !host.visible(session)) host.ui.toast.show({ variant: "error", message: cut(problem(e), 180) })
      }
    } finally {
      if (here(s)) {
        set({ pending: undefined })
        schedule()
      }
    }
  }
  return { act, attach, focus, dispose: () => { scope = undefined; revision++; clearTimeout(timer) } }
}
