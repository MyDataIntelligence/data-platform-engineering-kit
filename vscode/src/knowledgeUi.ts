import * as vscode from "vscode";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readJson, type Runner } from "./cli";

export type Entry = {
  title: string; detail: string; source: string;
  errorId?: string; resolution?: "open" | "note" | "private" | "local" | "team";
  notes?: number; count?: number; errorSource?: string;
};

const validId = (id?: string): id is string => !!id && /^[a-f0-9]{10}$/.test(id);
const noteFooter = /^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d) · .+\.md$/;
export function knowledgeChoice(row: Entry) {
  if (row.source === "private" && validId(row.errorId)) {
    const time = noteFooter.exec(row.detail.split("\n\n").at(-1) ?? "");
    const date = time && `${time[1]} ${time[2]}:${time[3]}:${time[4]} UTC`;
    const change = /^Fix:[ \t]+(.+)$/m.exec(row.detail)?.[1];
    return {
      label: `$(lock) ${row.title.replace(/^[a-f0-9]{10} · /, "").slice(0, 160)}`,
      detail: [`Fout ${row.errorId}`, date, change?.slice(0, 100)].filter(Boolean).join(" · "),
      entry: row,
    };
  }
  if (!row.resolution || !validId(row.errorId)) return { label: row.title.slice(0, 160), description: row.source, entry: row };
  const icon = { open: "circle-outline", note: "note", private: "lock", local: "lightbulb", team: "organization" }[row.resolution];
  return {
    label: `$(${icon}) ${row.title.slice(0, 160)}`,
    detail: [row.count + "x", row.errorSource, "Fout " + row.errorId].filter(Boolean).join(" · "),
    entry: row,
  };
}

/** A local solution is never a prompt or a PR edit. Keep the text out of process arguments. */
async function rememberSolution(run: Runner, cwd: string, id: string, active: () => boolean) {
  const values: Record<string, string> = {};
  const fields = [["cause", "Wat was de oorzaak?"], ["fix", "Wat heb je aangepast?"], ["proof", "Welke hertest slaagde en met welk resultaat?"]];
  for (const [i, [key, prompt]] of fields.entries()) {
    const value = await vscode.window.showInputBox({
      title: `Privéoplossing · ${id} · ${i + 1}/3`, prompt, ignoreFocusOut: true,
      validateInput: v => v.trim() && !/[\r\n]/.test(v) && v.length <= 3000 ? undefined : "Gebruik één regel van maximaal 3000 tekens.",
    });
    if (!value?.trim() || !active()) return;
    values[key] = value.trim();
  }
  const dir = await mkdtemp(join(tmpdir(), "dpek-solution-"));
  try {
    const file = join(dir, "solution.json");
    await writeFile(file, JSON.stringify(values), { mode: 0o600, flag: "wx" });
    await readJson(run, ["insights", "remember", "--error", id, "--solution-file", file], cwd);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  void vscode.window.showInformationMessage(`Privéoplossing gekoppeld aan fout ${id}.`);
  const refreshed = await readJson<{ entries: Entry[] }>(run, ["insights", "recall", "--kind", "error", "--query=" + id], cwd);
  return refreshed.entries.find(r => r.errorId === id && r.resolution);
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The CLI owns every link. A log or note is untrusted text, never a URL, a command or a source of actions. */
function render(entry: Entry, nonce: string): string {
  const linked = validId(entry.errorId);
  const buttons = [];
  if (linked && entry.resolution) {
    if (entry.notes) buttons.push('<button data-action="related">Gekoppelde privénotities bekijken</button>');
    buttons.push('<button data-action="save">Privéoplossing vastleggen</button>');
  } else if (linked && entry.source === "private") buttons.push('<button data-action="related">Bijbehorende fout bekijken</button>');
  const note = entry.source === "private";
  const parts = entry.title.split(" · ");
  const status = entry.resolution && parts.length > 1 ? parts.shift() : note ? "Privénotitie" : undefined;
  if (note && parts.length > 1 && validId(parts[0])) parts.shift();
  const heading = parts.join(" · ");
  const blocks = entry.detail.split("\n\n");
  const last = blocks.at(-1) ?? "";
  let extra = "";
  if (entry.resolution && linked && entry.notes && last.endsWith(`dpek insights recall ${entry.errorId} --kind private`)) {
    extra = `<details><summary>Via de CLI · ${entry.notes} ${entry.notes === 1 ? "privénotitie" : "privénotities"}</summary><p>${esc(blocks.pop()!)}</p></details>`;
  } else if (note && blocks.length > 1 && noteFooter.test(last)) {
    extra = `<details><summary>Bestand op deze pc</summary><p>${esc(blocks.pop()!)}</p></details>`;
  }
  const paragraphs = blocks.map((p, index) => {
    const raw = p.split("\n");
    if (note && linked && !index && raw.length === 2 && raw[1] === heading) raw.pop();
    if (note && raw[0] === heading) raw.shift();
    const lines = raw.map(line => esc(line).replace(/^(Oorzaak|Oplossing|Testbewijs|Wanneer) · /, "<strong>$1</strong> · "));
    if (!lines.length) return "";
    return `<p>${lines.join("<br>")}</p>`;
  }).join("");
  return `<!doctype html><html lang="nl"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<style nonce="${nonce}">
body { max-width: 760px; padding: 1.6em 1.4em; margin: auto; line-height: 1.55; overflow-wrap: anywhere; }
header,summary { color: var(--vscode-descriptionForeground); }
header { display: flex; flex-wrap: wrap; align-items: center; gap: .6em; }
details { margin: .55em 0; }
h1 { margin: .55em 0; font-size: 1.45em; line-height: 1.3; }
span { background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); padding: .2em .6em; border-radius: 4px; }
p { white-space: pre-wrap; margin: .6em 0; }
p + p { padding-top: .75em; border-top: 1px solid var(--vscode-panel-border); }
nav,section { display: flex; gap: .6em; flex-wrap: wrap; margin: 1.1em 0; }
button,summary { cursor: pointer; }
button { font: inherit; background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); border: 1px solid var(--vscode-button-border,transparent); border-radius: 3px; padding: .35em .8em; }
button:hover { background: var(--vscode-button-secondaryHoverBackground); }
nav button:first-child { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
nav button:first-child:hover { background: var(--vscode-button-hoverBackground); }
:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 3px; }
</style></head><body>
<header>Mijn kennis · lokaal op deze pc ${status ? `<span>${esc(status)}</span>` : ""}</header>
<h1>${esc(heading)}</h1>
<main>${paragraphs}</main><nav>${buttons.join("")}</nav>
${extra}
<details><summary>Gecontroleerde samenvatting voor de chat</summary>
<section><button data-action="team">Teamrichtlijn voorbereiden</button><button data-action="wiki">Wiki-voorstel voorbereiden</button></section>
</details>
<script nonce="${nonce}">const vs=acquireVsCodeApi();document.querySelectorAll('button').forEach(button=>button.onclick=()=>vs.postMessage({action:button.dataset.action,view:"${nonce}"}));</script>
</body></html>`;
}

async function relatedEntry(run: Runner, cwd: string, id: string, kind: "private" | "error"): Promise<Entry | undefined> {
  let page = 1;
  for (;;) {
    const result = await readJson<{ entries: Entry[]; total: number }>(run, ["insights", "recall", "--kind", kind, "--query=" + id, "--page", String(page)], cwd);
    const matches = result.entries.filter(r => r.errorId === id && (kind === "private" ? r.source === "private" : !!r.resolution));
    const more = page * 50 < result.total;
    if (page === 1 && !more) {
      if (!matches.length) {
        void vscode.window.showInformationMessage("Geen gekoppelde registratie meer gevonden.");
        return;
      }
      if (matches.length === 1) return matches[0];
    }
    const choices: { label:string; entry?:Entry; step?:number }[] = matches.map(knowledgeChoice);
    if (page > 1) choices.push({ label: "$(arrow-left) Vorige pagina", step: -1 });
    if (more) choices.push({ label: "$(arrow-right) Volgende pagina", step: 1 });
    const target = await vscode.window.showQuickPick(choices, { title: "Gekoppeld aan fout " + id });
    if (!target?.step) return target?.entry;
    page += target.step;
  }
}

/** One read-only tab with local buttons. No file to save, background process, watcher or timer. */
export class KnowledgeViewer {
  private panel?: vscode.WebviewPanel;
  dispose() { this.panel?.dispose(); }

  open(initial: Entry, run: Runner, cwd: string, bar: { sendText(text: string): Promise<void> }) {
    this.dispose();
    const panel = vscode.window.createWebviewPanel("dpek.knowledge", "Mijn kennis", vscode.ViewColumn.Active,
      { enableScripts: true, localResourceRoots: [], enableCommandUris: false });
    this.panel = panel;
    panel.onDidDispose(() => { if (this.panel === panel) this.panel = undefined; });
    let row = initial, view = "", busy = false;
    const active = () => this.panel === panel;
    const display = (entry: Entry) => {
      if (!active()) return;
      row = entry;
      view = randomBytes(18).toString("hex");
      panel.title = validId(entry.errorId) ? "Mijn kennis · " + entry.errorId : "Mijn kennis";
      panel.webview.html = render(entry, view);
    };
    panel.webview.onDidReceiveMessage(async (message: { action?: string; view?: string } | null) => {
      if (busy || !active() || message?.view !== view) return;
      busy = true;
      try {
        const { action } = message;
        const id = row.errorId;
        if (action === "save" && row.resolution && validId(id)) {
          const updated = await rememberSolution(run, cwd, id, active);
          if (updated) display(updated);
        } else if (action === "related" && validId(id) && (row.resolution ? row.notes : row.source === "private")) {
          const target = await relatedEntry(run, cwd, id, row.resolution ? "private" : "error");
          if (target) display(target);
        } else if (action === "team" || action === "wiki") {
          const text = await vscode.window.showInputBox({ title: "Schrijf de gecontroleerde samenvatting voor de chat", prompt: "Alleen deze tekst gaat naar de chat. Laat privégegevens en geheimen weg." });
          if (text?.trim() && active()) await bar.sendText((action === "team" ? "Draft an AGENTS.md team guideline" : "Draft a wiki page with symptoms, cause, solution and verification") + " for review. Do not publish. Summary: " + text.trim().replace(/[\r\n]/g, " "));
        }
      } catch (e) {
        void vscode.window.showErrorMessage("DPEK: " + String(e));
      } finally {
        busy = false;
      }
    });
    display(initial);
  }
}
