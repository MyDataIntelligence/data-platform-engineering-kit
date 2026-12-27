import { readFileSync, statSync } from "node:fs";
import { DpekError } from "./errors.js";

/** Keep PowerShell's UTF-16 files, but never turn broken bytes into replacement characters in a PR. */
export function decodePrText(bytes: Buffer): string {
  const bom = bytes.subarray(0, 2).toString("hex");
  const encoding = bom === "fffe" ? "utf-16le" : bom === "feff" ? "utf-16be" : "utf-8";
  return new TextDecoder(encoding, { fatal: true }).decode(bytes).replace(/\r\n/g, "\n");
}

export function readEvidenceText(file: string): string {
  try {
    if (statSync(file).isFile()) return decodePrText(readFileSync(file));
  } catch { /* Invalid text or unreadable file. Do not copy the path or its contents into the error. */ }
  throw new DpekError("--evidence-file needs a readable UTF-8 or BOM-marked UTF-16 text file");
}
