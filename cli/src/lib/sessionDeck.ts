// The PowerPoint of a workshop session: an opening slide, four slides a lesson (what we build, how it fits, the assignment,
// the discussion) and a closing slide, with the facilitator's notes under each. Text, pictures and links come from the wiki;
// the steps stay there. Every text is an ordinary text box, so the facilitator can change the deck.
import * as pptx from "pptxgenjs";
import { imageSize } from "./png.js";
import { notesOf, totalOf, type Picture, type Session, type Diagram } from "./workshopSession.js";

// its types say CommonJS, its file for import is a module: the class is the default export either way
const Deck = (pptx as unknown as { default: new () => InstanceType<typeof pptx.default.default> }).default;

const C = { ink: "111614", mute: "53605A", yellow: "FFD84D", coral: "FF6B4A", blue: "1C4FD6", soft: "F3F6F4", line: "D5DDD9", white: "FFFFFF" };
const FONT = "Segoe UI";
const W = 13.333;
const M = 0.7;

const T = {
  nl: { build: "Dit bouw je", fits: "Zo hangt het samen", here: "Hier werk je", route: "De route van vandaag", task: "Opdracht", read: "Lees de wiki en voer de stappen uit", open: "Open de les op de wiki", done: "Klaar als", early: "Eerder klaar? Doe de extra opdracht", talk: "Bespreken", late: "Niet op tijd klaar?", get: "Download de uitwerking op de wiki", then: "Hierna", series: "Alles staat op de wiki", guide: "Handleiding", close: "Wat neem je mee?", feedback: "Klopt er iets niet op de wiki? Zeg het nu, dan passen we het aan.", say: "VERTEL", half: "HALVERWEGE", stuck: "WAAR HET VASTLOOPT", answer: "ANTWOORD", extra: "ANTWOORD OP DE EXTRA OPDRACHT", min: "minuten" },
  en: { build: "This is what you build", fits: "How it fits together", here: "This is where you work", route: "Today's route", task: "Assignment", read: "Read the wiki and do the steps", open: "Open the lesson on the wiki", done: "Done when", early: "Done early? Do the extra assignment", talk: "Discuss", late: "Not done in time?", get: "Download the solution on the wiki", then: "Next", series: "Everything is on the wiki", guide: "Guide", close: "What do you take with you?", feedback: "Is something wrong on the wiki? Say it now and we fix it.", say: "SAY", half: "HALFWAY", stuck: "WHERE IT GETS STUCK", answer: "ANSWER", extra: "ANSWER TO THE EXTRA ASSIGNMENT", min: "minutes" },
} as const;

/** At most `max` characters, cut after a sentence or a word: a slide is read in seconds, the wiki has the rest. */
export function short(text: string, max: number): string {
  if ([...text].length <= max) return text;
  const part = [...text].slice(0, max).join("");
  const sentence = /^([\s\S]*[.!?])\s/.exec(part)?.[1];
  return sentence && sentence.length > max / 3 ? sentence : `${part.replace(/\s+\S*$/, "")}...`;
}

const section = (head: string, lines: string[]) => (lines.filter(Boolean).length ? `${head}\n${lines.map((l) => `- ${l}`).join("\n")}` : "");

/** The deck as bytes. */
export async function deck(s: Session): Promise<Buffer> {
  const t = T[s.lang];
  const p = new Deck();
  p.layout = "LAYOUT_WIDE";
  p.title = s.title;
  p.theme = { headFontFace: FONT, bodyFontFace: FONT };
  type Slide = ReturnType<typeof p.addSlide>;

  const add = (title: string, background: string = C.white, kicker = "") => {
    const slide = p.addSlide();
    slide.background = { color: background };
    if (kicker) slide.addText(kicker, { x: M, y: 0.4, w: W - 2 * M, h: 0.4, fontFace: FONT, fontSize: 16, color: background === C.white ? C.mute : C.ink, margin: 0 });
    slide.addText(title, { x: M, y: 0.8, w: W - 2 * M, h: 1.1, fontFace: FONT, fontSize: 36, bold: true, color: C.ink, margin: 0, valign: "top", fit: "shrink" });
    return slide;
  };
  const text = (slide: Slide, body: string, x: number, y: number, w: number, h: number, o: Record<string, unknown> = {}) =>
    slide.addText(body, { x, y, w, h, fontFace: FONT, fontSize: 20, color: C.ink, margin: 0, valign: "top", fit: "shrink", ...o });
  const linked = (slide: Slide, label: string, url: string | undefined, x: number, y: number, w: number, o: Record<string, unknown> = {}) =>
    slide.addText([{ text: label, options: url ? { hyperlink: { url }, color: C.blue } : {} }], { x, y, w, h: 0.45, fontFace: FONT, fontSize: 20, bold: true, color: C.ink, margin: 0, valign: "middle", ...o });
  /** The picture whole inside its box, never stretched, with a thin frame. */
  const picture = (slide: Slide, pic: Picture, x: number, y: number, w: number, h: number) => {
    const size = imageSize(pic.file);
    const scale = Math.min(w / size.width, h / size.height, 1 / 80); // a small crop is not blown up
    const [iw, ih] = [size.width * scale, size.height * scale];
    const at = { x: x + (w - iw) / 2, y: y + (h - ih) / 2, w: iw, h: ih };
    slide.addImage({ path: pic.file, altText: pic.alt, ...at });
    slide.addShape("rect", { ...at, fill: { type: "none" }, line: { color: C.line, width: 1 } });
  };
  const row = (slide: Slide, d: Diagram, y: number, h: number) => {
    const gap = 0.55;
    const w = (W - 2 * M - gap * (d.nodes.length - 1)) / d.nodes.length;
    d.nodes.forEach((n, i) => {
      const x = M + i * (w + gap);
      const on = d.at === undefined || d.at === i;
      slide.addText(n, { shape: "rect", x, y, w, h, fontFace: FONT, fontSize: 18, bold: true, align: "center", valign: "middle", color: on ? C.white : C.ink, fill: { color: on ? C.blue : C.soft }, line: { color: on ? C.blue : C.line, width: 1 }, fit: "shrink" });
      if (i) slide.addShape("line", { x: x - gap + 0.06, y: y + h / 2, w: gap - 0.12, h: 0, line: { color: C.mute, width: 2, endArrowType: "triangle" } });
    });
  };
  const route = (at?: number): Diagram => ({ nodes: s.lessons.map((l) => `${l.nr} · ${l.title}`), ...(at === undefined ? {} : { at }) });

  const open = add(s.title, C.yellow, `${s.slots[0].from} · ${totalOf(s.slots)} ${t.min}`);
  text(open, short(s.goal, 260), M, 2.1, 9.5, 1.6, { fontSize: 24 });
  if (s.lessons.length <= 6) row(open, route(), 4.1, 1.2);
  linked(open, t.series, s.url, M, 6.2, 5);
  if (s.guideUrl) linked(open, t.guide, s.guideUrl, M + 5.5, 6.2, 4);
  open.addNotes(section(t.route.toUpperCase(), s.slots.map((x) => `${x.from} ${x.what} (${x.minutes} min)`)));

  s.lessons.forEach((l, i) => {
    const n = notesOf(s, l.nr);
    const kicker = (x: string) => `${s.lang === "nl" ? "Les" : "Lesson"} ${l.nr} · ${x}`;

    const build = add(l.title, C.white, kicker(t.build));
    if (l.result) {
      text(build, short(l.builds, 240), M, 2.1, 4.3, 4.4);
      picture(build, l.result, 5.4, 2.0, W - 5.4 - M, 4.8);
    } else text(build, short(l.builds, 400), M, 2.1, 10, 4, { fontSize: 24 });
    build.addNotes(section(t.say, n.say));

    const fits = add(t.fits, C.white, kicker(l.title));
    row(fits, l.diagram ?? route(i), 2.1, 1.1);
    if (l.screen) {
      text(fits, t.here, M, 3.7, 3, 0.4, { bold: true });
      text(fits, short(l.screen.alt, 160), M, 4.15, 3.6, 2.4, { fontSize: 18, color: C.mute });
      picture(fits, l.screen, 4.8, 3.7, W - 4.8 - M, 3.3);
    }
    const task = add(t.read, C.coral, kicker(`${t.task} · ${l.minutes} ${t.min}`));
    task.addShape("rect", { x: M, y: 2.1, w: W - 2 * M, h: 1, fill: { color: C.white } });
    task.addText([{ text: `${l.nr} · ${l.title}`, options: l.url ? { hyperlink: { url: l.url, tooltip: t.open }, color: C.ink } : {} }], { x: M + 0.3, y: 2.1, w: W - 2 * M - 0.6, h: 1, fontFace: FONT, fontSize: 28, bold: true, color: C.ink, margin: 0, valign: "middle", fit: "shrink" });
    const half = (W - 2 * M - 0.6) / 2;
    if (l.doneWhen) {
      text(task, t.done, M, 3.5, half, 0.4, { bold: true });
      text(task, short(l.doneWhen, 220), M, 4.1, half, 2.7, { fontSize: 26 });
    }
    if (l.extra) {
      text(task, t.early, M + half + 0.6, 3.5, half, 0.4, { bold: true });
      text(task, short(l.extra.question, 220), M + half + 0.6, 4.1, half, 2.7, { fontSize: 26 });
    }
    task.addNotes([section(t.half, n.halfway), section(t.stuck, n.trouble), n.extra ? section(t.extra, [n.extra]) : ""].filter(Boolean).join("\n\n"));

    const talk = add(n.question, C.white, kicker(t.talk));
    if (l.solution) {
      talk.addShape("rect", { x: M, y: 3.3, w: W - 2 * M, h: 2.3, fill: { color: C.soft }, line: { color: C.line, width: 1 } });
      text(talk, t.late, M + 0.3, 3.5, 8, 0.45, { bold: true, fontSize: 22 });
      linked(talk, t.get, l.solution.url, M + 0.3, 4.0, 8);
      text(talk, short(l.solution.how, 220), M + 0.3, 4.55, W - 2 * M - 0.6, 0.9, { fontSize: 18 });
    }
    const next = s.lessons[i + 1];
    if (next) linked(talk, `${t.then}: ${next.nr} · ${next.title}`, next.url, M, 6.2, W - 2 * M);
    talk.addNotes(section(t.answer, [n.answer]));
  });

  const close = add(t.close, C.yellow);
  text(close, s.text.closing.map((c, i) => `${i + 1}.  ${c.question}`).join("\n\n"), M, 2.1, W - 2 * M, 3, { fontSize: 24 });
  text(close, t.feedback, M, 5.4, W - 2 * M, 0.5, { fontSize: 18 });
  linked(close, t.series, s.url, M, 6.2, 5);
  close.addNotes(section(t.answer, s.text.closing.map((c, i) => `${i + 1}. ${c.answer}`)));

  return (await p.write({ outputType: "nodebuffer" })) as Buffer;
}
