"""Check the offline runner without starting Git, Bubblewrap, the CLI or a provider."""
from contextlib import nullcontext, redirect_stdout, redirect_stderr
from io import StringIO
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import recovery


class Recovery(unittest.TestCase):
    def test_requires_an_offline_baseline_and_valid_selection(self):
        for opts in ([], ["--baseline", "a", "--tarball", "b"], ["--baseline", "a", "--repeat", "0"],
                     ["--baseline", "a", "--repeat", "16"], ["--baseline", "a", "--case", "unknown"],
                     ["--baseline", "a", "--routes", "unexpected"]):
            with self.subTest(opts=opts), self.assertRaises(SystemExit), redirect_stderr(StringIO()):
                recovery.arguments(["--group", "story", *opts])
        with self.assertRaises(SystemExit), redirect_stderr(StringIO()):
            recovery.arguments(["--group", "help", "--tarball", "a"])
        self.assertEqual(recovery.CLI, Path(__file__).resolve().parents[3])
        self.assertEqual(recovery.arguments(["--group", "pr", "--baseline", "a"]).kit, recovery.CLI)

    def test_reverses_order_and_preserves_every_original_case(self):
        for group, n, reps in (("story", 60, 5), ("pr", 70, 5), ("templates-original", 100, 5),
                               ("templates", 100, 5), ("local", 90, 9)):
            cases = recovery.GROUPS[group][0]
            rows = list(recovery.schedule(group, cases, reps))
            self.assertEqual(len(rows), n)
            self.assertEqual(len(set(row[:3] for row in rows)), n)
            self.assertEqual({name for name, _, _, _ in rows}, set(cases))
            self.assertEqual([arm for name, _, arm, _ in rows if name == cases[0]][:4], list("APPA"))
            if group == "pr":
                self.assertEqual({arm for case, _, arm, _ in rows if case.startswith("E_")}, {"P"})

    def test_independent_scratch_and_retained_failures(self):
        roots = []
        def check(root, kit, case):
            self.assertEqual(list(root.iterdir()), [])
            (root / "marker").touch()
            roots.append(root)
            return {"ok": kit == "a"}
        with patch.dict(recovery.GROUPS, story=(("a", "b"), check)):
            data = recovery.scenarios("story", {"A": "a", "P": "p"}, 2, "b")
        self.assertTrue(all(not p.exists() for p in roots))
        self.assertEqual([r["ok"] for r in data["rows"]], [True, False, False, True])
        self.assertEqual({r["case"] for r in data["rows"]}, {"b"})

    def test_mismatch_and_setup_error_are_distinct_from_a_failed_scenario(self):
        options = ["--group", "pr", "--json", "--tarball", "previous"]
        args = recovery.arguments(options)
        with patch.object(recovery.repeat, "baseline", return_value=nullcontext("old")), \
                patch.object(recovery.sandbox, "check_kit", return_value="new"), \
                patch.object(recovery, "scenarios", return_value={"rows": []}), \
                patch.object(recovery.run, "kit_info", side_effect=[1, 2, 1, 3]):
            with self.assertRaisesRegex(ValueError, "changed"):
                recovery.compare(args)
        result = {"group": "pr", "rows": [{"arm": "A", "ok": False}, {"arm": "P", "ok": True}]}
        with patch.object(recovery.os, "umask"), patch.object(recovery, "compare", return_value=result) as call:
            for status in (0, 1):
                with redirect_stdout(StringIO()) as out:
                    self.assertEqual(recovery.main(options), status)
                self.assertEqual(json.loads(out.getvalue()), result)
                result["rows"][-1]["ok"] = False
            call.side_effect = OSError("private diagnostic")
            with redirect_stderr(StringIO()) as err:
                self.assertEqual(recovery.main(options), 2)
            self.assertNotIn("private diagnostic", err.getvalue())

    def test_local_incomplete_scenario_keeps_the_failed_check(self):
        with patch.object(recovery.local_cases, "Replay") as replay:
            trial = replay.return_value
            trial.checks = {"opened": False}
            trial.steps = []
            def stop(_):
                raise recovery.local_cases.Incomplete("opened")
            with patch.dict(recovery.local_cases.CASES, test=stop):
                row = recovery.local_cases.exercise(Path("."), Path("kit"), "test")
            self.assertIs(row["ok"], False)
            self.assertEqual(row["blocked_at"], "opened")
            self.assertEqual(row["checks"], {"opened": False})

    def test_fixture_edits_require_local_regular_paths(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            local = recovery.local_cases.write(root, "thing", "old")
            (root / "alias").symlink_to(local)
            for name in ("alias", local, "../other"):
                with self.assertRaises(ValueError):
                    recovery.local_cases.write(root, name, "new")
            self.assertEqual(local.read_text(), "old")
