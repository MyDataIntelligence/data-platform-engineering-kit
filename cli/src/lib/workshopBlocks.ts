// The HTML blocks of a workshop page and its icons. The wiki has no style sheet, so each block carries its style in the
// page; a page uses these and no others, so all pages of a workshop look the same. The icons are PNGs in the wiki's
// .attachments: in a work folder a page says `icons/info.png`, on the wiki the address of the file (an <img> tag does not
// resolve `/.attachments/...` there, `![]()` does). The icons and their licence come from the skill (assets/icons.md).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { packRoot } from "./pack.js";

/** The style of each block, as the page has it. */
export const BLOCKS = {
  /** round one assignment */
  card: "border:1px solid rgba(128,128,128,.32);padding:12px 16px;margin:10px 0;",
  /** the text inside an assignment */
  body: "margin:14px 0 0 16px;",
  /** the green line: an expected result or a check */
  bar: "border-left:3px solid rgb(46,133,64);padding-left:12px;margin:12px 0;",
  /** the name of a route, with its icon */
  route: "margin:12px 0 6px;",
  /** round a fold inside an assignment */
  fold: "margin:8px 0 12px;",
} as const;

/** The address of each icon on the wiki, by its name. */
export type IconUrls = Record<string, string>;

/** The name an icon gets on the wiki. It ends in a version: another drawing gets another name. */
export const iconFile = (icon: string) => `dpek-lucide-${icon}-v1.png`;

const source = () => readFileSync(join(packRoot(), "skills", "workshop", "assets", "icons.md"), "utf8").replace(/\r\n/g, "\n");

/** The names of the icons: the sections of assets/icons.md with a PNG in them, so a new icon is added there only. */
export const iconNames = (): string[] => [...source().matchAll(/^## ([a-z0-9-]+)\n(?:(?!^## )[\s\S])*?^```base64$/gm)].map((m) => m[1]);

export function iconPng(icon: string): Buffer {
  const block = new RegExp(`^## ${icon}\\n[\\s\\S]*?\`\`\`base64\\n([\\s\\S]*?)\`\`\``, "m").exec(source())?.[1];
  if (!block) throw new Error(`no icon ${icon} in the workshop skill`);
  return Buffer.from(block.replace(/\s+/g, ""), "base64");
}

/** The licence of the icons, as the comment that ends a page with an icon. */
export const iconLicence = (): string => /^<!-- Lucide[\s\S]*?-->/m.exec(source())![0];

const LICENCE = /\n*<!-- Lucide icons[\s\S]*?-->[ \t]*/g;
const LOCAL = /(<img\b[^>]*?\bsrc=")icons\/([a-z0-9-]+)\.png(")/g;
/** An icon on the wiki, under dpek's name or the one a team gave it: `...%2Fdbt-lucide-info-v1.png&amp;download=...`. */
const LIVE = /(<img\b[^>]*?\bsrc=")([^"]*?lucide-([a-z0-9-]+?)(?:-v\d+)?\.png[^"]*)(")/g;

/** The names after `icons/` in the images of a page, each once. */
export const iconsIn = (md: string): string[] => [...new Set([...md.matchAll(LOCAL)].map((m) => m[2]))];

/** The page as the wiki gets it: each icon with a known address points there, and the licence ends the page. */
export function withIcons(md: string, urls: IconUrls): string {
  if (!iconsIn(md).length) return md;
  const page = md.replace(LOCAL, (all, before: string, name: string, after: string) => (urls[name] ? `${before}${urls[name]}${after}` : all));
  return `${page.replace(LICENCE, "").replace(/\s+$/, "")}\n\n${iconLicence()}\n`;
}

/** The page of the wiki as a work folder has it: `icons/<name>.png`, no licence; and the addresses the icons had. */
export function withoutIcons(live: string): { md: string; urls: IconUrls } {
  const urls: IconUrls = {};
  const known = new Set(iconNames());
  const md = live.replace(LIVE, (all, before: string, url: string, name: string, after: string) => {
    // a drawing of the team that dpek does not have keeps its address
    if (!known.has(name)) return all;
    urls[name] ??= url;
    return `${before}icons/${name}.png${after}`;
  });
  return { md: Object.keys(urls).length ? `${md.replace(LICENCE, "").replace(/\s+$/, "")}\n` : live, urls };
}
