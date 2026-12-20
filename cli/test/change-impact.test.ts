import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { changeImpact, formatChangeImpact } from "../src/lib/changeImpact.js";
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
it("keeps advice apart from what makes the analysis unreliable", () => {
  const cwd = folder();
  const a = join(cwd, "producer");
  repo(a, {[TEAM_FILE]: JSON.stringify({repositories:[{name:"consumer"}]})});
  put(cwd, ".dpek-set.json", JSON.stringify({story:42, branch:"feature/42-demo", repos:[{name:"producer", source:a, path:a}]}));
  put(a, "azure-pipelines.yml", "trigger: none");
  put(a, "load.py", "print(1)");
  const advised = changeImpact(ctx(cwd), {story:42, base:"main"});
  expect(advised.unknown.join("\n")).toMatch(/no path map for consumer[\s\S]*no targeted test identified: azure-pipelines.yml, load.py/);
  expect(advised.blocking).toEqual([]);
  expect(formatChangeImpact(advised)).toContain("Unknown: producer: no targeted test identified");
  // a worktree of the set that is gone, and a base that cannot be resolved
  put(cwd, ".dpek-set.json", JSON.stringify({story:42, branch:"feature/42-demo", repos:["producer","gone"].map(name => ({name, source:join(cwd,name), path:join(cwd,name)}))}));
  const missing = changeImpact(ctx(cwd), {story:42, base:"main"});
  expect(missing.blocking).toEqual(["1 missing worktree(s)"]);
  expect(formatChangeImpact(missing, "nl")).toContain("Blokkerend: 1 missing worktree(s)");
  const noBase = changeImpact(ctx(a), {base:"gone"});
  expect(noBase.blocking).toEqual(expect.arrayContaining(["no repository could be analysed", expect.stringContaining("producer: cannot resolve merge base")]));
  expect(noBase.blocking.every(b => noBase.unknown.includes(b))).toBe(true);
});
it("does not take a dbt docs block, a prompt, a skill or a constraints file for documentation", () => {
  const cwd = folder();
  const {git, commit} = repo(cwd, {
    "dbt_project.yml": "name: demo", "models/docs.md": "{% docs orders %}Every order.{% enddocs %}", "models/notes.md": "to do",
    "prompts/review.md": "Review it.", "skills/code/SKILL.md": "Use it.", "constraints.txt": "pandas<3", "README.md": "hello", "LICENSE.txt": "MIT",
  });
  const risk = () => changeImpact(ctx(cwd), {base:"main"});
  for (const file of ["README.md", "LICENSE.txt", "models/notes.md"]) put(cwd, file, "changed");
  expect(risk()).toMatchObject({risk:"low", reasons:[]});
  expect(risk().repos[0].documentation).toEqual(["LICENSE.txt", "README.md", "models/notes.md"]);
  commit();
  for (const file of ["prompts/review.md", "skills/code/SKILL.md", "constraints.txt"]) {
    put(cwd, file, "changed");
    expect(risk().risk, file).not.toBe("low");
    expect(risk().repos[0].documentation, file).not.toContain(file);
    git("checkout", "--", file);
  }
  // the block taken out of a file that stays
  put(cwd, "models/docs.md", "nothing left");
  expect(risk().repos[0].documentation).not.toContain("models/docs.md");
  rmSync(join(cwd, "models/docs.md"));
  expect(risk()).toMatchObject({risk:"high", reasons:["test-x: removed path: models/docs.md".replace("test-x", risk().repos[0].name)]});
  rmSync(join(cwd, "prompts/review.md"));
  rmSync(join(cwd, "constraints.txt"));
  expect(risk().reasons.join("\n")).toMatch(/removed path: constraints.txt[\s\S]*removed path: prompts\/review.md/);
});
it("distinguishes documentation from an unresolved dbt project", () => {
  const cwd = folder();
  repo(cwd, {"dbt_project.yml":"name: demo"});
  put(cwd,"guide.md");
  expect(changeImpact(ctx(cwd)).risk).toBe("low");
  put(cwd,"models/a.sql");
  expect(changeImpact(ctx(cwd)).unknown.join(" ")).toContain("manifest.json");
});
