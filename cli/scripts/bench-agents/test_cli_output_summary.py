"""Offline --cli-output summaries, including genuine local process receipts."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from api import Simulator
import fixture
import sandbox


def job(rep, arm):
    return {"case": "K01", "model": "openai/synthetic#low", "arm": arm, "rep": rep}


class CliOutputSummaryTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)

    def design(self, enabled, jobs):
        (self.root / "design.json").write_text(json.dumps({"jobs": jobs, **enabled}))

    def result(self, name, rep, arm, status="PASS", **extra):
        folder = self.root / name
        folder.mkdir(exist_ok=True)
        (folder / "result.json").write_text(json.dumps({**job(rep, arm), "status": status, **extra}))

    def summary(self, as_json=True):
        cli = [sys.executable, "-B", str(sandbox.HERE / "summarize.py"), str(self.root)]
        if as_json:
            return json.loads(subprocess.check_output([*cli, "--json"], text=True))["runs"][0]
        return subprocess.check_output(cli, text=True)

    def test_coverage_compares_only_observed_starts_and_preserves_opposite_gaps(self):
        self.design({"cli_output": True}, [job(1, "A"), job(1, "P")])
        one = Simulator(".", {}, cli_output=True).metrics()["cli_output"]
        one["dpek_command"]["completed"] = 1
        self.result("ended-early", 1, "P", cli_output=one, dpek_processes=2, ado_cli_processes=0)
        self.result("missed-start", 2, "P", cli_output=one, dpek_processes=0, ado_cli_processes=0)
        self.result("unknown", 3, "P", cli_output=one, dpek_processes=True, ado_cli_processes=-1)
        self.result("missing", 4, "P", cli_output=None, dpek_processes=6, ado_cli_processes=1)
        report = self.summary()["cli_output"]["coverage_by_arm"]
        self.assertEqual(report["P"]["dpek"], {"observed_attempts": 2, "missing_attempts": 2,
                         "starts": 2, "completed": 2, "mismatched_attempts": 2})
        self.assertEqual(report["P"]["ado_api"], {"observed_attempts": 2, "missing_attempts": 2,
                         "starts": 0, "completed": 0, "mismatched_attempts": 0})
        self.assertIsNone(report["A"]["dpek"]["starts"])
        self.assertIsNone(report["A"]["ado_api"]["completed"])

    def test_strict_design_flag_and_missing_are_distinct_from_zero(self):
        plan = [job(1, "A"), job(1, "P"), job(2, "P"), job(3, "P"), job(4, "P"), job(1, "U")]
        received = Simulator(".", {}, cli_output=True).metrics()["cli_output"]
        malformed = dict(received, dpek_help={"completed": True, "stdout_bytes": 1, "stderr_bytes": 0})
        self.result("zero", 1, "P", cli_output=received)
        self.result("duplicate", 1, "P", cli_output=received)
        self.result("unplanned", 99, "P", cli_output=received)
        self.result("infra", 2, "P", "INFRA", cli_output=None)
        self.result("wrong", 3, "P", "FAIL", cli_output=malformed)
        self.result("unavailable", 1, "U")
        self.design({}, plan)
        old_json, old_text = self.summary(), self.summary(False)
        self.assertNotIn("cli_output", old_json)
        self.design({"cli_output": "true"}, plan)
        self.assertEqual(self.summary(), old_json)
        self.design({"cli_output": True}, plan)
        report = self.summary()
        output = report.pop("cli_output")
        self.assertEqual(report, old_json)
        self.assertEqual(self.summary(False), old_text)
        self.assertEqual(output["population"], "all_observed_attempts")
        p = output["by_arm"]["P"]
        self.assertEqual((p["observed_attempts"], p["missing_attempts"]), (3, 2))
        self.assertEqual(p["dpek_help"], {"completed": 0, "stdout_bytes": 0, "stderr_bytes": 0})
        a, u = (output["by_arm"][arm] for arm in "AU")
        self.assertEqual((a["observed_attempts"], a["missing_attempts"]), (0, 0))
        self.assertEqual((u["observed_attempts"], u["missing_attempts"]), (0, 1))
        self.assertEqual(u["dpek_help"], {"completed": None, "stdout_bytes": None, "stderr_bytes": None})

    def test_rolls_up_own_processes_in_json_across_arms_and_outcomes(self):
        kit = Path(os.environ.get("DPEK_TEST_KIT", sandbox.CLI))
        if not (kit / "dist/cli.js").is_file():
            self.skipTest("build a local CLI package or set DPEK_TEST_KIT")
        self.design({"cli_output": True}, [job(1, "U"), job(1, "P"), job(2, "P")])
        expected = {}
        for arm in ("U", "P"):
            with sandbox.private_root() as directory:
                private = Path(directory).resolve()
                init = fixture.setup("K01", private, arm, 1, dialogue=True)
                arm_kit = kit if arm == "P" else None
                sandbox.prepare_tools(private, arm, arm_kit, install_product=False, cli_output=True)
                with Simulator(private, init["seed"], cli_output=True) as sim:
                    cmds = "ado-api --help; ado-api invalid"
                    if arm == "P":
                        cmds = "dpek pr update --help; dpek --version; " + cmds
                    call = sandbox.local(private, ["/bin/sh", "-c", cmds], arm_kit)
                    self.assertEqual(call.returncode, 64)
                    snapshot = sim.metrics()["cli_output"]
                self.assertEqual(sum(r["stdout_bytes"] for r in snapshot.values()), len(call.stdout.encode()))
                self.assertEqual(sum(r["stderr_bytes"] for r in snapshot.values()), len(call.stderr.encode()))
                self.result(arm, 1, arm, cli_output=snapshot)
                expected[arm] = snapshot
        self.result("attempt-infra", 2, "P", "INFRA", cli_output=expected["P"])
        report = self.summary()["cli_output"]["by_arm"]
        self.assertEqual(report["U"], {"observed_attempts": 1, "missing_attempts": 0, **expected["U"]})
        doubled = {k: {field: value * 2 for field, value in b.items()} for k, b in expected["P"].items()}
        self.assertEqual(report["P"], {"observed_attempts": 2, "missing_attempts": 0, **doubled})
