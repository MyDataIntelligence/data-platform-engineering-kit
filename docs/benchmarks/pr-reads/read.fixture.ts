import { appendFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo } from "./helpers.js";

const head = "2".repeat(40);
const source = "refs/heads/feature/12-export";
const path = (i: number) => "/src/sample" + i + ".py";
const thread = (n: number) => ({ id: n + 4, threadContext: { filePath: path(n), rightFileStart: { line: 2 } }, comments: [{ id: 1, content: "Check " + n }] });
it("retains output and calls under simulated read delays", async () => {
  const { dir } = makeRepo();
  for (const delay of [0,25,100]) for (const files of [1,6]) for (const command of ["get","show"]) {
    const value = Array.from({length: files}, (_,i) => thread(i));
    value.push({...thread(0),id:55});
    const f = fakeFetch([
      { match: /pullrequests\/5\?/, respond: () => ({ body: { pullRequestId: 5, title: "Export", status: "active", sourceRefName: source, targetRefName: "refs/heads/main", lastMergeSourceCommit: { commitId: head } } }) },
      { match: /pullrequests\/5\/iterations\?/, respond: () => ({ body: { value: [{ id: 1, sourceRefCommit: { commitId: head }, commonRefCommit: { commitId: "1".repeat(40) } }] } }) },
      { match: /pullrequests\/5\/iterations\/1\/changes/, respond: () => ({ body: { changeEntries: value.slice(0,files).map(t => ({ changeType:"edit",item:{path:t.threadContext.filePath} })) } }) },
      { match: /pullrequests\/5\/threads/, respond: () => ({ body:{value} }) },
      { match: /\/items\?/, respond: call => ({text:"header\r\n"+new URL(call.url).searchParams.get("path")+"\r\ntail"}) },
    ]);
    const active: string[] = [];
    let peak = 0;
    const c = ctxFor(dir, async (input, init) => {
      active.push(String(input));
      peak = Math.max(peak,active.length);
      try {
        if (delay) await new Promise(resolve => setTimeout(resolve,delay));
        return await f.fn(input,init);
      } finally {active.pop();}
    });
    c.ctx.env.DPEK_ADO_CACHE = "0";
    c.ctx.env.DPEK_PARALLEL = "15";
    const argv = [...(command === "get" ? ["comments","get"] : ["review","show","--no-diff"]), "--pr","5","--json"];
    for(let i=0;i<4;i++){
      f.calls.length=0; c.lines.length=0; peak=0;
      const start = performance.now();
      const code=await main(argv,c.ctx);
      const ms=performance.now()-start;
      expect(code,c.errs.join()).toBe(0);
      const data=JSON.parse(c.lines[0]).threads;
      expect(data.map((t:any)=>t.code[1].text)).toEqual(value.map(t=>t.threadContext.filePath));
      expect(f.calls.every(t=>t.method==="GET")).toBe(true);
      expect(f.calls.length).toBe(files+(command==="get"?2:4));
      const hash=createHash("sha256").update(JSON.stringify([c.lines,f.calls.map(t=>t.url).sort()])).digest("hex");
      if(i)appendFileSync(process.env.RECORD!,JSON.stringify({delay,files,command,i,ms,hash,peak,bytes:Buffer.byteLength(c.lines[0]),calls:f.calls.length})+"\n");
    }
  }
}, 120000);
