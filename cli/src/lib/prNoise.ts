import { DpekError } from "./errors.js";
import { VAGUE_ACTIONS_EXIT } from "./prActions.js";
import { codeKindOf, parseSections } from "./templates.js";

/** Exit code of a refused description: the text holds process noise a reviewer does not need. Same code as a vague section: fix the text, or pass --as-is. */
export class NoisyTextError extends DpekError {
  readonly exitCode = VAGUE_ACTIONS_EXIT;
  constructor(
    message: string,
    readonly lines: string[],
  ) {
    super(message);
    this.name = "NoisyTextError";
  }
}

/** Counts of unit tests, test-runner names and the like: how the author checked, not what the reviewer must know. */
const TEST_COUNT = [
  /\b\d+\s+(?:\w+\s+){0,2}tests?\s+(?:passed|pass|passing|green|ran|run|succeeded|executed|geslaagd|groen)\b/i,
  /\b\d+\s+(?:\w+\s+){0,2}(?:unit|focused|automated|vitest|pytest|jest)\s+tests?\b/i,
  /\b\d+\s*\/\s*\d+\s+tests?\b/i,
  /\b\d+\s+(?:passed|geslaagd)\b.*\b\d*\s*(?:failed|skipped|mislukt)\b/i,
  /\b(?:all\s+)?unit[- ]?tests?\s+(?:passed|pass|green|geslaagd|groen)\b/i,
  /\b(?:vitest|pytest|jest|npm test|dotnet test|pester)\b.*\b(?:passed|green|geslaagd|groen)\b/i,
  // "272 passed, 5 skips" (not "run 123 passed": a run id is evidence)
  /(?<!\b(?:run|build|id|nr|#)\s{0,2})\b\d+\s+(?:passed|geslaagd)\b/i,
  /\b\d+\s+(?:\w+\s+){0,2}skips\b/i,
  /\bdpek\s+test\s+changed\b/i,
];

/** Lint, format and guideline checks, exit codes, file counts and refs: how the author worked, never what changes for a user. */
const TOOLING = [
  /\b(?:ruff|mypy|eslint|prettier|flake8|pylint|isort|typecheck|type-check)\b/i,
  /\blint(?:ing|er|s)?\b/i,
  /\bformat(?:ting)?[- ]?(?:check|schoon|clean|ok)\b/i,
  /\bdiff[- ]?check\b|\bgit diff --check\b/i,
  /\bguidelines?[- ]?(?:check|notities|notes)\b|\bdpek guidelines\b/i,
  /\bexit(?:[- ]?code)?\s*[=:]?\s*\d+\b/i,
  // the size of the change ("9 bestanden tegenover ...", "totale PR 16 bestanden"); a user action naming its files stays
  /\b\d+\s+(?:\w+\s+){0,2}(?:files?|bestand(?:en)?)\s+(?:changed|gewijzigd|touched|geraakt|tegenover|against|vs\b)/i,
  /\b(?:totale?|total|totaal|whole|hele)\s+(?:PR|pull request|diff)\b[^.\n]{0,20}\b\d+\s+(?:files?|bestand(?:en)?)\b/i,
  /\b(?:raakt|touches|changes|wijzigt)\s+\d+\s+(?:\w+\s+){0,2}(?:files?|bestand(?:en)?)\b/i,
  /\bfiles? changed\b|\bgewijzigde bestanden\b/i,
  /\b(?:false positives?|fout-?positieven?)\b/i,
];

/** Problems of the author's own machine or run: PATH, missing tools, hooks, isolation, runs that were started without an outcome. */
const ENVIRONMENT = [
  /\b(?:not|niet)\b[^.\n]{0,30}\b(?:on|in|op)\s+(?:the\s+|het\s+)?PATH\b/i,
  /\bPATH\b[^.\n]{0,30}\b(?:missing|not set|ontbreekt)\b/i,
  /\b(?:command not found|is not installed|was not installed|niet geinstalleerd|niet ge\u00efnstalleerd)\b/i,
  /\bcould(?: not|n't) (?:be )?run\b|\bkon niet (?:draaien|worden uitgevoerd)\b/i,
  /\bpre-?push\b[^.\n]{0,60}\b(?:run|hook|check)\b/i,
  /\b(?:git[- ])?environment (?:isolation )?(?:problems?|issues?)\b|\bisolation problems?\b|\bomgevingsproblem\w*/i,
  /\b(?:started|queued|triggered|gestart)\b[^.\n]{0,60}\b(?:result|outcome|uitkomst|resultaat)\b[^.\n]{0,30}\b(?:unknown|not (?:yet )?known|pending|onbekend)\b/i,
  /\b(?:coordinator|hand-?over|sub-?agents?|agent team|coordination)\b/i,
];

const NOISE = [...TEST_COUNT, ...ENVIRONMENT, ...TOOLING];

/** One line of the author's text that a reviewer does not need (counts, tools, environment, coordination). */
/** A remote-tracking ref in prose ("9 files against origin/staging"); a branch or pipeline name in `code` is fine. */
const REF = /\borigin\/[\w./-]+/;

export const isNoisyLine = (line: string): boolean => NOISE.some((re) => re.test(line)) || REF.test(line.replace(/`[^`\n]*`/g, ""));

const stripComments = (s: string) => s.replace(/<!--[\s\S]*?-->/g, "");

/** Marks the Changes list dpek wrote from the commits (pr create without one): dpek's own text, not the author's. */
export const FROM_COMMITS_MARK = "<!-- dpek: from the commits -->";
/** The line `dpek port` adds below the author's text: said by the command, never the summary of the pull request. */
export const NOT_PORTED = "Not ported (outside the path mapping):";
const OWN = "\u0000dpek-own\u0000";

/** The offending lines of a text written by the author (the CLI's own sections, such as the commit list, are not checked). */
export function noisyLines(text: string): string[] {
  const parts = parseSections(text); // aihub's markers are Data Platform Engineering Kit's own from here (parseSections)
  const bodies = [parts.preamble, ...parts.sections.filter((s) => !codeKindOf(s.heading)).map((s) => s.body)];
  const out: string[] = [];
  for (const b of bodies) {
    // the list lines right below the mark are dpek's own; a line the author wrote after them is checked
    let own = false;
    for (const raw of stripComments(b.split(FROM_COMMITS_MARK).join(OWN)).split("\n")) {
      const l = raw.trim();
      if (l.startsWith(OWN)) {
        own = true;
        continue;
      }
      if (own && l.startsWith("- ")) continue;
      own = false;
      if (l && isNoisyLine(l)) out.push(l);
    }
  }
  return out;
}

/** What a double-quoted PowerShell string makes of a backtick and a letter ("`az`" -> BEL + "z`"): put back as written. */
const PS_ESCAPE: Record<string, string> = { "\x00": "`0", "\x07": "`a", "\x08": "`b", "\x0b": "`v", "\x0c": "`f", "\x1b": "`e" };

/** Inline code left open on a line (an odd number of single backticks outside a code block), or `"...`" (PowerShell's own quote escape). */
function looseBacktickLine(text: string): string | undefined {
  let fence = false;
  for (const raw of text.split("\n")) {
    const l = raw.trim();
    if (/^(```|~~~)/.test(l)) {
      fence = !fence;
      continue;
    }
    if (fence || !l.includes("`")) continue;
    const singles = (l.replace(/`{2,}/g, "").match(/`/g) ?? []).length;
    if (singles % 2 || /`"[^`\n]*`"/.test(l)) return l;
  }
  return undefined;
}

/**
 * "`dpek pr create`" in a double-quoted PowerShell string arrives as "dpek pr create`": `d is no escape, so only the
 * backtick is lost (aihub's "`a" became a bell character, which PS_ESCAPE put back; the new name needs its own repair).
 * A backtick that closes code which starts with the tool's own name, while no code is open, gets its opening one back.
 * Only on a line outside a code block, and only when the line's code formatting is whole after it.
 */
export function restoreOwnBackticks(text: string): string {
  let fence = false;
  return text
    .split("\n")
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) {
        fence = !fence;
        return line;
      }
      if (fence || !line.includes("`") || !/\bdpek\b/.test(line) || line.includes("``")) return line;
      const singles = (l: string) => (l.match(/`/g) ?? []).length;
      let out = "";
      let since = ""; // the text after the last backtick
      let open = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch !== "`") {
          since += ch;
          continue;
        }
        // a closing backtick: right after the code, and followed by the end, a blank or punctuation
        const closes = /[^\s([{"']$/.test(since) && /^($|[\s.,;:!?)\]}"'])/.test(line.slice(i + 1));
        const own = !open && closes ? /(^|[\s("'[{])(dpek(?: [^`]*)?)$/.exec(since) : null;
        if (own) out += `${since.slice(0, since.length - own[2].length)}\`${own[2]}\``;
        else {
          out += `${since}\``;
          open = !open;
        }
        since = "";
      }
      out += since;
      return out !== line && singles(out) % 2 === 0 ? out : line;
    })
    .join("\n");
}

/**
 * Text of a PR that went through a double-quoted PowerShell string: `a, `b, `f, `v, `0 and `e became control characters (put
 * back here, so "`flake8`" is checked as written); "`dpek ...`" lost its opening backtick (put back, restoreOwnBackticks);
 * `n, `t, `" and `$, and any other letter that is no escape ("`git ...`"), lost their backtick and leave inline code open
 * (refused: nothing is sent). Text from a file (--body-file, --append-file, --replace-file) gets the same check.
 */
export function shellSafeText(text: string, verb: "created" | "updated", asIs = false): string {
  const escapes = text.replace(/[\x00\x07\x08\x0b\x0c\x1b]/g, (c) => PS_ESCAPE[c]);
  const fixed = asIs ? escapes : restoreOwnBackticks(escapes);
  const fix = "put the text in a file and pass --body-file, --append-file or --replace-file (or a single-quoted string); nothing was sent";
  if (/[\x01-\x06\x0e-\x1a\x1c-\x1f]/.test(fixed)) throw new DpekError(`PR not ${verb}: the text holds control characters (a shell changed it): ${fix}`);
  const loose = asIs ? undefined : looseBacktickLine(fixed);
  if (loose) throw new DpekError(`PR not ${verb}: code formatting is cut off in "${loose.length > 70 ? loose.slice(0, 67) + "..." : loose}" (PowerShell removes a backtick before n, t, " and $ in double quotes, and before a letter that is no escape, such as g or p): ${fix}. Only when the text is right as it is: --as-is`);
  return fixed;
}

/** Evidence is already a file. Do not repair shell escapes in observed output or suggest an unsupported --as-is retry. */
export function checkEvidenceText(text: string, verb: "created" | "updated"): string {
  const value = text.replace(/\r\n?/g, "\n");
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value))
    throw new DpekError(`PR not ${verb}. Remove control characters from --evidence-file.`);
  if (looseBacktickLine(value))
    throw new DpekError(`PR not ${verb}. Close the code formatting in --evidence-file.`);
  const bad = noisyLines(value);
  if (bad.length) throw new NoisyTextError(
    `PR not ${verb}. Use only the observed inputs and outputs in --evidence-file. Remove ${bad.length} line(s) of process noise such as test counts or tool logs.`,
    bad,
  );
  return value;
}

/** Throws a NoisyTextError (short) when the text holds unit-test counts, environment problems or internal coordination. */
export function checkNoise(text: string, verb: "created" | "updated"): void {
  const bad = noisyLines(text);
  if (!bad.length) return;
  const shown = bad.slice(0, 3).map((l) => `"${l.length > 70 ? l.slice(0, 67) + "..." : l}"`);
  throw new NoisyTextError(
    `PR not ${verb}: ${bad.length} line(s) are process noise: ${shown.join("; ")}. A reviewer needs what changes and why, and the functional tests that were really done with their result (or "not run yet"); leave out unit-test, lint and format counts (Ruff, guidelines), numbers of files, exit codes, pre-push or environment problems, tools that could not run, runs without an outcome and internal coordination; a detail a reviewer needs goes in a closed PR comment (dpek pr comment --closed). Only when the user says so: --as-is`,
    bad,
  );
}
