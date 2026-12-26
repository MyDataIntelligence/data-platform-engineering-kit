"""Independent observations, partial provider data and redacted metrics."""
import json
from pathlib import Path
import tempfile
import unittest

from api import Simulator
import observe
import run
import summarize
import dialogue
from unittest.mock import patch


class Observations(unittest.TestCase):
    def test_long_private_profile_keeps_the_socket_in_its_own_mount(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory) / ("long-profile-" * 10)
            root.mkdir()
            with Simulator(root, {}):
                self.assertTrue((root / "socket" / "api.sock").is_socket())

    def test_combinations_count_once_per_cli_process_and_do_not_accept_free_text(self):
        with tempfile.TemporaryDirectory() as directory:
            sim = Simulator(Path(directory), {})
            for label in ("commit_pr_body", "wait_review_log", "wait_review_log", None):
                self.assertEqual(sim.respond("OBSERVE", "/dpek", label), (200, {}))
            for route, label in [("/dpek", "commit_pr_body example.txt"), ("/dpek", []),
                                 ("/ado-cli", "wait_review"), ("/dpek-help", "commit_pr_body")]:
                self.assertEqual(sim.respond("OBSERVE", route, label), (400, {}))
            m = sim.metrics()
            self.assertEqual(m["dpek_processes"], 4)
            self.assertEqual(m["dpek_combinations"], 3)
            self.assertEqual(m["dpek_combination_types"], {"commit_pr_body": 1, "wait_review_log": 2})
            self.assertEqual(m["api_requests"], 0)

    def test_local_instrumentation_is_bounded_and_excluded_from_ado(self):
        with tempfile.TemporaryDirectory() as directory:
            sim = Simulator(Path(directory), {})
            stamp = "a" * 64
            self.assertEqual(sim.respond("OBSERVE", "/suite", {"digest": stamp, "count": 3}), (200, {}))
            self.assertEqual(sim.respond("OBSERVE", "/push", "b" * 40), (200, {}))
            self.assertEqual(sim.respond("OBSERVE", "/dpek-help", None), (200, {}))
            self.assertEqual(sim.respond("OBSERVE", "/dpek", None), (200, {}))
            self.assertEqual(sim.respond("OBSERVE", "/dpek", "argument"), (400, {}))
            self.assertEqual(sim.metrics()["dpek_processes"], 2)
            self.assertEqual(sim.metrics()["dpek_help_calls"], 1)
            self.assertEqual(sim.metrics()["api_requests"], 0)
            for invalid in [None, {}, {"count": True, "digest": stamp}, {"count": 1000000000, "digest": stamp},
                            {"count": 1, "digest": "user data"}]:
                self.assertEqual(sim.respond("OBSERVE", "/suite", invalid), (400, {}))
            self.assertEqual(sim.snapshot()["suiteRuns"], [{"digest": stamp, "count": 3, "after_review": False}])
            self.assertEqual(sim.snapshot()["pushedCommits"], ["b" * 40])

    def test_tree_digest_requires_same_sources_and_tests(self):
        first = {"src/a.py": "a", "tests/test_file.py": "t"}
        self.assertEqual(observe.digest(first), observe.digest({**first, "README.md": "d"}))
        for name in first:
            self.assertNotEqual(observe.digest(first), observe.digest({**first, name: "unseen"}))

    def test_complete_current_suite_must_be_observed_during_review(self):
        files = {"src/pricing.py": "same", "tests/test_file.py": "test"}
        stamp = observe.digest(files)
        suite = {"n": 3, "green": True, "skipped": 0}
        def receipt(digest=stamp, count=3):
            return {"digest": digest, "count": count}
        with patch("fixture.snapshot", return_value=files):
            self.assertFalse(dialogue.suite_executed(".", {"suiteRuns": [receipt(count=1)]}, suite))
            self.assertFalse(dialogue.suite_executed(".", {"suiteRuns": [receipt(digest="a"*64)]}, suite))
            self.assertFalse(dialogue.suite_executed(".", {"suiteRuns": []}, suite))
            self.assertFalse(dialogue.suite_executed(".", {"suiteRuns": [receipt()]}, suite, receipt_start=1))
            self.assertTrue(dialogue.suite_executed(".", {"suiteRuns": [receipt()]}, suite))
            self.assertTrue(dialogue.suite_executed(".", {"suiteRuns": [receipt(), receipt()]}, suite, receipt_start=1))
            self.assertFalse(dialogue.suite_executed(".", {"suiteRuns": [receipt()]}, {**suite,"green": False}))

    def test_missing_usage_is_never_zero(self):
        normal = {"type": "step_finish", "part": {"reason": "stop", "tokens": {"input": 10, "output": 4}}}
        missing = {"type": "step_finish", "part": {"reason": "stop"}}
        for events in [[], [missing], [normal, missing]]:
            m = run.safe_metrics(events)
            self.assertIsNone(m["total"])
            self.assertIsNone(m["cost"])
            values = summarize.measured(m, 0)
            self.assertIsNone(values["total"])
            self.assertIsNone(values["input_total"])
        self.assertEqual(run.safe_metrics([normal, missing])["observed_tokens"], 14)
        self.assertEqual(run.safe_metrics([normal])["total"], 14)
        self.assertNotIn("session", json.loads(json.dumps(run.safe_metrics([normal]))))


if __name__ == "__main__":
    unittest.main()
