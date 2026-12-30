import { errorEntry, privateNotes, type KnowledgeEntry, type PrivateNote } from "./privateSolutions.js";
import { technical } from "./prevention.js";
import { readFileSync, mkdirSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { insightsDir } from "./insightsWeekly.js";
import { scanThisPc } from "./machineFolders.js";
import { snapshot, validity } from "./e2e/freshness.js";
import { readState,stateFile,type CriteriaState,type RunState } from "./e2e/state.js";
import { readJournal } from "./journal.js";
import { allRows, searchRows, fingerprint, shareable, isEmptyFailure } from "./workErrors.js";
import { repoRoot } from "./git.js";
import { findSet } from "./setInfo.js";
import type { Ctx } from "./context.js";
import { DpekError } from "./errors.js";

export function advise(run:Partial<RunState>, failed:number, stale:number, unknown:number, total:number) {
  if (run.waiting) return [0,"Answer agent",run.waitingFor || "input"] as const;
  if (run.error) return [1,"Investigate agent error",run.error] as const;
  if (failed) return [2,"Find a previous fix",failed+" failed"] as const;
  if (run.running) return [5,"Monitor",run.label || "running"] as const;
  if (stale) return [3,"Check deployment and retest",stale+" outdated"] as const;
  if (unknown) return [4,"Verify evidence",unknown+" unverified"] as const;
  return total ? [6,"Check PR and live policies",total+" locally current"] as const : [7,"Review criteria","No recorded tests"] as const;
}

export function inbox(ctx:Ctx) {
  const scan=scanThisPc(ctx.env,ctx.cwd);
  const items=scan.sets.filter(s=>s.story>0).map(s=>{
    const id=s.story;
    const run=readState<Partial<RunState>>(stateFile(ctx,id,"run",s.folder),{});
    const records=Object.values(readState<Pick<CriteriaState,"records">>(stateFile(ctx,id,"criteria",s.folder),{records:{}}).records);
    const now=records.some(r=>r.snapshot)?snapshot({...ctx,cwd:s.folder},id):undefined;
    const checks=records.map(r=>({text:r.text,status:r.result==="pass"?validity(r.snapshot,now):r.result,evidence:r.evidence}));
    const count=(key:string)=>checks.filter(c=>c.status===key).length;
    const [priority,next,reason]=advise(run,count("fail"),count("stale"),count("unknown")+count("notrun"),checks.length);
    return {id,branch:s.branch,folder:s.folder,priority,next,reason,checks};
  }).sort((a,b)=>a.priority-b.priority||a.id-b.id);
  return {items,truncated:!!scan.truncated};
}

type Entry = KnowledgeEntry;
export function knowledge(ctx:Ctx,sub:string,query:string,file?:string,error?:string, options:{technical?:string;cause?:string;fix?:string;proof?:string;page?:string;kind?:string}={}) {
  const base=insightsDir(ctx.env), dir=join(base,"private-notes");
  if(sub==="remember"){
    let body:string;
    if (options.technical) {
      if (file || query.trim() || options.fix || options.cause || options.proof) throw new DpekError("Use --technical with only an optional --error");
      const note=technical(ctx.cwd,options.technical);
      const row=error ? allRows(ctx.env).find(r=>r.id===error || r.oldId===error) : undefined;
      if(error && !row) throw new DpekError("Unknown error id");
      error=row?.id || fingerprint(note.symptom) || undefined;
      body=shareable([note.symptom,row && row.message!==note.symptom ? row.message : "",note.body].filter(Boolean).join("\n"));
    } else if(file) body=readFileSync(file,"utf8").trim();
    else {
      // an id an older dpek gave (before the numbers counted) names the error under the id it has now
      const row=error?allRows(ctx.env).find(r=>r.id===error||r.oldId===error):undefined;
      const symptom=row?.message||query.trim();
      if(!symptom || !options.cause?.trim() || !options.fix?.trim() || !options.proof?.trim())
        throw new DpekError("Give a known error ID or symptom, cause, fix and verification");
      error=row?.id||fingerprint(symptom)||undefined;
      const context=[row?.repo,row?.branch,row?.last].filter(Boolean).join(" · ");
      body=shareable([symptom,context,"Cause: "+options.cause,"Fix: "+options.fix,"Verified: "+options.proof].filter(Boolean).join("\n"));
    }
    if(!body || body.length>16000) throw new DpekError("Expected 1 to 16000 characters");
    mkdirSync(dir,{recursive:true,mode:0o700});
    if(error && !/^[a-f0-9]{10}$/.test(error)) throw new DpekError("Expected the ten hexadecimal characters of the error id");
    const prefix=error?error+"-":"";
    const key=createHash("sha256").update(body).digest("hex");
    const previous=readdirSync(dir).find(f=>f.startsWith(prefix)&&f.endsWith("-"+key+".md")&&!!error===/^[a-f0-9]{10}-/.test(f));
    if(previous)return {entries:[{title:"Already saved · VS Code → Mijn kennis",detail:join(dir,previous),source:"local"}]};
    const path=join(dir,prefix+new Date().toISOString().replace(/:/g,"-")+"-"+randomUUID()+"-"+key+".md");
    writeFileSync(path,body+"\n",{flag:"wx",mode:0o600});
    return {entries:[{title:"Lokaal vastgelegd · VS Code → Mijn kennis",detail:path,source:"local"}]};
  }
  const page=Number(options.page||1);
  if(!Number.isSafeInteger(page)||page<1)throw new DpekError("Invalid page");
  const terms=query.toLowerCase().split(/\s+/).filter(Boolean);
  const entries:Entry[]=[];
  const add=(e:Entry)=>{if(terms.every(t=>(e.title+" "+e.detail).toLowerCase().includes(t))) entries.push(e)};
  const withNotes = !options.kind || options.kind === "private" || options.kind === "error";
  const errors = withNotes ? allRows(ctx.env) : [];
  const ids = new Map(errors.map(r => [r.id, r]));
  for (const row of errors) if (row.oldId && !ids.has(row.oldId)) ids.set(row.oldId, row);
  const exact = ids.get(query.trim());
  const hits = new Set((exact ? [exact] : query ? searchRows(errors, query) : errors).map(r => r.id));
  const byError = new Set(hits);
  const linked = new Map<string, PrivateNote[]>();
  const only = exact ? [exact] : options.kind === "error" ? errors : undefined;
  for (const note of withNotes ? privateNotes(ctx.env, only) : []) {
    const row = note.id ? ids.get(note.id) : undefined;
    if (row) {
      const group = linked.get(row.id) ?? [];
      group.push(note);
      linked.set(row.id, group);
    }
    if (row && query && terms.every(t => note.body.toLowerCase().includes(t))) hits.add(row.id);
    if (options.kind === "error") continue;
    const connection = row ? `Gekoppeld aan fout ${row.id} · ${row.source} · ${row.count}x\n${row.message}\n\n` : "";
    const entry: Entry = {
      title: (note.id ? note.id + " · " : "") + note.body.split("\n")[0],
      detail: connection + note.body + "\n\n" + note.date.slice(0, 19) + " · " + note.path,
      source: "private", ...(row ? { errorId: row.id } : {}),
    };
    if (row && byError.has(row.id)) entries.push(entry);
    else add(entry);
  }
  if (!options.kind || options.kind === "suggestion") for(const text of readState<{ideas:string[]}>(join(base,"ideas.json"),{ideas:[]}).ideas)
    add({title:"Review recurring feedback",detail:text,source:"suggestion"});
  for (const row of errors) {
    if (options.kind === "private" || !hits.has(row.id)) continue;
    const notes = linked.get(row.id) ?? [];
    // Hide old terminal noise from the overview. An explicit lookup or a linked solution is still accessible.
    if (row !== exact && !row.fix && !notes.length && isEmptyFailure(row.message)) continue;
    entries.push(errorEntry(row, notes));
  }
  const paths = !options.kind || options.kind === "history" ? findSet(ctx.cwd,ctx.env)?.repos.map(r=>r.path) ?? [ctx.cwd] : [];
  for(const path of paths){
    let root:string;
    try{root=repoRoot(path)}catch{continue}
    for(const j of readJournal(root).reverse())
      add({title:j.command,detail:[j.at,j.branch,j.status,j.result,j.next].join("\n"),source:"history"});
  }
  const list=options.kind?entries.filter(e=>e.source.split(" ")[0]===options.kind):entries;
  return {entries:list.slice((page-1)*50,page*50),page,total:list.length};
}
