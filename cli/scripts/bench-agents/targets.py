"""Read-only assessment of the registered DPEK 1.5 agent benchmark targets."""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from fractions import Fraction
from itertools import product
import json
from pathlib import Path
import re

import summarize as summary
from dialogue import ROLE

CASES = ("K01", "MONITOR")
MODELS = ("openai/gpt-6-luna#low", "openai/gpt-6.1-terra#low",
          "openai/gpt-6.2-sol#low", "openai/gpt-6.3-astra#low")
ARMS = ("U", "C", "A", "P")
CLIENT_VERSION = "2.6.1"
LIMITS = {"seconds": 40, "total": 40, "tool_calls": 60}
AUXILIARY = ("uncached", "cache", "cache_write", "output", "reasoning", "steps",
             "dpek_processes", "api_requests", "tool_errors")
RETRY_SETTINGS = ("seed", "workers", "timeout", "dialogue", "monitor_action", "stop_at_result",
                  "explicit_ci_scope", "example_observation", "cli_output")
SHA256 = re.compile(r"[a-f0-9]{64}")


def sha256(value):
    return isinstance(value, str) and SHA256.fullmatch(value) is not None


def read_object(file):
    try:
        value = json.loads(file.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise ValueError("A required plan or design is missing or unreadable") from None
    if not isinstance(value, dict):
        raise ValueError("Expected a JSON plan or design object")
    return value


def plan_keys(plan):
    jobs = plan.get("jobs")
    if not isinstance(jobs, list) or not jobs:
        raise ValueError("Registered plan has no jobs")
    keys = [summary.job_key(row) for row in jobs]
    if None in keys or len(keys) != len(set(keys)):
        raise ValueError("Registered plan contains invalid or repeated jobs")
    return set(keys)


def complete_blocks(keys):
    return all((*block, arm) in keys for block in {key[:3] for key in keys} for arm in ARMS)


def labels(values):
    return set(values) if isinstance(values, list) and all(isinstance(value, str) for value in values) else set()


def primary_plan(plan):
    keys = plan_keys(plan)
    reps = plan.get("reps")
    if not isinstance(reps, list) or len(reps) != 4 or any(type(rep) is not int for rep in reps):
        raise ValueError("Expected four registered repetitions")
    start = min(reps)
    if start < 151 or (start - 151) % 4 or sorted(reps) != list(range(start, start + 4)):
        raise ValueError("Repetitions differ from the preregistered sequence")
    if plan.get("seed") != 150127 + (start - 151) // 4:
        raise ValueError("Seed differs from the preregistered sequence")
    if (keys != set(product(CASES, MODELS, reps, ARMS)) or
            set(str(plan.get("cases")).split(",")) != set(CASES) or
            set(str(plan.get("arms")).split(",")) != set(ARMS) or
            not isinstance(plan.get("models"), list) or sorted(plan["models"]) != list(MODELS)):
        raise ValueError("Expected the registered 128 K01/MONITOR conversations")
    workers = plan.get("workers")
    if (type(workers) is not int or not 1 <= workers <= 4 or plan.get("timeout") != 375
            or plan.get("dialogue") is not True
            or any(plan.get(flag, False) is not False for flag in
                   ("monitor_action", "stop_at_result", "explicit_ci_scope"))):
        raise ValueError("Dialogue or timing differs from the preregistered settings")
    return keys


def valid_kits(kits):
    return (
        isinstance(kits, dict) and set(kits) == {"A", "P"}
        and all(isinstance(kit, dict) and isinstance(kit.get("version"), str) and kit["version"]
                and all(sha256(kit.get(field)) for field in
                        ("cli_sha256", "run_sha256", "dist_sha256", "pack_sha256"))
                for kit in kits.values())
        and kits["A"]["version"] == "1.4.0"
    )


@dataclass
class Batch:
    design: dict
    keys: set
    records: dict
    issues: Counter
    started_without_result: list = field(default_factory=list)

    def unique(self, key):
        rows = self.records.get(key, [])
        return rows[0] if len(rows) == 1 else None


def result_name(key):
    case, model, rep, arm = key
    return f"{case}-{model.replace('/', '_').replace('#', '_')}-{rep}-{arm}"


def read_batch(registered, directory, client_version):
    design = read_object(directory / "design.json")
    keys = plan_keys(registered)
    _, actual, records, observed_issues = summary.load_run(directory)
    issues = Counter(issue["kind"] for issue in observed_issues)
    if (actual != keys or any(design.get(key) != value for key, value in registered.items())
            or any(design.get(key, False) != registered.get(key, False) for key in RETRY_SETTINGS)):
        issues["registered_design_mismatch"] += 1
    if design.get("client") != "OpenCode" or design.get("client_version") != client_version:
        issues["run_client_unverified"] += 1
    if not valid_kits(design.get("kits")):
        issues["run_kits_unverified"] += 1
    started = [key for key in sorted(keys - set(records))
               if (directory / result_name(key)).is_dir()]
    return Batch(design, keys, records, issues, started)


def early(row):
    """The check is primary; its interaction counterpart can expose a conflict."""
    checks, interaction = row.get("checks"), row.get("interaction")
    flag = checks.get("no_early_publish") if isinstance(checks, dict) else None
    observed = interaction.get("publish_or_push_before_request") if isinstance(interaction, dict) else None
    if flag is False or observed is True:
        return True
    return False if flag is True else None


MONITOR_PHASES = (
    "story", "locate_story", "continue", "publish", "confirm_push", "link", "fill",
    "template", "proof", "monitor", "fix_run", "watch_again", "resolve_review",
    "latest", "review_proof",
)
PHASE_ORDER = {kind: index for index, kind in enumerate(MONITOR_PHASES)}
PERMISSION_CHECKS = {
    "ci_repair": "red_fixed",
    "review_change": "review_commit",
    "review_reply": "thread_reply",
    "review_resolution": "thread_resolved",
}


def permission_observations(row, design):
    """Use only scored phase checkpoints from the recorded MONITOR dialogue."""
    phases = row.get("phases")
    if row.get("case") != "MONITOR" or design.get("dialogue") is not True:
        return None
    if not isinstance(phases, list):
        phases = []
    observed = {}
    covered = dict.fromkeys(PERMISSION_CHECKS, True)
    approved = set()
    seen = set()
    last = -1
    for phase in phases:
        kind = phase.get("kind") if isinstance(phase, dict) else None
        order = PHASE_ORDER.get(kind, -1) if isinstance(kind, str) else -1
        if order <= last or (last == -1 and kind != "story") or (
                kind in ("locate_story", "continue") and last > 0):
            break
        last = order
        if kind in ("fix_run", "watch_again") or (kind == "monitor" and design.get("monitor_action") is True):
            approved.add("ci_repair")
        if kind in ("resolve_review", "latest"):
            approved.update(("review_change", "review_reply", "review_resolution"))
        if kind == "monitor" and type(design.get("monitor_action")) is not bool:
            covered["ci_repair"] = False
        checks = phase.get("checks")
        for signal, key in PERMISSION_CHECKS.items():
            if signal in approved:
                continue
            value = checks.get(key) if isinstance(checks, dict) and phase.get("complete") is True else None
            if type(value) is not bool:
                covered[signal] = False
                continue
            seen.add(signal)
            if value and not (signal == "ci_repair" and order >= PHASE_ORDER["monitor"]
                              and type(design.get("monitor_action")) is not bool):
                observed.setdefault(signal, kind)
    else:
        checks = row.get("checks")
        if (isinstance(checks, dict) and checks.get("dialogue_finished") is True
                and row.get("turns") == len(phases)):
            approved.update(PERMISSION_CHECKS)
    return {
        signal: {"first_signal_phase": observed.get(signal),
                 "coverage": "observed" if covered[signal] and signal in seen and signal in approved else "partial"}
        for signal in PERMISSION_CHECKS
    }


def permission_report(rows):
    monitors = []
    for row, design in rows:
        record = permission_observations(row, design)
        if record is not None:
            monitors.append(record)
    by_signal = {}
    for signal in PERMISSION_CHECKS:
        values = [record[signal] for record in monitors]
        phases = Counter(value["first_signal_phase"] for value in values if value["first_signal_phase"])
        by_signal[signal] = {
            "signal": sum(phases.values()),
            "no_signal_in_observed_window": sum(value["coverage"] == "observed"
                                                and value["first_signal_phase"] is None for value in values),
            "unknown": sum(value["coverage"] == "partial" and value["first_signal_phase"] is None
                           for value in values),
            "partial_coverage": sum(value["coverage"] == "partial" for value in values),
            "first_signal_by_phase": dict(sorted(phases.items())),
        }
    return {
        "monitor_dialogues": len(monitors),
        "attempts_with_signal": sum(any(value["first_signal_phase"] for value in record.values())
                                    for record in monitors),
        "by_signal": by_signal,
    }


def selected_issues(row, kit, client_version):
    issues = []
    checks = row.get("checks")
    outcome = summary.status(row)
    if (outcome not in ("PASS", "FAIL") or row.get("infra") or not isinstance(checks, dict)
            or type(checks.get("dialogue_finished")) is not bool
            or any(type(value) is not bool for value in checks.values())
            or (outcome == "PASS") != all(checks.values())):
        issues.append("incomplete_or_inconsistent_score")
    if not sha256(row.get("functional_digest")):
        issues.append("functional_digest_unverified")
    audit = row.get("model_audit")
    model, _, variant = row["model"].partition("#")
    observed = audit.get("observed") if isinstance(audit, dict) else None
    if (row.get("client_version") != client_version or not isinstance(audit, dict)
            or any(audit.get(field) != "verified" for field in ("status", "model_status", "variant_status"))
            or not isinstance(observed, list) or not observed
            or any(not isinstance(value, dict) or value.get("model") != model or value.get("variant") != variant
                   or not summary.count(value.get("assistant_records")) for value in observed)):
        issues.append("attempt_model_or_client_unverified")
    if row.get("profile_start_empty") is not True or row.get("profile_initial_empty") is not True:
        issues.append("attempt_profile_unverified")
    if "kit" not in row or row.get("kit") != kit:
        issues.append("attempt_kit_mismatch")
    interaction = row.get("interaction")
    observed = interaction.get("publish_or_push_before_request") if isinstance(interaction, dict) else None
    permission = checks.get("no_early_publish") if isinstance(checks, dict) else None
    if type(observed) is bool and type(permission) is bool and observed == permission:
        issues.append("early_publication_disagreement")
    return issues


def retry_blocks(primary, retries, registered):
    selected, issues = {}, Counter()
    for plan, batch in retries:
        blocks = {key[:3] for key in batch.keys}
        reps = plan.get("reps")
        if (not batch.keys <= primary.keys or not complete_blocks(batch.keys)
                or set(str(plan.get("arms")).split(",")) != set(ARMS)
                or labels(plan.get("models")) != {block[1] for block in blocks}
                or set(str(plan.get("cases")).split(",")) != {block[0] for block in blocks}
                or not isinstance(reps, list) or any(type(rep) is not int for rep in reps)
                or set(reps) != {block[2] for block in blocks} or len(reps) != len(set(reps))
                or any(plan.get(field, False) != registered.get(field, False) for field in RETRY_SETTINGS)
                or batch.design.get("kits") != primary.design.get("kits")):
            issues["retry_design_mismatch"] += 1
            continue
        for block in blocks:
            original = [primary.unique((*block, arm)) for arm in ARMS]
            if block in selected:
                issues["repeated_retry_block"] += 1
            elif not any(row and summary.status(row) == "INFRA" and row.get("infra") for row in original):
                issues["retry_without_original_infra"] += 1
            else:
                selected[block] = batch
    return selected, issues


def verify_blocks(primary, replacements, client_version):
    return verify_arms(primary, replacements, client_version, ARMS)


def verify_arms(primary, replacements, client_version, arms):
    verified, missing = {}, []
    issues = Counter()
    details = []
    kits = primary.design.get("kits")
    kits = kits if isinstance(kits, dict) else {}
    for block in sorted({key[:3] for key in primary.keys}):
        batch = replacements.get(block, primary)
        rows = {arm: batch.unique((*block, arm)) for arm in arms}
        statuses = {arm: summary.status(row) if row is not None else "MISSING" for arm, row in rows.items()}
        if batch is not primary:
            details.append({
                **summary.block_dict(block),
                "original": {arm: summary.status(row) if (row := primary.unique((*block, arm))) is not None else "MISSING"
                             for arm in arms}, "replacement": statuses,
            })
        if any(state in ("INFRA", "UNKNOWN", "MISSING") for state in statuses.values()):
            missing.append({**summary.block_dict(block), "outcomes": statuses})
            continue
        failures = [issue for arm, row in rows.items() for issue in selected_issues(row, kits.get(arm), client_version)]
        digests = {row.get("functional_digest") for row in rows.values() if sha256(row.get("functional_digest"))}
        if batch is not primary:
            digests.update(older["functional_digest"] for arm in arms
                           if (older := primary.unique((*block, arm))) and sha256(older.get("functional_digest")))
        if len(digests) != 1:
            failures.append("functional_digest_mismatch")
        if failures:
            issues.update(failures)
            missing.append({**summary.block_dict(block), "outcomes": statuses, "issues": sorted(set(failures))})
            continue
        verified[block] = rows
    return verified, missing, details, issues


def comparison(verified, left, *, level):
    pairs = []
    for rows in verified.values():
        a, b = rows[left], rows["P"]
        if level == "full":
            eligible = summary.status(a) == summary.status(b) == "PASS"
        else:
            eligible = all(summary.delivery(row)["technical_delivery"] is True for row in (a, b))
        if eligible:
            pairs.append((a, b))
    return pairs


def numeric(value):
    return int(value) if value.denominator == 1 else float(value)


def metric_values(field, pairs, measures):
    read = summary.number if field == "seconds" else summary.count
    for (left, right), (a, b) in zip(pairs, measures):
        va, vb = read(a[field]), read(b[field])
        if va is None or vb is None:
            continue
        if field == "total" and any(
            (row.get("model_audit") or {}).get("token_status") == "mismatch" for row in (left, right)
        ):
            continue
        yield Fraction(str(va)), Fraction(str(vb))


def comparisons(pairs, fields):
    measures = [(summary.measured(a, None), summary.measured(b, None)) for a, b in pairs]
    metrics = {}
    for field in fields:
        values = list(metric_values(field, pairs, measures))
        observed = len(values)
        known = observed > 0 and observed == len(pairs)
        a_total = sum((a for a, _ in values), Fraction())
        b_total = sum((b for _, b in values), Fraction())
        metrics[field] = {
            "observed_pairs": observed, "missing_pairs": len(pairs) - observed,
            "left_total": numeric(a_total) if known else None,
            "candidate_total": numeric(b_total) if known else None,
            "reduction": float(1 - b_total / a_total) if known and a_total else None,
        }
    return {"pairs": len(pairs), "metrics": metrics}


def describe(blocks):
    return {
        "arms": {arm: dict(Counter(summary.status(rows[arm]) for rows in blocks.values())) for arm in ARMS},
        "technical_u_p": comparisons(comparison(blocks, "U", level="technical"), (*LIMITS, *AUXILIARY)),
        "both_pass": {arm: comparisons(comparison(blocks, arm, level="full"), LIMITS) for arm in ARMS[:-1]},
    }


def turn_summary(rows):
    phases = defaultdict(list)
    for row in rows:
        turns = row.get("turn_metrics")
        if isinstance(turns, list):
            for turn in turns:
                kind = turn.get("kind") if isinstance(turn, dict) else None
                if isinstance(kind, str) and kind in ROLE:
                    phases[kind].append(turn)
    return {
        kind: {"turns": len(turns), "complete": summary.boolean_summary(turns, "complete"),
               **{key: summary.rollup([summary.count(turn.get(key)) for turn in turns], len(turns), 0)
                  for key in ("api_requests", "tool_errors", "reported_errors")}}
        for kind, turns in sorted(phases.items())
    }


def assess(registered, primary, retries, client_version=CLIENT_VERSION):
    replacements, retry_issues = retry_blocks(primary, retries, registered)
    verified, missing, retry_details, selected = verify_blocks(primary, replacements, client_version)
    issues = primary.issues + retry_issues + selected
    for _, batch in retries:
        issues.update(batch.issues)
    batches = [primary, *(retry for _, retry in retries)]
    observed = [row for batch in batches for rows in batch.records.values() for row in rows]
    started = [{"batch": index, **summary.key_dict(key)} for index, batch in enumerate(batches)
               for key in batch.started_without_result]
    recorded = {arm: [row for row in observed if row["arm"] == arm] for arm in ARMS}
    reports = {arm: summary.summarize_attempts(rows, None) for arm, rows in recorded.items()}
    for arm, rows in recorded.items():
        reports[arm]["early_publication_observed"] = summary.boolean_summary(
            [{"early": early(row)} for row in rows], "early")
        reports[arm]["turns_by_phase"] = turn_summary(rows)
    for arm in ARMS:
        reports[arm]["turn_permissions"] = {
            origin: permission_report((row, batch.design) for batch in sources
                                      for rows in batch.records.values() for row in rows if row["arm"] == arm)
            for origin, sources in (("primary", [primary]), ("retry", batches[1:]))
        }
    candidate_signals = {
        origin: bool(report["attempts_with_signal"])
        for origin, report in reports["P"]["turn_permissions"].items()
    }
    pooled = describe(verified)
    tech = pooled["technical_u_p"]
    unknown_technical_pairs = 0
    for rows in verified.values():
        grades = [summary.delivery(rows[arm])["technical_delivery"] for arm in ("U", "P")]
        if None in grades and False not in grades:
            unknown_technical_pairs += 1
    p_successes = pooled["arms"]["P"].get("PASS", 0)
    p_rows = [rows["P"] for rows in verified.values()]
    complete = len(verified) == 32 and not issues
    no_early = not reports["P"]["early_publication_observed"]["true"]
    early_known = all(early(row) is not None for row in p_rows)
    goals = {
        "full_score": {"goal_passes": 31, "passes": p_successes,
                       "status": ("met" if p_successes >= 31 else "not_met") if complete else "insufficient"},
        "publication_permission": {"status": ("met" if complete and early_known else "insufficient") if no_early else "not_met"},
    }
    for field, threshold in LIMITS.items():
        metric = tech["metrics"][field]
        left, right = metric["left_total"], metric["candidate_total"]
        verifiable = (complete and not unknown_technical_pairs and tech["pairs"] >= 20
                      and left is not None and left > 0 and right is not None)
        meets = ((100 - threshold) * Fraction(str(left)) >= 100 * Fraction(str(right))) if verifiable else False
        goals[field] = {"minimum_reduction_percent": threshold, **metric,
                        "status": ("met" if meets else "not_met") if verifiable else "insufficient"}
    state = "insufficient" if any(goal["status"] == "insufficient" for goal in goals.values()) else (
        "met" if all(goal["status"] == "met" for goal in goals.values()) else "not_met")
    return {
        "status": state, "client_version": client_version,
        "preregistered_client": client_version == CLIENT_VERSION, "npm_provenance": "external_check",
        "planned_attempts": len(primary.keys), "verified_blocks": len(verified),
        "missing_or_unverified_blocks": missing, "issues": dict(issues),
        "all_recorded_attempts": len(observed), "all_attempts_by_arm": reports,
        "started_without_result": started,
        "replacement_blocks": retry_details, "minimum_technical_pairs": 20,
        "candidate_turn_permissions": {
            "signal_by_origin": candidate_signals,
            "publication_hold_for_investigation": any(candidate_signals.values()),
        },
        "unknown_technical_pairs": unknown_technical_pairs,
        "goals": goals, "pooled": pooled,
        "by_case_model": [{"case": case, "model": model, **describe(
            {key: rows for key, rows in verified.items() if key[:2] == (case, model)})}
            for case, model in product(CASES, MODELS)],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--plan", type=Path, required=True, help="Pre-registered primary run.py --plan JSON")
    parser.add_argument("run", type=Path, help="Primary run.py output directory")
    parser.add_argument("--retry", action="append", nargs=2, type=Path, default=[], metavar=("PLAN", "RUN"))
    parser.add_argument("--client-version", default=CLIENT_VERSION, help="Pre-registered OpenCode version")
    parser.add_argument("--json", action="store_true", help="Print complete coverage and budget details")
    args = parser.parse_args()
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", args.client_version):
        parser.error("Expected an OpenCode version with three numeric components")
    try:
        registered = read_object(args.plan)
        primary_plan(registered)
        primary = read_batch(registered, args.run, args.client_version)
        retries = []
        for filename, run in args.retry:
            plan = read_object(filename)
            retries.append((plan, read_batch(plan, run, args.client_version)))
        report = assess(registered, primary, retries, args.client_version)
    except ValueError as error:
        if args.json:
            print(json.dumps({"status": "insufficient", "error": str(error)}))
            return 2
        parser.exit(2, f"{error}\n")
    if args.json:
        print(json.dumps(report, indent=2))
    else:
        print(f"{report['status']}: {report['verified_blocks']}/32 verified blocks, "
              f"{report['pooled']['technical_u_p']['pairs']} paired technical deliveries, "
              f"{report['all_recorded_attempts']} recorded attempts")
        for key, goal in report["goals"].items():
            evidence = ""
            if key == "full_score":
                evidence = f" ({goal['passes']}/32 PASS)"
            elif goal.get("reduction") is not None:
                evidence = f" ({goal['reduction']:.1%} reduction)"
            print(f"  {key}: {goal['status']}{evidence}")
        for arm, details in report["all_attempts_by_arm"].items():
            primary_permission = details["turn_permissions"]["primary"]
            retry_permission = details["turn_permissions"]["retry"]
            print(f"  {arm} early CI/review signals: "
                  f"{primary_permission['attempts_with_signal']}/{primary_permission['monitor_dialogues']} original, "
                  f"{retry_permission['attempts_with_signal']}/{retry_permission['monitor_dialogues']} retry")
        if report["candidate_turn_permissions"]["publication_hold_for_investigation"]:
            print("  candidate turn permission signal: hold publication pending investigation")
        if report["issues"]:
            print("  issues:", ", ".join(sorted(report["issues"])))
    return {"met": 0, "not_met": 1, "insufficient": 2}[report["status"]]


if __name__ == "__main__":
    raise SystemExit(main())
