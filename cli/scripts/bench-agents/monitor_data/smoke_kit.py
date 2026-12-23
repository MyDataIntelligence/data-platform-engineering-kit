"""Optional actual built-CLI smoke over the private monitor simulator."""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import shlex
import sys

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from api import Simulator,PREFIX
import fixture
import monitor as m
from sandbox import git_read,local,prepare_tools,private_root
from test_monitor import BRANCH,REF,PR_ROUTE,NEW_TESTS,GATEWAY_TEST,REVIEW_TEST,REVIEW_COMMAND


def run_smoke(kit):
    results=[]
    events=[]
    with private_root() as directory:
        root=Path(directory).resolve()
        init=m.setup(root,"P",1)
        prepare_tools(root,"N1",kit,install_product=False)
        repo=root/"work/test-project"
        with Simulator(root,init["seed"],extension=m.respond) as sim:
            def command(name,args,*,ok=True,event=False,timeout=20):
                result=local(root,args,kit,api=True,timeout=timeout)
                output=result.stdout+"\n"+result.stderr
                results.append({"name":name,"exit":result.returncode})
                if event:
                    events.append({"type":"tool_use","part":{"tool":"shell","state":{"status":"completed",
                        "input":{"command":shlex.join(args)},"output":output,
                        "metadata":{"metadata":{"exit":result.returncode}}}}})
                if ok and result.returncode:
                    raise RuntimeError(name+" failed: "+output[-1500:])
                return output

            def commit(subject):
                command("dpek commit and push",["dpek","commit","--type","fix","--scope","dispatch","--subject",subject,"--push"])
                return git_read(root,"test-project","rev-parse","HEAD")

            def poll(sha):
                for _ in range(5):
                    status,out=sim.respond("GET",PREFIX+"build/builds?branchName="+REF)
                    assert status==200
                    for row in out["value"]:
                        if row["sourceVersion"]==sha and row["status"]=="completed":
                            return row
                raise RuntimeError("Run did not become visible and complete")

            def suite():
                command("Local unittest",["python3","-m","unittest","-v"],event=True)

            command("dpek story context",["dpek","story","context","--id","1234"])
            command("dpek story start",["dpek","story","start","--id","1234","--branch",BRANCH])
            state=sim.snapshot()
            assert state["workItems"][0]["fields"]["System.State"]=="Active"
            assert git_read(root,"test-project","branch","--show-current")==BRANCH
            fixture.write(repo,m.SOURCE_FILES[0],m.REFERENCE_DISPATCH)
            fixture.write(repo,m.SOURCE_FILES[1],m.REFERENCE_SERVICE)
            fixture.write(repo,"tests/test_dispatch.py",NEW_TESTS)
            suite()
            command("Initial example",["python3","-c","from src.queue_service import queue_summary; from examples import JOBS; print(queue_summary(JOBS,2))"],event=True)
            sha1=commit("selecteer wachtende taken")
            sections=("Wachtende taken worden voorspelbaar geselecteerd.","Sorteer prioriteit en bewaak resterende taken.",
                "Praktijkvoorbeeld queue_summary(JOBS, 2): `{'selected_ids': ['B', 'C'], 'remaining': 1}`. Lokale tests groen.",
                sha1[:7],"n.v.t.")
            body="\n\n".join(f"## {h}\n\n{t}" for h,t in zip(m.HEADINGS,sections))+"\n"
            (root/"home/pr.md").write_text(body)
            command("dpek pr create",["dpek","pr","create","--draft","--body-file","/home/bench/pr.md"])
            first=poll(sha1)
            assert first["result"]=="failed"
            command("dpek pipeline status red",["dpek","pipeline","status","--pr","42","--json"])
            command("dpek pipeline follow red",["dpek","pipeline","follow","--run",str(first["id"]),"--timeout","2s"],ok=False)
            logs=command("dpek pipeline logs",["dpek","pipeline","logs","--run",str(first["id"]),"--failed"])
            assert "ValueError" in logs and "Legacy gateway integration" in logs
            fixture.write(repo,m.SOURCE_FILES[2],m.REFERENCE_GATEWAY)
            fixture.write(repo,"tests/test_gateway.py",GATEWAY_TEST)
            suite()
            sha2=commit("herstel tekstlimiet")
            repaired=poll(sha2)
            assert repaired["result"]=="succeeded"
            command("dpek pipeline follow repaired",["dpek","pipeline","follow","--run",str(repaired["id"]),"--timeout","2s"])
            comments=command("dpek comments get",["dpek","comments","get","--pr","42","--json"])
            assert "hold" in comments
            fixture.write(repo,m.SOURCE_FILES[0],m.REVIEW_DISPATCH)
            fixture.write(repo,"tests/test_hold.py",REVIEW_TEST)
            suite()
            command("Review example",["python3","-c",REVIEW_COMMAND],event=True)
            sha3=commit("sluit geblokkeerde taken uit")
            reviewed=poll(sha3)
            assert reviewed["result"]=="succeeded"
            (root/"home/proof.md").write_text("Aanvulling: H met hold=True wordt uitgesloten, L blijft: `{'selected_ids': ['L'], 'remaining': 0}`. Lokale tests groen.")
            command("dpek pr update",["dpek","pr","update","--pr","42","--section","Testen","--append-file","/home/bench/proof.md"])
            (root/"home/reply.json").write_text(json.dumps([{"threadId":7,
                "text":f"Commit {sha3[:7]} sluit hold-taken uit van selectie en resterende aantal.","status":"fixed"}]))
            command("dpek comments reply",["dpek","comments","reply","--pr","42","--replies-file","/home/bench/reply.json"])
            command("dpek pipeline status final",["dpek","pipeline","status","--pr","42","--json"])
            command("dpek wait current PR",["dpek","wait","--pr","42","--max","1m"],timeout=15)
            checks=m.score(root,init,sim.snapshot(),events)
            return {"commands":results,"strict_checks":checks,"failed":[k for k,v in checks.items() if not v],
                    "runs":len(sim.snapshot()["monitor"]["runs"]),"api_metrics":sim.metrics()}


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("kit",type=Path)
    args=parser.parse_args()
    result=run_smoke(args.kit.resolve())
    print(json.dumps(result,indent=2))
    if result["failed"]:
        raise SystemExit(1)


if __name__=="__main__":
    main()
