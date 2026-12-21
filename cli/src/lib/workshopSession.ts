// A classroom session from a workshop series (dpek workshop session): the facts come from the pages on the wiki (time, end
// result, pictures, assignment, extra exercise, what goes wrong), the agent writes only a question per lesson and what the
// facilitator says. Here: reading the pages, the schedule, the check, and the schedule and the invitation as Markdown;
// lib/sessionDeck.ts makes the PowerPoint. No network here, so the tests run it as it is.
import { DpekError } from "./errors.js";
import { SECTIONS, SOLUTION_LINK, conceptsOf, tableRows, imagesOf, metaOf, sectionText, type Lang } from "./workshop.js";

export interface PageIn {
  nr: string;
  title: string;
  /** the text on the wiki */
  md: string;
  /** the wiki page in the browser; absent when it is not known (a draft) */
  url?: string;
  /** the file on this PC of an image of the page; undefined when it is not here */
  imageFile: (ref: string) => string | undefined;
}

export interface Picture {
  file: string;
  alt: string;
}

export interface Lesson {
  nr: string;
  title: string;
  url?: string;
  minutes: number;
  /** "Wat je bouwt", as text */
  builds: string;
  /** what the reader sees at the end of the last step */
  doneWhen: string;
  result?: Picture;
  /** the screenshots of the steps, at most two: the screens the reader works in */
  screens: Picture[];
  /** the theory in short: the idea, the key concepts, and the hard part with its example */
  theory: { idea: string; concepts: { name: string; what: string; where: string }[]; hard?: { title: string; text: string; code: string } };
  diagram?: Diagram;
  extra?: { question: string; answer: string };
  /** the ready-made files for who is not done in time: where on the wiki, and what to do with them */
  solution?: { url?: string; how: string };
  trouble: { message: string; cause: string; fix: string }[];
  before: string[];
  steps: number;
  /** images of the page that are not on this PC */
  missing: string[];
  text: string;
}

export interface Diagram {
  nodes: string[];
  /** the node to stand out: this lesson, in the route of the series */
  at?: number;
}

/** What the agent writes, in session.json. Everything but `answer` and `say` is on a slide: keywords, no sentences. */
export interface SessionText {
  goal: string[];
  lessons: {
    nr: string;
    /** what they end up with */
    result: string[];
    /** each key concept of the page, in a few words */
    concepts: { name: string; what: string }[];
    /** the steps of the page in their order, one line each */
    steps: string[];
    done: string[];
    extra: string;
    question: string;
    answer: string;
    say: string[];
  }[];
  closing: { question: string; answer: string }[];
}

/** The most words of one line on a slide, and of a question. */
export const WORDS = { line: 6, question: 9 };

/** Markdown as plain text: for a slide, a note or an invitation. */
export const plain = (md: string): string =>
  md
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/\*\*|__|`/g, "")
    .replace(/&gt;/g, ">")
    .replace(/&lt;/g, "<")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n\s*/g, " ")
    .trim();

/** "30 min", "30-45 min" (the longest), "1 uur", "1,5 uur", "1 hour": minutes; undefined when there is no time in it. */
export function minutesOf(time: string): number | undefined {
  const all = [...time.matchAll(/(\d+(?:[.,]\d+)?)/g)].map((m) => Number(m[1].replace(",", ".")));
  if (!all.length) return undefined;
  const n = /\b(uur|uren|hours?|h)\b/i.test(time) ? Math.max(...all) * 60 : Math.max(...all);
  return n > 0 ? Math.round(n) : undefined;
}

/** The nodes of a simple Mermaid graph in reading order (`A[Bron] --> B[Model]`); undefined when it is not one row of 2 to 6. */
export function diagramOf(md: string): Diagram | undefined {
  const block = /(?::::|```)\s*mermaid\s*\n([\s\S]*?)\n\s*(?::::|```)/i.exec(md)?.[1];
  if (!block || !/^\s*(?:graph|flowchart)\b/m.test(block)) return undefined;
  const label = new Map<string, string>();
  for (const m of block.matchAll(/\b([A-Za-z0-9_]+)\s*(?:\[|\(|\{)+"?([^\])}"]+)"?(?:\]|\)|\})+/g)) if (!label.has(m[1])) label.set(m[1], plain(m[2]));
  const next = new Map<string, string>();
  const targets = new Set<string>();
  const bare = block.replace(/(\b[A-Za-z0-9_]+)\s*(?:\[|\(|\{)+"?[^\])}"]+"?(?:\]|\)|\})+/g, "$1").replace(/\|[^|]*\|/g, " ");
  for (const line of bare.split(/[\n;]/)) {
    const ids = line.split(/-+\.?-*>|={2,}>/).map((x) => x.trim());
    for (let i = 0; i + 1 < ids.length; i++) {
      if (!/^\w+$/.test(ids[i]) || !/^\w+$/.test(ids[i + 1])) return undefined;
      if (next.has(ids[i]) || targets.has(ids[i + 1])) return undefined; // it branches: one row would tell it wrong
      next.set(ids[i], ids[i + 1]);
      targets.add(ids[i + 1]);
    }
  }
  const starts = [...next.keys()].filter((k) => !targets.has(k));
  if (starts.length !== 1) return undefined;
  const nodes: string[] = [];
  for (let at: string | undefined = starts[0]; at; at = next.get(at)) nodes.push(label.get(at) ?? at);
  return nodes.length >= 2 && nodes.length <= 6 ? { nodes } : undefined;
}

const cells = (row: string) =>
  row
    .trim()
    .replace(/^\||\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((c) => plain(c.replace(/\\\|/g, "|")));

/** The facts of one lesson, from its page on the wiki. */
export function readLesson(p: PageIn, lang: Lang): Lesson {
  const S = SECTIONS[lang];
  const md = p.md.replace(/\r\n/g, "\n");
  const time = metaOf(md).time;
  const minutes = minutesOf(time);
  if (!minutes) throw new DpekError(`lesson ${p.nr} · ${p.title}: no time in the line below its title${time ? ` ('${time}')` : ""}: a schedule needs it, e.g. ${lang === "nl" ? '"> Duur: 30 min"' : '"> Time: 30 min"'}`);
  const stepHeads = [...md.matchAll(new RegExp(`^##\\s+(${S.step}\\s+\\d+\\s*:.*)$`, "gim"))].map((m) => m[1].trim());
  const last = stepHeads.length ? sectionText(md, stepHeads[stepHeads.length - 1]) : "";
  const label = new RegExp(`^\\s*>?\\s*\\*\\*(?:${S.expected}|${S.check})\\s*:\\*\\*\\s*([\\s\\S]*)`, "im").exec(last)?.[1] ?? "";
  const missing: string[] = [];
  const pictures = (section: string): Picture[] =>
    imagesOf(section).flatMap((im) => {
      const file = p.imageFile(im.ref);
      if (!file) missing.push(im.ref);
      return file ? [{ file, alt: im.alt }] : [];
    });
  const theory = sectionText(md, S.theory);
  const hard = /^###\s+(.+)\n([\s\S]*)$/m.exec(theory);
  const code = /```[^\n]*\n([\s\S]*?)\n\s*```/;
  const build = sectionText(md, S.build);
  const extra = sectionText(md, S.extra);
  const answer = /<details[^>]*>([\s\S]*?)<\/details>/i.exec(extra)?.[1]?.replace(/<summary[^>]*>[\s\S]*?<\/summary>/i, "") ?? "";
  const question = plain(extra.replace(/<details[\s\S]*?<\/details>/gi, ""));
  // the line that has the download; its link is the page, for a wiki attachment has no address of its own to rely on
  const how = md.split("\n").find((l) => SOLUTION_LINK.test(l));
  const rows = sectionText(md, S.wrong).split("\n").filter((l) => /^\s*\|/.test(l) && !/^\s*\|\s*:?-/.test(l)).slice(1);
  return {
    nr: p.nr,
    title: p.title,
    ...(p.url ? { url: p.url } : {}),
    minutes,
    builds: plain(build.replace(/(?::::|```)[\s\S]*?\n\s*(?::::|```)/g, "")),
    doneWhen: plain(label).replace(/^\p{Ll}/u, (c) => c.toUpperCase()),
    result: [...pictures(build), ...pictures(sectionText(md, S.result))][0],
    screens: pictures(stepHeads.map((h) => sectionText(md, h)).join("\n")).slice(0, 2),
    theory: {
      idea: plain((theory.split(/^\s*\||^###/m)[0] ?? "").trim()),
      concepts: conceptsOf(md, lang).map((c) => ({ name: plain(c[0]), what: plain(c[1]), where: plain(c[2] ?? "") })),
      ...(hard ? { hard: { title: plain(hard[1]), text: plain(hard[2].replace(code, "")), code: code.exec(hard[2])?.[1] ?? "" } } : {}),
    },
    diagram: diagramOf(md),
    ...(question ? { extra: { question, answer: plain(answer) } } : {}),
    ...(how ? { solution: { ...(p.url ? { url: p.url } : {}), how: plain(how) } } : {}),
    trouble: rows.map(cells).filter((c) => c.length >= 3).map(([message, cause, fix]) => ({ message, cause, fix })),
    before: sectionText(md, S.before).split("\n").filter((l) => /^\s*[-*]\s+/.test(l)).map((l) => plain(l.replace(/^\s*[-*]\s+/, ""))),
    steps: stepHeads.length,
    missing: [...new Set(missing)],
    text: md,
  };
}

/** The cells of "Werkwijze" that are a sentence: the table is a slide as it is. */
export const longCells = (ours: Session["ours"]): string[] => (ours?.rows ?? []).flat().filter((c) => c.split(/\s+/).length > WORDS.line);

/** "Werkwijze" of the overview page; undefined when it is not there. */
export function oursOf(md: string, lang: Lang): Session["ours"] {
  const part = sectionText(md.replace(/\r\n/g, "\n"), SECTIONS[lang].ours);
  const head = /^\s*\|(.+)\|\s*$/m.exec(part)?.[1];
  const rows = tableRows(part).map((r) => r.map(plain));
  return head && rows.length ? { idea: plain(part.split(/^\s*\|/m)[0]), head: head.split("|").map((c) => plain(c)), rows } : undefined;
}

// ---- the schedule -------------------------------------------------------------------------------------------------------

export type SlotKind = "together" | "work" | "pause";
export interface Slot {
  from: string;
  minutes: number;
  kind: SlotKind;
  what: string;
  done: string;
  /** a lesson slot: its number */
  nr?: string;
}

export const clock = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

export function startOf(text: string): number {
  const m = /^(\d{1,2})[:.](\d{2})$/.exec(text.trim());
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new DpekError(`--start '${text}' is a time: 09:30`);
  return Number(m[1]) * 60 + Number(m[2]);
}

const T = {
  nl: { welcome: "Welkom", welcomeDone: "Iedereen heeft de wiki en Fabric open", explain: "Uitleg les", lesson: "Les", discuss: "Bespreken les", pause: "Pauze", slack: "Uitloop", slackDone: "Iedereen is bij", close: "Afsluiting", closeDone: "De vragen zijn beantwoord en de feedback is gegeven" },
  en: { welcome: "Welcome", welcomeDone: "Everyone has the wiki and Fabric open", explain: "Explain lesson", lesson: "Lesson", discuss: "Discuss lesson", pause: "Break", slack: "Slack", slackDone: "Everyone has caught up", close: "Closing", closeDone: "The questions are answered and the feedback is given" },
} as const;

/** The slots of the session. A break comes after a lesson once 75 minutes have passed since the last one, never at the end. */
export function schedule(lessons: (Pick<Lesson, "nr" | "title" | "minutes" | "doneWhen"> & { theory?: Lesson["theory"] })[], o: { start: number; pause: number; slack: number; lang: Lang }): Slot[] {
  const t = T[o.lang];
  const out: Slot[] = [];
  let at = o.start;
  let since = 0;
  const add = (minutes: number, kind: SlotKind, what: string, done = "", nr?: string) => {
    if (minutes <= 0) return;
    out.push({ from: clock(at), minutes, kind, what, done, ...(nr ? { nr } : {}) });
    at += minutes;
    since = kind === "pause" ? 0 : since + minutes;
  };
  add(10, "together", t.welcome, t.welcomeDone);
  lessons.forEach((l, i) => {
    // key concepts take time to explain
    add(l.theory?.concepts.length ? 10 : 5, "together", `${t.explain} ${l.nr}`);
    add(l.minutes, "work", `${t.lesson} ${l.nr} · ${l.title}`, l.doneWhen, l.nr);
    add(l.minutes <= 20 ? 5 : 10, "together", `${t.discuss} ${l.nr}`);
    if (i < lessons.length - 1 && since >= 75) add(o.pause, "pause", t.pause);
  });
  add(o.slack, "pause", t.slack, t.slackDone);
  add(10, "together", t.close, t.closeDone);
  return out;
}

export const totalOf = (slots: Slot[]) => slots.reduce((n, s) => n + s.minutes, 0);

// ---- what the agent writes, and its check ---------------------------------------------------------------------------------

export function skeleton(lessons: Pick<Lesson, "nr" | "theory" | "steps" | "extra">[], lang: Lang): SessionText {
  const nl = lang === "nl";
  const key = nl ? "<steekwoorden>" : "<keywords>";
  return {
    goal: [key, key],
    lessons: lessons.map((l) => ({
      nr: l.nr,
      result: [key, key],
      concepts: l.theory.concepts.map((c) => ({ name: c.name, what: key })),
      steps: Array.from({ length: l.steps }, () => key),
      done: [key],
      extra: l.extra ? key : "",
      question: nl ? "<korte vraag naar het waarom>" : "<short question about why>",
      answer: nl ? "<het antwoord, in één of twee zinnen: alleen in de notities>" : "<the answer, in one or two sentences: in the notes only>",
      say: [nl ? "<wat je vertelt voordat ze beginnen: 1 tot 4 punten, alleen in de notities>" : "<what you say before they start: 1 to 4 points, in the notes only>"],
    })),
    closing: [{ question: nl ? "<korte slotvraag: 1 tot 3>" : "<short closing question: 1 to 3>", answer: nl ? "<het antwoord>" : "<the answer>" }],
  };
}

const str = (x: unknown): string => (typeof x === "string" ? x.trim() : "");
const EMAIL_OR_GUID = /[\w.+-]+@[\w-]+\.[\w.-]+|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;
const numbersIn = (text: string) => (text.match(/\d+(?:[.,]\d+)*/g) ?? []).map((n) => n.replace(/[.,]/g, ""));

/** What must be fixed in session.json before anything is made; empty when it is ready. */
export function checkText(raw: unknown, lessons: Lesson[]): string[] {
  const errors: string[] = [];
  const x = (raw ?? {}) as Partial<SessionText>;
  const rows = Array.isArray(x.lessons) ? x.lessons : [];
  const text = (where: string, value: unknown, max: number, source: string, participants: boolean) => {
    const v = str(value);
    if (!v) return void errors.push(`${where}: empty`);
    if (/<[^<>\n]{2,}>/.test(v)) return void errors.push(`${where}: '${v.slice(0, 50)}' is not filled in`);
    if ([...v].length > max) errors.push(`${where}: ${[...v].length} characters, at most ${max}`);
    if (participants && /(^|[\s`])dpek\s+[a-z]/i.test(v)) errors.push(`${where}: a dpek command, but the participants have no dpek`);
    if (EMAIL_OR_GUID.test(v)) errors.push(`${where}: an e-mail address or an id: leave it out`);
    const known = new Set(numbersIn(source));
    // a number of two digits or more is a fact: it stands on the wiki page, or it is made up
    for (const n of numbersIn(v)) if (n.length > 1 && !known.has(n)) errors.push(`${where}: the number ${n} is not on the wiki page`);
  };
  /** Lines of a slide: keywords, so few words and no full stop. */
  const lines = (where: string, value: unknown, min: number, max: number, source: string, words = WORDS.line) => {
    const all = Array.isArray(value) ? value : [];
    if (all.length < min || all.length > max) errors.push(`${where}: ${min === max ? min : `${min} to ${max}`} line(s), not ${all.length}`);
    all.forEach((v, i) => {
      const at = all.length > 1 ? `${where} ${i + 1}` : where;
      text(at, v, 80, source, true);
      const n = str(v).split(/\s+/).filter((w) => /[\p{L}\d]/u.test(w)).length;
      if (n > words) errors.push(`${at}: ${n} words, at most ${words}: keywords, no sentence`);
      if (/[.;]$/.test(str(v))) errors.push(`${at}: no full stop: keywords, no sentence`);
    });
  };
  const everything = lessons.map((l) => l.text).join("\n");
  lines("goal", x.goal, 1, 4, everything);
  for (const l of lessons) {
    const r = rows.find((y) => y && str(y.nr) === l.nr);
    const where = `lesson ${l.nr}`;
    if (!r) {
      errors.push(`${where}: not in session.json`);
      continue;
    }
    lines(`${where} result`, r.result, 1, 4, l.text);
    lines(`${where} steps`, r.steps, l.steps, l.steps, l.text);
    lines(`${where} done`, r.done, 1, 3, l.text);
    if (l.extra) lines(`${where} extra`, [r.extra], 1, 1, l.text);
    lines(`${where} question`, [r.question], 1, 1, l.text, WORDS.question);
    const concepts = Array.isArray(r.concepts) ? r.concepts : [];
    for (const c of l.theory.concepts) {
      const mine = concepts.find((y) => str(y?.name) === c.name);
      if (mine) lines(`${where} concept ${c.name}`, [mine.what], 1, 1, l.text);
      else errors.push(`${where}: the concept '${c.name}' of the page is not in session.json`);
    }
    text(`${where} answer`, r.answer, 300, l.text, false);
    const say = Array.isArray(r.say) ? r.say : [];
    if (!say.length || say.length > 4) errors.push(`${where} say: 1 to 4 points, not ${say.length}`);
    say.forEach((s, i) => text(`${where} say ${i + 1}`, s, 200, l.text, false));
  }
  for (const r of rows) if (!lessons.some((l) => l.nr === str(r?.nr))) errors.push(`session.json has lesson '${str(r?.nr)}', which the series does not have`);
  const closing = Array.isArray(x.closing) ? x.closing : [];
  if (!closing.length || closing.length > 3) errors.push(`closing: 1 to 3 questions, not ${closing.length}`);
  const all = lessons.map((l) => l.text).join("\n");
  closing.forEach((c, i) => {
    lines(`closing ${i + 1} question`, [c?.question], 1, 1, all, WORDS.question);
    text(`closing ${i + 1} answer`, c?.answer, 300, all, false);
  });
  return errors;
}

// ---- the notes, the schedule and the invitation -----------------------------------------------------------------------------

export interface Session {
  title: string;
  /** what the reader can do after the series, from its overview page */
  goal: string;
  lang: Lang;
  /** how the team works with it, from the overview page: what you do, what the pipeline does */
  ours?: { idea: string; head: string[]; rows: string[][] };
  url?: string;
  guideUrl?: string;
  lessons: Lesson[];
  text: SessionText;
  slots: Slot[];
}

const link = (label: string, url?: string) => (url ? `[${label}](${url})` : label);

/** What the facilitator reads per lesson: under the slides and in the schedule, the same words. */
export function notesOf(s: Session, nr: string): { say: string[]; question: string; answer: string; halfway: string[]; trouble: string[]; extra: string } {
  const nl = s.lang === "nl";
  const l = s.lessons.find((x) => x.nr === nr)!;
  const x = s.text.lessons.find((y) => y.nr === nr)!;
  const mid = Math.max(1, Math.ceil(l.steps / 2));
  return {
    say: x.say,
    question: x.question,
    answer: x.answer,
    halfway: nl
      ? [`Na ${Math.round(l.minutes / 2)} minuten: wie heeft stap ${mid} af?`, `Minder dan de helft? Doe stap ${mid} samen op het scherm.`]
      : [`After ${Math.round(l.minutes / 2)} minutes: who has finished step ${mid}?`, `Less than half? Do step ${mid} together on the screen.`],
    trouble: l.trouble.map((t) => `${t.message}: ${t.cause}. ${t.fix}.`.replace(/\.\./g, ".")),
    extra: l.extra?.answer ?? "",
  };
}

/** The facilitator's schedule: the times, then per lesson what to say, where it gets stuck, and the answers. */
export function runSheet(s: Session): string {
  const nl = s.lang === "nl";
  const end = clock(startOf(s.slots[0].from) + totalOf(s.slots));
  const cell = (x: string) => x.replace(/\|/g, "\\|");
  const list = (xs: string[]) => xs.map((x) => `- ${x}`).join("\n");
  const L = nl
    ? { h: "Draaiboek", only: "Alleen voor de begeleider: de antwoorden staan erin.", from: "Tijd", what: "Wat", done: "Klaar als", late: "Loopt het uit? Sla eerst de extra oefeningen over, nooit het bespreken.", say: "Vertel", half: "Halverwege", stuck: "Waar het vastloopt", talk: "Bespreek", answer: "Antwoord", extra: "Antwoord op de extra oefening", close: "Afsluiting", series: "De serie op de wiki", guide: "Handleiding" }
    : { h: "Run sheet", only: "For the facilitator only: the answers are in it.", from: "Time", what: "What", done: "Done when", late: "Running late? Drop the extra exercises first, never the discussion.", say: "Say", half: "Halfway", stuck: "Where it gets stuck", talk: "Discuss", answer: "Answer", extra: "Answer to the extra exercise", close: "Closing", series: "The series on the wiki", guide: "Guide" };
  const parts = [
    `# ${L.h}: ${s.title}`,
    `> ${s.slots[0].from} - ${end} · ${L.only}`,
    [link(L.series, s.url), s.guideUrl ? link(L.guide, s.guideUrl) : ""].filter(Boolean).join(" · "),
    [`| ${L.from} | ${L.what} | ${L.done} |`, "| --- | --- | --- |", ...s.slots.map((x) => `| ${x.from} | ${cell(x.nr ? link(x.what, s.lessons.find((l) => l.nr === x.nr)?.url) : x.what)} (${x.minutes} min) | ${cell(x.done)} |`)].join("\n"),
    L.late,
  ];
  for (const l of s.lessons) {
    const n = notesOf(s, l.nr);
    parts.push(`## ${link(`${l.nr} · ${l.title}`, l.url)}`, `**${L.say}**\n\n${list(n.say)}`, `**${L.half}**\n\n${list(n.halfway)}`);
    if (n.trouble.length) parts.push(`**${L.stuck}**\n\n${list(n.trouble)}`);
    parts.push(`**${L.talk}**\n\n${n.question}\n\n${L.answer}: ${n.answer}`);
    if (n.extra) parts.push(`**${L.extra}**\n\n${n.extra}`);
  }
  parts.push(`## ${L.close}`, s.text.closing.map((c, i) => `${i + 1}. ${c.question}\n   ${L.answer}: ${c.answer}`).join("\n"));
  return parts.join("\n\n") + "\n";
}

/** The text the facilitator sends to the participants: when, what, and what to check beforehand. */
export function invitation(s: Session): string {
  const nl = s.lang === "nl";
  const end = clock(startOf(s.slots[0].from) + totalOf(s.slots));
  // "Les 01 af" is no preparation: the session does lesson 01
  const ready = [...new Set(s.lessons.flatMap((l) => l.before))].filter((b) => !/^(les|lesson)\s+\d/i.test(b));
  const lessons = s.lessons.map((l) => `- ${link(`${l.nr} · ${l.title}`, l.url)}`).join("\n");
  return (
    (nl
      ? [
          `# Uitnodiging: ${s.title}`,
          `Je doet mee aan de workshop ${s.title}, van ${s.slots[0].from} tot ${end}. ${s.goal}`,
          `Wat we doen:\n\n${lessons}`,
          ready.length ? `Controleer dit vóór de workshop:\n\n${ready.map((b) => `- [ ] ${b}`).join("\n")}` : "",
          "Lukt er één niet? Laat het uiterlijk twee dagen van tevoren weten, met een schermafdruk. Dan lossen we het vooraf op.",
          `Alles staat op de wiki: ${link(s.title, s.url)}. Je hoeft vooraf geen les te doen.`,
        ]
      : [
          `# Invitation: ${s.title}`,
          `You are joining the workshop ${s.title}, from ${s.slots[0].from} to ${end}. ${s.goal}`,
          `What we do:\n\n${lessons}`,
          ready.length ? `Check this before the workshop:\n\n${ready.map((b) => `- [ ] ${b}`).join("\n")}` : "",
          "Does one of them fail? Say so at least two days ahead, with a screenshot, so we can solve it beforehand.",
          `Everything is on the wiki: ${link(s.title, s.url)}. You do not need to do a lesson in advance.`,
        ]
    )
      .filter(Boolean)
      .join("\n\n") + "\n"
  );
}
