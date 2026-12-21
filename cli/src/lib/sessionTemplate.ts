// The slides of a session in the team's own PowerPoint (team.yaml workshop.slides, or --template): its master, theme, logo
// and fonts stay, its example slides go, ours come in on its "title only" layout. A .pptx is a zip of XML, so this moves
// parts and their relations; nothing of the team's file is redrawn.
import JSZip from "jszip";
import { DpekError } from "./errors.js";

const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const CT = "application/vnd.openxmlformats-officedocument.presentationml";
/** The size our slides are drawn at, in EMU. */
const WIDE = { cx: 12192000, cy: 6858000 };

const attr = (tag: string, name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1] ?? "";
const rels = (xml: string) => [...xml.matchAll(/<Relationship\b[^>]*>/g)].map((m) => ({ tag: m[0], id: attr(m[0], "Id"), type: attr(m[0], "Type").split("/").pop()!, target: attr(m[0], "Target") }));
/** "../theme/theme1.xml" or "/ppt/theme/theme1.xml", seen from a folder below ppt/, as a path in the zip. */
const resolvePart = (from: string, target: string): string => {
  if (target.startsWith("/")) return target.slice(1);
  const parts = from.split("/").slice(0, -1);
  for (const p of target.split("/")) if (p === "..") parts.pop();
    else if (p !== ".") parts.push(p);
  return parts.join("/");
};
const relsOf = (part: string) => part.replace(/([^/]+)$/, "_rels/$1.rels");

/** Every size and place in a slide at `f` times itself: a template of 25.4 cm wide gets the slides that size. */
function scaled(xml: string, f: number): string {
  if (Math.abs(f - 1) < 0.001) return xml;
  const n = (v: string) => String(Math.round(Number(v) * f));
  return xml
    .replace(/<a:(off|chOff) x="(-?\d+)" y="(-?\d+)"\/>/g, (_a, t: string, x: string, y: string) => `<a:${t} x="${n(x)}" y="${n(y)}"/>`)
    .replace(/<a:(ext|chExt) cx="(\d+)" cy="(\d+)"\/>/g, (_a, t: string, x: string, y: string) => `<a:${t} cx="${n(x)}" cy="${n(y)}"/>`)
    .replace(/\bsz="(\d+)"/g, (_a, v: string) => `sz="${Math.round((Number(v) * f) / 100) * 100}"`)
    .replace(/<a:ln w="(\d+)"/g, (_a, v: string) => `<a:ln w="${n(v)}"`);
}

/** A box of ours becomes a placeholder of the template's layout: its place, font and colour, only our words. */
const asPlaceholder = (xml: string, name: string, type: string): string =>
  xml.replace(new RegExp(`<p:sp><p:nvSpPr><p:cNvPr id="(\\d+)" name="${name}"[\\s\\S]*?</p:sp>`), (sp, id: string) => {
    const paragraphs = [...sp.matchAll(/<a:p>([\s\S]*?)<\/a:p>/g)].map((p) => [...p[1].matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map((m) => m[1]).join("")).filter(Boolean);
    const body = paragraphs.map((w) => `<a:p><a:r><a:rPr lang="nl-NL"/><a:t>${w}</a:t></a:r></a:p>`).join("");
    return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${type} ${id}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="${type}"${type === "subTitle" ? ' idx="1"' : ""}/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr><a:normAutofit/></a:bodyPr><a:lstStyle/>${body}</p:txBody></p:sp>`;
  });

interface Layout {
  part: string;
  master: string;
  type: string;
  title: string;
  sub: boolean;
  xml: string;
}

async function layoutsOf(t: JSZip): Promise<{ content: Layout; cover?: Layout }> {
  const read = (p: string) => t.file(p)!.async("string");
  const masters = rels(await read("ppt/_rels/presentation.xml.rels")).filter((r) => r.type === "slideMaster").map((r) => resolvePart("ppt/presentation.xml", r.target));
  const all: Layout[] = [];
  for (const master of masters)
    for (const r of rels(await read(relsOf(master))).filter((x) => x.type === "slideLayout")) {
      const part = resolvePart(master, r.target);
      const xml = await read(part);
      all.push({ part, master, xml, type: attr(/<p:sldLayout\b[^>]*>/.exec(xml)?.[0] ?? "", "type"), title: /<p:ph\b[^>]*type="(title|ctrTitle)"/.exec(xml)?.[1] ?? "", sub: /<p:ph\b[^>]*type="subTitle"[^>]*idx="1"/.test(xml) });
    }
  const content = all.find((l) => l.type === "titleOnly" && l.title === "title") ?? all.find((l) => l.type === "obj" && l.title === "title") ?? all.find((l) => l.title === "title") ?? all[0];
  if (!content) throw new DpekError("the PowerPoint has no slide layout");
  return { content, cover: all.find((l) => l.type === "title" && l.title === "ctrTitle" && l.sub) };
}

/** How well white is read on a colour (WCAG): 3 is the least for large letters. */
export function contrastWithWhite(hex: string): number {
  const [red, green, blue] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 1.05 / (0.2126 * red + 0.7152 * green + 0.0722 * blue + 0.05);
}

/** What the slides must fit in: where the title of the template stands, and whether it has a title slide of its own. */
export async function houseOf(template: Buffer, name: string): Promise<{ title: { top: number; bottom: number }; ownCover: boolean; light: boolean }> {
  const t = await openTemplate(template, name);
  const { content, cover } = await layoutsOf(t);
  const size = /<p:sldSz\b[^>]*>/.exec(await t.file("ppt/presentation.xml")!.async("string"))?.[0] ?? "";
  const inch = (v: string) => Number(v) / (Number(attr(size, "cy")) || WIDE.cy) * 7.5;
  const themeOf = rels(await t.file(relsOf(content.master))!.async("string")).find((r) => r.type === "theme");
  const theme = themeOf ? await t.file(resolvePart(content.master, themeOf.target))!.async("string") : "";
  const accent = /<a:accent1>\s*<a:srgbClr val="([0-9A-Fa-f]{6})"/.exec(theme)?.[1];
  const light = !!accent && contrastWithWhite(accent) < 3;
  // the title's place is in the layout, or else in its master
  for (const xml of [content.xml, await t.file(content.master)!.async("string")]) {
    const sp = [...xml.matchAll(/<p:sp>[\s\S]*?<\/p:sp>/g)].map((m) => m[0]).find((x) => /<p:ph\b[^>]*type="title"/.test(x));
    const box = sp && /<a:off x="-?\d+" y="(-?\d+)"\/>\s*<a:ext cx="\d+" cy="(\d+)"\/>/.exec(sp);
    if (box) return { title: { top: inch(box[1]), bottom: inch(box[1]) + inch(box[2]) }, ownCover: !!cover, light };
  }
  return { title: { top: 0.4, bottom: 1.7 }, ownCover: !!cover, light };
}

export async function openTemplate(bytes: Buffer, name: string): Promise<JSZip> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch {
    throw new DpekError(`${name} is not a .pptx or .potx file (an old .ppt or a file with a password cannot be used: save it as .pptx)`);
  }
  if (!zip.file("ppt/presentation.xml")) throw new DpekError(`${name} is not a PowerPoint file`);
  return zip;
}

/** The deck in the template: the bytes of a .pptx. */
export async function intoTemplate(template: Buffer, deckBytes: Buffer, name: string): Promise<Buffer> {
  const t = await openTemplate(template, name);
  const d = await JSZip.loadAsync(deckBytes);
  const read = (z: JSZip, p: string) => z.file(p)!.async("string");
  let pres = await read(t, "ppt/presentation.xml");
  const size = /<p:sldSz\b[^>]*>/.exec(pres)?.[0] ?? "";
  const [cx, cy] = [Number(attr(size, "cx")), Number(attr(size, "cy"))];
  if (!cx || Math.abs(cx / cy - WIDE.cx / WIDE.cy) > 0.02) throw new DpekError(`${name} is not widescreen (16:9): the slides of a session are; choose the widescreen version of the template`);
  const f = cx / WIDE.cx;

  // the layout with a title and room below it, and the title slide for the first and the last; its example slides go
  let presRels = await read(t, "ppt/_rels/presentation.xml.rels");
  const { content, cover } = await layoutsOf(t);

  const gone = Object.keys(t.files).filter((p) => /^ppt\/(slides|notesSlides|comments|tags)\//.test(p));
  for (const p of gone) t.remove(p);
  for (const p of Object.keys(t.files)) if (t.files[p].dir) delete t.files[p];
  presRels = presRels.replace(/<Relationship\b[^>]*?(?:\/>|><\/Relationship>)/g, (tag) => (attr(tag, "Type").endsWith("/slide") || attr(tag, "Type").endsWith("/tags") ? "" : tag));
  pres = pres
    .replace(/<p:sldIdLst\b[^>]*\/>|<p:sldIdLst\b[\s\S]*?<\/p:sldIdLst>/, "")
    .replace(/<p:custShowLst\b[\s\S]*?<\/p:custShowLst>/, "")
    .replace(/<p:custDataLst\b[\s\S]*?<\/p:custDataLst>/, "")
    .replace(/<p:ext\b[^>]*>(?:(?!<\/p:ext>)[\s\S])*<p14:sectionLst\b[\s\S]*?<\/p14:sectionLst>[\s\S]*?<\/p:ext>/, "")
    .replace(/<p:extLst>\s*<\/p:extLst>/, "");
  let types = await read(t, "[Content_Types].xml");
  types = types
    .replace(/<Override\b[^>]*\/>/g, (tag) => (/^\/ppt\/(slides|notesSlides|comments|tags)\//.test(attr(tag, "PartName")) ? "" : tag))
    .replace(`${CT}.template.main+xml`, `${CT}.presentation.main+xml`);
  const override = (part: string, type: string) => (types = types.replace("</Types>", `<Override PartName="/${part}" ContentType="${type}"/></Types>`));
  if (!/<Default\b[^>]*Extension="png"/i.test(types)) types = types.replace(/(<Types\b[^>]*>)/, '$1<Default Extension="png" ContentType="image/png"/>');
  const relate = (id: string, type: string, target: string) => (presRels = presRels.replace("</Relationships>", `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"/></Relationships>`));

  // the notes need a notes master; a template without one gets ours, with a theme of its own
  let notesMaster = rels(presRels).find((r) => r.type === "notesMaster")?.target;
  if (notesMaster) {
    notesMaster = resolvePart("ppt/presentation.xml", notesMaster);
    // a theme of its own: one it shares with the slides makes PowerPoint refuse the file once the order changes
    const own = await read(t, relsOf(notesMaster));
    const theme = rels(own).find((r) => r.type === "theme");
    if (theme) {
      t.file("ppt/theme/themeDpekNotes.xml", await read(t, resolvePart(notesMaster, theme.target)));
      t.file(relsOf(notesMaster), own.replace(theme.tag, theme.tag.replace(theme.target, "/ppt/theme/themeDpekNotes.xml")));
      override("ppt/theme/themeDpekNotes.xml", "application/vnd.openxmlformats-officedocument.theme+xml");
    }
  } else {
    notesMaster = "ppt/notesMasters/notesMasterDpek.xml";
    t.file(notesMaster, await read(d, "ppt/notesMasters/notesMaster1.xml"));
    t.file("ppt/theme/themeDpekNotes.xml", await read(d, "ppt/theme/theme1.xml"));
    t.file(relsOf(notesMaster), `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/theme" Target="../theme/themeDpekNotes.xml"/></Relationships>`);
    override(notesMaster, `${CT}.notesMaster+xml`);
    override("ppt/theme/themeDpekNotes.xml", "application/vnd.openxmlformats-officedocument.theme+xml");
    relate("rIdDpekNotes", "notesMaster", "notesMasters/notesMasterDpek.xml");
    pres = pres.replace("</p:sldMasterIdLst>", '</p:sldMasterIdLst><p:notesMasterIdLst><p:notesMasterId r:id="rIdDpekNotes"/></p:notesMasterIdLst>');
  }

  const slides = Object.keys(d.files).filter((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p)).sort((a, b) => Number(/\d+/.exec(a)![0]) - Number(/\d+/.exec(b)![0]));
  const ids: string[] = [];
  for (const [i, part] of slides.entries()) {
    let xml = scaled(await read(d, part), f);
    const outer = i === 0 || i === slides.length - 1;
    const layout = outer && cover ? cover : content;
    if (layout.title) xml = asPlaceholder(xml, "dpek-title", layout.title);
    // without a title slide of its own the first slide keeps our place and size, in the template's font and colours
    if (outer && cover) xml = asPlaceholder(asPlaceholder(xml, "dpek-cover", "ctrTitle"), "dpek-sub", "subTitle");
    t.file(part, xml);
    override(part, `${CT}.slide+xml`);
    let own = await read(d, relsOf(part));
    for (const r of rels(own)) {
      if (r.type === "slideLayout") own = own.replace(r.tag, r.tag.replace(r.target, `/${layout.part}`));
      if (r.type === "image") {
        const from = resolvePart(part, r.target);
        const to = `ppt/media/dpek-${from.split("/").pop()}`;
        t.file(to, await d.file(from)!.async("nodebuffer"));
        own = own.replace(r.tag, r.tag.replace(r.target, `/${to}`));
      }
      if (r.type === "notesSlide") {
        const note = resolvePart(part, r.target);
        t.file(note, await read(d, note));
        override(note, `${CT}.notesSlide+xml`);
        let noteRels = await read(d, relsOf(note));
        for (const n of rels(noteRels)) if (n.type === "notesMaster") noteRels = noteRels.replace(n.tag, n.tag.replace(n.target, `/${notesMaster}`));
        t.file(relsOf(note), noteRels);
      }
    }
    t.file(relsOf(part), own);
    relate(`rIdDpek${i + 1}`, "slide", part.replace(/^ppt\//, ""));
    ids.push(`<p:sldId id="${256 + i}" r:id="rIdDpek${i + 1}"/>`);
  }
  // the order of a presentation: masters, notes master, handout master, slides, size
  pres = pres.replace(/(<p:sldSz\b)/, `<p:sldIdLst>${ids.join("")}</p:sldIdLst>$1`);
  t.file("ppt/presentation.xml", pres);
  t.file("ppt/_rels/presentation.xml.rels", presRels);
  t.file("[Content_Types].xml", types);

  // what only the example slides used (their pictures, charts, embedded files) goes with them
  const keep = new Set<string>();
  const walk = async (rel: string, from: string) => {
    if (!t.file(rel)) return;
    keep.add(rel);
    for (const r of rels(await read(t, rel))) {
      if (/TargetMode="External"/.test(r.tag)) continue;
      const to = resolvePart(from, r.target);
      if (keep.has(to) || !t.file(to)) continue;
      keep.add(to);
      await walk(relsOf(to), to);
    }
  };
  await walk("_rels/.rels", "");
  for (const p of Object.keys(t.files)) if (!t.files[p].dir && !keep.has(p) && p !== "[Content_Types].xml") t.remove(p);
  return pack(t);
}

/** The zip without folder entries, which some cloud services refuse, and with the content types first, as Office writes it. */
export async function pack(zip: JSZip): Promise<Buffer> {
  const out = new JSZip();
  const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir);
  // pptxgenjs names a slide master per slide that is not there: a part that does not exist is not declared
  const types = (await zip.file("[Content_Types].xml")!.async("string")).replace(/<Override\b[^>]*\/>/g, (tag) => (zip.file(attr(tag, "PartName").slice(1)) ? tag : ""));
  zip.file("[Content_Types].xml", types);
  for (const n of [...names.filter((x) => x === "[Content_Types].xml"), ...names.filter((x) => x !== "[Content_Types].xml")]) out.file(n, await zip.file(n)!.async("nodebuffer"), { createFolders: false });
  return out.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}
