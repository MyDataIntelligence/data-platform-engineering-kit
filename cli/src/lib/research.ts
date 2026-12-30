import { copyFileSync, existsSync } from "node:fs";
import { basename, join } from "node:path";
import { dpekDir, ensureDir } from "./dpekDir.js";
import type { Ctx } from "./context.js";
import { repoRoot } from "./git.js";
import { DpekError } from "./errors.js";
import { readUtf8 } from "./team.js";
import { wikiUpdate } from "./wiki.js";
import { configHome } from "./configHome.js";
import { placeOf } from "./repoHere.js";

/** The headings every feasibility report has, in order. */
export const REPORT_HEADINGS = ["Verdict", "Hoe", "Bewijs", "Waar hoort het: Fabric, DevOps/CI-CD of beide?", "Bronnen", "Grenzen en risico's", "Inschatting inspanning", "Open vragen"];

export const REPORT_TEMPLATE = `# <de vraag, een regel>

## Verdict
Ja als de bron de gevraagde functie bevestigt. Nee als de bron haar uitsluit. Deels bij gedeeltelijke ondersteuning. Onbekend bij onvoldoende bewijs. Vermeld apart wat je in de eigen omgeving hebt getest en wat nog openstaat.

## Hoe
Genummerde stappen of de API-calls. Alleen stappen.

## Bewijs
Probe-uitvoer (commando, YES/NO/UNKNOWN, status) en het PoC-resultaat. Schrijf "geen PoC" als die er niet is.

## Waar hoort het: Fabric, DevOps/CI-CD of beide?
### Fabric
Kan het daar (itemtype of feature, hoe, bewijs)? Moet het daar?
### Azure DevOps
Kan het daar (pipelines, CI/CD, repos, boards; hoe, bewijs)? Moet het daar?
### Samen
Hoe ze samenwerken (pipeline start Fabric-item, git integration en deployment pipelines of release, fabric-cicd, variable library of variable group, service principal). Sluit af met een regel: "Advies: doe X in Fabric / in DevOps / in beide, omdat ...".

## Bronnen
Link en datum per bron.

## Grenzen en risico's

## Inschatting inspanning

## Open vragen
`;

/** Headings of REPORT_HEADINGS that the text lacks (compared without case and punctuation spacing). */
export function missingHeadings(text: string): string[] {
  const norm = (x: string) => x.toLowerCase().replace(/\s+/g, " ").trim();
  const have = new Set([...text.matchAll(/^#{1,4}\s*\**(.+?)\**\s*$/gm)].map((m) => norm(m[1])));
  return REPORT_HEADINGS.filter((h) => !have.has(norm(h)));
}

/** The title and the sections whose text is still the template's own hint: the report says nothing there yet. */
export function templateParts(text: string): string[] {
  const sections = (t: string) => {
    const out = new Map<string, string>();
    let head: string | undefined;
    for (const line of t.replace(/\r\n/g, "\n").split("\n")) {
      // "## <heading>": its text trimmed, no lazy group before \s*$ (that backtracks over trailing spaces)
      const h = /^##\s/.test(line) ? line.slice(3).trim() : undefined;
      if (h) out.set((head = h), "");
      else if (head) out.set(head, `${out.get(head)}\n${line}`);
    }
    return out;
  };
  const norm = (x: string) => x.replace(/\s+/g, " ").trim().toLowerCase();
  const own = sections(text);
  const hints = [...sections(REPORT_TEMPLATE)];
  // A report started with an older CLI may still contain that version's placeholder.
  hints.push(["Verdict", "Ja / Nee / Deels, en de workaround in een zin."]);
  const left = hints.filter(([h, hint]) => norm(hint) && norm(own.get(h) ?? "") === norm(hint)).map(([h]) => `"## ${h}"`);
  return [...(/^#\s+<de vraag, een regel>\s*$/m.test(text) ? ["the title"] : []), ...left];
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50) || "research";

/** The first `# heading` of the report, else the file name. */
export const titleOf = (text: string, file: string) => /^#\s+(.+)$/m.exec(text)?.[1].trim() ?? basename(file).replace(/\.[^.]+$/, "");

/**
 * Keeps a feasibility report. Default: `<git common dir>/dpek/research/<date>-<slug>.md`, which is never committed.
 * With --wiki it is published as a wiki page, which the caller only does after the user said yes.
 */
export async function researchSave(ctx: Ctx, o: { file: string; wiki?: string; json?: boolean }): Promise<string> {
  if (!existsSync(o.file)) throw new DpekError(`report file not found: ${o.file}`);
  const text = readUtf8(o.file);
  if (!text.trim()) throw new DpekError("the report file is empty");
  const missing = missingHeadings(text);
  if (missing.length) throw new DpekError(`the report lacks the heading(s): ${missing.map((h) => `"## ${h}"`).join(", ")}. Start from dpek research template, fill every section, then save again.`);
  const left = templateParts(text);
  if (left.length) throw new DpekError(`not saved: the report is still the template in ${left.join(", ")}: write the answer there instead of the template's hint, then save again`);
  const date = new Date((ctx.now ?? Date.now)()).toISOString().slice(0, 10);
  // outside a repository (a chat in the home folder): in the dpek config folder, never in the home folder itself
  const dir = ensureDir(placeOf(ctx.cwd).kind === "none" ? join(configHome(ctx.env), "research") : dpekDir(repoRoot(ctx.cwd), "research"));
  const target = join(dir, `${date}-${slug(titleOf(text, o.file))}.md`);
  copyFileSync(o.file, target);
  const out: Record<string, unknown> = { saved: target };
  if (o.wiki) out.wiki = await wikiUpdate(ctx, { page: o.wiki, bodyFile: o.file, publish: true, json: false });
  return o.json ? JSON.stringify(out) : [`saved ${target}`, ...(o.wiki ? [String(out.wiki)] : [])].join("\n");
}
