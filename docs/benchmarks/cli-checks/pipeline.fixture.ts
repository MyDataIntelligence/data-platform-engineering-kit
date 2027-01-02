import { expect, it } from "vitest";
import { makeRepo, type Route } from "./helpers.js";
import { check, candidate } from "./measure.js";
import { compareSinceGreen, formatSinceGreen } from "../src/lib/pipelineSinceGreen.js";
import { repoClient } from "../src/lib/context.js";
const sha = (c: string) => c.padEnd(40, "0");
const R_SELF = sha("bbb2222");
const R_DEV = sha("ddd4444");
const get = (re: RegExp, body: unknown): Route => ({ match: re, respond: () => ({ body }) });
const resources = (self: string, dev: string) => ({ resources: { repositories: { self: { repository: { id: "central-id" }, version: self }, developers: { repository: { id: "dev-id", fullName: "Example/cdp_developers" }, version: dev, refName: "refs/heads/staging" } } } });

const build = (id: number, result: string, branch: string, commit: string, workspace = "integration_test") => ({
  id,
  status: "completed",
  result,
  sourceBranch: `refs/heads/${branch}`,
  sourceVersion: commit,
  finishTime: "2026-12-03T06:00:00Z",
  definition: { id: 9, name: "integration_test" },
  repository: { id: "central-id", name: "cdp_central_repo" },
  templateParameters: { workspace },
});
it("reads every historical failure and searches comparable runs", async () => {
  const { dir }=makeRepo();
  for(const n of [1,5]){
    const history=Array.from({length:n},(_,i)=>({id:11-i}));
    const routes: Route[]=[
      get(/build\/builds\/12\?/,{id:12,status:"completed",definition:{id:3,name:"test-ci"}}),
      get(/build\/builds\?/, {value:history}),
    ];
    for (const {id} of [{id:12},...history]) {
      routes.push(get(new RegExp("test/runs\\?.*Build%2F"+id+"(?:&|$)"),{value:[{id:100+id,totalTests:5,passedTests:4}]}));
      routes.push(get(new RegExp("test/runs/"+(id+100)+"/results\\?"),{value:[{id:1,testCaseTitle:"Schema check"}]}));
    }
    await check("history-"+n,dir,routes,["pipeline","tests","--run","12","--history",String(n),"--json"],(out,urls,peak)=>{
      const data=JSON.parse(out);
      expect(data.failed).toHaveLength(1);
      expect(data.failed[0].flaky).toBe("failing in all previous runs");
      expect(urls.length).toBe(4+2*n);
      expect(peak).toBe(candidate ? n : 1);
      return [data,urls];
    });
  }
  for(const offset of [0,6]){
    const ref="feature/7-x";
    const red=build(50,"failed",ref,R_SELF);
    const candidates=Array.from({length:8},(_,i)=>build(49-i,"succeeded",ref,R_SELF,i===offset?"integration_test":"other"));
    const routes: Route[]=[
      get(/build\/builds\?.*branchName=refs%2Fheads%2Ffeature%2F7-x/,{value:candidates}),
      get(/pipelines\/9\/runs\/\d+\?/,resources(R_SELF,R_DEV)),
      get(/test\/runs\?/,{value:[]}),
    ];
    await check("green-"+(offset?"late":"first"),dir,routes,[],(out,urls)=>{
      const reads=urls.flatMap(u=>u.match(/pipelines\/9\/runs\/(\d+)/)?.slice(1)??[]).sort();
      const wanted=["50",...candidates.slice(0,offset+1).filter((_,i)=>!candidate||i===0||i===offset).map(c=>String(c.id))].sort();
      expect(reads).toEqual(wanted);
      expect(urls).toHaveLength(2+wanted.length);
      expect(out).toContain("no repository changed");
      return out;
    },async c=>{
      const data=await compareSinceGreen(c.ctx,repoClient(c.ctx).client.limited(),red,[],"staging");
      expect(data.green).toMatchObject({id:49-offset,branch:ref,differs:[]});
      c.lines.push(formatSinceGreen(data));
      return 0;
    });
  }
},160000);
