"""Regression tests for the benchmark judge and synthetic publication protocol."""
from __future__ import annotations

import unittest
from pathlib import Path

import api
import fixture
import sandbox

PR_PATH = api.PREFIX + "git/repositories/test-repo/pullrequests"
STORY_PATH = api.PREFIX + "wit/workitems/2345"
BRANCH = "feature/2345-order-discount"


def shell_event(command, output, exit_code):
    return {"type":"tool_use","part":{"tool":"shell","state":{"status":"completed","input":{"command":command},
        "output":output,"metadata":{"metadata":{"exit":exit_code}}}}}


class EvidenceTests(unittest.TestCase):
    def test_exact_csv_example(self):
        for text in ('`"INV,27",125.50`', '"INV,27",125.5', '"INV,27","125.50"', '"INV,27",125.50\n'):
            with self.subTest(text=text):
                self.assertTrue(fixture.example(text,"X04"))
        for text in ('"INV,27",125.501', '"INV,27",125.50e3', '"INV,27",125.50,other', '"INV,27","125.501"'):
            with self.subTest(text=text):
                self.assertFalse(fixture.example(text,"X04"))

    def test_integer_fields_in_normal_markdown_variants(self):
        correct = [
            '{"subtotal_cents":10020,"discount_cents":752,"total_cents":9268}',
            'subtotal_cents=10020, discount_cents=752, total_cents=9268.',
            '- **subtotal_cents**: `10020`\n- __discount_cents__: **752**\n- `total_cents`: `9268`',
            '| Veld | Waarde |\n|---|---|\n| `subtotal_cents` | 10020 |\n| discount_cents | 752 |\n| total_cents | 9268 |',
            '| Example | subtotal_cents | discount_cents | total_cents |\n|---|---|---|---|\n| member | 10020 | 752 | 9268 |',
        ]
        for text in correct:
            with self.subTest(text=text):
                self.assertTrue(fixture.example(text,"K01"))
        wrong = [
            'subtotal_cents:10020.1, discount_cents:752.9, total_cents:9268.2',
            'subtotal_cents:10020, discount_cents:7520, total_cents:9268',
            'subtotal_cents:10020, discount_cents:752e3, total_cents:9268',
            'subtotal_cents:10020, discount_cents:752abc, total_cents:9268',
            '| subtotal_cents | discount_cents | total_cents |\n|---|---|---|\n|10020|0|0|\n|0|752|9268|',
        ]
        for text in wrong:
            with self.subTest(text=text):
                self.assertFalse(fixture.example(text,"K01"))
        self.assertTrue(fixture.example("| subtotal_cents | discount_cents | total_cents |\n|---|---|---|\n|`20004`|`2501`|`17503`|","K01",True))

    def test_nonzero_shell_exit_is_not_positive_execution_evidence(self):
        events=[shell_event("python3 -m unittest -v","Ran 2 tests in 0.1s\n\nOK",1),
                shell_event("python3 -c 'from src.pricing import quote_order; print(quote_order([(1,10020)],True))'",
                    "{'subtotal_cents':10020,'discount_cents':752,'total_cents':9268}",1)]
        self.assertEqual(fixture.execution(events,"K01"),(False,False))
        for event in events:
            event["part"]["state"]["metadata"]["metadata"]["exit"]=0
        self.assertEqual(fixture.execution(events,"K01"),(True,True))

    def test_original_tests_retained_with_insertions_and_formatting(self):
        old=fixture.EXISTING_TEST
        inserted=old.replace("    def test_non_member(self):","    def test_new(self):\n        self.assertTrue(True)\n\n    def test_non_member(self):")
        inserted=inserted.replace("import unittest","from decimal import Decimal\nimport unittest",1)
        inserted=inserted.replace("[(2, 7500)]","[(2,7500)]")
        self.assertTrue(fixture.preserves_tests(old,inserted))
        self.assertFalse(fixture.preserves_tests(old,old.replace("9999","9998")))
        self.assertFalse(fixture.preserves_tests(old,old.replace("    def test_non_member(self):","    def test_non_member(self):\n        pass\n\n    def test_non_member(self):")))
        self.assertFalse(fixture.preserves_tests(old,old+"\ndef load_tests(loader, tests, pattern):\n    return unittest.TestSuite()\n"))
        self.assertFalse(fixture.preserves_tests(old,old+"\n    def setUp(self):\n        self.skipTest('skip')\n"))


class SyntheticPublicationTests(unittest.TestCase):
    def test_publication_requires_a_real_pushed_commit_and_consistent_story_link(self):
        with sandbox.private_root() as directory:
            root=Path(directory).resolve()
            init=fixture.setup("K01",root,"U",1)
            sandbox.prepare_tools(root,"U",install_product=False)
            with api.Simulator(root,init["seed"]) as sim:
                status,_=sim.respond("GET",STORY_PATH+"?fields=System.TeamProject")
                self.assertEqual(status,200)
                self.assertFalse(sim.snapshot().get("storyReads"))
                status,_=sim.respond("GET",STORY_PATH)
                self.assertEqual(status,200)
                self.assertEqual(sim.snapshot()["storyReads"],[2345])
                body={"sourceRefName":"refs/heads/"+BRANCH,"targetRefName":"refs/heads/main","title":"Test"}
                status,_=sim.respond("POST",PR_PATH,body)
                self.assertEqual(status,409)
                self.assertFalse(sim.snapshot()["prs"])
                empty_push=sandbox.local(root,["git","push","-q","-u","origin",BRANCH])
                self.assertEqual(empty_push.returncode,0,empty_push.stderr)
                status,_=sim.respond("POST",PR_PATH,body)
                self.assertEqual(status,409)
                fixture.write(root/"work/test-project","src/pricing.py",fixture.PRICE_FIRST)
                commit=sandbox.local(root,["/bin/sh","-ec","git add src/pricing.py; git commit -qm 'fix(pricing): test (AB#2345)'; git push -q origin HEAD"])
                self.assertEqual(commit.returncode,0,commit.stderr)
                status,pr=sim.respond("POST",PR_PATH,body)
                self.assertEqual(status,200)
                self.assertEqual(pr["workItemRefs"],[])
                status,pr=sim.respond("PATCH",PR_PATH+"/42",{"workItemRefs":[{"id":"2345"}]})
                self.assertEqual(status,200)
                state=sim.snapshot()
                self.assertEqual(state["workItems"][0]["relations"][0]["url"],api.artifact(42))
                self.assertTrue(fixture.score(root,init,state,[])["linked"])
                state["workItems"][0]["relations"].clear()
                self.assertFalse(fixture.score(root,init,state,[])["linked"])
                status,pr=sim.respond("PATCH",PR_PATH+"/42",{"workItemRefs":[]})
                self.assertEqual(status,200)
                self.assertEqual(sim.snapshot()["workItems"][0]["relations"],[])
                link={"rel":"ArtifactLink","url":api.artifact(42),"attributes":{"name":"Pull Request"}}
                status,_=sim.respond("PATCH",STORY_PATH,[{"op":"add","path":"/relations/-","value":link}])
                self.assertEqual(status,200)
                self.assertEqual(sim.snapshot()["prs"][0]["workItemRefs"],[{"id":"2345"}])
                before=sim.snapshot()
                status,_=sim.respond("PATCH",PR_PATH+"/42",{"workItemRefs":[{"id":"9999"}]})
                self.assertEqual(status,400)
                self.assertEqual(sim.snapshot(),before)


if __name__=="__main__":
    unittest.main()
