// The slides of the sprint review: per story a user notices three slides (now and later, how it looks in Fabric, what it
// means for you), and one slide for the rest. No technology on them; what dpek knows of the story is in the notes.
import JSZip from "jszip";
import { linkOf, shotFile, type Demo, type DemoStory, type Link } from "./demo.js";
import { join } from "node:path";
import { imageSize } from "./png.js";
import { Deck, paletteOf, type House } from "./sessionDeck.js";
import { pack } from "./sessionTemplate.js";

const T = {
  nl: { overview: "Wat is er nieuw", now: "Nu", later: "Straks", looks: "Zo ziet het eruit", means: "Wat betekent dit voor jou", benefit: "Dit levert het op", todo: "Dit moet jij doen", live: "Beschikbaar", also: "Ook gedaan", end: "Vragen", see: "Openen in Fabric", page: "Openen", story: "Story", state: "Status", ask: "Vraag aan de zaal: wat gaat hierdoor anders voor jullie?" },
  en: { overview: "What is new", now: "Now", later: "Later", looks: "How it looks", means: "What this means for you", benefit: "What it brings", todo: "What you do", live: "Available", also: "Also done", end: "Questions", see: "Open in Fabric", page: "Open", story: "Story", state: "State", ask: "Ask the room: what will be different for you?" },
} as const;

const W = 13.333;
const M = 0.7;
const BOTTOM = 6.75;

export async function demoDeck(d: Demo, folder: string, all: Link[], house?: House): Promise<Buffer> {
  const t = T[d.lang];
  const C = paletteOf(house);
  const FONT = house ? "+mn-lt" : "Segoe UI";
  const TOP = house ? Math.min(2.6, Math.max(2.1, house.title.bottom + 0.45)) : 2.1;
  const p = new Deck();
  p.layout = "LAYOUT_WIDE";
  p.title = d.title;
  if (!house) p.theme = { headFontFace: FONT, bodyFontFace: FONT };
  type Slide = ReturnType<typeof p.addSlide>;
  const text = (s: Slide, body: Parameters<Slide["addText"]>[0], x: number, y: number, w: number, h: number, o: Record<string, unknown> = {}) =>
    s.addText(body, { isTextBox: true, x, y, w, h, fontFace: FONT, fontSize: 24, color: C.ink, margin: 0, valign: "top", fit: "shrink", ...o });
  const cover = (title: string) => {
    const s = p.addSlide();
    if (!house) s.background = { color: C.navy };
    else if (!house.ownCover) s.background = { color: C.ink };
    text(s, title, M, 1.6, W - 2 * M, 1.2, { objectName: "dpek-cover", fontSize: 44, bold: true, color: C.white, valign: "bottom" });
    return s;
  };
  const add = (title: string, kicker = "") => {
    const s = p.addSlide();
    if (!house) s.background = { color: C.paper };
    const at = !house ? 0.45 : house.title.top >= 0.75 ? house.title.top - 0.35 : Math.min(house.title.bottom, 1.75);
    if (kicker) text(s, kicker, M, at, W - 2 * M, 0.3, { fontSize: 14, bold: true, color: C.accent, valign: "middle" });
    text(s, title, M, 0.8, W - 2 * M, 1.0, { objectName: "dpek-title", fontSize: 30, bold: true, color: house ? C.ink : C.navy });
    if (!house) {
      text(s, d.title, M, 7.02, 8, 0.25, { fontSize: 11, color: C.mute, valign: "middle" });
      s.slideNumber = { x: W - M - 0.6, y: 7.02, w: 0.6, h: 0.25, fontFace: FONT, fontSize: 11, color: C.mute, align: "right" };
    }
    return s;
  };
  const list = (s: Slide, items: string[]) =>
    text(s, items.map((v, i) => ({ text: v, options: { bullet: { indent: 20 }, breakLine: i < items.length - 1, paraSpaceAfter: 12 } })), M, TOP, W - 2 * M, BOTTOM - TOP, { fontSize: items.length > 7 ? 18 : 24 });
  const refs = (s: DemoStory) =>
    [`${t.story} ${s.id} · ${t.state}: ${s.facts.state}`, s.url, ...s.facts.prs.map((x) => `PR ${x.id} (${x.status}): ${x.title}\n${x.url}`), s.how].filter((x) => x?.trim()).join("\n");

  cover(d.title).addNotes(d.title);
  const shown = d.stories.filter((s) => s.users);
  const rest = d.stories.filter((s) => !s.users);
  if (shown.length > 1) list(add(t.overview), shown.map((s) => s.title));

  for (const s of shown) {
    const change = add(s.title);
    const gap = 0.8;
    const w = (W - 2 * M - gap) / 2;
    const h = 3.4;
    [
      { head: t.now, body: s.now, on: false },
      { head: t.later, body: s.later, on: true },
    ].forEach((b, i) => {
      const x = M + i * (w + gap);
      change.addShape("rect", { x, y: TOP, w, h, fill: { color: b.on ? C.navy : C.white }, line: { color: b.on ? C.navy : C.line, width: 1 } });
      text(change, b.head, x + 0.35, TOP + 0.3, w - 0.7, 0.4, { fontSize: 18, bold: true, color: b.on ? C.onNavy : C.accent, valign: "middle" });
      text(change, b.body, x + 0.35, TOP + 0.95, w - 0.7, h - 1.2, { fontSize: 28, color: b.on ? C.onNavy : C.ink });
    });
    change.addShape("line", { x: M + w + 0.15, y: TOP + h / 2, w: gap - 0.3, h: 0, line: { color: C.mute, width: 2.5, endArrowType: "triangle" } });
    change.addNotes(refs(s));

    // a slide per screenshot: the picture as large as it goes, below it what the user sees in it
    for (const x of (s.show ?? []).filter((y) => y.slide)) {
      const look = add(t.looks, s.title);
      const found = linkOf(x, all);
      const link = typeof found === "string" ? undefined : found;
      const file = join(folder, shotFile(x));
      const size = imageSize(file);
      const box = { w: W - 2 * M, h: BOTTOM - TOP - 0.65 };
      const scale = Math.min(box.w / size.width, box.h / size.height, 1 / 80); // a small crop is not blown up
      const at = { x: M + (box.w - size.width * scale) / 2, y: TOP, w: size.width * scale, h: size.height * scale };
      look.addImage({ path: file, altText: x.caption, ...at });
      look.addShape("rect", { ...at, fill: { type: "none" }, line: { color: C.line, width: 0.75 } });
      text(look, x.caption, M, BOTTOM - 0.45, W - 2 * M - 2.6, 0.45, { fontSize: 20, valign: "middle" });
      if (link) text(look, [{ text: x.url ? t.page : t.see, options: { hyperlink: { url: link.url }, color: C.accent } }], W - M - 2.5, BOTTOM - 0.45, 2.5, 0.45, { fontSize: 16, bold: true, align: "right", valign: "middle" });
      look.addNotes([x.point, link?.url].filter(Boolean).join("\n"));
    }

    const means = add(t.means, s.title);
    const rows = [
      { head: t.benefit, body: s.benefit },
      { head: t.todo, body: s.todo },
      { head: t.live, body: s.live },
    ];
    rows.forEach((r, i) => {
      const y = TOP + i * 1.4;
      if (i) means.addShape("line", { x: M, y: y - 0.2, w: W - 2 * M, h: 0, line: { color: C.line, width: 0.75 } });
      text(means, r.head, M, y, 3.6, 1.0, { fontSize: 20, bold: true, color: C.accent, valign: "middle" });
      text(means, r.body, M + 3.9, y, W - 2 * M - 3.9, 1.0, { fontSize: 28, valign: "middle" });
    });
    means.addNotes(t.ask);
  }
  if (rest.length) {
    const s = add(t.also);
    list(s, rest.map((x) => x.title));
    s.addNotes(rest.map(refs).join("\n\n"));
  }
  cover(t.end);
  return pack(await JSZip.loadAsync((await p.write({ outputType: "nodebuffer" })) as Buffer));
}
