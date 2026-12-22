// A screenshot made ready to show: names covered, one frame, cropped. It always starts from the original, which stays on
// this PC as <id>.orig.png. Used by dpek workshop mark and dpek demo mark.
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { DpekError } from "./errors.js";
import * as P from "./png.js";

export interface Marked {
  original: string;
  width: number;
  height: number;
  kb: number;
}

/** `file`: the PNG; `name`: what the messages call it. */
export function markShot(file: string, name: string, o: { masks: string[]; boxes: string[]; crop?: string }): Marked {
  const original = file.replace(/\.png$/, ".orig.png");
  if (!existsSync(original) && !existsSync(file)) throw new DpekError(`${name} is not there yet: save the screenshot as ${file} first`);
  if (o.boxes.length > 1) throw new DpekError("one frame per screenshot (--box once): two frames make the reader choose; split it into two screenshots");
  if (!o.masks.length && !o.boxes.length && o.crop === undefined) throw new DpekError("what to do? --mask x,y,w,h (a name), --box x,y,w,h (where to click), --crop x,y,w,h");
  if (!existsSync(original)) copyFileSync(file, original);
  const img = P.readPng(readFileSync(original), name);
  for (const m of o.masks) P.cover(img, P.rectOf(m, img, "--mask"));
  if (o.boxes[0]) P.frame(img, P.rectOf(o.boxes[0], img, "--box"), [0xe8, 0x59, 0x0c]);
  const done = o.crop !== undefined ? P.crop(img, P.rectOf(o.crop, img, "--crop")) : img;
  const png = P.writePng(done);
  writeFileSync(file, png);
  return { original, width: done.width, height: done.height, kb: Math.round(png.length / 1024) };
}
