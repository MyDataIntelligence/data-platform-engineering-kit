/**
 * What makes two error lines "the same error": the line without what changes per run (times, ids, paths, counts). Pure and
 * small on purpose: the fix memory (knownFixes.ts) and the work error log (workErrors.ts) both read it on a failure path.
 */

/** Generic lines that only say a step ended badly; the line before them names the cause. */
export const GENERIC_ERROR = /exited with code|Process completed with exit code|exit code \d+ returned|The process '.*' failed|Error: The operation was canceled/i;

export interface KnownFix {
  /** The error line as it was remembered. */
  error: string;
  fix: string;
  added?: string;
}

/** A line in lower case without times, GUIDs, hashes and paths: what both normalisations below start from. */
const withoutRunParts = (s: string): string =>
  s
    .toLowerCase()
    .replace(/\d{4}-\d{2}-\d{2}[t ]\d{2}:\d{2}:\d{2}(\.\d+)?z?/g, " ")
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, " ")
    .replace(/\b[0-9a-f]{7,40}\b/g, " ")
    .replace(/(?:[a-z]:)?[\\/][^\s:'"]+/g, " ");

/** Every number that is not kept becomes "#", then only words, numbers and "#" stay. */
const finish = (t: string, kept: (at: number) => boolean): string =>
  t
    .replace(/\d+/g, (d: string, at: number) => (kept(at) ? d : "#"))
    .replace(/[^a-z0-9#_ ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** What an error line looks like without what changes per run: numbers, ids, paths, quotes. */
export const normalizeError = (s: string): string => finish(withoutRunParts(s), () => false);

// An error code as tools print it, in capitals with its number, right before ":" (TF401019:, AADSTS50020:, ORA-00942:,
// MSB3073:) or after an error or code word (npm's "code E404", "error CS0246"). Found in the line as written: elsewhere
// such a word is a name with a number of its run or agent in it (agent BUILD-AGENT-07, RUN-4711), and in lower case a
// name with a day in it (orders2024).
const CODE = /\b[A-Z]{1,12}-?\d{2,}[A-Z]?\b/g;
const CODE_SAID = /\b(?:error|code|errno)\s*[:=]?\s*['"(\[]?\s*$/i;
const CODE_LOWER = /\b[a-z]{1,12}-?\d{2,}[a-z]?\b/dg;
const codesIn = (s: string): Set<string> =>
  new Set(
    Array.from(s.matchAll(CODE))
      .filter((m) => s[(m.index ?? 0) + m[0].length] === ":" || CODE_SAID.test(s.slice(Math.max(0, (m.index ?? 0) - 24), m.index)))
      .map((m) => m[0].toLowerCase()),
  );
// after the number: not a longer number or word, not a time of day or a file:line ("ERROR 10:00:00"), and not a word
// that says how many or how long ("3 rows", "12 s")
const HOW_MANY = String.raw`(?![\da-z]|[.:]\d)(?!\s*(?:%|(?:of|out of|rows?|records?|results?|items?|tests?|files?|errors?|warnings?|failures?|failed|passed|skipped|lines?|bytes?|[kmg]i?b|times?|attempts?|retr(?:y|ies)|seconds?|secs?|s|ms|minutes?|mins?|m|hours?|hrs?|h|days?)\b))`;
// a number after one of these words names the outcome: an HTTP status, an exit code, an error number (sqlstate 42p01)
const SAID = new RegExp(
  String.raw`\b(?:https?(?:\s+(?:error|status))?|status(?:\s+code)?|statuscode|response(?:\s+(?:code|status))?|responded(?:\s+with)?|answered(?:\s+with)?|returned(?:\s+(?:an?\s+)?error)?|non-zero\s+exit\s+status|exit(?:ed)?(?:\s+with)?\s+(?:code|status)|exitcode|return\s*code|returncode|rc|error\s*code|errorcode|code|errno|winerror|errorlevel|sqlstate|msg|curl(?:\s+error)?|signal)\s*[:=-]?\s*['"(\[]?\s*(0x[0-9a-f]+|\d+(?:[a-z]+\d+)*)${HOW_MANY}`,
  "dg",
);
// "error 2" (make), "error: 403"; never "ERROR=1" (dbt's count of errors) nor "error: 1 test(s) failed"
const SAID_ERROR = new RegExp(String.raw`\berror\s*:?\s*['"(\[]?\s*(\d+)${HOW_MANY}`, "dg");
// an HTTP status before its reason: "404 Client Error: Not Found", "(403) Forbidden", "401 (Unauthorized)"
const BEFORE_REASON =
  /(?<![\d.])\b([1-5]\d\d)\)?\]?\s*[:-]?\s*[(\[]?\s*(?:ok|created|accepted|no content|moved permanently|not modified|bad request|unauthori[sz]ed|payment required|forbidden|not found|method not allowed|not acceptable|request time-?out|conflict|gone|precondition failed|payload too large|request entity too large|unsupported media type|unprocessable entity|too many requests|internal server error|not implemented|bad gateway|service unavailable|gateway time-?out|client error|server error)\b/dg;
// the operands of a comparison: both numbers anywhere (Robot prints "200 != 404"), one of them in a line that asserts
const COMPARED = /(?<![\w.])(-?\d+(?:\.\d+)?)\s*(?:==|!=|<=|>=|<|>)\s*(-?\d+(?:\.\d+)?)(?!\w|\.\d)/dg;
const LEFT_OPERAND = /(?<![\w.])(-?\d+(?:\.\d+)?)\s*(?:==|!=|<=|>=|<|>)/dg;
const RIGHT_OPERAND = /(?:==|!=|<=|>=|<|>)\s*(-?\d+(?:\.\d+)?)(?!\w|\.\d)/dg;

/** Where the numbers that tell one error from another are in the cleaned line `t`: [start, end) of each. */
function keptSpans(t: string, codes: Set<string>): [number, number][] {
  const spans: [number, number][] = [];
  const take = (re: RegExp, keep: (m: RegExpMatchArray) => boolean = () => true) => {
    for (const m of t.matchAll(re)) {
      if (!keep(m) || !m.indices) continue;
      for (const at of m.indices.slice(m.length > 1 ? 1 : 0)) if (at) spans.push(at);
    }
  };
  take(CODE_LOWER, (m) => codes.has(m[0]));
  take(SAID);
  take(SAID_ERROR);
  take(BEFORE_REASON);
  take(COMPARED);
  if (/\bassert/.test(t)) {
    take(LEFT_OPERAND);
    take(RIGHT_OPERAND);
  }
  return spans;
}

/**
 * What an error line looks like as its id is made from: normalizeError, but the numbers that tell one error from another
 * stay (an HTTP status, an error code, an exit code, the operands of an assertion). Times, durations, run and build ids,
 * GUIDs, paths, the line numbers of a stack and counts that only say how many still go. A line without such a number
 * gives the same text as normalizeError, so its id did not change when the numbers started to count.
 */
export function errorSignature(s: string): string {
  const t = withoutRunParts(s);
  const spans = keptSpans(t, codesIn(s));
  return finish(t, (at) => spans.some(([a, b]) => at >= a && at < b));
}

export interface Match {
  fix: KnownFix;
  score: number;
}

/**
 * An entry matches when its normalised error line is inside the text, or at least 80% of its words are. `normalize`: the
 * work error log passes errorSignature (matchWorkErrors), so a 403 is never a 401's line with every word in it.
 */
export function matchFixes(fixes: KnownFix[], text: string, normalize: (s: string) => string = normalizeError): Match[] {
  const hay = normalize(text);
  const words = new Set(hay.split(" "));
  const out: Match[] = [];
  for (const f of fixes) {
    const sig = normalize(f.error);
    if (!sig) continue;
    // whole words: "error 1" is not inside "error 12"
    if (` ${hay} `.includes(` ${sig} `)) {
      out.push({ fix: f, score: 1 });
      continue;
    }
    // a number that was kept counts whatever its length: exit status 1 is not every word of exit status 2
    const w = sig.split(" ").filter((x) => x.length > 1 || /\d/.test(x));
    if (w.length < 3) continue;
    const share = w.filter((x) => words.has(x)).length / w.length;
    if (share >= 0.8) out.push({ fix: f, score: Math.round(share * 100) / 100 });
  }
  return out.sort((a, b) => b.score - a.score);
}
