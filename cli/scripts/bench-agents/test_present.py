"""Synthetic inputs. No model or installed package needed to render scored results."""
from contextlib import redirect_stderr, redirect_stdout
import csv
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
                self.assertEqual(self.capture("messages"), (2, ""))
                self.assertEqual(self.capture("csv"), (2, ""))

    def test_chart_totals_keep_scores_separate_from_matched_usage(self):
        slow = self.primary.unique((*self.block, "P"))
        slow["seconds"] = 4.895
        slow["error"] = "=PRIVATE()"
        fail(self.primary.unique(("K01", targets.MODELS[0], 152, "U")), "functional_hidden")
        code, result = self.capture("csv")
        self.assertEqual(code, 0)
        self.assertNotIn("PRIVATE", result)
        rows = list(csv.DictReader(StringIO(result)))
        self.assertEqual([(r["workflow"], r["model"]) for r in rows],
                         [(case, model) for case in present.CASES for model in present.MODELS.values()])
        first = rows[0]
        self.assertEqual((first["assessed"], first["paired"], first["ordinary_tech"], first["dpek_full"]),
                         ("4", "3", "3", "4"))
        self.assertEqual((first["ordinary_time_ms"], first["dpek_time_ms"]), ("300000", "124895"))
        self.assertEqual((first["ordinary_messages"], first["dpek_messages"]), ("18", "9"))
        self.assertEqual((first["ordinary_service_requests"], first["dpek_service_requests"]), ("30", "36"))
        self.assertEqual({r["target_status"] for r in rows}, {"met"})
        self.assertEqual(sum(int(r["paired"]) for r in rows), 31)

    def test_chart_totals_leave_unavailable_or_unpaired_usage_empty(self):
        for (case, model, _, arm), rows in self.primary.records.items():
            if case == "K01" and model == targets.MODELS[0] and arm == "P":
                fail(rows[0], "functional_hidden")
        self.primary.unique(("K01", targets.MODELS[1], 151, "U"))["model_audit"]["token_status"] = "mismatch"
        code, result = self.capture("csv")
        self.assertNotEqual(code, 0)
        one, two, *others = list(csv.DictReader(StringIO(result)))
        self.assertEqual((one["paired"], one["dpek_full"], one["ordinary_time_ms"], one["dpek_messages"]),
                         ("0", "0", "", ""))
        self.assertEqual((two["paired"], two["ordinary_tokens"], two["dpek_tokens"]), ("4", "", ""))
        self.assertTrue(all(r["ordinary_tokens"] and r["dpek_tokens"] for r in others))

    def test_average_charts_reuse_the_recorded_values_and_keep_losses(self):
        examples = {"time": ("100.0 s", "60.0 s"), "messages": ("6.0", "3.0"),
                    "tokens": ("100", "60"), "tools": ("5.0", "2.0"),
                    "input": ("40", "30"), "requests": ("10.0", "12.0")}
        for view, expected in examples.items():
            with self.subTest(view=view):
                self.assertEqual(repeat.parse_args(["--assess", "main", "--average", view]).view, view)
                code, result = self.capture(view)
                self.assertEqual(code, 0)
                tree = ElementTree.fromstring(result)
                self.assertEqual(tree.get("role"), "img")
                self.assertIn(f"Without DPEK {expected[0]}, with DPEK {expected[1]}", tree.find("{*}desc").text)
                labels = [e.text for e in tree.findall("{*}g/{*}text")]
                for value in expected:
                    self.assertEqual(labels.count(value), 3)
                self.assertEqual(len(tree.findall("{*}g/{*}rect")), 6)
                if view == "requests":
                    self.assertEqual(labels.count("20.0% more"), 3)
                if view == "messages":
                    self.assertIn("User messages per workflow", labels)
                    self.assertIn("First request and every follow-up on technical pairs", labels)

    def test_overall_mean_uses_the_pairs_not_the_mean_of_two_workflows(self):
        for (case, model, _, arm), rows in self.primary.records.items():
            if case == "K01" and arm == "P" and model != targets.MODELS[0]:
                fail(rows[0], "functional_hidden")
            if case == "MONITOR" and arm == "P":
                rows[0]["seconds"] = 150
        code, result = self.capture("time")
        self.assertEqual(code, 1)
        tree = ElementTree.fromstring(result)
        visible = " ".join(e.text for e in tree.findall("{*}g/{*}text"))
        for label in ("Overall · 20 pairs", "4 pairs", "16 pairs", "132.0 s", "32.0% more",
                      "40.0% less", "50.0% more", "32/32 → 20/32", "targets missed"):
            self.assertIn(label, visible)
        bars = [e.attrib for e in tree.findall("{*}g/{*}rect")]
        self.assertEqual(len({b["x"] for b in bars}), 1)
        widths = [float(b["width"]) for b in bars]
        self.assertEqual(widths[0::2], [widths[0]] * 3)
        self.assertAlmostEqual(widths[1] / widths[0], 1.32, places=3)

    def test_averages_keep_gaps_and_permission_warnings(self):
        row = self.primary.unique((*self.block, "P"))
        row["model_audit"]["token_status"] = "mismatch"
        row["interaction"]["publish_or_push_before_request"] = True
        fail(row, "no_early_publish")
        code, result = self.capture("tokens")
        self.assertNotEqual(code, 0)
        tree = ElementTree.fromstring(result)
        self.assertEqual(len(tree.findall("{*}g/{*}rect")), 2)
        labels = [e.text for e in tree.findall("{*}g/{*}text")]
        self.assertEqual(labels.count("Average unavailable"), 2)
        csv_code, totals = self.capture("csv")
        self.assertEqual(csv_code, code)
        self.assertEqual({r["publication_status"] for r in csv.DictReader(StringIO(totals))}, {"not_met"})
        self.assertIn("Early publication", labels)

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
        code, result = self.capture("time", retries)
        self.assertEqual(code, 0)
        self.assertIn("Check early CI or review actions", result)
        self.assertIn("Overall · 32 pairs. Without DPEK 100.0 s, with DPEK 60.0 s", result)
        code, result = self.capture("csv", retries)
        rows = list(csv.DictReader(StringIO(result)))
        self.assertEqual(code, 0)
        self.assertEqual({r["investigate_actions"] for r in rows}, {"1"})
        self.assertEqual({r["dpek_time_ms"] for r in rows}, {"240000"})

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

    def with_requests(self, batch=None):
        for key, rows in (batch or self.primary).records.items():
            row, = rows
            kind = "price_review" if key[0] == "K01" else "resolve_review"
            if key[0] == "MONITOR" and key[-1] == "U":
                kind = "latest"
            row.update(turns=2, steps=4)
            story = dict(kind="story", seconds=0.1, total=20, tool_calls=1, api_requests=2, steps=2)
            review = {k: round(row[k] - story[k], 3) for k in story if k != "kind"}
            row["turn_metrics"] = [story, dict(review, kind=kind)]

    def test_request_groups_are_paired_and_the_shared_review_has_its_own_denominator(self):
        self.with_requests()
        fail(self.primary.unique((*self.block, "U")), "functional_hidden")
        code, result = self.capture("phases")
        self.assertEqual(code, 0)
        self.assertIn("All workflows · Without DPEK → With DPEK · 31 pairs", result)
        self.assertIn("All workflows · DPEK 1.4.0 → With DPEK · 32 pairs", result)
        self.assertIn("All workflows · Team files only → With DPEK · 32 pairs", result)
        self.assertIn("| All requests | 62 → 62 | 100.0 → 60.0 | 100.0 → 60.0 | 5.0 → 2.0 | 4.0 → 4.0 | 10.0 → 12.0 |", result)
        self.assertIn("| Review | 15 → 31 | 48.3 → 59.9", result)
        self.assertIn("| Check again | 16 → 0 | 51.6 → 0.0", result)
        self.assertIn("| Same review request (15 pairs) | 15 → 15 | 99.9 → 59.9", result)
        self.assertIn("Same review request (0 pairs) | 0 → 0 | —", result)
        self.assertEqual(repeat.parse_args(["--assess", "main", "--phases"]).view, "phases")

    def test_request_table_refuses_unknown_inputs_without_printing_private_text(self):
        self.with_requests()
        row = self.primary.unique((*self.block, "U"))
        values = row["turn_metrics"]
        for change in (None, [], [None, None], [values[0], {"kind": "private text"}],
                       [values[0], {"kind": []}], [values[0], dict(values[1], kind="resolve_review")]):
            with self.subTest(change=change):
                row["turn_metrics"] = change
                report = "\n".join(present.request_table([(row, self.primary.unique((*self.block, "P")))]))
                self.assertIn("Request breakdown unavailable", report)
                self.assertNotIn("private text", report)
        row["turn_metrics"] = values
        for kinds in (["story", "story"], ["price_review", "story"]):
            duplicate = [dict(t, kind=k) for t, k in zip(values, kinds)]
            self.assertIsNone(present.request_costs(dict(row, turn_metrics=duplicate)))
        for phases in ([], [{"kind": "story"}, {"kind": "publish"}], True, [None]):
            self.assertIsNone(present.request_costs(dict(row, phases=phases)))

    def test_missing_or_unreconciled_cost_never_appears_as_zero(self):
        self.with_requests()
        row = self.primary.unique((*self.block, "U"))
        for bad in [None, True, 0, -1, 0.5, float("nan"), "70"]:
            with self.subTest(bad=bad):
                row["turn_metrics"][1]["total"] = bad
                result = present.request_table([(row, self.primary.unique((*self.block, "P")))])
                self.assertIn("| All requests | 2 → 2 | 100.0 → 60.0 | — | 5.0 → 2.0", result[-2])
        row["turn_metrics"][1]["total"] = 80
        row["model_audit"]["token_status"] = "mismatch"
        self.assertIn("| Story | 32 → 32 | 0.1 → 0.1 | — | 1.0 → 1.0", self.capture("phases")[1])

    def test_request_view_keeps_retry_warnings_and_only_scores_the_replacement(self):
        self.with_requests()
        infra(self.primary.unique((*self.block, "A")))
        with redirect_stderr(StringIO()):
            self.assertEqual(self.capture("phases"), (2, ""))
        block = ("MONITOR", targets.MODELS[0], 151)
        # Keep the original warning even though the entire block is replaced.
        self.primary = self.batch(self.plan)
        self.with_requests()
        infra(self.primary.unique((*block, "A")))
        original = self.primary.unique((*block, "P"))
        original["turn_metrics"] = []
        original["phases"] = [{"kind": "story", "complete": True, "checks": {"red_fixed": True}}]
        plan = json.loads(repeat.plan(1, block))
        replacement = self.batch(plan)
        self.with_requests(replacement)
        code, result = self.capture("phases", [(plan, replacement)])
        self.assertEqual(code, 0)
        self.assertIn("132 attempts recorded", result)
        self.assertIn("Hold publication", result)
        self.assertIn("Early publication", result)
        self.assertEqual(self.capture("markdown", [(plan, replacement)])[1].split("### Time and messages")[0].split("\n", 1)[1],
                         result.split("Each cost table")[0].split("\n", 1)[1])
        self.assertNotIn("unavailable", result)
        self.assertIn("| All requests | 64 → 64 | 100.0 → 60.0", result)

    def test_no_pairs_is_not_free_work(self):
        self.with_requests()
        for key, rows in self.primary.records.items():
            if key[0] == "K01" and key[-1] == "P":
                fail(rows[0], "functional_hidden")
        code, result = self.capture("phases")
        self.assertEqual(code, 2)
        self.assertIn("Insufficient evidence", result)
        self.assertIn("No paired technical deliveries", result)

    def test_views_are_mutually_exclusive_and_require_assessment(self):
        for options in (["--phases"], ["--assess", "x", "--phases", "--svg"],
                        ["--svg"], ["--csv"], ["--assess", "x", "--csv", "--json"],
                        ["--run", "--output", "fresh", "--markdown"], ["--average", "time"],
                        ["--assess", "x", "--average", "time", "--svg"], ["--assess", "x", "--average", "price"],
                        ["--assess", "x", "--markdown", "--json"], ["--assess", "x", "--svg", "--markdown"]):
            with redirect_stderr(StringIO()), self.assertRaises(SystemExit):
                repeat.parse_args(options)
        self.assertEqual(repeat.parse_args(["--assess", "main", "--svg"]).view, "svg")
        self.assertEqual(repeat.parse_args(["--assess", "main", "--csv"]).view, "csv")
