import { failedCell } from "./fabric-diag.js";
import { FabricHttpError, type FabricClient, type FabricItem } from "./fabric.js";
import { oneLine } from "./fabric-ops.js";
import { redact } from "./fabric-redact.js";

/**
 * The real cause of a failed notebook run: the exception of the cell that failed, never a line of Spark driver noise.
 *
 * A driver log always holds ERROR lines that have nothing to do with the notebook (the log4j setup of the driver, the token and
 * Trident context lines of the session start, the session state after Fabric cancelled it). One of those was once reported as
 * the cause of a run that had failed on "%pip magic command is disabled". So: such lines are never a cause, and when nothing
 * else is found the answer is "not in the logs dpek can read", with the link to the run.
 */

/** Lines of the Spark driver and session start that say nothing about the notebook's own failure. */
const DRIVER_NOISE =
  /RollingFile|ScrubberList|\blog4j\b|StatusLogger|\bappenders?\b|contains an invalid element or attribute|trident ?context|TridentTokenLibrary|TokenLibrary|token ?(?:cache|library|config(?:uration)?|provider)|MsalToken|CALLER_TJS_SESSIONSTATEINVALID|SLF4J:/i;

export const isDriverNoise = (line: string): boolean => DRIVER_NOISE.test(line);

/** A log without its driver noise lines: what is left may hold the cause. */
export const withoutDriverNoise = (lines: string[]): string[] => lines.filter((l) => !isDriverNoise(l));

/** The exception of the cell (or Livy statement) that failed. */
export interface CellFailure {
  /** The notebook cell, when the traceback or the statement names it. */
  cell?: number;
  /** The Livy statement id, when the cell number is not known. */
  statement?: number;
  /** The line inside the cell. */
  line?: number;
  /** The source line of the cell that failed. */
  code?: string;
  ename: string;
  evalue: string;
  /** "<ename>: <evalue>" on one line. */
  exception: string;
  /** Where it was read. */
  from: "statement output" | "driver stdout";
}

const CELL_AT = /Cell In\s*\[(\d+)\],\s*line (\d+)/;

function build(o: Omit<CellFailure, "exception">): CellFailure {
  const ename = o.ename.trim() || "Error";
  const evalue = oneLine(redact(o.evalue), 400);
  return { ...o, ename, evalue, code: o.code ? oneLine(o.code, 200) : undefined, exception: evalue ? `${ename}: ${evalue}` : ename };
}

/** The source line that failed: the traceback's line, else the magic the error names (%pip), else the first line of code. */
function sourceLine(code: string, line: number | undefined, message: string): string | undefined {
  const lines = code.split(/\r?\n/);
  if (line && lines[line - 1]?.trim()) return lines[line - 1].trim();
  const magic = /%{1,2}[A-Za-z_]\w*/.exec(message)?.[0];
  const byMagic = magic ? lines.find((l) => l.trim().startsWith(magic)) : undefined;
  return (byMagic ?? lines.find((l) => l.trim() && !l.trim().startsWith("#")))?.trim();
}

/**
 * The first failed statement of a Livy session (`output.status` error with `ename`, `evalue`, `traceback`): for a notebook run
 * each cell is one statement. Statements that ran fine, and the ones Fabric cancelled after the failure, are skipped.
 */
export function statementFailure(statements: unknown[]): CellFailure | undefined {
  for (const raw of statements) {
    const st = (raw ?? {}) as { id?: unknown; code?: unknown; state?: unknown; output?: { status?: unknown; ename?: unknown; evalue?: unknown; traceback?: unknown; execution_count?: unknown } };
    const out = st.output ?? {};
    if (String(out.status ?? "").toLowerCase() !== "error" || !(out.ename || out.evalue)) continue;
    const trace = Array.isArray(out.traceback) ? out.traceback.join("\n") : String(out.traceback ?? "");
    const at = CELL_AT.exec(trace);
    const count = Number(out.execution_count);
    const cell = at ? Number(at[1]) : Number.isInteger(count) && count > 0 ? count : undefined;
    const line = at ? Number(at[2]) : undefined;
    const id = Number(st.id);
    const evalue = String(out.evalue ?? "");
    return build({
      cell,
      statement: cell === undefined && Number.isInteger(id) ? id : undefined,
      line,
      code: typeof st.code === "string" ? sourceLine(st.code, line, `${String(out.ename ?? "")} ${evalue}`) : undefined,
      ename: String(out.ename ?? ""),
      evalue,
      from: "statement output",
    });
  }
  return undefined;
}

/** The failed cell of an IPython traceback in the driver stdout, in the same shape. */
export function driverCellFailure(text: string): CellFailure | undefined {
  const c = failedCell(text);
  if (!c) return undefined;
  const exc = c.exception ?? "";
  const i = exc.indexOf(":");
  return build({ cell: c.cell, line: c.line, code: c.code, ename: i < 0 ? exc : exc.slice(0, i), evalue: i < 0 ? "" : exc.slice(i + 1).trim(), from: "driver stdout" });
}

const whereOf = (f: CellFailure) => (f.cell !== undefined ? `cell ${f.cell}` : f.statement !== undefined ? `statement ${f.statement}` : "cell ?");

/** "cell 3: MagicUsageError: %pip magic command is disabled" and under it the source line when it is known. */
export function failureLines(f: CellFailure): string[] {
  return [`${whereOf(f)}: ${f.exception}`, ...(f.code ? [`  source${f.line ? ` line ${f.line}` : ""}: ${f.code}`] : [])];
}

/** The same on one line (a link of the root cause chain). */
export const failureLine = (f: CellFailure): string => `${whereOf(f)}: ${f.exception}${f.code ? ` (${f.line ? `line ${f.line}: ` : "source: "}${f.code})` : ""}`;

/** Fabric's own reason for a notebook that failed in a cell says nothing: "System cancelled the Spark session due to statement execution failures". */
export const GENERIC_STATEMENTS_FAILED = /System_Cancelled_Session_Statements_Failed|statement execution failures/i;

/** The generic reason with the first failed statement's exception behind it; any other reason as it is. */
export function expandFailure(reason: string, f: CellFailure | undefined): string {
  return f && GENERIC_STATEMENTS_FAILED.test(reason) && !reason.includes(f.exception) ? `${reason} (first failed statement: ${f.exception})` : reason;
}

/**
 * The statements of a notebook run's Livy session, with their outputs. Best effort: Fabric answers this only for sessions it
 * still keeps, and not for every notebook session; undefined means "could not be read" (the driver log is read then).
 */
export async function sessionStatements(client: FabricClient, wsId: string, item: FabricItem, livyId: string): Promise<unknown[] | undefined> {
  if (item.type !== "Notebook") return undefined;
  try {
    const data = (await client.request("GET", `/workspaces/${wsId}/notebooks/${item.id}/livyapi/versions/2023-12-01/sessions/${livyId}/statements`)).data as unknown;
    const d = data as { statements?: unknown; value?: unknown } | undefined;
    const list = Array.isArray(data) ? data : Array.isArray(d?.statements) ? d!.statements : Array.isArray(d?.value) ? d!.value : undefined;
    return list as unknown[] | undefined;
  } catch (e) {
    if (e instanceof FabricHttpError && e.status === 401) throw e;
    return undefined;
  }
}

/** Where a person sees the run with its cell output: the run's monitoring page (its snapshot), else the item itself. */
export function runLink(wsId: string, item: FabricItem, livyId?: string): string {
  if (livyId && (item.type === "Notebook" || item.type === "SparkJobDefinition")) return `https://app.fabric.microsoft.com/workloads/de-ds/sparkmonitor/${item.id}/${livyId}?experience=data-engineering`;
  if (item.type === "Notebook") return `https://app.fabric.microsoft.com/groups/${wsId}/synapsenotebooks/${item.id}?experience=data-engineering`;
  return `https://app.fabric.microsoft.com/groups/${wsId}/list?experience=data-engineering`;
}

/** The one line for a failed run whose exception is not in what dpek can read: no guess, the link to the run. */
export const noExceptionLine = (link: string): string => `no exception found in the logs dpek can read: the cause is in the notebook run's cell output; open: ${link}`;
