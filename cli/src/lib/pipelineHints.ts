import { clean } from "./deploy/model.js";
import { learn, type Tip } from "./pipelineAdvice.js";

type Hint = [RegExp, string, string, string, string, string];
// Fixed text only. Logs are untrusted evidence, never suggested commands or permission to retry.
const hints: Hint[] = [
  [/\b(?:FileNotFoundError|ENOENT|no such file or directory|working directory .*does not exist)\b/i, "input-location",
    "A task could not find a path.", "Check the actual checkout paths and working directory. When jobs exchange files, publish and download a named artifact.",
    "Verify the file at the start of the consuming job without printing its contents.", "repos/multi-repo-checkout"],
  [/\b(?:no agent found|no hosted parallelism|no available agents|agent pool .*not found|demands? .*not (?:met|satisfied))\b/i, "agent-capacity",
    "The service reports unavailable agent capacity or capabilities.", "Check the selected pool, capabilities, demands and available parallel jobs before adding more jobs.",
    "Separate queue time from execution time in the timeline and compare one job with the proposed parallel setup.", "process/phases"],
  [/\b(?:no test result files|no code coverage results|coverage report (?:not found|is missing)|no files were found to publish)\b/i, "missing-results",
    "No test or coverage report was found.", "Check the producer path and its publish task. Consider succeededOrFailed() to retain evidence after a test failure.",
    "Deliberately fail one test. Confirm the result is visible and the job stays failed.", "process/conditions"],
  [/\b(?:service connection|variable group|environment|resource)\b.{0,150}(?:not authorized|not been authorized|does not exist|not found|not permitted)/i, "resource-access",
    "The pipeline could not resolve or use a protected resource.", "Verify the name, project, pipeline identity and resource checks with the owner.",
    "Test just the intended pipeline's access without removing checks or granting access to every pipeline.", "process/approvals"],
  [/\b(?:job exceeded|job running .* exceeded|job .*timed out|maximum execution time|timeoutInMinutes)\b/i, "job-duration",
    "A job duration limit may have been reached.", "Use the timeline to locate the slow step. Compare splitting independent work with reusing setup in one job.",
    "Measure cold and warm run times, agent minutes and the applicable pool limit before increasing a timeout.", "process/phases"],
];

export function runTips(label: string, steps: { step: string; lines: string[] }[]): Tip[] {
  const tips: Tip[] = [];
  const seen = new Set<string>();
  for (const step of steps) {
    for (const [i, line] of step.lines.entries()) {
      if (!/##\[error\]|error\b|exception\b|failed\b|\bENOENT\b|no (?:hosted parallelism|agent found)/i.test(line)) continue;
      for (const [pattern, rule, evidence, suggestion, verify, page] of hints) {
        if (seen.has(rule) || !pattern.test(line.slice(0, 4000))) continue;
        seen.add(rule);
        tips.push({ rule, file: clean(`${label} · ${step.step} log`), line: i + 1,
          evidence, suggestion, verify, source: learn + page + "?view=azure-devops" });
        if (tips.length === 2) return tips;
      }
    }
  }
  return tips;
}
