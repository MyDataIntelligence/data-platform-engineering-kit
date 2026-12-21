// The PowerPoint of a workshop session: an opening slide, how the team works, the programme, five slides a lesson
// (what we build, the theory in short, how it fits, the assignment, the discussion) and a closing slide, with the facilitator's notes under each. Text, pictures and links come from the wiki;
// the steps stay there. Every text is an ordinary text box, so the facilitator can change the deck.
import * as pptx from "pptxgenjs";
import { imageSize } from "./png.js";
import { SECTIONS } from "./workshop.js";
import { pack } from "./sessionTemplate.js";
import JSZip from "jszip";
import { notesOf, totalOf, type Picture, type Session, type Diagram } from "./workshopSession.js";

// its types say CommonJS, its file for import is a module: the class is the default export either way
const Deck = (pptx as unknown as { default: new () => InstanceType<typeof pptx.default.default> }).default;

const OWN = { ink: "14213D", mute: "4D566A", navy: "0F1F3D", accent: "0B6E7C", bright: "5FD4E4", soft: "E9F3F4", line: "D5D9DC", white: "FFFFFF", paper: "F7F7F4" };
/** In the team's own PowerPoint every colour and font is one of its theme, and the background is its own. */
const HOUSE: typeof OWN = { ink: "tx1", mute: "tx1", navy: "accent1", accent: "accent1", bright: "bg1", soft: "bg2", line: "bg2", white: "bg1", paper: "bg1" };

/** What the deck must know of the team's PowerPoint: where its title is, and whether it has a title slide of its own. */
export interface House {
  /** top and bottom of the title of a content slide, in inches of our size */
  title: { top: number; bottom: number };
  ownCover: boolean;
}
const W = 13.333;
const M = 0.7;
/** Where the slide ends, above the footer. */
const BOTTOM = 6.75;

const T = {
  nl: { build: "Resultaat", theory: "Begrippen", fits: "Samenhang", here: "Hier werk je", ours: "Werkwijze", plan: "Programma", wiki: "Opbouw van de workshop", start: "Startpagina: route en lessen", openLesson: "Les openen", doSteps: "Opdracht: stappen in volgorde", doExtra: "Extra opdracht: eerder klaar", findAnswer: "Antwoord: openklikken", findSolution: "Uitwerking: bestanden downloaden", answerRow: "Toon het antwoord", solutionRow: "Download de uitwerking", time: "Tijd", part: "Onderdeel", task: "Opdracht", open: "Stappen op de wiki", done: "Eindresultaat", early: "Extra opdracht", talk: "Bespreking", late: "Uitwerking", get: "Download op de wiki", then: "Volgende les", series: "Workshop op de wiki", guide: "Handleiding", close: "Vragen", feedback: "Klopt er iets niet op de wiki? Meld het, dan passen we het aan.", say: "VERTEL", half: "HALVERWEGE", stuck: "WAAR HET VASTLOOPT", answer: "ANTWOORD", extra: "ANTWOORD OP DE EXTRA OPDRACHT", min: "minuten", lesson: "Les" },
  en: { build: "Result", theory: "Key concepts", fits: "Structure", here: "Where you work", ours: "Way of working", plan: "Programme", wiki: "Structure of the workshop", start: "Start page: route and lessons", openLesson: "Open a lesson", doSteps: "Assignment: steps in order", doExtra: "Extra assignment: done early", findAnswer: "Answer: click to open", findSolution: "Solution: download the files", answerRow: "Show the answer", solutionRow: "Download the solution", time: "Time", part: "Part", task: "Assignment", open: "Steps on the wiki", done: "End result", early: "Extra assignment", talk: "Discussion", late: "Solution", get: "Download on the wiki", then: "Next lesson", series: "Workshop on the wiki", guide: "Guide", close: "Questions", feedback: "Is something wrong on the wiki? Report it and we fix it.", say: "SAY", half: "HALFWAY", stuck: "WHERE IT GETS STUCK", answer: "ANSWER", extra: "ANSWER TO THE EXTRA ASSIGNMENT", min: "minutes", lesson: "Lesson" },
} as const;

const section = (head: string, lines: string[]) => (lines.filter(Boolean).length ? `${head}\n${lines.map((l) => `- ${l}`).join("\n")}` : "");

/** The deck as bytes; `house`: to be put in the team's own PowerPoint (lib/sessionTemplate.ts). */
export async function deck(s: Session, house?: House): Promise<Buffer> {
  const C = house ? HOUSE : OWN;
  const FONT = house ? "+mn-lt" : "Segoe UI";
  const t = T[s.lang];
  // below the title: a template with a low title pushes the rest down a little
  const TOP = house ? Math.min(2.6, Math.max(2.1, house.title.bottom + 0.45)) : 2.1;
  const down = TOP - 2.1;
  const p = new Deck();
  p.layout = "LAYOUT_WIDE";
  p.title = s.title;
  if (!house) p.theme = { headFontFace: FONT, bodyFontFace: FONT };
  type Slide = ReturnType<typeof p.addSlide>;
  type Runs = Parameters<Slide["addText"]>[0];

  const text = (slide: Slide, body: Runs, x: number, y: number, w: number, h: number, o: Record<string, unknown> = {}) =>
    slide.addText(body, { isTextBox: true, x, y, w, h, fontFace: FONT, fontSize: 18, color: C.ink, margin: 0, valign: "top", fit: "shrink", ...o });
  const label = (slide: Slide, body: string, x: number, y: number, w: number, o: Record<string, unknown> = {}) => text(slide, body, x, y, w, 0.35, { fontSize: 14, bold: true, color: C.accent, valign: "middle", ...o });
  const linked = (slide: Slide, body: string, url: string | undefined, x: number, y: number, w: number, o: Record<string, unknown> = {}) =>
    text(slide, [{ text: body, options: url ? { hyperlink: { url }, color: (o.color as string) ?? C.accent } : {} }], x, y, w, 0.4, { bold: true, valign: "middle", ...o });
  const panel = (slide: Slide, x: number, y: number, w: number, h: number) => slide.addShape("rect", { x, y, w, h, fill: { color: C.soft } });

  /** A content slide: a small line with the lesson, the title, and at the foot the workshop and the page. */
  const add = (title: string, kicker = "") => {
    const slide = p.addSlide();
    if (!house) slide.background = { color: C.paper };
    // the line with the lesson stands above the title; where a template has its title at the very top, below it
    const at = !house ? 0.45 : house.title.top >= 0.75 ? house.title.top - 0.35 : Math.min(house.title.bottom, 1.75);
    if (kicker) text(slide, kicker, M, at, W - 2 * M, 0.3, { fontSize: 14, bold: true, color: C.accent, valign: "middle" });
    text(slide, title, M, 0.8, W - 2 * M, 1.0, { objectName: "dpek-title", fontSize: 30, bold: true, color: C.navy });
    if (!house) {
      text(slide, s.title, M, 7.02, 8, 0.25, { fontSize: 11, color: C.mute, valign: "middle" });
      slide.slideNumber = { x: W - M - 0.6, y: 7.02, w: 0.6, h: 0.25, fontFace: FONT, fontSize: 11, color: C.mute, align: "right" };
    }
    return slide;
  };
  /** The first and the last slide: the dark one. */
  const cover = (title: string) => {
    const slide = p.addSlide();
    if (!house) slide.background = { color: C.navy };
    else if (!house.ownCover) slide.background = { color: C.ink };
    text(slide, title, M, 1.6, W - 2 * M, 1.2, { objectName: "dpek-cover", fontSize: 44, bold: true, color: C.white, valign: "bottom" });
    return slide;
  };
  const onCover = house?.ownCover ? C.ink : C.white;

  /** The picture whole inside its box, at the top of it, never stretched, with a thin frame. */
  const picture = (slide: Slide, pic: Picture, x: number, y: number, w: number, h: number) => {
    const size = imageSize(pic.file);
    const scale = Math.min(w / size.width, h / size.height, 1 / 80); // a small crop is not blown up
    const at = { x, y, w: size.width * scale, h: size.height * scale };
    slide.addImage({ path: pic.file, altText: pic.alt, ...at });
    slide.addShape("rect", { ...at, fill: { type: "none" }, line: { color: C.line, width: 0.75 } });
    return at.h;
  };
  const row = (slide: Slide, d: Diagram, y: number, h: number) => {
    const gap = 0.5;
    const w = Math.min(3, (W - 2 * M - gap * (d.nodes.length - 1)) / d.nodes.length);
    d.nodes.forEach((n, i) => {
      const x = M + i * (w + gap);
      const on = d.at === i;
      slide.addText(n, { shape: "rect", x, y, w, h, fontFace: FONT, fontSize: 16, bold: true, align: "center", valign: "middle", color: on ? C.white : C.ink, fill: { color: on ? C.navy : C.white }, line: { color: on ? C.navy : C.accent, width: 1 }, margin: 4, fit: "shrink" });
      if (i) slide.addShape("line", { x: x - gap + 0.05, y: y + h / 2, w: gap - 0.1, h: 0, line: { color: C.mute, width: 1.5, endArrowType: "triangle" } });
    });
  };
  /** A table with a dark head and thin lines, as wide as asked; the first column stands out. */
  const table = (slide: Slide, head: string[], rows: string[][], x: number, y: number, w: number, cols: number[], fontSize = 15) => {
    const total = cols.reduce((a, b) => a + b, 0);
    const border = [{ type: "none" as const }, { type: "none" as const }, { type: "solid" as const, pt: 0.75, color: C.line }, { type: "none" as const }] as [object, object, object, object];
    slide.addTable(
      [
        head.map((c) => ({ text: c, options: { bold: true, color: C.white, fill: { color: C.navy } } })),
        ...rows.map((r) => r.map((c, i) => ({ text: c, options: { bold: i === 0, color: C.ink, fill: { color: C.white }, border } }))),
      ] as Parameters<Slide["addTable"]>[0],
      { x, y, w, colW: cols.map((c) => (c / total) * w), fontFace: FONT, fontSize, valign: "middle", margin: [0.06, 0.1, 0.06, 0.1] },
    );
  };
  const route = (at?: number): Diagram => ({ nodes: s.lessons.map((l) => `${l.nr} · ${l.title}`), ...(at === undefined ? {} : { at }) });

  /** Keywords below each other: large, with air, numbered where the order counts. */
  const points = (slide: Slide, items: string[], x: number, y: number, w: number, h: number, o: { numbered?: boolean; fontSize?: number } = {}) =>
    text(slide, items.map((v, i) => ({ text: v, options: { bullet: o.numbered ? { type: "number" as const, indent: 26 } : { indent: 18 }, breakLine: i < items.length - 1, paraSpaceAfter: 10 } })), x, y, w, h, { fontSize: o.fontSize ?? 22 });

  // the first slide is the title and nothing else
  const open = cover(/^workshop\b/i.test(s.title) ? s.title : `Workshop: ${s.title}`);
  open.addNotes(s.goal || s.title);

  if (s.ours && s.ours.rows.length) {
    const ours = add(t.ours);
    table(ours, s.ours.head, s.ours.rows.slice(0, 8), M, TOP, W - 2 * M, s.ours.head.map((_h, i) => (i === 0 ? 3 : 4.4)), 18);
    ours.addNotes([s.ours.idea, section(t.ours.toUpperCase(), s.ours.rows.map((r) => r.join(" · ")))].filter(Boolean).join("\n\n"));
  }

  const plan = add(t.plan);
  // a lesson is one line of the programme: its explanation and discussion are in the run sheet
  const lines = s.slots.filter((x) => x.nr || x.kind === "pause" || x === s.slots[0] || x === s.slots[s.slots.length - 1]);
  table(plan, [t.time, t.part, ""], lines.map((x) => [x.from, x.what, `${x.minutes} min`]), M, TOP, W - 2 * M, [1.4, 9, 1.4], lines.length > 9 ? 14 : 18);
  plan.addNotes(section(t.plan.toUpperCase(), s.slots.map((x) => `${x.from} ${x.what} (${x.minutes} min)`)));

  // how to find the way: the pages of this series as the wiki shows them, each number where it is on the page
  const wiki = add(t.wiki);
  const shown = s.lessons.find((l) => l.extra && l.solution) ?? s.lessons.find((l) => l.extra) ?? s.lessons[0];
  const S = SECTIONS[s.lang];
  const guide: { words: string; key: string }[] = [
    { words: t.start, key: "start" },
    { words: t.openLesson, key: "lesson" },
    { words: t.doSteps, key: "steps" },
    ...(shown.extra ? [{ words: t.doExtra, key: "extra" }] : []),
    ...(shown.extra?.answer ? [{ words: t.findAnswer, key: "answer" }] : []),
    ...(shown.solution ? [{ words: t.findSolution, key: "solution" }] : []),
  ];
  const mark = (key: string, x: number, y: number) => {
    const n = guide.findIndex((g) => g.key === key) + 1;
    if (n) wiki.addText(String(n), { shape: "ellipse", x, y, w: 0.34, h: 0.34, fontFace: FONT, fontSize: 13, bold: true, align: "center", valign: "middle", color: C.white, fill: { color: C.accent }, margin: 0 });
  };
  guide.forEach((g, k) => {
    const y = TOP + k * 0.68;
    mark(g.key, M, y + 0.03);
    text(wiki, g.words, M + 0.55, y, 4.4, 0.4, { fontSize: 19, valign: "middle" });
  });
  const wx = 6.1;
  const tree = 2.5;
  const high = BOTTOM - TOP;
  wiki.addShape("rect", { x: wx, y: TOP, w: W - M - wx, h: high, fill: { color: C.white }, line: { color: C.line, width: 1 } });
  panel(wiki, wx, TOP, tree, high);
  const entry = (words: string, url: string | undefined, y: number, on: boolean, inset: number) =>
    linked(wiki, words.length > 26 ? `${words.slice(0, 24)}...` : words, url, wx + 0.55 + inset, y, tree - 0.6 - inset, { fontSize: 12, bold: on, color: on ? C.accent : C.ink });
  entry(s.title, s.url, TOP + 0.15, false, 0);
  mark("start", wx + 0.12, TOP + 0.18);
  const listed = s.lessons.slice(0, 7);
  listed.forEach((l, k) => {
    const y = TOP + 0.6 + k * 0.42;
    entry(`${l.nr} · ${l.title}`, l.url, y, l === shown, 0.15);
    if (l === shown) mark("lesson", wx + 0.12, y + 0.03);
  });
  if (s.guideUrl) entry(t.guide, s.guideUrl, TOP + 0.6 + listed.length * 0.42, false, 0.15);
  const px = wx + tree + 0.65;
  const pw = W - M - px - 0.25;
  text(wiki, `${shown.nr} · ${shown.title}`, px, TOP + 0.15, pw, 0.4, { fontSize: 17, bold: true, color: C.navy, valign: "middle" });
  const parts: { words: string; key?: string; box?: boolean }[] = [
    { words: S.theory },
    ...Array.from({ length: Math.min(shown.steps, 6) }, (_x, k) => ({ words: `${S.step} ${k + 1}`, ...(k === 0 ? { key: "steps" } : {}) })),
    ...(shown.extra ? [{ words: S.extra, key: "extra" }] : []),
    ...(shown.extra?.answer ? [{ words: `▸ ${t.answerRow}`, key: "answer", box: true }] : []),
    ...(shown.solution ? [{ words: t.solutionRow, key: "solution", box: true }] : []),
  ];
  const each = Math.min(0.44, (high - 0.85) / parts.length);
  parts.forEach((part, k) => {
    const y = TOP + 0.7 + k * each;
    if (part.box) wiki.addShape("rect", { x: px, y, w: pw, h: each - 0.07, fill: { color: C.soft } });
    text(wiki, part.words, px + (part.box ? 0.12 : 0), y, pw - 0.2, each - 0.07, { fontSize: 14, valign: "middle" });
    if (part.key) mark(part.key, px - 0.47, y + (each - 0.07 - 0.34) / 2);
  });
  wiki.addNotes(section(t.wiki.toUpperCase(), guide.map((g, k) => `${k + 1}. ${g.words}`)));

  s.lessons.forEach((l, i) => {
    const n = notesOf(s, l.nr);
    const x = s.text.lessons.find((y) => y.nr === l.nr)!;
    const kicker = (what: string) => `${t.lesson} ${l.nr} · ${what}`;

    const build = add(`${t.build}: ${l.title}`, kicker(`${l.minutes} ${t.min}`));
    points(build, x.result, M, TOP, l.result ? 4.6 : 11, 4.4);
    if (l.result) picture(build, l.result, 5.8, TOP, W - 5.8 - M, BOTTOM - TOP);
    build.addNotes([section(t.say, n.say), l.builds].filter(Boolean).join("\n\n"));

    const th = l.theory;
    if (th.concepts.length) {
      const theory = add(t.theory, kicker(l.title));
      const code = th.hard?.code ? th.hard.code.split("\n").slice(0, 8).join("\n") : "";
      const wide = code ? 6.6 : W - 2 * M;
      const step = Math.min(0.95, (BOTTOM - TOP) / th.concepts.length);
      th.concepts.forEach((c, k) => {
        const y = TOP + k * step;
        text(theory, c.name, M, y, 1.9, step - 0.15, { bold: true, fontSize: 22, color: C.accent });
        text(theory, x.concepts.find((q) => q.name === c.name)?.what ?? "", M + 2, y, wide - 2, step - 0.15, { fontSize: 22 });
      });
      if (code) {
        const at = M + wide + 0.4;
        const w = W - M - at;
        panel(theory, at, TOP, w, 3.4);
        label(theory, th.hard!.title, at + 0.3, TOP + 0.25, w - 0.6, { fontSize: 16 });
        text(theory, code, at + 0.3, TOP + 0.85, w - 0.6, 2.3, { fontFace: "Consolas", fontSize: 15 });
      }
      theory.addNotes([th.idea, section(t.theory.toUpperCase(), th.concepts.map((c) => `${c.name}: ${c.what}${c.where ? ` (${c.where})` : ""}`)), th.hard ? `${th.hard.title.toUpperCase()}\n${th.hard.text}` : ""].filter(Boolean).join("\n\n"));
    }

    const fits = add(t.fits, kicker(l.title));
    row(fits, l.diagram ?? route(i), TOP, 0.75);
    if (l.screens.length) {
      const w = l.screens.length === 2 ? (W - 2 * M - 0.5) / 2 : W - 2 * M;
      l.screens.forEach((pic, k) => picture(fits, pic, M + k * (w + 0.5), 3.4 + down, w, 3.2 - down));
      fits.addNotes(section(t.here.toUpperCase(), l.screens.map((pic) => pic.alt)));
    }

    const task = add(`${t.task}: ${l.title}`, kicker(`${l.minutes} ${t.min}`));
    const right = 7.4;
    points(task, x.steps, M, TOP, right - M - 0.5, 3.7, { numbered: true });
    linked(task, t.open, l.url, M, 6.1, 6, { fontSize: 20 });
    const boxes = [{ head: t.done, body: x.done }, ...(l.extra ? [{ head: t.early, body: [x.extra] }] : [])];
    const tall = boxes.length === 2 ? 2.1 : 3;
    boxes.forEach((b, k) => {
      const y = TOP + k * (tall + 0.25);
      panel(task, right, y, W - M - right, tall);
      label(task, b.head, right + 0.3, y + 0.2, W - M - right - 0.6, { fontSize: 16 });
      points(task, b.body, right + 0.3, y + 0.65, W - M - right - 0.6, tall - 0.8, { fontSize: 20 });
    });
    task.addNotes([section(t.done.toUpperCase(), [l.doneWhen]), section(t.half, n.halfway), section(t.stuck, n.trouble), l.extra ? section(t.early.toUpperCase(), [l.extra.question]) : "", n.extra ? section(t.extra, [n.extra]) : ""].filter(Boolean).join("\n\n"));

    const talk = add(t.talk, kicker(l.title));
    text(talk, n.question, M, TOP, W - 2 * M, 0.6, { fontSize: 26 });
    if (l.solution) {
      panel(talk, M, 3.4, 6.2, 1.6);
      label(talk, t.late, M + 0.3, 3.65, 5.6, { fontSize: 16 });
      linked(talk, t.get, l.solution.url, M + 0.3, 4.15, 5.6, { fontSize: 22 });
    }
    const next = s.lessons[i + 1];
    if (next) linked(talk, `${t.then}: ${next.nr} · ${next.title}`, next.url, M, 6.1, W - 2 * M);
    talk.addNotes([section(t.answer, [n.answer]), l.solution ? section(t.late.toUpperCase(), [l.solution.how]) : ""].filter(Boolean).join("\n\n"));
  });

  const close = cover(t.close);
  text(close, s.text.closing.map((c, i) => `${i + 1}.  ${c.question}`).join("\n"), M, 3.1, W - 2 * M, 1.8, { objectName: "dpek-sub", fontSize: 22, color: onCover });
  linked(close, t.series, s.url, M, 5.9, 5, { color: house?.ownCover ? C.accent : C.bright });
  close.addNotes([section(t.answer, s.text.closing.map((c, i) => `${i + 1}. ${c.answer}`)), t.feedback].join("\n\n"));

  return pack(await JSZip.loadAsync((await p.write({ outputType: "nodebuffer" })) as Buffer));
}
