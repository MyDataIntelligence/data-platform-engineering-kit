import { describe, it, expect } from "vitest";
import { blockers, inspectPr } from "../src/commands/autopilot.js";
import type { ChangeImpact } from "../src/lib/changeImpact.js";
import type { CriteriaStatus } from "../src/lib/e2e/workitem.js";
import type { AdoClient } from "../src/lib/ado.js";
import { main } from "../src/router.js";
import { setup } from "./storiesWorld.js";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sh } from "./helpers.js";
import { mdToHtml } from "../src/lib/story.js";

const impact = {unknown:[],repos:[{name:"a",head:"abc",files:["one.sql"],deleted:[]}]} as unknown as ChangeImpact;
const status = { total:1,criteria:[{n:1,result:"pass",validity:"current"}]} as CriteriaStatus;
const ok = {repo:"a",head:"abc",pr:12,verified:true,builds:[7]};
describe("review readiness",()=>{
  it("requires proof for every changed repo and no unresolved impact",()=>{
    expect(blockers(impact,status,{a:"abc"},[ok])).toEqual([]);
    expect(blockers(impact,status,{a:"abc"},[])).not.toEqual([]);
    expect(blockers(impact,status,{a:"abc"},[{...ok,head:"def"}])).not.toEqual([]);
    expect(blockers({...impact,unknown:["missing manifest"]},status,{a:"abc"},[ok])).toContain("missing manifest");
    expect(blockers(impact,status,undefined,[ok])).not.toEqual([]);
  });
  it.each([["abc","succeeded",true],["old","succeeded",false],["abc","failed",false]])("requires PR build at source %s with result %s",async (source,result,verified)=>{
    const client = { list:async()=>[],get:async(path:string)=>path.startsWith("git/")?
      {status:"active",repository:{name:"a",id:"r",project:{id:"p"}},lastMergeSourceCommit:{commitId:"abc"}}:
      {value:[{id:7,repository:{id:"r"},sourceBranch:"refs/pull/12/merge",triggerInfo:{"pr.sourceSha":source},status:"completed",result}]} } as unknown as AdoClient;
    expect((await inspectPr(client,12))?.verified).toBe(verified);
  });
  it("plans, starts, resumes and reports pending proof through the actual router", async()=>{
    const t=setup();
    t.items[101].fields["Microsoft.VSTS.Common.AcceptanceCriteria"]=mdToHtml("1. Export every order.");
    const dir=join(t.empty,"orders"),repo=join(dir,"repo-a");
    mkdirSync(repo,{recursive:true});
    sh(repo,["init","-b","main"]);
    sh(repo,["commit","--allow-empty","-m","base"]);
    sh(repo,["remote","add","origin","https://dev.azure.com/ferron-test/test-project/_git/repo-a"]);
    sh(repo,["update-ref","refs/remotes/origin/main","HEAD"]);
    sh(repo,["checkout","-b","feature/101-export"]);
    writeFileSync(join(dir,".dpek-set.json"),JSON.stringify({story:101,branch:"feature/101-export",repos:[{name:"repo-a",path:repo,source:repo}]}));
    t.ctx.cwd=dir;
    for(const action of ["plan","run","resume","proof"]){
      const lines:string[]=[];
      const code=await main(["story",action,"--id","101","--json"],{...t.ctx,out:s=>lines.push(s)});
      expect(lines[0], JSON.stringify(t.errs)).toBeTruthy();
      const report=JSON.parse(lines[0]);
      expect(report).toMatchObject({action,id:101,ready:false});
      expect(code===0).toBe(action!=="proof");
      if(action==="run"||action==="resume") expect(report.instructions).toContain("101");
    }
  });
});
