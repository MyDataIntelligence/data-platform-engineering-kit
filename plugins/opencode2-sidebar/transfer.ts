import type { Plugin } from "@opencode/plugin/tui"
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { amount, validSession } from "./summary.ts"

type Client = Plugin.Context["client"]
type Receipt = { sessionID: string; next?: string; agents: number; jobs: number; watches: number; usage: string }
const pause = () => new Promise(resolve => setTimeout(resolve, 200))
const filename = (home: string, id: string) => join(home, "sessions", "transfer-" + id + ".json")

export async function receipt(home: string, id: string): Promise<Receipt | undefined> {
  if (!validSession(id)) return
  try {
    const saved = JSON.parse(await readFile(filename(home, id), "utf8"))
    if (saved.sessionID === id && (saved.next === undefined || validSession(saved.next))) return saved
  } catch { /* no transfer */ }
}

export function report(r: Receipt) {
  return [
    r.next ? "Dit gesprek is gestopt. Je gaat verder in een nieuw gesprek." : "Gesprek gestopt. De geschiedenis blijft bewaard.",
    "Beëindigd · " + ([
      r.agents && (r.agents === 1 ? "1 subagent" : r.agents + " subagents"),
      r.jobs && (r.jobs === 1 ? "1 achtergrondtaak" : r.jobs + " achtergrondtaken"),
      r.watches && (r.watches === 1 ? "1 DPEK-wachttaak" : r.watches + " DPEK-wachttaken"),
    ].filter(Boolean).join(" · ") || "alleen het gesprek"),
    r.usage,
    ...(r.next ? ["Open het vervolg vanuit dezelfde werkmap met", "opencode --session " + r.next] : []),
  ].join("\n")
}

async function usage(home: string, id: string, cost: number) {
  const values: string[] = []
  try {
    const b = JSON.parse(await readFile(join(home, "sessions", "budget-" + id + ".json"), "utf8"))
    const usd = b.state?.chatUsedUsd
    if (b.sessionID === id && b.state?.measuredBy === "endpoint" && Number.isFinite(usd))
      values.push("Laatste Copilot-meting · " + Math.round(usd * 100) + " AI-credits (account sinds chatstart)")
    if (b.sessionID === id && b.state?.measuredBy === "opencode" && Number.isFinite(usd)) cost = Math.max(cost || 0, usd)
  } catch { /* no budget */ }
  if (Number.isFinite(cost) && cost > 0) values.push("OpenCode-schatting · " + amount(cost, true) + (values.length ? "" : " (≈ " + Math.round(cost * 100) + " AI-credits)"))
  return values.join("\n") || "Verbruik onbekend"
}

// Walk actual parent links, never directory names. A sibling tab can be running in the same checkout.
async function tree(client: Client, root: string) {
  const ids = new Set([root])
  for (const parentID of ids) {
    let cursor: string | undefined
    do {
      const page = await client.session.list({ parentID, cursor, limit: 100 })
      for (const s of page.data) if (s.parentID === parentID && validSession(s.id)) ids.add(s.id)
      cursor = page.cursor.next ?? undefined
    } while (cursor)
  }
  return ids
}

async function watches(home: string, id: string) {
  try {
    const entries = await readdir(join(home, "sessions", "watching-" + id))
    return entries.filter(pid => {
      if (!/^[1-9]\d*$/.test(pid)) return false
      try { process.kill(Number(pid), 0); return true } catch { return false }
    })
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return []
    throw e
  }
}

// No new prompt until OpenCode confirms that the source tree is quiet.
export async function stopSource(client: Client, home: string, root: string, next?: string) {
  if (!validSession(root) || (next !== undefined && !validSession(next)) || root === next) throw new Error("Ongeldige sessie")
  const dir = join(home, "sessions")
  await mkdir(dir, { recursive: true })
  const marked = new Set<string>(), agents = new Set<string>(), tasks = new Set<string>(), waits = new Set<string>()
  for (let pass = 0; pass < 20; pass++) {
    const ids = await tree(client, root)
    const active = await client.session.active()
    const pending = await client.session.inbox.list({ sessionID: root })
    if (next && pending.some(m => m.type === "user")) throw new Error("Er staat nog een bericht in de wachtrij. Handel dat eerst af en probeer opnieuw.")
    const jobs = (await client.experimental.job.list({ sessionID: root, descendants: true, status: "running" }))
      .filter(j => ids.has(j.sessionID) && j.status === "running")
    let waiting = false
    for (const id of ids) {
      for (const pid of await watches(home, id)) {
        waits.add(pid)
        waiting = true
      }
      if (!marked.has(id)) {
        const file = join(dir, "handed-off-" + id + ".json")
        // A CLI handoff already contains the path to the saved notes.
        await writeFile(file, JSON.stringify({ sessionID: id, at: new Date().toISOString(), sidebar: true }), { flag: "wx", mode: 0o600 })
          .catch(e => { if (e.code !== "EEXIST") throw e })
        marked.add(id)
      }
    }
    const running = [...ids].filter(id => active[id]?.type === "running")
    for (const id of running) if (id !== root) agents.add(id)
    for (const job of jobs) {
      if (job.kind === "subagent") agents.add(job.childSessionID)
      else tasks.add(job.id)
    }
    const queued = pending.filter(m => (!next && m.type === "user") || m.type === "synthetic" && (m.payload.metadata?.source === "goal" || m.payload.metadata?.source === "shell" || m.payload.metadata?.notice === "restart"))
    const clear = queued.map(m => client.session.inbox.cancel({ sessionID: root, inboxID: m.id }))
    const stop = running.map(sessionID => client.session.interrupt({ sessionID, resume: false }))
    const cancel = jobs.map(job => client.experimental.job.cancel({ id: job.id }))
    // Interrupting a parent can finish a job before its cancellation arrives. Re-read both.
    await Promise.allSettled([...stop, ...cancel, ...clear])
    if (!running.length && !jobs.length && !queued.length && !waiting && pass > 0) {
      const source = await client.session.get({ sessionID: root })
      const saved = { sessionID: root, next, agents: agents.size, jobs: tasks.size, watches: waits.size, usage: await usage(home, root, source.cost) }
      await writeFile(filename(home, root), JSON.stringify(saved), { mode: 0o600 })
      return saved
    }
    await pause()
  }
  throw new Error("Er zijn nog actieve taken. Probeer opnieuw te stoppen.")
}

export async function resumeSource(home: string, id: string) {
  const saved = await receipt(home, id)
  if (!saved) return
  const marker = join(home, "sessions", "handed-off-" + id + ".json")
  await rm(marker, { force: true })
  await rm(filename(home, id), { force: true })
}
