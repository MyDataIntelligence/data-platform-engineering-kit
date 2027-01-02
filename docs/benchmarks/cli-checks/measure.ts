import { appendFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { expect } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, type Route } from "./helpers.js";

export const candidate = process.env.SIDE === "candidate";
type C = ReturnType<typeof ctxFor>;
export const get = (match: RegExp, body: unknown): Route => ({ match, respond: () => ({ body }) });
export async function check(command: string, dir: string, routes: Route[], argv: string[],
    normalize: (out: string, calls: string[], peak: number) => unknown,
    run?: (c: C) => Promise<number>) {
  expect(["base","candidate"]).toContain(process.env.SIDE);
  for (const delay of [0,25,100]) {
    const f=fakeFetch(routes);
    let active=0, peak=0;
    const c=ctxFor(dir, async (...args) => {
      active++;
      peak=Math.max(peak,active);
      try {
        if(delay) await new Promise(resolve=>setTimeout(resolve,delay));
        return await f.fn(...args);
      } finally {active--;}
    });
    c.ctx.env.HOME=c.ctx.env.USERPROFILE=c.ctx.env.DPEK_HOME;
    c.ctx.env.DPEK_ADO_CACHE="0";
    c.ctx.env.DPEK_PARALLEL="15";
    c.ctx.now=()=>Date.parse("2026-12-29T02:15:00Z");
    for(let i=0;i<4;i++){
      f.calls.length=c.errs.length=c.lines.length=0;peak=0;
      const start=performance.now();
      const code=await (run ? run(c) : main(argv,c.ctx));
      const ms=performance.now()-start;
      expect(code,c.errs.join()).toBe(0);
      expect(active).toBe(0);
      expect(f.calls.every(r=>r.method==="GET")).toBe(true);
      const urls=f.calls.map(r=>r.url).sort();
      const output=c.lines.join("\n");
      const content=normalize(output,urls,peak);
      const hash=createHash("sha256").update(JSON.stringify([content,c.errs])).digest("hex");
      const row={delay,command,i,ms,hash,peak,bytes:Buffer.byteLength(output),calls:f.calls.length};
      if(i)appendFileSync(process.env.RECORD!,JSON.stringify(row)+"\n");
    }
  }
}
