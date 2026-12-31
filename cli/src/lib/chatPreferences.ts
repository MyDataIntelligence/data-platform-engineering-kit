import { DpekError } from "./errors.js";
import { repoRoot } from "./git.js";
import { repoRules } from "./guidelinesKeep.js";
import { loadTeam } from "./team.js";
import { activeRules, conflicts, explicit, label, matchesRule, type Preference, type Prefs } from "./prefs.js";
import { reviewFeedback } from "../../../plugins/opencode2/lib/preferences.mjs";

// A preview never calls observe(), even in automatic learning mode.
export function scanChat(input: string, prefs: Prefs, cwd: string) {
  let messages: unknown;
  try {
    messages = JSON.parse(input);
  } catch {
    throw new DpekError("expected a JSON list of user messages on stdin");
  }
  if (!Array.isArray(messages) || messages.some((m) => typeof m !== "string")) throw new DpekError("expected user messages");
  const rules = activeRules(prefs);
  const known: Preference[] = [...rules, ...prefs.rules.filter((r) => r.status === "rejected")];
  try {
    const root = repoRoot(cwd);
    for (const r of repoRules(root, loadTeam(root))) known.push(...explicit(r.text));
  } catch {
    // Personal preferences also work outside a repository.
  }
  const found: { item: Preference; source: string; count: number }[] = [];
  let existing = 0;
  for (const source of messages as string[]) {
    for (const item of reviewFeedback(source)) {
      if (known.some((r) => matchesRule(item, r))) {
        existing++;
        continue;
      }
      const old = found.find((r) => matchesRule(item, r.item));
      if (old) old.count++;
      else found.push({ item, source, count: 1 });
    }
  }
  const suggestions = found.map(({ item, source, count }) => {
    const prior = rules.find((r) => conflicts(item, r) || (item.scope && conflicts({ ...item, scope: undefined }, r)));
    const other = found.find((r) => conflicts(item, r.item));
    return {
      text: label(item, "nl"), scope: item.scope, source,
      reason: count > 1 ? `${count} keer genoemd` : item.field ? "Stijlkeuze" : "Correctie of vaste werkwijze",
      conflict: prior ? `Actief #${prior.id} · ${label(prior, "nl")}` : other ? `Ook genoemd · ${label(other.item, "nl")}` : undefined,
    };
  });
  return { suggestions, existing };
}
