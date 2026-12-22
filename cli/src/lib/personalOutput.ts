// Only use structured facts the command owns. Logs, templates, files and JSON keep their original representation.
import { AsyncLocalStorage } from "node:async_hooks";
import type { Ctx } from "./context.js";
import { effectiveRules, readPrefs } from "./prefs.js";
import { loadTeamNear } from "./team.js";

// Only captions owned by the CLI. Dynamic column names (for example the names of two variable groups)
// and all cell values keep their original spelling.
const NL = new Map(Object.entries({
  Title: "Titel", Author: "Auteur", Votes: "Stemmen", Failed: "Mislukt", Time: "Tijd", Reason: "Reden",
  name: "naam", title: "titel", author: "auteur", state: "status", region: "regio", "team.yaml env": "team.yaml omgeving",
  started: "gestart", duration: "duur", failure: "fout", "first error": "eerste fout", "first error line": "eerste foutregel",
  kind: "soort", path: "pad", location: "locatie", modified: "gewijzigd", date: "datum", description: "beschrijving",
  source: "bron", target: "doel", order: "volgorde", when: "wanneer", version: "versie", "display name": "weergavenaam",
  role: "rol", published: "gepubliceerd", vote: "stem", variable: "variabele", default: "standaard", files: "bestanden",
}));

// The DevOps and Fabric table helpers serve many commands. Bind only the human-readable formatter to
// this command, so nested JSON calls and concurrent commands cannot inherit somebody else's choices.
type Presentation = ReturnType<typeof presentation>;
const current = new AsyncLocalStorage<(() => Presentation) | undefined>();

export function withPresentation<T>(ctx: Ctx, name: string, args: string[], run: () => T): T {
  const plain = ctx.poll || args.some((a) => ["--json", "--format", "--out", "--dry-run"].includes(a));
  let cached: Presentation | undefined;
  return current.run(plain ? undefined : () => cached ??= presentation(ctx, name), run);
}

export function personalTable(rows: string[][], fallback: string, fixedColumns?: number): string {
  if (rows.length < 2) return fallback;
  const style = current.getStore()?.();
  return style?.format ? style.table(rows[0], rows.slice(1), fallback, fixedColumns) : fallback;
}

export function presentation(ctx: Ctx, command: string) {
  const rules = ctx.poll ? [] : effectiveRules(readPrefs(ctx.env), command);
  const format = rules.find((r) => r.field === "format")?.value ??
    (rules.some((r) => r.avoid === "format:bullets" || r.avoid === "format:table") ? "prose" : undefined);
  const choice = rules.find((r) => r.field === "language")?.value;
  const language = choice && (String(loadTeamNear(ctx.cwd).language || choice).toLowerCase().startsWith("nl") ? "nl" : "en");
  const table = (labels: string[], rows: string[][], fallback: string, fixedColumns = labels.length): string => {
    if (!format || !rows.length) return fallback;
    const heads = language === "nl" ? labels.map((s, i) => i < fixedColumns ? NL.get(s) ?? s : s) : labels;
    if (format === "table") {
      const row = (cells: string[]) => "| " + cells.map((s) => String(s).replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ")).join(" | ") + " |";
      return [row(heads), row(heads.map(() => "---")), ...rows.map(row)].join("\n");
    }
    const items = rows.map((r) => r.map((v, i) => heads.length === 2 || !heads[i] ? v : `${heads[i]}: ${v}`).filter(Boolean).join(heads.length === 2 ? ": " : " · "));
    return items.map((s, i) => format === "bullets" ? "- " + s : format === "numbered" ? `${i + 1}. ${s}` : s).join("\n");
  };
  const summary = (lines: string[], lang = language) => {
    const plain = lines.join("\n");
    if (format === "bullets" || format === "numbered") return lines.map((s, i) => (format === "bullets" ? "- " : `${i + 1}. `) + s).join("\n");
    if (format !== "table") return plain;
    const rows = lines.map((s) => {
      const split = s.indexOf(": ");
      return split < 0 ? ["", s] : [s.slice(0, split), s.slice(split + 2)];
    });
    return table(lang === "nl" ? ["Onderdeel", "Details"] : ["Topic", "Details"], rows, plain);
  };
  return { language, format, table, summary };
}
