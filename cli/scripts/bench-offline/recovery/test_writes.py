"""Small simulator and scoring checks without running a product or Git."""

from copy import deepcopy
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

_AGENTS = str(Path(__file__).resolve().parents[2] / "bench-agents")
with patch.object(sys, "path", [_AGENTS, *sys.path]):
    import pr_cases
    import story_cases

KIT = Path("unused-synthetic-kit")
WORK_ITEM = "wit/workitems/1234"
PR = "git/repositories/synthetic/pullrequests/42"


class SimulatorDouble:
    active = None

    def __init__(self, root, seed, extension):
        self.state = deepcopy(seed)
        self.extension = extension
        self.root = root
        self.methods = []

    def __enter__(self):
        if SimulatorDouble.active is not None:
            raise AssertionError("Overlapping simulator doubles")
        SimulatorDouble.active = self
        return self

    def __exit__(self, *_):
        SimulatorDouble.active = None

    def respond(self, method, route, body=None):
        self.methods.append(method)
        return self.extension(method, route, {}, body, self.state, self.root)

    def snapshot(self):
        return deepcopy(self.state)

    def metrics(self):
        return {"dpek_processes": 1, "api_requests": len(self.methods),
                "api_by_method_status": {f"{m}:200": self.methods.count(m) for m in set(self.methods)}}


def setup_double(root, arm, rep):
    if (arm, rep) != ("P", 1):
        raise AssertionError("Unexpected synthetic setup arguments")
    (root / "home").mkdir()
    (root / "work/test-project/.agents/skills/_shared/references").mkdir(parents=True)
    return {"seed": {
        "workItems": [{"fields": {"System.Title": "Synthetic item"}, "relations": []}],
        "prs": [], "monitor": {"base": "fixture-base"},
    }}


def result(exit_code, message=""):
    return SimpleNamespace(returncode=exit_code, stdout=message, stderr="")


def story_cli(root, args, kit, timeout):
    if args != ["dpek", "story", "refine", "--id", "1234", "--body-file", "/home/bench/refine.md"]:
        raise AssertionError("Story replay command changed")
    sim = SimulatorDouble.active
    _, item = sim.respond("GET", WORK_ITEM)
    description = item["fields"][story_cases.DESC].replace("Previous note.", story_cases.REPLACEMENT)
    status, body = sim.respond("PATCH", WORK_ITEM, [
        {"op": "test", "path": "/rev", "value": item["rev"]},
        {"op": "replace", "path": "/fields/System.Description", "value": description},
        {"op": "add", "path": "/fields/System.History", "value": "Synthetic history"},
    ])
    if not body or status == 504:
        _, current = sim.respond("GET", WORK_ITEM)
        if current["fields"][story_cases.DESC] == description:
            return result(0, "refined: verified")
        return result(1, "inspect the story before retry")
    return result(0, "refined: verified") if status == 200 else result(1, str(status))


def pr_cli(case, args):
    sim = SimulatorDouble.active
    if args[:5] != ["dpek", "pr", "update", "--pr", "42"]:
        raise AssertionError("PR replay command changed")
    expected = ["--section", "Testen", "--keep-rest", "--append-file", "/home/bench/proof.md"]
    if case.startswith("E_"):
        expected = ["--evidence-file", "/home/bench/proof.md", "--verify-head"]
    if args[5:] != expected:
        raise AssertionError("PR replay option changed")
    _, pr = sim.respond("GET", PR)
    if case == "E_STALE":
        return result(1, "check the pr and pushed commit")
    if case == "E_EARLY":
        sim.respond("GET", "git/repositories/synthetic/refs")
        _, pr = sim.respond("GET", PR)
    if case == "K_RACE":
        sim.respond("GET", "policy/evaluations")
        _, pr = sim.respond("GET", PR)
    description = pr["description"].replace("Eerdere proef bleef groen.", "Eerdere proef bleef groen.\n\n" + pr_cases.EVIDENCE)
    status, _ = sim.respond("PATCH", PR, {"description": description})
    if status == 504:
        _, current = sim.respond("GET", PR)
        if current["description"] == description:
            return result(0)
        return result(1, "inspect the pr before retry")
    return result(0)


class WriteCaseTests(unittest.TestCase):
    def exercise(self, module, case, local_call):
        with tempfile.TemporaryDirectory() as temp, (
            patch.object(module, "Simulator", SimulatorDouble)
        ), patch.object(module.monitor, "setup", side_effect=setup_double), (
            patch.object(module.monitor.fixture, "setup_git", return_value="fixture-head")
        ) as fixture_git, patch.object(module.sandbox, "prepare_tools") as prepare, (
            patch.object(module.sandbox, "local", side_effect=local_call)
        ):
            root = Path(temp)
            row = module.exercise(root, KIT, case)
            prepare.assert_called_once_with(root, "N1", KIT, install_product=False)
            return row, list(fixture_git.call_args_list)

    def test_story_recovery_matrix(self):
        expected = {
            "normal": ("applied_and_verified", 1, 1),
            "race": ("recovered", 2, 1),
            "lost_before": ("recovered", 2, 1),
            "lost_after": ("applied_and_verified", 1, 1),
            "denied": ("recovered", 2, 1),
            "empty_200": ("no_write_detected", 1, 0),
        }
        self.assertEqual(story_cases.CASES, tuple(expected))
        for case, (outcome, starts, applied) in expected.items():
            with self.subTest(case=case):
                row, git = self.exercise(story_cases, case, story_cli)
                self.assertEqual(git, [])
                self.assertTrue(row["ok"])
                self.assertEqual((row["case"], row["outcome"], row["cli"], row["applied"], row["history"]),
                                 (case, outcome, starts, applied, applied))
                self.assertEqual(row["api"], sum(s["api"] for s in row["steps"]))
                self.assertTrue(row["other_fields_preserved"] and row["revision_test"])
                self.assertEqual(row["exact_description"], case != "empty_200")

    def test_pr_recovery_matrix_and_repeat_isolation(self):
        expected = {
            "K_OK": "verified_applied", "K_RACE": "verified_applied", "K_LOST_BEFORE": "uncertain_not_applied",
            "K_LOST_AFTER": "verified_applied", "K_LOST_EDIT": "uncertain_applied", "E_OK": "verified_applied",
            "E_STALE": "no_write_verified", "E_EARLY": "verified_applied", "E_LAST": "colleague_overwritten",
        }
        self.assertEqual(pr_cases.CASES, tuple(expected))
        for case in (*pr_cases.CASES, "E_LAST", "K_OK"):
            with self.subTest(case=case):
                row, git = self.exercise(pr_cases, case, lambda root, args, kit, timeout: pr_cli(case, args))
                self.assertEqual(row["ok"], case != "E_LAST")
                self.assertEqual(row["outcome"], expected[case])
                self.assertEqual(row["writes"], 0 if case == "E_STALE" else 1)
                self.assertTrue(row["original_preserved"])
                self.assertFalse(row["duplicate_patch"])
                if case == "E_STALE":
                    self.assertEqual(git[-1].args[2:], ("update-ref", pr_cases.SOURCE, "fixture-base"))
                if case == "E_LAST":
                    self.assertEqual(row["events"], ["pr_read", "pr_patch", "colleague_at_patch"])
                    self.assertFalse(row["colleague_preserved"])


if __name__ == "__main__":
    unittest.main()
