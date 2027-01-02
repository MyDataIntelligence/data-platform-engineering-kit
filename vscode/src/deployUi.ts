import { readFile, stat } from "node:fs/promises";
import { relative } from "node:path";
import * as vscode from "vscode";
import { headBranchOf } from "../../cli/src/lib/machineScan";
import type { Runner } from "./cli";
import {
  branchDetails, buildUrl, defaultDeployYaml, definitionChoices, deployBadge, deployError, deployPlan, deployRead, deployStatus, display, expectedSnapshot, impactCount, inProgress, isDeployRun, runSummary,
  ciTarget, onlineChecks, pendingChecks, pipelineChoices, pipelineRoute, runHeading, shortSha, snapshotFile, startArgs, stepTime, supportDraft, targetTitle,
  type DeployPlan, type DeployRun, type DeployStatus, type DeployStep, type PipelineChoice,
} from "./deployModel";
import { DeployWatch, watchDeploySignal } from "./deployWatch";
import { DeployReview, reviewable } from "./deployReview";
import { planPushes, type PushDecision } from "./deployPush";
import { cli } from "./bar/runner";
import { managePipelineRefs, type TemporaryRef } from "./pipelineRefs";
import { checkSaved, pipelineTarget } from "./pipelineYaml";

interface Host {
  cwd(): string | undefined;
  runner(): Runner;
  deployDir(cwd: string): Promise<string>;
  redraw(): void;
  log(line: string): void;
  draft(prompt: string): Promise<void>;
}

type Row = vscode.QuickPickItem & { action?: () => Promise<unknown> };
const heading = (label: string): Row => ({ label, kind: vscode.QuickPickItemKind.Separator });
const choose = async (title: string, rows: Row[], placeHolder = "Choose an action or press Escape") => {
  const item = await vscode.window.showQuickPick(rows, { title, placeHolder, matchOnDescription: true, matchOnDetail: true });
  await item?.action?.();
};
const confirm = async (action: string, detail: string) =>
  await vscode.window.showWarningMessage(`${action}?`, { modal: true, detail }, action) === action;
const localEffect = "Write saved changes to the Fabric workspace. No commit or push.";
const validationEffect = "Run validation scripts on saved files. No push or workspace writes.";
const checkTrust = () => {
  if (!vscode.workspace.isTrusted) throw new Error("Deploy is unavailable in Restricted Mode. Review the workspace before trusting it.");
};

/** Batch commands gather a fresh decision for each selected feature target before any mutation. */
export async function choosePushes(paths: { path: string; branch?: string }[], existing: boolean, remote?: string) {
  checkTrust();
  return planPushes(cli, paths, existing, async d => {
    const options: (vscode.QuickPickItem & { mode: PushDecision })[] = [
      { label: "$(close) Cancel", detail: "Leave all repositories unchanged.", mode: "cancel" },
      { label: "$(cloud-upload) Online", detail: "Push normally and follow the triggered CD run. Use this for a new workspace.", mode: "online" },
    ];
    if (d.workspace) options.push({
      label: "$(rocket) Local", mode: "local", description: display(d.workspace),
      detail: "Push with [skip ci] and write to Fabric, including committed deletion requests. CI may skip this push. PR checks can still run.",
    });
    const pick = await vscode.window.showQuickPick(options, { title: targetTitle({ ...d, snapshot: undefined }), placeHolder: "How do you want to deploy after pushing?" });
    if (pick?.mode === "local" && existing && !await confirm("Allow an empty [skip ci] commit if needed",
      `${targetTitle(d)}\nThis keeps existing commits intact. No marker is added when nothing needs pushing.`)) return "cancel";
    return pick?.mode ?? "cancel";
  }, remote);
}
const stepRow = (step: DeployStep): Row => ({
  label: `${step.index}. ${display(step.name)}`,
  description: [step.status, step.level, stepTime(step)].map(display).filter(Boolean).join(" · "),
  detail: [step.file, step.script, step.reason ?? step.condition].map(display).filter(Boolean).join(" · "),
});
const unsaved = (cwd: string) => {
  const n = vscode.workspace.textDocuments.filter(d => d.isDirty && vscode.workspace.getWorkspaceFolder(d.uri)?.uri.fsPath === cwd).length;
  return n ? `${n} unsaved editor${n === 1 ? "" : "s"} excluded. Save and preview again to include edits.` : "";
};
const checksInfo = (target: DeployRun | DeployPlan) =>
  [pendingChecks(target), ...onlineChecks(target).map(check => `• ${check}`)].filter(Boolean).join("\n");
const checksRow = (target: DeployRun | DeployPlan): Row[] => {
  const checks = onlineChecks(target);
  if (!checks.length) return [];
  return [{
    label: `$(cloud) ${pendingChecks(target)}`, detail: checks[0],
    action: async () => vscode.window.showInformationMessage(ciTarget(target) || "Online checks", { modal: true, detail: checksInfo(target) }),
  }];
};
const snapshotInfo = (target: DeployRun | DeployPlan) => {
  const route = pipelineRoute(target);
  const sha = display(target.snapshot);
  return [ciTarget(target), targetTitle({ ...target, snapshot: undefined }), display(target.workspaceId),
    sha && !route.some(line => line.includes(sha)) && sha, target.baseline && `Baseline ${shortSha(target.baseline)}`, ...route,
    checksInfo(target), target.refs?.map(branchDetails).join("\n\n")].filter(Boolean).join("\n");
};
const showRoute = async (target: DeployRun | DeployPlan) =>
  vscode.window.showInformationMessage(target.refs?.length ? "Pipeline YAML and branches" : "Pipeline YAML", { modal: true, detail: snapshotInfo(target) });

/** A read-only URI also keeps a linked worktree's snapshot from selecting the parent clone in a multi-root window. */
class SnapshotSource implements vscode.TextDocumentContentProvider {
  private files = new Map<string, { dir: string; id: string; file: string }>();

  async locate(dir: string, id: string, path: string) {
    const file = await snapshotFile(dir, id, path);
    if (!file || (await stat(file)).size > 4_000_000) return;
    const uri = vscode.Uri.file(file).with({ scheme: "dpek-deploy-source" });
    this.files.set(uri.toString(), { dir, id, file });
    return uri;
  }

  async provideTextDocumentContent(uri: vscode.Uri) {
    const ref = this.files.get(uri.toString());
    if (!ref || !await snapshotFile(ref.dir, ref.id, ref.file)) throw new Error("This run's source file is unavailable.");
    return readFile(ref.file, "utf8");
  }
}

/** A virtual document can be followed while visible. An output channel has no visibility event. */
class LiveLog implements vscode.TextDocumentContentProvider, vscode.Disposable {
  private change = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.change.event;
  private current?: { cwd: string; uri: vscode.Uri; id: string; text: string };
  private step?: { uri: vscode.Uri; text: string };

  provideTextDocumentContent(uri: vscode.Uri) {
    if (this.step?.uri.toString() === uri.toString()) return this.step.text;
    return this.current?.uri.toString() === uri.toString() ? this.current.text : "Reopen the deployment log from History.";
  }

  visible(cwd?: string) {
    const l = this.current;
    return l && cwd === l.cwd && vscode.window.visibleTextEditors.some(e => e.document.uri.toString() === l.uri.toString()) ? l.id : undefined;
  }

  update(cwd: string, run: DeployRun, lines = run.lines) {
    const l = this.current;
    if (l && l.cwd === cwd && l.id === run.id && Array.isArray(lines)) {
      l.text = [targetTitle(run), `${run.id} · ${runSummary(run)}`, [run.started, run.finished].map(display).filter(Boolean).join(" → "), "", ...lines.map(display)].join("\n");
      this.change.fire(l.uri);
    }
  }

  async show(cwd: string, run: DeployRun, lines: string[]) {
    const uri = vscode.Uri.from({ scheme: "dpek-deploy", path: `/${run.id}.log` });
    this.current = { cwd, uri, id: run.id, text: "" };
    this.update(cwd, run, lines);
    const editor = await vscode.window.showTextDocument(uri, { preview: true });
    editor.revealRange(editor.document.lineAt(editor.document.lineCount - 1).range);
  }

  /** A step is a snapshot of its own output. A full live tail must never overwrite it. */
  async showStep(run: DeployRun, step: DeployStep, lines: string[]) {
    const uri = vscode.Uri.from({ scheme: "dpek-deploy", path: `/${run.id}-step-${step.index}.log` });
    const text = [targetTitle(run), `${run.id} · Step ${step.index} · ${display(step.name)} · ${display(step.status)}`, "",
      ...(lines.length ? lines.map(display) : ["No output recorded for this step."])].join("\n");
    this.step = { uri, text };
    this.change.fire(uri);
    await vscode.window.showTextDocument(uri, { preview: true });
  }

  dispose() {
    this.change.dispose();
  }
}

/** All entries use the same commands, current root, watch and worker. Nothing on activation starts a process. */
export class DeployController implements vscode.Disposable {
  private watcher?: vscode.Disposable;
  private live = new LiveLog();
  private review = new DeployReview();
  private source = new SnapshotSource();
  private problems?: vscode.DiagnosticCollection;
  private watch: DeployWatch;
  private panelVisible = false;
  private reading?: string;
  private diagnostics?: string;
  private previous = "";
  private lastRead = 0;

  constructor(private ctx: vscode.ExtensionContext, private host: Host) {
    this.watch = new DeployWatch(host.runner, () => {
      const logId = this.live.visible(host.cwd());
      const details = this.panelVisible || !!logId;
      return {
        focused: vscode.workspace.isTrusted && vscode.window.state.focused,
        visible: details || vscode.workspace.getConfiguration("workbench").get("statusBar.visible", true), details, logId,
      };
    }, status => this.changed(status));
    ctx.subscriptions.push(this, this.live);
    for (const id of ["dpek.deploy", "dpek.deploy.preview", "dpek.deploy.history", "dpek.deploy.logs"]) {
      ctx.subscriptions.push(vscode.commands.registerCommand(id, (uri?: vscode.Uri) => this.open(id, uri)));
    }
    ctx.subscriptions.push(vscode.commands.registerCommand("dpek.pipeline.refs", (uri?: vscode.Uri) =>
      managePipelineRefs(host.runner(), (root, branch, file, ref) => this.validate(root, { branch }, file, ref), uri)));
  }

  /** No diagnostic collection, log providers or editor listeners for unrelated repositories. */
  private enableDetails() {
    if (this.problems) return;
    this.problems = vscode.languages.createDiagnosticCollection("dpek-deploy");
    this.ctx.subscriptions.push(
      this.problems, vscode.workspace.registerTextDocumentContentProvider("dpek-deploy", this.live),
      vscode.workspace.registerTextDocumentContentProvider("dpek-deploy-source", this.source),
      vscode.window.onDidChangeVisibleTextEditors(() => this.watch.visibilityChanged()),
      vscode.workspace.onDidChangeConfiguration(e => { if (e.affectsConfiguration("workbench.statusBar.visible")) this.watch.visibilityChanged(); }),
    );
  }

  bind(cwd?: string) {
    this.watcher?.dispose();
    this.watcher = undefined;
    this.watch.bind(cwd);
    this.lastRead = Date.now();
    this.previous = "";
    this.diagnostics = undefined;
    this.problems?.clear();
  }

  dispose() { this.review.dispose(); this.bind(); }

  visibility(visible?: boolean) {
    if (visible !== undefined) this.panelVisible = visible;
    this.watch.visibilityChanged();
  }

  get badge() { return deployBadge(this.watch.status); }

  combined(cwd: string, d?: DeployStatus, at?: number) {
    if (!d || !vscode.workspace.isTrusted || this.host.cwd() !== cwd) return;
    this.enableDetails();
    if (at) this.lastRead = at;
    this.watch.accept(cwd, d, true);
  }

  private changed(status?: DeployStatus) {
    const cwd = this.host.cwd();
    const run = status?.run;
    if (cwd && status && (status.supported || run) && !this.watcher) void this.watchUpdates(cwd, status);
    if (cwd && run) {
      this.live.update(cwd, run);
      const event = `${run.id} · ${runSummary(run)}`;
      if (event !== this.previous) this.host.log(`${targetTitle(run)} · ${event} ${display(run.error)}`);
      this.previous = event;
      if (run.state === "succeeded" && !run.partial) {
        this.diagnostics = undefined;
        this.problems?.clear();
      } else if (this.diagnostics !== run.id && run.steps.some(s => s.diagnostic)) {
        this.diagnostics = run.id;
        void this.mark(cwd, run).catch(() => this.host.log("The deployment snapshot is no longer available for diagnostics."));
      }
    }
    this.host.redraw();
  }

  private async watchUpdates(cwd: string, status: DeployStatus) {
    const dir = await this.host.deployDir(cwd).catch(() => "");
    if (!dir || this.watcher || this.watch.status !== status) return;
    this.watcher = watchDeploySignal(dir, () => this.watch.changed(), this.lastRead);
  }

  /** Only report a line the CLI mapped to a file in this run and that still exists. */
  private async mark(cwd: string, run: DeployRun) {
    const dir = await this.host.deployDir(cwd);
    const entries: [vscode.Uri, vscode.Diagnostic][] = [];
    for (const { diagnostic: d } of run.steps) {
      if (!d || !Number.isSafeInteger(d.line) || d.line < 1 || !display(d.message)) continue;
      const uri = await this.source.locate(dir, run.id, d.path);
      if (!uri) continue;
      const text = (await this.source.provideTextDocumentContent(uri)).split(/\r?\n/)[d.line - 1];
      if (text === undefined) continue;
      const problem = new vscode.Diagnostic(new vscode.Range(d.line - 1, 0, d.line - 1, text.length), display(d.message), vscode.DiagnosticSeverity.Error);
      problem.source = "DPEK";
      entries.push([uri, problem]);
    }
    if (this.diagnostics !== run.id || this.host.cwd() !== cwd) return;
    this.problems?.clear();
    this.problems?.set(entries.map(([uri, d]) => [uri, [d]]));
  }

  private async open(command: string, uri?: vscode.Uri) {
    if (this.reading) return;
    this.reading = command;
    try {
      checkTrust();
      const cwd = uri ? vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath : this.host.cwd();
      if (!cwd || uri && uri.scheme !== "file") throw new Error("Choose a file or folder in a local repository.");
      this.enableDetails();
      if (command === "dpek.deploy.preview") return await this.preview(cwd, "preview", uri);
      if (command === "dpek.deploy.history") return await this.history(cwd);
      const d = await this.status(cwd, ["status"]);
      if (command === "dpek.deploy.logs") return d.run ? await this.logs(cwd, d.run) : await this.history(cwd);
      const alternative: Row = {
        label: "$(file-code) Andere pipeline kiezen…",
        detail: "Preview or validate a YAML file once, or select a matching Azure DevOps pipeline.",
        action: () => this.pipelines(cwd, d),
      };
      const rows: Row[] = [];
      const active = inProgress(d.run);
      if (d.run) rows.push(...this.actions(cwd, d.run));
      const history = { label: "$(history) Deployment history", action: () => this.history(cwd) };
      if (!d.supported) {
        if (!d.branch.startsWith("feature/")) throw new Error(d.issue || "Open a feature branch with a supported deployment pipeline.");
        if (!active) rows.push(alternative);
        rows.push(history);
        return await choose(targetTitle(d), rows, display(d.issue) || "Choose a feature pipeline");
      }
      if (d.issue) rows.push({ label: "$(warning) Action required", detail: display(d.issue), action: () => this.preview(cwd, "doctor") });
      rows.push(
        heading(active ? "Inspect" : "Default pipeline"),
        { label: "$(preview) Preview changes", detail: `${defaultDeployYaml} · Review all changes and planned steps.`, action: () => this.preview(cwd, "preview") },
      );
      if (!active) rows.push(
        { label: "$(beaker) Validate locally…", detail: validationEffect, action: () => this.validate(cwd, d) },
        { label: "$(rocket) Deploy locally…", detail: localEffect, action: () => this.preview(cwd, "local") },
        { label: "$(cloud-upload) Deploy online…", detail: "Preview the pushed commit before starting a new Azure DevOps run.", action: () => this.preview(cwd, "online") },
        alternative,
      );
      rows.push(
        { label: "$(pulse) Diagnose deployment", action: () => this.preview(cwd, "doctor") },
        history,
      );
      await choose(targetTitle({ ...d, snapshot: undefined }), rows, active ? "A run is in progress. You can inspect it or stop it." : "Choose an action or press Escape");
    } catch (e) {
      void vscode.window.showErrorMessage(`DPEK Deploy · ${deployError(e)}`);
    } finally { this.reading = undefined; }
  }

  private async status(cwd: string, args: string[]) {
    checkTrust();
    const d = deployStatus(await deployRead(this.host.runner(), cwd, args));
    this.watch.accept(cwd, d);
    return d;
  }

  private async start(cwd: string, args: string[], branch: string) {
    if (headBranchOf(cwd) !== branch) throw new Error("The current branch changed. Open the deployment again.");
    const d = await this.status(cwd, args);
    if (!d.run) throw new Error(d.issue || "The CLI did not return a run. Check deployment history before trying again.");
    const label = `${runSummary(d.run)} · ${targetTitle({ ...d.run, snapshot: undefined })} · ${d.run.id}`;
    if (d.run.error) void vscode.window.showWarningMessage(`${label} · ${display(d.run.error)}`);
    else void vscode.window.showInformationMessage(label);
  }

  private async pipelines(cwd: string, d: DeployStatus) {
    checkTrust();
    const data = pipelineChoices(await deployRead(this.host.runner(), cwd, ["pipelines"]));
    if (!data.files.length) throw new Error(data.issue || "No pipeline YAML files are available on this branch.");
    const rows: Row[] = data.files.map(yaml => {
      const matching = data.pipelines.filter(p => p.yaml === yaml);
      const kind = data.kinds?.[yaml];
      const prefix = kind === "ci" ? "$(beaker) CI · " : kind === "cd" ? "$(rocket) CD · " : "$(file-code) ";
      return {
        label: prefix + yaml,
        description: kind === "template" ? "Template · bekijken" : undefined,
        detail: kind === "template" ? undefined : matching.map(p => `#${p.definition} ${display(p.name)}`).join(" · ") || "Local preview and validation only",
        action: async () => {
          const actions: Row[] = [
            { label: "$(preview) Preview locally", detail: yaml, action: () => this.preview(cwd, "preview", undefined, { yaml }) },
          ];
          if (kind !== "template") actions.push({ label: "$(beaker) Validate locally…", detail: validationEffect, action: () => this.validate(cwd, d, yaml) });
          for (const p of matching) actions.push({
            label: `$(cloud-upload) Preview online · #${p.definition} ${display(p.name)}`,
            detail: "Review the pushed commit before starting a server run in Azure DevOps.",
            action: () => this.preview(cwd, "online", undefined, p),
          });
          await choose((kind === "ci" ? "CI · " : "") + yaml, actions, "This selection applies once. The default pipeline stays unchanged.");
        },
      };
    });
    await choose(`Andere pipeline kiezen · ${targetTitle(d)}`, rows, data.issue || "Choose a YAML file for this run");
  }

  private async validate(cwd: string, d: Pick<DeployStatus, "branch">, yaml?: string, ref?: TemporaryRef): Promise<void> {
    checkTrust();
    if (headBranchOf(cwd) !== d.branch) throw new Error("The current branch changed. Open the deployment again.");
    const source = yaml ? ["--yaml", yaml] : [];
    if (ref) source.push("--repo-ref", `${ref.alias}=${ref.selected}`);
    const plan = await this.plan(cwd, ["--dry-run", ...source]);
    if (reviewable(plan, yaml ?? defaultDeployYaml) && plan.branch === d.branch &&
        (!ref || plan.overrides?.[ref.alias] === ref.selected && plan.refs?.some(r =>
          r.alias === ref.alias && r.name === ref.name && r.ref === ref.ref && r.selected === ref.selected))) {
      return this.review.open(cwd, plan, args => this.plan(cwd, args),
        { label: "Validate locally…", open: () => this.validate(cwd, d, yaml, ref) });
    }
    const snapshot = expectedSnapshot(plan);
    if (plan.branch !== d.branch || plan.yaml !== (yaml ?? defaultDeployYaml)) {
      throw new Error("The branch or pipeline YAML changed. Preview the changes again.");
    }
    if (ref && !plan.refs?.some(r => r.alias === ref.alias && r.name === ref.name && r.ref === ref.ref && r.selected === ref.selected)) {
      throw new Error("The selected repository branch was not confirmed. Review the pipeline branches again.");
    }
    if (ref && plan.refFingerprint) snapshot.push("--expect-refs", plan.refFingerprint);
    const selection = ref && `Once only · ${ref.alias} → ${ref.selected}. The YAML stays unchanged.`;
    if (await confirm("Run local validators", [selection, validationEffect, snapshotInfo(plan), unsaved(cwd)].filter(Boolean).join("\n\n"))) {
      if (ref) { checkSaved(ref.path); this.enableDetails(); }
      await this.start(cwd, ["validate", ...source, ...snapshot], plan.branch);
    }
  }

  private async plan(cwd: string, args: string[]) {
    return deployPlan(await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: "DPEK · checking the deployment" },
      () => deployRead(this.host.runner(), cwd, args)));
  }

  private async preview(cwd: string, mode: "local" | "online" | "preview" | "doctor", uri?: vscode.Uri, choice?: Partial<PipelineChoice>): Promise<void> {
    checkTrust();
    const online = mode === "online";
    const { definition, yaml } = choice ?? {};
    if (yaml && (mode === "local" || online && !definition)) throw new Error("Choose a matching Azure DevOps pipeline first.");
    const source = yaml ? ["--yaml", yaml] : [];
    const filter = definition ? ["--definition", String(definition)] : [];
    const args = [...(mode === "doctor" ? ["doctor"] : [...(online ? ["--remote"] : []), "--dry-run"]), ...source, ...filter];
    const select = (ids: number[]) => choose("Choose a CD definition for a new preview",
      ids.map(id => ({ label: `CD definition ${id}`, action: () => this.preview(cwd, mode, uri, { definition: id }) })));
    let plan: DeployPlan;
    try {
      plan = await this.plan(cwd, args);
      if (mode === "local" && plan.scopeStatus === "estimate" && plan.supported && !plan.issues.length &&
          plan.steps.some(s => s.level === "apply" && !["skipped", "blocked"].includes(s.status))) {
        checkTrust();
        const verified = await this.plan(cwd, ["doctor", ...source, ...filter]);
        if (verified.snapshot !== plan.snapshot || verified.branch !== plan.branch || verified.repo !== plan.repo ||
            verified.workspace !== plan.workspace || verified.yaml !== plan.yaml || !verified.issues.length && verified.scopeStatus !== "verified") {
          throw new Error("The verified selection changed. Review the deployment again.");
        }
        plan = verified;
      }
    } catch (e) {
      const ids = definitionChoices([deployError(e)]);
      if (!yaml && !definition && ids.length) return select(ids);
      throw e;
    }
    const note = online ? "Run the full pipeline on the Azure DevOps server at this pushed commit. This can change remote resources." : localEffect;
    const selected = uri && relative(cwd, uri.fsPath).replace(/\\/g, "/");
    const rows: Row[] = [];
    if (yaml) rows.push({ label: "$(file-code) " + yaml, description: ciTarget(plan), detail: online ? "Runs on the Azure DevOps server after confirmation." : "One-time preview. The default pipeline stays unchanged." });
    rows.push(...checksRow(plan));
    if (selected !== undefined) {
      const count = impactCount(plan.changes, selected);
      rows.push({ label: `$(files) ${display(selected) || "Workspace root"}`, description: `${count} of ${plan.changes.length} changes`, detail: "Impact only. Local publication verifies the complete deployment range." });
    }
    if (unsaved(cwd)) rows.push({ label: "$(warning) Unsaved changes", detail: unsaved(cwd) });
    const ids = definitionChoices(plan.issues);
    if (!yaml && !definition && ids.length) rows.push({ label: "$(list-selection) Choose CD definition…", action: () => select(ids) });
    if (definition && plan.pipeline && plan.pipeline.definition !== definition) throw new Error("The pipeline definition changed. Review the pipeline again.");
    if (yaml && (plan.yaml && plan.yaml !== yaml || plan.pipeline?.yaml && plan.pipeline.yaml.replace(/^\//, "") !== yaml)) {
      throw new Error("The pipeline YAML changed. Choose the file again.");
    }
    const pipeline = definition && !plan.pipeline ? (yaml ? `Definition ${definition} · ${display(choice?.name)}` : `CD definition ${definition}`) : "";
    if (pipeline) rows.push({ label: pipeline });
    if ((mode === "local" || mode === "preview") && reviewable(plan, yaml ?? defaultDeployYaml)) {
      rows.unshift({ label: "$(shield) Review local pipeline…",
        detail: "First use or changed code. Check steps, scripts and dependencies before running locally.",
        action: () => this.review.open(cwd, plan, args => this.plan(cwd, args),
          { label: "Preview changes", open: () => this.preview(cwd, mode, uri, choice) }) });
    } else rows.push(...plan.issues.map(issue => ({ label: "$(warning) Action required", detail: display(issue),
      action: async () => vscode.window.showInformationMessage("Action required", { modal: true, detail: display(issue) }) })));
    const validateOnly = mode === "local" && (plan.kind === "ci" || !plan.steps.some(s => s.level === "apply" && !["skipped", "blocked"].includes(s.status)));
    if (plan.kind === "template") {
      rows.push({ label: "$(info) Template · preview only", detail: "Select a pipeline that uses this template to run it." });
    } else if (validateOnly && !plan.issues.length && plan.supported) {
      rows.push({ label: "$(beaker) Validate locally…", detail: "No active write step. Use Validate locally to test this pipeline.", action: () => this.validate(cwd, plan) });
    } else if ((mode === "local" || online) && !plan.issues.length && plan.supported) {
      if (yaml && (!plan.pipeline || !(plan.yaml ?? plan.pipeline.yaml))) throw new Error("The server pipeline could not be verified. Choose a matching definition.");
      const label = online ? plan.kind === "ci" ? "Run CI online" : "Start online deployment" : "Deploy locally";
      rows.push({ label: `$(rocket) ${label}…`, detail: note, action: async () => {
        const flags = [...startArgs(plan, online), ...source, ...(plan.pipeline ? [] : filter)];
        const n = plan.changes.length;
        const changes = n ? `${n} ${n === 1 ? "change" : "changes"} in the preview, including any saved work that is still uncommitted.` :
          `No changes compared with ${plan.baseline ? "the preview baseline" : "HEAD"}. The workspace can still change.`;
        const risk = plan.removals?.length ? `Review deletion requests (${plan.removals.length}) before writing.\n${plan.removals.slice(0, 4).map(display).join("\n")}${plan.removals.length > 4 ? "\nSee all affected files in the preview." : ""}` : "";
        const range = plan.scopeStatus === "verified" ? `Verified selection · ${n} ${n === 1 ? "change" : "changes"}. The workspace can still change.` :
          changes + " Committed changes since the last deployment may include deletion requests.";
        const detail = [note, !online && risk, snapshotInfo(plan), pipeline, !online && range, unsaved(cwd)];
        if (await confirm(label, detail.filter(Boolean).join("\n\n"))) await this.start(cwd, flags, plan.branch);
      } });
    }
    const file = !online && pipelineTarget(cwd, plan.yaml);
    if (plan.refs?.length) {
      const detail = plan.refs.map(r => `${display(r.alias)} → ${display(r.selected) || "unknown"}`).join(" · ");
      rows.push({ label: "$(git-branch) Pipeline branches…", detail, description: file ? "Inspect or change saved refs" : "Published",
        action: async () => file ? vscode.commands.executeCommand("dpek.pipeline.refs", file) : showRoute(plan) });
    }
    if (file) {
      if (Array.isArray(plan.suggestions) && plan.suggestions.length) rows.push({ label: "$(lightbulb) Pipeline improvements…", detail: "Review suggestions for the saved YAML and local templates.",
        action: async () => vscode.commands.executeCommand("dpek.pipeline.advise", file) });
    }
    const route = pipelineRoute(plan).filter(line => line !== yaml);
    if (route.length) {
      rows.push(heading("Pipeline YAML"));
      for (const line of route) rows.push({ label: "$(file-code) " + line, action: () => showRoute(plan) });
    }
    for (const note of new Set(plan.notes.map(display))) {
      if (validateOnly && !plan.issues.length && note.startsWith("No active write step.")) continue;
      if (note && !route.includes(note) && !onlineChecks(plan).includes(note) && note !== pipeline && note !== yaml) rows.push({ label: "$(info) " + note,
        action: async () => vscode.window.showInformationMessage("Deployment preview", { modal: true, detail: note }) });
    }
    if (plan.snapshot) rows.push({ label: "Snapshot", detail: display(plan.snapshot) });
    if (plan.baseline) rows.push({ label: "Baseline", detail: display(plan.baseline) });
    for (const [name, sha] of Object.entries(plan.dependencies ?? {})) rows.push({ label: display(name), detail: display(sha) });
    if (!online || plan.changes.length) rows.push(heading(`All changes (${plan.changes.length})`), ...plan.changes.map(path => ({ label: display(path) })));
    if (plan.steps.length) rows.push(heading(plan.kind === "ci" ? "CI steps" : "Deployment steps"));
    for (const step of plan.steps) rows.push({ ...stepRow(step), action: () => this.describe(step) });
    await choose(`${mode === "doctor" ? "Diagnosis" : "Preview"} · ${targetTitle(plan)}`, rows, "Filter steps or files. Escape closes without starting a run.");
  }

  private async history(cwd: string) {
    checkTrust();
    const data = await deployRead<{ runs: DeployRun[] }>(this.host.runner(), cwd, ["history"]);
    if (!Array.isArray(data?.runs) || !data.runs.every(isDeployRun)) throw new Error("Could not read the deployment history.");
    if (!data.runs.length) return void vscode.window.showInformationMessage("No deployments for this repository yet.");
    const run = await vscode.window.showQuickPick(data.runs.map(r => ({ label: runSummary(r), description: r.id, detail: `${targetTitle(r)} · ${display(r.started)}`, run: r })), { title: "Deployment history" });
    if (run) await choose(targetTitle(run.run), this.actions(cwd, run.run));
  }

  private actions(cwd: string, run: DeployRun): Row[] {
    const id = ["--id", run.id];
    const url = buildUrl(run);
    const failed = run.steps.find(step => step.status === "failed") ?? run.steps.find(step => ["partial", "blocked"].includes(step.status));
    const selected = failed ?? run.steps.find(step => step.index === run.current);
    const detail = [selected?.name, selected?.file].map(display).filter(Boolean).join(" · ");
    const rows: Row[] = [
      heading(`${run.pushed ? "Pushed · " : ""}${runHeading(run)}`),
      { label: "$(list-ordered) View steps", detail: detail || targetTitle(run), action: () => this.steps(cwd, run) },
    ];
    if (failed || run.error) rows.push({
      label: failed || run.state === "failed" ? "$(error) View failure" : "$(warning) View details", detail: display(run.error ?? failed?.reason),
      action: async () => failed ? this.describe(failed, run) : vscode.window.showInformationMessage(runSummary(run), { modal: true, detail: display(run.error) }),
    });
    if (failed) rows.push({ label: "$(list-selection) Show failed step log", description: `Step ${failed.index}`, action: () => this.logs(cwd, run, failed) });
    rows.push(...checksRow(run));
    rows.push({ label: "$(output) Show deployment log", description: "All steps", action: () => this.logs(cwd, run) });
    const route = pipelineRoute(run);
    if (route.length || run.refs?.length) rows.push({ label: "$(file-code) Pipeline YAML" + (run.refs?.length ? " and branches" : ""), description: inProgress(run) ? "Current run" : "Recorded run",
      detail: [ciTarget(run), display(run.yaml) || route[0]].filter(Boolean).join(" · "), action: () => showRoute(run) });
    if (url) rows.push({ label: `$(link-external) Open Azure DevOps · ${run.buildId}`, action: async () => vscode.env.openExternal(vscode.Uri.parse(url)) });
    const online = run.mode === "online";
    if (inProgress(run)) {
      const stop = online ? "Stop following" : "Cancel local run";
      rows.push({ label: `$(debug-stop) ${stop}…`, action: async () => {
        if (await confirm(stop, `${targetTitle(run)}\n${run.id}\n${online ? "Azure DevOps continues running." : "Remote work may continue. Changes already made will remain."}`)) await this.start(cwd, ["cancel", ...id], run.branch);
      } });
      if (online && run.buildId) rows.push({ label: "$(stop-circle) Cancel Azure DevOps run…", action: async () => {
        if (await confirm("Cancel Azure DevOps run", `${targetTitle(run)}\nBuild ${run.buildId} · ${run.id}\nChanges already made will remain.`)) await this.start(cwd, ["cancel", ...id, "--remote"], run.branch);
      } });
    } else if (run.state !== "succeeded" || run.partial) {
      if (run.mode === "local" && run.workspace) rows.push({ label: "$(debug-restart) Retry this snapshot…", detail: targetTitle(run), action: async () => {
        const partial = run.partial || run.state === "partial";
        const detail = partial ? "Check existing changes in the workspace first. Earlier steps may have written data." : "Recheck the target and use the same snapshot.";
        if (await confirm("Retry deployment", `Write this snapshot to the Fabric workspace.\n${snapshotInfo(run)}\n${detail}`)) await this.start(cwd, ["retry", ...id, "--confirm-workspace", run.workspace!, ...(partial ? ["--acknowledge-partial"] : [])], run.branch);
      } });
      if (online && ["stopped", "interrupted", "unknown"].includes(run.state)) rows.push({ label: "$(debug-continue) Resume following…", detail: "Check the same commit in Azure DevOps without starting another build.", action: async () => {
        const build = run.buildId ? `Build ${run.buildId}` : "Look for a matching build";
        if (await confirm("Resume following", `${snapshotInfo(run)}\n${build} · ${run.id}\nNo new build will be queued.`)) await this.start(cwd, ["retry", ...id], run.branch);
      } });
      if (run.mode === "local" && run.pushed && run.source === "commit" && run.snapshot) rows.push({ label: "$(cloud-upload) Start online for this pushed commit…", detail: targetTitle(run), action: async () => {
        if (await confirm("Start a new Azure DevOps run", `${snapshotInfo(run)}\nCheck earlier writes first. This starts CD at the pushed commit.`)) await this.start(cwd, ["--remote", ...id], run.branch);
      } });
      rows.push({ label: "$(sparkle) AI help…", detail: "Investigate or fix and test. Review the masked draft before sending.", action: () => this.aiHelp(cwd, run) });
      rows.push({ label: "$(book) Mijn kennis · Fouten", detail: "Check previous fixes and their recorded retests.",
        action: async () => vscode.commands.executeCommand("dpek.recall", { kind: "error" }) });
    }
    return rows;
  }

  private async aiHelp(cwd: string, run: DeployRun) {
    const draft = async (fix: boolean) => {
      checkTrust();
      const args = ["investigate", "--id", run.id, ...(fix ? ["--fix"] : [])];
      const prompt = supportDraft((await deployRead<{ prompt: string }>(this.host.runner(), cwd, args)).prompt);
      if (!prompt) throw new Error("No diagnostic draft was returned.");
      if (this.host.cwd() !== cwd || headBranchOf(cwd) !== run.branch) throw new Error("The current repository or branch changed. Open the deployment again.");
      await this.host.draft(prompt);
    };
    await choose(`Draft for review · ${targetTitle(run)}`, [
      { label: "$(search) Investigate with AI", detail: "Ask for the cause and a proposed fix. No edits.", action: () => draft(false) },
      { label: "$(tools) Fix and test with AI", detail: "Ask for a local fix and validation in this repository. No push or deployment.", action: () => draft(true) },
    ], "Opens a masked draft in chat. You decide whether to send it.");
  }

  private async steps(cwd: string, run: DeployRun) {
    const rows: Row[] = run.steps.map(step => ({ ...stepRow(step), action: async () => {
      const files: Row[] = [];
      for (const [label, path] of [["Open pipeline YAML", step.sourcePath], ["Open script", step.scriptPath]] as const) {
        if (path) files.push({ label, action: async () => {
          const file = await this.source.locate(await this.host.deployDir(cwd), run.id, path);
          if (!file) throw new Error("This run's source file is unavailable. Check the original revision.");
          await vscode.window.showTextDocument(file);
        } });
      }
      files.push({ label: "Show step log", description: `Step ${step.index}`, action: () => this.logs(cwd, run, step) });
      files.push({ label: "Show deployment log", description: "All steps", action: () => this.logs(cwd, run) });
      files.push({ label: "View step details", action: () => this.describe(step, run) });
      await choose(display(step.name), files);
    } }));
    if (run.baseline) rows.push({ label: "Baseline", detail: display(run.baseline) });
    for (const [name, sha] of Object.entries(run.dependencies ?? {})) rows.push({ label: display(name), detail: display(sha) });
    await choose(`${targetTitle(run)} · ${stepTime(run)}`, rows, "Open a step to see its source and log");
  }

  private async describe(step: DeployStep, run?: DeployRun) {
    const metadata = [step.status, step.level, stepTime(step)].map(display).filter(Boolean).join(" · ");
    const detail = [
      metadata, ...[step.file, step.script, step.condition, step.reason, step.diagnostic?.message].map(display),
      run && ["failed", "partial", "blocked"].includes(step.status) && display(run.error), run && snapshotInfo(run),
    ].filter(Boolean).join("\n");
    await vscode.window.showInformationMessage(display(step.name), { modal: true, detail });
  }

  private async logs(cwd: string, run: DeployRun, step?: DeployStep) {
    checkTrust();
    const args = ["logs", "--id", run.id, ...(step ? ["--step", String(step.index)] : [])];
    const data = await deployRead<{ id: string; step?: number; lines: string[] }>(this.host.runner(), cwd, args);
    if (data?.id !== run.id || data.step !== step?.index || !Array.isArray(data.lines)) throw new Error("The requested log was unavailable.");
    this.host.log(`${targetTitle(run)} · ${run.id}${step ? ` · Step ${step.index}` : ""}\n${data.lines.map(display).join("\n")}`);
    if (step) await this.live.showStep(run, step, data.lines);
    else await this.live.show(cwd, run, data.lines);
  }
}
