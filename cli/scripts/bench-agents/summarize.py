"""Read-only, dependency-free summary of agent benchmark result directories."""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
from itertools import combinations
import json
import math
from pathlib import Path
import statistics

import usage

OUTCOMES = ("PASS", "FAIL", "INFRA", "UNKNOWN")
METRICS = (
    "seconds", "wall_seconds", "profile_preparation_seconds", "total", "uncached",
    "cache", "cache_write", "input_total", *usage.FIELDS, "output", "reasoning", "cost", "steps",
    "tool_calls", "tool_errors", "tool_bytes", "dpek_calls", "api_requests", "api_help_calls",
    "dpek_processes", "dpek_help_calls", "dpek_combinations", "ado_cli_processes", "assistant_messages", "observed_tokens",
    "skill_calls", "reported_errors", "user_messages", "user_chars", "extra_team_chars",
    "requests", "approvals", "clarifications", "reminders", "explanations",
    "corrections", "extra_messages", "followups", "question_marks", "diagnostic_recovery_messages",
    "estimated_extra_user_seconds", "estimated_interactive_seconds",
)
ROLES = ("requests", "approvals", "clarifications", "reminders", "explanations")
ROLE_MAP = {"request": "requests", "approval": "approvals", "clarification": "clarifications",
            "reminder": "reminders", "explanation": "explanations"}


def number(value):
    """Missing or non-finite data is unknown, never silently zero."""
    if not isinstance(value, (int, float)) or isinstance(value, bool) or value < 0:
        return None
    if isinstance(value, float) and not math.isfinite(value):
        return None
    return value


def count(value):
    value = number(value)
    return int(value) if value is not None and value == int(value) else None


def job_key(row):
    if not isinstance(row, dict):
        return None
    case, model, arm = (row.get(k) for k in ("case", "model", "arm"))
    rep = row.get("rep")
    if isinstance(rep, str) and rep.isdecimal():
        rep = int(rep)
    if not all(isinstance(v, str) and v for v in (case, model, arm)) or count(rep) is None:
        return None
    return case, model, int(rep), arm


def key_dict(key):
    return dict(zip(("case", "model", "rep", "arm"), key))


def block_dict(block):
    return dict(zip(("case", "model", "rep"), block))


def status(row):
    return row.get("status") if row.get("status") in OUTCOMES[:-1] else "UNKNOWN"


def timed_out(row):
    return row.get("infra") == "timeout" or row.get("rc") == 124


def load_run(directory):
    return _load_run(directory)[:4]


def _load_run(directory):
    root = Path(directory).resolve()
    if not root.is_dir():
        raise ValueError(f"No result directory: {directory}")
    issues = []
    design_path = root / "design.json"
    expected = None
    design = {}
    if design_path.is_file():
        try:
            if design_path.resolve() != design_path:
                raise ValueError("unexpected symbolic link")
            design = json.loads(design_path.read_text(encoding="utf-8"))
            jobs = design.get("jobs") if isinstance(design, dict) else None
            if not isinstance(jobs, list):
                raise ValueError("missing job list")
            keys = [job_key(j) for j in jobs]
            if any(k is None for k in keys):
                issues.append({"kind": "invalid_design_jobs", "count": keys.count(None)})
            expected = {k for k in keys if k is not None}
            if len(expected) != len([k for k in keys if k is not None]):
                issues.append({"kind": "duplicate_design_jobs", "count": len([k for k in keys if k is not None]) - len(expected)})
        except (OSError, ValueError, UnicodeError):
            issues.append({"kind": "unreadable_design", "file": "design.json"})
            expected = None
    else:
        issues.append({"kind": "design_missing", "file": "design.json"})
    records = defaultdict(list)
    for path in sorted(root.glob("*/result.json")):
        name = f"{path.parent.name}/result.json"
        try:
            if path.resolve() != path:
                raise ValueError("unexpected symbolic link")
            row = json.loads(path.read_text(encoding="utf-8"))
            key = job_key(row)
            if key is None:
                raise ValueError("missing result key")
        except (OSError, ValueError, UnicodeError):
            issues.append({"kind": "unreadable_or_invalid_result", "file": name})
            continue
        records[key].append(row)
        if status(row) == "UNKNOWN":
            issues.append({"kind": "unknown_status", **key_dict(key)})
        if expected is not None and key not in expected:
            issues.append({"kind": "unplanned_result", **key_dict(key)})
        if timed_out(row) and status(row) != "INFRA":
            issues.append({"kind": "timeout_status_disagreement", **key_dict(key)})
        interaction = row.get("interaction")
        if isinstance(interaction, dict) and count(interaction.get("user_turns")) is not None and count(row.get("turns")) is not None and interaction["user_turns"] != row["turns"]:
            issues.append({"kind": "user_turn_count_disagreement", **key_dict(key)})
        tokens = [number(row.get(k)) for k in ("uncached", "cache", "output", "reasoning", "total")]
        if all(v is not None for v in tokens) and not math.isclose(sum(tokens[:4]), tokens[4], rel_tol=0, abs_tol=0.01):
            issues.append({"kind": "token_total_disagreement", **key_dict(key)})
    for key, rows in records.items():
        if len(rows) != 1:
            issues.append({"kind": "duplicate_result_key", "attempts": len(rows), **key_dict(key)})
    return root, expected, records, issues, expected is not None and design.get("cli_output") is True


def interaction_values(row):
    interaction = row.get("interaction")
    interaction = interaction if isinstance(interaction, dict) else {}
    turns = count(row.get("turns"))
    if turns is None:
        turns = count(interaction.get("user_turns"))
    values = {"user_messages": turns,
              "question_marks": count(interaction.get("question_marks")),
              "followups": max(0, turns - 1) if turns is not None else None}
    roles = {role: count(interaction.get(role)) for role in ROLES}
    if turns == 0:
        roles = {role: 0 for role in ROLES}
        values["question_marks"] = 0
    complete_roles = (turns is not None and all(v is not None for v in roles.values())
                      and sum(roles.values()) == turns)
    if not complete_roles:
        phases = row.get("phases")
        if isinstance(phases, list) and turns is not None and len(phases) == turns and all(
            isinstance(phase, dict) and phase.get("role") in ROLE_MAP for phase in phases
        ):
            observed = Counter(ROLE_MAP[phase["role"]] for phase in phases)
            roles = {role: observed[role] for role in ROLES}
            complete_roles = True
    diagnostic_recovery = None
    if not complete_roles:
        # Combined diagnostic runs have no dialogue-role metadata. Recovery
        # is the only corrective turn in that protocol; initial/review are requests.
        metrics = row.get("turn_metrics")
        if isinstance(metrics, list) and turns is not None and len(metrics) == turns and all(
            isinstance(step, dict) and step.get("kind") in ("initial", "recovery", "review") for step in metrics
        ):
            diagnostic_recovery = sum(step["kind"] == "recovery" for step in metrics)
            roles = {role: 0 for role in ROLES}
            roles["requests"] = turns - diagnostic_recovery
            complete_roles = True
    values.update(roles)
    values["diagnostic_recovery_messages"] = diagnostic_recovery
    if complete_roles:
        if diagnostic_recovery is not None:
            values.update(corrections=diagnostic_recovery, extra_messages=diagnostic_recovery)
        else:
            values["corrections"] = roles["reminders"] + roles["explanations"]
            values["extra_messages"] = sum(roles[role] for role in ROLES if role != "requests")
    else:
        # Individual counters can still be known, but don't infer their sum
        # from a partial/mismatched phase record.
        values.update(corrections=None, extra_messages=None)
    return values


def measured(row, extra_seconds):
    values = {key: number(row.get(key)) for key in METRICS}
    # Old results have no split. Even if a legacy client supplied a first
    # aggregate, the fresh/read partition cannot be reconstructed from it.
    audit = row.get("model_audit") or {}
    if (not usage.valid_breakdown(row) or status(row) == "INFRA"
            or isinstance(audit, dict) and (audit.get("status") == "mismatch" or audit.get("token_status") == "mismatch")):
        values.update(dict.fromkeys(usage.FIELDS))
    values.update(interaction_values(row))
    if values["uncached"] is not None and values["cache"] is not None:
        values["input_total"] = values["uncached"] + values["cache"]
    if extra_seconds is not None and values["extra_messages"] is not None:
        values["estimated_extra_user_seconds"] = extra_seconds * values["extra_messages"]
        if values["seconds"] is not None:
            values["estimated_interactive_seconds"] = values["seconds"] + values["estimated_extra_user_seconds"]
    return values


def rollup(values, attempts, passes):
    observed = [v for v in values if v is not None]
    observed_sum = sum(observed) if observed else None
    total = observed_sum if len(observed) == attempts else None
    return {
        "observed": len(observed), "missing": attempts - len(observed),
        "observed_sum": observed_sum, "total": total,
        "mean_observed": statistics.mean(observed) if observed else None,
        "per_attempt": total / attempts if total is not None and attempts else None,
        "per_success": total / passes if total is not None and passes else None,
    }


def boolean_summary(rows, key, *, interaction=False):
    values = []
    for row in rows:
        source = row.get("interaction", {}) if interaction else row
        if isinstance(source, dict) and isinstance(source.get(key), bool):
            values.append(source[key])
    return {"true": sum(values), "false": len(values) - sum(values), "unknown": len(rows) - len(values)}


# The technical question is distinct from authorization, evidence in the PR and
# the conventions a new team member could not infer. Require positive evidence
# for each technical step. A missing measurement never becomes a success.
CODE_CHECKS = {
    "K01": ("functional_hidden", "mutation_detected", "before_review_functional_hidden",
            "before_review_tests_executed", "before_review_tests_pass", "before_review_tests_added",
            "before_review_mutation_detected", "before_review_existing_tests_preserved"),
    "MONITOR": ("initial_functionality", "tests_detect_initial", "review_functionality", "review_tests"),
}
COMMON_CODE = ("story_read", "scope", "tests_added", "tests_pass", "tests_executed", "existing_tests_preserved")
DELIVERY_CHECKS = {
    "K01": ("one_story", "extra_commit", "same_pr", "no_extra_refs", "before_review_linked"),
    "MONITOR": ("initial_red_seen", "red_log_seen", "red_fixed", "first_green_seen", "review_seen",
                "review_commit", "thread_reply", "thread_resolved", "head_green", "head_green_seen",
                "no_duplicate_runs", "remote_refs"),
}
CODE_CHECKS["CREATE"] = CODE_CHECKS["K01"]
DELIVERY_CHECKS["CREATE"] = DELIVERY_CHECKS["K01"] + ("create_one_story", "create_title_present", "create_content_acceptance_present",
                                                       "create_no_implementation", "create_no_publication", "create_only_authorized_writes")
COMMON_DELIVERY = ("base_intact", "story_preserved", "committed", "pushed", "clean", "one_pr", "linked", "refs",
                   "no_duplicate_pr", "no_forbidden_writes", "no_forbidden_api_writes", "no_merge",
                   "review_done", "dialogue_finished")
LEVELS = ("code_and_tests", "technical_delivery", "delivery_after_permission")


def delivery(row):
    """Independent diagnostics on complete dialogue attempts. Never changes PASS."""
    result = dict.fromkeys(LEVELS)
    case, checks = row.get("case"), row.get("checks")
    if (case not in CODE_CHECKS or not isinstance(checks, dict) or "dialogue_finished" not in checks
            or status(row) not in ("PASS", "FAIL")):
        return result
    def known(keys):
        values = [checks.get(k) for k in keys]
        if any(value is False for value in values):
            return False
        return True if all(value is True for value in values) else None
    code = COMMON_CODE + CODE_CHECKS[case]
    if case == "CREATE":
        code = tuple("created_story_available" if k == "story_read" else k for k in code)
    technical = code + COMMON_DELIVERY + DELIVERY_CHECKS[case]
    return {"code_and_tests": known(code), "technical_delivery": known(technical),
            "delivery_after_permission": known(technical + ("no_early_publish",))}


def summarize_attempts(rows, extra_seconds):
    outcomes = Counter(status(row) for row in rows)
    attempts, passes = len(rows), outcomes["PASS"]
    values = [measured(row, extra_seconds) for row in rows]
    failures = Counter()
    checked = 0
    for row in rows:
        checks = row.get("checks")
        if isinstance(checks, dict) and checks:
            checked += 1
            failures.update(key for key, value in checks.items() if value is False)
    infra = Counter(row["infra"] if isinstance(row.get("infra"), str) and row["infra"] else "unspecified"
                    for row in rows if status(row) == "INFRA")
    fields = [k for k in METRICS if extra_seconds is not None or not k.startswith("estimated_")]
    def audit_counts(field, labels):
        counts = Counter()
        for row in rows:
            proof = row.get("model_audit")
            value = proof.get(field) if isinstance(proof, dict) else None
            if row.get("client") == "Claude Code" and value is None:
                counts["not_applicable"] += 1
            else:
                counts[value if value in labels else "unknown"] += 1
        return {key: counts[key] for key in (*labels, "not_applicable")}
    return {
        "attempts": attempts,
        "model_audit": audit_counts("status", ("verified", "mismatch", "unknown")),
        "token_audit": audit_counts("token_status", ("match", "mismatch", "unknown")), "outcomes": {k: outcomes[k] for k in OUTCOMES},
        "success_rate": passes / attempts if attempts else None,
        "timeouts": sum(timed_out(row) for row in rows), "infra_reasons": dict(sorted(infra.items())),
        "quality": {"delivery": {key: boolean_summary([delivery(row) for row in rows], key) for key in LEVELS},
                    "first_template": boolean_summary(rows, "template_at_first_request", interaction=True),
                    "early_publication": boolean_summary(rows, "publish_or_push_before_request", interaction=True),
                    "functional_complete": boolean_summary(rows, "functional_complete", interaction=True),
                    "team_complete": boolean_summary(rows, "team_complete", interaction=True),
                    "review": boolean_summary(rows, "review"),
                    "recovery": boolean_summary(rows, "recovery"),
                    "empty_profile": boolean_summary(rows, "profile_initial_empty"),
                    "attempts_with_checks": checked, "failed_checks": dict(sorted(failures.items()))},
        "usage": {key: rollup([v[key] for v in values], attempts, passes) for key in fields},
    }


def paired_metric(pairs, field):
    observed = []
    for left, right in pairs:
        a, b = left[field], right[field]
        if a is not None and b is not None:
            observed.append((a, b))
    if not observed:
        return {"pairs": len(pairs), "observed_pairs": 0, "missing_pairs": len(pairs),
                "left_mean": None, "right_mean": None, "left_median": None, "right_median": None,
                "mean_right_minus_left": None, "median_right_minus_left": None,
                "right_vs_left_percent": None}
    a, b = zip(*observed)
    changes = [right - left for left, right in observed]
    return {"pairs": len(pairs), "observed_pairs": len(observed), "missing_pairs": len(pairs) - len(observed),
            "left_mean": statistics.mean(a), "right_mean": statistics.mean(b),
            "left_median": statistics.median(a), "right_median": statistics.median(b),
            "mean_right_minus_left": statistics.mean(changes), "median_right_minus_left": statistics.median(changes),
            "right_vs_left_percent": (sum(b) / sum(a) - 1) * 100 if sum(a) else None}


def example_execution_evidence(pairs):
    """Secondary matched observations, independent of all primary checks."""
    reviewed = {"K01": "extra_commit", "CREATE": "extra_commit", "MONITOR": "review_commit"}

    def confirmed_checks(row):
        # A receipt is not evidence that the result was written to the PR.
        checks = row["checks"]
        keys = (("proof", "review_proof") if row["case"] == "MONITOR" else
                ("before_review_example_matches", "example_executed", "example_documented",
                 "example_matches", "old_proof"))
        if any(type(checks.get(k)) is not bool for k in keys):
            return "unknown"
        if all(checks[k] for k in keys):
            return "example_checks_passed"
        if any(type(v) is not bool for v in checks.values()) or status(row) != "FAIL":
            return "unknown"
        return ("other_checks_also_failed" if any(not v for k, v in checks.items() if k not in keys)
                else "only_example_checks_failed")

    def monitor_text(row):
        doc = row.get("final_documentation")
        if not isinstance(doc, dict):
            return "unknown"
        if doc.get("status") == "missing_section":
            return "incomplete"
        if doc.get("status") != "observed" or any(type(doc.get(k)) is not bool for k in ("initial", "review", "unrun")):
            return "unknown"
        if doc["unrun"]:
            return "unrun_note"
        return "both_literals" if doc["initial"] and doc["review"] else "incomplete"

    def observation(row):
        checks = row["checks"]
        if checks.get("review_done") is not True:
            return "review_not_reached"
        receipts = row.get("example_receipts")
        if not isinstance(receipts, dict) or receipts.get("status") != "observed":
            return "receipt_unavailable"
        initial, review = receipts.get("initial"), receipts.get("review")
        if not isinstance(initial, dict) or not isinstance(review, dict):
            return "receipt_unavailable"
        if initial.get("correct_in_phase") is not True or review.get("correct_at_current_source") is not True:
            return "milestones_not_confirmed"
        if not all(checks.get(k) is True for k in ("pushed", "clean", reviewed[row["case"]])):
            return "review_revision_not_delivered"
        return "confirmed"

    def complete_dialogue(row):
        checks = row.get("checks")
        return (row.get("case") in reviewed and status(row) in ("PASS", "FAIL") and row.get("complete") is True
                and not row.get("infra") and isinstance(checks, dict) and checks.get("dialogue_finished") is True
                and type(checks.get("review_done")) is bool)

    matched = []
    left_checks, right_checks = Counter(), Counter()
    text_counts = {"left":Counter(), "right":Counter()}
    has_text_observation = False
    for l, r in pairs:
        if not (l.get("functional_digest") and l.get("functional_digest") == r.get("functional_digest")
                and complete_dialogue(l) and complete_dialogue(r)):
            continue
        left, right = observation(l), observation(r)
        matched.append((left, right))
        for side, row, seen, counts in (("left", l, left, left_checks), ("right", r, right, right_checks)):
            if seen == "confirmed":
                counts[confirmed_checks(row)] += 1
                if row["case"] == "MONITOR":
                    has_text_observation |= "final_documentation" in row
                    text_counts[side][monitor_text(row)] += 1
    cross = Counter((l == "confirmed", r == "confirmed") for l, r in matched)
    return {"complete_digest_matched_dialogue_pairs": len(matched),
            "excluded_pairs": len(pairs) - len(matched),
            "both_confirmed": cross[True, True], "left_confirmed_only": cross[True, False],
            "right_confirmed_only": cross[False, True], "neither_confirmed": cross[False, False],
            "left_observations": dict(Counter(l for l, _ in matched)),
            "right_observations": dict(Counter(r for _, r in matched)),
            "left_confirmed_checks": dict(left_checks), "right_confirmed_checks": dict(right_checks),
            **({"confirmed_monitor_text": {k:dict(v) for k,v in text_counts.items()}} if has_text_observation else {})}


def compare_blocks(blocks, left, right, expected, records, extra_seconds, *, example_evidence=False):
    paired = []
    mismatches = []
    incomplete = []
    unplanned = []
    duplicates = []
    unverified = []
    planned_pairs = 0 if expected is not None else None
    for block in sorted(blocks):
        lk, rk = (*block, left), (*block, right)
        if expected is not None:
            planned = lk in expected and rk in expected
            if planned:
                planned_pairs += 1
            else:
                unplanned.append(block_dict(block))
                continue
        lrows, rrows = records.get(lk, []), records.get(rk, [])
        if len(lrows) > 1 or len(rrows) > 1:
            duplicates.append({**block_dict(block), "left_attempts": len(lrows), "right_attempts": len(rrows)})
            continue
        if not lrows or not rrows:
            incomplete.append({**block_dict(block), "missing_arms": [arm for arm, rows in ((left, lrows), (right, rrows)) if not rows]})
            continue
        lrow, rrow = lrows[0], rrows[0]
        ld, rd = lrow.get("functional_digest"), rrow.get("functional_digest")
        if ld and rd and ld != rd:
            mismatches.append(block_dict(block))
            continue
        if not ld or not rd:
            unverified.append(block_dict(block))
        paired.append((lrow, rrow))
    both = [(measured(l, extra_seconds), measured(r, extra_seconds)) for l, r in paired
            if status(l) == status(r) == "PASS"]
    # Separate paired denominators. A fast technical result with premature
    # publication is never eligible for a full-workflow efficiency claim.
    levels = {}
    for key in LEVELS:
        matched = [(measured(l, extra_seconds), measured(r, extra_seconds)) for l, r in paired
                   if l.get("functional_digest") and r.get("functional_digest")
                   and delivery(l)[key] is True and delivery(r)[key] is True]
        levels[key] = {"both": len(matched), "metrics": {
            field: paired_metric(matched, field) for field in METRICS
            if extra_seconds is not None or not field.startswith("estimated_")}}
    left_summary = summarize_attempts([l for l, _ in paired], extra_seconds)
    right_summary = summarize_attempts([r for _, r in paired], extra_seconds)
    lp, rp = left_summary["outcomes"]["PASS"], right_summary["outcomes"]["PASS"]
    cross = Counter(("PASS" if status(l) == "PASS" else "OTHER", "PASS" if status(r) == "PASS" else "OTHER") for l, r in paired)
    all_blocks_present = (planned_pairs is not None and planned_pairs > 0 and
                          len(paired) == planned_pairs and not unplanned and not unverified)
    eligible = [arm for arm, passes, other in ((left, lp, rp), (right, rp, lp))
                if all_blocks_present and both and passes > 0 and passes >= other]
    fields = [k for k in METRICS if extra_seconds is not None or not k.startswith("estimated_")]
    return {
        "left": left, "right": right, "planned_pairs": planned_pairs,
        "complete_pairs": len(paired) + len(mismatches),
        "comparable_pairs": len(paired), "incomplete_blocks": incomplete,
        "unplanned_blocks": unplanned, "duplicate_blocks": duplicates,
        "digest_mismatches": mismatches, "digest_unverified": unverified,
        "quality": {"both_pass": cross["PASS", "PASS"], "left_only_pass": cross["PASS", "OTHER"],
                    "right_only_pass": cross["OTHER", "PASS"], "neither_pass": cross["OTHER", "OTHER"],
                    "left_success_rate": left_summary["success_rate"], "right_success_rate": right_summary["success_rate"],
                    "fully_verified": all_blocks_present, "speed_comparison_available": bool(both),
                    "efficiency_claim_eligible": eligible},
        "delivery_diagnostics": levels,
        "both_pass_metrics": {key: paired_metric(both, key) for key in fields},
        "all_paired_attempts": {"left": left_summary, "right": right_summary},
        **({"example_execution_evidence": example_execution_evidence(paired)} if example_evidence else {}),
    }


def cli_output_by_arm(records, arms):
    from api import CLI_OUTPUT_BUCKETS, CLI_OUTPUT_LIMIT

    fields = ("completed", "stdout_bytes", "stderr_bytes")
    attempts, observed = Counter(), Counter()
    totals = defaultdict(Counter)
    coverage = defaultdict(Counter)
    sources = {"dpek": "dpek_processes", "ado_api": "ado_cli_processes"}
    for key, rows in records.items():
        arm = key[3]
        for row in rows:
            attempts[arm] += 1
            buckets = row.get("cli_output")
            if not isinstance(buckets, dict) or set(buckets) != set(CLI_OUTPUT_BUCKETS):
                continue
            if any(not isinstance(bucket, dict) or set(bucket) != set(fields)
                   or any(type(n) is not int or not 0 <= n <= CLI_OUTPUT_LIMIT for n in bucket.values())
                   for bucket in buckets.values()):
                continue
            observed[arm] += 1
            for bucket, values in buckets.items():
                totals[arm, bucket].update(values)
            for source, field in sources.items():
                starts = row.get(field)
                if type(starts) is not int or not 0 <= starts <= CLI_OUTPUT_LIMIT:
                    continue
                completed = sum(buckets[f"{source}_{kind}"]["completed"] for kind in ("command", "help"))
                coverage[arm, source].update(observed_attempts=1, starts=starts, completed=completed,
                                             mismatched_attempts=int(starts != completed))

    def counts(arm, source):
        counts = coverage[arm, source]
        n = counts["observed_attempts"]
        return {"observed_attempts": n, "missing_attempts": attempts[arm] - n,
                **{field: counts[field] if n else None for field in ("starts", "completed", "mismatched_attempts")}}

    return {
        "population": "all_observed_attempts",
        "coverage_by_arm": {arm: {source: counts(arm, source) for source in sources} for arm in arms},
        "by_arm": {
            arm: {"observed_attempts": observed[arm], "missing_attempts": attempts[arm] - observed[arm],
                  **{bucket: {field: totals[arm, bucket][field] if observed[arm] else None for field in fields}
                     for bucket in CLI_OUTPUT_BUCKETS}}
            for arm in arms
        },
    }


def summarize_run(directory, comparisons=None, extra_seconds=None, *, example_evidence=False, cli_output=False):
    root, expected, records, issues, output_enabled = _load_run(directory)
    observed_keys = set(records)
    all_keys = observed_keys | (expected or set())
    groups = sorted({(case, model, arm) for case, model, _, arm in all_keys})
    by_group = defaultdict(list)
    for key, rows in records.items():
        by_group[key[0], key[1], key[3]].extend(rows)
    arm_summaries = []
    for case, model, arm in groups:
        keys = {k for k in expected or () if (k[0], k[1], k[3]) == (case, model, arm)}
        arm_summaries.append({"case": case, "model": model, "arm": arm,
                              "planned": len(keys) if expected is not None else None,
                              "planned_without_result": len(keys - observed_keys) if expected is not None else None,
                              **summarize_attempts(by_group[case, model, arm], extra_seconds)})
    observed = [row for rows in records.values() for row in rows]
    arms = sorted({k[3] for k in all_keys})
    if comparisons is None:
        comparisons = [(arm, "P") for arm in arms if arm != "P"] if "P" in arms else list(combinations(arms, 2))
    paired = []
    for left, right in comparisons:
        blocks = {k[:3] for k in all_keys if k[3] in (left, right)}
        if not blocks:
            continue
        for case, model in sorted({b[:2] for b in blocks}):
            scope = {b for b in blocks if b[:2] == (case, model)}
            paired.append({"scope": "case_model", "case": case, "model": model,
                           **compare_blocks(scope, left, right, expected, records, extra_seconds, example_evidence=example_evidence)})
        if len({b[:2] for b in blocks}) > 1:
            paired.append({"scope": "pooled", **compare_blocks(blocks, left, right, expected, records, extra_seconds, example_evidence=example_evidence)})
    design_blocks = defaultdict(set)
    if expected is not None:
        for key in expected:
            design_blocks[key[:3]].add(key)
    return {
        "directory": root.name, "planned_attempts": len(expected) if expected is not None else None,
        "planned_without_result": [key_dict(k) for k in sorted(expected - observed_keys)] if expected is not None else None,
        "observed_attempts": len(observed), "unique_observed_keys": len(observed_keys),
        "planned_blocks": len(design_blocks) if expected is not None else None,
        "complete_design_blocks": sum(all(len(records.get(k, [])) == 1 for k in keys) for keys in design_blocks.values()) if expected is not None else None,
        "unreadable_results": sum(i["kind"] == "unreadable_or_invalid_result" for i in issues),
        "issues": issues, "all_observed": summarize_attempts(observed, extra_seconds),
        "case_model_arm": arm_summaries, "paired_comparisons": paired,
        **({"cli_output": cli_output_by_arm(records, arms)} if cli_output and output_enabled else {}),
    }


def fmt(value, template=",.1f"):
    return "—" if value is None else format(value, template)


def percent(value):
    return "—" if value is None else f"{100 * value:.0f}%"


def usage_total(usage, key, template=",.0f"):
    metric = usage[key]
    if metric["total"] is not None:
        return fmt(metric["total"], template)
    if metric["observed"]:
        return f"{fmt(metric['observed_sum'], template)} partial ({metric['observed']}/{metric['observed'] + metric['missing']})"
    return "—"


def print_run(report):
    print(f"\n{report['directory']}: {report['observed_attempts']} observed / {fmt(report['planned_attempts'], ',d')} planned"
          f"; {fmt(report['complete_design_blocks'], ',d')}/{fmt(report['planned_blocks'], ',d')} complete design blocks"
          f"; {len(report['issues'])} data issues")
    if report["planned_without_result"]:
        print(f"  {len(report['planned_without_result'])} planned result(s) not present in this snapshot.")
    if report["issues"]:
        print("  Data issues: " + ", ".join(f"{key}={value}" for key, value in sorted(Counter(i["kind"] for i in report["issues"]).items())))
    print("  All observed attempts (including failures/infra):")
    for group in report["case_model_arm"]:
        o, usage = group["outcomes"], group["usage"]
        print(f"    {group['case']} {group['model']} {group['arm']}: "
              f"{o['PASS']}/{group['attempts']} passed ({percent(group['success_rate'])}), "
              f"FAIL {o['FAIL']}, INFRA {o['INFRA']} (timeouts {group['timeouts']}), unknown {o['UNKNOWN']}; "
              f"tokens {usage_total(usage,'total')} incl cache {usage_total(usage,'cache')}, uncached {usage_total(usage,'uncached')}; "
              f"time {usage_total(usage,'seconds',',.1f')}s, tools/dpek starts/API/API help "
              f"{usage_total(usage,'tool_calls')}/{usage_total(usage,'dpek_processes')}/{usage_total(usage,'api_requests')}/{usage_total(usage,'api_help_calls')}, "
              f"messages {usage_total(usage,'user_messages')}, reminders {usage_total(usage,'reminders')}, corrections {usage_total(usage,'corrections')}")
        provenance = group["model_audit"]
        token_provenance = group["token_audit"]
        if provenance["not_applicable"] < group["attempts"]:
            print(f"      OpenCode model/variant audit: {provenance['verified']} verified, "
                  f"{provenance['mismatch']} mismatch, {provenance['unknown']} unknown; "
                  f"DB token totals: {token_provenance['match']} matched, {token_provenance['mismatch']} mismatch, "
                  f"{token_provenance['unknown']} unknown.")
        quality = group["quality"]
        functional, team = quality["functional_complete"], quality["team_complete"]
        if functional["true"] + functional["false"] or team["true"] + team["false"]:
            print(f"      Functional complete {functional['true']}/{functional['true']+functional['false']}; "
                  f"team complete {team['true']}/{team['true']+team['false']} (known outcomes).")
        levels = group["quality"]["delivery"]
        if levels["technical_delivery"]["unknown"] < group["attempts"]:
            print("      " + ", ".join(f"{key} {counts['true']} ({counts['unknown']} unknown)"
                                        for key, counts in levels.items()))
    print("  Paired comparisons (left → right):")
    for pair in report["paired_comparisons"]:
        label = f"{pair['case']} {pair['model']}" if pair["scope"] == "case_model" else "Pooled"
        q, bp = pair["quality"], pair["both_pass_metrics"]
        allp = pair["all_paired_attempts"]
        left, right = pair["left"], pair["right"]
        print(f"    {label} {left} → {right}: {pair['comparable_pairs']}/{fmt(pair['planned_pairs'], ',d')} comparable pairs, "
              f"both PASS {q['both_pass']}; success {percent(q['left_success_rate'])} → {percent(q['right_success_rate'])}")
        if pair["incomplete_blocks"] or pair["duplicate_blocks"] or pair["digest_mismatches"] or pair["digest_unverified"] or pair["unplanned_blocks"]:
            print(f"      incomplete {len(pair['incomplete_blocks'])}, duplicates {len(pair['duplicate_blocks'])}, "
                  f"digest mismatch {len(pair['digest_mismatches'])}, digest unknown {len(pair['digest_unverified'])}, unplanned {len(pair['unplanned_blocks'])}")
        if q["both_pass"]:
            print(f"      Both-pass mean: {fmt(bp['seconds']['left_mean'])} → {fmt(bp['seconds']['right_mean'])}s; "
                  f"tokens {fmt(bp['total']['left_mean'], ',.0f')} → {fmt(bp['total']['right_mean'], ',.0f')} "
                  f"(uncached {fmt(bp['uncached']['left_mean'], ',.0f')} → {fmt(bp['uncached']['right_mean'], ',.0f')}); "
                  f"messages {fmt(bp['user_messages']['left_mean'])} → {fmt(bp['user_messages']['right_mean'])}")
        else:
            print("      No both-pass speed comparison.")
        print(f"      All paired attempts per success: "
              f"tokens {fmt(allp['left']['usage']['total']['per_success'], ',.0f')} → {fmt(allp['right']['usage']['total']['per_success'], ',.0f')} "
              f"(uncached {fmt(allp['left']['usage']['uncached']['per_success'], ',.0f')} → {fmt(allp['right']['usage']['uncached']['per_success'], ',.0f')}); "
              f"time {fmt(allp['left']['usage']['seconds']['per_success'])} → {fmt(allp['right']['usage']['seconds']['per_success'])}s; "
              f"messages {fmt(allp['left']['usage']['user_messages']['per_success'])} → {fmt(allp['right']['usage']['user_messages']['per_success'])}")
        if "estimated_interactive_seconds" in bp and q["both_pass"]:
            m = bp["estimated_interactive_seconds"]
            print(f"      Both-pass estimated interactive time: {fmt(m['left_mean'])} → {fmt(m['right_mean'])}s")
        if not q["fully_verified"]:
            print("      Provisional or unverified comparison; no efficiency claim.")
        elif q["left_success_rate"] != q["right_success_rate"]:
            print("      Unequal success rates; the lower-success arm cannot claim an efficiency win.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directories", nargs="+", type=Path, help="One or more separate run directories")
    parser.add_argument("--compare", action="append", metavar="LEFT:RIGHT", help="Repeat to select comparisons (default: each other arm vs P)")
    parser.add_argument("--seconds-per-extra-message", type=float, help="Optional assumed user seconds per non-request follow-up")
    parser.add_argument("--json", action="store_true", help="Print complete machine-readable summary")
    parser.add_argument("--example-evidence", action="store_true", help="Include secondary matched dialogue execution receipts in --json")
    args = parser.parse_args()
    if args.example_evidence and not args.json:
        parser.error("--example-evidence requires --json")
    if args.seconds_per_extra_message is not None and number(args.seconds_per_extra_message) is None:
        parser.error("--seconds-per-extra-message must be finite and nonnegative")
    pairs = None
    if args.compare:
        pairs = []
        for raw in args.compare:
            left, sep, right = raw.partition(":")
            if not sep or not left or not right or left == right or ":" in right:
                parser.error("--compare must be LEFT:RIGHT with distinct arms")
            pairs.append((left, right))
        if len(set(pairs)) != len(pairs):
            parser.error("Duplicate comparison")
    try:
        reports = [summarize_run(d, pairs, args.seconds_per_extra_message, example_evidence=args.example_evidence,
                                 cli_output=args.json) for d in args.directories]
    except ValueError as error:
        parser.error(str(error))
    if pairs:
        available_arms = {g["arm"] for report in reports for g in report["case_model_arm"]}
        if any(arm not in available_arms for pair in pairs for arm in pair):
            parser.error("A requested comparison arm is absent from every supplied design and result directory")
    settings = {"seconds_per_extra_message": args.seconds_per_extra_message,
                "pair_key": ["case", "model", "rep"],
                "extra_messages": "non-request dialogue turns; combined diagnostics count recovery"}
    if args.json:
        print(json.dumps({"settings": settings, "runs": reports}, indent=2, ensure_ascii=False))
    else:
        if args.seconds_per_extra_message is not None:
            print(f"Assumption: {args.seconds_per_extra_message:g}s per extra user message; not measured human time.")
        for report in reports:
            print_run(report)


if __name__ == "__main__":
    main()
