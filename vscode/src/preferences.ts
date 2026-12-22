/** The public profile returned by dpek bar / prefs profile. The CLI owns the decisions and storage. */
export interface Preference {
  id: number;
  text: string;
  nl?: string;
  scope?: string;
  scopeLabel?: string;
  chats: number;
  source?: string;
  replaces?: number;
  needed?: number;
}
export interface Preferences {
  mode: "ask" | "auto" | "off";
  after: number;
  active: Preference[];
  proposed: Preference[];
  observed?: Preference[];
  seen: number;
}

export interface Choice {
  label: string;
  description?: string;
  detail?: string;
  next?: Choice[];
  prompt?: string;
}

export function preferenceMenu(p: Preferences): { title: string; items: Choice[] } {
  const mode = p.mode === "ask" ? "Eerst vragen" : p.mode === "off" ? "Leren uit" : `Automatisch na ${p.after} gesprekken`;
  const items: Choice[] = [];
  const option = (label: string, action: string, detail?: string): Choice => ({ label, detail, prompt: "/voorkeuren " + action });
  for (const [ask, rows] of [[true, p.proposed], [false, p.observed ?? []], [false, p.active]] as const) {
    for (const r of rows) {
      if (!Number.isSafeInteger(r.id) || r.id <= 0) continue;
      const previous = p.active.find((a) => a.id === r.replaces);
      const reason = ask ? "Voortaan zo?" : r.needed ? "Nog niet actief" : r.source === "auto" ? "Automatisch" : "Bevestigd";
      items.push({
        label: (ask ? "$(question) " : r.needed ? "$(history) " : "$(check) ") + (r.nl || r.text),
        description: `${r.scopeLabel || r.scope || "Algemeen"} · #${r.id}`,
        detail: [reason, r.needed ? `${r.chats}/${r.needed} gesprekken` : r.chats ? `${r.chats} ${r.chats === 1 ? "gesprek" : "gesprekken"}` : "", previous ? `${previous.scope === r.scope ? "vervangt" : "uitzondering op"} #${previous.id} · ${previous.nl || previous.text}` : ""].filter(Boolean).join(" · "),
        next: ask ? [
          option("$(check) Ja, persoonlijk", `accept ${r.id}`, r.scope ? `Alleen voor ${r.scopeLabel?.startsWith("/") ? r.scopeLabel : "dpek " + r.scope}` : "Als standaard op deze computer"),
          option("$(history) Alleen deze keer", `once ${r.id}`, "Vergeet het voorstel en de eerdere waarnemingen"),
          option("$(circle-slash) Niet meer voorstellen", `reject ${r.id}`),
        ] : r.needed ? [
          option("$(check) Nu onthouden", `accept ${r.id}`),
          option("$(circle-slash) Niet meer voorstellen", `reject ${r.id}`),
        ] : [option("$(edit) Wijzig", `edit ${r.id}`), option("$(trash) Vergeet", `remove ${r.id}`)],
      });
    }
  }
  items.push(option("$(add) Voorkeur toevoegen", "add", "Algemeen of voor één commando"));
  items.push({
    label: "$(settings-gear) " + mode, description: "Leermodus wijzigen",
    next: [option("Eerst vragen", "mode ask"), option("Automatisch na 2 gesprekken", "mode auto", "Alleen herkende stijlkeuzes. Richtlijnen en conflicten vereisen bevestiging."), option("Leren uit", "mode off", "Actieve voorkeuren blijven gelden.")],
  });
  return { title: `Voorkeuren · ${p.proposed.length} open · ${p.active.length} actief${p.seen ? " · " + p.seen + " gezien" : ""}`, items };
}
