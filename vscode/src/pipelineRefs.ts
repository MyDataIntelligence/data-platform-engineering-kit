import * as vscode from "vscode";
import { readJson, type Runner } from "./cli";
import { branchDetails, display, isPipelineRef, shortSha, type PipelineRef } from "./deployModel";
import { checkSaved, localYaml, pipelineError, pipelineYaml } from "./pipelineYaml";

interface Ref extends PipelineRef {
  line: number;
  branches: string[];
  suggested?: string;
  editable: boolean;
  issue?: string;
}
interface Report {
  file: string;
  branch: string;
  refs: Ref[];
  issues: string[];
  notes: string[];
  changes: { alias: string; from: string; to: string; line: number }[];
  fingerprint: string;
  written: boolean;
  previewed?: boolean;
}
export interface TemporaryRef { alias: string; name: string; ref: string; selected: string; path: string }
type Validate = (root: string, branch: string, file: string, ref: TemporaryRef) => Promise<void>;
type Row = vscode.QuickPickItem & { ref?: Ref; refresh?: boolean; note?: string };
const short = (s: string) => s.replace(/^refs\/heads\//, "");
const valid = (s: string) => /^[\p{L}\d_][\p{L}\d_./-]*$/u.test(s) && display(s) === s &&
  !/^refs\/|^HEAD$|^[a-f0-9]{40}$|^[a-f0-9]{64}$|\.\.|\/\/|\/\.|\.lock(?:\/|$)|[./]$/i.test(s);
const strings = (a: unknown) => Array.isArray(a) && a.every(s => typeof s === "string");
function checkReport(r: Report, file: string) {
  if (r?.file !== file || !display(r.branch) || !strings(r.notes) || !strings(r.issues) || !Array.isArray(r.changes) ||
      !Array.isArray(r.refs) || !r.refs.every(ref => isPipelineRef(ref) && /^[\w.-]+$/.test(ref.alias) &&
        Number.isSafeInteger(ref.line) && ref.line > 0 && typeof ref.editable === "boolean" && strings(ref.branches)) ||
      new Set(r.refs.map(ref => ref.alias.toLowerCase())).size !== r.refs.length ||
      !r.refs.some(ref => ref.alias === "self" && !ref.editable) || typeof r.written !== "boolean") {
    throw new Error("Cannot verify the pipeline branches for the selected file. Reopen the saved YAML.");
  }
}

async function pickBranch(ref: Ref, current: string, online: boolean) {
  const self = ref.alias === "self";
  const title = `${display(ref.alias)} · ${display(ref.name)}`;
  const details = [branchDetails(ref), display(ref.issue)].filter(Boolean).join("\n\n");
  if (!self && !ref.editable) {
    await vscode.window.showInformationMessage("Read-only pipeline ref", { modal: true, detail: details });
    return;
  }
  // An older CLI may return an unsorted list. Never infer a match from a suffix or a suggestion alone.
  const match = valid(current) && ref.branches.includes(current);
  const selected = display(ref.selected);
  const declared = self ? "Active checkout" : `Line ${ref.line} · ${display(ref.ref)}`;
  const unavailable = online ? "is not visible in Azure DevOps." : "is not cached. Refresh from the repository list to check online.";
  const first = match ? {
    label: `$(${current === ref.selected ? "check" : "git-branch"}) ${current}`,
    description: current === ref.selected ? "Current Git branch · already selected" : "Suggested · current Git branch",
    detail: declared, value: current === ref.selected ? null : current,
  } : {
    label: `$(check) Keep ${selected}`, description: declared, value: null,
    detail: `${display(current)} ${unavailable}`,
  };
  const options = [
    first,
    { label: "$(info) View current revision", description: selected, detail: display(ref.issue) || shortSha(ref.commit), value: "" },
    { label: "$(edit) Enter a branch name…", value: undefined },
    ...ref.branches.filter(valid).filter(s => s !== ref.selected && s !== current).map(s => ({ label: "$(git-branch) " + s, value: s })),
  ];
  const placeholder = self ? "Preview a published branch on Azure DevOps. Your checkout stays unchanged." :
    "Choose a branch to test once or review a YAML change.";
  const item = await vscode.window.showQuickPick(options, { title: `${title} · ${online ? "Azure DevOps" : "Cached branches"}`, placeHolder: placeholder });
  if (!item || item.value === null) return;
  if (item.value === "") {
    await vscode.window.showInformationMessage("Current pipeline revision", { modal: true, detail: details });
    return;
  }
  const branch = item.value ?? await vscode.window.showInputBox({
    title, prompt: "Enter the branch name. DPEK will verify it with Azure DevOps.", placeHolder: "feature/example",
    validateInput: s => valid(short(s)) ? undefined : "Enter a branch name, without a tag, expression or commit.",
  });
  if (branch && valid(short(branch))) return short(branch);
}

/** Independent of deployment support. Discovery reads only the saved file and cached origin refs. */
export async function managePipelineRefs(run: Runner, validate: Validate, uri?: vscode.Uri) {
  try {
    const { path, root, file } = pipelineYaml(uri);
    const read = async (...flags: string[]) => {
      checkSaved(path);
      const data = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: "DPEK · pipeline branches" },
        () => readJson<Report & { error?: string | { message?: string } }>(run, ["pipeline", "refs", "--file", path, ...flags], root));
      if (data?.error) throw new Error(display(typeof data.error === "string" ? data.error : data.error.message));
      checkReport(data, file);
      return data;
    };
    let online = false;
    let report = await read();
    for (;;) {
      const rows: Row[] = report.refs.map(ref => {
        const self = ref.alias === "self";
        const detail = [self ? "Active checkout · preview only" : `Line ${ref.line} · ${display(ref.ref)}`,
          display(ref.issue) || shortSha(ref.commit)].filter(Boolean).join(" · ");
        return { label: `$(${self || ref.editable ? "git-branch" : "lock"}) ${display(ref.alias)} · ${display(ref.selected) || "unknown"}`,
          description: display(ref.name), detail, ref };
      });
      rows.push({ label: "$(refresh) Refresh branches from Azure DevOps", description: "Read only", refresh: true });
      const notes = [...report.issues, ...report.notes.filter(note => !/^(?:Branch list from Azure DevOps|Cached origin refs only)\./.test(note))];
      for (const note of new Set(notes.map(display))) rows.push({ label: "$(info) " + note, note });
      const pick = await vscode.window.showQuickPick(rows, { matchOnDescription: true, matchOnDetail: true,
        title: `Pipeline branches · ${display(file)}`, placeHolder: `${online ? "Azure DevOps" : "Cached origin refs"} · Select a repository or refresh online.` });
      if (!pick) return;
      if (pick.refresh) {
        report = await read("--branches");
        online = true;
        continue;
      }
      const ref = pick.ref;
      if (!ref) {
        await vscode.window.showInformationMessage("Pipeline branches", { modal: true, detail: pick.note });
        continue;
      }
      const selected = await pickBranch(ref, report.branch, online);
      if (!selected) return;
      const title = `${display(ref.alias)} · ${display(ref.selected)} → ${selected}`;
      const choices = [
        { label: "$(beaker) Validate once locally…", detail: "Check the selected branch and run local validators. No YAML edits or deployment.", value: "validate" },
        { label: "$(edit) Preview YAML change…", detail: "Check the branch in Azure DevOps. Review the exact ref before saving.", value: "edit" },
        { label: "$(cloud) Preview on Azure DevOps…", detail: "Expand the published YAML with a pipeline ID. No build, edits or checkout.", value: "server" },
      ];
      const self = ref.alias === "self";
      const choice = await vscode.window.showQuickPick(self ? choices.filter(c => c.value === "server") : choices, { title, placeHolder: "Choose how to use this branch." });
      if (!choice) return;
      const set = ["--set", `${ref.alias}=${selected}`];
      if (choice.value === "server") {
        const id = await vscode.window.showInputBox({ title, prompt: "Preview the published YAML on Azure DevOps. Enter its pipeline ID. No build will be queued.",
          validateInput: s => /^[1-9]\d{0,8}$/.test(s) ? undefined : "Enter a positive pipeline ID." });
        if (!id || !/^[1-9]\d{0,8}$/.test(id)) return;
        const preview = await read(...set, "--preview", "--definition", id);
        if (!preview.previewed || preview.written || !preview.refs.some(r => r.alias === ref.alias && r.selected === selected)) {
          throw new Error("Azure DevOps did not confirm the requested preview.");
        }
        const detail = [...preview.refs.map(branchDetails), ...preview.issues.map(display), ...preview.notes.map(display)].join("\n\n");
        await vscode.window.showInformationMessage(`Azure DevOps #${id} · Preview only`, { modal: true, detail });
        return;
      }
      if (self || !ref.editable || !localYaml(file) || file.startsWith("-")) throw new Error("This branch is read only.");
      checkSaved(path);
      if (choice.value === "validate") return await validate(root, report.branch, file,
        { alias: ref.alias, name: ref.name, ref: ref.ref, selected, path });
      const plan = await read(...set);
      const change = plan.changes[0];
      const next = plan.refs.find(r => r.alias === ref.alias);
      if (plan.branch !== report.branch || plan.issues.length || plan.written || plan.previewed || plan.changes.length !== 1 ||
          change?.alias !== ref.alias || change.line !== ref.line || change.from !== ref.ref || typeof change.to !== "string" ||
          short(change.to) !== selected || !next?.editable || next.selected !== selected || next.name !== ref.name ||
          next.ref !== ref.ref || next.line !== ref.line || !next.commit || !/^[0-9a-f]{40}$/i.test(next.commit) ||
          typeof plan.fingerprint !== "string" || !/^[0-9a-f]{64}$/.test(plan.fingerprint)) {
        throw new Error(display(plan.issues[0]) || "No matching ref change to apply. Review the saved file and choose a different branch.");
      }
      const detail = [`${display(file)} · Line ${change.line} · ${display(report.branch)}`,
        `${display(ref.alias)} · ${display(ref.name)}\n${display(change.from)} → ${display(change.to)}`, display(next.commit),
        "Only this ref in the saved YAML will change. No checkout, staging, commit, push or build."].filter(Boolean).join("\n\n");
      const action = "Save YAML change";
      if (await vscode.window.showWarningMessage("Change this pipeline branch?", { modal: true, detail }, action) !== action) return;
      const result = await read(...set, "--write", "--expect", plan.fingerprint);
      if (!result.written || result.fingerprint !== plan.fingerprint) throw new Error("Could not confirm the edit. Review the current diff before retrying.");
      void vscode.window.showInformationMessage(`Updated ${display(file)} · ${title}. Review your diff before committing.`);
      return;
    }
  } catch (e) {
    pipelineError("Pipeline branches", e);
  }
}
