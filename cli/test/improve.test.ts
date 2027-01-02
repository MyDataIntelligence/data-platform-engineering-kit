import { describe, expect, it } from "vitest";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { recordErrors, errorsDir, fingerprint } from "../src/lib/workErrors.js";
import { insightsDir } from "../src/lib/insightsWeekly.js";
import { improve } from "../src/lib/improve.js";
import { run } from "../src/commands/insights.js";
import type { Ctx } from "../src/lib/context.js";

const day=86400000, now=Date.parse("2026-04-04T12:00:00Z");
const message="Cannot resolve column order_date in warehouse", id=fingerprint(message);
function setup(){
  const cwd=mkdtempSync(join(tmpdir(),"improve-"));
  const env={DPEK_CONFIG_HOME:cwd};
  const add=(offset:number,ref:string,story=31)=>recordErrors(env,[{message,source:"pipeline",repo:"test-project",ref,branch:"feature/"+story+"-orders"}],now+offset*day);
  return {env,add,cwd};
}
describe("improve",()=>{
  it("lists proposals without creating an insights folder and reports a failed write",async()=>{
    const {cwd,env,add}=setup();
    const output:string[]=[];
    const ctx={cwd,env,now:()=>now,out:(s:string)=>output.push(s)} as unknown as Ctx;
    await run(["improve","--json"],ctx);
    expect(JSON.parse(output[0])).toEqual({items:[],open:0});
    expect(existsSync(insightsDir(env))).toBe(false);
    // Block directory creation even on platforms where chmod cannot simulate a read-only home.
    writeFileSync(insightsDir(env),"occupied");
    add(-2,"run 1");add(-1,"run 2",32);
    await run(["improve","--json"],ctx);
    expect(JSON.parse(output[1])).toMatchObject({items:[{id}],open:1});
    await expect(run(["improve","--ignore",id,"--json"],ctx)).rejects.toThrow(/Cannot save local improvement data .*write access/);
    expect(output).toHaveLength(2);
  });
  it("leaves a stale writer lock untouched until the measurement needs saving",()=>{
    const {env,add}=setup();
    add(-2,"run 1");add(-1,"run 2",32);
    improve(env,now,{applied:id});
    const lock=join(insightsDir(env),"improvements.json.lock");
    writeFileSync(lock,"0 0 stale");
    expect(improve(env,now+day).items[0].state).toBe("applied");
    expect(improve({...env,DPEK_ERROR_LOG:"off"},now+14*day).items[0].measurement?.after).toBeNull();
    expect(existsSync(lock)).toBe(true);
    expect(improve(env,now+14*day).items[0].measurement?.after).toBe(0);
    expect(existsSync(lock)).toBe(false);
    expect(improve(env,now+120*day).items[0].measurement?.after).toBe(0);
  });
  it("counts independent runs across monthly files and uses a verified local check",()=>{
    const {env,add}=setup();
    add(-31,"old",99); add(-6,"run 1"); add(-4,"run 2"); add(-3,"run 1");
    expect(improve(env,now).items).toHaveLength(0);
    add(-1,"run 3");
    appendFileSync(join(errorsDir(env),"2026-04.jsonl"),"{broken\n");
    const dir=join(insightsDir(env),"private-notes");
    mkdirSync(dir,{recursive:true});
    writeFileSync(join(dir,id+"-note.md"),"Fix: mapping\nVerified: passed\nPrevent: compare field names");
    const p=improve(env,now).items[0];
    expect(p).toMatchObject({id,count:3,stories:[31],advice:"compare field names"});
    expect(p.evidence).toHaveLength(3);
  });
  it("counts two stories and persists ignore, restore and equal windows",()=>{
    const {env,add}=setup();
    add(-10,"run 1");add(-2,"run 2",32);
    expect(improve(env,now).open).toBe(1);
    improve(env,now,{ignore:id});
    expect(improve(env,now).open).toBe(0);
    expect(improve(env,now,{restore:id}).open).toBe(1);
    improve(env,now,{applied:id});
    add(1,"run 3");add(2,"run 2",32);
    expect(improve(env,now+3*day).items[0].measurement).toMatchObject({before:2,after:1,complete:false});
    expect(()=>improve(env,now+3*day,{applied:id})).toThrow();
    add(15,"run 4");
    expect(improve(env,now+16*day).items[0].measurement).toMatchObject({before:2,after:1,complete:true});
    expect(improve(env,now+120*day).items[0].measurement?.after).toBe(1);
  });
  it("does not claim zero recurrences with expired data or disabled logging",()=>{
    const {env,add}=setup();
    add(-8,"run 1");add(-2,"run 2",32);
    expect(()=>improve({...env,DPEK_ERROR_LOG:"off"},now,{applied:id})).toThrow();
    improve(env,now,{applied:id});
    expect(improve(env,now+95*day).items[0].measurement?.after).toBeNull();
    expect(()=>improve(env,now,{ignore:"../bad"})).toThrow();
    expect(()=>improve(env,now,{restore:id,ignore:id})).toThrow();
  });
  it("uses cross-conversation signals from the latest private report and keeps them separate from measurements",async()=>{
    const {env,cwd}=setup();
    mkdirSync(insightsDir(env),{recursive:true});
    writeFileSync(join(insightsDir(env),"ideas.json"),JSON.stringify({at:now,repeated:[
      {text:"Check output schema",count:5,conversations:2},{text:"Retry",count:4,conversations:1}
    ]}));
    const output:string[]=[];
    const ctx={cwd,env,now:()=>now,out:(s:string)=>output.push(s)} as unknown as Ctx;
    await run(["improve","--json"],ctx);
    const {items}=JSON.parse(output[0]);
    expect(items).toHaveLength(1);
    expect(items[0].title).toBe("Check output schema");
    expect(()=>improve(env,now,{applied:items[0].id})).toThrow();
    await run(["improve","--ignore",items[0].id,"--json"],ctx);
    expect(JSON.parse(output[1]).open).toBe(0);
  });
});
