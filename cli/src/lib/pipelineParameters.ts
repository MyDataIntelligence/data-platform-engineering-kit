import { isDeepStrictEqual } from "node:util";
import type { AdoClient } from "./ado.js";
import { DpekError } from "./errors.js";
import { redact } from "./fabric-redact.js";
import { ADO_PARALLEL, pool } from "./pool.js";

export const SECRET_PARAM = /pass|secret|token|key|pwd|credential|connection[_-]?string|authorization|signature|client[_-]?assertion/i;

const hiddenParam = (key: string, secrets?: ReadonlySet<string> | null) =>
  secrets === null || SECRET_PARAM.test(key) || !!secrets?.has(key.toLowerCase());

export function displayParam(key: string, value: unknown, declaredSecrets?: ReadonlySet<string> | null): unknown {
  if (hiddenParam(key, declaredSecrets)) return "***";
  if (typeof value === "string") {
    if (/^\s*[{\[]/.test(value)) {
      try {
        const parsed: unknown = JSON.parse(value);
        const shown = displayParam("", parsed, declaredSecrets);
        if (!isDeepStrictEqual(parsed, shown)) return JSON.stringify(shown);
      } catch { /* an ordinary string: redact recognized credentials below */ }
    }
    return redact(value);
  }
  if (Array.isArray(value)) return value.map(item => displayParam("", item, declaredSecrets));
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [redact(name), displayParam(name, item, declaredSecrets)]));
  return value;
}

/** Check the final inputs, after overrides. A public pattern such as "***" is a valid value. */
export function rejectMaskedInput(key: string, value: unknown, secrets: ReadonlySet<string> | null): void {
  const hidden = hiddenParam(key, secrets);
  if (typeof value === "string") {
    // A public URL can contain a redacted credential. Probe only a copy, never the queued value.
    const probe = value.replaceAll("<redacted>", "masked-value");
    if ((hidden && /^(?:\*{3,}|<redacted>)$/.test(value.trim())) || (probe !== value && redact(probe) === value))
      throw new DpekError("A masked pipeline input cannot be reused. Supply the actual value before starting the run. Nothing started.");
    if (!/^\s*[{\[]/.test(value)) return;
    try { value = JSON.parse(value); } catch { return; }
  }
  if (value && typeof value === "object")
    for (const [k, item] of Object.entries(value)) rejectMaskedInput(k, item, hidden ? null : secrets);
}

/** These reads can echo parameter values in service errors; preserve the diagnosis after redaction. */
export const readParameterFacts = <T>(read: Promise<T>): Promise<T> => read.catch((e: unknown) => {
  if (e instanceof Error) e.message = redact(e.message);
  throw e;
});

/** A missing or malformed variable map cannot establish that a value may be shown. */
export function secretNames(vars: unknown): string[] | undefined {
  if (!vars || typeof vars !== "object" || Array.isArray(vars)) return undefined;
  const entries = Object.entries(vars);
  if (entries.some(([, v]) => !v || typeof v !== "object" || Array.isArray(v) ||
    (v.isSecret !== undefined && typeof v.isSecret !== "boolean"))) return undefined;
  return entries.filter(([, v]) => v.isSecret).map(([name]) => name.toLowerCase());
}

interface DefinitionRef {
  id: number;
  revision?: number;
  variables?: unknown;
}

export interface DefVar {
  value?: string;
  isSecret?: boolean;
  allowOverride?: boolean;
}

interface ParameterDefinition extends DefinitionRef {
  name?: string;
  variables?: Record<string, DefVar>;
  variableGroups?: { id: number; name?: string }[];
  process?: { yamlFilename?: string };
  repository?: { id?: string; type?: string };
}

/** A cached public flag can be older than a secret flag. Never use it to release a value. */
export async function parameterDefinition(c: AdoClient, id: number): Promise<ParameterDefinition> {
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error("Invalid pipeline definition id");
  const { data } = await readParameterFacts(c.request<ParameterDefinition>(
    "GET", `build/definitions/${id}`, { cache: "no-store" }));
  return data;
}

function definitionFlags(ref: DefinitionRef | undefined, d: ParameterDefinition | undefined): string[] | undefined {
  if (!ref || !Number.isSafeInteger(ref.id) || ref.id <= 0 || !d || d.id !== ref.id || ref.revision !== d.revision ||
    (d.revision !== undefined && (!Number.isSafeInteger(d.revision) || d.revision <= 0))) return undefined;
  return secretNames(d.variables);
}

/** Keep omitted secret values visible as null until their names have been collected. */
export function queueEntries(parameters?: string): [string, unknown][] {
  try {
    const values: unknown = parameters ? JSON.parse(parameters) : undefined;
    return values && typeof values === "object" && !Array.isArray(values) ? Object.entries(values) : [];
  } catch { return []; }
}

type Run = { variables?: unknown; definition?: DefinitionRef; parameters?: string };

/** A flag on the run continues to protect a value if the definition has since changed. */
export function runSecrets(...runs: Run[]): Set<string> | undefined {
  const flags = runs.flatMap(b => [b.variables, b.definition?.variables])
    .map(vars => vars === undefined ? [] : secretNames(vars));
  if (!flags.every(f => f !== undefined)) return undefined;
  const marked = new Set(flags.flat());
  for (const b of runs) for (const [name, value] of queueEntries(b.parameters))
    if (value === null) marked.add(name.toLowerCase());
  return marked;
}

/** null means the metadata could not be verified and every value must stay hidden. */
export function displaySecrets(b: Run, def: ParameterDefinition | undefined, marked = runSecrets(b)): Set<string> | null {
  const names = definitionFlags(b.definition, def);
  return marked && names ? new Set([...marked, ...names]) : null;
}

/** Verify each distinct definition once, only for values that could be displayed. An older revision
 * may have marked different variables as secret. Never trust a cached definition for this decision. */
export async function compareSecrets(c: AdoClient, definitions: ({ id: number; revision?: number } | undefined)[],
  keys: string[], known = new Set<string>()): Promise<Set<string> | undefined> {
  if (keys.every(k => SECRET_PARAM.test(k) || known.has(k.toLowerCase()))) return known;
  const ids = [...new Set(definitions.map(d => d?.id))];
  if (!ids.every(id => typeof id === "number")) return undefined;
  const lists = await pool(ids, Math.min(2, ADO_PARALLEL), async id => {
    const revisions = definitions.filter(d => d?.id === id).map(d => d?.revision);
    if (revisions.some(r => r !== revisions[0] || (r !== undefined && (!Number.isSafeInteger(r) || r <= 0)))) return undefined;
    try {
      const d = await parameterDefinition(c, id);
      return definitionFlags({ id, revision: revisions[0] }, d);
    } catch { return undefined; }
  });
  return lists.every(list => list !== undefined) ? new Set([...known, ...lists.flat()]) : undefined;
}
