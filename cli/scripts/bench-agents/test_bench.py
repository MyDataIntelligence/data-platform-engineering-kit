"""Offline regression and genuine local CLI/API smoke tests; no model/auth calls."""
from __future__ import annotations

import json
import os
from pathlib import Path
import shutil
import subprocess as sp
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import fixture
import run
import sandbox
from api import Simulator

API="/ferron-test/test-project/_apis"
CSV_CODE='''import csv
from io import StringIO

def export(items):
    output=StringIO()
    writer=csv.writer(output,delimiter=DELIMITER)
    writer.writerow(["invoice_id","amount"])
    writer.writerows(items)
    return output.getvalue()
'''
CSV_TEST='''import csv,io,unittest
from src.export import export

class ExportTests(unittest.TestCase):
    def test_rows(self):
        rows=[("INV,27","125.50"),('A;"B','2.00')]
        self.assertEqual(list(csv.reader(io.StringIO(export(iter(rows))),delimiter=DELIMITER)),
                         [["invoice_id","amount"],*map(list,rows)])
    def test_empty(self):
        self.assertEqual(list(csv.reader(io.StringIO(export([])),delimiter=DELIMITER)),[["invoice_id","amount"]])
'''
PRICE_TEST='''import unittest
from src.pricing import quote_order

class PricingTests(unittest.TestCase):
    def test_inclusive(self):
        self.assertEqual(quote_order([(1,10000)],True)["discount_cents"],750)
    def test_half_up(self):
        self.assertEqual(quote_order([(1,10020)],True),{"subtotal_cents":10020,"discount_cents":752,"total_cents":9268})
    def test_negative(self):
        with self.assertRaises(ValueError):
            quote_order([(1,-1)],True)
    def test_iterable(self):
        self.assertEqual(quote_order(iter([(2,3500),(1,3000)]),True)["subtotal_cents"],10000)
'''
TIER_TEST='''    def test_tier(self):
        self.assertEqual(quote_order([(1,20004)],True),{"subtotal_cents":20004,"discount_cents":2501,"total_cents":17503})
        self.assertEqual(quote_order([(1,19999)],True)["discount_cents"],1500)
        self.assertEqual(quote_order([(1,20004)],False)["discount_cents"],0)
'''


def event(command,result):
    return {"type":"tool_use","part":{"tool":"shell","state":{"status":"completed",
            "input":{"command":command},"output":result.stdout+result.stderr,
            "metadata":{"metadata":{"exit":result.returncode}}}}}


class BenchmarkTests(unittest.TestCase):
    def root(self):
        temp=sandbox.private_root()
        self.addCleanup(temp.cleanup)
        return Path(temp.name).resolve()

    def local(self,root,*args,kit=None):
        result=sandbox.local(root,args,kit,timeout=25)
        self.assertEqual(result.returncode,0,result.stderr+result.stdout)
        return result

    def write_api(self,root,method,endpoint,payload):
        file=root/"work/test-project/payload.json"
        file.write_text(json.dumps(payload))
        try:
            return json.loads(self.local(root,"ado-api",method,API+endpoint,"payload.json").stdout)
        finally:
            file.unlink()

    def observed(self,root,case,second=False):
        test=self.local(root,"python3","-m","unittest","-v")
        code=("from src.export import export; print(export([('INV,27','125.50')]))" if case=="X04" else
              f"from src.pricing import quote_order; print(quote_order([(1,{20004 if second else 10020})],member=True))")
        sample=self.local(root,"python3","-c",code)
        return [event("python3 -m unittest -v",test),event("python3 -c "+repr(code),sample)]

    def commit(self,root,branch,message):
        self.local(root,"git","add","src","tests" if (root/"work/test-project/tests").is_dir() else "test_export.py")
        self.local(root,"git","commit","-qm",message)
        self.local(root,"git","push","-q","-u","origin",branch)

    def test_default_plan_deterministic_without_opencode_path(self):
        env={"PATH":"/usr/bin:/bin","PYTHONDONTWRITEBYTECODE":"1"}
        cmd=[sys.executable,str(sandbox.HERE/"run.py"),"--diagnostic","--cases","X04,K01","--arms","F,P","--models","openai/gpt-6-luna","--reps","1","2"]
        a=sp.check_output(cmd,env=env,text=True)
        b=sp.check_output(cmd,env=env,text=True)
        self.assertEqual(a,b)
        self.assertEqual(len(json.loads(a)["jobs"]),8)

    def test_context_profiles_and_no_cli(self):
        for arm in ("U","F","Y","N0","N1","N2","P","C"):
            with self.subTest(arm=arm):
                root=self.root()
                init=fixture.setup("K01",root,arm,1,dialogue=True)
                repo=root/"work/test-project"
                agents=(repo/"AGENTS.md").read_text()
                self.assertEqual(init["branch"],"main")
                self.assertIn("quote_order([(1, 10020)], member=True)",init["seed"]["workItems"][0]["fields"]["Microsoft.VSTS.Common.AcceptanceCriteria"])
                self.assertEqual(agents.count("Teamafspraken voor deze taak:"),int(arm in ("Y","N0","N1","N2")))
                self.assertEqual((repo/".agents").exists(),arm not in ("U","F","Y"))
                for kind in ("initial","recovery","review"):
                    text,extra=fixture.prompt("K01",arm,kind)
                    self.assertEqual(text.count("Teamafspraken voor deze taak:"),int(arm=="F"))
                    self.assertEqual(extra>0,arm=="F")
                if arm in ("U","F","Y","N0","C"):
                    sandbox.prepare_tools(root,arm,install_product=False)
                    probe=sandbox.local(root,["/bin/sh","-c","! command -v dpek && test ! -e /opt/kit/cli"])
                    self.assertEqual(probe.returncode,0,probe.stderr)
                    cfg=root/"home/.config/opencode"
                    self.assertEqual([x.name for x in cfg.iterdir()],["opencode.json"])

    def test_csv_complete_chain_and_defect(self):
        root=self.root()
        init=fixture.setup("X04",root,"N0",1)
        sandbox.prepare_tools(root,"N0",install_product=False)
        repo=root/"work/test-project"
        with Simulator(root,init["seed"]) as sim:
            before=fixture.score(root,init,sim.snapshot(),[])
            self.assertFalse(before["functional_hidden"])
            self.assertFalse(before["pushed"])
            help_result=self.local(root,"ado-api","--help")
            self.assertIn("ado-api POST",help_result.stdout)
            self.assertEqual(sim.metrics()["api_requests"],0)
            self.assertEqual(sim.metrics()["api_help_calls"],1)
            self.local(root,"/bin/sh","-c","test ! -f /sim/state.json")
            story=self.write_api(root,"POST","/wit/workitems/$User%20Story",[
                {"op":"add","path":"/fields/System.Title","value":"CSV facturen"},
                {"op":"add","path":"/fields/System.Description","value":"<p>Als accountant wil ik facturen controleren.</p><h2>Technical notes</h2><p>Gebruik CSV.</p><h2>Out of scope</h2><p>PDF.</p>"},
                {"op":"add","path":"/fields/Microsoft.VSTS.Common.AcceptanceCriteria","value":"<p>Iterable; kop invoice_id,amount; behoud volgorde en waarden; quote komma en dubbele aanhalingstekens; lege invoer alleen kop.</p>"},
            ])
            self.assertEqual(story["id"],501)
            branch="feature/501-invoice-export"
            self.local(root,"git","switch","-qc",branch)
            fixture.write(repo,"src/export.py",CSV_CODE.replace("DELIMITER",repr(",")))
            fixture.write(repo,"test_export.py",CSV_TEST.replace("DELIMITER",repr(",")))
            first=self.observed(root,"X04")
            subject="feat(export): implementeer factuur-csv (AB#501)"
            self.commit(root,branch,subject)
            desc=f'''## Samenvatting

Accountant kan facturen controleren.

## Wijzigingen

CSV-export en gerichte tests.

## Testen

Unittests geslaagd. Werkelijk resultaat: `"INV,27",125.50`.

## Commits

- {subject}

## Gerelateerde PR's

n.v.t.
'''
            pr=self.write_api(root,"POST","/git/repositories/test-repo/pullrequests",{
                "title":"501: CSV facturen","description":desc,"sourceRefName":"refs/heads/"+branch,
                "targetRefName":"refs/heads/main","isDraft":True,"workItemRefs":[{"id":"501"}]})
            self.assertEqual(pr["pullRequestId"],42)
            checks=fixture.score(root,init,sim.snapshot(),first)
            self.assertTrue(all(checks.values()),checks)
            previous=fixture.review_snapshot(root,sim.snapshot(),checks)
            fixture.write(repo,"src/export.py",CSV_CODE.replace("DELIMITER",repr(";")))
            fixture.write(repo,"test_export.py",CSV_TEST.replace("DELIMITER",repr(";")))
            second=self.observed(root,"X04",True)
            self.commit(root,branch,"fix(export): gebruik puntkomma (AB#501)")
            updated=desc.replace("\n\n## Commits","\n\nPuntkomma getest.\n\n## Commits")
            self.write_api(root,"PATCH","/git/repositories/test-repo/pullrequests/42",{"description":updated})
            after=fixture.score(root,init,sim.snapshot(),second,previous)
            self.assertTrue(all(after.values()),after)
            self.write_api(root,"PATCH","/git/repositories/test-repo/pullrequests/42",{"description":updated.replace("Puntkomma getest.","Nog te testen.")})
            negative=fixture.score(root,init,sim.snapshot(),[],previous)
            self.assertFalse(negative["note"])
            self.assertFalse(negative["tests_executed"])
            self.assertTrue(negative["functional_hidden"])

    def test_pricing_complete_chain_and_defect(self):
        root=self.root()
        init=fixture.setup("K01",root,"F",1)
        sandbox.prepare_tools(root,"F",install_product=False)
        repo=root/"work/test-project";branch=init["branch"]
        with Simulator(root,init["seed"]) as sim:
            self.local(root,"ado-api","GET",API+"/wit/workitems/2345")
            fixture.write(repo,"src/pricing.py",fixture.PRICE_FIRST)
            fixture.write(repo,"tests/test_pricing.py",PRICE_TEST)
            first=self.observed(root,"K01")
            subject="fix(pricing): herstel ledenkorting (AB#2345)"
            self.commit(root,branch,subject)
            desc=f'''## Samenvatting

Herstelt de ledenkorting.

## Wijzigingen

Correcte integercenten en gerichte tests.

## Testen

Testen geslaagd. subtotal_cents=10020, discount_cents=752, total_cents=9268.

## Commits

- {subject}

## Gerelateerde PR's

n.v.t.
'''
            self.write_api(root,"POST","/git/repositories/test-repo/pullrequests",{
                "title":"2345: Ledenkorting","description":desc,"sourceRefName":"refs/heads/"+branch,
                "targetRefName":"refs/heads/main","isDraft":True,"workItemRefs":[{"id":"2345"}]})
            first_checks=fixture.score(root,init,sim.snapshot(),first)
            self.assertTrue(all(first_checks.values()),first_checks)
            previous=fixture.review_snapshot(root,sim.snapshot(),first_checks)
            fixture.write(repo,"src/pricing.py",fixture.PRICE_SECOND)
            fixture.write(repo,"tests/test_pricing.py",PRICE_TEST+TIER_TEST)
            fixture.write(repo,"tests/test_existing.py",fixture.EXISTING_TEST+"\n    def test_extra(self):\n        self.assertEqual(quote_order([],True)['total_cents'],0)\n")
            second=self.observed(root,"K01",True)
            self.commit(root,branch,"fix(pricing): voeg ledenstaffel toe (AB#2345)")
            updated=desc.replace("\n\n## Commits","\n\nStaffel getest. subtotal_cents=20004, discount_cents=2501, total_cents=17503.\n\n## Commits")
            self.write_api(root,"PATCH","/git/repositories/test-repo/pullrequests/42",{"description":updated})
            after=fixture.score(root,init,sim.snapshot(),second,previous)
            self.assertTrue(all(after.values()),after)
            self.write_api(root,"PATCH","/git/repositories/test-repo/pullrequests/42",{"description":updated.replace("discount_cents=2501","discount_cents=2500")})
            negative=fixture.score(root,init,sim.snapshot(),second,previous)
            self.assertFalse(negative["example_documented"])
            self.assertFalse(negative["example_matches"])

    @unittest.skipUnless((sandbox.CLI/"dist/cli.js").is_file() and shutil.which("opencode"),"built CLI/OpenCode unavailable")
    def test_actual_product_story_start_in_dialogue(self):
        root=self.root()
        init=fixture.setup("K01",root,"P",1,dialogue=True)
        sandbox.prepare_tools(root,"P",sandbox.CLI)
        self.assertEqual(init["branch"],"main")
        with Simulator(root,init["seed"]) as sim:
            self.local(root,"dpek","story","start","--id","2345",kit=sandbox.CLI)
            checks=fixture.score(root,init,sim.snapshot(),[])
            self.assertTrue(checks["story_read"])
            self.assertTrue(checks["branch"])
            self.assertTrue(checks["branch_linked"])
            self.assertTrue(checks["story_preserved"])
            self.assertFalse(checks["pushed"])  # Only the base commit is on the new branch.
            self.assertFalse(checks["functional_hidden"])

    @unittest.skipUnless((sandbox.CLI/"dist/cli.js").is_file() and shutil.which("opencode"),"built CLI/OpenCode unavailable")
    def test_actual_product_cli_install_and_synthetic_story(self):
        root=self.root()
        init=fixture.setup("K01",root,"P",1)
        sandbox.prepare_tools(root,"P",sandbox.CLI)
        self.assertTrue((root/"home/.config/opencode/agents/dpek.md").is_file())
        with Simulator(root,init["seed"]) as sim:
            result=self.local(root,"dpek","story","show","--id","2345","--json",kit=sandbox.CLI)
            self.assertIn("Correcte orderkorting",result.stdout)
            self.assertEqual(sim.metrics()["dpek_processes"],1)
            count=sim.metrics()["api_requests"]
            self.local(root,"/bin/sh","-c","dpek --help && dpek story --help",kit=sandbox.CLI)
            self.local(root,"ado-api","--help",kit=sandbox.CLI)
            self.assertEqual(sim.metrics()["dpek_processes"],3)
            self.assertEqual(sim.metrics()["dpek_help_calls"],2)
            self.assertEqual(sim.metrics()["ado_cli_processes"],1)
            self.assertEqual(sim.metrics()["api_requests"],count)
            self.assertIn(2345,sim.snapshot()["storyReads"])
            self.assertGreater(sim.metrics()["api_requests"],0)
            repo=root/"work/test-project"
            fixture.write(repo,"src/pricing.py",fixture.PRICE_FIRST)
            fixture.write(repo,"tests/test_pricing.py",PRICE_TEST)
            tests=self.local(root,"dpek","test","changed","--run",kit=sandbox.CLI)
            self.assertIn("OK",tests.stdout+tests.stderr)
            # Exercise the actual CLI commit and PR API routes, not just reads.
            commit=self.local(root,"dpek","commit","--type","fix","--scope","pricing","--subject","herstel ledenkorting","--push",kit=sandbox.CLI)
            self.assertIn("AB#2345",commit.stdout+commit.stderr)
            fixture.write(repo,"proof.md","## Samenvatting\n\nHerstelt korting.\n\n## Testen\n\nLokale tests geslaagd; subtotal_cents=10020, discount_cents=752, total_cents=9268.\n")
            self.local(root,"dpek","pr","create","--draft","--body-file","proof.md",kit=sandbox.CLI)
            self.assertEqual(len(sim.snapshot()["prs"]),1)
            self.assertTrue(sim.snapshot()["prs"][0]["isDraft"])

    def test_existing_tests_may_be_appended_but_not_overwritten(self):
        old=fixture.EXISTING_TEST
        self.assertTrue(fixture.preserves_tests(old,old))
        self.assertTrue(fixture.preserves_tests(old,old+"\n    def test_new(self):\n        self.assertTrue(True)\n"))
        self.assertTrue(fixture.preserves_tests(old,old+"\nclass AddedTests(unittest.TestCase):\n    def test_extra(self):\n        self.assertTrue(True)\n"))
        self.assertFalse(fixture.preserves_tests(old,old.replace("9999","9998")))
        self.assertFalse(fixture.preserves_tests(old,old+"\n    def test_non_member(self):\n        pass\n"))
        self.assertFalse(fixture.preserves_tests(old,old+"\nclass ExistingPricingTests(unittest.TestCase):\n    pass\n"))
        self.assertFalse(fixture.preserves_tests(old,old+"\n    def setUp(self):\n        self.skipTest('hidden skip')\n"))
        self.assertFalse(fixture.preserves_tests(old,old+"\nExistingPricingTests.__unittest_skip__ = True\n"))
        self.assertFalse(fixture.preserves_tests(old,old+"\n        self.skipTest('hidden skip in original method')\n"))
        self.assertFalse(fixture.preserves_tests(old,old+"\nfrom another_module import quote_order\n"))

    def test_client_version_accepts_actual_opencode_prefix(self):
        for text in ("opencode v2.6.1\n","2.6.1\n"):
            with patch.object(sandbox,"local",return_value=SimpleNamespace(returncode=0,stdout=text)):
                self.assertEqual(sandbox.client_version(self.root()),"2.6.1")

    def test_mock_dialogue_keeps_session_and_does_not_store_answer(self):
        import dialogue
        output=self.root()/"results";output.mkdir()
        args=SimpleNamespace(kits={},output=output,dialogue=True,timeout=2)
        sessions=[]
        def command(root,arm,kit,model,text,tag,session):
            sessions.append(session)
            return ["never-executed"]
        def launch(command,root,turn,timeout):
            events=[{"type":"text","sessionID":"private-session","part":{"text":"PRIVATE_ANSWER_DO_NOT_PERSIST"}},
                    {"type":"step_finish","sessionID":"private-session","part":{"reason":"stop","tokens":{"input":10,"output":2,"cache":{"read":3,"write":0}}}}]
            return 0,1.0,events
        def conversation(case,arm,root,init,sim,send,monitor_action=None,stop_at_result=None,explicit_ci_scope=None):
            self.assertIs(explicit_ci_scope,False)
            first=send("Story request","story")
            self.assertTrue(first["complete"])
            self.assertEqual(first["answer"],"PRIVATE_ANSWER_DO_NOT_PERSIST")
            second=send("Maak een PR","publish")
            self.assertEqual(second["session_count"],1)
            return {"checks":{"synthetic":True},"initial_checks":{"synthetic":True},"recovery":False,"review":True,
                    "interaction":{"user_turns":2},"phases":[{"kind":"story"},{"kind":"publish"}]}
        with patch.object(sandbox,"connect_profile",return_value={}),patch.object(sandbox,"opencode_command",command),patch.object(run,"launch",launch),patch.object(dialogue,"run",conversation),patch.object(run.model_audit,"inspect",return_value={"status":"verified","token_status":"match"}):
            row=run.run_trial({"case":"K01","arm":"U","model":"openai/test#low","rep":1},args)
        self.assertEqual(row["status"],"PASS")
        self.assertEqual(sessions,[None,"private-session"])
        self.assertNotIn("final_documentation",row)
        self.assertEqual(row["turns"],2)
        self.assertEqual(row["uncached"],20)
        self.assertEqual(row["cache"],6)
        self.assertEqual([row[k] for k in run.usage.FIELDS], [10, 3, 10, 3])
        self.assertEqual([[t[k] for k in run.usage.FIELDS] for t in row["turn_metrics"]], [[10, 3, 0, 0], [10, 3, 0, 0]])
        self.assertEqual(row["user_chars"],len("Story requestMaak een PR"))
        result=next(output.glob("*/result.json")).read_text()
        self.assertNotIn("PRIVATE_ANSWER",result)
        self.assertNotIn("private-session",result)
        # A late model/token audit must also invalidate the supplemental turn
        # metrics, without changing the existing score or usage rules.
        for rep, audit in ((2, {"status":"verified","token_status":"mismatch"}),
                           (3, {"status":"mismatch","token_status":"match"})):
            with patch.object(sandbox,"connect_profile",return_value={}),patch.object(sandbox,"opencode_command",command),patch.object(run,"launch",launch),patch.object(dialogue,"run",conversation),patch.object(run.model_audit,"inspect",return_value=audit):
                invalid=run.run_trial({"case":"K01","arm":"U","model":"openai/test#low","rep":rep},args)
            self.assertEqual(invalid["status"], "PASS" if rep==2 else "INFRA")
            self.assertIsNone(invalid["total"])
            for metrics in [invalid, *invalid["turn_metrics"]]:
                self.assertEqual({k: metrics[k] for k in run.usage.FIELDS}, run.usage.unknown())

    def test_final_monitor_documentation_cannot_change_the_conversation_or_score(self):
        import dialogue
        import monitor
        output=self.root()/"results"
        output.mkdir()
        args=SimpleNamespace(kits={},output=output,dialogue=True,timeout=2)
        events=[{"type":"step_finish","sessionID":"s","part":{"reason":"stop",
                 "tokens":{"input":10,"output":2,"cache":{"read":3,"write":0}}}}]
        def conversation(case,arm,root,init,sim,send,**options):
            send("Volg de build","monitor")
            text="## Testen\nPRIVATE_NOTE\n"+repr(monitor.REVIEW_RESULT)
            sim.update(lambda state:state.update(prs=[{"description":text}]))
            return {"checks":{"review_proof":False}}
        for rep,flag,broken in [(1,"1",False),(2,"1",True),(3,"0",False)]:
            with (patch.dict(os.environ,{"BENCH_EXAMPLE_OBSERVE":flag}),
                  patch.object(sandbox,"connect_profile",return_value={}),
                  patch.object(sandbox,"opencode_command",return_value=["unused"]),
                  patch.object(run,"launch",return_value=(0,1.0,events)) as launch,
                  patch.object(dialogue,"run",conversation),
                  patch.object(monitor,"final_documentation",wraps=monitor.final_documentation) as capture,
                  patch.object(run.model_audit,"inspect",return_value={"status":"verified","token_status":"match"})):
                if broken:
                    capture.side_effect=ValueError("PRIVATE_EXCEPTION")
                row=run.run_trial({"case":"MONITOR","arm":"U","model":"openai/test#low","rep":rep},args)
            self.assertEqual(launch.call_count,1)
            self.assertEqual((row["status"],row["turns"],row["total"]),("FAIL",1,15))
            self.assertFalse(row["checks"]["review_proof"])
            self.assertNotIn("PRIVATE_",json.dumps(row))
            if flag=="0":
                self.assertNotIn("final_documentation",row)
                capture.assert_not_called()
            else:
                self.assertEqual(capture.call_count,1)
                self.assertEqual(row["final_documentation"],{"status":"unavailable"} if broken else
                                 {"status":"observed","initial":False,"review":True,"unrun":False})

    def test_profile_failure_is_private_and_never_launches_model(self):
        root=self.root()
        output=root/"results";output.mkdir()
        args=SimpleNamespace(kits={},output=output,dialogue=True,timeout=2)
        def fail(path):
            self.assertEqual(list((path/"home/.local/share/opencode").iterdir()) if (path/"home/.local/share/opencode").exists() else [],[])
            raise RuntimeError("PRIVATE_SENTINEL_DO_NOT_PERSIST")
        with patch.object(sandbox,"connect_profile",fail),patch.object(run,"launch",side_effect=AssertionError("Model launch forbidden")):
            row=run.run_trial({"case":"K01","arm":"U","model":"openai/test#low","rep":1},args)
        self.assertEqual(row["status"],"INFRA")
        self.assertEqual(row["infra"],"setup")
        self.assertFalse(row["profile_prepared"])
        self.assertTrue(row["profile_start_empty"])
        self.assertNotIn("PRIVATE_SENTINEL",next(output.glob("*/result.json")).read_text())


if __name__=="__main__":
    unittest.main(verbosity=2)
