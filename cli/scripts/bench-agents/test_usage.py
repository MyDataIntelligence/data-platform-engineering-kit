"""Conservative input partition from synthetic client events; no client execution."""
import json
import unittest
from copy import deepcopy

import run
import summarize
import usage


def step(identity, fresh=7, read=13, write=3, *, session="private-session", reason="stop"):
    return {"type": "step_finish", "sessionID": session,
            "part": {"id": identity, "reason": reason,
                     "tokens": {"input": fresh, "output": 5, "reasoning": 1,
                                "cache": {"read": read, "write": write}}}}


class InputBreakdownTests(unittest.TestCase):
    def test_partition_adds_to_the_existing_counters_without_double_counting(self):
        events = [step("private-first", reason="tool-calls"), step("private-second", 17, 19, 0)]
        answer = run.safe_metrics(events)
        self.assertEqual([answer[k] for k in usage.FIELDS], [10, 13, 17, 19])
        self.assertEqual(answer["uncached"], 27)
        self.assertEqual(answer["cache"], 32)
        self.assertEqual(answer["first_input"], 23)
        self.assertEqual(answer["total"], 71)
        self.assertEqual(answer["cache_write"], 3)
        self.assertNotIn("private-", json.dumps(answer))
        self.assertEqual([run.safe_metrics([events[1]])[k] for k in usage.FIELDS], [17, 19, 0, 0])

    def test_unknown_when_old_or_partial_usage_counters_are_missing(self):
        normal = step("first")
        for path in (("input",), ("cache", "read"), ("cache", "write"), ("cache",)):
            broken = deepcopy(normal)
            target = broken["part"]["tokens"]
            for k in path[:-1]:
                target = target[k]
            target.pop(path[-1])
            answer = run.safe_metrics([step("previous", reason="tool-calls"), broken])
            self.assertEqual({k: answer[k] for k in usage.FIELDS}, usage.unknown())
        for value in (True, -1, 1.5, None):
            broken = deepcopy(normal)
            broken["part"]["tokens"]["cache"]["write"] = value
            answer = run.safe_metrics([broken])
            self.assertEqual({k: answer[k] for k in usage.FIELDS}, usage.unknown())
        self.assertEqual(run.safe_metrics([normal])["total"], 29)

    def test_incomplete_ambiguous_and_repeated_step_transcripts_are_not_usage(self):
        nested = {"type": "tool_use", "part": {"tool": "task", "state": {"output": "private"}}}
        cases = [[], [step("a", reason="tool-calls")], [step("a"), {"type": "error"}],
                 [step("a"), step("a")], [step("a"), step("b", session="other-session")],
                 [step("a", session=None)], [step("a"), nested]]
        for events in cases:
            with self.subTest(count=len(events)):
                self.assertEqual({k: run.safe_metrics(events)[k] for k in usage.FIELDS}, usage.unknown())

    def test_summary_does_not_infer_old_or_inconsistent_partitions(self):
        valid = {**run.safe_metrics([step("a")]), "status": "PASS"}
        self.assertEqual([summarize.measured(valid, None)[k] for k in usage.FIELDS], [10, 13, 0, 0])
        for broken in ({**valid, "uncached": 99}, {**valid, "status": "INFRA"},
                       {**valid, "total": None}, {**valid, "total": 1}, {**valid, "output": 0},
                       {**valid, "reasoning": True}, {**valid, "model_audit": {"token_status": "mismatch"}},
                       {k: v for k, v in valid.items() if k not in usage.FIELDS}):
            result = summarize.measured(broken, None)
            self.assertEqual({k: result[k] for k in usage.FIELDS}, usage.unknown())

    def test_summary_existing_rollup_keeps_missing_coverage(self):
        good = {**run.safe_metrics([step("a")]), "status": "PASS"}
        old = {key: value for key, value in good.items() if key not in usage.FIELDS}
        result = summarize.summarize_attempts([good, old], None)
        measured = result["usage"]["first_input_uncached"]
        self.assertEqual(measured["observed"], 1)
        self.assertEqual(measured["missing"], 1)
        self.assertEqual(measured["observed_sum"], 10)
        self.assertIsNone(measured["total"])
        self.assertIsNone(measured["per_success"])
        # Pair coverage stays explicit, just as on all previous metrics.
        one = summarize.measured(good, None)
        two = summarize.measured({**run.safe_metrics([step("b", 2, 20, 0)]), "status": "PASS"}, None)
        missing = summarize.measured(old, None)
        paired = summarize.paired_metric([(one, two), (one, missing)], "first_input_uncached")
        self.assertEqual(paired["observed_pairs"], 1)
        self.assertEqual(paired["missing_pairs"], 1)
        self.assertEqual(paired["right_vs_left_percent"], -80)


if __name__ == "__main__":
    unittest.main()
