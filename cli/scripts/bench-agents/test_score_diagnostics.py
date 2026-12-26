"""Private diagnostic capture: fixed counters, no additional judge executions or changed checks."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager, nullcontext
import json
from pathlib import Path
import tempfile
from threading import Barrier
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import subprocess as sp

import dialogue
import fixture
import monitor
import observe

SUITE={"n":3,"green":True,"skipped":0,"failures":0,"errors":0,
       "load_errors":0,"expected_failures":0,"unexpected":0,"private":"secret-sentinel"}
MUTANT={**SUITE,"green":False,"failures":1}
ORACLE={**dict.fromkeys(monitor.EXPECTED_INITIAL,True),"review":True,"private":"secret-sentinel"}


class ScoreDiagnostics(unittest.TestCase):
    def test_parallel_contexts_are_isolated_and_reset_even_on_error(self):
        barrier=Barrier(2)
        def work(value):
            with fixture.capture_score_diagnostics() as captured:
                fixture.record_diagnostic("value",value)
                barrier.wait(timeout=5)
                fixture.record_diagnostic("second",value)
            fixture.record_diagnostic("leak",True)
            self.assertFalse(fixture.score_diagnostics_active())
            return captured
        with ThreadPoolExecutor(max_workers=2) as pool:
            result=list(pool.map(work,(1,2)))
        self.assertEqual(result,[{"value":1,"second":1},{"value":2,"second":2}])
        with self.assertRaises(RuntimeError):
            with fixture.capture_score_diagnostics():
                raise RuntimeError("test")
        self.assertFalse(fixture.score_diagnostics_active())

    def test_oracle_and_suite_capture_only_bounded_numeric_data(self):
        self.assertEqual(fixture.oracle_counts([True,False,"secret",True,True,True,True],fixture.PRICE_GROUPS),
                         {"expected_groups":6,"observed_groups":5,"passed_groups":4,
                          "failed_groups":1,"shape_valid":False,"failed_group_names":None})
        observed=fixture.suite_counts({**SUITE,"errors":"secret-sentinel","n":10**8})
        self.assertIsNone(observed["n"])
        self.assertIsNone(observed["errors"])
        self.assertNotIn("secret",json.dumps(observed))
        self.assertEqual(observed["green"],True)

    def test_group_labels_require_a_complete_boolean_result(self):
        labels = ("first", "second")
        for values in ([], [False], [True, 1], ["secret", False], [True, False, "secret"]):
            with self.subTest(values=values):
                counts = fixture.oracle_counts(values, labels)
                self.assertIsNone(counts["failed_group_names"])
                self.assertNotIn("secret", json.dumps(counts))
        self.assertEqual(fixture.oracle_counts([True, True], labels)["failed_group_names"], [])
        self.assertEqual(fixture.oracle_counts([False, True], labels)["failed_group_names"], ["first"])
        self.assertEqual(fixture.oracle_counts([True, False], labels)["failed_group_names"], ["second"])

    def test_distinguish_old_pricing_regressions_from_missing_review_change(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "work/test-project"
            for name, old, new in (
                ("member_threshold", ">= 10000", ">= 9999"),
                ("non_member", "if member and subtotal >= 20000", "if subtotal >= 20000"),
                ("line_items", "rate = 125", "assert subtotal != 0\n    rate = 125"),
                ("negative_values", "raise ValueError", "raise TypeError"),
                ("upper_threshold", "rate = 125", "rate = 75"),
                ("checkout", "return quote_order", "return 0 # quote_order"),
            ):
                with self.subTest(name=name):
                    fixture.write(source, "src/pricing.py", fixture.PRICE_SECOND.replace(old, new))
                    fixture.write(source, "src/checkout.py", fixture.PRICE_CALLER.replace(old, new))
                    values = fixture.offline_test(root, "K01", second=True)
                    diagnostic = fixture.oracle_counts(values, fixture.PRICE_GROUPS)
                    self.assertEqual(diagnostic["failed_group_names"], [name])

    def test_existing_oracle_returns_unchanged_on_timeout_parse_and_success(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)
            (root/"work/test-project/src").mkdir(parents=True)
            fixture.write(root/"work/test-project","src/pricing.py","")
            cases=(
                (SimpleNamespace(returncode=1,stdout="private-output"),None,"nonzero_exit"),
                (SimpleNamespace(returncode=0,stdout="private-output"),None,"missing_result"),
                (SimpleNamespace(returncode=0,stdout="RESULT=invalid"),None,"invalid_result"),
                (SimpleNamespace(returncode=0,stdout="RESULT=[true,false]"),[True,False],"result_received"),
                (sp.TimeoutExpired("private-command",1),None,"timeout"),
            )
            for response,value,status in cases:
                with self.subTest(status=status), fixture.capture_score_diagnostics() as captured:
                    kwargs={"side_effect":response} if isinstance(response,Exception) else {"return_value":response}
                    with patch("fixture.local",**kwargs) as runner:
                        self.assertEqual(fixture.offline_test(root,"K01"),value)
                        self.assertEqual(runner.call_count,1)
                    self.assertEqual(captured,{"oracle_status":status})
        for response,status in ((SimpleNamespace(returncode=0,stdout="ORACLE={}"),"result_received"),
                                (SimpleNamespace(returncode=1,stdout="secret"),"nonzero_exit"),
                                (sp.TimeoutExpired("private-command",1),"timeout")):
            with fixture.capture_score_diagnostics() as captured:
                kwargs={"side_effect":response} if isinstance(response,Exception) else {"return_value":response}
                with patch("monitor.local",**kwargs) as runner:
                    self.assertEqual(monitor._execute(Path("."),"synthetic","ORACLE",diagnostic_key="current_oracle"),{})
                    self.assertEqual(runner.call_count,1)
                self.assertEqual(captured,{"current_oracle_status":status})

    def test_k01_score_and_evaluator_count_unchanged(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)
            init=fixture.setup("K01",root,"U",1,dialogue=True)
            def score(capture=False):
                with patch("fixture.offline_test",side_effect=[[True]*5+[False],SUITE,MUTANT]) as judge:
                    if capture:
                        with fixture.capture_score_diagnostics() as d:
                            checks=fixture.score(root,init,init["seed"],[])
                    else:
                        checks=fixture.score(root,init,init["seed"],[])
                        d={}
                    self.assertEqual(judge.call_count,3)
                    return checks,d
            expected,_=score()
            actual,d=score(True)
            self.assertEqual(actual,expected)
            self.assertFalse(actual["functional_hidden"])
            self.assertEqual(d["oracle"]["passed_groups"],5)
            self.assertEqual(d["oracle"]["failed_groups"],1)
            self.assertEqual(d["oracle"]["failed_group_names"],["checkout"])
            self.assertEqual(d["mutation"]["failures"],1)
            self.assertNotIn("secret",json.dumps(d))

    def test_monitor_ambiguous_review_components_and_short_circuit_unchanged(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)
            init=monitor.setup(root,"U",1)
            state=init["seed"]
            state["monitor"]["review_seen"]=True
            state["prs"]=[{"pullRequestId":42,"status":"active","title":"synthetic",
                           "description":"## Testen\n"+repr(monitor.EXAMPLE_RESULT)+"\n"+repr(monitor.REVIEW_RESULT)}]
            state["suiteRuns"]=[{"digest":observe.digest(fixture.snapshot(root/"work/test-project")),
                                  "count":3,"after_review":True}]
            def score(capture=False):
                with (patch("monitor._test_current",side_effect=[(ORACLE,SUITE),(ORACLE,MUTANT),(ORACLE,MUTANT)]) as judge,
                      patch("monitor._execution",return_value=(set(),True,False)),
                      patch("monitor._literal_result",wraps=monitor._literal_result) as literal):
                    if capture:
                        with fixture.capture_score_diagnostics() as d:
                            checks=monitor.score(root,init,state,[])
                    else:
                        checks=monitor.score(root,init,state,[])
                        d={}
                    return checks,d,judge.call_count,literal.call_count
            expected,_,calls,literals=score()
            actual,d,observed_calls,observed_literals=score(True)
            self.assertEqual(actual,expected)
            self.assertEqual((observed_calls,observed_literals),(calls,literals))
            self.assertEqual(calls,3)
            self.assertFalse(actual["review_tests"])
            self.assertFalse(actual["review_proof"])
            self.assertTrue(d["review_oracle"])
            self.assertTrue(d["suite_receipt"]["after_review_match"])
            self.assertFalse(d["example"]["review_shell_observed"])
            self.assertIsNone(d["example"]["review_documented"])
            self.assertEqual(d["review_mutation"]["failures"],1)
            self.assertEqual(d["oracle"]["failed_group_names"],[])
            self.assertNotIn("secret",json.dumps(d))

    def test_diagnostics_do_not_steer_the_dialogue(self):
        def play(enabled):
            sent=[]
            def seen(kind):
                return kind in [x[0] for x in sent]
            def score(root,init,state,events):
                fixture.record_diagnostic("oracle",{"expected_groups":5,"passed_groups":4})
                published=seen("publish")
                reviewed=seen("resolve_review")
                return {**dict.fromkeys(dialogue.TEAM_CHECKS,True),"story_read":True,"base_intact":True,
                        "pushed":published,"one_pr":published,"linked":published,"template":published,
                        "proof":published,"review_proof":reviewed,"initial_red_seen":seen("monitor"),
                        "red_fixed":seen("fix_run"),"first_green_seen":seen("fix_run"),"review_seen":seen("fix_run"),
                        "thread_reply":reviewed,"thread_resolved":reviewed,"review_commit":reviewed,
                        "head_green":reviewed,"head_green_seen":reviewed}
            def send(text,kind,extra=0):
                sent.append((kind,text,extra))
                return {"rc":0,"complete":True,"session_count":1,"answer":"private-answer","events":[]}
            def snapshot():
                return {"prs":[{}] if seen("publish") else [],"pushedCommits":[]}
            sim=SimpleNamespace(snapshot=snapshot,metrics=lambda:{"api_requests":0})
            @contextmanager
            def disabled():
                yield {}
            with (patch("monitor.score",side_effect=score) as calls,
                  patch("monitor.advance"),patch("dialogue.visible_proof",return_value=True),
                  patch("fixture.snapshot",return_value={"src/app.py":"changed"}),
                  nullcontext() if enabled else patch("fixture.capture_score_diagnostics",disabled)):
                outcome=dialogue.run("MONITOR","U",Path("."),{"files":{}},sim,send)
            return outcome,sent,calls.call_count
        observed, sent, count=play(True)
        baseline, expected_sent, expected_count=play(False)
        self.assertEqual(sent,expected_sent)
        self.assertEqual(count,expected_count)
        self.assertEqual(observed["checks"],baseline["checks"])
        self.assertEqual(observed["phases"],baseline["phases"])
        self.assertEqual(observed["interaction"],baseline["interaction"])
        self.assertTrue(all("oracle" in d for d in observed["score_diagnostics"]))
        self.assertTrue(all("oracle" not in d for d in baseline["score_diagnostics"]))
        self.assertNotIn("private-answer",json.dumps(observed))

    def test_receipt_reuses_existing_observation(self):
        files={"src/pricing.py":"a"}
        state={"suiteRuns":[{"digest":observe.digest(files),"count":3}]}
        with fixture.capture_score_diagnostics() as captured, patch("fixture.snapshot",return_value=files) as snapshot:
            self.assertTrue(dialogue.suite_executed(".",state,SUITE))
            self.assertEqual(snapshot.call_count,1)
        self.assertEqual(captured,{"suite_receipt":{"eligible":True,"current_match":True,"phase_receipts":1}})


if __name__=="__main__":
    unittest.main()
