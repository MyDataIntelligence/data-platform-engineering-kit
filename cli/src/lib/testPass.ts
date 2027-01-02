import { completePass, countsOf, type LocalRun } from "./localTests.js";

const DEPRECATION = /^(?:(?:(?:[A-Za-z]:)?[\w./\\-]+\.py:[1-9]\d*: |\(node:\d+\) (?:\[DEP\d+\] )?)?DeprecationWarning: [\w][\w .,'"/()-]{0,255}|The CJS build of Vite's Node API is deprecated\. See https:\/\/vite\.dev\/guide\/troubleshooting\.html#vite-cjs-node-api-deprecated for more details\.)$/;
const OUTCOME = /\b(?:fail(?:ed|ing|ures?)?|errors?|pass(?:ed)?|skip(?:ped)?|tests?|incomplete|cancelled|aborted|interrupted|exception|timeout|fatal)\b/i;

/** A runner's final totals, independent of the looser counts used for display. Unknown formats fail closed. */
export function passingSummary(output: string, stderr?: string): { passed: number; skipped: number } | undefined {
  const text = output.replace(/\x1b\[[0-9;]*m/g, "").replace(/\r/g, "").trimEnd();
  if (/^[ \t]*(?:FAIL(?:ED)?\b|ERROR\b|[×✗✖] |[#ℹ] fail [1-9]|No tests? (?:ran|found)|Ran 0 tests?\b)|\b[1-9]\d* (?:failed|errors?)\b|\bERROR=[1-9]/im.test(text)) return;
  // Two summaries can belong to different suites, even with a long log between them.
  const summaries = /^[ \t]*(?:Ran \d+ tests? in |[#ℹ] tests \d+|Tests[: ]+\d+ |(?:=+ )?\d+ (?:passed|skipped)\b|dbt \w+ (?:succeeded|failed)|(?:\d\d:\d\d:\d\d +)?(?:Done\. +)?PASS=\d+)/gm;
  if (summaries.test(text) && summaries.test(text)) return;
  // Only inspect complete lines at the end. A truncated line cannot become a summary.
  const tail = text.length > 8192 ? text.slice(text.indexOf("\n", text.length - 8192) + 1) : text;
  if (tail.length > 8192) return;
  const lines = tail.split("\n").map((line) => line.trim()).filter(Boolean);
  const valid = (passed: number, skipped: number, total = passed + skipped) =>
    Number.isSafeInteger(total) && passed > 0 && passed + skipped === total ? { passed, skipped } : undefined;
  const unittest = /(?:^|\n)Ran (\d+) tests? in \d+(?:\.\d+)?s\n[ \t\n]*OK(?: \(skipped=(\d+)\))?$/.exec(tail);
  if (unittest) {
    const skipped = Number(unittest[2] ?? 0);
    return valid(Number(unittest[1]) - skipped, skipped);
  }
  const node = /(?:^|\n)[#ℹ] tests (\d+)\n[#ℹ] suites \d+\n[#ℹ] pass (\d+)\n[#ℹ] fail 0\n[#ℹ] cancelled 0\n[#ℹ] skipped (\d+)\n[#ℹ] todo 0(?:\n[#ℹ] duration_ms [\d.]+)?$/.exec(tail);
  if (node) return valid(Number(node[2]), Number(node[3]), Number(node[1]));
  const last = lines.at(-1) ?? "";
  const dbt = /^(?:\d\d:\d\d:\d\d +)?(?:Done\. +)?PASS=(\d+) +WARN=(\d+) +ERROR=0 +SKIP=(\d+)(?: +NO-OP=(\d+))? +TOTAL=(\d+)$/.exec(last);
  if (dbt) return valid(Number(dbt[1]), Number(dbt[3]), Number(dbt[5]) - Number(dbt[2]) - Number(dbt[4] ?? 0));
  if (/^dbt (?:build|test) succeeded: \d+ (?:success|pass|skip|skipped|warn|no-op)(?:, \d+ (?:success|pass|skip|skipped|warn|no-op))*$/.test(last)) {
    const kinds = last.split(": ")[1].split(", ").map(part => part.split(" ")[1].replace(/^skipped$/, "skip"));
    if (new Set(kinds).size !== kinds.length) return;
    const counts = countsOf(last);
    return valid(counts.passed ?? 0, counts.skipped ?? 0);
  }
  // Only ignore one isolated stderr warning, after checking the full output for failures and competing totals.
  const warning = !!stderr && last === stderr.trim() && output.trimEnd().endsWith("\n" + stderr.trim()) && DEPRECATION.test(last) && !OUTCOME.test(last);
  if (warning) lines.pop();
  // pytest, Vitest and Jest. Check the reported total when the runner gives one.
  const pytest = /^(?:=+ )?(\d+ (?:passed|skipped|warnings?)(?:, \d+ (?:passed|skipped|warnings?))*) in \d+(?:\.\d+)?s(?: \([\d:]+\))?(?: =+)?$/.exec(lines.at(-1) ?? "");
  while (/^(?:Start at +\d|Duration +\d|Time: +\d|Snapshots: +\d|Ran all test suites)/.test(lines.at(-1) ?? "")) lines.pop();
  const tests = lines.at(-1) ?? "";
  const vitest = /^Tests +(\d+ (?:passed|skipped)(?: *\| *\d+ (?:passed|skipped))?) +\((\d+)\)$/.exec(tests);
  const jest = /^Tests: +(\d+ (?:passed|skipped)(?:, \d+ (?:passed|skipped))?), (\d+) total$/.exec(tests);
  const summary = pytest ?? vitest ?? (warning ? undefined : jest);
  if (!summary || (summary[1].match(/ passed/g)?.length !== 1) || (summary[1].match(/ skipped/g)?.length ?? 0) > 1) return;
  const counts = countsOf(summary[1]);
  return valid(counts.passed ?? 0, counts.skipped ?? 0, summary[2] ? Number(summary[2]) : undefined);
}

/** Keep the stricter proof in the existing journal without changing ordinary CLI results. */
export function withProof(run: LocalRun, output: string, selection?: string, stderr?: string): LocalRun {
  const summary = selection && completePass(run) && passingSummary(output, stderr);
  return summary && selection ? { ...run, proof: { selection, ...summary } } : run;
}

export function provenRun(run: LocalRun, selection: string): LocalRun | undefined {
  const { proof, backgroundStartedAt, ...result } = run;
  if (!proof || proof.selection !== selection || !completePass(run) || !Number.isSafeInteger(proof.passed) || proof.passed <= 0 ||
      !Number.isSafeInteger(proof.skipped) || proof.skipped < 0) return;
  return { ...result, passed: proof.passed, skipped: proof.skipped };
}
