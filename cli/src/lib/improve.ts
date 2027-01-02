import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DpekError } from "./errors.js";
import { renameInPlace, withFileLock } from "./fileLock.js";
import { insightsDir } from "./insightsWeekly.js";
import { errorsDir, fingerprint, loggingOn, shareable } from "./workErrors.js";

const DAY = 86_400_000;
const WINDOW = 14 * DAY;
type Occurrence = { at: number; source: string; story?: number; ref?: string; repo?: string };
type Group = { title: string; events: Occurrence[] };
type Decision = { state: "ignored" | "applied"; at: number; title: string; advice: string; before: number; after?: number };
type Decisions = Record<string, Decision>;
type Action = { ignore?: string; restore?: string; applied?: string };
type Idea = { text: string; count: number; conversations: number };
export type Proposal = {
  id: string; title: string; advice: string; evidence: string[];
  state: "open" | Decision["state"]; count: number; stories: number[]; summary: string;
  measurement?: { at: string; before: number; after: number | null; complete: boolean };
};
const clean = (s: string) => shareable(s).replace(/[\x00-\x1f\x7f]+/g," ").trim().slice(0,300);

function read<T>(path:string, fallback:T):T {
  if (!existsSync(path)) return fallback;
  try { return JSON.parse(readFileSync(path,"utf8")); }
  catch { throw new DpekError("Cannot read local improvement data. Check "+path); }
}

/** Re-reading a run, even after another failure, is not a new occurrence. */
function groups(env:NodeJS.ProcessEnv, now:number) {
  const dir=errorsDir(env);
  const result=new Map<string,Group>();
  const seen=new Set<string>();
  if(!existsSync(dir)) return result;
  const first=new Date(now-90*DAY).toISOString().slice(0,7);
  for(const name of readdirSync(dir).filter(n=>/^\d{4}-\d{2}\.jsonl$/.test(n) && n>=first).sort()){
    for(const line of readFileSync(join(dir,name),"utf8").split("\n")){
      let e: {id?:string; at:string; message:string; ref?:string; repo?:string; story?:number; source:string};
      try { e=JSON.parse(line); } catch { continue; }
      if(typeof e?.message!=="string" || typeof e.at!=="string" || typeof e.source!=="string") continue;
      const at=Date.parse(e.at);
      if(!Number.isFinite(at) || at>now) continue;
      const id=typeof e.id==="string" && /^[a-f0-9]{10}$/.test(e.id) ? e.id : fingerprint(e.message);
      if(!id) continue;
      const repo=typeof e.repo==="string"?clean(e.repo):"";
      const ref=typeof e.ref==="string"?clean(e.ref):"";
      // A test name can be reused across stories, unlike a pipeline run ID.
      const testScope=["test","pytest","robot","dbt"].includes(e.source) ? e.story : undefined;
      const key=JSON.stringify([id,repo,e.source,testScope,ref||at]);
      if(seen.has(key)) continue;
      seen.add(key);
      const group:Group=result.get(id) ?? {title:clean(e.message),events:[]};
      group.events.push({at,repo,ref,source:clean(e.source),story:Number.isSafeInteger(e.story)?e.story:undefined});
      result.set(id,group);
    }
  }
  return result;
}

function adviceFor(source:string,message:string) {
  if(/\b(connection|workspace|endpoint|verbinding)\b/i.test(message))
    return "Controleer vóór deployment of de verbinding naar de doelomgeving wijst. Test met verschillende bron- en doel-ID’s.";
  if(/\b(schema|column|kolom|datatype)\b/i.test(message))
    return "Valideer kolomnamen en typen vóór verwerking. Voeg een regressietest toe met het afwijkende schema.";
  if(source==="pipeline" || source==="fabric-job")
    return "Controleer de voorwaarde die deze run liet mislukken vóór de eerste schrijfactie. Test ook het foutpad.";
  return "Reproduceer de fout met een minimale test die eerst faalt. Voeg die na herstel toe aan de vaste testreeks.";
}

function noteAdvice(env:NodeJS.ProcessEnv, ids:Set<string>) {
  const dir=join(insightsDir(env),"private-notes"), tips=new Map<string,string>();
  if(!ids.size || !existsSync(dir)) return tips;
  for(const f of readdirSync(dir,{withFileTypes:true}).sort((a,b)=>b.name.localeCompare(a.name))){
    const id=f.name.split("-")[0];
    if(!ids.has(id) || tips.has(id) || !f.isFile() || !f.name.endsWith(".md")) continue;
    const body=readFileSync(join(dir,f.name),"utf8");
    const tip=/^Prevent: (.+)$/m.exec(body)?.[1];
    if(tip && /^Verified: .+/m.test(body)) tips.set(id,clean(tip));
  }
  return tips;
}

function proposals(env:NodeJS.ProcessEnv, now:number, data:Map<string,Group>) {
  const items:Proposal[]=[];
  for(const [id,g] of data) {
    const recent=g.events.filter(e=>e.at>=now-30*DAY).sort((a,b)=>b.at-a.at);
    const stories=[...new Set(recent.flatMap(e=>e.story?[e.story]:[]))];
    if(recent.length<3 && stories.length<2) continue;
    items.push({id,title:g.title,advice:adviceFor(recent[0].source,g.title),state:"open",
      summary:recent.length+" registraties in 30 dagen · "+stories.length+" bekende stories",
      count:recent.length,stories,evidence:recent.slice(0,10).map(e=>
        [new Date(e.at).toISOString().slice(0,16)+"Z",e.repo,e.story?"#"+e.story:"",e.source,e.ref].filter(Boolean).join(" · "))});
  }
  const tips=noteAdvice(env,new Set(items.map(p=>p.id)));
  for(const item of items) item.advice=tips.get(item.id) || item.advice;
  const report=read<{repeated?:Idea[]; at?:number}>(join(insightsDir(env),"ideas.json"),{});
  if(report.at && report.at>=now-30*DAY && report.at<=now && Array.isArray(report.repeated)){
    for(const r of report.repeated) {
      if(typeof r?.text!=="string" || !(r.conversations>=2)) continue;
      const title=clean(r.text);
      const id="feedback-"+createHash("sha256").update(title.toLowerCase()).digest("hex").slice(0,12);
      if(items.some(p=>p.id===id)) continue;
      items.push({id,title,advice:"Controleer of dit een vaste afspraak is. Stel een concrete richtlijn of automatische controle voor.",
        summary:r.count+" vermeldingen in "+r.conversations+" gesprekken",evidence:["Lokaal rapport van "+new Date(report.at).toISOString().slice(0,10),title],
        count:r.count,stories:[],state:"open"});
    }
  }
  return items;
}

export function improve(env:NodeJS.ProcessEnv,now:number,action:Action={}) {
  const dir=insightsDir(env), file=join(dir,"improvements.json");
  const data=groups(env,now);
  const items=proposals(env,now,data);
  const ids=[action.ignore,action.restore,action.applied].filter(id=>id!==undefined);
  if(ids.length>1) throw new DpekError("Choose only one improvement action");
  const load=()=>read<Decisions>(file,{});
  const measurable=(d:Decision)=>loggingOn(env) && now-d.at<=90*DAY;
  const due=(d:Decision)=>d.state==="applied" && d.after===undefined && now>=d.at+WINDOW && measurable(d);
  const result=(saved:Decisions)=>{
    let dirty=false;
    if(ids.length){
      const id=ids[0]!;
      const item=items.find(p=>p.id===id);
      if(!/^(?:[a-f0-9]{10}|feedback-[a-f0-9]{12})$/.test(id) || (!item && !saved[id])) throw new DpekError("Unknown improvement");
      if(action.restore) delete saved[id];
      else {
        if(!item || saved[id]) throw new DpekError("Restore the improvement before changing its state");
        if(action.applied && !loggingOn(env)) throw new DpekError("Enable local error logging before measuring");
        if(action.applied && id.startsWith("feedback-")) throw new DpekError("Conversation mentions have no comparable run history");
        saved[id]={title:item.title,advice:item.advice,state:action.applied?"applied":"ignored",at:now,
          before:data.get(id)?.events.filter(e=>e.at>now-WINDOW && e.at<=now).length ?? 0};
      }
      dirty=true;
    }
    for(const [id,d] of Object.entries(saved)){
      let item=items.find(p=>p.id===id);
      if(!item) {
        item={id,title:d.title,advice:d.advice,state:d.state,summary:"Onder de drempel",count:0,stories:[],evidence:[]};
        items.push(item);
      }
      item.state=d.state;
      if(d.state==="applied") item.advice=d.advice;
      if(d.state!=="applied") continue;
      const end=d.at+WINDOW;
      const complete=now>=end;
      const after=d.after ?? (!measurable(d) ? null :
        (data.get(id)?.events ?? []).filter(e=>e.at>d.at && e.at<=end).length);
      if(due(d) && after!==null){ d.after=after; dirty=true; }
      item.measurement={at:new Date(d.at).toISOString(),before:d.before,after,complete};
      item.summary=after===null ? "Meetgegevens niet beschikbaar" :
        "14 dagen vóór: "+d.before+" · "+(complete?"14 dagen na: ":"na invoering tot nu toe: ")+after;
    }
    if(dirty) {
      const temp=file+"."+randomUUID()+".tmp";
      writeFileSync(temp,JSON.stringify(saved),{mode:0o600,flag:"wx"});
      renameInPlace(temp,file);
    }
    items.sort((a,b)=>b.stories.length-a.stories.length || b.count-a.count || a.id.localeCompare(b.id));
    return {items,open:items.filter(i=>i.state==="open").length};
  };
  // Only an action or the first completed measurement needs a lock. Writers re-read under it.
  if(!ids.length){
    const saved=load();
    if(!Object.values(saved).some(due)) return result(saved);
  }
  try {
    mkdirSync(dir,{recursive:true,mode:0o700});
    return withFileLock(file+".lock","improvements.json",()=>result(load()));
  } catch (e) {
    const code=(e as NodeJS.ErrnoException)?.code;
    if(code && ["EACCES","EPERM","EROFS","EEXIST","ENOTDIR","ENOENT","ENOSPC"].includes(code))
      throw new DpekError("Cannot save local improvement data ("+code+"). Check the folder and write access to "+dir);
    throw e;
  }
}
