// A small PNG reader and writer for screenshots: 8-bit RGB, RGBA, grey and palette images, not interlaced. Enough to crop
// a screenshot, cover a name with a solid box and draw one frame, with no image library (dpek has no native dependencies).
import { closeSync, openSync, readSync } from "node:fs";
import { deflateSync, inflateSync } from "node:zlib";
import { DpekError } from "./errors.js";

export interface Image {
  width: number;
  height: number;
  /** RGBA, 4 bytes a pixel, row by row */
  data: Buffer;
}

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const paeth = (a: number, b: number, c: number) => {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

/** Width and height of a PNG file, from its first bytes. */
export function imageSize(file: string): { width: number; height: number } {
  const head = Buffer.alloc(24);
  const fd = openSync(file, "r");
  try {
    readSync(fd, head, 0, 24, 0);
  } finally {
    closeSync(fd);
  }
  if (!head.subarray(0, 8).equals(SIGNATURE)) throw new DpekError(`${file} is not a PNG file`);
  return { width: head.readUInt32BE(16), height: head.readUInt32BE(20) };
}

/** The pixels of a PNG file as RGBA. A 16-bit or interlaced PNG is refused with what to do instead. */
export function readPng(file: Buffer, name = "the image"): Image {
  if (file.length < 8 || !file.subarray(0, 8).equals(SIGNATURE)) throw new DpekError(`${name} is not a PNG file`);
  let at = 8;
  let width = 0;
  let height = 0;
  let depth = 0;
  let type = 0;
  let interlace = 0;
  let palette: Buffer | undefined;
  let alpha: Buffer | undefined;
  const idat: Buffer[] = [];
  while (at < file.length) {
    const len = file.readUInt32BE(at);
    const kind = file.toString("latin1", at + 4, at + 8);
    const body = file.subarray(at + 8, at + 8 + len);
    if (kind === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      depth = body[8];
      type = body[9];
      interlace = body[12];
    } else if (kind === "PLTE") palette = body;
    else if (kind === "tRNS") alpha = body;
    else if (kind === "IDAT") idat.push(body);
    else if (kind === "IEND") break;
    at += 12 + len;
  }
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type as 0 | 2 | 3 | 4 | 6];
  if (depth !== 8 || !channels || interlace) throw new DpekError(`${name}: a ${depth}-bit${interlace ? " interlaced" : ""} PNG of colour type ${type} is not read here: save the screenshot as an ordinary 8-bit PNG`);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const rows = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = rows.subarray(y * stride, (y + 1) * stride);
    const up = y ? rows.subarray((y - 1) * stride, y * stride) : undefined;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? out[x - channels] : 0;
      const b = up ? up[x] : 0;
      const c = up && x >= channels ? up[x - channels] : 0;
      out[x] = (src[x] + (f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : f === 4 ? paeth(a, b, c) : 0)) & 0xff;
    }
  }
  const data = Buffer.alloc(width * height * 4);
  for (let i = 0, p = 0; i < width * height; i++, p += channels) {
    const o = i * 4;
    if (type === 6) rows.copy(data, o, p, p + 4);
    else if (type === 2) (data[o] = rows[p]), (data[o + 1] = rows[p + 1]), (data[o + 2] = rows[p + 2]), (data[o + 3] = 255);
    else if (type === 0) (data[o] = data[o + 1] = data[o + 2] = rows[p]), (data[o + 3] = 255);
    else if (type === 4) (data[o] = data[o + 1] = data[o + 2] = rows[p]), (data[o + 3] = rows[p + 1]);
    else {
      const k = rows[p];
      if (!palette || k * 3 + 2 >= palette.length) throw new DpekError(`${name}: a palette colour is missing`);
      (data[o] = palette[k * 3]), (data[o + 1] = palette[k * 3 + 1]), (data[o + 2] = palette[k * 3 + 2]), (data[o + 3] = alpha && k < alpha.length ? alpha[k] : 255);
    }
  }
  return { width, height, data };
}

function chunk(kind: string, body: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(kind, 4, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0);
  return Buffer.concat([head, body, crc]);
}

/** An RGBA PNG, each row with the filter that leaves the smallest sum (as most encoders do), compressed at level 9. */
export function writePng(img: Image): Buffer {
  const stride = img.width * 4;
  const raw = Buffer.alloc((stride + 1) * img.height);
  const cand = Array.from({ length: 5 }, () => Buffer.alloc(stride));
  for (let y = 0; y < img.height; y++) {
    const row = img.data.subarray(y * stride, (y + 1) * stride);
    const up = y ? img.data.subarray((y - 1) * stride, y * stride) : undefined;
    let best = 0;
    let bestSum = Infinity;
    for (let f = 0; f < 5; f++) {
      let sum = 0;
      for (let x = 0; x < stride; x++) {
        const a = x >= 4 ? row[x - 4] : 0;
        const b = up ? up[x] : 0;
        const c = up && x >= 4 ? up[x - 4] : 0;
        const v = (row[x] - (f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : f === 4 ? paeth(a, b, c) : 0)) & 0xff;
        cand[f][x] = v;
        sum += v < 128 ? v : 256 - v;
      }
      if (sum < bestSum) (bestSum = sum), (best = f);
    }
    raw[y * (stride + 1)] = best;
    cand[best].copy(raw, y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(img.width, 0);
  ihdr.writeUInt32BE(img.height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([SIGNATURE, chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** "x,y,w,h" in pixels of the image; refused when it does not lie inside the image. */
export function rectOf(text: string, img: Pick<Image, "width" | "height">, what: string): Rect {
  const n = text.split(",").map((s) => Number(s.trim()));
  if (n.length !== 4 || n.some((v) => !Number.isInteger(v) || v < 0)) throw new DpekError(`${what} '${text}' is x,y,width,height in whole pixels, e.g. 120,40,300,90`);
  const [x, y, w, h] = n;
  if (!w || !h || x + w > img.width || y + h > img.height) throw new DpekError(`${what} '${text}' does not lie inside the image (${img.width}×${img.height})`);
  return { x, y, w, h };
}

const fill = (img: Image, r: Rect, rgb: [number, number, number]) => {
  for (let y = r.y; y < r.y + r.h; y++)
    for (let x = r.x; x < r.x + r.w; x++) {
      const o = (y * img.width + x) * 4;
      (img.data[o] = rgb[0]), (img.data[o + 1] = rgb[1]), (img.data[o + 2] = rgb[2]), (img.data[o + 3] = 255);
    }
};

/** A solid box over the area: what is under it is gone from the pixels, not blurred. */
export const cover = (img: Image, r: Rect, rgb: [number, number, number] = [0, 0, 0]) => fill(img, r, rgb);

/** A frame of `thick` pixels just outside the area (inside where the image ends), so it never hides what it points at. */
export function frame(img: Image, r: Rect, rgb: [number, number, number], thick = 3): void {
  const x0 = Math.max(0, r.x - thick);
  const y0 = Math.max(0, r.y - thick);
  const x1 = Math.min(img.width, r.x + r.w + thick);
  const y1 = Math.min(img.height, r.y + r.h + thick);
  fill(img, { x: x0, y: y0, w: x1 - x0, h: Math.min(thick, y1 - y0) }, rgb);
  fill(img, { x: x0, y: Math.max(y0, y1 - thick), w: x1 - x0, h: Math.min(thick, y1 - y0) }, rgb);
  fill(img, { x: x0, y: y0, w: Math.min(thick, x1 - x0), h: y1 - y0 }, rgb);
  fill(img, { x: Math.max(x0, x1 - thick), y: y0, w: Math.min(thick, x1 - x0), h: y1 - y0 }, rgb);
}

/** The part of the image inside the area, as a new image. */
export function crop(img: Image, r: Rect): Image {
  const data = Buffer.alloc(r.w * r.h * 4);
  for (let y = 0; y < r.h; y++) img.data.copy(data, y * r.w * 4, ((r.y + y) * img.width + r.x) * 4, ((r.y + y) * img.width + r.x + r.w) * 4);
  return { width: r.w, height: r.h, data };
}
