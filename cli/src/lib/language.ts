import { loadTeam, type TeamConfig } from "./team.js";
import { repoRoot } from "./git.js";

const loadTeamAt = (cwd: string): TeamConfig => loadTeam(repoRoot(cwd));

const NL = /\b(beschrijving|wijzigingen|testen|getest|resultaat|acceptatiecriteria|criteria|waarom|wat|hoe|bewijs|toelichting|gebruiker|context|risico'?s|niet van toepassing|uitgevoerd|functionele)\b/gi;
const EN = /\b(description|changes|tests|testing|tested|result|acceptance|why|what|how|evidence|notes|user|risks|summary|functional)\b/gi;

/** The language of a template or description, from its headings: "nl", "en", or undefined when it does not say. */
export function guessLanguage(text: string | undefined): "nl" | "en" | undefined {
  const heads = String(text ?? "")
    .split(/\r?\n/)
    .filter((l) => /^#{1,6}\s/.test(l))
    .join("\n");
  const nl = (heads.match(NL) ?? []).length;
  const en = (heads.match(EN) ?? []).length;
  return nl > en ? "nl" : en > nl ? "en" : undefined;
}

/**
 * The language of pull request text that dpek writes (filled template fields such as the release metadata, its own lines,
 * the "Fixed errors" section): English, whatever the team's language (the user: "de pull request altijd Engels"); a team
 * that wants another sets team.yaml `pullRequest.language`.
 */
export function prLanguage(team: TeamConfig): string {
  const set = (team as { pullRequest?: { language?: string } }).pullRequest?.language;
  return set ? String(set) : "en";
}

/** team.yaml `language`; without it the language of the team's template (a Dutch template gets Dutch table headings). */
export function teamLanguage(team: TeamConfig, ...texts: (string | undefined)[]): string | undefined {
  const set = (team as { language?: string }).language;
  if (set) return String(set);
  for (const t of texts) {
    const g = guessLanguage(t);
    if (g) return g;
  }
  return undefined;
}

/**
 * The agent's first line in the team's language (the agent does not read team.yaml): printed by `dpek status` and
 * `dpek story context`, which it runs anyway. English needs no hint.
 */
export function approachHint(cwd: string): string | undefined {
  try {
    return approachFor(cwd);
  } catch {
    return undefined;
  }
}

function approachFor(cwd: string): string | undefined {
  const lang = String(teamLanguage(loadTeamAt(cwd)) ?? "").toLowerCase();
  if (!lang.startsWith("nl")) return undefined;
  return "first line (team language nl), with the real reason, then go on: e.g. `Aanpak: 3 subagents (orders, service, fabric) - elk 8+ bestanden` or, when doing it yourself is faster, `Aanpak: zelf - 1 bestand, uitleggen duurt langer`; changed: `Aanpak gewijzigd: alleen -> 1 subagent (PR-tekst) - de Fabric-run duurt 6 min`";
}

/**
 * The language of the lines a command prints for the user in this folder: the team's (team.yaml `language`), English
 * when it says nothing or the folder is no repository (a worktree set folder, a folder without git).
 */
export function outputLanguage(cwd: string): "nl" | "en" {
  try {
    return String(teamLanguage(loadTeamAt(cwd)) ?? "en").toLowerCase().startsWith("nl") ? "nl" : "en";
  } catch {
    return "en";
  }
}
