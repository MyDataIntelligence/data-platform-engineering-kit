"""Read-only interrupted collection tests, without a model client."""
from contextlib import redirect_stdout, redirect_stderr
from io import StringIO
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import repeat
import targets
from test_repeat import sample


class CollectionStatus(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name) / "primary"
        sample(self.root, failure=None)
        self.design = targets.read_object(self.root / "design.json")
        self.jobs = self.design["jobs"]

    def folder(self, index):
        job = self.jobs[index]
        key = tuple(job[field] for field in ("case", "model", "rep", "arm"))
        return self.root / targets.result_name(key)

    def write_row(self, index, state, *, tag=None):
        job = self.jobs[index]
        folder = self.folder(index)
        folder.mkdir(exist_ok=True)
        model, variant = job["model"].split("#")
        row = {**job, "tag": tag or folder.name, "status": state,
               "infra": "quota" if state == "INFRA" else "", "kit": self.design["kits"].get(job["arm"]),
               "client_version": targets.CLIENT_VERSION, "profile_start_empty": True,
               "profile_initial_empty": True, "functional_digest": "1" * 64,
               "checks": {"dialogue_finished": True, "result": state == "PASS"},
               "model_audit": {
                   "status": "verified", "model_status": "verified", "variant_status": "verified",
                   "observed": [{"model": model, "variant": variant, "assistant_records": 1}],
               }}
        (folder / "result.json").write_text(json.dumps(row))

    def status(self):
        buffer = StringIO()
        with (redirect_stdout(buffer), patch.object(repeat, "check_client", side_effect=AssertionError),
              patch.object(repeat, "launch_round", side_effect=AssertionError),
              patch.object(repeat, "npm_pack", side_effect=AssertionError)):
            result = repeat.collection_status(self.root)
        return result, json.loads(buffer.getvalue())

    def test_interruption_reports_order_and_all_data_without_modifying_attempts(self):
        self.write_row(0, "PASS")
        self.write_row(1, "FAIL")
        self.write_row(2, "INFRA")
        self.folder(3).mkdir()
        (self.folder(3) / "result.json.tmp").write_text("stopped mid-write")
        self.folder(4).mkdir()
        (self.folder(4) / "result.json").write_text("{")
        self.folder(5).symlink_to(self.folder(3), target_is_directory=True)
        before = {p: p.read_bytes() for p in self.root.rglob("*") if not p.is_symlink() and p.is_file()}
        code, report = self.status()
        self.assertEqual(code, 2)
        self.assertTrue(report["snapshot_only"])
        self.assertTrue(report["quota_observed"])
        self.assertEqual(report["planned"], 128)
        self.assertEqual([row["slot"] for row in report["primary_slots"]], [self.folder(i).name for i in range(128)])
        self.assertEqual([row["state"] for row in report["primary_slots"][:7]], [
            "pass", "fail", "infra", "started_without_result", "unverified", "unverified", "no_slot_directory",
        ])
        self.assertEqual({p: p.read_bytes() for p in before}, before)
        self.assertEqual(len(list(self.root.iterdir())), 7)

    def test_inconsistent_tag_and_misplaced_result_are_never_valid_slots(self):
        self.write_row(0, "PASS", tag="wrong")
        self.write_row(1, "PASS")
        self.folder(1).rename(self.root / "foreign-location")
        self.folder(1).mkdir()
        (self.folder(1) / "result.json").write_text("{")
        _, report = self.status()
        self.assertEqual(report["counts"]["unverified"], 2)
        self.assertEqual(report["counts"]["pass"], 0)

    def test_unverified_design_never_confirms_missing_slots(self):
        self.design["client_version"] = "0.0.0"
        (self.root / "design.json").write_text(json.dumps(self.design))
        code, report = self.status()
        self.assertEqual(code, 2)
        self.assertFalse(report["design_verified"])
        self.assertEqual(report["counts"]["unverified"], 128)

    def test_complete_collection_is_distinct_from_pass(self):
        for index in range(len(self.jobs)):
            self.write_row(index, "FAIL" if index == 0 else "PASS")
        code, report = self.status()
        self.assertEqual(code, 0)
        self.assertEqual(report["counts"]["fail"], 1)
        self.assertEqual(report["counts"]["pass"], 127)

    def test_status_is_distinct_from_run_and_assess(self):
        self.assertEqual(repeat.parse_args(["--status", str(self.root)]).status, self.root)
        with redirect_stderr(StringIO()), self.assertRaises(SystemExit):
            repeat.parse_args(["--status", "primary", "--run"])


if __name__ == "__main__":
    unittest.main()
