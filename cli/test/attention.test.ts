import { expect,it } from "vitest";
import { advise } from "../src/lib/attention.js";
import { validity } from "../src/lib/e2e/freshness.js";
it("tracks the complete combination of tested revisions",()=>{
  expect(validity({a:"1",b:"2"},{b:"2",a:"1"})).toBe("current");
  expect(validity({a:"1"},{a:"2"})).toBe("stale");
  expect(validity({a:"1"},{a:"1",b:"2"})).toBe("stale");
  expect(validity({a:"1"})).toBe("unknown");
});
it("puts a waiting agent before a failed test and never claims merge readiness",()=>{
  expect(advise({waiting:true},1,2,0,3)[0]).toBe(0);
  expect(advise({},1,2,0,3)[0]).toBe(2);
  expect(advise({},0,2,0,3)[0]).toBe(3);
  expect(advise({},0,0,0,3)[1]).toContain("live");
});

import { mkdtempSync,writeFileSync,rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { knowledge } from "../src/lib/attention.js";
import type { Ctx } from "../src/lib/context.js";
import { fingerprint,noteWorkErrorsNow } from "../src/lib/workErrors.js";
it("reuses linked private knowledge without copying the solution to logs",()=>{
  const cwd=mkdtempSync(join(tmpdir(),"inbox-"));
  try {
    const ctx={cwd,env:{...process.env,DPEK_CONFIG_HOME:cwd}} as Ctx;
    const message="Could not resolve column order_date in table orders";
    const id=fingerprint(message);
    const file=join(cwd,"note.md");
    writeFileSync(file,"Unique private solution");
    knowledge(ctx,"remember","",file,id);
    const lines=noteWorkErrorsNow(ctx,[{source:"pipeline",message}]).join(" ");
    expect(lines).toContain("recall "+id);
    expect(lines).not.toContain("Unique private solution");
    expect(knowledge(ctx,"recall",id).entries[0].detail).toContain("Unique private solution");
    expect(knowledge(ctx,"recall",message).entries[0].source).toBe("private");
    expect(knowledge(ctx,"recall","absentterm").entries).toHaveLength(0);
  }finally{rmSync(cwd,{recursive:true,force:true})}
});

import { statusOf } from "../src/lib/e2e/workitem.js";
import { criterionKey } from "../src/lib/e2e/criteria.js";
it("reopens recorded criteria on a revision change and keeps the original evidence",()=>{
  const dir=mkdtempSync(join(tmpdir(),"evidence-"));
  try {
    const file=join(dir,"status.json");
    const c={n:1,text:"Orders are exported"};
    writeFileSync(file,JSON.stringify({records:{[criterionKey(c.text)]:{...c,result:"pass",snapshot:{api:"abc"},evidence:"run 42",definition:"[null,null]"}}}));
    expect(statusOf(file,1,[c],{api:"abc"}).proven).toBe(1);
    expect(statusOf(file,1,[c],{api:"def"}).criteria[0]).toMatchObject({result:"notrun",validity:"stale",evidence:"run 42"});
    expect(statusOf(file,1,[{...c,how:"new check"}],{api:"abc"}).proven).toBe(0);
  }finally{rmSync(dir,{recursive:true,force:true})}
});

it("saves a verified lesson once and searches by solution",()=>{
  const cwd=mkdtempSync(join(tmpdir(),"lesson-"));
  try{
    const ctx={cwd,env:{...process.env,DPEK_CONFIG_HOME:cwd}} as Ctx;
    const store=()=>knowledge(ctx,"remember","Missing column order_date",undefined,undefined,{cause:"old schema",fix:"refresh metadata",proof:"test 4 passed"});
    expect(store().entries[0].detail).toEqual(store().entries[0].detail);
    expect(knowledge(ctx,"recall","refresh metadata").entries).toHaveLength(1);
    expect(knowledge(ctx,"recall","",undefined,undefined,{page:"2"}).entries).toHaveLength(0);
    expect(()=>knowledge(ctx,"remember","Missing column order_date")).toThrow();
  }finally{rmSync(cwd,{recursive:true,force:true})}
});

import { prevent, preventionHint } from "../src/lib/prevention.js";
it("reuses technical evidence before a differently worded task and keeps private details in recall",()=>{
  const cwd=mkdtempSync(join(tmpdir(),"technical-"));
  try {
    const ctx={cwd,env:{...process.env,DPEK_CONFIG_HOME:cwd}} as Ctx;
    const technical=join(cwd,"capture.json");
    const note={symptom:"Wrong connection in copy job",cause:"wrong target",fix:"resolve connection on target",
      files:"deploy.ts resolveConnection",why:"IDs differ per target",failed:"retry kept old ID",
      prevent:"compare target before publish",proof:"integration check passed",before:"return source.id",
      after:"return target.id",story:"42",tags:"deployment"};
    const save=()=>knowledge(ctx,"remember","",undefined,undefined,{technical});
    for(const key of Object.keys(note)){
      writeFileSync(technical,JSON.stringify({...note,[key]:""}));
      expect(save).toThrow();
    }
    writeFileSync(technical,JSON.stringify(note));
    expect(save().entries[0].detail).toEqual(save().entries[0].detail);
    const hits=prevent(ctx.env,"New copy jobs for a different connection");
    expect(hits).toHaveLength(1);
    expect(hits[0].matched).toContain("connection");
    for(const value of Object.values(note)) expect(hits[0].detail).toContain(value);
    expect(knowledge(ctx,"recall","resolveConnection").entries[0].detail).toContain(note.failed);
    expect(prevent(ctx.env,"unrelated pagination")).toEqual([]);
    expect(prevent(ctx.env,"the new story")).toEqual([]);
    writeFileSync(technical,JSON.stringify({...note,commit:"--unknown"}));
    expect(save).toThrow();
  } finally { rmSync(cwd,{recursive:true,force:true}); }
});

it("ranks legacy fixes above weak matches and excludes unverified notes",()=>{
  const cwd=mkdtempSync(join(tmpdir(),"prevent-"));
  try {
    const ctx={cwd,env:{...process.env,DPEK_CONFIG_HOME:cwd}} as Ctx;
    for(const name of ["schema mapping","drop","merge","append","delete"])
      knowledge(ctx,"remember","Warehouse "+name,undefined,undefined,{cause:"old schema",fix:"refresh",proof:"passed"});
    const file=join(cwd,"draft.md");
    writeFileSync(file,"Warehouse schema mapping draft");
    knowledge(ctx,"remember","",file);
    const hits=prevent(ctx.env,"warehouse schema mapping");
    expect(hits).toHaveLength(3);
    expect(hits[0].title).toBe("Warehouse schema mapping");
    expect(hits.some(h=>h.detail.includes("draft"))).toBe(false);
  } finally { rmSync(cwd,{recursive:true,force:true}); }
});

import { execFileSync } from "node:child_process";
import { run as insights } from "../src/commands/insights.js";

it("round-trips an actual fix revision through CLI JSON without leaking it to story hints",async()=>{
  const cwd=mkdtempSync(join(tmpdir(),"technical-cli-"));
  try {
    const git=(...args:string[])=>execFileSync("git",args,{cwd,encoding:"utf8"}).trim();
    git("init","-b","feature/123-mapping");
    git("-c","user.name=Test","-c","user.email=test@example.invalid","commit","--allow-empty","-m","example");
    const commit=git("rev-parse","HEAD");
    const output:string[]=[];
    const ctx={cwd,env:{...process.env,DPEK_CONFIG_HOME:cwd},out:(s:string)=>output.push(s)} as unknown as Ctx;
    writeFileSync(join(cwd,"example.json"),JSON.stringify({
      symptom:"Warehouse mapping inconsistent",cause:"wrong name",fix:"use target",
      files:"mapping.ts resolveField",why:"different names",failed:"none",prevent:"compare names",
      proof:"passed",before:"source.name",after:"target.name",commit:commit.slice(0,12)
    }));
    await insights(["remember","--technical","example.json","--json"],ctx);
    await insights(["prevent","--query","warehouse mapping","--json"],ctx);
    const detail=JSON.parse(output[1]).entries[0].detail;
    expect(detail).toContain("Commit: "+commit);
    expect(detail).toContain("Story: 123");
    expect(detail).toContain("target.name");
    expect(preventionHint(ctx.env,"warehouse mapping")).toEqual({count:1,matched:["warehouse","mapping"]});
    expect(preventionHint(ctx.env,"unrelated")).toBeUndefined();
  } finally { rmSync(cwd,{recursive:true,force:true}); }
});
