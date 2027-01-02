import * as vscode from "vscode";
import { readJson, type Runner } from "./cli";
import { display } from "./deployModel";
import { localYaml, pipelineError, pipelineYaml, savedPipeline } from "./pipelineYaml";

/** CLI response fields needed by VS Code. Keep YAML parsing and the rules in the CLI. */
interface Recommendation { line: number; evidence: string; suggestion: string; verify: string; source: string }
interface Report { scope: string; files: { file: string; findings: Recommendation[] }[]; unavailable: string[] }
type Row = vscode.QuickPickItem & { file?: string; finding?: Recommendation; unavailable?: string };
const sourceUrl = /^https:\/\/learn\.microsoft\.com\/en-us\/azure\/devops\/pipelines\/[a-z0-9/-]+\?view=azure-devops$/i;
const validFinding = (f: Recommendation) => Number.isSafeInteger(f?.line) && f.line > 0 &&
  [f.evidence, f.suggestion, f.verify].every(s => typeof s === "string" && display(s)) && typeof f.source === "string";

async function showLine(root: string, file: string, line: number) {
  const doc = await vscode.workspace.openTextDocument(await savedPipeline(root, file));
  if (doc.isDirty || line > doc.lineCount) throw new Error("The YAML changed. Request pipeline advice again.");
  await vscode.window.showTextDocument(doc, { selection: doc.lineAt(line - 1).range });
}

/** One on-demand local CLI read, independent of sign-in, feature branches and deployment availability. */
export async function advisePipeline(run: Runner, uri?: vscode.Uri) {
  try {
    const { path, root, file } = pipelineYaml(uri);
    const report = await readJson<Report>(run, ["pipeline", "advise", "--file", path], root);
    if (!Array.isArray(report?.files) || report.files[0]?.file !== file || !display(report.scope) ||
        !Array.isArray(report.unavailable) || !report.unavailable.every(item => typeof item === "string") ||
        !report.files.every(item => localYaml(item?.file) && Array.isArray(item.findings) && item.findings.every(validFinding))) {
      throw new Error("Incomplete pipeline advice. Review the selected YAML file and try again.");
    }
    const rows: Row[] = [];
    let count = 0;
    for (const entry of report.files) {
      if (!entry.findings.length) continue;
      rows.push({ label: display(entry.file), kind: vscode.QuickPickItemKind.Separator });
      for (const finding of entry.findings) {
        count++;
        rows.push({ label: `$(lightbulb) Line ${finding.line} · ${display(finding.evidence)}`,
          detail: display(finding.suggestion), file: entry.file, finding });
      }
    }
    const scope = display(report.scope);
    const skipped = [...new Set(report.unavailable.map(display))];
    if (!count) {
      const detail = [display(file), scope, ...skipped.map(note => `Check separately · ${note}`)].join("\n\n");
      await vscode.window.showInformationMessage("No local suggestions for this pipeline", { modal: true, detail });
      return;
    }
    if (skipped.length) {
      rows.push({ label: "Check separately", kind: vscode.QuickPickItemKind.Separator });
      for (const note of skipped) rows.push({ label: "$(warning) " + note, detail: "Not included in this local review.", unavailable: note });
    }
    const title = `Azure Pipelines · ${count} ${count === 1 ? "suggestion" : "suggestions"} · ${display(file)}`;
    for (;;) {
      const row = await vscode.window.showQuickPick(rows, { title, matchOnDetail: true, placeHolder: "Review a proposal and how to verify it. No files are edited." });
      if (!row) return;
      const f = row.finding;
      if (!f || !row.file) {
        await vscode.window.showInformationMessage("Check separately", { modal: true, detail: [row.unavailable, scope].join("\n\n") });
        continue;
      }
      const detail = [`${display(row.file)} · Line ${f.line}`, display(f.evidence), `How to verify\n${display(f.verify)}`, scope].join("\n\n");
      const source = sourceUrl.test(f.source);
      const action = await vscode.window.showInformationMessage(display(f.suggestion), { modal: true, detail },
        "Show line", ...(source ? ["Microsoft Learn"] : []), "Back");
      if (action === "Back") continue;
      if (action === "Show line") await showLine(root, row.file, f.line);
      if (source && action === "Microsoft Learn") await vscode.env.openExternal(vscode.Uri.parse(f.source));
      return;
    }
  } catch (e) {
    pipelineError("Pipeline advice", e);
  }
}
