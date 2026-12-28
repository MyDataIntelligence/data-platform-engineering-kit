"""Offline unit tests for the registered help replay."""

import hashlib
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import help_cases


class CatalogTests(unittest.TestCase):
    def test_extracts_the_registry_and_checks_report_totals(self):
        report = {"schema": 1, "top": {"total": 2}, "sub": {"total": 1}, "commands": {
            "pr": {"calls": {"returned": 2}, "children": {"update": {"returned": 1}}},
            "wait": {"calls": {"returned": 1}, "children": {}},
        }}
        self.assertEqual(help_cases.catalog(report), {"pr": ["update"], "wait": []})
        report["sub"]["total"] = 2
        with self.assertRaisesRegex(ValueError, "counts do not match"):
            help_cases.catalog(report)

    def test_rejects_malformed_and_unsafe_report_shapes(self):
        for report in (
            None, {"commands": []}, {"commands": {}}, {"schema": True, "commands": {"pr": {"children": {}}}},
            {"commands": {"--help": {"children": {}}}}, {"commands": {"pr": {"children": []}}},
            {"commands": {"pr": {"children": {"--help": {}}}}},
            {"commands": {"pr": {"children": {"create": 1}}}},
        ):
            with self.subTest(report=report), self.assertRaises(ValueError):
                help_cases.catalog(report)


class ClassificationTests(unittest.TestCase):
    def test_measured_help_kinds_are_kept_separate(self):
        overview = b"dpek fabric <command>\nOverview."
        general = b"usage: dpek pr create|list\n"
        for command, sub, code, stdout, stderr, top, expected in (
            ("pr", None, 0, general, b"", None, "top_help"),
            ("pr", "create", 0, b"usage: dpek pr create --draft\n", b"", general, "specific_help"),
            ("pr", "create", 0, general, b"", general, "generic_help"),
            ("pr", "create", 0, b"usage: dpek pr list\n", b"", general, "wrong_help"),
            ("pr", "create", 1, b"", b"dpek: unknown subcommand", None, "missing_help"),
            ("pr", "create", 124, b"", b"", None, "timeout"),
            ("pr", "create", 2, b"", b"", None, "error_exit"),
            ("pr", "create", 0, b"", b"", None, "empty_help"),
            ("pr", "create", 0, b"ordinary prose", b"", None, "unrecognized_help"),
            ("fabric", None, 0, overview, b"", None, "fabric_overview"),
            ("fabric", "git", 0, overview, b"", overview, "fabric_generic"),
            ("fabric", "git", 0, b"dpek fabric git status\n", b"", overview, "fabric_specific"),
        ):
            with self.subTest(expected=expected):
                self.assertEqual(help_cases.classify(command, sub, code, stdout, stderr, top), expected)

    def test_measure_never_uses_an_unisolated_fallback(self):
        with patch.object(help_cases.subprocess, "run") as process:
            process.return_value = subprocess.CompletedProcess([], 1, b"", b"bwrap: synthetic failure")
            with self.assertRaisesRegex(RuntimeError, "offline sandbox"):
                help_cases.measure(["sandbox"], ["pr"])
            process.assert_called_once_with(["sandbox", "pr", "--help"], stdin=subprocess.DEVNULL,
                                            capture_output=True, timeout=8)

    def test_timeout_keeps_only_observed_output_and_exit(self):
        with patch.object(help_cases.subprocess, "run", side_effect=subprocess.TimeoutExpired([], 8, output=b"partial")):
            code, out, error, ms = help_cases.measure(["sandbox"], ["pr"])
        self.assertEqual((code, out, error), (124, b"partial", b""))
        self.assertGreaterEqual(ms, 0)


class ReplayTests(unittest.TestCase):
    def test_sandbox_argument_construction(self):
        with TemporaryDirectory() as name:
            folder = Path(name)
            kit = folder / "kit"
            for part in ("dist", "node_modules", "pack"):
                (kit / part).mkdir(parents=True)
            for part in ("dist/cli.js", "package.json"):
                (kit / part).write_text("synthetic", encoding="utf-8")
            with patch.object(help_cases, "executable", side_effect=lambda command: f"/synthetic/{command}"):
                args = help_cases.isolated(kit, folder / "home", folder / "work")
        self.assertIn("--unshare-net", args)
        self.assertIn("--clearenv", args)
        self.assertEqual(args[-5:], ["--chdir", "/work", "--", "/opt/node/node", "/kit/dist/cli.js"])
        self.assertIn("/kit/dist", args)
        self.assertIn("NODE_DISABLE_COMPILE_CACHE", args)
        self.assertIn("GIT_ALLOW_PROTOCOL", args)

    def test_selected_order_repeat_pair_and_fingerprints_are_local_to_each_run(self):
        calls = []
        paths = []

        def sandbox(kit, home, work):
            self.assertTrue(home.is_dir() and work.is_dir())
            paths.append((home, work))
            return [kit.name]

        def measure(base, words):
            arm, = base
            calls.append((arm, tuple(words)))
            if not words:
                out = b"Commands:\n pr, wait.\n Usage of one:"
            else:
                out = ("usage: dpek " + " ".join(words)).encode()
            return 0, out, b"", 3.125

        with TemporaryDirectory() as name:
            kits = {}
            for arm in ("P", "A"):
                kits[arm] = Path(name) / arm
                (kits[arm] / "dist").mkdir(parents=True)
                (kits[arm] / "dist/run.js").write_bytes(arm.encode())
            with patch.object(help_cases, "isolated", side_effect=sandbox), patch.object(help_cases, "measure", side_effect=measure):
                first = help_cases.run(kits, {"wait": [], "pr": ["update", "create"]}, 2)
                second = help_cases.run(kits, {"pr": ["update", "create"], "wait": []}, 2)

        expected = [("A", ()), ("P", ()),
                    ("A", ("pr",)), ("P", ("pr",)), ("P", ("wait",)), ("A", ("wait",)),
                    ("P", ("pr",)), ("A", ("pr",)), ("A", ("wait",)), ("P", ("wait",)),
                    ("A", ("pr", "create")), ("P", ("pr", "create")), ("P", ("pr", "update")), ("A", ("pr", "update"))]
        self.assertEqual(calls, expected * 2)
        self.assertEqual(first, second)
        self.assertTrue(all(not path.exists() for pair in paths for path in pair))
        self.assertNotEqual(paths[0][0], paths[2][0])
        self.assertEqual((first["catalog_commands"], first["catalog_subcommands"], first["top_repeats"]), (2, 2, 2))
        self.assertEqual(first["compile_cache"], "disabled")
        self.assertEqual(first["worktree_empty"], {"A": True, "P": True})
        self.assertEqual(first["root_offer"]["A"]["missing"], [])
        self.assertEqual(first["classification_counts"]["P"], {"top_help": 4, "specific_help": 2})
        self.assertEqual(first["package_run_sha256"], {arm: hashlib.sha256(arm.encode()).hexdigest() for arm in ("A", "P")})
        self.assertEqual(first["rows"][-1]["stdout_sha256"], hashlib.sha256(b"usage: dpek pr update").hexdigest())

    def test_invalid_cli_words_and_repeats_do_not_reach_sandbox(self):
        with patch.object(help_cases, "isolated") as sandbox:
            for catalog, repeats in (({"pr": ["--option"]}, 1), ({"pr": ["create", "create"]}, 1),
                                     ({"pr": []}, True), ({"pr": []}, 16)):
                with self.assertRaises(ValueError):
                    help_cases.run({"A": Path("A"), "P": Path("P")}, catalog, repeats)
            sandbox.assert_not_called()


if __name__ == "__main__":
    unittest.main()
