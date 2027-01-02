import { randomBytes } from "node:crypto";
import * as vscode from "vscode";
import { headBranchOf } from "../../cli/src/lib/machineScan";
import { branchDetails, ciTarget, deployError, display, onlineChecks, type DeployPlan } from "./deployModel";
import { localPython, localYaml, savedPipeline } from "./pipelineYaml";

type Review = DeployPlan & { reviewRequired: true; yaml: string; fingerprint: string; snapshot: string };
type Stage = "review" | "saved" | "rejected";
interface Next { label: string; open(): Promise<unknown> }
const sha = (s?: string) => typeof s === "string" && /^[a-f0-9]{40}$/.test(s);
const branch = (b: string) => typeof b === "string" && /^[\p{L}\d_][\p{L}\d_./-]*$/u.test(b) && display(b) === b;
const mapping = (v: unknown) => v === undefined || v !== null && typeof v === "object" && !Array.isArray(v);
// Scrub each component separately so a deep folder tree never hides the filename.
const pathLabel = (file: string) => file.split("/").map(display).join("/");

/** Only the dedicated gate on an otherwise executable local dry run can authorize this UI. */
export function reviewable(p: DeployPlan, yaml: string): p is Review {
  return p.reviewRequired === true && p.supported === true && p.kind !== "template" && p.issues.length === 1 &&
    !!display(p.issues[0]) && typeof p.fingerprint === "string" && /^[a-f0-9]{64}$/.test(p.fingerprint) &&
    sha(p.snapshot) && p.yaml === yaml && localYaml(yaml) && !yaml.startsWith("-") && branch(p.branch) &&
    p.steps.length > 0 && p.steps.every(s => ["pending", "skipped"].includes(s.status) &&
      !!display(s.name) && !!display(s.level) && localYaml(s.file) && (s.script === undefined || localPython(s.script))) &&
    (p.targetBranch === undefined || branch(p.targetBranch)) &&
    mapping(p.dependencies) && Object.values(p.dependencies ?? {}).every(sha) &&
    mapping(p.overrides) && Object.entries(p.overrides ?? {}).every(([alias, name]) =>
      /^[\w.-]+$/.test(alias) && alias.toLowerCase() !== "self" && branch(name) &&
      p.refs?.some(r => r.alias === alias && r.selected === name && sha(r.commit)));
}

function acceptArgs(plan: Review) {
  const args = ["accept", "--fingerprint", plan.fingerprint, "--expect-snapshot", plan.snapshot, "--yaml", plan.yaml];
  if (plan.targetBranch) args.push("--target-branch", plan.targetBranch);
  for (const [alias, name] of Object.entries(plan.overrides ?? {})) args.push("--repo-ref", `${alias}=${name}`);
  return args;
}

const escaped = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const text = (s: unknown) => escaped(display(s));
const file = (s: string) => escaped(pathLabel(s));
const route = (line: string) => line.split(/( · | → )/).map(s => localYaml(s) ? file(s) : s === " · " || s === " → " ? s : text(s)).join("");
const warning = "Scripts and package installers run with your OS permissions, outside a sandbox.";
const rules = `
body { max-width:860px; padding:1.6em 1.5em; margin:auto; line-height:1.5; overflow-wrap:anywhere; }
header,nav,footer { display:flex; flex-wrap:wrap; align-items:center; gap:.7em; }
header,footer { justify-content:space-between; }
h1 { margin:.2em 0; font-size:1.55em; line-height:1.25; }
h2 { margin:1.2em 0 .4em; font-size:1.1em; }
header span,small { font-size:1em; color:var(--vscode-descriptionForeground); }
code { font-family:var(--vscode-editor-font-family,monospace); font-size:.96em; }
aside { margin:1.2em 0; padding:.7em 1em; background:var(--vscode-textBlockQuote-background); border-left:3px solid var(--vscode-editorWarning-foreground); }
aside.saved { border-color:var(--vscode-testing-iconPassed); }
aside.rejected { border-color:var(--vscode-errorForeground); }
p,ul { margin:.45em 0; }
ul { padding-left:1.5em; }
ol { margin:0; padding:0; list-style:none; }
ol li { display:grid; grid-template-columns:2em minmax(0,1fr) auto; align-items:baseline; gap:.5em; padding:.55em 0; border-top:1px solid var(--vscode-panel-border); }
ol small,ol code { display:block; }
ol code { background:none; padding:0; color:var(--vscode-descriptionForeground); }
ol li span { border-radius:4px; background:var(--vscode-badge-background); color:var(--vscode-badge-foreground); padding:0 .55em; font-size:.95em; }
details { border-top:1px solid var(--vscode-panel-border); padding:.65em 0; }
summary { cursor:pointer; font-weight:600; }
pre { font:inherit; white-space:pre-wrap; margin:.6em 0; }
button { font:inherit; border:1px solid var(--vscode-button-border,transparent); border-radius:4px; padding:.4em .8em; cursor:pointer; color:var(--vscode-button-secondaryForeground); background:var(--vscode-button-secondaryBackground); }
button:hover { background:var(--vscode-button-secondaryHoverBackground); }
.primary { color:var(--vscode-button-foreground); background:var(--vscode-button-background); }
.primary:hover { background:var(--vscode-button-hoverBackground); }
footer { margin-top:.5em; border-top:1px solid var(--vscode-panel-border); padding:1em 0; }
:focus-visible { outline:2px solid var(--vscode-focusBorder); outline-offset:3px; }
`;

function render(plan: Review, nonce: string, stage: Stage, next: string, issue?: string) {
  const context = [plan.repo, plan.branch, ciTarget(plan) || plan.workspace].map(text).filter(Boolean).join(" · ");
  const steps = plan.steps.map(s => `<li><small>${s.index}.</small><div><strong>${text(s.name)}</strong>
    <code>${file(s.file)}${s.script ? " → " + file(s.script) : ""}</code>
    ${s.reason ? `<small>${text(s.reason)}</small>` : ""}</div>
    <span>${text(s.level)}${s.status === "skipped" ? " · skipped" : ""}</span></li>`).join("");
  const pins = Object.entries(plan.dependencies ?? {}).filter(([name, value]) =>
    !plan.refs?.some(ref => ref.alias === name && ref.commit === value))
    .map(([name, value]) => `<p>${text(name)} · <code>${text(value)}</code></p>`).join("");
  const notes = [...new Set([...plan.notes, ...onlineChecks(plan)].map(text))].map(note => `<li>${note}</li>`).join("");
  const selection = Object.entries(plan.overrides ?? {}).map(([alias, name]) => `<p>Temporary branch · ${text(alias)} → <strong>${text(name)}</strong></p>`).join("");
  const saved = stage === "saved";
  const status = saved ? "<strong>Review saved on this PC.</strong> No scripts have run. Choose the next action when ready." :
    stage === "rejected" ? `<strong>Review could not be confirmed.</strong> ${text(issue)}` :
    `<strong>${text(warning)}</strong><br>Inspect the actual YAML, source code, imports and installable dependencies before approving this plan.`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<style nonce="${nonce}">${rules}</style></head><body>
<header><div><span>${context}</span><h1>${saved ? "Local pipeline reviewed" : "Review local pipeline"}</h1>
<code>${file(plan.yaml)}</code></div><button data-action="yaml">Open saved YAML</button></header>
${selection}<aside class="${stage}" role="status">${status}</aside>
<main><h2>Pipeline steps · ${plan.steps.length}</h2><ol>${steps}</ol>
<details><summary>YAML, branches and pinned revisions</summary>
${[...new Set(plan.route)].map(line => `<p>${route(line)}</p>`).join("")}
${(plan.refs ?? []).filter(ref => ref.alias !== "self").map(ref => `<pre>${branchDetails(ref).split("\n").map(text).join("\n")}</pre>`).join("")}
${pins}<p>Snapshot<br><code>${plan.snapshot}</code></p><p>Plan fingerprint<br><code>${plan.fingerprint}</code></p></details>
${notes && `<details><summary>Warnings and remaining checks</summary><ul>${notes}</ul></details>`}</main>
<footer><small>${stage === "review" ? "Saving a review never starts a run." : "Changes to code or dependencies require another review."}</small>
<nav><button data-action="close">${stage === "review" ? "Cancel" : "Close"}</button>
<button class="primary" data-action="${stage === "review" ? "confirm" : "next"}">${stage === "review" ? "Confirm review…" : text(next)}</button></nav></footer>
<script nonce="${nonce}">const vs=acquireVsCodeApi();document.querySelectorAll('button').forEach(button=>button.onclick=()=>vs.postMessage({action:button.dataset.action,view:"${nonce}"}));</script>
</body></html>`;
}

/** One on-demand review tab. The webview can request an action but cannot supply arguments or paths. */
export class DeployReview {
  private panel?: vscode.WebviewPanel;
  dispose() { this.panel?.dispose(); }

  async open(cwd: string, plan: Review, accept: (args: string[]) => Promise<DeployPlan>, next: Next) {
    const check = async () => {
      const file = await savedPipeline(cwd, plan.yaml);
      if (headBranchOf(cwd) !== plan.branch) throw new Error("The current branch changed. Open the preview again.");
      return file;
    };
    await check();
    this.dispose();
    const panel = vscode.window.createWebviewPanel("dpek.deployReview", "Review local pipeline", vscode.ViewColumn.Active,
      { enableScripts: true, localResourceRoots: [], enableCommandUris: false });
    this.panel = panel;
    const active = () => this.panel === panel;
    panel.onDidDispose(() => { if (active()) this.panel = undefined; });
    let stage: Stage = "review", nonce = "", busy = false;
    const show = (state: Stage, message?: string) => {
      if (!active()) return;
      stage = state;
      nonce = randomBytes(18).toString("hex");
      panel.webview.html = render(plan, nonce, stage, next.label, message);
    };
    panel.webview.onDidReceiveMessage(async (message: { action?: string; view?: string } | null) => {
      if (!active() || busy || message?.view !== nonce) return;
      busy = true;
      try {
        if (message.action === "close") return panel.dispose();
        if (message.action === "yaml") {
          const file = await check();
          if (active()) await vscode.window.showTextDocument(file, { viewColumn: vscode.ViewColumn.Beside, preview: false });
        } else if (stage !== "review" && message.action === "next") {
          await check();
          if (!active()) return;
          panel.dispose();
          await next.open();
        } else if (stage === "review" && message.action === "confirm") {
          const detail = [`${display(plan.repo)} · ${display(plan.branch)}\n${pathLabel(plan.yaml)}`,
            "I reviewed the saved YAML, code, imports and installable dependencies. " + warning,
            `Snapshot\n${plan.snapshot}\nPlan fingerprint\n${plan.fingerprint}`, "Save this review on this PC. No run will start."].join("\n\n");
          const button = "I reviewed this plan";
          if (await vscode.window.showWarningMessage("Trust this local pipeline plan?", { modal: true, detail }, button) !== button) return;
          await check();
          if (!active()) return;
          const result = await accept(acceptArgs(plan));
          if (!result.supported || result.reviewRequired || result.issues.length || result.fingerprint !== plan.fingerprint ||
              result.yaml !== plan.yaml || result.repo !== plan.repo || result.branch !== plan.branch || result.snapshot !== plan.snapshot) {
            throw new Error(result.issues[0] || "The reviewed plan changed. Refresh the preview before proceeding.");
          }
          show("saved");
        }
      } catch (e) {
        if (message.action === "confirm") show("rejected", deployError(e));
        else void vscode.window.showErrorMessage(`DPEK Deploy · ${deployError(e)}`);
      } finally { busy = false; }
    });
    show("review");
  }
}
