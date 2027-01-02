import { expect, it } from "vitest";
import { join } from "node:path";
import { sh, write } from "./helpers.js";
import { makeNamedRepo, newParent, storyRoutes } from "./parity-helpers.js";
import { candidate, check, get } from "./measure.js";

const TEAM = "language: en\nbranches:\n  protected: [main]\nrepositories:\n  - name: repo-a\n  - name: repo-b\n";

/** Two repositories checked out as a worktree set for story 5 (what `dpek worktree create` leaves behind). */
function makeSet(nested = false) {
  const parent = newParent();
  const a = makeNamedRepo(parent, "repo-a");
  const b = makeNamedRepo(parent, "repo-b");
  for (const r of [a, b]) {
    sh(r.dir, ["config", "user.name", "Test"]);
    sh(r.dir, ["config", "user.email", "test@example.invalid"]);
    write(r.dir, ".agents/skills/_shared/references/team.yaml", TEAM);
    sh(r.dir, ["add", "."]);
    sh(r.dir, ["commit", "-m", "team"]);
    sh(r.dir, ["push", "origin", "main"]);
  }
  const folder = join(parent, "worktrees", "story-5");
  const meta = { story: 5, branch: "feature/5-set-demo", repos: [] as { name: string; source: string; path: string }[] };
  for (const [name, r] of [["repo-a", a], ["repo-b", b]] as const) {
    const path = nested && name === "repo-b" ? join(folder, "linked checkouts", name) : join(folder, name);
    sh(r.dir, ["worktree", "add", "-b", "feature/5-set-demo", path]);
    meta.repos.push({ name, source: r.dir, path });
  }
  write(folder, ".dpek-set.json", JSON.stringify(meta));
  return { parent, folder, a: meta.repos[0].path, b: meta.repos[1].path, aMain: a.dir, bMain: b.dir };
}
it("reads the same status from two active worktrees", async () => {
  const s = makeSet();
  for(const json of [false,true])for(const denied of [false,true]){
    const command="status-"+(json?"json":"text")+(denied?"-denied":"-ok");
    await check(command,s.a,[
      ...storyRoutes(5,{title:"Export orders",state:"Doing"}),
      { match: /pullrequests\?/, respond: () => denied?{ status:403,body:{message:"no read access"} }:{body:{value:[]}} },
      get(/build\/builds\?/, {value:[]})
    ],["status","--all-repos",...(json?["--json"]:[])],(out,urls)=>{
      const stories=urls.filter(u=>u.includes("/wit/workitems/5?")).length;
      expect(stories).toBe(json||!candidate ? 2 : 0);
      expect(urls.filter(u=>u.includes("searchCriteria.status=all"))).toHaveLength(2);
      const prFailure=denied&&candidate;
      expect(out.includes("dpek pr create")).toBe(!prFailure);
      expect(out.includes("PR list could not be read")).toBe(prFailure);
      if(json){
        const repos=JSON.parse(out).repos;
        expect(repos).toHaveLength(2);
        for(const row of repos){
          expect(row.status.story).toEqual({id:5,title:"Export orders",state:"Doing"});
          if(prFailure)expect(row.pr).toBe("?");
          else expect(row.status.next).toContain("implement the story");
        }
      } else {
        expect(out).not.toContain("Export orders");
        for(const n of ["repo-a","repo-b"]){
          const line=out.split("\n").find(x=>x.startsWith(n+" "))!;
          expect(line).toContain(prFailure?"PR list could not be read":"implement the story");
        }
      }
      return [urls.filter(u=>!u.includes("/wit/workitems/")),json?"Export orders":"",["repo-a","repo-b"]];
    });
  }
},160000);
