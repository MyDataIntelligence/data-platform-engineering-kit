// The PowerPoint of a workshop session: an opening slide, how the team works, the programme, five slides a lesson
// (what we build, the theory in short, how it fits, the assignment, the discussion) and a closing slide, with the facilitator's notes under each. Text, pictures and links come from the wiki;
// the steps stay there. Every text is an ordinary text box, so the facilitator can change the deck.
import * as pptx from "pptxgenjs";
import { imageSize } from "./png.js";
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
  nl: { build: "Resultaat", theory: "De theorie in het kort", fits: "Zo hangt het samen", here: "Hier werk je", ours: "Zo werkt het bij ons", plan: "Programma", time: "Tijd", part: "Onderdeel", task: "Opdracht", read: "Voer de stappen op de wiki uit", open: "Open de les op de wiki", done: "Klaar als", early: "Eerder klaar", talk: "Bespreken", late: "Niet op tijd klaar", get: "Download de uitwerking op de wiki", then: "Hierna", series: "De workshop op de wiki", guide: "Handleiding", close: "Samenvatting en vragen", feedback: "Klopt er iets niet op de wiki? Meld het, dan passen we het aan.", say: "VERTEL", half: "HALVERWEGE", stuck: "WAAR HET VASTLOOPT", answer: "ANTWOORD", extra: "ANTWOORD OP DE EXTRA OPDRACHT", min: "minuten", lesson: "Les" },
  en: { build: "Result", theory: "The theory in short", fits: "How it fits together", here: "Where you work", ours: "How we work", plan: "Programme", time: "Time", part: "Part", task: "Assignment", read: "Do the steps on the wiki", open: "Open the lesson on the wiki", done: "Done when", early: "Done early", talk: "Discuss", late: "Not done in time", get: "Download the solution on the wiki", then: "Next", series: "The workshop on the wiki", guide: "Guide", close: "Summary and questions", feedback: "Is something wrong on the wiki? Report it and we fix it.", say: "SAY", half: "HALFWAY", stuck: "WHERE IT GETS STUCK", answer: "ANSWER", extra: "ANSWER TO THE EXTRA ASSIGNMENT", min: "minutes", lesson: "Lesson" },
} as const;

/** At most `max` characters, cut after a sentence or a word: a slide is read in seconds, the wiki has the rest. */
export function short(text: string, max: number): string {
  if ([...text].length <= max) return text;
  const part = [...text].slice(0, max).join("");
  const sentence = /^([\s\S]*[.!?])\s/.exec(part)?.[1];
  return sentence && sentence.length > max / 3 ? sentence : `${part.replace(/\s+\S*$/, "")}...`;
}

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

  const open = cover(s.title);
  text(open, short(s.goal, 260), M, 3.1, 9.5, 1.5, { objectName: "dpek-sub", fontSize: 20, color: onCover });
  linked(open, t.series, s.url, M, 5.9, 5, { color: house?.ownCover ? C.accent : C.bright });
  if (s.guideUrl) linked(open, t.guide, s.guideUrl, M + 5.5, 5.9, 4, { color: house?.ownCover ? C.accent : C.bright });

  if (s.ours && s.ours.rows.length) {
    const ours = add(t.ours);
    if (s.ours.idea) text(ours, short(s.ours.idea, 220), M, TOP - 0.2, W - 2 * M, 0.7);
    table(ours, s.ours.head, s.ours.rows.slice(0, 7).map((r) => r.map((c) => short(c, 120))), M, s.ours.idea ? TOP + 0.65 : TOP, W - 2 * M, s.ours.head.map((_h, i) => (i === 0 ? 2.4 : 4.6)));
    ours.addNotes(section(t.ours.toUpperCase(), s.ours.rows.map((r) => r.join(" · "))));
  }

  const plan = add(t.plan, `${s.slots[0].from} · ${totalOf(s.slots)} ${t.min}`);
  // a lesson is one line of the programme: its explanation and discussion are in the run sheet
  const lines = s.slots.filter((x) => x.nr || x.kind === "pause" || x === s.slots[0] || x === s.slots[s.slots.length - 1]);
  table(plan, [t.time, t.part, ""], lines.map((x) => [x.from, x.what, `${x.minutes} min`]), M, TOP - 0.1, W - 2 * M, [1.4, 9, 1.4], lines.length > 9 ? 13 : 16);
  plan.addNotes(section(t.plan.toUpperCase(), s.slots.map((x) => `${x.from} ${x.what} (${x.minutes} min)`)));

  s.lessons.forEach((l, i) => {
    const n = notesOf(s, l.nr);
    const kicker = (x: string) => `${t.lesson} ${l.nr} · ${x}`;

    const build = add(l.title, kicker(t.build));
    if (l.result) {
      text(build, short(l.builds, 260), M, TOP, 4.4, 4.4);
      picture(build, l.result, 5.6, TOP, W - 5.6 - M, BOTTOM - TOP);
    } else text(build, short(l.builds, 400), M, TOP, 10, 4, { fontSize: 20 });
    build.addNotes(section(t.say, n.say));

    const th = l.theory;
    if (th.concepts.length) {
      const theory = add(t.theory, kicker(l.title));
      const wide = th.hard ? 7.3 : W - 2 * M;
      if (th.idea) text(theory, short(th.idea, 200), M, TOP - 0.2, W - 2 * M, 0.7);
      const top = th.idea ? TOP + 0.65 : TOP;
      const where = th.concepts.some((c) => c.where);
      const nl = s.lang === "nl";
      table(theory, nl ? ["Begrip", "Wat het is", ...(where ? ["In deze les"] : [])] : ["Concept", "What it is", ...(where ? ["In this lesson"] : [])], th.concepts.map((c) => [c.name, short(c.what, 130), ...(where ? [short(c.where, 60)] : [])]), M, top, wide, where ? [1.3, 3.9, 2.2] : [1.3, 5], 14);
      if (th.hard) {
        const x = M + wide + 0.4;
        const w = W - M - x;
        panel(theory, x, top, w, BOTTOM - top);
        label(theory, th.hard.title, x + 0.25, top + 0.2, w - 0.5, { fontSize: 16 });
        text(theory, short(th.hard.text, 260), x + 0.25, top + 0.65, w - 0.5, th.hard.code ? 1.75 : 3, { fontSize: 14 });
        if (th.hard.code) text(theory, th.hard.code.split("\n").slice(0, 6).join("\n"), x + 0.25, top + 2.5, w - 0.5, BOTTOM - top - 2.7, { fontFace: "Consolas", fontSize: 13 });
      }
      theory.addNotes([section(t.theory.toUpperCase(), th.concepts.map((c) => `${c.name}: ${c.what}${c.where ? ` (${c.where})` : ""}`)), th.hard ? `${th.hard.title.toUpperCase()}\n${th.hard.text}` : ""].filter(Boolean).join("\n\n"));
    }

    const fits = add(t.fits, kicker(l.title));
    row(fits, l.diagram ?? route(i), TOP, 0.75);
    if (l.screens.length) {
      label(fits, t.here, M, 3.2 + down, 5);
      const w = l.screens.length === 2 ? (W - 2 * M - 0.5) / 2 : W - 2 * M;
      l.screens.forEach((pic, k) => {
        const x = M + k * (w + 0.5);
        const h = picture(fits, pic, x, 3.65 + down, w, 2.6 - down);
        text(fits, short(pic.alt, 110), x, 3.65 + down + h + 0.1, w, 0.45, { fontSize: 13, color: C.mute });
      });
    }

    const task = add(`${t.task}: ${l.title}`, kicker(`${l.minutes} ${t.min}`));
    text(task, t.read, M, TOP, 7, 0.4, { fontSize: 20 });
    linked(task, t.open, l.url, M, TOP + 0.5, 7, { fontSize: 20 });
    const half = (W - 2 * M - 0.4) / 2;
    const box = (head: string, body: string, x: number) => {
      panel(task, x, 3.4 + down, half, 2.7);
      label(task, head, x + 0.3, 3.65 + down, half - 0.6, { fontSize: 16 });
      text(task, short(body, 240), x + 0.3, 4.1 + down, half - 0.6, 1.9);
    };
    if (l.doneWhen) box(t.done, l.doneWhen, M);
    if (l.extra) box(t.early, l.extra.question, l.doneWhen ? M + half + 0.4 : M);
    task.addNotes([section(t.half, n.halfway), section(t.stuck, n.trouble), n.extra ? section(t.extra, [n.extra]) : ""].filter(Boolean).join("\n\n"));

    const talk = add(n.question, kicker(t.talk));
    if (l.solution) {
      panel(talk, M, 2.9, W - 2 * M, 2.2);
      label(talk, t.late, M + 0.3, 3.15, 8, { fontSize: 16 });
      text(talk, short(l.solution.how, 240), M + 0.3, 3.6, W - 2 * M - 0.6, 0.75);
      linked(talk, t.get, l.solution.url, M + 0.3, 4.45, 8);
    }
    const next = s.lessons[i + 1];
    if (next) linked(talk, `${t.then}: ${next.nr} · ${next.title}`, next.url, M, 6.1, W - 2 * M);
    talk.addNotes(section(t.answer, [n.answer]));
  });

  const close = cover(t.close);
  text(close, s.text.closing.map((c, i) => `${i + 1}.  ${c.question}`).join("\n\n"), M, 3.1, W - 2 * M, 2, { objectName: "dpek-sub", fontSize: 20, color: onCover });
  text(close, t.feedback, M, 5.35, W - 2 * M, 0.4, { fontSize: 16, color: onCover });
  linked(close, t.series, s.url, M, 5.9, 5, { color: house?.ownCover ? C.accent : C.bright });
  close.addNotes(section(t.answer, s.text.closing.map((c, i) => `${i + 1}. ${c.answer}`)));

  return pack(await JSZip.loadAsync((await p.write({ outputType: "nodebuffer" })) as Buffer));
}
