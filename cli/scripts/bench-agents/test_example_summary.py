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
