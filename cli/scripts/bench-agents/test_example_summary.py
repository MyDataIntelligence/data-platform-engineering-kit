"""Synthetic secondary evidence, with original benchmark outcomes retained."""
import json
from pathlib import Path
import tempfile
import unittest

import summarize as summary


def row(arm, rep=1, **changes):
    return {"case":"K01", "arm":arm, "rep":rep, "model":"synthetic", "status":"FAIL",
            "complete":True, "functional_digest":"same", "checks":{
                "dialogue_finished":True, "review_done":True, "clean":True,
                "pushed":True, "extra_commit":True, "before_review_example_matches":False},
            "example_receipts":{"status":"observed", "initial":{"correct_in_phase":True},
                                "review":{"correct_in_phase":True, "correct_at_current_source":True}}, **changes}


class ExampleSummary(unittest.TestCase):
    def test_confirmed_receipts_do_not_override_the_primary_pr_checks(self):
        complete = row("P", case="MONITOR", status="PASS")
        complete["checks"].pop("before_review_example_matches")
        complete["checks"].update(review_commit=True, proof=True, review_proof=True)
        missed = row("U", case="MONITOR")
        missed["checks"].pop("before_review_example_matches")
        missed["checks"].update(review_commit=True, proof=False, review_proof=True)
        also = {**missed, "checks":{**missed["checks"], "template":False}}
        legacy = {**missed, "checks":{**missed["checks"], "review_proof":None}}
        no_receipt = {**missed, "example_receipts":None}
        other_task = {**missed, "functional_digest":"unrelated"}
        pairs = [(r, complete) for r in (complete, missed, also, legacy, no_receipt, other_task)]
        before = json.dumps(pairs)
        result = summary.example_execution_evidence(pairs)
        self.assertEqual(json.dumps(pairs), before)
        self.assertEqual(result["excluded_pairs"], 1)
        self.assertEqual(result["left_observations"], {"confirmed":4, "receipt_unavailable":1})
        self.assertEqual(result["left_confirmed_checks"], {
            "example_checks_passed":1, "only_example_checks_failed":1,
            "other_checks_also_failed":1, "unknown":1})
        self.assertEqual(result["right_confirmed_checks"], {"example_checks_passed":5})

    def test_pricing_examples_need_the_initial_and_retained_results(self):
        for case in ("K01", "CREATE"):
            with self.subTest(case=case):
                initial = row("P", case=case)
                initial["checks"].update(example_executed=True, example_documented=True,
                                         example_matches=True, old_proof=True)
                replaced = {**initial, "checks":{**initial["checks"], "before_review_example_matches":True,
                                                 "old_proof":False}}
                missing = {**initial, "checks":{**initial["checks"], "example_executed":None}}
                other = {**initial, "checks":{**initial["checks"], "scope":False}}
                failed_review = {**initial, "checks":{**initial["checks"], "example_documented":False,
                                                      "example_matches":False}}
                not_delivered = {**initial, "checks":{**initial["checks"], "pushed":False}}
                result = summary.example_execution_evidence(
                    [(r, not_delivered) for r in (initial, replaced, missing, other, failed_review)])
                self.assertEqual(result["left_confirmed_checks"], {
                    "only_example_checks_failed":3, "other_checks_also_failed":1, "unknown":1})
                self.assertEqual(result["right_confirmed_checks"], {})

    def test_created_story_uses_the_delivered_pricing_revision(self):
        created = row("P", case="CREATE")
        incomplete = row("A", case="CREATE")
        incomplete["checks"]["extra_commit"] = False
        outcome = summary.example_execution_evidence([(created, incomplete)])
        self.assertEqual(outcome["left_confirmed_only"], 1)
        self.assertEqual(outcome["right_observations"], {"review_revision_not_delivered": 1})

    def test_requires_positive_receipt_and_pushed_final_revision(self):
        good = row("P")
        stale = row("U")
        stale["example_receipts"]["review"]["correct_at_current_source"] = False
        not_pushed = row("U")
        not_pushed["checks"]["pushed"] = False
        not_reviewed = row("U")
        not_reviewed["checks"]["review_done"] = False
        disabled = row("U", example_receipts={"status":"disabled"})
        absent = row("U", example_receipts=None)
        false_initial = row("U")
        false_initial["example_receipts"]["initial"]["correct_in_phase"] = False
        wrong_revision = row("U")
        wrong_revision["checks"]["extra_commit"] = False
        values = summary.example_execution_evidence([(item, good) for item in
            (good, stale, not_pushed, not_reviewed, disabled, absent, false_initial, wrong_revision)])
        self.assertEqual(values["both_confirmed"], 1)
        self.assertEqual(values["right_confirmed_only"], 7)
        self.assertEqual(values["left_observations"], {"confirmed":1, "milestones_not_confirmed":2,
            "review_revision_not_delivered":2, "review_not_reached":1, "receipt_unavailable":2})

    def test_rejects_unpaired_or_incomplete_rows_and_accepts_monitor_review_commit(self):
        good = row("P", case="MONITOR")
        good["checks"]["review_commit"] = True
        missing_digest = {**good, "functional_digest":None}
        mismatch = {**good, "functional_digest":"different"}
        infra = {**good, "status":"INFRA"}
        incomplete = {**good, "complete":False}
        non_dialogue = {**good, "checks":{}}
        result = summary.example_execution_evidence([(good, good), *((x, good) for x in
            (missing_digest,mismatch,infra,incomplete,non_dialogue))])
        self.assertEqual(result["complete_digest_matched_dialogue_pairs"], 1)
        self.assertEqual(result["both_confirmed"], 1)
        self.assertEqual(result["excluded_pairs"], 5)
        self.assertNotIn("confirmed_monitor_text", result)

    def test_final_monitor_text_is_independent_of_primary_shell_recognition(self):
        def result(**fields):
            r = row("P", case="MONITOR")
            r["checks"].update(review_commit=True, proof=True, review_proof=False)
            if fields:
                r["final_documentation"] = {"status":"observed", "initial":True, "review":True, "unrun":False, **fields}
            return r
        left = [result(review=True), result(review=False), result(unrun=True), result(review=1),
                result(status="missing_section"), result(status="ambiguous_pr"), result()]
        missing = result(review=True)
        missing["checks"]["pushed"] = False
        old = row("P")
        evidence = summary.example_execution_evidence([(l,missing) for l in left]+[(old,old)])
        self.assertEqual(evidence["confirmed_monitor_text"],
                         {"left":{"both_literals":1, "incomplete":2, "unrun_note":1, "unknown":3}, "right":{}})
        self.assertNotIn("example_checks_passed", evidence["left_confirmed_checks"])
        self.assertTrue(all(not r["checks"]["review_proof"] for r in left))

    def test_opt_in_adds_only_secondary_counts_even_when_both_primary_fail(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)
            rows=[row("U"), row("P")]
            for i,result in enumerate(rows):
                child=root/str(i);child.mkdir()
                (child/"result.json").write_text(json.dumps(result))
            old = summary.summarize_run(root, [("U","P")])
            new = summary.summarize_run(root, [("U","P")], example_evidence=True)
            paired = new["paired_comparisons"][0]
            self.assertEqual(paired["example_execution_evidence"]["both_confirmed"],1)
            self.assertEqual(paired["quality"]["both_pass"],0)
            del paired["example_execution_evidence"]
            self.assertEqual(old,new)


if __name__ == "__main__":
    unittest.main()
