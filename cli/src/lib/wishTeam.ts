// The team's list of wishes: one wiki page everyone can read and add to. A wish is a section; every colleague who asks for
// it is a line in it, so the number of people shows what matters. Only lines are added: text others wrote stays as it is.
import type { Build } from "./own.js";
import { sameWish, type Lang, type Wish } from "./wish.js";
import { shareable } from "./workErrors.js";

export const TEAM_MARK = "<!-- dpek:wishes -->";
export const teamPage = (lang: Lang) => (lang === "nl" ? "/Wensen voor dpek" : "/Wishes for dpek");
export interface TeamWish {
  /** its place on the page, from 1 */
  n: number;
  title: string;
  about: string;
  said: { name: string; at: string; text: string }[];
  built: string[];
  /** the version it is in */
  done?: string;
}

const T = {
  nl: { head: "# Wensen voor dpek", intro: "Wat we anders willen in dpek. Toevoegen: `/wens` in je chat, en kies \"in de kit, voor iedereen\". Een regel per persoon: wat de meesten vragen, komt eerst.", part: "Onderdeel", works: "Zo werkt het nu bij", done: "Zit in dpek sinds" },
  en: { head: "# Wishes for dpek", intro: "What we want different in dpek. Add one: `/wens` in your chat, and choose \"in the kit, for everyone\". One line per person: what most people ask for comes first.", part: "Part", works: "How it works now for", done: "In dpek since" },
} as const;
const PART = /^(?:Onderdeel|Part): (.+)$/;
const DONE = /^\*\*(?:Zit in dpek sinds|In dpek since):\*\* (.+)$/;
const SAID = /^- (\d{4}-\d{2}-\d{2}) · ([^:]+): (.+)$/;

const line = (s: string, max = 300) => {
  const t = shareable(s).replace(/\s+/g, " ").replace(/[<>|]/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 3)}...` : t;
};
const nameOf = (s: string) => line(s, 60).replace(/[:·]/g, " ").trim() || "?";

/** Each section: where it starts and ends in the lines of the page, and what it says. Fenced text never counts as a heading. */
function sections(lines: string[]): (TeamWish & { from: number; to: number })[] {
  const out: (TeamWish & { from: number; to: number })[] = [];
  let fence = false;
  let code: string[] = [];
  lines.forEach((l, i) => {
    if (/^\s*(```|~~~)/.test(l)) {
      if (fence && out.length) out[out.length - 1].built.push(code.join("\n"));
      fence = !fence;
      code = [];
    } else if (fence) code.push(l);
    else if (/^## /.test(l)) {
      if (out.length) out[out.length - 1].to = i;
      out.push({ n: out.length + 1, title: l.slice(3).trim(), about: "", said: [], built: [], from: i, to: lines.length });
    } else if (out.length) {
      const s = out[out.length - 1];
      const said = SAID.exec(l);
      if (said) s.said.push({ at: said[1], name: said[2].trim(), text: said[3] });
      s.about ||= PART.exec(l)?.[1].trim() ?? "";
      s.done ??= DONE.exec(l)?.[1].trim();
    }
  });
  return out;
}
export const readTeam = (md: string): TeamWish[] => sections(md.split("\n")).map(({ from: _f, to: _t, ...w }) => w);
export const people = (w: TeamWish): number => new Set(w.said.map((s) => s.name.toLowerCase())).size;

const same = (t: TeamWish, w: Wish) => t.about.toLowerCase() === w.about && [t.title, ...t.said.map((s) => s.text)].some((x) => w.said.some((s) => sameWish(x, s.text)));
/** The section of a wish: the one it was put in, or one that says the same about the same part. */
export const placeOf = (list: TeamWish[], w: Wish): TeamWish | undefined => list.find((t) => t.title === w.shared) ?? list.find((t) => !t.done && same(t, w));

/** The page with one wish of `who` in it: a line in the section that says the same, else a section of its own. */
export function withWish(md: string | undefined, w: Wish, who: string, lang: Lang, into?: number): { md: string; title: string } {
  const t = T[lang];
  const text = md?.trim() ? md.replace(/\r\n/g, "\n") : `${t.head}\n\n${TEAM_MARK}\n\n${t.intro}\n`;
  const lines = text.trimEnd().split("\n");
  const name = nameOf(who);
  const mine = `- ${w.said[0].at.slice(0, 10)} · ${name}: ${line(w.said[0].text)}`;
  const all = sections(lines);
  const at = (into ? all.find((s) => s.n === into) : placeOf(all, w)) as (typeof all)[number] | undefined;
  if (at) {
    if (at.said.some((s) => s.name.toLowerCase() === name.toLowerCase())) return { md: `${lines.join("\n")}\n`, title: at.title };
    let last = at.from;
    let fence = false;
    for (let i = at.from + 1; i < at.to; i++) {
      if (/^\s*(```|~~~)/.test(lines[i])) fence = !fence;
      else if (!fence && (SAID.test(lines[i]) || PART.test(lines[i]))) last = i;
    }
    lines.splice(last + 1, 0, ...(PART.test(lines[last]) ? ["", mine] : [mine]));
    return { md: `${lines.join("\n")}\n`, title: at.title };
  }
  let title = line(w.said[0].text, 90);
  while (all.some((s) => s.title === title)) title += " (2)";
  const works = w.build ? ["", "<details>", `<summary>${t.works} ${name}</summary>`, "", "~~~text", ...buildText(w.build).split("\n").map((l) => l.replace(/^(\s*)(```|~~~)/, "$1  $2")), "~~~", "", "</details>"] : [];
  const extra = [w.now && `Nu: ${line(w.now)}`, w.want && `Straks: ${line(w.want)}`].filter((x): x is string => !!x).map((x) => (lang === "nl" ? x : x.replace(/^Nu:/, "Now:").replace(/^Straks:/, "Later:")));
  lines.push("", `## ${title}`, "", `${t.part}: ${w.about}`, "", mine, ...(extra.length ? ["", ...extra.flatMap((x, i) => (i ? ["", x] : [x]))] : []), ...works);
  return { md: `${lines.join("\n")}\n`, title };
}

/** What was built, as the kit's developer needs it. */
export const buildText = (b: Build): string => shareable(b.skill ? `skill ${b.skill}: ${b.text}` : `/${b.command} (${b.description})\n${b.text}`);

/** Marks sections as being in the kit; a number that is not on the page is returned. */
export function withDone(md: string, ns: number[], version: string, lang: Lang): { md: string; unknown: number[] } {
  const lines = md.replace(/\r\n/g, "\n").trimEnd().split("\n");
  const all = sections(lines);
  for (const s of all.filter((x) => ns.includes(x.n) && !x.done).reverse()) lines.splice(s.from + 1, 0, "", `**${T[lang].done}:** ${line(version, 60)}`);
  return { md: `${lines.join("\n")}\n`, unknown: ns.filter((n) => !all.some((s) => s.n === n)) };
}
