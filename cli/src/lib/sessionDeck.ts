// The PowerPoint of a workshop session: the title, the programme, the structure of the workshop, how the team
// works, three slides a lesson (key concepts, assignment, discussion) and the end, with the facilitator's notes under each. Text, pictures and links come from the wiki;
// the steps stay there. Every text is an ordinary text box, so the facilitator can change the deck.
import * as pptx from "pptxgenjs";
import { imageSize } from "./png.js";
import { SECTIONS } from "./workshop.js";
import { pack } from "./sessionTemplate.js";
import JSZip from "jszip";
import { notesOf, type Picture, type Session } from "./workshopSession.js";

// its types say CommonJS, its file for import is a module: the class is the default export either way
export const Deck = (pptx as unknown as { default: new () => InstanceType<typeof pptx.default.default> }).default;

const OWN = { ink: "14213D", mute: "4D566A", navy: "0F1F3D", accent: "0B6E7C", bright: "5FD4E4", soft: "E9F3F4", line: "D5D9DC", white: "FFFFFF", paper: "F7F7F4", onNavy: "FFFFFF", mark: "0B6E7C", onMark: "FFFFFF" };
/** In the team's own PowerPoint every colour and font is one of its theme, and the background is its own. */
const HOUSE: typeof OWN = { ink: "tx1", mute: "tx1", navy: "accent1", accent: "accent1", bright: "bg1", soft: "bg2", line: "bg2", white: "bg1", paper: "bg1", onNavy: "bg1", mark: "accent1", onMark: "bg1" };

/** What the deck must know of the team's PowerPoint: where its title is, and whether it has a title slide of its own. */
export interface House {
  /** top and bottom of the title of a content slide, in inches of our size */
  title: { top: number; bottom: number };
  ownCover: boolean;
  /** its main colour is too light for letters or for white on it (yellow): then it is an area with dark letters */
  light: boolean;
}
/** The colours of a deck: dpek's own, or the theme of the team's PowerPoint. */
export const paletteOf = (house?: House): typeof OWN => (!house ? OWN : house.light ? { ...HOUSE, accent: "tx1", onNavy: "tx1", onMark: "tx1" } : HOUSE);
const W = 13.333;
const M = 0.7;
/** Where the slide ends, above the footer. */
const BOTTOM = 6.75;

const T = {
  nl: { theory: "Begrippen", plan: "Programma", wiki: "Opbouw van de workshop", start: "Startpagina: route en lessen", openLesson: "Les openen", doSteps: "Opdracht: stappen in volgorde", doExtra: "Extra opdracht: eerder klaar", findAnswer: "Antwoord: openklikken", findSolution: "Uitwerking: bestanden downloaden", answerRow: "Toon het antwoord", solutionRow: "Download de uitwerking", packRow: "Download het oefenpakket", time: "Tijd", part: "Onderdeel", task: "Opdracht", open: "Stappen op de wiki", done: "Eindresultaat", early: "Extra opdracht", talk: "Bespreking", late: "Uitwerking", get: "Download op de wiki", then: "Volgende les", guide: "Handleiding", close: "Einde workshop", feedback: "Klopt er iets niet op de wiki? Meld het, dan passen we het aan.", say: "VERTEL", half: "HALVERWEGE", stuck: "WAAR HET VASTLOOPT", answer: "ANTWOORD", extra: "ANTWOORD OP DE EXTRA OPDRACHT", min: "minuten", lesson: "Les" },
  en: { theory: "Key concepts", plan: "Programme", wiki: "Structure of the workshop", start: "Start page: route and lessons", openLesson: "Open a lesson", doSteps: "Assignment: steps in order", doExtra: "Extra assignment: done early", findAnswer: "Answer: click to open", findSolution: "Solution: download the files", answerRow: "Show the answer", solutionRow: "Download the solution", packRow: "Download the practice files", time: "Time", part: "Part", task: "Assignment", open: "Steps on the wiki", done: "End result", early: "Extra assignment", talk: "Discussion", late: "Solution", get: "Download on the wiki", then: "Next lesson", guide: "Guide", close: "End of the workshop", feedback: "Is something wrong on the wiki? Report it and we fix it.", say: "SAY", half: "HALFWAY", stuck: "WHERE IT GETS STUCK", answer: "ANSWER", extra: "ANSWER TO THE EXTRA ASSIGNMENT", min: "minutes", lesson: "Lesson" },
} as const;

const section = (head: string, lines: string[]) => (lines.filter(Boolean).length ? `${head}\n${lines.map((l) => `- ${l}`).join("\n")}` : "");

/** The deck as bytes; `house`: to be put in the team's own PowerPoint (lib/sessionTemplate.ts). */
export async function deck(s: Session, house?: House): Promise<Buffer> {
  const C = paletteOf(house);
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
    text(slide, title, M, 0.8, W - 2 * M, 1.0, { objectName: "dpek-title", fontSize: 30, bold: true, color: house ? C.ink : C.navy });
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
  /** A table with a dark head and thin lines, as wide as asked; the first column stands out. */
  const table = (slide: Slide, head: string[], rows: string[][], x: number, y: number, w: number, cols: number[], fontSize = 15) => {
    const total = cols.reduce((a, b) => a + b, 0);
    const border = [{ type: "none" as const }, { type: "none" as const }, { type: "solid" as const, pt: 0.75, color: C.line }, { type: "none" as const }] as [object, object, object, object];
    slide.addTable(
      [
        head.map((c) => ({ text: c, options: { bold: true, color: C.onNavy, fill: { color: C.navy } } })),
        ...rows.map((r) => r.map((c, i) => ({ text: c, options: { bold: i === 0, color: C.ink, fill: { color: C.white }, border } }))),
      ] as Parameters<Slide["addTable"]>[0],
      { x, y, w, colW: cols.map((c) => (c / total) * w), fontFace: FONT, fontSize, valign: "middle", margin: [0.06, 0.1, 0.06, 0.1] },
    );
  };
  /** Keywords below each other: large, with air, numbered where the order counts. */
  const points = (slide: Slide, items: string[], x: number, y: number, w: number, h: number, o: { numbered?: boolean; fontSize?: number } = {}) =>
    text(slide, items.map((v, i) => ({ text: v, options: { bullet: o.numbered ? { type: "number" as const, indent: 26 } : { indent: 18 }, breakLine: i < items.length - 1, paraSpaceAfter: 10 } })), x, y, w, h, { fontSize: o.fontSize ?? 22 });

  // the first slide is the title and nothing else
  const open = cover(/^workshop\b/i.test(s.title) ? s.title : `Workshop: ${s.title}`);
  open.addNotes(s.goal || s.title);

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
    if (n) wiki.addText(String(n), { shape: "ellipse", x, y, w: 0.34, h: 0.34, fontFace: FONT, fontSize: 13, bold: true, align: "center", valign: "middle", color: C.onMark, fill: { color: C.mark }, margin: 0 });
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
    linked(wiki, words.length > 26 ? `${words.slice(0, 24)}...` : words, url, wx + 0.55 + inset, y, tree - 0.6 - inset, { fontSize: 11, bold: on, color: on ? C.accent : C.ink });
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
  text(wiki, `${shown.nr} · ${shown.title}`, px, TOP + 0.15, pw, 0.4, { fontSize: 17, bold: true, color: house ? C.ink : C.navy, valign: "middle" });
  // the page as the reader sees it: where the steps fold, the download is under "Vooraf nodig", above the steps
  const download = shown.solution ? [{ words: shown.folded ? t.packRow : t.solutionRow, key: "solution", box: true }] : [];
  const parts: { words: string; key?: string; box?: boolean }[] = [
    { words: shown.folded ? S.before : S.theory },
    ...(shown.folded ? download : []),
    ...Array.from({ length: Math.min(shown.steps, 6) }, (_x, k) => ({ words: `${shown.folded ? "▸ " : ""}${shown.stepName} ${k + 1}`, ...(k === 0 ? { key: "steps" } : {}) })),
    ...(shown.extra ? [{ words: `${shown.folded ? "▸ " : ""}${S.extra}`, key: "extra" }] : []),
    ...(shown.extra?.answer ? [{ words: `▸ ${t.answerRow}`, key: "answer", box: true }] : []),
    ...(shown.folded ? [] : download),
  ];
  const each = Math.min(0.44, (high - 0.85) / parts.length);
  parts.forEach((part, k) => {
    const y = TOP + 0.7 + k * each;
    if (part.box) wiki.addShape("rect", { x: px, y, w: pw, h: each - 0.07, fill: { color: C.soft } });
    text(wiki, part.words, px + (part.box ? 0.12 : 0), y, pw - 0.2, each - 0.07, { fontSize: 14, valign: "middle" });
    if (part.key) mark(part.key, px - 0.47, y + (each - 0.07 - 0.34) / 2);
  });
  wiki.addNotes(section(t.wiki.toUpperCase(), guide.map((g, k) => `${k + 1}. ${g.words}`)));

  if (s.flow) {
    // the way of working: one box per step, large enough to talk about
    const flow = add(s.flow.title);
    const gap = 0.55;
    const steps = s.flow.steps;
    const w = (W - 2 * M - gap * (steps.length - 1)) / steps.length;
    const y = TOP + 0.7;
    const h = 1.9;
    steps.forEach((x, k) => {
      const at = M + k * (w + gap);
      const last = k === steps.length - 1;
      flow.addShape("rect", { x: at, y, w, h, fill: { color: last ? C.navy : C.white }, line: { color: last ? C.navy : C.mark, width: 1.25 } });
      text(flow, x.name, at + 0.12, y + 0.25, w - 0.24, x.detail ? 0.75 : h - 0.5, { fontSize: steps.length > 4 ? 17 : 20, bold: true, align: "center", valign: "middle", color: last ? C.onNavy : C.ink });
      if (x.detail) text(flow, x.detail, at + 0.12, y + 1.05, w - 0.24, 0.65, { fontSize: 15, align: "center", color: last ? C.onNavy : C.mute });
      if (k) flow.addShape("line", { x: at - gap + 0.06, y: y + h / 2, w: gap - 0.12, h: 0, line: { color: C.mute, width: 2, endArrowType: "triangle" } });
    });
    flow.addNotes(section(s.flow.title.toUpperCase(), s.flow.notes));
  }

  s.lessons.forEach((l, i) => {
    const n = notesOf(s, l.nr);
    const x = s.text.lessons.find((y) => y.nr === l.nr)!;
    const kicker = (what: string) => `${t.lesson} ${l.nr} · ${what}`;

    const start = [section(t.say, n.say), l.builds].filter(Boolean).join("\n\n");

    const th = l.theory;
    if (th.concepts.length) {
      const theory = add(t.theory, kicker(l.title));
      const code = th.hard?.code ? th.hard.code.split("\n").slice(0, 8).join("\n") : "";
      const wide = code ? 6.6 : W - 2 * M;
      const step = Math.min(0.95, (BOTTOM - TOP) / th.concepts.length);
      th.concepts.forEach((c, k) => {
        const y = TOP + k * step;
        text(theory, c.name, M, y, 2.4, step - 0.15, { bold: true, fontSize: 22, color: C.accent });
        text(theory, x.concepts.find((q) => q.name === c.name)?.what ?? "", M + 2.6, y, wide - 2.6, step - 0.15, { fontSize: 22 });
      });
      if (code) {
        const at = M + wide + 0.4;
        const w = W - M - at;
        panel(theory, at, TOP, w, 3.4);
        label(theory, th.hard!.title, at + 0.3, TOP + 0.25, w - 0.6, { fontSize: 16 });
        text(theory, code, at + 0.3, TOP + 0.85, w - 0.6, 2.3, { fontFace: "Consolas", fontSize: 15 });
      }
      theory.addNotes([start, th.idea, section(t.theory.toUpperCase(), th.concepts.map((c) => `${c.name}: ${c.what}${c.where ? ` (${c.where})` : ""}`)), th.hard ? `${th.hard.title.toUpperCase()}\n${th.hard.text}` : ""].filter(Boolean).join("\n\n"));
    }

    const task = add(`${t.task}: ${l.title}`, kicker(`${l.minutes} ${t.min}`));
    const right = 6.6;
    const room = W - M - right;
    points(task, x.steps, M, TOP, right - M - 0.5, 3.7, { numbered: true });
    linked(task, t.open, l.url, M, 6.2, 5, { fontSize: 20 });
    // the real screenshot above, what they must reach and the extra assignment below it
    const seen = l.picture ? picture(task, l.picture, right, TOP, room, 2.35 - down) : 0;
    const boxes = [{ head: t.done, body: x.done }, ...(l.extra ? [{ head: t.early, body: [x.extra] }] : [])];
    const y = seen ? TOP + seen + 0.3 : TOP;
    const wide = (room - 0.25 * (boxes.length - 1)) / boxes.length;
    const tall = Math.min(2.1, 6.6 - y);
    boxes.forEach((b, k) => {
      const at = right + k * (wide + 0.25);
      panel(task, at, y, wide, tall);
      label(task, b.head, at + 0.25, y + 0.15, wide - 0.5, { fontSize: 16 });
      points(task, b.body, at + 0.25, y + 0.6, wide - 0.5, tall - 0.7, { fontSize: 18 });
    });
    task.addNotes([th.concepts.length ? "" : start, section(t.done.toUpperCase(), [l.doneWhen]), section(t.half, n.halfway), section(t.stuck, n.trouble), l.extra ? section(t.early.toUpperCase(), [l.extra.question]) : "", n.extra ? section(t.extra, [n.extra]) : ""].filter(Boolean).join("\n\n"));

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
  close.addNotes(t.feedback);

  return pack(await JSZip.loadAsync((await p.write({ outputType: "nodebuffer" })) as Buffer));
}
