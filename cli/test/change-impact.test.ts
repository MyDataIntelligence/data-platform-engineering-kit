import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { changeImpact } from "../src/lib/changeImpact.js";
import { run } from "../src/commands/impact.js";
import type { Ctx } from "../src/lib/context.js";
import { TEAM_FILE } from "../src/lib/team.js";

const clean: string[] = [];
function folder() {
  const d = mkdtempSync(join(tmpdir(), "dpek-impact-"));
  clean.push(d);
  return d;
}
afterEach(() => { for (const d of clean.splice(0)) rmSync(d, { recursive: true, force: true }); });
function put(root: string, file: string, content = "x") {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), content);
}
function repo(root: string, files: Record<string,string> = {}) {
  mkdirSync(root, {recursive:true});
  const git = (...args: string[]) => execFileSync("git", args, {cwd:root, encoding:"utf8"});
  git("init","-q","-b","main");
  for (const [file, content] of Object.entries(files)) put(root,file,content);
  const commit = () => {
    git("add", ".");
    git("-c","user.name=Test","-c","user.email=test@example.invalid","commit","-qm","fixture","--allow-empty");
  };
  commit();
  git("switch","-qc","feature/42-demo");
  return {git,commit};
}
const ctx = (cwd:string) => ({cwd,env: {},fetch: async () => { throw Error("offline"); },out:()=>{},err:()=>{}} as Ctx);
it("combines committed, staged, unstaged, deleted and untracked paths, preserving test reasons", () => {
  const root = folder();
  const {git,commit} = repo(root, {"a.py":"a","old.sql":"x","tests/test_a.py":"import a"});
  put(root,"readme.md"); commit();
  put(root,"a.py","b"); git("add","a.py");
  rmSync(join(root,"old.sql")); put(root,"new file.md");
  const before = git("status","--porcelain");
  const r = changeImpact(ctx(root), { base: "main" });
  expect(r.repos[0].files).toEqual(["a.py","new file.md","old.sql","readme.md"]);
  expect(r.repos[0].tests).toContainEqual({file:"tests/test_a.py",for:["a.py"]});
  expect(r.risk).toBe("high");
  expect(git("status","--porcelain")).toEqual(before);
});
it("orders mapped repositories and reports missing worktrees and public contracts", () => {
  const cwd = folder();
  const a = join(cwd,"producer"), b = join(cwd,"consumer");
  repo(a,{[TEAM_FILE]:JSON.stringify({repositories:[{name:"consumer"}],crossRepo:{pathMaps:{consumer:[{from:"defs",to:"inputs"}]}},pullRequest:{userImpact:{contractPaths:["defs/**"]}}})});
  repo(b);
  put(cwd,".dpek-set.json",JSON.stringify({story:42,branch:"feature/42-demo",repos:["producer","consumer","gone"].map(name=>({name,source:join(cwd,name),path:join(cwd,name)}))}));
  put(a,"defs/x.yml");
  const r=changeImpact(ctx(cwd),{story:42,base:"main"});
  expect(r.order,JSON.stringify(r)).toEqual(["producer","consumer"]);
  expect(r.repos[0].mapped[0].to).toBe("inputs/x.yml");
  expect(r.unknown.join(" ")).toContain("missing worktree");
  expect(r.risk).toBe("high");
});
it("follows Fabric caller IDs and dbt manifest descendants without running tools", () => {
  const cwd=folder();
  repo(cwd,{"dbt/dbt_project.yml":"name: demo","dbt/.gitignore":"target/","N.Notebook/.platform":JSON.stringify({config:{logicalId:"id-1"}}),"P.DataPipeline/pipeline.json":'{"id":"id-1"}'});
  put(cwd,"N.Notebook/source.py");
  put(cwd,"dbt/models/a.sql");
  const node=(name:string)=>({name,resource_type:"model",original_file_path:"models/"+name+".sql",package_name:"demo"});
  put(cwd,"dbt/target/manifest.json",JSON.stringify({metadata:{project_name:"demo"},nodes:{a:node("a"),b:node("b")},child_map:{a:["b"]}}));
  const r=changeImpact(ctx(cwd),{base:"main"});
  expect(r.repos[0].fabric.map(s=>s.folder)).toEqual(["N.Notebook","P.DataPipeline"]);
  expect(r.repos[0].dbt[0].downstream).toEqual(["b"]);
});
it("never treats an unresolved base as low risk and rejects malformed flags", async () => {
  const cwd=folder(); repo(cwd);
  const lines:string[]=[];
  await run(["--base","gone","--json"],{...ctx(cwd),out:s=>lines.push(s)});
  expect(JSON.parse(lines[0]).risk).toBe("unknown");
  await expect(run(["--story","zero"],ctx(cwd))).rejects.toThrow();
  expect(()=>changeImpact(ctx(cwd),{base:"--help"})).toThrow();
});
it("reports cycles without inventing a validation order", () => {
  const cwd = folder();
  const repos = ["alpha", "beta"].map(name => ({name, path: join(cwd,name), source:join(cwd,name)}));
  for (const {name,path} of repos) {
    const other = name === "alpha" ? "beta" : "alpha";
    repo(path, {[TEAM_FILE]: JSON.stringify({repositories:[{name:other}],crossRepo:{pathMaps:{[other]:[{from:".",to:"."}]}}})});
    put(path,"a.md");
  }
  put(cwd,".dpek-set.json",JSON.stringify({story:42,branch:"feature/42-demo",repos}));
  const r = changeImpact(ctx(cwd), {base:"main"});
  expect(r.order).toEqual([]);
  expect(r.risk).toBe("unknown");
  expect(r.unknown.join(" ")).toContain("cyclic");
});
it("distinguishes documentation from an unresolved dbt project", () => {
  const cwd = folder();
  repo(cwd, {"dbt_project.yml":"name: demo"});
  put(cwd,"guide.md");
  expect(changeImpact(ctx(cwd)).risk).toBe("low");
  put(cwd,"models/a.sql");
  expect(changeImpact(ctx(cwd)).unknown.join(" ")).toContain("manifest.json");
});
