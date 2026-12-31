"""Opt-in OpenCode story-chain benchmark. The default is a dry randomized plan."""
from __future__ import annotations

import argparse
import collections
import concurrent.futures
import hashlib
import json
import os
from pathlib import Path
import random
import re
import shutil
import subprocess as sp
import sys
import threading
import time

import fixture
import sandbox
import model_audit
import usage
from api import Simulator

# Only public command names, never model-provided argument values, are retained.
COMMANDS = frozenset({"story","commit","pr","pipeline","test","review","worktree","comments",
    "guidelines","insights","goal","repos","status","skills","learn","help","doctor","criteria",
    "branch","workitem","work","watch","team","wait","jobs","diff","data","dbt","fabric","wiki",
    "check","config","prefs","context","open","auth","repo","sync","update","init","version"})
SUBCOMMANDS = frozenset({"create","show","start","template","context","refine","branches","link","update",
    "explain","changed","run","check","get","list","logs","def","status","record","plan","suggest","prevent",
    "recall","open","add","remove","switch","install","diff","help","follow","since-green","reply",
    "resolve","requeue","mine","threads","checks","draft-file","validate","latest","tldr","test"})


def digest_tree(directory):
    digest = hashlib.sha256()
    for file in sorted(p for p in directory.rglob("*") if p.is_file()):
        digest.update(file.relative_to(directory).as_posix().encode() + b"\0")
        digest.update(hashlib.sha256(file.read_bytes()).digest())
    return digest.hexdigest()


def kit_info(kit):
    return {"version": json.loads((kit/"package.json").read_text()).get("version"),
            "cli_sha256": hashlib.sha256((kit/"dist/cli.js").read_bytes()).hexdigest(),
            "run_sha256": hashlib.sha256((kit/"dist/run.js").read_bytes()).hexdigest() if (kit/"dist/run.js").is_file() else None,
            "dist_sha256": digest_tree(kit/"dist"), "pack_sha256": digest_tree(kit/"pack")}


def plan(args):
    groups = [(case, model, rep) for case in args.cases.split(",")
              for model in args.models.split(",") for rep in args.reps]
    rng = random.Random(args.seed)
    rng.shuffle(groups)
    jobs = []
    for case, model, rep in groups:
        arms = args.arms.split(",")
        rng.shuffle(arms)
        for arm in arms:
            jobs.append({"case":case,"model":model,"rep":rep,"arm":arm})
    return jobs


def quota_event(e):
    if not isinstance(e,dict) or e.get("type") not in ("error","session.error"):
        return False
    return bool(re.search(r"usage.limit|quota|insufficient.credit|subscription.limit|limit reached|exceeded your",str(e.get("error",e)),re.I))


def metric(events):
    steps=[];tools=[];sessions=set();errors=0;messages=0;times=[];quota=False
    commands=collections.Counter()
    for e in events:
        t=e.get("type");p=e.get("part",{})
        if e.get("sessionID"):
            sessions.add(e["sessionID"])
        if isinstance(e.get("timestamp"),(int,float)):
            times.append(e["timestamp"]/1000)
        if t=="step_finish":
            steps.append(p)
        elif t=="text":
            messages+=1
        elif t in ("error","session.error"):
            errors+=1
            quota |= quota_event(e)
        elif t=="tool_use":
            st=p.get("state",{})
            raw=st.get("input",{}).get("command")
            out=st.get("output") or st.get("error") or ""
            meta=st.get("metadata") or {}
            exit_code=(meta.get("metadata") or {}).get("exit",meta.get("exit"))
            name=p.get("tool","")
            tools.append((name,len(str(out).encode()),st.get("status")=="error" or exit_code not in (0,"0",None)))
            if isinstance(raw,str):
                # Lower-bound observations of recognizable shell invocations.
                # Do not execute, expand or persist untrusted command strings.
                for match in re.finditer(r"(?:^|[;&|\n])\s*(?:/opt/bin/)?dpek\s+([a-z-]+|--help)(?:\s+([a-z-]+|--help))?",raw):
                    first,second=match.groups()
                    first="help" if first=="--help" else first
                    first=first if first in COMMANDS else "other"
                    if second=="--help":
                        first+=" help"
                    elif second in SUBCOMMANDS:
                        first+=" "+second
                    commands[first]+=1
    toks=[p.get("tokens") or {} for p in steps]
    measured=bool(toks) and all(isinstance(t,dict) and all(type(t.get(k)) is int and t[k]>=0
                                  for k in ("input","output")) for t in toks)
    billed=bool(steps) and all(type(p.get("cost")) in (float,int) and p["cost"]>=0 for p in steps)
    inp=sum(t.get("input",0) or 0 for t in toks)
    read=sum((t.get("cache") or {}).get("read",0) or 0 for t in toks)
    write=sum((t.get("cache") or {}).get("write",0) or 0 for t in toks)
    output=sum(t.get("output",0) or 0 for t in toks)
    reasoning=sum(t.get("reasoning",0) or 0 for t in toks)
    return {
        "complete":bool(steps and steps[-1].get("reason")=="stop") and not errors,
        "session_count":len(sessions),"session":next(iter(sessions),""),
        "steps":len(steps),"assistant_messages":messages,"reported_errors":errors,"quota_error":quota,
        "uncached":inp+write if measured else None,"cache":read if measured else None,
        "cache_write":write if measured else None,"output":output if measured else None,
        "reasoning":reasoning if measured else None,
        "total":inp+write+read+output+reasoning if measured else None,
        "observed_tokens":inp+write+read+output+reasoning if any(toks) else None,
        "first_input":(toks[0].get("input",0) or 0)+((toks[0].get("cache") or {}).get("read",0) or 0)+((toks[0].get("cache") or {}).get("write",0) or 0) if measured else None,
        "cost":sum(p["cost"] for p in steps) if billed else None,
        "tool_calls":len(tools),"tool_bytes":sum(x[1] for x in tools),"tool_errors":sum(x[2] for x in tools),
        "skill_calls":sum(x[0]=="skill" for x in tools),
        "subagents":sum(x[0] in ("task","agent","delegate","subagent") for x in tools),
        "dpek_calls":sum(commands.values()),"dpek_commands":dict(commands),
        "first":min(times) if times else None,"last":max(times) if times else None,
    }


def safe_metrics(events):
    result=metric(events)
    result.update(usage.input_breakdown(events, result))
    result.pop("session",None)
    result.pop("first",None)
    result.pop("last",None)
    return result


def launch(command, root, turn, timeout):
    # Raw agent text can contain arbitrary material. Keep it only in the
    # disposable private directory until scoring; never copy it to results.
    output=root/f"turn{turn}.stdout"
    error=root/f"turn{turn}.stderr"
    start=time.monotonic()
    with output.open("wb") as out,error.open("wb") as err:
        try:
            rc=sp.run(command,stdin=sp.DEVNULL,stdout=out,stderr=err,timeout=timeout).returncode
        except sp.TimeoutExpired:
            rc=124
    events=[]
    with output.open(encoding="utf-8",errors="replace") as handle:
        for line in handle:
            try: events.append(json.loads(line))
            except ValueError: pass
    return rc,time.monotonic()-start,events


def valid_session(metrics,rc):
    return rc==0 and metrics["complete"] and metrics["session_count"]==1 and not metrics["subagents"]


def quota_observed(row):
    return row.get("infra") in ("quota", "quota_stop") or row.get("quota_error") is True


def run_trial(job,args,quota_stop=None):
    if quota_stop is None:
        quota_stop=threading.Event()
    if quota_stop.is_set():
        return None  # No slot for a job that never started.
    case,arm,model,rep=(job[k] for k in ("case","arm","model","rep"))
    # Result tags never include credentials or shell syntax.
    tag=f"{case}-{model.replace('/','_').replace('#','_')}-{rep}-{arm}"
    path=args.output/tag
    path.mkdir()
    kit=args.kits.get(arm) if arm in sandbox.PRODUCT_ARMS else None
    start=time.monotonic()
    turns=[];events=[];checks={};initial_checks={};infra="";profile_initial={};profile_prepared=False
    simulator_metrics={};functional_digest=None;context_counts={};rc=0
    recovery=False;review=False;profile_start_empty=None;interaction={};phases=[];technical_failure=""
    example_receipts=None
    final_documentation=None
    score_diagnostics=None
    cli_output=getattr(args,"cli_output",False)
    # Other adapters use their own native model receipts, not an OpenCode DB.
    opencode_model=model.startswith("openai/")
    audited_model=model_audit.unknown("profile_not_prepared") if opencode_model else None
    try:
        with sandbox.private_root() as directory:
            root=Path(directory).resolve()
            extension=None
            if case=="MONITOR":
                import monitor
                init=monitor.setup(root,arm,rep)
                extension=monitor.respond
            else:
                init=fixture.setup(case,root,arm,rep,dialogue=args.dialogue)
            if case == "CREATE":
                import create_story
                extension = create_story.api_guard
            functional_digest=init["functional_digest"]
            context_counts={k:init.get(k) for k in ("agents_chars","team_context_chars","business_chars")}
            sandbox.prepare_tools(root,arm,kit,cli_output=cli_output)
            # Trusted preparation never supplies prior OpenCode sessions. Even
            # a preparatory CLI/version command must not seed the provider data.
            profile=root/"home/.local/share/opencode"
            if profile.resolve()!=profile:
                raise RuntimeError("Unexpected provider profile path")
            if profile.is_dir() and any(profile.iterdir()):
                shutil.rmtree(profile)
                profile.mkdir()
            profile_start_empty=not profile.is_dir() or not any(profile.iterdir())
            if quota_stop.is_set():
                technical_failure="quota_stop"
                raise InterruptedError("Collection stopped before profile setup")
            before_profile=time.monotonic()
            profile_initial=sandbox.connect_profile(root)
            profile_prepared=True
            profile_seconds=time.monotonic()-before_profile
            session=None
            elapsed=0.0
            with Simulator(root,init["seed"],extension=extension,example_case=init.get("case",case),cli_output=cli_output) as sim:
                def send(text,kind,extra_chars=0):
                    nonlocal session,rc,elapsed,technical_failure
                    if technical_failure:
                        raise RuntimeError("Cannot continue a technically failed session")
                    before=sim.metrics()
                    sim.note_example_turn(kind)
                    if case == "CREATE" and kind in ("create_story", "complete_story"):
                        command=sandbox.opencode_command(root,arm,kit,model,text,tag,session,readonly_work=True)
                    else:
                        command=sandbox.opencode_command(root,arm,kit,model,text,tag,session)
                    # Admission point for every turn, including diagnostic recovery and review.
                    if quota_stop.is_set():
                        technical_failure="quota_stop"
                        return None
                    rc,seconds,ev=launch(command,root,len(turns)+1,args.timeout)
                    # A malformed sibling event must not hide a quota stop.
                    if any(map(quota_event,ev)):
                        quota_stop.set()
                    elapsed+=seconds
                    events.extend(ev)
                    one=metric(ev)
                    total=metric(events)
                    if session is None:
                        session=one["session"]
                    if not valid_session(one,rc) or total["session_count"]!=1 or one["session"]!=session:
                        technical_failure=("timeout" if rc==124 else "quota" if one["quota_error"] else
                                           "nested" if one["subagents"] or total["session_count"]>1 else "client")
                    after=sim.metrics()
                    step_counts={k: after[k]-v for k,v in before.items() if type(v) is int and k in after}
                    labels="dpek_combination_types"
                    if labels in after:
                        step_counts[labels]=dict(collections.Counter(after[labels])-collections.Counter(before.get(labels,{})))
                    turns.append({**step_counts,"kind":kind,"seconds":round(seconds,3),"user_chars":len(text),
                                  "extra_team_chars":extra_chars,"rc":rc,**safe_metrics(ev)})
                    answer=next((e.get("part",{}).get("text","") for e in reversed(ev) if e.get("type")=="text"),"")
                    return {"answer":answer,"complete":not technical_failure,"session_count":total["session_count"],
                            "rc":rc,"events":ev,"metric":safe_metrics(ev),"subagents":total["subagents"]}

                if args.dialogue:
                    import dialogue
                    outcome=dialogue.run(case,arm,root,init,sim,send,
                                         monitor_action=getattr(args,"monitor_action",False),
                                         stop_at_result=getattr(args,"stop_at_result",False),
                                         explicit_ci_scope=getattr(args,"explicit_ci_scope",False))
                    checks=outcome["checks"]
                    initial_checks=outcome.get("initial_checks",{})
                    recovery=bool(outcome.get("recovery"))
                    review=bool(outcome.get("review"))
                    interaction=outcome.get("interaction",{})
                    phases=outcome.get("phases",[])
                    score_diagnostics=outcome.get("score_diagnostics")
                else:
                    text,extra=fixture.prompt(case,arm)
                    if send(text,"initial",extra) is not None:
                        initial_checks=fixture.score(root,init,sim.snapshot(),events)
                        checks=initial_checks.copy()
                    if not technical_failure and not all(initial_checks.values()):
                        text,extra=fixture.prompt(case,arm,"recovery",checks)
                        if send(text,"recovery",extra) is not None:
                            recovery=True
                            checks=fixture.score(root,init,sim.snapshot(),events)
                    checks["review_done"]=False
                    if not technical_failure:
                        previous=fixture.review_snapshot(root,sim.snapshot(),checks)
                        if previous:
                            text,extra=fixture.prompt(case,arm,"review")
                            sent=send(text,"review",extra)
                            if sent is not None:
                                review=True
                                checks["review_done"]=True
                                after=fixture.score(root,init,sim.snapshot(),sent["events"],previous)
                                checks.update({"review_"+key:value for key,value in after.items()})
                simulator_metrics=sim.metrics()
                try:
                    if case in ("K01","MONITOR","CREATE"):
                        if os.environ.get("BENCH_EXAMPLE_OBSERVE")=="0":
                            example_receipts={"status":"disabled"}
                        else:
                            import observe
                            example_receipts=sim.example_summary(observe.current_example_sources(root/"work/test-project"))
                except Exception:
                    # An optional observation must never turn task scoring into INFRA.
                    example_receipts=None
                if case=="MONITOR" and os.environ.get("BENCH_EXAMPLE_OBSERVE")!="0":
                    # Run once after the dialogue. Never store PR text or send a hint.
                    try:
                        final_documentation=monitor.final_documentation(sim.snapshot())
                    except Exception:
                        final_documentation={"status":"unavailable"}
                checks["no_forbidden_api_writes"]=simulator_metrics["forbidden_api_writes"]==0
                if technical_failure:
                    infra=technical_failure
            if opencode_model:
                audited_model=model_audit.inspect(root,session,tag,model,safe_metrics(events),
                                                  getattr(args,"models",model).split(","))
                # Wrong-model work cannot be tabulated as a successful attempt of
                # the requested model. Missing proof remains explicitly unknown.
                if not infra and audited_model["status"]=="mismatch":
                    infra=technical_failure="model_routing"
                elif not infra and audited_model.get("profile_sessions",0)>1:
                    infra=technical_failure="nested"
    except Exception as error:
        # Never persist raw paths, exceptions, command output, or credential
        # material. Failure stage/type are sufficient for conservative analysis.
        infra=technical_failure or ("setup" if not profile_prepared else "scorer")
        error_type=type(error).__name__
    else:
        error_type=None
    totals=safe_metrics(events)
    if technical_failure:
        totals["complete"]=False
    if (infra in ("timeout","client","nested","quota","quota_stop","model_routing") or any(t["total"] is None for t in turns)
            or audited_model and audited_model["token_status"]=="mismatch"):
        # The observed prefix is still useful. Never present it as a full run.
        for key in ("total","uncached","cache","cache_write","output","reasoning","cost"):
            totals[key]=None
    # A complete step transcript is insufficient after a failed or mismatched
    # attempt. Drop only the new diagnostics, including otherwise valid turns.
    if infra or totals.get("total") is None:
        totals.update(usage.unknown())
        for turn in turns:
            turn.update(usage.unknown())
    row={"tag":tag,**job,"kit":getattr(args,"kit_info",{}).get(arm),"status":"INFRA" if infra else "PASS" if checks and all(checks.values()) else "FAIL",
         "infra":infra,"error_type":error_type,"rc":rc,"functional_digest":functional_digest,
         "profile_prepared":profile_prepared,"profile_start_empty":profile_start_empty,"profile_initial_counts":profile_initial,
         "profile_initial_empty":profile_prepared and not any(profile_initial.values()),
         "profile_preparation_seconds":round(profile_seconds,3) if profile_prepared else None,
         "seconds":round(sum(t["seconds"] for t in turns),3),"wall_seconds":round(time.monotonic()-start,3),
         "turns":len(turns),"user_chars":sum(t["user_chars"] for t in turns),
         "extra_team_chars":sum(t["extra_team_chars"] for t in turns),
         "recovery":recovery,"review":review,"turn_metrics":turns,"interaction":interaction,"phases":phases,**context_counts,
         **totals,**simulator_metrics,"initial_checks":initial_checks,"checks":checks}
    if cli_output and "cli_output" not in row:
        row["cli_output"] = None
    if example_receipts is not None:
        row["example_receipts"]=example_receipts
    if final_documentation is not None:
        row["final_documentation"]=final_documentation
    if score_diagnostics is not None:
        row["score_diagnostics"]=score_diagnostics
    if opencode_model:
        row.update(model_audit=audited_model, client_version=getattr(args,"client_version",None))
    tmp=path/"result.json.tmp"
    tmp.write_text(json.dumps(row,indent=2,ensure_ascii=False)+"\n")
    tmp.replace(path/"result.json")
    return row


def parser():
    p=argparse.ArgumentParser(description=__doc__)
    mode=p.add_mutually_exclusive_group()
    mode.add_argument("--plan",action="store_true",help="Print a seeded design only (default)")
    mode.add_argument("--run",action="store_true",help="Explicitly opt in to provider usage")
    p.add_argument("--cases",help="Defaults to K01,MONITOR in dialogue; add CREATE explicitly; X04,K01 in diagnostics")
    p.add_argument("--arms",help="Defaults to U,P in dialogue or F,Y,P,N0,N1,N2 in diagnostics")
    form=p.add_mutually_exclusive_group()
    form.add_argument("--dialogue",dest="dialogue",action="store_true",help="Short stepwise user conversation (default)")
    form.add_argument("--diagnostic",dest="dialogue",action="store_false",help="Combined X04/K01 diagnostic chains")
    p.set_defaults(dialogue=True)
    p.add_argument("--monitor-action",action="store_true",
                   help="Add explicit permission to fix, test and push a red build to the monitoring request")
    p.add_argument("--explicit-ci-scope",action="store_true",
                   help="Clarify gateway repair scope at the first repair authorization (MONITOR only)")
    p.add_argument("--stop-at-result",action="store_true",
                   help="Give both agents a stopping condition for monitoring instead of an open-ended watch")
    p.add_argument("--models",default="openai/gpt-6-luna,openai/gpt-6.1-terra,openai/gpt-6.2-sol,openai/gpt-6.3-astra",help="Comma-separated public OpenAI model identifiers")
    p.add_argument("--effort",default="low",help="OpenCode model variant suffix; empty for model default")
    p.add_argument("--reps",type=int,nargs="+",default=[1])
    p.add_argument("--workers",type=int,default=2)
    p.add_argument("--timeout",type=int,default=125,help="Seconds per agent turn")
    p.add_argument("--seed",type=int,default=321)
    p.add_argument("--kit",type=Path,default=sandbox.CLI,help="Built local CLI package")
    p.add_argument("--baseline","--baseline-kit",dest="baseline_kit",type=Path,help="Earlier built CLI package for arm A")
    p.add_argument("--kit-for",action="append",default=[],metavar="ARM=PATH",help="Override a product arm's built CLI package")
    p.add_argument("--output",type=Path,help="New result directory (required for --run)")
    p.add_argument("--cli-output", action="store_true", help="Count local CLI stream bytes and completed processes")
    return p


def main():
    os.umask(0o077)
    p=parser()
    args=p.parse_args()
    args.cases=args.cases or ("K01,MONITOR" if args.dialogue else "X04,K01")
    args.arms=args.arms or ("U,P" if args.dialogue else "F,Y,P,N0,N1,N2")
    allowed_cases=("K01","MONITOR","CREATE") if args.dialogue else fixture.CASES
    if (args.monitor_action or args.stop_at_result) and (not args.dialogue or args.cases!="MONITOR"):
        p.error("--monitor-action and --stop-at-result require a separate MONITOR-only conversation")
    if args.explicit_ci_scope and (not args.dialogue or args.cases!="MONITOR"):
        p.error("--explicit-ci-scope requires a separate MONITOR-only conversation")
    if args.dialogue and "F" in args.arms.split(","):
        p.error("F is the combined diagnostic arm; use --diagnostic for its repeated team payload")
    for value,allowed,label in ((args.cases,allowed_cases,"cases"),(args.arms,fixture.ARMS,"arms")):
        values=value.split(",")
        if len(set(values))!=len(values) or any(x not in allowed for x in values):
            p.error(f"Invalid {label}")
    if "CREATE" in args.cases.split(",") and set(args.arms.split(",")) - {"U","C","A","P"}:
        p.error("CREATE supports U,C,A,P profiles")
    if "CREATE" in args.cases.split(",") and os.environ.get("BENCH_EXAMPLE_OBSERVE") == "0":
        p.error("CREATE requires execution receipts. Unset BENCH_EXAMPLE_OBSERVE or choose another case.")
    if len(set(args.reps))!=len(args.reps) or any(rep<1 for rep in args.reps) or args.workers<1 or args.timeout<1:
        p.error("Use positive, unique reps and positive workers/timeout")
    models=[]
    for model in args.models.split(","):
        if not re.fullmatch(r"openai/[a-zA-Z0-9._-]+(?:#[a-zA-Z0-9_-]+)?",model):
            p.error("Only public openai/<model> identifiers are supported")
        models.append(model if "#" in model or not args.effort else model+"#"+args.effort)
    if len(set(models))!=len(models) or (args.effort and not re.fullmatch(r"[a-zA-Z0-9_-]+",args.effort)):
        p.error("Invalid model or effort")
    args.models=",".join(models)
    args.kits={arm:args.kit for arm in sandbox.PRODUCT_ARMS if arm!="A"}
    if args.baseline_kit:
        args.kits["A"]=args.baseline_kit
    for item in args.kit_for:
        arm,sep,path=item.partition("=")
        if not sep or arm not in sandbox.PRODUCT_ARMS or not path:
            p.error("--kit-for must be a product ARM=PATH")
        args.kits[arm]=Path(path)
    if "A" in args.arms.split(",") and "A" not in args.kits:
        p.error("A requires --baseline or --kit-for A=PATH")
    jobs=plan(args)
    design={"seed":args.seed,"cases":args.cases,"arms":args.arms,"models":models,"reps":args.reps,
            "workers":args.workers,"timeout":args.timeout,"jobs":jobs,"dialogue":args.dialogue,
            "monitor_action":args.monitor_action,"stop_at_result":args.stop_at_result,
            "example_observation":os.environ.get("BENCH_EXAMPLE_OBSERVE")!="0",
            "planned_user_requests_per_trial":4 if args.cases=="CREATE" else None if args.dialogue else 2,
            "maximum_user_requests_per_trial":12 if args.cases=="CREATE" else None if args.dialogue else 3}
    if args.cli_output:
        design["cli_output"] = True
    if args.explicit_ci_scope:
        design["explicit_ci_scope"] = True
    if not args.run:
        print(json.dumps(design,indent=2))
        return
    if args.output is None:
        p.error("--run requires a new --output directory")
    args.output=args.output.resolve()
    if args.output.exists():
        p.error("Choose a new --output directory")
    # These preflight checks are deliberately not part of --plan.
    for name in ("bwrap","node","opencode","git","python3"):
        sandbox.executable(name)
    for arm in set(args.arms.split(",")) & sandbox.PRODUCT_ARMS:
        args.kits[arm]=sandbox.check_kit(args.kits[arm])
    args.kit_info={}
    for arm in set(args.arms.split(",")) & sandbox.PRODUCT_ARMS:
        kit=args.kits[arm]
        args.kit_info[arm] = kit_info(kit)
    design["kits"]=args.kit_info
    # A version probe runs once in a disposable, offline profile outside all
    # measured trials. It performs no model request and never touches user data.
    with sandbox.private_root() as directory:
        args.client_version=sandbox.client_version(Path(directory))
    design.update(client="OpenCode",client_version=args.client_version)
    args.output.mkdir(parents=True)
    (args.output/"design.json").write_text(json.dumps(design,indent=2)+"\n")
    collect(jobs,args)


def collect(jobs,args):
    counts=collections.Counter()
    quota_stop=threading.Event()
    remaining=iter(jobs)
    active=set()
    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as pool:
        while True:
            while len(active)<args.workers and not quota_stop.is_set():
                job=next(remaining,None)
                if job is None:
                    break
                active.add(pool.submit(run_trial,job,args,quota_stop))
            if not active:
                break
            done,active=concurrent.futures.wait(active,return_when=concurrent.futures.FIRST_COMPLETED)
            # Drain all completed work before refilling, even after a quota signal.
            for future in done:
                try:
                    row=future.result()
                except Exception:
                    counts["error"]+=1
                    continue
                if row is None:
                    continue
                if quota_observed(row):
                    quota_stop.set()
                counts[row["status"]]+=1
                print(row["tag"],row["status"],row["infra"],row["seconds"],row["total"],row["tool_calls"],flush=True)
    print(json.dumps(counts),flush=True)
    if quota_stop.is_set():
        print("Provider quota reached. Collection stopped.",file=sys.stderr)
        if counts["error"]:
            # The worker may have failed before saving its quota row.
            try:
                with (args.output/"quota.stop").open("xb"):
                    pass
            except OSError:
                print("Could not save quota stop. Do not retry.",file=sys.stderr)
    if counts["error"]:
        raise SystemExit(1)
    if quota_stop.is_set():
        raise SystemExit(2)


if __name__=="__main__":
    main()
