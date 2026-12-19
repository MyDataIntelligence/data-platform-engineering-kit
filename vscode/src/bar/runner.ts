import * as vscode from "vscode";
import { makeRunner, type Runner } from "../cli";
import { ensureCli, type CliMemo } from "./cliCheck";

const memos = new Map<string, CliMemo>();

function checked(): { raw: Runner; memo: CliMemo } {
  const command = String(vscode.workspace.getConfiguration("dpek").get("cliPath", "dpek")) || "dpek";
  const raw = makeRunner({ command, timeoutMs: 180_000, env: { GCM_INTERACTIVE: "never", GIT_TERMINAL_PROMPT: "0" } });
  return { raw, memo: memos.get(command) ?? memos.set(command, {}).get(command)! };
}

/**
 * `dpek` run with a long limit, never asking for a sign-in window: every action of the buttons goes through it. The
 * first call reads the CLI version once (remembered, no process per click) and throws a CliProblem with a plain
 * sentence when the CLI is missing or too old, instead of the CLI's usage text.
 */
export const runner = (): Runner => {
  const { raw, memo } = checked();
  return async (args, cwd) => {
    await ensureCli(raw, cwd, memo);
    return raw(args, cwd);
  };
};

/** The version of the CLI the buttons run: the one read with the first action (no process when it is known), undefined when it cannot be read. */
export const cliVersion = (cwd: string): Promise<string | undefined> => {
  const { raw, memo } = checked();
  return ensureCli(raw, cwd, memo).catch(() => undefined);
};

export const cli = (args: string[], cwd: string): Promise<string> => runner()(args, cwd);

/** The JSON object in a CLI answer (text before it, such as a warning line, is skipped). */
export const jsonOf = <T>(out: string): T => JSON.parse(out.slice(out.indexOf("{"))) as T;
