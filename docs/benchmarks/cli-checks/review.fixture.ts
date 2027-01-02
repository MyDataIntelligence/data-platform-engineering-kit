import { expect, it } from "vitest";
import { makeRepo, type Route } from "./helpers.js";
import { check, candidate } from "./measure.js";
const BASE = "1".repeat(40), HEAD = "2".repeat(40), NEXT = "3".repeat(40);
const FIRST = "/src/export.py", SECOND = "/src/other.py";
const files = [FIRST, SECOND];
const comment = (id: number, file: string) => ({ id, status: "active", threadContext: { filePath: file, rightFileStart: { line: 2 } }, comments: [{ id: 1, content: `Check section ${id}`, author: { displayName: "Reviewer" } }] });


it("reads the same review with and without structured context", async () => {
  const { dir }=makeRepo();
  const head=HEAD;
  const routes: Route[] = [
    { match: /pullrequests\/5\?/, respond: () => ({ body: { pullRequestId: 5, title: "Export records", status: "active", sourceRefName: "refs/heads/feature/12-export", targetRefName: "refs/heads/main", lastMergeSourceCommit: { commitId: head } } }) },
    { match: /pullrequests\/5\/iterations\?/, respond: () => ({ body: { value: [{ id: 1, sourceRefCommit: { commitId: head }, commonRefCommit: { commitId: BASE } }] } }) },
    { match: /pullrequests\/5\/iterations\/1\/changes/, respond: () => ({ body: { changeEntries: files.map(path => ({ changeType: "edit", item: { path } })) } }) },
    { match: /pullrequests\/5\/threads/, respond: () => ({ body: { value: [comment(7, FIRST), comment(8, FIRST), comment(9, SECOND)] } }) },
    { match: /\/items\?/, respond: c => {
      const p = new URL(c.url).searchParams;
      return {text: p.get("versionDescriptor.version")===head?"title\r\nnew\r\ntail":"title\r\nold\r\ntail"};
    } },
  ];
  for (const json of [false,true]) for(const diff of [false,true]){
    const command="review-"+(json?"json":"text")+(diff?"-one":"-none");
    const flags=[...(diff?["--max-files","1"]:["--no-diff"]),...(json?["--json"]:[])];
    await check(command,dir,routes,["review","show","--pr","5",...flags],(out,urls)=>{
      const extra=(json||!candidate) ? (diff?3:2) : (diff?2:0);
      expect(urls.length).toBe(4+extra);
      expect(urls.filter(u=>u.includes("/items?"))).toHaveLength(extra);
      if(json){
        const r=JSON.parse(out);
        expect(r.threads.map((t:any)=>t.code[1].text)).toEqual(["new","new","new"]);
      } else {
        expect(out).toContain("Threads: 3");
        expect(out).toContain("[9] /src/other.py:2 (active) Reviewer: Check section 9");
        if(diff)expect(out).toMatch(/\+ +2 new/);
        else expect(out).not.toContain(" 2 new");
      }
      return out;
    });
  }
},160000);
