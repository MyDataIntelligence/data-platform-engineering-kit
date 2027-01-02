import type { Plugin } from "@opencode/plugin/tui"
import { changed, deployRead, display, pipelineInfo, safeBranch, safeFingerprint, safeSha, safeYaml, validPlan, type Cli, type DeployPlan } from "./deploy.ts"

export type Section = { title: string; lines: string[]; warning?: boolean }
export type InspectCode = (sections: Section[]) => Promise<boolean>
interface Host {
  cli: Cli
  ui: Plugin.Context["ui"]
  inspectCode?: InspectCode
}

function sections(p: DeployPlan) {
  const info = pipelineInfo(p)
  const parts: Section[] = []
  const add = (title: string, lines: string[], warning = false) => {
    if (lines.length) parts.push({ title, lines, warning })
  }
  add("Pipeline · " + display(p.repo), [
    display(p.yaml), "Branch · " + display(p.branch),
    ...(p.targetBranch ? ["Doelbranch · " + info.targetBranch] : []),
    ...(p.workspace && p.kind !== "ci" ? ["Workspace · " + display(p.workspace)] : []),
    "Snapshot · " + p.snapshot,
  ])
  add("Waarschuwingen", info.warnings, true)
  add("Stappen en scripts", p.steps.flatMap(s => [
    s.index + " · " + display(s.name) + " · " + display(s.level) + (s.status === "skipped" ? " · overgeslagen" : ""),
    [s.file, s.script].map(display).filter(Boolean).join(" → "),
    ...(s.reason ? [display(s.reason)] : []),
  ]))
  add("YAML en templates", info.route.filter(line => line !== p.yaml))
  add("Vastgelegde versies", Object.entries(p.dependencies ?? {}).map(([name, hash]) => display(name) + " · " + hash))
  add("Branches per repo", info.refs.flatMap(r => r.lines))
  add("Nog online", info.remaining, true)
  add("Toelichting", info.notes)
  add("Vingerafdrukken", ["Plan · " + p.fingerprint, ...(p.refFingerprint ? ["Refs · " + p.refFingerprint] : []),
    ...p.steps.filter(s => s.fingerprint).map(s => "Stap " + s.index + " · " + s.fingerprint)])
  return parts
}

const same = (left: Record<string, string> = {}, right: Record<string, string> = {}) =>
  Object.keys(left).length === Object.keys(right).length && Object.entries(left).every(([k, v]) => Object.hasOwn(right, k) && right[k] === v)

/** Only explicit local dry runs reach this dialog. Never derive arguments from an error message. */
export async function reviewCode(host: Host, dir: string, p: DeployPlan, here: () => boolean,
  refs: ReadonlyMap<string, string> = new Map(), offline = false) {
  if (!host.inspectCode || !here() || !p.supported || p.kind === "template" || p.pipeline ||
    p.reviewRequired !== true || p.issues.length !== 1 || !p.issues[0].trim() ||
    !safeFingerprint(p.fingerprint) || !safeSha(p.snapshot) || p.snapshot.length !== 40 || !safeYaml(p.yaml) ||
    (p.targetBranch !== undefined && !safeBranch(p.targetBranch)) || !p.steps.length ||
    p.steps.some(s => !s.name || !s.file || !["pending", "skipped"].includes(s.status) ||
      (s.script !== undefined && typeof s.script !== "string") || (s.fingerprint !== undefined && !safeFingerprint(s.fingerprint))) ||
    Object.values(p.dependencies ?? {}).some(hash => !safeSha(hash)) ||
    !same(Object.fromEntries(refs), p.overrides)) return

  const args = ["accept", "--fingerprint", p.fingerprint, "--expect-snapshot", p.snapshot, "--yaml", p.yaml]
  if (p.targetBranch) args.push("--target-branch", p.targetBranch)
  for (const [alias, branch] of refs) {
    if (!/^[\w.][\w.-]*$/.test(alias) || alias.toLowerCase() === "self" || !safeBranch(branch)) return
    args.push("--repo-ref", alias + "=" + branch)
  }
  if (offline) args.push("--no-fetch")
  if (!await host.inspectCode(sections(p)) || !here()) return "declined"
  const yes = await host.ui.dialog.confirm({
    title: "Dit plan lokaal vertrouwen?",
    message: [p.yaml, "Snapshot · " + p.snapshot, "Plan · " + p.fingerprint, "",
      "Ik heb de code, imports en installeerbare pakketten gecontroleerd. Ze draaien met mijn rechten, zonder sandbox.",
      "", "Slaat de controle op deze pc op en start geen run."].join("\n"),
    label: { confirm: "Vertrouwen", cancel: "Terug" },
  })
  if (yes !== true || !here()) return "declined"
  const accepted = await deployRead<DeployPlan>(host.cli, dir, args)
  if (!here()) return "declined"
  if (!validPlan(accepted) || !accepted.supported || accepted.reviewRequired || accepted.issues.length ||
    !same(p.dependencies, accepted.dependencies) || !same(p.overrides, accepted.overrides) ||
    (["repo", "branch", "workspace", "yaml", "snapshot", "fingerprint", "targetBranch", "refFingerprint"] as const)
      .some(key => p[key] !== accepted[key])) throw new Error(changed)
  host.ui.toast.show({ variant: "success", message: "Controle opgeslagen. Kies zelf wanneer je start." })
  return accepted
}
