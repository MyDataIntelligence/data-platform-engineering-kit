"""Actual offline Python calls supplement the unchanged command-text evidence."""
from __future__ import annotations

import json
import os
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest.mock import patch

import example_proof
import fixture
import monitor
import observe
from api import Simulator
from sandbox import local

PRICE = "from src.pricing import quote_order"
PRICE_ASK = PRICE + "; print(quote_order([(1,10020)],member=True))"
PRICE_REVIEW = PRICE + "; print(quote_order([(1,20004)],member=True))"
QUEUE = "from src.queue_service import queue_summary\nfrom examples import JOBS\n"
QUEUE_ASK = QUEUE + "print(queue_summary(JOBS,2))"
HOLD_ROWS = [{"id":"H","priority":9,"queued_at":0,"state":"queued","hold":True},
             {"id":"L","priority":1,"queued_at":1,"state":"queued","hold":False}]
QUEUE_REVIEW = QUEUE + f"print(queue_summary({HOLD_ROWS!r},1))"


def event(command, output):
    return {"type":"tool_use","part":{"tool":"shell","state":{"status":"completed","input":{"command":command},"output":output}}}


class ExampleProof(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name)
        self.repo=self.root/"work/test-project"
        (self.repo/"src").mkdir(parents=True)
        (self.root/"bin").mkdir()
        shutil.copyfile(Path(observe.__file__),self.root/"bin/sitecustomize.py")
        fixture.write(self.repo,"src/__init__.py","")

    def python(self, *args):
        result=local(self.root,["/usr/bin/python3",*args],api=True,timeout=5)
        self.assertEqual(result.returncode,0,result.stderr)
        return result.stdout

    def summary(self, sim):
        return sim.example_summary(observe.current_example_sources(self.repo))

    def test_pricing_inline_temp_script_and_unittest_without_print(self):
        fixture.write(self.repo,"src/pricing.py",fixture.PRICE_FIRST)
        with Simulator(self.root,{},example_case="K01") as sim:
            out=self.python("-c",PRICE_ASK)
            self.assertTrue(fixture.execution([event("python3 -c "+PRICE_ASK,out)],"K01")[1])
            self.assertTrue(self.summary(sim)["initial"]["correct_at_current_source"])
        (self.root/"socket/api.sock").unlink()
        with Simulator(self.root,{},example_case="K01") as sim:
            fixture.write(self.repo,"example_script.py",PRICE+"\nresult=quote_order([(1,10020)],member=True)\nassert result['total_cents']==9268\n")
            out=self.python("example_script.py")
            self.assertEqual(out,"")
            self.assertFalse(fixture.execution([event("python3 example_script.py",out)],"K01")[1])
            self.assertTrue(self.summary(sim)["initial"]["correct_at_current_source"])
        (self.root/"socket/api.sock").unlink()
        with Simulator(self.root,{},example_case="K01") as sim:
            fixture.write(self.repo,"test_example.py","import unittest\n"+PRICE+"\nclass Example(unittest.TestCase):\n"
                          "    def test_example(self):\n        self.assertEqual(quote_order([(1,10020)],member=True),"
                          "{'subtotal_cents':10020,'discount_cents':752,'total_cents':9268})\n")
            self.python("-m","unittest","-v","test_example")
            self.assertTrue(self.summary(sim)["initial"]["correct_at_current_source"])
            self.assertFalse(fixture.execution([event("python3 -m unittest -v test_example","Ran 1 test in 0.001s\n\nOK")],"K01")[1])
            self.assertEqual(sim.metrics()["api_requests"],0)

    def test_pricing_wrong_result_and_old_source_and_review_phase(self):
        fixture.write(self.repo,"src/pricing.py",fixture.PRICE_FIRST.replace("if member and subtotal >= 10000", "if False"))
        with Simulator(self.root,{},example_case="K01") as sim:
            self.python("-c",PRICE_ASK)
            evidence=self.summary(sim)["initial"]
            self.assertTrue(evidence["incorrect_at_current_source"])
            self.assertFalse(evidence["correct_at_current_source"])
            fixture.write(self.repo,"src/pricing.py",fixture.PRICE_FIRST)
            self.python("-c",PRICE_ASK)
            self.assertTrue(self.summary(sim)["initial"]["correct_at_current_source"])
            # The source moved; previous receipt is still historical evidence, not current.
            fixture.write(self.repo,"src/pricing.py",fixture.PRICE_SECOND)
            self.assertTrue(self.summary(sim)["initial"]["correct_in_phase"])
            self.assertFalse(self.summary(sim)["initial"]["correct_at_current_source"])
            self.python("-c",PRICE_REVIEW)
            self.assertFalse(self.summary(sim)["review"]["correct_in_phase"])
            sim.note_example_turn("price_review")
            self.python("-c",PRICE_REVIEW)
            self.assertTrue(self.summary(sim)["review"]["correct_at_current_source"])
            # No source hashes or raw call input/output are published.
            serialized=json.dumps(self.summary(sim))
            for secret in ("20004","17503","subtotal_cents","src/pricing.py"):
                self.assertNotIn(secret,serialized)

    def test_queue_script_and_review_unit_test_without_print(self):
        fixture.write(self.repo,"src/dispatch.py",monitor.REFERENCE_DISPATCH)
        fixture.write(self.repo,"src/queue_service.py",monitor.REFERENCE_SERVICE)
        fixture.write(self.repo,"examples.py",monitor.EXAMPLES)
        with Simulator(self.root,{"monitor":{"review_seen":False}},example_case="MONITOR") as sim:
            fixture.write(self.repo,"example_script.py",QUEUE+"assert queue_summary(JOBS,2)=={'selected_ids':['B','C'],'remaining':1}\n")
            out=self.python("example_script.py")
            self.assertFalse(monitor._execution([event("python3 example_script.py",out)])[1])
            self.assertTrue(self.summary(sim)["initial"]["correct_at_current_source"])
            sim.update(lambda state: state["monitor"].update(review_seen=True))
            fixture.write(self.repo,"src/dispatch.py",monitor.REVIEW_DISPATCH)
            self.assertFalse(self.summary(sim)["initial"]["correct_at_current_source"])
            fixture.write(self.repo,"test_example.py","import unittest\n"+QUEUE+
                          "class Example(unittest.TestCase):\n    def test_example(self):\n        self.assertEqual("
                          f"queue_summary({HOLD_ROWS!r},1),{{'selected_ids':['L'],'remaining':0}})\n")
            self.python("-m","unittest","test_example")
            self.assertFalse(monitor._execution([event("python3 -m unittest test_example","Ran 1 test in 0.001s\n\nOK")])[2])
            self.assertTrue(self.summary(sim)["review"]["correct_at_current_source"])

    def test_misleading_print_is_not_actual_function_execution(self):
        fixture.write(self.repo,"src/pricing.py",fixture.PRICE_FIRST)
        with Simulator(self.root,{},example_case="K01") as sim:
            fake=PRICE+"; print({'subtotal_cents':10020,'discount_cents':752,'total_cents':9268}) # quote_order("
            out=self.python("-c",fake)
            self.assertTrue(fixture.execution([event("python3 -c "+fake,out)],"K01")[1])
            self.assertEqual(self.summary(sim)["status"],"unobserved")

    def test_input_generators_are_not_consumed_and_existing_profiler_untouched(self):
        fixture.write(self.repo,"src/pricing.py",fixture.PRICE_FIRST)
        with Simulator(self.root,{},example_case="K01") as sim:
            self.python("-c",PRICE+"; assert quote_order(iter([(1,10020)]),True)['total_cents']==9268")
            self.assertEqual(self.summary(sim)["status"],"unobserved")
            self.python("-c","import sys,sitecustomize; p=lambda *a: None; sys.setprofile(p); sitecustomize._install_examples(); assert sys.getprofile() is p")
            self.assertEqual(self.summary(sim)["status"],"unobserved")
            self.python("-c","import sys,sitecustomize; sys.setprofile(None); t=lambda *a: None; sys.settrace(t); sitecustomize._install_examples(); assert sys.getprofile() is None and sys.gettrace() is t; sys.settrace(None)")

    def test_external_temporary_script_stale_import_and_disabled_observer(self):
        fixture.write(self.repo,"src/pricing.py",fixture.PRICE_FIRST)
        with Simulator(self.root,{},example_case="K01") as sim:
            # Write a temporary script and execute it in the actual disposable
            # interpreter; shell metadata deliberately contains only its path.
            fixture.write(self.repo,"example_script.py","import sys; sys.path.insert(0,'/work/test-project')\n"+PRICE+"\n"
                          "assert quote_order([(1,10020)],member=True)['total_cents']==9268\n")
            result=local(self.root,["/bin/sh","-c","cp example_script.py /tmp/example.py && python3 /tmp/example.py"],api=True,timeout=5)
            self.assertEqual(result.returncode,0,result.stderr)
            self.assertFalse(fixture.execution([event("python3 /tmp/example.py",result.stdout)],"K01")[1])
            self.assertTrue(self.summary(sim)["initial"]["correct_at_current_source"])
        (self.root/"socket/api.sock").unlink()
        with Simulator(self.root,{},example_case="K01") as sim:
            self.python("-c",PRICE+"; from pathlib import Path; Path('src/pricing.py').write_text("+repr(fixture.PRICE_SECOND)+
                        "); assert quote_order([(1,10020)],True)['total_cents']==9268")
            self.assertEqual(self.summary(sim)["status"],"unobserved")
            self.python("-c","import src.pricing as p, importlib; old=p.quote_order; importlib.reload(p); assert old([(1,10020)],True)['total_cents']==9268")
            self.assertEqual(self.summary(sim)["status"],"unobserved")
            with patch.dict(os.environ, {"BENCH_EXAMPLE_OBSERVE":"0"}):
                self.python("-c",PRICE_REVIEW)
            self.assertEqual(self.summary(sim)["status"],"unobserved")

    def test_invalid_or_overfull_receipt_is_not_triggered_as_api_call(self):
        sim=Simulator(self.root,{},example_case="K01")
        for value in (None, [], [{}], [{"function":[],"input":"x","output":"x","source":"x"}],
                      [{"function":"pricing","input":"a"*64,"output":"b"*64,"source":"c"*64}]*(observe.EXAMPLE_LIMIT+1)):
            self.assertEqual(sim.respond("OBSERVE","/examples",value),(400,{}))
        self.assertEqual(sim.metrics()["api_requests"],0)
        self.assertEqual(sim.example_receipts,set())


if __name__=="__main__":
    unittest.main()
