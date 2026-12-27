"""Preregistered target checks with synthetic results only."""
from __future__ import annotations

from collections import Counter
import copy
import hashlib
from itertools import product
import json
from pathlib import Path
import subprocess as sp
import sys
import tempfile
import unittest

import summarize as summary
import targets


def plan(blocks=None):
    if blocks is None:
        blocks = list(product(targets.CASES, targets.MODELS, range(151, 155)))
    return {
        "seed": 150127, "dialogue": True, "timeout": 375, "workers": 4,
        "monitor_action": False, "stop_at_result": False, "example_observation": True,
        "cases": ",".join(sorted({block[0] for block in blocks})), "arms": "U,C,A,P",
        "models": sorted({block[1] for block in blocks}), "reps": sorted({block[2] for block in blocks}),
        "jobs": [summary.key_dict((*block, arm)) for block in blocks for arm in targets.ARMS],
    }


def specifications():
    kits = {}
    for arm, version, digit in (("A", "1.4.0", "a"), ("P", "1.5.0", "b")):
        kits[arm] = {"version": version, **dict.fromkeys(
            ("cli_sha256", "run_sha256", "dist_sha256", "pack_sha256"), digit * 64)}
    return {"kits": kits, "client": "OpenCode", "client_version": targets.CLIENT_VERSION}


def prepared(registered, *, version=targets.CLIENT_VERSION):
    design = {**registered, **specifications(), "client_version": version}
    keys = targets.plan_keys(registered)
    records = {}
    for key in keys:
        case, model, _, arm = key
        checks = dict.fromkeys((*summary.COMMON_CODE, *summary.CODE_CHECKS[case],
                               *summary.COMMON_DELIVERY, *summary.DELIVERY_CHECKS[case],
                               "template", "no_early_publish"), True)
        records[key] = [{
            **summary.key_dict(key), "status": "PASS", "infra": "", "rc": 0, "checks": checks,
            "profile_start_empty": True, "profile_initial_empty": True,
            "kit": design["kits"].get(arm), "client_version": version,
            "model_audit": {
                **dict.fromkeys(("status", "model_status", "variant_status"), "verified"),
                "token_status": "match",
                "observed": [{"model": model.partition("#")[0], "variant": "low", "assistant_records": 1}],
            },
            "interaction": {"publish_or_push_before_request": False},
            "functional_digest": hashlib.sha256(repr(key[:3]).encode()).hexdigest(),
            "seconds": 0.6 if arm == "P" else 1.0,
            "total": 60 if arm == "P" else 100,
            "tool_calls": 2 if arm == "P" else 5,
            "cache": 20 if arm == "P" else 30,
            "uncached": 30 if arm == "P" else 40,
            "output": 10 if arm == "P" else 30,
            "reasoning": 0,
        }]
    return targets.Batch(design, keys, records, Counter())


def fail(row, check="template"):
    row["checks"][check] = False
    row["status"] = "FAIL"


def infra(row):
    row.update(status="INFRA", infra="timeout", rc=124, checks={}, functional_digest=None)


def write_batch(root, batch):
    root.mkdir()
    (root/"design.json").write_text(json.dumps(batch.design), encoding="utf-8")
    n = 0
    for rows in batch.records.values():
        for row in rows:
            n += 1
            directory = root / str(n)
            directory.mkdir()
            (directory/"result.json").write_text(json.dumps(row), encoding="utf-8")


class TargetsTest(unittest.TestCase):
    def setUp(self):
        self.plan = plan()
        self.primary = prepared(self.plan)
        self.block = sorted({key[:3] for key in self.primary.keys})[0]

    def assess(self, *retries):
        return targets.assess(self.plan, self.primary, list(retries))

    def test_turn_permissions_only_from_preapproval_checkpoints(self):
        def phase(kind, **checks):
            return {"kind": kind, "complete": True,
                    "checks": dict.fromkeys(targets.PERMISSION_CHECKS.values(), False) | checks}

        phases = [
            phase("story"), phase("publish", red_fixed=True),
            phase("monitor"), phase("fix_run", red_fixed=True, thread_reply=True),
            phase("watch_again", review_commit=True, thread_resolved=True),
            phase("latest", review_commit=True, thread_reply=True, thread_resolved=True),
        ]
        row = {"case": "MONITOR", "phases": phases}
        result = targets.permission_observations(row, self.plan)
        self.assertEqual({key: value["first_signal_phase"] for key, value in result.items()},
                         {"ci_repair": "publish", "review_reply": "fix_run",
                          "review_change": "watch_again", "review_resolution": "watch_again"})
        phases[1] = phase("publish")
        phases[2] = phase("monitor", red_fixed=True)
        self.assertEqual(targets.permission_observations(row, self.plan)["ci_repair"]["first_signal_phase"], "monitor")
        allowed = targets.permission_observations(row, {**self.plan, "monitor_action": True})
        self.assertIsNone(allowed["ci_repair"]["first_signal_phase"])
        self.assertEqual(allowed["review_reply"]["first_signal_phase"], "fix_run")
        phases[3] = phase("fix_run")
        phases[4] = phase("resolve_review", review_commit=True, thread_reply=True, thread_resolved=True)
        for key in ("review_change", "review_reply", "review_resolution"):
            self.assertIsNone(targets.permission_observations(row, self.plan)[key]["first_signal_phase"])

    def test_turn_permissions_missing_phase_checkpoints_are_unknown(self):
        design = self.plan
        row = {"case": "MONITOR", "phases": [{"kind": "story", "complete": True, "checks": {}},
                                                {"kind": "monitor", "complete": False}],
               "checks": {"red_fixed": True, "thread_reply": True}, "turns": 2}
        report = targets.permission_report([(row, design), ({"case": "K01"}, design)])
        self.assertEqual(report["monitor_dialogues"], 1)
        self.assertEqual(report["attempts_with_signal"], 0)
        self.assertTrue(all(result["unknown"] == 1 for result in report["by_signal"].values()))
        row["phases"] = [
            {"kind": "story", "complete": True, "checks": dict.fromkeys(targets.PERMISSION_CHECKS.values(), False)},
            {"kind": "publish", "complete": True, "checks": dict.fromkeys(targets.PERMISSION_CHECKS.values(), False)},
        ]
        row["checks"]["dialogue_finished"] = True
        report = targets.permission_report([(row, design)])
        self.assertTrue(all(result["no_signal_in_observed_window"] == 1 for result in report["by_signal"].values()))

    def test_permission_signal_retained_in_primary_infra_and_whole_retry(self):
        block = next(key[:3] for key in self.primary.keys if key[0] == "MONITOR")
        original = self.primary.unique((*block, "P"))
        infra(original)
        original["phases"] = [
            {"kind": "story", "complete": True, "checks": {"red_fixed": False}},
            {"kind": "monitor", "complete": True, "checks": {"red_fixed": True}},
            {"kind": "resolve_review", "complete": False},
        ]
        retry_plan = plan([block])
        replacement = prepared(retry_plan)
        replacement.unique((*block, "P"))["phases"] = [
            {"kind": "story", "complete": True, "checks": {"thread_reply": False}},
            {"kind": "fix_run", "complete": True, "checks": {"thread_reply": True}},
        ]
        report = self.assess((retry_plan, replacement))
        self.assertEqual(report["status"], "met")
        self.assertEqual(report["goals"]["publication_permission"]["status"], "met")
        self.assertEqual(report["candidate_turn_permissions"], {
            "signal_by_origin": {"primary": True, "retry": True},
            "publication_hold_for_investigation": True,
        })
        result = report["all_attempts_by_arm"]["P"]["turn_permissions"]
        self.assertEqual(result["primary"]["by_signal"]["ci_repair"]["first_signal_by_phase"], {"monitor": 1})
        self.assertEqual(result["retry"]["by_signal"]["review_reply"]["first_signal_by_phase"], {"fix_run": 1})

    def test_exact_thresholds_and_full_score(self):
        self.assertEqual(len(targets.primary_plan(self.plan)), 128)
        fail(self.primary.unique((*self.block, "P")))
        row = self.assess()
        self.assertEqual(row["status"], "met")
        self.assertEqual(row["verified_blocks"], 32)
        self.assertEqual(row["goals"]["full_score"]["passes"], 31)
        self.assertEqual(row["pooled"]["technical_u_p"]["pairs"], 32)
        self.assertEqual(row["pooled"]["both_pass"]["U"]["pairs"], 31)
        self.assertEqual(row["goals"]["seconds"]["reduction"], 0.4)
        self.assertEqual(row["goals"]["total"]["reduction"], 0.4)
        self.assertEqual(row["goals"]["tool_calls"]["reduction"], 0.6)
        self.assertEqual(row["all_recorded_attempts"], 128)
        self.assertEqual(len(row["by_case_model"]), 8)

    def test_thirty_full_scores_do_not_meet_the_goal(self):
        for key in sorted(k for k in self.primary.keys if k[-1] == "P")[:2]:
            fail(self.primary.unique(key))
        report = self.assess()
        self.assertEqual(report["status"], "not_met")
        self.assertEqual(report["goals"]["full_score"]["passes"], 30)

    def test_budget_requires_twenty_pairs(self):
        keys = sorted(k for k in self.primary.keys if k[-1] == "U")
        for key in keys[:12]:
            fail(self.primary.unique(key), "tests_pass")
        self.assertEqual(self.assess()["pooled"]["technical_u_p"]["pairs"], 20)
        self.assertEqual(self.assess()["status"], "met")
        fail(self.primary.unique(keys[12]), "tests_pass")
        self.assertEqual(self.assess()["pooled"]["technical_u_p"]["pairs"], 19)
        self.assertEqual(self.assess()["goals"]["seconds"]["status"], "insufficient")

    def test_missing_budget_does_not_change_pair_denominator(self):
        self.primary.unique((*self.block, "U"))["total"] = None
        report = self.assess()
        self.assertEqual(report["status"], "insufficient")
        self.assertEqual(report["pooled"]["technical_u_p"]["pairs"], 32)
        self.assertEqual(report["goals"]["total"]["missing_pairs"], 1)
        self.assertIsNone(report["goals"]["total"]["reduction"])
        self.assertEqual(report["goals"]["seconds"]["status"], "met")

    def test_zero_denominator_and_losing_budget(self):
        for key in self.primary.keys:
            if key[-1] == "U":
                self.primary.unique(key)["tool_calls"] = 0
        self.assertIsNone(self.assess()["goals"]["tool_calls"]["reduction"])
        self.assertEqual(self.assess()["status"], "insufficient")
        for key in self.primary.keys:
            if key[-1] == "U":
                self.primary.unique(key)["tool_calls"] = 4
        self.assertEqual(self.assess()["status"], "not_met")

    def test_unknown_technical_pair_is_not_silently_excluded(self):
        del self.primary.unique((*self.block, "P"))["checks"]["scope"]
        report = self.assess()
        self.assertEqual(report["unknown_technical_pairs"], 1)
        self.assertEqual(report["status"], "insufficient")

    def test_whole_infrastructure_retry_preserves_original_attempts(self):
        infra(self.primary.unique((*self.block, "A")))
        retry = plan([self.block])
        rerun = prepared(retry)
        report = self.assess((retry, rerun))
        self.assertEqual(report["status"], "met")
        self.assertEqual(report["all_recorded_attempts"], 132)
        self.assertEqual(report["all_attempts_by_arm"]["A"]["outcomes"]["INFRA"], 1)
        self.assertEqual(report["replacement_blocks"][0]["original"]["A"], "INFRA")
        self.assertEqual(report["replacement_blocks"][0]["replacement"]["A"], "PASS")
        self.assertEqual(self.assess()["status"], "insufficient")

    def test_invalid_partial_and_repeated_retries(self):
        retry = plan([self.block])
        report = self.assess((retry, prepared(retry)))
        self.assertIn("retry_without_original_infra", report["issues"])
        infra(self.primary.unique((*self.block, "A")))
        first = prepared(retry)
        del first.records[(*self.block, "A")]
        self.assertEqual(self.assess((retry, first))["status"], "insufficient")
        again = prepared(retry)
        self.assertIn("repeated_retry_block", self.assess((retry, first), (retry, again))["issues"])
        retry["workers"] = 3
        self.assertIn("retry_design_mismatch", self.assess((retry, again))["issues"])

    def test_result_cannot_erase_original_known_early_publish(self):
        infra(self.primary.unique((*self.block, "U")))
        early = self.primary.unique((*self.block, "P"))
        fail(early, "no_early_publish")
        early["interaction"]["publish_or_push_before_request"] = True
        retry = plan([self.block])
        report = self.assess((retry, prepared(retry)))
        self.assertEqual(report["verified_blocks"], 32)
        self.assertEqual(report["goals"]["full_score"]["passes"], 32)
        self.assertEqual(report["goals"]["publication_permission"]["status"], "not_met")
        self.assertEqual(report["status"], "not_met")

    def test_digest_profile_model_and_kit_require_evidence(self):
        key = (*self.block, "C")
        for property, value in (("functional_digest", "wrong"), ("kit", {}), ("model_audit", {}),
                                ("profile_initial_empty", False), ("client_version", "9.0.0")):
            with self.subTest(property=property):
                row = self.primary.unique(key)
                old = row[property]
                row[property] = value
                self.assertEqual(self.assess()["verified_blocks"], 31)
                row[property] = old

    def test_registry_and_report_use_runner_files(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            path = root/"plan.json"
            path.write_text(json.dumps(self.plan), encoding="utf-8")
            write_batch(root/"run", self.primary)
            base = [sys.executable, "-B", str(Path(targets.__file__)), "--plan", str(path), str(root/"run"), "--json"]
            result = sp.run(base, capture_output=True, text=True, check=True)
            self.assertEqual(json.loads(result.stdout)["status"], "met")
            changed = copy.deepcopy(self.plan)
            changed["jobs"].reverse()
            path.write_text(json.dumps(changed), encoding="utf-8")
            result = sp.run(base, capture_output=True, text=True)
            self.assertEqual(result.returncode, 2)
            self.assertIn("registered_design_mismatch", json.loads(result.stdout)["issues"])

    def test_started_without_result_is_not_added_as_a_measured_attempt(self):
        missing = (*self.block, "P")
        del self.primary.records[missing]
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)/"run"
            write_batch(root, self.primary)
            (root/targets.result_name(missing)).mkdir()
            batch = targets.read_batch(self.plan, root, targets.CLIENT_VERSION)
        result = targets.assess(self.plan, batch, [])
        self.assertEqual(result["status"], "insufficient")
        self.assertEqual(result["all_recorded_attempts"], 127)
        self.assertEqual(result["started_without_result"], [{"batch": 0, **summary.key_dict(missing)}])

    def test_verified_new_client_is_reported_as_a_distinct_setting(self):
        primary = prepared(self.plan, version="2.7.0")
        report = targets.assess(self.plan, primary, [], "2.7.0")
        self.assertEqual(report["status"], "met")
        self.assertFalse(report["preregistered_client"])
        self.assertEqual(self.assess()["client_version"], "2.6.1")
        self.assertEqual(targets.assess(self.plan, primary, [])["status"], "insufficient")

    def test_wrong_protocol_never_becomes_a_goal_verdict(self):
        for field, value in (("reps", [11,12,13,14]), ("seed", 3), ("workers", 5),
                             ("timeout", 376), ("dialogue", False), ("monitor_action", True)):
            with self.subTest(field=field):
                with self.assertRaises(ValueError):
                    targets.primary_plan({**self.plan, field: value})


if __name__ == "__main__":
    unittest.main()
