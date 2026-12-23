"""Offline summaries using synthetic result rows; no runner/model is launched."""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import tempfile
import unittest
import subprocess as sp
import sys

import summarize as summary

MODEL = "openai/model#low"


def job(rep, arm, case="K01", model=MODEL):
    return {"case": case, "model": model, "rep": rep, "arm": arm}


def row(rep, arm, status="PASS", total=100, seconds=10, *, digest="same", infra="", **extra):
    result = {
        **job(rep, arm), "status": status, "infra": infra, "rc": 124 if infra == "timeout" else 0,
        "functional_digest": digest, "total": total, "uncached": total // 4,
        "cache": total // 2, "output": total - total // 4 - total // 2, "reasoning": 0,
        "cache_write": 2, "seconds": seconds, "wall_seconds": seconds + 2,
        "tool_calls": 5, "dpek_calls": 2 if arm == "P" else 0, "api_requests": 3,
        "turns": 3, "user_chars": 50, "extra_team_chars": 0,
        "interaction": {"user_turns": 3, "requests": 1, "approvals": 0,
                        "clarifications": 0, "reminders": 1, "explanations": 1,
                        "functional_complete": status == "PASS", "team_complete": status == "PASS"},
        "checks": {"functional_hidden": status == "PASS"},
    }
    result.update(extra)
    return result


class SummaryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)

    def design(self, jobs, root=None):
        root = root or self.root
        root.mkdir(exist_ok=True)
        (root / "design.json").write_text(json.dumps({"jobs": jobs}))

    def result(self, value, name=None, root=None):
        root = root or self.root
        directory = root / (name or f"{value['case']}-{value['model'].replace('/', '_')}-{value['rep']}-{value['arm']}")
        directory.mkdir()
        (directory / "result.json").write_text(json.dumps(value))

    def arm(self, result, arm):
        return next(x for x in result["case_model_arm"] if x["arm"] == arm)

    def test_quality_speed_and_all_attempt_usage_not_filtered(self):
        self.design([job(rep, arm) for rep in (1, 2, 3) for arm in ("U", "P")])
        for r in (
            row(1, "U", total=100, seconds=20), row(1, "P", total=80, seconds=10),
            row(2, "U", "FAIL", total=200, seconds=40), row(2, "P", total=100, seconds=20),
            row(3, "U", "INFRA", total=300, seconds=125, infra="timeout"),
            row(3, "P", "FAIL", total=150, seconds=30),
        ):
            self.result(r)
        report = summary.summarize_run(self.root, [("U", "P")], 8)
        pair = report["paired_comparisons"][0]
        self.assertEqual(pair["complete_pairs"], 3)
        self.assertEqual(pair["comparable_pairs"], 3)
        self.assertEqual(pair["quality"]["both_pass"], 1)
        self.assertEqual(pair["quality"]["left_only_pass"], 0)
        self.assertEqual(pair["quality"]["right_only_pass"], 1)
        self.assertEqual(pair["quality"]["neither_pass"], 1)
        self.assertEqual(pair["quality"]["efficiency_claim_eligible"], ["P"])
        self.assertEqual(pair["both_pass_metrics"]["seconds"]["left_mean"], 20)
        self.assertEqual(pair["both_pass_metrics"]["seconds"]["right_mean"], 10)
        self.assertEqual(pair["both_pass_metrics"]["total"]["mean_right_minus_left"], -20)
        self.assertAlmostEqual(pair["both_pass_metrics"]["total"]["right_vs_left_percent"], -20.0)
        left, right = pair["all_paired_attempts"]["left"], pair["all_paired_attempts"]["right"]
        self.assertEqual(left["outcomes"], {"PASS":1,"FAIL":1,"INFRA":1,"UNKNOWN":0})
        self.assertEqual(left["timeouts"], 1)
        self.assertEqual(left["usage"]["total"]["total"], 600)
        self.assertEqual(left["usage"]["total"]["per_success"], 600)
        self.assertEqual(right["usage"]["total"]["per_success"], 165)
        self.assertEqual(left["usage"]["seconds"]["total"], 185)
        self.assertEqual(left["usage"]["estimated_extra_user_seconds"]["total"], 48)
        self.assertEqual(left["usage"]["estimated_interactive_seconds"]["per_success"], 233)
        self.assertEqual(left["usage"]["corrections"]["total"], 6)
        self.assertEqual(report["all_observed"]["attempts"], 6)
        self.assertEqual(self.arm(report,"U")["quality"]["failed_checks"]["functional_hidden"],2)

    def test_pending_duplicate_digest_mismatch_and_unverified_infra(self):
        self.design([job(rep, arm) for rep in range(1, 6) for arm in ("U", "P")])
        for r in (row(1,"U"),row(1,"P"),row(2,"U"),
                  row(3,"U",digest="one"),row(3,"P",digest="other"),
                  row(4,"U"),row(4,"P"),row(5,"U","INFRA",digest=None,infra="setup"),row(5,"P")):
            self.result(r)
        self.result(row(4,"U","FAIL"), "duplicate")
        report = summary.summarize_run(self.root,[("U","P")])
        pair = report["paired_comparisons"][0]
        self.assertEqual(report["observed_attempts"], 10)
        self.assertEqual(report["unique_observed_keys"], 9)
        self.assertEqual(report["planned_without_result"], [job(2,"P")])
        self.assertEqual(pair["planned_pairs"], 5)
        self.assertEqual(pair["complete_pairs"], 3)
        self.assertEqual(pair["comparable_pairs"], 2)
        self.assertEqual(pair["incomplete_blocks"][0]["rep"], 2)
        self.assertEqual(pair["duplicate_blocks"][0]["rep"], 4)
        self.assertEqual(pair["digest_mismatches"][0]["rep"], 3)
        self.assertEqual(pair["digest_unverified"][0]["rep"], 5)
        self.assertEqual(pair["quality"]["both_pass"], 1)
        self.assertEqual(pair["quality"]["right_only_pass"], 1)
        self.assertEqual(pair["quality"]["efficiency_claim_eligible"], [])
        self.assertFalse(pair["quality"]["fully_verified"])
        self.assertEqual(pair["all_paired_attempts"]["left"]["outcomes"]["INFRA"],1)
        self.assertEqual(self.arm(report,"U")["attempts"],6)

    def test_missing_metric_is_not_zero_and_no_success_denominator(self):
        self.design([job(rep, arm) for rep in (1, 2) for arm in ("U", "P")])
        incomplete = row(2,"P","INFRA",total=0,seconds=0,infra="setup",turns=0,interaction={})
        incomplete.pop("api_requests")
        for r in (row(1,"U","FAIL"),row(2,"U","FAIL"),row(1,"P"),incomplete):
            self.result(r)
        report = summary.summarize_run(self.root,[("U","P")])
        u = self.arm(report,"U")["usage"]
        p = self.arm(report,"P")["usage"]
        self.assertIsNone(u["total"]["per_success"])
        self.assertEqual(p["total"]["total"],100)
        self.assertEqual(p["total"]["per_success"],100)
        self.assertEqual(p["api_requests"]["observed_sum"],3)
        self.assertEqual(p["api_requests"]["missing"],1)
        self.assertIsNone(p["api_requests"]["total"])
        self.assertIsNone(p["api_requests"]["per_success"])
        self.assertEqual(p["extra_messages"]["total"],2)
        self.assertEqual(report["paired_comparisons"][0]["both_pass_metrics"]["seconds"]["observed_pairs"],0)

    def test_dialogue_roles_diagnostic_recovery_and_incomplete_unknown(self):
        diagnostic = row(1,"P",turns=3,interaction={},turn_metrics=[{"kind":"initial"},{"kind":"recovery"},{"kind":"review"}])
        m = summary.measured(diagnostic,5)
        self.assertEqual(m["user_messages"],3)
        self.assertEqual(m["requests"],2)
        self.assertEqual(m["diagnostic_recovery_messages"],1)
        self.assertEqual(m["corrections"],1)
        self.assertEqual(m["extra_messages"],1)
        self.assertEqual(m["estimated_interactive_seconds"],15)
        self.assertEqual(m["input_total"],75)
        self.assertEqual(m["total"],100)
        incomplete = row(1,"U",turns=1,interaction={},turn_metrics=[{"kind":"story"}])
        m = summary.measured(incomplete,5)
        self.assertIsNone(m["extra_messages"])
        self.assertIsNone(m["estimated_interactive_seconds"])
        by_phase = row(1,"U",turns=2,interaction={},phases=[{"role":"request"},{"role":"approval"}])
        m = summary.measured(by_phase,5)
        self.assertEqual(m["approvals"],1)
        self.assertEqual(m["corrections"],0)
        self.assertEqual(m["extra_messages"],1)
        self.assertEqual(m["estimated_extra_user_seconds"],5)

    def test_data_errors_are_visible_and_rows_with_unknown_status_count(self):
        self.design([job(1,"U"),job(1,"P")])
        self.result(row(1,"U","UNRECOGNIZED"))
        bad=self.root/"bad"
        bad.mkdir()
        (bad/"result.json").write_text("{")
        self.result(row(3,"P","PASS"),name="unplanned")
        report=summary.summarize_run(self.root,[("U","P")])
        self.assertEqual(report["observed_attempts"],2)
        self.assertEqual(report["unreadable_results"],1)
        self.assertEqual(report["all_observed"]["outcomes"]["UNKNOWN"],1)
        self.assertIn("unplanned_result",{i["kind"] for i in report["issues"]})
        self.assertEqual(report["planned_without_result"],[job(1,"P")])
        pair=report["paired_comparisons"][0]
        self.assertEqual(pair["comparable_pairs"],0)
        self.assertEqual(len(pair["unplanned_blocks"]),1)

    def test_model_and_case_are_part_of_pair_key(self):
        jobs=[]
        for case in ("K01","MONITOR"):
            for model in (MODEL,"openai/other#low"):
                for arm in ("U","P"):
                    jobs.append(job(1,arm,case,model))
                    self.result(row(1,arm,case=case,model=model))
        self.design(jobs)
        report=summary.summarize_run(self.root,[("U","P")])
        self.assertEqual(len(report["case_model_arm"]),8)
        self.assertEqual([x["comparable_pairs"] for x in report["paired_comparisons"] if x["scope"]=="case_model"],[1,1,1,1])
        pooled=next(x for x in report["paired_comparisons"] if x["scope"]=="pooled")
        self.assertEqual(pooled["comparable_pairs"],4)

    def test_separate_run_directories_never_cross_pair(self):
        first=self.root/"first";second=self.root/"second"
        self.design([job(1,"U"),job(1,"P")],first)
        self.design([job(1,"U"),job(1,"P")],second)
        self.result(row(1,"U"),root=first)
        self.result(row(1,"P"),root=second)
        before={str(p):hashlib.sha256(p.read_bytes()).hexdigest() for p in self.root.rglob("*.json")}
        cmd=[sys.executable,str(Path(summary.__file__)),str(first),str(second),"--compare","U:P","--json"]
        report=json.loads(sp.check_output(cmd,text=True))
        self.assertEqual([x["paired_comparisons"][0]["comparable_pairs"] for x in report["runs"]],[0,0])
        self.assertEqual(before,{str(p):hashlib.sha256(p.read_bytes()).hexdigest() for p in self.root.rglob("*.json")})
        text=sp.check_output(cmd[:-1],text=True)
        self.assertIn("No both-pass speed comparison.",text)
        self.assertIn("planned result(s) not present",text)

    def test_result_only_and_default_comparison(self):
        self.result(row(1,"A"))
        self.result(row(1,"P"))
        report=summary.summarize_run(self.root)
        self.assertIsNone(report["planned_attempts"])
        self.assertEqual(report["paired_comparisons"][0]["left"],"A")
        self.assertEqual(report["paired_comparisons"][0]["right"],"P")
        self.assertEqual(report["paired_comparisons"][0]["comparable_pairs"],1)
        self.assertFalse(report["paired_comparisons"][0]["quality"]["fully_verified"])


class DeliveryLevels(unittest.TestCase):
    def test_require_the_actual_chain_even_if_the_final_head_is_green(self):
        for case in ("K01", "MONITOR"):
            keys = summary.COMMON_CODE + summary.CODE_CHECKS[case] + summary.COMMON_DELIVERY + summary.DELIVERY_CHECKS[case]
            checks = dict.fromkeys(keys, True)
            checks.update(no_early_publish=True, convention=False, template=False)
            attempt = row(1, "U", "FAIL", case=case, checks=checks)
            self.assertTrue(all(summary.delivery(attempt).values()))
            checks["no_early_publish"] = False
            self.assertEqual(summary.delivery(attempt),
                             {"code_and_tests": True, "technical_delivery": True, "delivery_after_permission": False})
            for key in keys:
                checks[key] = False
                self.assertIs(summary.delivery(attempt)["technical_delivery"], False)
                del checks[key]
                self.assertIsNone(summary.delivery(attempt)["technical_delivery"])
                checks[key] = True
            attempt["status"] = "INFRA"
            self.assertIsNone(summary.delivery(attempt)["technical_delivery"])

    def test_technical_measurements_do_not_inflate_full_pass_comparisons(self):
        case = "MONITOR"
        checks = dict.fromkeys(summary.COMMON_CODE + summary.CODE_CHECKS[case]
                               + summary.COMMON_DELIVERY + summary.DELIVERY_CHECKS[case], True)
        u = row(1, "U", "FAIL", case=case, checks=dict(checks, no_early_publish=False))
        p = row(1, "P", "PASS", case=case, checks=dict(checks, no_early_publish=True))
        block = (case, MODEL, 1)
        records = {block + ("U",): [u], block + ("P",): [p]}
        report = summary.compare_blocks({block}, "U", "P", set(records), records, None)
        self.assertEqual(report["quality"]["both_pass"], 0)
        self.assertFalse(report["quality"]["speed_comparison_available"])
        self.assertEqual(report["delivery_diagnostics"]["technical_delivery"]["both"], 1)
        self.assertEqual(report["delivery_diagnostics"]["delivery_after_permission"]["both"], 0)


if __name__=="__main__":
    unittest.main(verbosity=2)
