// The page to show a story live in Fabric: what you tell, what you open (a link that opens in a tab of its own) and what you
// point at there, with the screenshot in reserve. One HTML file on this PC, no script, nothing loaded from elsewhere.
import { hasShot, linkOf, shotFile, type Demo, type DemoStory, type Link, type Show } from "./demo.js";

const T = {
  nl: { tell: "Vertel", now: "Nu", later: "Straks", open: "Open", point: "Wijs aan", how: "Hoe het werkt", choice: "Keuze", watch: "Let op", tested: "Getest", of: "van", criteria: "criteria bewezen", ask: "Vraag aan het team", reserve: "Lukt openen niet? Laat dit zien", last: "Laatste run", run: "de runs van", repo: "de map in de repo", build: "de build", page: "de pagina", story: "Story", workspace: "Alles in de werkruimte", untested: "link nog niet geprobeerd: klik hem vooraf aan" },
  en: { tell: "Tell", now: "Now", later: "Later", open: "Open", point: "Point at", how: "How it works", choice: "Choice", watch: "Mind", tested: "Tested", of: "of", criteria: "criteria proven", ask: "Question for the team", reserve: "It does not open? Show this", last: "Last run", run: "the runs of", repo: "the folder in the repository", build: "the build", page: "the page", story: "Story", workspace: "Everything in the workspace", untested: "link not tried yet: click it beforehand" },
} as const;

export interface Step {
  kind: "tell" | "open" | "how" | "ask";
  text: string;
  link?: Link;
  /** what the button says */
  open?: string;
  step?: Show;
}

/** "Completed, 20-12 02:10 UTC, 4 min": as Fabric gave it. */
function runText(r: { status: string; start?: string; end?: string }): string {
  const at = r.start ? new Date(/Z$|[+-]\d\d:\d\d$/.test(r.start) ? r.start : `${r.start}Z`) : undefined;
  if (!at || Number.isNaN(at.getTime())) return r.status;
  const iso = at.toISOString();
  const end = r.end ? new Date(/Z$|[+-]\d\d:\d\d$/.test(r.end) ? r.end : `${r.end}Z`).getTime() : NaN;
  const min = Math.round((end - at.getTime()) / 60_000);
  return `${r.status}, ${iso.slice(8, 10)}-${iso.slice(5, 7)} ${iso.slice(11, 16)} UTC${min >= 0 && min < 1440 ? `, ${Math.max(1, min)} min` : ""}`;
}

/** The steps of one story, in the order you do them. */
export function stepsOf(s: DemoStory, all: Link[], lang: Demo["lang"]): Step[] {
  const t = T[lang];
  const proven = s.facts.criteria.filter((c) => c.result === "pass").length;
  const how = [s.how, s.choice?.trim() ? `${t.choice}: ${s.choice}` : "", s.watch?.trim() ? `${t.watch}: ${s.watch}` : "", s.facts.criteria.length ? `${t.tested}: ${proven} ${t.of} ${s.facts.criteria.length} ${t.criteria}` : ""];
  return [
    { kind: "tell", text: `${t.now}: ${s.now}\n${t.later}: ${s.later}` },
    ...s.show.map((x): Step => {
      const l = linkOf(x, all);
      const run = x.kind === "run" ? s.facts.runs.find((r) => r.item === x.item) : undefined;
      const text = [x.point, run ? `${t.last}: ${runText(run)}` : ""].filter(Boolean).join("\n");
      if (typeof l === "string") return { kind: "open", text, step: x };
      const open = x.kind === "run" ? `${t.run} ${l.name}` : x.url ? (x.item ?? (x.kind === "repo" ? t.repo : x.kind === "build" ? t.build : t.page)) : `${l.name} (${l.type})`;
      return { kind: "open", text, link: l, open, step: x };
    }),
    { kind: "how", text: how.filter(Boolean).join("\n") },
    ...(s.question?.trim() ? [{ kind: "ask" as const, text: s.question }] : []),
  ];
}

/** The same for the chat: a link is a markdown link, so it can be clicked there too. */
export function liveText(d: Demo, all: Link[], workspaceUrl?: string): string {
  const t = T[d.lang];
  const out: string[] = [];
  for (const s of d.stories) {
    out.push(`**${s.title}** ([${t.story} ${s.id}](${s.url}))`);
    stepsOf(s, all, d.lang).forEach((x, i) => {
      const one = x.text.replace(/\n/g, "; ");
      out.push(x.link ? `${i + 1}. ${t.open} [${x.open}](${x.link.url})${x.link.verified ? "" : ` (${t.untested})`}. ${t.point}: ${one}` : `${i + 1}. ${{ tell: t.tell, open: t.point, how: t.how, ask: t.ask }[x.kind]}: ${one}`);
    });
    out.push("");
  }
  if (workspaceUrl) out.push(`${t.workspace}: [${d.workspace?.name}](${workspaceUrl})`);
  return out.join("\n").trimEnd();
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const lines = (s: string) => s.split("\n").map(esc).join("<br>");

const CSS = `:root{color-scheme:light dark;--ink:#14213d;--mute:#4d566a;--paper:#f7f7f4;--card:#fff;--line:#d5d9dc;--accent:#0b6e7c;--on:#fff}
@media(prefers-color-scheme:dark){:root{--ink:#e9edf2;--mute:#a9b4c2;--paper:#10161f;--card:#18212d;--line:#2d3a49;--accent:#5fd4e4;--on:#08242a}}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:18px/1.5 "Segoe UI",system-ui,sans-serif}
main{max-width:820px;margin:0 auto;padding:32px 20px 80px}h1{font-size:30px;line-height:1.2;margin:0 0 8px}h2{font-size:24px;line-height:1.25;margin:0 0 4px}
section{margin-top:40px;padding-top:24px;border-top:1px solid var(--line)}a{color:var(--accent)}.refs{color:var(--mute);font-size:15px;margin:0 0 16px}
ol{list-style:none;margin:0;padding:0;counter-reset:n}li{counter-increment:n;position:relative;padding:14px 0 14px 48px}
li::before{content:counter(n);position:absolute;left:0;top:14px;width:30px;height:30px;border:1px solid var(--line);border-radius:50%;text-align:center;line-height:28px;font-size:15px;color:var(--mute)}
li b{display:block;font-size:15px;color:var(--mute);font-weight:600}.go{display:inline-block;margin:2px 0 8px;padding:10px 16px;border-radius:6px;background:var(--accent);color:var(--on);font-weight:600;text-decoration:none;overflow-wrap:anywhere}
.go:focus-visible{outline:3px solid var(--ink);outline-offset:2px}.warn{font-size:15px;color:var(--mute)}details{margin-top:8px;font-size:16px}summary{cursor:pointer}img{max-width:100%;height:auto;margin-top:12px;border:1px solid var(--line)}
@media print{.go{background:none;color:inherit;padding:0}details{display:none}}`;

export function livePage(d: Demo, all: Link[], folder: string, workspaceUrl?: string): string {
  const t = T[d.lang];
  const step = (x: Step) => {
    if (x.kind !== "open") return `<li><b>${{ tell: t.tell, how: t.how, ask: t.ask }[x.kind]}</b>${lines(x.text)}</li>`;
    const go = x.link ? `<a class="go" href="${esc(x.link.url)}" target="_blank" rel="noopener noreferrer">${t.open} ${esc(x.open ?? x.link.name)} ↗</a>${x.link.verified ? "" : `<div class="warn">${t.untested}</div>`}` : "";
    const pic = x.step && hasShot(folder, x.step) ? `<details><summary>${t.reserve}</summary><img src="${esc(encodeURI(shotFile(x.step)))}" alt="${esc(x.step.caption || x.step.point)}" loading="lazy"></details>` : "";
    return `<li>${go}<b>${t.point}</b>${lines(x.text)}${pic}</li>`;
  };
  const story = (s: DemoStory) => {
    const refs = [`<a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${t.story} ${s.id}</a>`, ...s.facts.prs.map((p) => `<a href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">PR ${p.id}</a>`)].join(" · ");
    return `<section><h2>${esc(s.title)}</h2><p class="refs">${refs}</p><ol>${stepsOf(s, all, d.lang).map(step).join("")}</ol></section>`;
  };
  const ws = workspaceUrl ? `<p class="refs">${t.workspace}: <a href="${esc(workspaceUrl)}" target="_blank" rel="noopener noreferrer">${esc(d.workspace?.name ?? "")}</a></p>` : "";
  return `<!DOCTYPE html>\n<html lang="${d.lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(d.title)}</title><style>${CSS}</style></head><body><main><h1>${esc(d.title)}</h1>${ws}${d.stories.map(story).join("")}</main></body></html>\n`;
}
