import { lstat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative } from "node:path";
import * as vscode from "vscode";
import { gitFolders } from "../../cli/src/lib/gitFiles";
import { CliError, INSTALL_COMMAND } from "./cli";
import { deployError } from "./deployModel";

const relativeSource = (path: string) => typeof path === "string" && /^[\p{L}\d_ ./-]+$/u.test(path) &&
  !path.split("/").some(part => !part || /^\.\.?$|^\.git$|[. ]$/i.test(part));
export const localYaml = (path: string) => relativeSource(path) && /^.+\.ya?ml$/i.test(path);
export const localPython = (path: string) => relativeSource(path) && /^.+\.py$/i.test(path);
export const pipelineTarget = (root: string, file?: string) => file && localYaml(file) ? vscode.Uri.file(join(root, file)) : undefined;

export function checkSaved(path: string) {
  if (!vscode.workspace.isTrusted) throw new Error("Pipeline commands are unavailable in Restricted Mode.");
  if (vscode.workspace.textDocuments.some(d => d.uri.scheme === "file" && d.uri.fsPath === path && d.isDirty)) {
    throw new Error("Save your YAML changes and try again.");
  }
}

/** A YAML file can disappear or be replaced by a link after the CLI reads it. */
export async function savedPipeline(root: string, file: string) {
  if (!localYaml(file)) throw new Error("Choose a local pipeline YAML file.");
  checkSaved(join(root, file));
  let path = root;
  for (const part of file.split("/")) {
    path = join(path, part);
    if ((await lstat(path)).isSymbolicLink()) throw new Error("This YAML path now contains a link. Review the saved file again.");
  }
  checkSaved(path);
  return vscode.Uri.file(path);
}

export function pipelineYaml(uri = vscode.window.activeTextEditor?.document.uri) {
  if (uri?.scheme !== "file" || !isAbsolute(uri.fsPath) || !/\.ya?ml$/i.test(uri.fsPath)) {
    throw new Error("Open or select a saved Azure pipeline YAML file first.");
  }
  checkSaved(uri.fsPath);
  const dir = dirname(uri.fsPath);
  const root = gitFolders(dir)?.root ?? dir;
  return { path: uri.fsPath, root, file: relative(root, uri.fsPath).replace(/\\/g, "/") };
}

export function pipelineError(title: string, e: unknown) {
  const message = e instanceof Error ? e.message : String(e);
  const old = e instanceof CliError && e.kind === "old" || /unknown (?:sub)?command|unknown option|usage: dpek pipeline/i.test(message);
  void vscode.window.showErrorMessage(old ? `${title} needs DPEK CLI 1.8.0 or newer. Run ${INSTALL_COMMAND}` : `${title} · ${deployError(e)}`);
}
