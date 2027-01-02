/** @jsxImportSource @opentui/solid */
// Sidebar, footer and panel share a single sidebar read per refresh. Live PR details at most every three minutes
// or on manual refresh. Pictures read local facts only on demand. No model or extra work while a tab is hidden.
import { receipt, report, resumeSource, stopSource } from "./transfer.ts"
import { contextMenu } from "./project-context.ts"
import { pipelineAdvice } from "./pipeline-advice.ts"
import { pipelineBranches } from "./pipeline-refs.ts"
import { preferenceBrowser } from "./preference-browser.ts"
import { preferenceReview, userMessages } from "./chat-preferences.ts"
import { budgetEditor } from "./budget.ts"
import { deployment } from "./deploy-controller.ts"
import { deployButton, unavailable, type DeployView } from "./deploy.ts"
import { codeInspection, deployPanel } from "./deploy-panel.tsx"
import { overviewControls } from "./overview.tsx"
import { activity, allowOnce, overrideHint, overview, savedBudget, savedTasks, taskDetails, type ChatBudget } from "./summary.ts"
import { createExplorer } from "./explore.ts"
import { pageControls } from "./pages.tsx"
import type { Page } from "./panel.ts"
import { Plugin } from "@opencode/plugin/tui"
import type { ScrollBoxRenderable } from "@opentui/core"
import { execFile } from "./hidden-process.js"
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { stat } from "node:fs/promises"
import { homedir } from "node:os"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createEffect, createMemo, createSignal, For, Show, type JSX } from "solid-js"
import { preferenceHead, preferenceRows, actions, BROWSE, agentLine, ago, heading, changesLine, jobLine, type Attention, type Job, evidenceLinks, runUrl, storyLink, type Criterion, isAdoUrl, openerFor, workDirOf, checkGradeAsk, checkQuestionsAsk, firstJson, type CheckFactsLite, fabricSummary, runRows, type FabricSummary, type Policy, type Timeline, blocker, buildsToList, chipLine, cut, cutLeft, fileDiffArgs, filesBlock, filetypeOf, rulesLine, jobsHead, liveJobs, repoState, reposHead, reviewOnly, HANDOVER_ASK, handoverPrompt, policyMark, subagentsAtWork, type Action, type FileChange, type Sidebar, type Preference, type Tone, winArg } from "./view.ts"

const LIVE_MS = 3 * 60_000
const QUIET_MS = 4_000
const PANEL = "dpek"
const MARK: Record<string, string> = { pass: "✓", fail: "✗", open: "○" }

/** The last reason a dpek command gave nothing (shown once by the sidebar, so an empty sidebar is never a silent mystery). */
let lastFailure = ""

/** One dpek command's output; undefined when dpek is not there or fails. */
function dpek(directory: string, args: string[], input?: string, env?: NodeJS.ProcessEnv): Promise<string | undefined> {
  return new Promise((done) => {
    // dpek is the user's own npm-installed CLI, found on their PATH like in their shell (as dpek-watch.js does). On Windows it
    // is dpek.cmd, which only a shell starts: every argument quoted, so a folder with a space stays one argument.
    const win = process.platform === "win32"
    const child = execFile("dpek", win ? args.map(winArg) : args, { cwd: directory, env, timeout: 90_000, windowsHide: true, shell: win, maxBuffer: 16 * 1024 * 1024 }, (error: Error | null, stdout: string, stderr: string) => { // NOSONAR
      if (!error) return done(String(stdout))
      if (args[0] === "deploy" || (args[0] === "pipeline" && args[1] === "refs")) {
        const reply = firstJson<{ error?: unknown; issues?: string[]; run?: { state?: string } }>(String(stdout))
        if (reply?.error || reply?.issues?.length || reply?.run?.state) return done(String(stdout))
        const err = firstJson<{ error?: unknown }>(String(stderr))
        if (err?.error) return done(JSON.stringify({ error: err.error }))
        const failed = error as NodeJS.ErrnoException & { killed?: boolean }
        return done(JSON.stringify({ error: failed.code === "ENOENT" ? "DPEK ontbreekt op PATH. Installeer de CLI en herstart OpenCode." :
          failed.killed ? "Geen antwoord binnen 90 seconden. Ververs de status voordat je opnieuw start." : unavailable }))
      }
      lastFailure = `dpek ${args.slice(0, 2).join(" ")}: ${String(stderr || error.message).trim().split("\n").filter(Boolean).pop() ?? "failed"}`.slice(0, 160)
      done(undefined)
    })
    if (input !== undefined) {
      child.stdin?.on("error", () => {})
      child.stdin?.end(input)
    }
  })
}

/** One git command's output in the folder; a diff that differs exits 1 and still says it. */
function gitOut(directory: string, args: string[]): Promise<string> {
  return new Promise((done) => {
    execFile("git", args, { cwd: directory, timeout: 30_000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (_error: Error | null, stdout: string) => done(String(stdout ?? ""))) // NOSONAR
  })
}

/** One `dpek sidebar --json`; undefined when dpek is not there or says nothing. */
async function readSidebar(directory: string, live: boolean): Promise<Sidebar | undefined> {
  const out = await dpek(directory, ["sidebar", "--json", ...(live ? ["--live"] : [])])
  if (!out) return undefined
  // the JSON is the line that starts with { (a notice before it never breaks the read)
  const line = out.split(/\r?\n/).find((l) => l.trimStart().startsWith("{")) ?? out
  try {
    return JSON.parse(line) as Sidebar
  } catch {
    lastFailure = `dpek sidebar gave no JSON: ${out.trim().split(/\r?\n/)[0].slice(0, 120)}`
    return undefined
  }
}

export default Plugin.define({
  id: "dpek.sidebar",
  setup(context) {
    if (/^(off|0|false|no)$/i.test(process.env.DPEK_HOOKS ?? "")) return
    const data = context.data
    const theme = context.theme
    const location = context.location ?? data.location.default()
    const directory = (location as { directory?: string } | undefined)?.directory ?? process.cwd()
    // one state per folder: a tab on another worktree shows that folder, not the one opencode started in
    const dirOf = (sessionID: string) => (data.session.get(sessionID)?.location as { directory?: string } | undefined)?.directory ?? directory
    // the folder the agent runs dpek in, per conversation: a chat started outside a repository follows the repository it works in
    const [workDirs, setWorkDirs] = createSignal<Record<string, string>>({})
    const curDir = () => {
      const r = context.ui.router.current()
      return r.type === "session" ? (workDirs()[r.sessionID] ?? dirOf(r.sessionID)) : directory
    }
    const [states, setStates] = createSignal<Record<string, Sidebar>>({})
    const state = () => states()[curDir()]
    const setState = (dir: string, next: Sidebar) => setStates((all) => ({ ...all, [dir]: next }))
    const [now, setNow] = createSignal(Date.now())
    // what is folded: the sidebar section (open by default), the panel's Repos and Bestanden (closed by default)
    const [view, updateView] = context.storage.store("view", {
      initial: { preferencesOpen: false, folded: false, reposOpen: false, filesOpen: false, threadsOpen: false, jobsOpen: false, fabricOpen: false },
    })
    const toggle = (key: "preferencesOpen" | "folded" | "reposOpen" | "filesOpen" | "threadsOpen" | "jobsOpen" | "fabricOpen") => void updateView((d) => void (d[key] = !d[key])).catch(() => {})
    let preferenceRevision = 0
    const readStarted: Record<string, number> = {}
    let reading: string | undefined
    let again = false
    const lastLiveOf: Record<string, number> = {}
    const told = new Set<string>()
    // each read is a dpek process with a few git calls: on Windows a second or more. Not more often than this, except
    // right after a dpek command (which may have changed what the sidebar shows)
    const lastReadOf: Record<string, number> = {}
    const MIN_GAP_MS = 15_000
    let timer: ReturnType<typeof setTimeout> | undefined

    const refresh = async () => {
      if (reading !== undefined) return void (again = true)
      const dir = curDir()
      reading = dir
      readStarted[dir] = Date.now()
      const revision = preferenceRevision
      // the first read is live too: --live goes to Azure DevOps only when the branch has a PR
      const live = Date.now() - (lastLiveOf[dir] ?? 0) > LIVE_MS
      let next = await readSidebar(dir, live)
      if (live) lastLiveOf[dir] = Date.now()
      // a live read that failed (Azure DevOps sign-in, the network): the local facts still show
      if (!next && live) next = await readSidebar(dir, false)
      if (!next && lastFailure && !told.has(dir)) {
        told.add(dir)
        context.ui.toast.show({ variant: "warning", title: "dpek-sidebar", message: lastFailure, duration: 10_000 })
      }
      // a read without --live keeps the checks and comments of the last live one
      const was = states()[dir]
      if (next && revision !== preferenceRevision) next.preferences = was?.preferences
      if (next) {
        // A click before the first read used a temporary panel key without branch or story.
        const opening = !was && curDir() === dir ? context.ui.panel.current() : undefined
        const resume = opening?.name === PANEL && explorer.forSession(opening.sessionID).panel().page === "deploy" ? opening.sessionID : undefined
        const same = was?.branch === next.branch && was?.story === next.story && was?.pr?.id === next.pr?.id && was?.pr?.url === next.pr?.url
        if (!same && !live) lastLiveOf[dir] = 0
        setState(dir, live || !same ? next : { ...next, storyUrl: was?.storyUrl, checks: was?.checks, threads: was?.threads, fabric: was?.fabric ?? next.fabric })
        if (resume && isCurrent(dir, resume)) openDeploy(resume)
      }
      lastReadOf[dir] = Date.now()
      reading = undefined
      if (again) {
        again = false
        void refresh()
      }
    }
    /** After a burst of events: one read, a few seconds after the last one; a turn's end at most every 15 s. */
    const soon = (force = false) => {
      if (!force && Date.now() - (lastReadOf[curDir()] ?? 0) < MIN_GAP_MS) return
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => void refresh(), QUIET_MS)
    }

    // A tab opened in the same folder can share its in-flight first read. A different folder still queues a read.
    createEffect(() => {
      const dir = curDir()
      if (!states()[dir] && reading !== dir) void refresh()
    })
    // "zet deze sessie door in een nieuwe": the agent ran `dpek handoff --new-chat`; this TUI opens that new chat at once, in a
    // tab of its own, with the handover as its first message after the source has stopped
    const configHome = () => process.env.DPEK_CONFIG_HOME || join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "dpek")
    // A folder can host multiple conversations. Never carry a measurement across tabs.
    const [measurement, setMeasurement] = createSignal<{ sessionID: string; dir: string; budget?: ChatBudget; transfer?: Awaited<ReturnType<typeof receipt>>; tasks?: Awaited<ReturnType<typeof savedTasks>> }>()
    let budgetRead = 0
    const updateMeter = async () => {
      const read = ++budgetRead
      const route = context.ui.router.current()
      if (route.type !== "session") return void setMeasurement(undefined)
      const sessionID = route.sessionID
      const dir = curDir()
      const [transfer, budget, tasks] = await Promise.all([receipt(configHome(), sessionID), savedBudget(configHome(), dir, sessionID), savedTasks(configHome(), sessionID)])
      if (read === budgetRead) setMeasurement({ dir, sessionID, transfer, budget, tasks })
    }
    const factsOf = (id: string) => {
      const m = measurement()
      return m?.sessionID === id && m.dir === curDir() ? m : undefined
    }
    createEffect(() => {
      // Active tab and the existing debounced sidebar reads drive this local file read.
      state()
      void updateMeter()
    })
    const continuationTitle = (title: string) => "Vervolg: " + cut(title.replace(/^(?:Vervolg: )+/, ""), 40)
    const completeTransfer = async (id: string, next: string, text: string) => {
      const result = await stopSource(context.client, configHome(), id, next)
      await updateMeter()
      const route = context.ui.router.current()
      if (route.type === "session" && route.sessionID === id) {
        context.ui.panel.close()
        context.ui.router.navigate({ type: "session", sessionID: next })
      }
      context.ui.toast.show({ message: report(result), duration: 10000 })
      await context.client.session.prompt({ sessionID: next, text })
    }
    const handled = new Set<string>()
    const followHandoff = async (sessionID: string) => {
      const file = join(configHome(), "sessions", `handed-off-${sessionID.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 80)}.json`)
      if (!existsSync(file)) return
      let note: { at?: string; handoff?: string } = {}
      try {
        note = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""))
      } catch {
        return
      }
      const key = `${sessionID}@${note.at}`
      // only a fresh handover (a minute old at most), and only once
      if (creating || !note.handoff || handled.has(key) || !note.at || Date.now() - Date.parse(note.at) > 60_000) return
      handled.add(key)
      let text = ""
      try {
        text = note.handoff ? readFileSync(note.handoff, "utf8") : ""
      } catch {
        /* no handover text: the new chat still starts with the line below */
      }
      const old = data.session.get(sessionID)
      const created = (await context.client.session
        .create({ location: { directory: dirOf(sessionID) }, title: continuationTitle(old?.title ?? "dpek"), ...(old?.agent ? { agent: old.agent } : {}) })
        .catch(fail("het nieuwe gesprek starten"))) as { id?: string } | undefined
      if (!created?.id) return
      await completeTransfer(sessionID, created.id, handoverPrompt(undefined, text, isCurrent(curDir(), sessionID) ? state() : undefined))
    }
    const stopHandoff = data.on("session.tool.success", (event: { data?: { sessionID?: string } }) => {
      const sid = event?.data?.sessionID
      if (sid) void followHandoff(sid).catch(fail("de overdracht afronden"))
    })
    const stopTurn = data.on("session.execution.succeeded", () => {
      void updateMeter()
      const dir = curDir()
      if (Date.now() - (lastReadOf[dir] ?? 0) >= MIN_GAP_MS) return soon()
      // A quick reply with no tools can still create a proposal. Reuse the debounced read only if the file changed.
      void stat(join(configHome(), "prefs.json")).then((f) => {
        if (dir === curDir() && f.mtimeMs >= (readStarted[dir] ?? 0)) soon(true)
      }).catch(() => {})
    })
    const stopTool = data.on("session.tool.called", (event: { data?: { sessionID?: string; input?: Record<string, unknown> } }) => {
      const input = event?.data?.input
      if (!/\bdpek\b/.test(String(input?.command ?? ""))) return
      const sid = event?.data?.sessionID
      const dir = sid ? workDirOf(input, dirOf(sid), join) : undefined
      if (sid && dir && workDirs()[sid] !== dir) setWorkDirs((all) => ({ ...all, [sid]: dir }))
      soon(true)
    })
    const live = setInterval(() => state()?.pr && void refresh(), LIVE_MS)
    const tick = setInterval(() => setNow(Date.now()), 15_000)
    // the terminal's width, read again on a resize: the line under the prompt has a short form below 80 columns
    const termWidth = () => {
      const r = context.renderer as unknown as { width?: number; terminalWidth?: number } | undefined
      return r?.terminalWidth ?? r?.width ?? process.stdout.columns ?? 120
    }
    const [cols, setCols] = createSignal(termWidth())
    const onResize = () => setCols(termWidth())
    ;(context.renderer as unknown as { on?: (e: string, f: () => void) => void })?.on?.("resize", onResize)
    process.stdout.on?.("resize", onResize)

    // opencode keeps the open questions and permissions, not since when: this remembers when it first saw each
    const seen = new Map<string, number>()
    const synced = new Set<string>()
    const subagentsOf = (sessionID: string) =>
      subagentsAtWork(data.session.list(), sessionID, (x) => data.session.status(x), data.job.list(data.session.root(sessionID)) as never[])
    const agentOf = (sessionID: string) => {
      if (!synced.has(sessionID)) {
        synced.add(sessionID)
        void data.session.permission.sync(sessionID).catch(() => {})
        void data.session.form.sync(sessionID).catch(() => {})
      }
      const forms = data.session.form.list(sessionID) ?? []
      const perms = data.session.permission.list(sessionID) ?? []
      const open = [...forms.map((x) => x.id), ...perms.map((x) => x.id)]
      for (const k of open) if (!seen.has(k)) seen.set(k, Date.now())
      const info = data.session.get(sessionID)
      const line = agentLine({
        status: data.session.status(sessionID),
        questions: forms.length,
        permissions: perms.length,
        waitingSince: open.length ? Math.min(...open.map((k) => seen.get(k)!)) : undefined,
        busySince: info?.time.busy,
        idleSince: info?.time.idle,
        subagents: subagentsOf(sessionID).length,
        now: now(),
      })
      if (line.tone === "info" && line.text.startsWith("Agent bezig")) {
        const last = data.session.message?.list(sessionID)?.at(-1)
        const tool = last?.type === "assistant" ? last.content.find(p => p.type === "tool" && p.state.status === "running") : undefined
        const action = activity(tool?.type === "tool" ? tool.name : undefined)
        if (action) return { ...line, text: action }
      }
      return line
    }

    const color = (t: Tone) =>
      t === "info" ? (theme.text.feedback.info?.base ?? theme.text.base) : t === "error" ? theme.text.feedback.error.base : t === "warning" ? theme.text.feedback.warning.base : t === "success" ? theme.text.feedback.success.base : t === "muted" ? theme.text.muted : theme.text.base
    const fail = (what: string) => (e: unknown) => context.ui.toast.show({ variant: "error", message: `dpek: ${what} lukte niet (${String(e)})` })
    const { Progress, Budget, Composer, Chats } = overviewControls(context, color)
    const isCurrent = (dir: string, id: string) => {
      const route = context.ui.router.current()
      return route.type === "session" && route.sessionID === id && dir === curDir()
    }
    const edit = budgetEditor(context.ui, (dir, args) => {
      const index = args.indexOf("--session")
      const id = index >= 0 ? args[index + 1] : undefined
      const chat = id ? data.session.get(id) : undefined
      if (!chat || chat.id !== id || !Number.isFinite(chat.cost) || chat.cost <= 0) return dpek(dir, args)
      return dpek(dir, args, undefined, { ...process.env, DPEK_COST_SESSION: id, DPEK_COST_USD: String(chat.cost) })
    }, isCurrent, updateMeter)
    const editBudget = (id: string) => void edit(curDir(), id, factsOf(id)?.budget)
    const explorer = createExplorer(context, state, curDir, dpek, (id) => subagentsOf(id).map((a) => `${a.agent} · ${a.task}`).join("\n"))
    const openPage = (sessionID: string, page: Page = "werk") => {
      const x = explorer.forSession(sessionID)
      if (context.ui.panel.current()?.name !== PANEL) context.ui.panel.open(PANEL)
      if (page === "visual") x.visual()
      else x.page(page)
    }
    /**
     * The check before approve, beside the conversation: predict (only the title and the files), look (a picture with a
     * gap), explain back (3 or 4 questions), graded against the facts; kept with `dpek learn check save`. Skipping is fine.
     */
    const runCheck = async (sessionID: string) => {
      const generate = async (prompt: string) => ((await context.client.session.generate({ sessionID, prompt }).catch(fail("de check"))) as { text: string } | undefined)?.text ?? ""
      const got = await dpekJson(["learn", "check"])
      const facts = got.json as CheckFactsLite | undefined
      if (!facts) return fail("de check voorbereiden")(got.error ?? "dpek learn check gaf niets")
      const files = facts.files.map((f) => f.path).join(", ")
      if (facts.depth === "skip") {
        const yes = await context.ui.dialog.confirm({ title: "Check", message: `${facts.title}: klein of alleen docs, de check mag je overslaan.`, label: { confirm: "Toch doen", cancel: "Overslaan" } })
        if (!yes) return void save({ kind: "check", title: facts.title, skipped: true })
      }
      // 1 predict: only the title and the file names, nothing of the content
      const prediction = (await context.ui.dialog.prompt({ title: "Check · voorspel", description: `${facts.title}\nBestanden: ${cut(files, 300)}\n\nWat verandert er volgens jou, en welke tabel of welk notebook wordt geraakt?`, placeholder: "één zin, in je eigen woorden" })) ?? ""
      context.ui.toast.show({ message: "dpek: de check maken…", duration: 4000 })
      const change = (await dpek(curDir(), ["learn", "change", "--json", "--full"])) ?? ""
      const plan = firstJson<{ picture?: string; gapQuestion?: string; gapAnswer?: string; questions?: { question: string; kind: "open" | "compute"; expected: string; concept?: string }[] }>(await generate(checkQuestionsAsk(facts, change, prediction)))
      if (!plan?.questions?.length) return fail("de vragen maken")("geen bruikbaar antwoord van het model")
      // 2 look: the flow with the new step as ??; the user names it first
      const gap = plan.picture ? ((await context.ui.dialog.prompt({ title: "Check · kijk", description: `${plan.picture}\n\n${plan.gapQuestion ?? "Wat staat er op ???"}${facts.risky.length ? `\n\nRisico: ${facts.risky.map((r) => `${r.path}${r.line ? `:${r.line}` : ""} ${r.why}`).join("; ")}` : ""}`, placeholder: "wat staat er op ??" })) ?? "") : ""
      // 3 explain back: one question at a time
      const qa: { question: string; kind: "open" | "compute" | "gap"; expected: string; given: string; concept?: string }[] = []
      if (plan.picture && plan.gapAnswer) qa.push({ question: plan.gapQuestion ?? "Wat staat er op ??", kind: "gap", expected: plan.gapAnswer, given: gap })
      for (const [i, q] of plan.questions.entries()) {
        const given = await context.ui.dialog.prompt({ title: `Check · vraag ${i + 1} van ${plan.questions.length}`, description: q.question, placeholder: "jouw antwoord (leeg = weet ik niet)" })
        if (given === undefined) break
        qa.push({ ...q, given })
      }
      // 4 grade against the facts
      context.ui.toast.show({ message: "dpek: nakijken…", duration: 3000 })
      const graded = firstJson<{ predictionHit?: boolean; grades?: { correct: boolean; verified: boolean; note?: string }[] }>(await generate(checkGradeAsk(prediction, facts.title, qa)))
      const questions = qa.map((q, i) => {
        const g = graded?.grades?.[i]
        const verified = !!g?.verified
        return { question: q.question, kind: q.kind, expected: q.expected, given: q.given, correct: verified && !!g?.correct, verified, ...(q.concept ? { concept: q.concept } : {}), note: g?.note }
      })
      const counted = questions.filter((q) => q.verified)
      const lines = [
        `Voorspelling: ${graded?.predictionHit ? "✓ raak" : "✗ niet raak"}`,
        ...questions.map((q) => `${q.verified ? (q.correct ? "✓" : "✗") : "?"} ${cut(q.question, 70)}\n   ${q.verified ? (q.correct ? "" : `verwacht: ${cut(q.expected, 120)}`) : "niet geverifieerd"}${q.note ? `\n   ${cut(q.note, 120)}` : ""}`),
        "",
        `${counted.filter((q) => q.correct).length} van ${counted.length} raak. Wat je mist komt terug in je herhaalrij (over 2 dagen).`,
      ]
      void context.ui.dialog.alert({ title: `Check · ${cut(facts.title, 50)}`, message: lines.join("\n") })
      void save({ kind: "check", title: facts.title, prediction: prediction || "(geen)", predictionHit: !!graded?.predictionHit, questions: questions.map(({ note: _n, ...q }) => q) })
    }
    /** Keep a check: a file in the temp folder, then `dpek learn check save`. */
    const save = async (check: unknown) => {
      const dir = mkdtempSync(join(tmpdir(), "dpek-check-"))
      const file = join(dir, "check.json")
      writeFileSync(file, JSON.stringify(check), "utf8")
      const said = await dpek(curDir(), ["learn", "check", "save", "--file", file])
      if (!said) context.ui.toast.show({ variant: "error", message: "dpek: de check bewaren lukte niet" })
    }

    // A blank chat never generates a summary, submits a prompt or changes the old conversation.
    // Bind a requested transfer to its original directory. A tab switch cancels navigation.
    const review = preferenceReview(context.ui, dpek, isCurrent, () => {
      preferenceRevision++
      soon(true)
    })
    const reviewChat = (id: string, leaving = false) => review(curDir(), id, userMessages(data.session.message?.list(id) ?? []), leaving)
    const ScanChat = (props: { id: string }) => (
      <box onMouseUp={() => void reviewChat(props.id).catch(fail("voorkeuren bekijken"))}>
        <text fg={color("info")}>[Analyseer deze chat]</text>
      </box>
    )
    let creating = false
    const toggleChat = async (id: string) => {
      const dir = curDir()
      if (creating || !isCurrent(dir, id)) return
      creating = true
      try {
        const previous = await receipt(configHome(), id)
        if (previous) {
          await resumeSource(configHome(), id)
          await updateMeter()
          context.ui.toast.show({ message: "Gesprek hervat. Stuur een bericht om verder te gaan." })
          return
        }
        const ok = await context.ui.dialog.confirm({
          title: "Gesprek stoppen?",
          message: "Stop dit gesprek, de subagents en de gekoppelde wachttaken. Berichten in de wachtrij vervallen. De geschiedenis blijft bewaard. Externe pipelines blijven draaien.",
          label: { confirm: "Stop gesprek", cancel: "Terug" },
        })
        if (!ok || !isCurrent(dir, id)) return
        context.ui.panel.close()
        await stopSource(context.client, configHome(), id)
        await updateMeter()
      } catch (error) {
        fail("de gespreksstatus wijzigen")(error)
      } finally {
        creating = false
      }
    }
    const startChat = async (sessionID: string, transfer = false) => {
      const dir = curDir()
      const current = () => isCurrent(dir, sessionID)
      if (creating || !current()) return
      creating = true
      try {
        if (transfer && await receipt(configHome(), sessionID)) return
        if (!await reviewChat(sessionID, true) || !current()) return
        const old = data.session.get(sessionID)
        const snapshot = state()
        let text: string | undefined
        if (transfer) {
          context.ui.toast.show({ message: "dpek: overdracht maken en een nieuw gesprek starten…", duration: 4000 })
          const [summary, note] = await Promise.all([
            context.client.session.generate({ sessionID, prompt: HANDOVER_ASK }).then((r: { text: string }) => r.text, () => undefined),
            dpek(dir, ["handoff"], undefined, { ...process.env, OPENCODE_SESSION_ID: sessionID }),
          ])
          if (!current()) return
          if (!summary?.trim() && !note?.trim()) {
            await context.ui.dialog.alert({ title: "Geen overdracht beschikbaar", message: "Het gesprek blijft open. Controleer het budget of probeer later opnieuw." })
            return
          }
          if (!summary?.trim()) {
            const proceed = await context.ui.dialog.confirm({ title: "Alleen werkstatus overdragen?", message: "De gesprekssamenvatting ontbreekt. De nieuwe chat krijgt alleen de beschikbare DPEK-werkstatus.", label: { confirm: "Doorgaan", cancel: "Terug" } })
            if (!proceed || !current()) return
          }
          text = handoverPrompt(summary, note, snapshot)
        }
        const created = await context.client.session.create({
          location: { directory: dir },
          ...(transfer ? { title: continuationTitle(old?.title ?? snapshot?.branch ?? "dpek") } : { metadata: { dpekBlankChat: true } }),
          ...(old?.agent ? { agent: old.agent } : {}),
        })
        if (!created?.id || !current()) return
        if (text) return await completeTransfer(sessionID, created.id, text)
        context.ui.panel.close()
        context.ui.router.navigate({ type: "session", sessionID: created.id })
      } catch (error) {
        fail("een nieuw gesprek starten")(error)
      } finally {
        creating = false
      }
    }
    const startHere = (transfer: boolean) => {
      const route = context.ui.router.current()
      if (route.type === "session") void startChat(route.sessionID, transfer)
    }
    /** A file's diff in a large window, drawn as opencode's diff viewer draws it; ‹ › (or ← →) go through the list. */
    const showDiff = (list: FileChange[], start: number) => {
      const d = (theme as unknown as { diff?: { background?: Record<string, string>; highlight?: Record<string, string> } }).diff
      const [at, setAt] = createSignal(start)
      const [patch, setPatch] = createSignal("")
      // side by side only where there is room for two columns; narrow: one under the other
      const [split, setSplit] = createSignal(cols() >= 110)
      const file = () => list[at()]
      const isNew = () => /^new file mode|^--- \/dev\/null/m.test(patch())
      const go = (step: number) => setAt((i) => (i + step + list.length) % list.length)
      context.ui.dialog.show(() => {
        // inside the window, so it ends with it: read the diff of the file shown
        createEffect(() => {
          const f = file()
          setPatch("")
          void gitOut(curDir(), fileDiffArgs(f, state()?.base)).then((p) => file() === f && setPatch(p || " "))
        })
        context.keymap.layer(() => ({
          mode: "global",
          priority: 100,
          commands: [
            { id: "dpek.diff.next", title: "dpek: volgend bestand", bind: "right", run: () => void go(1) },
            { id: "dpek.diff.previous", title: "dpek: vorig bestand", bind: "left", run: () => void go(-1) },
            { id: "dpek.diff.split", title: "dpek: naast of onder elkaar", bind: "s", run: () => void setSplit((x) => !x) },
          ],
        }))
        return (
          <box flexDirection="column" paddingLeft={1} paddingRight={1}>
            <box flexDirection="row" flexWrap="wrap" gap={1}>
              <Show when={list.length > 1}>
                <box onMouseUp={() => go(-1)}>
                  <text fg={theme.text.base}>[‹]</text>
                </box>
                <text fg={theme.text.muted}>
                  {at() + 1}/{list.length}
                </text>
                <box onMouseUp={() => go(1)}>
                  <text fg={theme.text.base}>[›]</text>
                </box>
              </Show>
              <text fg={theme.text.base}>
                <b>{cutLeft(file().path, 40)}</b>
                <span style={{ fg: theme.text.muted }}>
                  {" "}
                  {[file().add ? `+${file().add}` : "", file().del ? `−${file().del}` : "", file().uncommitted ? "niet gecommit" : ""].filter(Boolean).join(" ")}
                </span>
              </text>
              <Show when={!isNew()}>
                <box onMouseUp={() => setSplit((x) => !x)}>
                  <text fg={theme.text.base}>[s {split() ? "onder elkaar" : "naast elkaar"}]</text>
                </box>
              </Show>
              <text fg={theme.text.muted}>esc sluit</text>
            </box>
            <Show when={patch().trim()} fallback={<text fg={theme.text.muted}>{patch() === "" ? "laden…" : "geen verschil"}</text>}>
              <scrollbox height={30} focused>
                <diff
                  diff={patch()}
                  view={split() && !isNew() ? "split" : "unified"}
                  filetype={filetypeOf(file().path)}
                  showLineNumbers={true}
                  width="100%"
                  wrapMode="char"
                  fg={theme.text.base}
                  addedBg={d?.background?.added}
                  removedBg={d?.background?.removed}
                  contextBg={d?.background?.context}
                  addedSignColor={d?.highlight?.added}
                  removedSignColor={d?.highlight?.removed}
                />
              </scrollbox>
            </Show>
          </box>
        )
      })
      context.ui.dialog.set({ size: "large" })
    }
    /** VS Code on this folder (or the story's set), its terminal on this conversation: `dpek chat open`. */
    const vscode = async (sessionID: string) => {
      const said = await dpek(curDir(), ["chat", "open", "--session", sessionID, ...(state()?.set?.folder ? ["--folder", state()!.set!.folder] : [])])
      context.ui.toast.show({ variant: said ? "info" : "error", message: said ? cut(said.trim(), 120) : "dpek: VS Code openen lukte niet (staat code op het PATH?)" })
    }
    /** An Azure DevOps page in the default browser; nothing goes to the conversation. */
    const openUrl = (url: string | undefined, label = "de pagina") => {
      if (!url || !isAdoUrl(url)) return void context.ui.toast.show({ variant: "warning", message: `Geen Azure DevOps-link voor ${label}.` })
      const o = openerFor(process.platform, url)
      execFile(o.cmd, o.args, { windowsHide: true }, (e: Error | null) => e && fail("de browser openen")(e.message)) // NOSONAR
      context.ui.toast.show({ message: `dpek: ${label.toLowerCase()} in je browser`, duration: 3000 })
    }
    const [deployView, showDeploy] = createSignal<DeployView>({})
    const button = createMemo(() => deployButton(deployView()))
    const Deploy = deployPanel(context, color)
    const inspectCode = codeInspection(context, color)
    const advice = pipelineAdvice(context.ui, dpek, isCurrent, () => state()?.branch)
    const showAdvice = (dir: string, id: string) => advice(dir, id).catch(fail("pipelineadvies openen"))
    const showBranches = pipelineBranches({
      inspectCode,
      ui: context.ui, cli: dpek, current: isCurrent, branch: () => state()?.branch,
      saved: id => {
        soon(true)
        if (context.ui.panel.current()?.name === PANEL && explorer.forSession(id).panel().page === "deploy") openDeploy(id)
      },
      validated: id => openDeploy(id),
    })
    const deploy = deployment({
      inspectCode,
      branches: showBranches,
      advice: showAdvice,
      ui: context.ui, cli: dpek, current: isCurrent, show: showDeploy, refresh: () => soon(true),
      visible: (id, push) => {
        const panel = context.ui.panel.current()
        return panel?.name === PANEL && panel.sessionID === id && (push || explorer.forSession(id).panel().page === "deploy")
      },
      link: url => openUrl(url, "deployment"),
      // The CLI's reviewed prompt includes constraints after the log fragment. Preserve the complete draft.
      draft: (id, text, fix) => explorer.forSession(id).editDraft(fix ? "Alleen lokaal oplossen en testen. Geen push of deploy." : "Alleen onderzoeken. Geen wijzigingen.", text),
      commit: async (id, args) => {
        context.keymap.dispatch("pane.focus.left")
        await context.client.session.command({ sessionID: id, name: "commit", text: args })
      },
    })
    createEffect(() => {
      const route = context.ui.router.current()
      deploy.attach(curDir(), route.type === "session" ? route.sessionID : "", state()?.branch, state()?.deploy, readStarted[curDir()])
    })
    const stopBranch = data.on("vcs.branch.updated", event => {
      const route = context.ui.router.current()
      if (route.type !== "session" || (event.location?.directory ?? directory) !== curDir() || event.data.branch === state()?.branch) return
      // The first branch event can arrive while the initial sidebar read is already in flight.
      if (reading === curDir() && !state()) return
      deploy.attach(curDir(), route.sessionID, event.data.branch)
      soon(true)
    })
    const onFocus = () => deploy.focus(true)
    const onBlur = () => deploy.focus(false)
    const terminal = context.renderer as unknown as { on?: (e: string, f: () => void) => void; off?: (e: string, f: () => void) => void }
    terminal?.on?.("focus", onFocus)
    terminal?.on?.("blur", onBlur)
    const openDeploy = (id: string) => {
      if (!isCurrent(curDir(), id)) return
      openPage(id, "deploy")
      // The mouse can leave focus in the prompt when the panel was already open.
      setImmediate(() => {
        const panel = context.ui.panel.current()
        if (panel?.sessionID !== id || panel.name !== PANEL || explorer.forSession(id).panel().page !== "deploy") return
        context.keymap.dispatch("pane.focus.right")
        void deploy.act(id, "refresh")
      })
    }
    /** A criterion: what proves it (or why it is red), and its links to open: the PR, the run, the story. */
    const showCriterion = (c: Criterion) => {
      const links = evidenceLinks(`${c.evidence ?? ""} ${c.reason ?? ""}`, state()?.pr?.url)
      const mark = MARK[c.result] ?? "○"
      context.ui.dialog.show(() => {
        context.keymap.layer(() => ({ mode: "global", priority: 100, commands: links.map((l, i) => ({ id: `dpek.criterion.link${i + 1}`, title: `dpek: open ${l.label}`, bind: String(i + 1), run: () => openUrl(l.url, l.label) })) }))
        return (
          <box flexDirection="column" paddingLeft={1} paddingRight={1}>
            <text fg={theme.text.base}>
              <span style={{ fg: color(c.result === "pass" ? "success" : c.result === "fail" ? "error" : "muted") }}>{mark}</span> <b>Criterium {c.n}</b>
              <span style={{ fg: theme.text.muted }}> · esc sluit</span>
            </text>
            <text fg={theme.text.base}>{c.text}</text>
            <box paddingTop={1}>
              <text fg={theme.text.muted}>
                {c.result === "pass" ? `Bewijs: ${c.evidence ?? "niet vastgelegd"}` : c.result === "fail" ? `Rood: ${c.reason ?? "geen reden vastgelegd"}` : "Nog open: niets bewezen. De agent legt het bewijs vast met dpek criteria record of dpek goal criterion."}
              </text>
            </box>
            <Show when={links.length}>
              <box flexDirection="row" flexWrap="wrap" gap={1} paddingTop={1}>
                <For each={links}>
                  {(l, i) => (
                    <box onMouseUp={() => openUrl(l.url, l.label)}>
                      <text fg={theme.text.base}>
                        <b>[{i() + 1} {l.label}]</b>
                      </text>
                    </box>
                  )}
                </For>
              </box>
            </Show>
          </box>
        )
      })
    }
    const [savingPreference, saving] = createSignal(false)
    const preference = async (id: number, action: string, session?: string, expected?: Preference) => {
      if (savingPreference() || !Number.isSafeInteger(id) || !["accept", "once", "reject", "edit", "remove"].includes(action)) return
      const dir = curDir()
      const row = preferenceRows(state()?.preferences).find((r) => r.id === id)
      if (!row?.choices.some((b) => b.action === action) || (expected && (expected.nl !== row.nl || expected.scope !== row.scope))) {
        soon(true)
        context.ui.toast.show({ message: "Voorkeur gewijzigd. Ververs het overzicht." })
        return
      }
      saving(true)
      try {
        const input = action === "edit" ? (await context.ui.dialog.prompt({ title: "Voorkeur wijzigen", description: row.nl, placeholder: "Nieuwe voorkeur" }))?.trim() : undefined
        if (dir !== curDir() || (session && !isCurrent(dir, session)) || (action === "edit" && !input)) return
        const result = await dpek(dir, ["prefs", action, String(id), ...(input ? ["--stdin"] : []), "--json"], input)
        if (!result) throw new Error(lastFailure)
        const prefs = JSON.parse(result) as NonNullable<Sidebar["preferences"]> & { restored?: number[] }
        preferenceRevision++
        for (const [folder, state] of Object.entries(states())) if (state) setState(folder, { ...state, preferences: prefs })
        const message = action === "accept" ? "Persoonlijke voorkeur opgeslagen" : action === "once" ? "Alleen deze keer" : action === "reject" ? "Wordt niet meer voorgesteld" : action === "edit" ? "Voorkeur gewijzigd" : "Voorkeur vergeten"
        const restored = prefs.restored?.map((n) => prefs.active.find((r) => r.id === n)?.nl).filter(Boolean).join(" ")
        context.ui.toast.show({ variant: "info", message: restored ? message + ". Weer actief · " + restored : message, duration: restored ? 5000 : 3000 })
      } catch (e) {
        fail("voorkeur opslaan")(e)
      } finally {
        saving(false)
      }
    }
    const projectMenu = contextMenu(context.ui, dpek, isCurrent)
    const showContext = (id: string) => void projectMenu(curDir(), id).catch(fail("projectcontext openen"))
    const browsePrefs = preferenceBrowser(context.ui, dpek, isCurrent, preference)
    const preferenceMenu = (id: string, proposals = false) => void browsePrefs(curDir(), id, proposals).catch(fail("voorkeuren openen"))
    const PreferenceButtons = (props: { id: string }) => (
      <box flexDirection="column">
        <box onMouseUp={() => preferenceMenu(props.id)}>
          <text fg={theme.text.base}>[Alle voorkeuren ({(state()?.preferences?.active.length ?? 0) + (state()?.rules?.rules ?? 0)})]</text>
        </box>
        <ScanChat id={props.id} />
        <box onMouseUp={() => preferenceMenu(props.id, true)}>
          <text fg={state()?.preferences?.proposed.length ? color("warning") : theme.text.muted}>[Openstaande voorstellen ({state()?.preferences?.proposed.length ?? 0})]</text>
        </box>
        <Show when={state()?.repo}>
          <box onMouseUp={() => showContext(props.id)}><text fg={color("info")}>[AGENTS.md en skills]</text></box>
        </Show>
      </box>
    )
    const send = (sessionID: string, a: Action) => {
      if (a.command === "pipeline-refs") return void showBranches(curDir(), sessionID)
      if (a.command === "pipeline-advise") return void showAdvice(curDir(), sessionID)
      if (a.command === "vscode") return void vscode(sessionID)
      if (a.command === "open-url") return openUrl(a.text, a.label)
      if (a.command === "check") return void runCheck(sessionID)
      if (a.aside) return void explorer.forSession(sessionID).ask(a)
      if (a.command === "handover") return void startChat(sessionID, true)
      if (a.command === "wrap-up") return void context.client.session.prompt({ sessionID, text: a.text ?? "" }).catch(fail("afronden"))
      void context.client.session.command({ sessionID, name: a.command, text: a.text ?? "" }).catch(fail(`/${a.command}`))
    }
    const togglePanel = () => (context.ui.panel.current()?.name === PANEL ? context.ui.panel.close() : context.ui.panel.open(PANEL))
    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        { id: "dpek.panel", title: "dpek: paneel open/dicht", group: "dpek", palette: true, slash: { name: "dpek" }, run: () => void togglePanel() },
        { id: "dpek.deploy", title: "dpek: deployment openen", group: "dpek", palette: true, slash: { name: "dpek-deploy" }, run: () => {
          const route = context.ui.router.current()
          if (route.type === "session") openDeploy(route.sessionID)
          else context.ui.toast.show({ message: "Open eerst een gesprek in een Git-repository." })
        } },
        { id: "dpek.pipeline-advise", title: "dpek: pipelineadvies voor deze repo", group: "dpek", palette: true, slash: { name: "dpek-pipelineadvies" }, run: () => {
          const route = context.ui.router.current()
          if (route.type === "session") void showAdvice(curDir(), route.sessionID)
          else context.ui.toast.show({ message: "Open eerst een gesprek in een Git-repository." })
        } },
        { id: "dpek.pipeline-refs", title: "dpek: pipelinebranches bekijken en kiezen", group: "dpek", palette: true, slash: { name: "dpek-pipelinebranches" }, run: () => {
          const route = context.ui.router.current()
          if (route.type === "session") void showBranches(curDir(), route.sessionID)
          else context.ui.toast.show({ message: "Open eerst een gesprek in een Git-repository." })
        } },
        { id: "dpek.context", title: "dpek: AGENTS.md en skills", group: "dpek", palette: true, slash: { name: "dpek-context" }, run: () => {
          const route = context.ui.router.current()
          if (route.type === "session") showContext(route.sessionID)
          else context.ui.toast.show({ message: "Open eerst een gesprek in een Git-repository." })
        } },
        { id: "dpek.preferences", title: "dpek: alle voorkeuren", group: "dpek", palette: true, slash: { name: "dpek-voorkeuren" }, run: () => {
          const route = context.ui.router.current()
          if (route.type === "session") preferenceMenu(route.sessionID)
          else context.ui.toast.show({ message: "Open eerst een gesprek om je voorkeuren te bekijken." })
        } },
        { id: "dpek.budget", title: "dpek: budget wijzigen", group: "dpek", palette: true, slash: { name: "dpek-budget" }, run: () => {
          const route = context.ui.router.current()
          if (route.type === "session") editBudget(route.sessionID)
          else context.ui.toast.show({ message: "Open eerst een gesprek om het budget te wijzigen." })
        } },
        { id: "dpek.new", title: "dpek: nieuw gesprek", group: "dpek", palette: true, slash: { name: "dpek-nieuw" }, run: () => startHere(false) },
        { id: "dpek.stop", title: "dpek: gesprek stoppen of hervatten", group: "dpek", palette: true, slash: { name: "dpek-stop" }, run: () => {
          const route = context.ui.router.current()
          if (route.type === "session") void toggleChat(route.sessionID)
        } },
        { id: "dpek.handover", title: "dpek: verder met overdracht", group: "dpek", palette: true, slash: { name: "dpek-verder" }, run: () => startHere(true) },
        { id: "dpek.sidebar.refresh", title: "dpek: verversen", group: "dpek", palette: true, slash: { name: "dpek-refresh" }, run: () => void ((lastLiveOf[curDir()] = 0), refresh()) },
      ],
    }))

    /** One line: the mark in its colour, the text plain (muted once done). Colour only on the mark keeps it calm. */
    const Line = (props: { mark: string; tone: Tone; text: string; muted?: boolean; indent?: number; bold?: boolean }) => (
      <text fg={props.muted ? theme.text.muted : theme.text.base}>
        {" ".repeat(props.indent ?? 0)}
        <span style={{ fg: color(props.tone) }}>{props.mark}</span> {props.bold ? <b>{props.text}</b> : props.text}
      </text>
    )
    const Label = (props: { text: string; rest?: string }) => (
      <text fg={theme.text.muted}>
        {props.text}
        {props.rest ? <span style={{ fg: theme.text.muted }}> {props.rest}</span> : ""}
      </text>
    )

    /** The subagents at work, one line each, under the agent's line. */
    const Subagents = (props: { sessionID: string; width: number }) => (
      <For each={subagentsOf(props.sessionID)}>
        {(a) => (
          <box onMouseUp={() => context.ui.router.navigate({ type: "session", sessionID: a.sessionID })}>
            <text fg={theme.text.base}>
              {"  "}● {cut(a.agent, 14)}
              <span style={{ fg: theme.text.muted }}>
                {" "}
                {cut([a.since ? ago(now() - a.since) : "", a.task].filter(Boolean).join(" "), props.width - 20)}
              </span>
            </text>
          </box>
        )}
      </For>
    )

    /** All criteria remain accessible in the panel. Passed ones are muted. */
    const Criteria = (props: { width: number; active: (id: string) => boolean }) => (
      <For each={state()?.goal?.criteria ?? []}>
        {(c) => (
          <box id={`criterion:${c.n}`} onMouseUp={() => showCriterion(c)}>
            <Line
              indent={1}
              mark={MARK[c.result] ?? "○"}
              tone={c.result === "pass" ? "success" : c.result === "fail" ? "error" : "muted"}
              muted={c.result === "pass"}
              bold={props.active(`criterion:${c.n}`)}
              text={cut(`${c.n} ${c.text}`, props.width - 3)}
            />
          </box>
        )}
      </For>
    )

    const showJob = (job: Job) => {
      const details = [job.reason, job.last].filter((v, i, all) => !!v && all.indexOf(v) === i)
      void context.ui.dialog.alert({
        title: `Taak ${job.id} · ${jobLine(job).text}`,
        message: details.join("\n\n") || (job.state === "stale" ? "De taak geeft al langere tijd geen voortgang door." : "Geen extra informatie over deze taak."),
      })
    }
    const JobLine = (props: { job: Job; width: number; active?: boolean }) => (
      <box id={`job:${props.job.id}`} onMouseUp={() => showJob(props.job)}>
        <Line mark={jobLine(props.job).mark} tone={jobLine(props.job).tone} text={cut(jobLine(props.job).text, props.width - 3)} bold={props.active} />
      </box>
    )

    /** The PR head: its number in bold, the builds and comments in marks; the repo's name only where asked. */
    const PrHead = (props: { badge: string; repo?: boolean }) => (
      <box onMouseUp={() => openPR()} flexDirection="row" maxWidth={36} justifyContent="space-between" gap={1}>
        <text fg={theme.text.base} flexShrink={0}><b>PR !{state()?.pr?.id}</b>{state()?.pr?.url ? " ↗" : ""}</text>
        <text fg={theme.text.muted} wrapMode="none" truncate flexShrink={1}>
          {[props.repo ? (state()?.set?.repos.find((r) => r.here)?.name ?? "") : "", props.badge].filter(Boolean).join(" · ")}
        </text>
      </box>
    )
    /** A folding head: ▶ or ▼, a muted label, then whatever follows. */
    const Fold = (props: { id: string; open: boolean; onToggle: () => void; children: JSX.Element; active?: boolean }) => (
      <box id={props.id} onMouseUp={props.onToggle}>
        <text fg={props.active ? theme.text.base : theme.text.muted}>
          <span style={{ fg: props.active ? color("warning") : theme.text.muted }}>{props.open ? "▼" : "▶"}</span> {props.active ? <b>{props.children}</b> : props.children}
        </text>
      </box>
    )

    /** One dpek command's JSON answer; undefined with the error line when it fails. */
    const dpekJson = async (args: string[]): Promise<{ json?: unknown; error?: string }> => {
      const out = await dpek(curDir(), [...args, "--json"])
      if (out === undefined) return { error: "dpek gaf geen antwoord" }
      const at = out.search(/[[{]/)
      try {
        return at < 0 ? { error: out.trim().split("\n")[0] } : { json: JSON.parse(out.slice(at)) }
      } catch {
        return { error: out.trim().split("\n")[0] }
      }
    }

    /** A build of the PR: its run as stages and steps, the failed step's error lines; 1 Herstellen, 2 Opnieuw (after a yes). */
    const showRun = async (sessionID: string, p: Policy) => {
      const pr = state()?.pr?.id
      const dir = curDir()
      if (!p.buildId || !Number.isSafeInteger(p.buildId) || p.buildId <= 0) return void context.ui.dialog.alert({ title: p.name, message: `Status · ${p.status}\nEr is nog geen runnummer bekend. Ververs de PR om het opnieuw te proberen.` })
      context.ui.toast.show({ message: `dpek: run ${p.buildId} ophalen…`, duration: 3000 })
      const trouble = policyMark(p).tone === "error"
      const got = await dpekJson(["pipeline", "timeline", "--run", String(p.buildId), trouble ? "--failed" : "--tasks"])
      const route = context.ui.router.current()
      if (route.type !== "session" || route.sessionID !== sessionID || curDir() !== dir || state()?.pr?.id !== pr) return
      const rows = runRows(got.json as Timeline | undefined, Math.max(40, cols() - 20))
      const fix = () => (context.ui.dialog.clear(), send(sessionID, { label: "Herstellen", command: "fix", text: `run ${p.buildId}`, group: "werk" }))
      const again = async () => {
        const yes = await context.ui.dialog.confirm({ title: "Build opnieuw starten?", message: `${p.name} op PR !${pr} opnieuw starten. Dat kost buildminuten.` })
        if (!yes || !pr || !isCurrent(dir, sessionID) || state()?.pr?.id !== pr) return
        const said = await dpek(dir, ["pr", "requeue", "--pr", String(pr), "--policy", "build"])
        context.ui.toast.show({ variant: said ? "success" : "error", message: said ? cut(said.trim().split("\n")[0], 100) : "dpek: opnieuw starten lukte niet" })
        lastLiveOf[curDir()] = 0
        void refresh()
      }
      context.ui.dialog.show(() => {
        context.keymap.layer(() => ({
          mode: "global",
          priority: 100,
          commands: [
            ...(trouble ? [
              { id: "dpek.run.fix", title: "dpek: herstellen", bind: "1", run: fix },
              { id: "dpek.run.again", title: "dpek: opnieuw", bind: "2", run: () => void again() },
            ] : []),
            { id: "dpek.run.browser", title: "dpek: run in de browser", bind: "3", run: () => openUrl(runUrl(state()?.pr?.url, p.buildId!), "de pipeline-run") },
          ],
        }))
        return (
          <box flexDirection="column" paddingLeft={1} paddingRight={1}>
            <text fg={theme.text.base}>
              <span style={{ fg: color(policyMark(p).tone) }}>{policyMark(p).mark}</span> <b>{p.name}</b>
              <span style={{ fg: theme.text.muted }}> · run {p.buildId} · esc sluit</span>
            </text>
            <Show when={rows.length} fallback={<text fg={theme.text.muted}>{got.error ? cut(got.error, 80) : "geen stappen gevonden"}</text>}>
              <scrollbox height={Math.min(24, rows.length * 2 + 2)}>
                <box flexDirection="column">
                  <For each={rows}>
                    {(r) => (
                      <box flexDirection="column">
                        <Line indent={r.indent * 2} mark={r.mark} tone={r.tone} text={r.text} muted={r.tone === "success"} />
                        <For each={r.errors}>{(e) => <text fg={theme.text.muted}>{" ".repeat(r.indent * 2 + 4)}{e}</text>}</For>
                      </box>
                    )}
                  </For>
                </box>
              </scrollbox>
            </Show>
            <box flexDirection="row" flexWrap="wrap" gap={1} paddingTop={1}>
              <Show when={trouble}>
                <box onMouseUp={fix}>
                  <text fg={theme.text.base}>
                    <b>[1 Herstellen]</b>
                  </text>
                </box>
                <box onMouseUp={() => void again()}>
                  <text fg={theme.text.base}>[2 Opnieuw]</text>
                </box>
              </Show>
              <box onMouseUp={() => openUrl(runUrl(state()?.pr?.url, p.buildId!), "de pipeline-run")}>
                <text fg={theme.text.base}>[3 In browser]</text>
              </box>
            </box>
          </box>
        )
      })
      context.ui.dialog.set({ size: "large" })
    }

    // the branch's Fabric workspace: read only when its block is open (the Fabric API is slow), per folder
    const [fabricOf, setFabricOf] = createSignal<Record<string, FabricSummary | "loading">>({})
    const loadFabric = async () => {
      const dir = curDir()
      setFabricOf((all) => ({ ...all, [dir]: "loading" }))
      const got = await dpekJson(["fabric", "failures"])
      setFabricOf((all) => ({ ...all, [dir]: fabricSummary(got.json, got.error) }))
    }

    const inspect = (sessionID: string, issue?: Attention) => {
      if (issue?.kind === "waiting") return context.ui.panel.close()
      if (issue?.kind === "preference") return preferenceMenu(sessionID, true)
      if (issue?.kind === "build") return void showRun(sessionID, issue.build)
      if (issue?.kind === "criterion") return showCriterion(issue.criterion)
      if (issue?.kind === "job") return showJob(issue.job)
      if (issue?.kind === "threads" && !view.threadsOpen) toggle("threadsOpen")
      if ((issue?.kind === "push" || (!issue && changesLine(state()))) && !view.filesOpen) toggle("filesOpen")
      openPage(sessionID, !issue && state()?.rules?.open ? "meer" : "werk")
    }

    const openStory = (id: string) => {
      const url = storyLink(state())
      if (url) return openUrl(url, "de story")
      const s = state()
      if (s?.story || s?.goal) return void context.ui.dialog.alert({
        title: s.story ? `Story #${s.story}` : "Doel",
        message: [...new Set([s.storyTitle, s.goal?.text, s.branch].filter(Boolean))].join("\n") || "Geen extra gegevens beschikbaar.",
      })
      openPage(id)
    }
    const openPR = () => openUrl(state()?.pr?.url, "de PR")
    const openFiles = (id: string) => {
      if (!view.filesOpen) toggle("filesOpen")
      openPage(id)
    }
    const permissionFor = (id: string) => {
      const requests = data.session.permission.list(id)
      return requests?.length === 1 && requests[0].sessionID === id ? requests[0] : undefined
    }
    const actionFor = (id: string) => {
      const b = factsOf(id)?.budget
      if (b?.stopped) return { kind: "budget", label: b.progress ? "Budget bereikt" : "Budget onbekend", next: b.progress ? "Wijzig limiet" : "Opnieuw meten" } as const
      if (permissionFor(id)) return { kind: "permission", label: "Toestemming", next: "Bekijk aanvraag" } as const
      if (data.session.status(id) === "running" || data.session.form.list(id)?.length || data.session.permission.list(id)?.length) return
      const hint = overrideHint(data.session.message?.list(id) ?? [])
      if (hint) return { kind: "hint", ...hint, next: "Bekijk override" } as const
    }
    const overviewOf = (id: string) => {
      const info = overview(state(), agentOf(id), factsOf(id)?.tasks)
      const action = actionFor(id)
      if (!action) return { ...info, action }
      const primary = { mark: "⏸", text: action.kind === "hint" ? "Override · " + action.label : action.label + " · " + action.next, tone: "warning" as const }
      return { ...info, action, primary, issue: undefined, build: undefined, job: undefined, next: "Open paneel" }
    }
    type Info = ReturnType<typeof overviewOf>
    const inspectAction = async (id: string, action: NonNullable<Info["action"]>) => {
      const dir = curDir()
      if (!isCurrent(dir, id) || JSON.stringify(actionFor(id)) !== JSON.stringify(action)) return
      if (action.kind === "budget") return editBudget(id)
      if (action.kind === "hint") return context.ui.dialog.alert({ title: "Eenmalige uitzondering", message: action.detail })
      const current = () => isCurrent(dir, id) && actionFor(id)?.kind === "permission" ? permissionFor(id) : undefined
      const result = await allowOnce(id, current,
        message => context.ui.dialog.confirm({ title: "Deze aanvraag één keer toestaan?", message }),
        requestID => context.client.permission.reply({ sessionID: id, requestID, decision: "once" }))
      if (result) context.ui.toast.show({ message: result === "expired" ? "Aanvraag gewijzigd. Controleer de huidige aanvraag." : "Bekijk de volledige aanvraag in OpenCode." })
    }
    const runOf = (info: Info) => info.issue?.kind === "build" ? info.issue.build : info.build
    const buildLink = (info: Info) => {
      const id = runOf(info)?.buildId
      return id ? runUrl(state()?.pr?.url, id) : undefined
    }
    // A linked headline goes to the exact run. The next step opens its timeline inside OpenCode.
    const inspectOverview = (id: string, info: Info) => {
      if (info.action) return void inspectAction(id, info.action).catch(fail("de aanvraag bekijken"))
      const url = buildLink(info)
      if (url) return openUrl(url, "de pipeline-run")
      if (info.build) return void showRun(id, info.build)
      if (info.job) return showJob(info.job)
      inspect(id, info.issue)
    }
    const showTasks = async (id: string, info: Info) => {
      const dir = curDir()
      const lines = await taskDetails(configHome(), id)
      if (!isCurrent(dir, id)) return
      const totals = `${info.count} klaar · ${info.todo?.open} open · ${info.todo?.waiting} wachtend`
      await context.ui.dialog.alert({ title: "Chattaken", message: [totals, ...lines].join("\n") })
    }
    const inspectNext = (id: string, info: Info) => {
      if (info.issue) return inspect(id, info.issue)
      if (info.build && info.next === "Controleer de build") return void showRun(id, info.build)
      if (info.next === "Bekijk open criteria") return openPage(id)
      if (state()?.pr && info.next.includes("PR")) return openPR()
      inspect(id)
    }
    const Next = (p: { id: string; info: Info }) => (
      <Show when={p.info.next !== "Open paneel" && p.info.issue?.kind !== "waiting"}>
        <box onMouseUp={() => inspectNext(p.id, p.info)}>
          <text fg={color("info")}>→ {p.info.next}</text>
        </box>
      </Show>
    )

    // The highest-priority line remains clickable when folded. No "done" inference from a quiet chat.
    context.ui.slot({
      append: "sidebar.content",
      render: (props) => {
        const agent = createMemo(() => agentOf(props.sessionID))
        const info = createMemo(() => overviewOf(props.sessionID))
        const issue = () => info().issue
        const primary = () => info().primary
        const inspectNow = () => inspectOverview(props.sessionID, info())
        const jobs = () => liveJobs(state()).filter((j) => {
          const top = issue()
          return (top?.kind !== "job" || top.job.id !== j.id) && j.id !== info().job?.id
        })
        const work = () => openPage(props.sessionID)
        const more = () => openPage(props.sessionID, "meer")
        const repos = () => reposHead(state()?.set)
        const changes = () => repos()?.open ? repos()!.text : changesLine(state())
        return (
          <box flexDirection="column" paddingTop={1} maxWidth={36}>
            <box flexDirection="row" justifyContent="space-between">
              <box onMouseUp={() => toggle("folded")} flexGrow={1} flexShrink={1}>
                <text fg={theme.text.base} wrapMode="none" truncate>{view.folded ? "▶" : "▼"} <b>{view.folded ? cut(heading(state()), 32) : "DPEK"}</b></text>
              </box>
              <Show when={!view.folded && state()?.story}>
                <box onMouseUp={() => openStory(props.sessionID)}><text fg={color("info")}>#{state()?.story}{storyLink(state()) ? " ↗" : ""}</text></box>
              </Show>
            </box>
            <Show when={!view.folded && info().title && info().title !== data.session.get(props.sessionID)?.title}>
              <box onMouseUp={() => openStory(props.sessionID)}>
                <text fg={theme.text.base} wrapMode="none" truncate>{cut(info().title, 36)}</text>
              </box>
            </Show>
            <box onMouseUp={inspectNow}>
              <Line mark={primary().mark} tone={primary().tone} text={cut(primary().text, 32) + (buildLink(info()) ? " ↗" : "")} muted={primary().tone === "muted"} bold={!!issue()} />
            </box>
            <Show when={!view.folded}>
              <Next id={props.sessionID} info={info()} />
              <Show when={(issue() || info().build || info().job) && issue()?.kind !== "waiting" && agent().tone === "info"}>
                <box onMouseUp={work}><Line mark={agent().mark} tone={agent().tone} text={cut(agent().text, 32)} /></box>
              </Show>
              <Subagents sessionID={props.sessionID} width={34} />
              <Progress info={info()} open={() => info().todo ? void showTasks(props.sessionID, info()) : work()} detail={showCriterion} />
              <Show when={state()?.repo} fallback={<text fg={theme.text.muted}>{state() ? "Geen Git-repo in deze map" : "Projectgegevens laden…"}</text>}>
                <Show when={state()?.pr}>
                  <box paddingTop={1}><PrHead badge={info().badge} /></box>
                </Show>
                <Show when={jobs().length}>
                  <box onMouseUp={() => { if (!view.jobsOpen) toggle("jobsOpen"); work() }}>
                    <text fg={theme.text.muted}>{cut(`Taken ${jobsHead(state())}`, 34)}</text>
                  </box>
                  <For each={jobs().slice(0, 2)}>{(j) => <JobLine job={j} width={34} />}</For>
                </Show>
                <Show when={changes() && (issue()?.kind !== "push" || state()?.dirty || repos())}>
                  <box onMouseUp={() => {
                    if (repos() && !view.reposOpen) toggle("reposOpen")
                    if (!repos() && !view.filesOpen) toggle("filesOpen")
                    work()
                  }}>
                    <text fg={theme.text.muted}>{cut(changes(), 34)}</text>
                  </box>
                </Show>
                <Show when={state()?.rules?.open}>
                  <box onMouseUp={more}>
                    <Line mark="?" tone="warning" text={`Projectregels · ${state()?.rules?.open} te beslissen`} />
                  </box>
                </Show>
                <Show when={!changes() && state()?.fileCount}>
                  <box onMouseUp={() => openFiles(props.sessionID)}>
                    <text fg={theme.text.muted}>{state()?.fileCount} {state()?.fileCount === 1 ? "bestand" : "bestanden"} gewijzigd</text>
                  </box>
                </Show>
              </Show>

              <PreferenceButtons id={props.sessionID} />
              <Budget budget={factsOf(props.sessionID)?.budget} edit={() => editBudget(props.sessionID)} />
              <Chats stopped={!!factsOf(props.sessionID)?.transfer} exit={() => void toggleChat(props.sessionID)} start={transfer => void startChat(props.sessionID, transfer)} />
              <box flexDirection="row" flexWrap="wrap" justifyContent="space-between" gap={1} paddingTop={1}>
                <box onMouseUp={work}><text fg={theme.text.base}>[Paneel · /dpek]</text></box>
                <box onMouseUp={() => openPage(props.sessionID, "btw")}><text fg={color("info")}>[/btw]</text></box>
                <box onMouseUp={() => send(props.sessionID, BROWSE)}><text fg={theme.text.base}>[{BROWSE.label}]</text></box>
              </box>
            </Show>
          </box>
        )
      },
    })

    // The footer is also present when opencode hides its own sidebar.
    context.ui.slot({
      append: "prompt.footer.status",
      render: (props) => {
        createEffect(() => { if (props.sessionID) explorer.promptMode(props.sessionID, props.mode) })
        return (
          <Show when={props.sessionID && state()?.repo}>
            <box onMouseUp={() => void togglePanel()}>
              <text fg={theme.text.muted} wrapMode="none">
                {chipLine(state(), agentOf(props.sessionID!), subagentsOf(props.sessionID!).length, cols(), true)}
              </text>
            </box>
          </Show>
        )
      },
    })

    // Give native questions the full composer. The overview and both chat actions work without a sidebar.
    context.ui.slot({
      append: "session.composer.top",
      render: (props) => {
        const info = createMemo(() => overviewOf(props.sessionID))
        return (
          <Show when={factsOf(props.sessionID)?.transfer} fallback={
            <Composer exit={() => void toggleChat(props.sessionID)} info={info()} columns={cols()} inspect={() => inspectOverview(props.sessionID, info())}
              button={button()} deploy={() => openDeploy(props.sessionID)}
              open={() => openPage(props.sessionID)} start={transfer => void startChat(props.sessionID, transfer)} />
          }>
            {result => <box>
              <text fg={color("muted")}>{report(result())}</text>
              <box flexDirection="row" gap={1} flexWrap="wrap">
                <Show when={result().next}>{id => <box onMouseUp={() => context.ui.router.navigate({ type: "session", sessionID: id() })}>
                  <text fg={color("info")}>[Open vervolg]</text>
                </box>}</Show>
                <box onMouseUp={() => void startChat(props.sessionID)}><text fg={color("info")}>[+ Nieuw]</text></box>
                <box flexDirection="row" gap={1}>
                  <box onMouseUp={() => openDeploy(props.sessionID)}><text fg={color(button().tone)}>[{button().label}]</text></box>
                  <box onMouseUp={() => void toggleChat(props.sessionID)}><text fg={color("info")}>[Hervat]</text></box>
                </box>
              </box>
            </box>}
          </Show>
        )
      },
    })

    // 4 the panel: the blocks scroll, the buttons stay at the bottom; below 80 columns a compact form
    const busyOf = (sessionID: string) => data.session.status(sessionID) === "running" || subagentsOf(sessionID).length > 0
    context.ui.slot({
      append: "session.panel",
      render: (props) => {
        createEffect(() => {
          if (props.name === PANEL && Date.now() - (lastReadOf[curDir()] ?? Date.now()) >= MIN_GAP_MS) void refresh()
        })
        const x = explorer.forSession(props.sessionID)
        const page = () => x.panel().page
        const work = () => page() === "werk"
        const width = () => Math.max(30, props.width - 4)
        const compact = () => props.width < 80
        const narrow = () => props.width < 54
        // the numbers stay next to the names, also on a wide screen
        const pathWidth = () => Math.min(36, Math.max(16, width() - 18))
        const details = createMemo(() => overviewOf(props.sessionID))
        const issue = () => details().issue
        const builds = () => buildsToList(state()?.checks).filter(p =>
          !narrow() || !p.buildId || p.buildId !== runOf(details())?.buildId || (!issue() && details().next !== "Controleer de build"))
        const [allFiles, setAllFiles] = createSignal(false)
        let scroll: ScrollBoxRenderable | undefined
        const scrolling = (box: ScrollBoxRenderable) => { scroll = box }
        // the comments chosen to process (a click on a comment), by thread id
        const [chosen, setChosen] = createSignal<number[]>([])
        const pick = (id?: number) => id && setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]))
        const chosenAction = () => reviewOnly((state()?.threads ?? []).filter((t) => t.id && chosen().includes(t.id)))
        const press = (a: Action) => {
          if (a.command === "commit" && a.text === "--push" && (state()?.deploy?.supported || state()?.branch?.startsWith("feature/"))) {
            return void deploy.act(props.sessionID, "push", !state()?.dirty)
          }
          send(props.sessionID, a)
          if (!a.aside && !a.local) context.keymap.dispatch("pane.focus.left")
        }
        const keys = [..."0123456789abcedhilmnopqstuvwxyz-.="]
        // the keyboard: ↑ ↓ (or k j) walk the rows, Enter opens or folds, space ticks a comment
        type Stop = { id: string; enter: () => void; space?: () => void }
        const stops = createMemo<Stop[]>(() => {
          const st = state()
          const out: Stop[] = []
          for (const c of st?.goal?.criteria ?? []) out.push({ id: `criterion:${c.n}`, enter: () => showCriterion(c) })
          if (st?.preferences) {
            out.push({ id: "prefs", enter: () => toggle("preferencesOpen") })
            if (view.preferencesOpen) for (const r of preferenceRows(st.preferences))
              for (const b of r.choices) out.push({ id: b.key, enter: () => void preference(r.id, b.action) })
          }
          if (st?.pr) for (const p of builds()) out.push({ id: `build:${p.name}`, enter: () => void showRun(props.sessionID, p) })
          if ((st?.threads ?? []).length) {
            out.push({ id: "threads", enter: () => toggle("threadsOpen") })
            if (view.threadsOpen) for (const t of st!.threads!) out.push({ id: `thread:${t.id ?? t.text}`, enter: () => pick(t.id), space: () => pick(t.id) })
          }
          if (reposHead(st?.set)) out.push({ id: "repos", enter: () => toggle("reposOpen") })
          const fb = filesBlock(st?.files, allFiles())
          if (fb) {
            out.push({ id: "files", enter: () => toggle("filesOpen") })
            if (view.filesOpen) {
              const all = filesBlock(st?.files, true)!.rows
              for (const x of fb.rows) out.push({ id: `file:${x.path}`, enter: () => showDiff(all, all.indexOf(x)) })
            }
          }
          if (st?.fabric) out.push({ id: "fabric", enter: () => openFabric() })
          if (compact() && (st?.jobs ?? []).length) out.push({ id: "jobs", enter: () => toggle("jobsOpen") })
          if (!compact() || view.jobsOpen) for (const j of liveJobs(st)) out.push({ id: `job:${j.id}`, enter: () => showJob(j) })
          return out
        })
        const [at, setAt] = createSignal(-1)
        const isCur = (id: string) => stops()[at()]?.id === id
        const move = (step: number) => {
          if (!work() || !stops().length) return scroll?.scrollBy(step)
          const target = Math.max(0, Math.min(stops().length - 1, at() + step))
          if (target === at()) return scroll?.scrollBy(step)
          setAt(target)
          scroll?.scrollChildIntoView?.(stops()[target].id, { inset: 1 })
        }
        const openFabric = () => {
          const opening = !view.fabricOpen
          toggle("fabricOpen")
          if (opening && !fabricOf()[curDir()]) void loadFabric()
        }
        const refreshPanel = () => {
          if (page() === "deploy") return void deploy.act(props.sessionID, "refresh")
          if (page() === "visual") return void x.reload()
          lastLiveOf[curDir()] = 0
          void refresh()
        }
        const acts = () => actions(state(), busyOf(props.sessionID))
        const { Navigation, Questions, Visual, Work, More, invoke: navigate } = pageControls(context, x, state, acts, press, narrow, () => openDeploy(props.sessionID))
        const invoke = (key: string) => {
          if (page() === "deploy" && !"0blmv.".includes(key)) return void deploy.act(props.sessionID, key)
          navigate(key)
        }
        const changeOption = (step: number): void | false => {
          if (page() !== "visual" || !x.picture().diagram) return false
          const n = x.picture().diagram!.options.length
          if (n < 2) return false
          x.choose((x.picture().option + step + n) % n)
        }
        context.keymap.layer(() => ({
          priority: 10,
          enabled: () => props.name === PANEL && props.focused,
          commands: [
            { id: "dpek.panel.close", title: "dpek: paneel sluiten", bind: "escape", run: () => props.close() },
            { id: "dpek.panel.refresh", title: "dpek: verversen", bind: "r", run: refreshPanel },
            { id: "dpek.panel.fullscreen", title: "dpek: volledig scherm", bind: "f", run: () => props.toggleFullscreen() },
            { id: "dpek.panel.more", title: "dpek: meer", bind: "?", run: () => x.page("meer") },
            ...keys.map((k) => ({ id: `dpek.panel.key.${k}`, title: `dpek: knop ${k}`, bind: k, run: () => page() === "meer" && k === "1" ? preferenceMenu(props.sessionID) : invoke(k) })),
            { id: "dpek.panel.diff", title: "dpek: diff", bind: "g", run: () => context.keymap.dispatch("diff.open") },
            { id: "dpek.panel.down", title: "dpek: volgende regel", bind: "down,j", run: () => move(1) },
            { id: "dpek.panel.up", title: "dpek: vorige regel", bind: "up,k", run: () => move(-1) },
            { id: "dpek.panel.pageup", title: "dpek: pagina omhoog", bind: "pageup", run: () => scroll?.scrollBy(-0.9, "viewport") },
            { id: "dpek.panel.pagedown", title: "dpek: pagina omlaag", bind: "pagedown", run: () => scroll?.scrollBy(0.9, "viewport") },
            { id: "dpek.panel.left", title: "dpek: vorige optie", bind: "left", run: () => changeOption(-1) },
            { id: "dpek.panel.right", title: "dpek: volgende optie", bind: "right", run: () => changeOption(1) },
            { id: "dpek.panel.open", title: "dpek: openen", bind: "return", run: () => {
              if (work()) (stops()[at()]?.enter ?? (() => inspect(props.sessionID, issue())))()
            } },
            { id: "dpek.panel.tick", title: "dpek: aanvinken", bind: "space", run: () => { if (work()) (stops()[at()]?.space ?? stops()[at()]?.enter)?.() } },
          ],
        }))
        return (
          <Show when={props.name === PANEL}>
            <box flexDirection="column" paddingLeft={1} paddingRight={1} height="100%">
              <box flexDirection="column" flexShrink={0} paddingBottom={1}>
                <box onMouseUp={() => openStory(props.sessionID)}><text fg={theme.text.base} wrapMode="none" truncate><b>{cut(heading(state()), width() - 2)}</b>{storyLink(state()) ? " ↗" : ""}</text></box>
                <Navigation />
              </box>
              <Show when={work()}>
                <scrollbox ref={scrolling} flexGrow={1}>
                  <box flexDirection="column" gap={compact() ? 0 : 1}>
                  <box flexDirection="column">
                    <box onMouseUp={() => inspectOverview(props.sessionID, details())}>
                      <Line mark={details().primary.mark} tone={details().primary.tone} text={cut(details().primary.text, width() - 4) + (buildLink(details()) ? " ↗" : "")} bold={!!issue()} muted={details().primary.tone === "muted"} />
                    </box>
                    <Next id={props.sessionID} info={details()} />
                    <Subagents sessionID={props.sessionID} width={width()} />
                    <Show when={!narrow() && state()?.branch}>
                      <box onMouseUp={() => state()?.files?.length ? openFiles(props.sessionID) : openStory(props.sessionID)}>
                        <text fg={theme.text.muted} wrapMode="none" truncate>{cut([state()?.branch, changesLine(state())].filter(Boolean).join(" · "), width())}</text>
                      </box>
                    </Show>
                    <Show when={state() && !state()?.repo}>
                      <text fg={theme.text.muted}>Geen Git-repo in deze map. Je kunt wel een vraag stellen.</text>
                    </Show>
                  </box>
                  <Show when={details().progress}>
                    <box flexDirection="column" paddingBottom={compact() ? 1 : 0}>
                      <Progress info={details()} full open={() => {
                        if (details().todo) return void showTasks(props.sessionID, details())
                        const c = details().shown.find(c => c.result !== "pass") ?? details().shown[0]
                        if (c) showCriterion(c)
                      }} detail={showCriterion} />
                      <Show when={state()?.storyTitle && state()?.goal?.text && state()?.storyTitle !== state()?.goal?.text}>
                        <box onMouseUp={() => openStory(props.sessionID)}><Label text={cut(state()?.goal?.text, width())} /></box>
                      </Show>
                      <Criteria width={width()} active={isCur} />
                    </box>
                  </Show>
                  <Show when={state()?.preferences}>
                    {(p) => (
                      <box flexDirection="column">
                        <Fold id="prefs" open={view.preferencesOpen} onToggle={() => toggle("preferencesOpen")} active={isCur("prefs")}>
                          {preferenceHead(p())}
                        </Fold>
                        <Show when={view.preferencesOpen}>
                          <PreferenceButtons id={props.sessionID} />
                          <text fg={theme.text.muted}>Alleen op deze pc · {p().mode === "auto" ? `stijl automatisch na ${p().after} gesprekken` : p().mode === "ask" ? "eerst vragen" : "leren uit"}</text>
                          <For each={preferenceRows(p())}>
                            {(r) => (
                              <box flexDirection="column" paddingTop={1}>
                                <text fg={r.ask ? theme.text.base : r.watching ? theme.text.muted : color("success")}><b>{r.ask ? "?" : r.watching ? "·" : "✓"} {r.nl}</b>{r.ask ? " Voortaan zo?" : ""}</text>
                                <text fg={theme.text.muted}>#{r.id} · {r.why}</text>
                                <box flexDirection="row" flexWrap="wrap" gap={1}>
                                  <For each={r.choices}>
                                    {(b) => (
                                      <box id={b.key} onMouseUp={() => void preference(r.id, b.action)}>
                                        <text fg={savingPreference() ? theme.text.muted : isCur(b.key) ? color("warning") : theme.text.base}>
                                          {isCur(b.key) ? "›" : ""}[{b.label}]
                                        </text>
                                      </box>
                                    )}
                                  </For>
                                </box>
                              </box>
                            )}
                          </For>
                          <Show when={p().seen > (p().observed?.length ?? 0)}><text fg={theme.text.muted}>Overige signalen · dpek prefs list --all</text></Show>
                          <text fg={theme.text.muted}>/voorkeuren · toevoegen of leren instellen</text>
                        </Show>
                      </box>
                    )}
                  </Show>
                  {/* the PR: only what is not green, the comments folded */}
                  <Show when={state()?.pr}>
                    <box flexDirection="column">
                      <PrHead repo={!compact()} badge={details().badge} />
                      <For each={builds()}>
                        {(p) => (
                          <box id={`build:${p.name}`} onMouseUp={() => void showRun(props.sessionID, p)}>
                            <Line indent={1} mark={policyMark(p).mark} tone={policyMark(p).tone} text={cut(`${p.name}${p.buildId ? ` · run ${p.buildId}` : ""}`, width() - 4)} bold={isCur(`build:${p.name}`)} />
                          </box>
                        )}
                      </For>
                      <Show when={(state()?.threads ?? []).length}>
                        <Fold id="threads" open={view.threadsOpen} onToggle={() => toggle("threadsOpen")} active={isCur("threads")}>
                          {(state()?.threads ?? []).length === 1 ? "1 reactie" : `${(state()?.threads ?? []).length} reacties`}
                        </Fold>
                        <For each={view.threadsOpen ? (state()?.threads ?? []) : []}>
                          {(t) => (
                            <box id={`thread:${t.id ?? t.text}`} onMouseUp={() => pick(t.id)}>
                            <text fg={theme.text.base}>
                              {isCur(`thread:${t.id ?? t.text}`) ? " ›" : "  "}
                              <span style={{ fg: t.id && chosen().includes(t.id) ? color("warning") : theme.text.muted }}>{t.id && chosen().includes(t.id) ? "●" : "○"}</span>{" "}
                              {cut(t.author.split(" ")[0], 8).padEnd(5)}
                              <span style={{ fg: theme.text.muted }}>
                                {" "}
                                {cut([t.file ? `${t.file.split("/").pop()}${t.line ? `:${t.line}` : ""}` : "", t.text].filter(Boolean).join(" "), width() - 16)}
                              </span>
                            </text>
                            </box>
                          )}
                        </For>
                        <Show when={view.threadsOpen}>
                          <Show when={chosenAction()} fallback={<text fg={theme.text.muted}>{"    "}klik (of spatie) om alleen die te verwerken</text>}>
                            {(a) => (
                              <box flexDirection="row" gap={2}>
                                <box onMouseUp={() => (press(a()), setChosen([]))}>
                                  <text fg={theme.text.base}>
                                    {"    "}
                                    <b>[{a().label}]</b>
                                  </text>
                                </box>
                                <box onMouseUp={() => setChosen([])}>
                                  <text fg={theme.text.muted}>[wissen]</text>
                                </box>
                              </box>
                            )}
                          </Show>
                        </Show>
                      </Show>
                    </box>
                  </Show>
                  {/* the details: Repos and Bestanden, folded, right under each other */}
                  <Show when={reposHead(state()?.set) || filesBlock(state()?.files)}>
                    <box flexDirection="column">
                      <Show when={reposHead(state()?.set)}>
                        {(h) => (
                          <box flexDirection="column">
                            <Fold id="repos" open={view.reposOpen} onToggle={() => toggle("reposOpen")} active={isCur("repos")}>
                              Repo’s {state()!.set!.repos.length} · <span style={{ fg: h().open ? color("warning") : theme.text.muted }}>{h().text}</span>
                            </Fold>
                            <For each={view.reposOpen ? state()!.set!.repos : []}>
                              {(r) => (
                                <text fg={theme.text.base}>
                                  {r.here ? " › " : "   "}
                                  {r.here ? <b>{cut(r.name, 14).padEnd(14)}</b> : cut(r.name, 14).padEnd(14)}{" "}
                                  <span style={{ fg: repoState(r).marks === "✓" ? theme.text.muted : color("warning") }}>{repoState(r).marks.padEnd(6)}</span>
                                  <span style={{ fg: theme.text.muted }}>
                                    {repoState(r).pr}
                                    {r.branch !== state()?.branch ? ` (${cut(r.branch, 16)})` : ""}
                                  </span>
                                </text>
                              )}
                            </For>
                          </box>
                        )}
                      </Show>
                      <Show when={filesBlock(state()?.files, allFiles())}>
                        {(f) => (
                          <box flexDirection="column">
                            <box flexDirection="row" gap={2}>
                              <Fold id="files" open={view.filesOpen} onToggle={() => toggle("filesOpen")} active={isCur("files")}>
                                Bestanden {(state()?.fileCount ?? 0) > 30 ? `30 van ${state()?.fileCount}` : f().head}
                                {f().uncommitted ? <span style={{ fg: color("warning") }}> · {state()?.uncommitted ?? f().uncommitted} niet gecommit</span> : ""}
                              </Fold>
                              <box onMouseUp={() => context.keymap.dispatch("diff.open")}>
                                <text fg={theme.text.base}>[g Diff]</text>
                              </box>
                            </box>
                            <For each={view.filesOpen ? f().rows : []}>
                              {(x) => (
                                <box id={`file:${x.path}`} onMouseUp={() => showDiff(filesBlock(state()?.files, true)!.rows, filesBlock(state()?.files, true)!.rows.indexOf(x))}>
                                  <text fg={theme.text.base}>
                                    {isCur(`file:${x.path}`) ? " ›" : "  "}
                                    <span style={{ fg: color("warning") }}>{x.uncommitted ? "±" : " "}</span>{" "}
                                    {isCur(`file:${x.path}`) ? <b>{cutLeft(x.path, pathWidth()).padEnd(pathWidth())}</b> : cutLeft(x.path, pathWidth()).padEnd(pathWidth())}
                                    <span style={{ fg: theme.text.muted }}>
                                      {(x.add ? `+${x.add}` : "").padStart(5)} {x.del ? `−${x.del}` : ""}
                                    </span>
                                  </text>
                                </box>
                              )}
                            </For>
                            <Show when={view.filesOpen && (f().more || allFiles())}>
                              <box onMouseUp={() => setAllFiles((x) => !x)}>
                                <text fg={theme.text.muted}>{f().more ? `    +${f().more} meer` : "    minder"}</text>
                              </box>
                            </Show>
                          </box>
                        )}
                      </Show>
                    </box>
                  </Show>
                  <Budget budget={factsOf(props.sessionID)?.budget} edit={() => editBudget(props.sessionID)} />
                  <box paddingBottom={narrow() ? 0 : 1}><Chats stopped={!!factsOf(props.sessionID)?.transfer} exit={() => void toggleChat(props.sessionID)} inline={narrow()} start={transfer => void startChat(props.sessionID, transfer)} /></box>
                  {/* Fabric: the branch's workspace, read when unfolded */}
                  <Show when={state()?.fabric}>
                    <box flexDirection="column">
                      <Fold id="fabric" open={view.fabricOpen} onToggle={openFabric} active={isCur("fabric")}>
                        Fabric
                        {(() => {
                          const f = fabricOf()[curDir()]
                          if (!f) return ""
                          if (f === "loading") return " · laden…"
                          if (f.note) return ` · ${f.note}`
                          return ` ${f.workspace ?? ""} · ${f.failed ? `✗ ${f.failed.item}${f.more ? ` +${f.more}` : ""}` : "✓ geen mislukte runs"}${f.active ? ` · ${f.active} actief` : ""}`
                        })()}
                      </Fold>
                      <Show when={view.fabricOpen && typeof fabricOf()[curDir()] === "object" && (fabricOf()[curDir()] as FabricSummary).failed}>
                        {(() => {
                          const f = fabricOf()[curDir()] as FabricSummary
                          return (
                            <box flexDirection="column">
                              <Show when={f.error}>
                                <text fg={theme.text.muted}>{"    "}{cut(f.error, width() - 6)}</text>
                              </Show>
                              <box flexDirection="row" gap={1}>
                                <text>{"   "}</text>
                                <box onMouseUp={() => press({ label: "Herstellen", command: "fix", text: `Fabric ${f.failed!.item}, job ${f.failed!.job}, workspace ${f.workspace}`, group: "werk" })}>
                                  <text fg={theme.text.base}>
                                    <b>[Herstellen]</b>
                                  </text>
                                </box>
                                <box
                                  onMouseUp={async () => {
                                    const yes = await context.ui.dialog.confirm({ title: "Opnieuw draaien in Fabric?", message: `${f.failed!.item} opnieuw draaien in workspace ${f.workspace}. Dat schrijft data in die workspace.` })
                                    if (yes) void context.client.session.prompt({ sessionID: props.sessionID, text: `Draai ${f.failed!.item} opnieuw in Fabric-workspace ${f.workspace} (dpek fabric run) en wacht op de uitkomst.` })
                                  }}
                                >
                                  <text fg={theme.text.base}>[Opnieuw]</text>
                                </box>
                                <box onMouseUp={() => void loadFabric()}>
                                  <text fg={theme.text.muted}>[ververs]</text>
                                </box>
                              </box>
                            </box>
                          )
                        })()}
                      </Show>
                    </box>
                  </Show>
                  {/* jobs: a list where there is room, a folded count when narrow */}
                  <Show when={(state()?.jobs ?? []).length}>
                    <box flexDirection="column">
                      <Show when={compact()} fallback={<Label text={`Taken ${jobsHead(state())}`} />}>
                        <Fold id="jobs" open={view.jobsOpen} onToggle={() => toggle("jobsOpen")} active={isCur("jobs")}>
                          Taken {jobsHead(state())}
                        </Fold>
                      </Show>
                      <For each={!compact() || view.jobsOpen ? (state()?.jobs ?? []) : []}>{(j) => <JobLine job={j} width={width()} active={isCur(`job:${j.id}`)} />}</For>
                    </box>
                  </Show>
                  </box>
                </scrollbox>
                <box flexDirection="column" paddingTop={narrow() ? 0 : 1} flexShrink={0}><Work /></box>
              </Show>
              <Show when={page() === "btw"}>
                <scrollbox ref={scrolling} flexGrow={1}><Questions /></scrollbox>
              </Show>
              <Show when={page() === "deploy"}>
                <scrollbox ref={scrolling} flexGrow={1}><Deploy view={deployView()} invoke={invoke} /></scrollbox>
              </Show>
              <Show when={page() === "visual"}>
                <scrollbox ref={scrolling} flexGrow={1}><Visual /></scrollbox>
              </Show>
              <Show when={page() === "meer"}>
                <scrollbox ref={scrolling} flexGrow={1}>
                  <box flexDirection="column" gap={1}>
                    <More />
                    <Show when={rulesLine(state())}>
                      {(r) => <Line mark={r().mark} tone={r().tone} text={r().text} muted={r().tone !== "warning"} />}
                    </Show>
                    <PreferenceButtons id={props.sessionID} />
                  </box>
                </scrollbox>
              </Show>
              <box flexShrink={0} flexDirection="row" flexWrap="wrap" gap={1} paddingTop={narrow() ? 0 : 1}>
                <box onMouseUp={() => invoke("v")}><text fg={color("info")}>{narrow() ? "[v Vraag]" : "[v Vraag · /btw]"}</text></box>
                <Show when={!narrow()}><text fg={theme.text.muted}>{work() && !compact() ? "↑↓ kies · ⏎ open" : "↑↓ scroll"}</text></Show>
                <box onMouseUp={() => props.toggleFullscreen()}><text fg={theme.text.muted}>{narrow() ? "f vol" : "f volledig"}</text></box>
                <box onMouseUp={refreshPanel}><text fg={theme.text.muted}>r ververs</text></box>
                <box onMouseUp={() => props.close()}><text fg={theme.text.muted}>esc sluit</text></box>
              </box>
            </box>
          </Show>
        )
      },
    })

    return () => {
      budgetRead++
      deploy.dispose()
      stopBranch()
      terminal?.off?.("focus", onFocus)
      terminal?.off?.("blur", onBlur)
      stopTurn()
      stopTool()
      stopHandoff()
      clearInterval(live)
      clearInterval(tick)
      ;(context.renderer as unknown as { off?: (e: string, f: () => void) => void })?.off?.("resize", onResize)
      process.stdout.off?.("resize", onResize)
      if (timer) clearTimeout(timer)
    }
  },
})
