"""Verify the comparison without running Git, the CLI, Bubblewrap or a provider."""
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import recovery
from recovery import startup


class StartupTests(unittest.TestCase):
    def test_selects_only_known_cases(self):
        opts = ["--group", "startup", "--tarball", "kit.tgz"]
        self.assertEqual(recovery.arguments(opts + ["--case", "pr-help"]).case, "pr-help")
        for extra in (["--case", "not-a-case"], ["--routes", "file"]):
            with self.assertRaises(SystemExit), redirect_stderr(StringIO()):
                recovery.arguments(opts + extra)

    def test_fresh_cache_is_exclusive_to_the_next_start(self):
        seen = []

        def observe(root, kit, version, case, cache, mode):
            self.assertFalse(any(root.iterdir()))
            (root / "home").mkdir()
            seen.append((kit, case, mode, cache))
            file = cache / "entry"
            if mode == "warm":
                self.assertEqual(file.read_text(), kit + case)
            else:
                self.assertFalse(file.exists())
                file.write_text(kit + case)
            return self.sample()

        cases = list(startup.COMMANDS)
        kits = {"A": "a", "P": "p"}
        identities = {key: {"version": "1.4.0"} for key in kits}
        with patch.object(startup, "measure", side_effect=observe), \
                patch.object(startup, "executable", return_value="node"), \
                patch.object(startup.subprocess, "check_output", return_value=b"v22"):
            result = startup.run(kits, identities, cases, 8, recovery.schedule("startup", cases, 8))
        self.assertEqual(len(result["rows"]), 288)
        self.assertEqual([x["pairs"] for x in result["summary"]], [48] * 3)
        self.assertEqual(len({x[-1] for x in seen}), 192)
        self.assertTrue(all(not x[-1].exists() for x in seen))
        self.assertEqual([x[0] for x in seen[::3] if x[1] == "version"], list("appa" * 4))
        self.assertEqual([x[2] for x in seen[:3]], ["disabled", "fresh", "warm"])
        self.assertEqual([x[2] for x in seen[6:9]], ["fresh", "warm", "disabled"])

    def test_empty_changed_and_linked_caches_do_not_pass(self):
        one = {"file": (1, "digest")}
        self.assertTrue(startup.cache_matches("disabled", {}, {}))
        self.assertFalse(startup.cache_matches("disabled", {}, one))
        self.assertTrue(startup.cache_matches("fresh", {}, one))
        self.assertFalse(startup.cache_matches("fresh", one, one))
        self.assertTrue(startup.cache_matches("warm", one, one))
        self.assertFalse(startup.cache_matches("warm", {}, {}))
        self.assertFalse(startup.cache_matches("warm", one, {"file": (2, "digest")}))
        with tempfile.TemporaryDirectory() as name:
            path = Path(name)
            (path / "empty").touch()
            with self.assertRaises(ValueError):
                startup.snapshot(path)
            (path / "empty").unlink()
            (path / "link").symlink_to(path)
            with self.assertRaises(ValueError):
                startup.snapshot(path)

    def test_cli_timeout_preserves_partial_buffers_but_is_not_a_pass(self):
        error = subprocess.TimeoutExpired(["node"], 25, output=b"partial")
        with patch.object(startup.subprocess, "run", side_effect=error):
            self.assertEqual(startup.launch(["node"])[:3], (124, b"partial", b""))
        with patch.object(startup.subprocess, "run", return_value=subprocess.CompletedProcess(
                ["bwrap"], 1, b"", b"bwrap: no user namespace")):
            with self.assertRaises(RuntimeError):
                startup.launch(["bwrap"])

    def test_failed_first_start_cannot_leave_a_valid_warm_measurement(self):
        cases = ["team"]
        kits = {"A": "a", "P": "p"}
        identities = {key: {"version": "1.4.0"} for key in kits}
        results = [self.sample() for _ in range(6)]
        results[1]["ok"] = False
        with patch.object(startup, "measure", side_effect=results), \
                patch.object(startup, "executable", return_value="node"), \
                patch.object(startup.subprocess, "check_output", return_value=b"v22"):
            result = startup.run(kits, identities, cases, 1, recovery.schedule("startup", cases, 1))
        self.assertEqual([r["ok"] for r in result["rows"]], [True, False, False, True, True, True])
        self.assertFalse(result["rows"][2]["checks"]["previous_start"])
        self.assertNotIn("mean_ms", result["summary"][-1])

    def test_missing_log_does_not_hide_correct_output_or_changed_branch(self):
        with tempfile.TemporaryDirectory() as name, patch.object(startup, "Replay") as replay, \
                patch.object(startup, "launch", return_value=(0, b"1.4.0", b"", 12.5)):
            path = Path(name)
            cache = path / "cache"
            cache.mkdir()
            r = replay.return_value
            r.repo = r.work = r.home = path
            r.base = []
            r.git.side_effect = ["", "", "head", "branch-1", "", "", "head", "branch-2", "", ""]
            row = startup.measure(path, path, "1.4.0", "version", cache, "disabled")
            self.assertTrue(row["checks"]["output"])
            self.assertFalse(row["checks"]["timing"])
            self.assertFalse(row["checks"]["worktree"])
            self.assertFalse(row["ok"])
            self.assertIn(("status", "--porcelain", "--branch"), [call.args for call in r.git.call_args_list])

    def test_startup_needs_one_matching_run_without_service_calls(self):
        original = {"type": "cli.run", "code": 0, "startupMs": 17}
        with tempfile.TemporaryDirectory() as name:
            path = Path(name)
            log = path / "sample.jsonl"
            log.write_text(json.dumps(original))
            self.assertEqual(startup.timing(path, 0), 17)
            for batch in ([], [original, original], [original, {"type": "net"}],
                          [dict(original, code=1)], [dict(original, startupMs=False)]):
                log.write_text("\n".join(map(json.dumps, batch)))
                with self.assertRaises(ValueError):
                    startup.timing(path, 0)

    def test_test_needs_a_real_marker_and_removes_only_time(self):
        with tempfile.TemporaryDirectory() as name:
            marker = Path(name) / "seen.jsonl"

            def verify(code=0, at=1, **fields):
                run = dict(exit=code, at=at, durationMs=at, **fields)
                return startup.checked_output("test", "1.5.0", json.dumps({"ran": True, "runs": [run]}).encode(), marker)

            self.assertIsNone(verify())
            marker.write_text(json.dumps({"test": "test_total", "value": 4}))
            self.assertIsNone(verify())
            marker.write_text(json.dumps({"test": "test_total", "value": 3}))
            self.assertIsNone(verify(1))
            self.assertIsNone(verify(False))
            self.assertIsNotNone(verify())
            self.assertEqual(verify(), verify(at=29))
            self.assertNotEqual(verify(), verify(name="changed"))
            self.assertIsNone(startup.checked_output("version", "1.5.0", b"1.5.0", marker))
            marker.unlink()
            self.assertIsNone(startup.checked_output("version", "1.5.0", b"1.4.0", marker))
            self.assertIsNone(startup.checked_output("pr-help", "1.5.0", b"dpek pr create", marker))
            self.assertIsNone(startup.checked_output("pr-help", "1.5.0", b"Unknown command: dpek pr update", marker))
            self.assertIsNone(startup.checked_output("pr-help", "1.5.0", b"dpek pr update", marker,
                                                     b"dpek: unknown subcommand update"))
            self.assertIsNotNone(startup.checked_output("pr-help", "1.5.0", b"dpek pr update", marker))

    def sample(self):
        return {"ok": True, "checks": {}, "ms": 10, "startup_ms": 7, "stable": "out", "stderr": "err"}

    def test_unmatched_output_and_failed_rows_remain_visible(self):
        rows = [dict(self.sample(), case="team", mode=m, rep=1, arm=a) for m in startup.MODES for a in "AP"]
        for invalid in [rows[:-1], [*rows, rows[0]], []]:
            with self.assertRaises(ValueError):
                startup.summarize(invalid, ["team"], 1)
        rows[0]["ok"] = False
        rows[2]["stable"] = "different"
        rows[5].update(ms=16, startup_ms=13)
        off, fresh, warm = startup.summarize(rows, ["team"], 1)
        self.assertFalse(off["ok"])
        self.assertNotIn("mean_ms", off)
        self.assertEqual(fresh["same"], 0)
        self.assertTrue(fresh["ok"])
        self.assertEqual(warm["mean_ms"], [10, 16])
        self.assertEqual(warm["median_startup_ms"], [7, 13])
        report = {"group": "startup", "summary": [off, fresh, warm], "rows": rows}
        with patch.object(recovery.os, "umask"), patch.object(recovery, "compare", return_value=report):
            with redirect_stdout(StringIO()) as out:
                self.assertEqual(recovery.main(["--group", "startup", "--baseline", "a", "--json"]), 1)
            self.assertEqual(json.loads(out.getvalue()), report)
