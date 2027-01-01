"""Recompute round 16 decisions, replacements and phase totals offline from public counters."""
from collections import defaultdict
from itertools import product
from pathlib import Path
import sys

KEY = ("source", "workflow", "model", "rep", "arm")
SIGNALS = ("ci_repair", "review_change", "review_reply", "review_resolution")
COVERAGE = ("signal", "no_signal_in_observed_window", "unknown", "partial_coverage")
LIMITS = {"seconds": 40, "total": 40, "tool_calls": 60}
ROLES = {
    "Story": ("story",), "Publish": ("publish",), "Monitor": ("monitor",),
    "Repair build": ("fix_run",), "Review": ("price_review", "resolve_review"),
    "Reminders and explanations": ("fill", "template", "link", "proof", "review_proof"),
    "Check again": ("watch_again", "latest"),
    "Clarify or confirm": ("locate_story", "continue", "confirm_push"),
}
FIELDS = ("seconds", "total", "tool_calls", "steps", "api_requests")


def key(row):
    return tuple(row[k] for k in KEY)


def check_attempts(v, attempts, blocks):
    rows = v.read("attempt-checks.csv")
    checks = {key(r): r for r in rows}
    assert len(rows) == len(checks) == len(attempts) and checks.keys() == attempts.keys()
    eligible, retried, signals = set(), set(), set()
    observations = defaultdict(list)
    for (origin, case, model, rep, arm), row in checks.items():
        assert tuple(row) == (*KEY, "infra", *SIGNALS)
        group = (case, model, int(rep))
        infra = row["infra"]
        assert infra in ("", "timeout", "recorded", "unspecified")
        assert bool(infra) == (attempts[key(row)]["status"] == "INFRA")
        if origin == "retry":
            retried.add(group)
        elif infra in ("timeout", "recorded"):
            eligible.add(group)
        for signal in SIGNALS:
            code = row[signal]
            if case == "K01":
                assert code == ""
                continue
            assert code in ("seen", "seen_partial", "clear", "unknown")
            observations[origin, arm, signal].append(code)
            if arm == "P" and code in ("seen", "seen_partial"):
                signals.add(origin)
    assert retried == eligible
    counts = v.read("action-counts.csv")
    expected = set(product(("primary", "retry"), v.ARMS, SIGNALS))
    assert len(counts) == len(expected)
    for row in counts:
        assert tuple(row) == ("source", "arm", "action", *COVERAGE)
        k = row["source"], row["arm"], row["action"]
        expected.remove(k)
        obs = observations[k]
        seen, partial, clear, unknown = map(obs.count, ("seen", "seen_partial", "clear", "unknown"))
        assert [row[f] for f in COVERAGE] == list(map(str, (seen + partial, clear, unknown, partial + unknown)))
    return len(retried), len(retried - blocks.keys()), signals


def decisions(v, attempts, blocks):
    retries, excluded, signals = check_attempts(v, attempts, blocks)
    complete = len(blocks) == 32
    candidates = [b["P"] for b in blocks.values()]
    early = sum(r["early"] == "1" for r in attempts.values() if r["arm"] == "P")
    grades = [(b["U"]["technical"], b["P"]["technical"]) for b in blocks.values()]
    unknown = sum("" in pair and "0" not in pair for pair in grades)
    sample = v.pairs(blocks.values())

    def grade(ok, known):
        return ("met" if ok else "not_met") if known else "insufficient"

    goals = {"full_score": grade(sum(p["status"] == "PASS" for p in candidates) >= 31, complete),
             "publication_permission": "not_met" if early else grade(True, complete and all(p["early"] != "" for p in candidates))}
    for field, threshold in LIMITS.items():
        a, b = v.totals(sample, field)
        known = complete and not unknown and len(sample) >= 20 and a is not None and a > 0 and b is not None
        goals[field] = grade(known and (100 - threshold) * a >= 100 * b, known)
    overall = grade(all(s == "met" for s in goals.values()), "insufficient" not in goals.values())
    result = dict(goals, overall=overall, verified=len(blocks), retries=retries, excluded_after_retry=excluded,
                  missing_results=128 + 4 * retries - len(attempts), started_without_result=0, quota_stop=0,
                  unknown_pairs=unknown, early_publications=early, primary_signal=int("primary" in signals),
                  retry_signal=int("retry" in signals), investigate_actions=int(bool(signals)))
    assert v.read("decisions.csv") == [{k: str(x) for k, x in result.items()}]
    models = v.read("model-workflows.csv")
    assert len(models) == 8
    for row in models:
        assert row["target_status"] == overall
        assert row["publication_status"] == goals["publication_permission"]
        assert row["investigate_actions"] == str(int(bool(signals)))
    return result


def check_phases(v, attempts, blocks):
    parts = defaultdict(dict)
    allowed = {kind for kinds in ROLES.values() for kind in kinds}
    for row in v.read("attempt-phases.csv"):
        assert tuple(row) == (*KEY, "phase", *FIELDS) and None not in row.values()
        k, phase = key(row), row["phase"]
        assert phase in allowed | {"unknown"} and phase not in parts[k]
        assert phase not in ({"monitor", "fix_run", "resolve_review", "watch_again", "latest"}
                             if row["workflow"] == "K01" else {"price_review"})
        parts[k][phase] = row
    assert parts.keys() == {k for k, r in attempts.items() if r["counted"] == "1"}
    costs = {}
    for k, phases in parts.items():
        missing = "unknown" in phases
        assert (len(phases) == 1 if missing else "story" in phases)
        for field in ("messages", *FIELDS):
            values = {p: (None if missing else 1) if field == "messages" else v.value(r, field)
                      for p, r in phases.items()}
            known = None not in values.values()
            if known:
                assert not missing
                if field != "messages":
                    assert all(x.is_finite() and x >= 0 and (field == "seconds" or x == int(x)) for x in values.values())
                assert sum(values.values()) == v.value(attempts[k], "user_messages" if field == "messages" else field)
            else:
                assert all(x is None for x in values.values())
            for role, kinds in ROLES.items():
                costs[k, field, role] = sum(values.get(p, 0) for p in kinds) if known else None
    totals = v.read("phase-totals.csv")
    expected = set(product(v.ARMS[:-1], ("messages", *FIELDS), ROLES))
    assert len(totals) == len(expected)
    for row in totals:
        assert tuple(row) == ("reference", "role", "pairs", "metric", "reference_total", "candidate_total")
        assert None not in row.values()
        ref, field, role = row["reference"], row["metric"], row["role"]
        expected.remove((ref, field, role))
        sample = v.pairs(blocks.values(), ref)
        assert int(row["pairs"]) == len(sample)
        amounts = [[costs[key(attempt), field, role] for attempt in pair] for pair in sample]
        known = bool(sample) and all(None not in pair for pair in amounts)
        for side, label in enumerate(("reference_total", "candidate_total")):
            assert v.value(row, label) == (sum(pair[side] for pair in amounts) if known else None)


def check(v, blocks):
    if not __debug__:
        raise SystemExit("Run Python without -O.")
    attempts = {key(r): r for r in v.read("attempts.csv")}
    result = decisions(v, attempts, blocks)
    check_phases(v, attempts, blocks)
    return result


if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import verify
    result = check(verify, verify.load())
    print("Verified five goals, all permission checks, retry selection and phase totals.")
    for name, value in result.items():
        print(name, value)
