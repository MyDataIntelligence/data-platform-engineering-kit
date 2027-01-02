import { parseArgs } from "node:util";
import { DpekError } from "./errors.js";

/** Keep the option tokens so a second value cannot silently redirect evidence. */
export function parsePrArgs<T extends Record<string, { type: "string" | "boolean"; multiple?: boolean }>>(argv: string[], options: T) {
  try {
    return parseArgs({ args: argv, options, allowPositionals: true, tokens: true });
  } catch (e) {
    throw new DpekError((e as Error).message);
  }
}

export function singleEvidenceOptions(tokens: ReturnType<typeof parsePrArgs>["tokens"], names: readonly string[]): void {
  const seen = new Set<string>();
  for (const token of tokens) {
    if (token.kind !== "option" || !names.includes(token.name)) continue;
    if (seen.has(token.name)) throw new DpekError(`pass --${token.name} just once for a PR evidence update: nothing written`);
    seen.add(token.name);
  }
}
