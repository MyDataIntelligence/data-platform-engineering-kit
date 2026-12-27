"""Synthetic inputs. No model or installed package needed to render scored results."""
from contextlib import redirect_stderr, redirect_stdout
from io import BytesIO, StringIO, TextIOWrapper
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from xml.etree import ElementTree

import present
import repeat
import targets
from test_targets import fail, infra, prepared, write_batch


class PublicViews(unittest.TestCase):
    def setUp(self):
        self.plan = json.loads(repeat.plan(1))
        self.primary = self.batch(self.plan)
        self.block = ("K01", targets.MODELS[0], 151)

    def batch(self, plan):
        batch = prepared(plan)
        batch.design["kits"]["A"] = repeat.BASE_KIT
        for key, rows in batch.records.items():
            row, = rows
            if key[-1] == "A":
                row["kit"] = repeat.BASE_KIT
            row["turns"] = 3 if key[-1] == "P" else 6
            row["seconds"] *= 100
            row["api_requests"] = 12 if key[-1] == "P" else 10
        return batch

    def capture(self, view="markdown", retries=()):
        with TextIOWrapper(BytesIO(), encoding="utf-8") as output, redirect_stdout(output):
            code = present.render(self.plan, self.primary, retries, view)
            output.flush()
            return code, output.buffer.getvalue().decode()

    def test_table_includes_losses_and_uses_same_technical_pairs(self):
        row = self.primary.unique((*self.block, "U"))
        fail(row)
        row["seconds"] = 200
        code, result = self.capture()
        self.assertEqual(code, 0)
        self.assertIn("31/32 → 32/32 | 32 | 103.1 → 60.0", result)
        self.assertIn("Without DPEK | full | 31 | 100.0 → 60.0", result)
        self.assertIn("6.0 → 3.0", result)
        self.assertIn("API requests | 10.0 | 12.0 | 20.0% more", result)
        for label in (*present.MODELS.values(), *present.CASES.values(), *present.ARMS.values()):
            self.assertIn(label, result)

    def test_missing_values_never_turn_into_zero_or_a_smaller_sample(self):
        row = self.primary.unique((*self.block, "P"))
        row.pop("turns")
        row["model_audit"]["token_status"] = "mismatch"
        code, result = self.capture()
        self.assertEqual(code, 2)
        self.assertIn("Tokens including cache | — | — | —", result)
        self.assertIn("User messages | — | — | —", result)
        self.assertIn("— (token mismatch)", result)

    def test_lost_workflow_stays_visible_without_a_speed_claim(self):
        for (case, _, _, arm), rows in self.primary.records.items():
            if case == "K01" and arm == "P":
                fail(rows[0], "functional_hidden")
        code, result = self.capture("svg")
        self.assertEqual(code, 2)
        tree = ElementTree.fromstring(result)
        self.assertIn("0 pairs", result)
        self.assertIn("Time unavailable", result)
        self.assertEqual(len(tree.findall("{*}g/{*}rect")), 2)
        self.assertIn("16/16 → 0/16 | 0 | — → — | —", self.capture()[1])

    def test_slower_workflow_shares_one_zero_based_scale(self):
        for (case, _, _, arm), rows in self.primary.records.items():
            if case == "MONITOR" and arm == "P":
                rows[0]["seconds"] = 150
        code, result = self.capture("svg")
        self.assertEqual(code, 1)
        tree = ElementTree.fromstring(result)
        bars = [e.attrib for e in tree.findall("{*}g/{*}rect")]
        self.assertEqual(len(bars), 4)
        self.assertEqual(len({b["x"] for b in bars}), 1)
        widths = [float(b["width"]) for b in bars]
        self.assertEqual(widths[0], widths[2])
        self.assertAlmostEqual(widths[3] / widths[0], 1.5, places=3)
        self.assertIn("40.0% less time", result)
        self.assertIn("50.0% more time", result)
        self.assertEqual(tree.get("role"), "img")
        self.assertIn("2m 30s", tree.find("{*}desc").text)

    def test_incomplete_or_unverified_data_produces_no_shareable_view(self):
        for problem in ("infra", "wrong_client"):
            with self.subTest(problem=problem), redirect_stderr(StringIO()):
                self.primary = self.batch(self.plan)
                row = self.primary.unique((*self.block, "P"))
                if problem == "infra":
                    infra(row)
                else:
                    row["client_version"] = "1.2.3"
                self.assertEqual(self.capture(), (2, ""))

    def test_a_faster_chart_keeps_missed_targets_and_early_publication_visible(self):
        key = (*self.block, "P")
        row = self.primary.unique(key)
        fail(row, "no_early_publish")
        row["interaction"]["publish_or_push_before_request"] = True
        fail(self.primary.unique(("K01", targets.MODELS[0], 152, "P")))
        code, result = self.capture("svg")
        self.assertEqual(code, 1)
        tree = ElementTree.fromstring(result)
        visible = " ".join(e.text for e in tree.findall("{*}g/{*}text"))
        for label in ("less time", "targets missed", "DPEK published early", "32/32 → 30/32"):
            self.assertIn(label, visible)

    def test_retry_replaces_all_four_rows_and_keeps_permission_warning(self):
        block = ("MONITOR", targets.MODELS[1], 154)
        infra(self.primary.unique((*block, "A")))
        original = self.primary.unique((*block, "P"))
        original["seconds"] = 300
        original["phases"] = [{"kind": "story", "complete": True, "checks": {"red_fixed": True}}]
        plan = json.loads(repeat.plan(1, block))
        retries = [(plan, self.batch(plan))]
        code, result = self.capture(retries=retries)
        self.assertEqual(code, 0)
        self.assertIn("100.0 → 60.0", result)
        self.assertIn("132 attempts recorded", result)
        self.assertIn("With DPEK | 33 | 0 | 0 | 2,220.0", result)
        self.assertIn("Hold publication", result)
        self.assertIn("Investigate early", self.capture("svg", retries)[1])

    def test_saved_views_are_offline_and_do_not_mutate_results(self):
        with tempfile.TemporaryDirectory() as work:
            folder = Path(work) / "main"
            write_batch(folder, self.primary)

            def snapshot():
                return {p: p.read_bytes() for p in Path(work).rglob("*") if p.is_file()}

            before = snapshot()
            expected = self.capture()[1]
            with (TextIOWrapper(BytesIO(), encoding="utf-8") as output, redirect_stdout(output),
                  patch.object(repeat, "check_client", side_effect=AssertionError),
                  patch.object(repeat, "launch_round", side_effect=AssertionError)):
                self.assertEqual(repeat.assess_saved(folder, view="markdown"), 0)
                output.flush()
                self.assertEqual(output.buffer.getvalue().decode(), expected)
            self.assertEqual(snapshot(), before)
            repeat.archive_root(folder).joinpath(repeat.block_name(self.block)).mkdir(parents=True)
            with self.assertRaisesRegex(repeat.RepeatError, "reserved retry"):
                repeat.assess_saved(folder, view="svg")

    def test_views_are_mutually_exclusive_and_require_assessment(self):
        for options in (["--svg"], ["--run", "--output", "fresh", "--markdown"],
                        ["--assess", "x", "--markdown", "--json"], ["--assess", "x", "--svg", "--markdown"]):
            with redirect_stderr(StringIO()), self.assertRaises(SystemExit):
                repeat.parse_args(options)
        self.assertEqual(repeat.parse_args(["--assess", "main", "--svg"]).view, "svg")
