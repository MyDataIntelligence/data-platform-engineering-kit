"""Recalculate the score and coverage tables with standard Python 3.10+."""
import csv
from collections import Counter
import math
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
CURRENT = "1.7.6"
LEGACY = "1.4.0"
COMMON = {
    "story": ("Story updates", "normal race lost_before lost_after denied empty_200", 5),
    "pr": ("PR updates", "K_OK K_RACE K_LOST_BEFORE K_LOST_AFTER K_LOST_EDIT E_OK E_STALE E_EARLY E_LAST", 5),
}
for ms in (0, 25):
    COMMON["fabric-" + str(ms)] = (
        f"Fabric, {ms} ms", "inventory notebook pipeline failure many status-outage lost-start acc-block prd-block rename git-status", 7)
TEMPLATES = ("story-order story-missing-setting story-unreadable story-remote-recovery story-absent "
             "pr-ref-refresh pr-missing-setting pr-unreadable pr-absent pr-local-provenance")
LABELS = {
    "chain": "Use test evidence before continuing",
    "replies": "Reply to review comments",
    "review-read": "Reuse checked review data",
    "templates-original": "Template diagnostics and original read sequence",
    "templates": "Structured template checks",
    "local": "Local tasks",
} | {k: v[0] for k, v in COMMON.items()}


def cases(current=CURRENT):
    for ref in (current, LEGACY):
        for group, (_, names, n) in COMMON.items():
            for case in names.split():
                absent = ref == LEGACY and group == "pr" and case.startswith("E_")
                yield (ref, group, case), (0 if absent else n, n)
    for name in "empty skipped unverified failed passed reuse changed".split():
        for variant in ("strict", "ordinary"):
            yield (current, "chain", name + " " + variant), (5, 5)
    for name in "stable before between after-reply at-close lost-receipt".split():
        for variant in ("batch", "separate"):
            yield (current, "replies", name + " " + variant), (5, 5) if name == "stable" else (1, 1)
    for name in ("stable reuse", "stable extra", "two reuse", "long reuse", "before reuse", "closed reuse"):
        yield (current, "review-read", name), (5, 5) if name.startswith("stable") else (1, 1)
    for group in ("templates-original", "templates"):
        for name in TEMPLATES.split():
            yield (LEGACY, group, name), (5, 5)
    for name in "worktree prefs notes team-preview local-test".split():
        yield (LEGACY, "local", name), (9, 9)


def rows(name, columns):
    with (HERE / name).open(newline="", encoding="utf-8") as stream:
        read = csv.reader(stream)
        assert next(read) == columns.split()
        return list(read)


def score(data, current=CURRENT):
    remaining = dict(cases(current))
    scores = {}
    for ref, group, name, *values in data:
        a, n, b, m = map(int, values)
        assert remaining.pop((ref, group, name), None) == (n, m)
        assert 0 <= a <= n and 0 <= b <= m
        x = scores.setdefault((ref, group), Counter())
        x.update(a=a, n=n, b=b, m=m)
    assert not remaining
    yield "| Reference | Check | Reference passed | Proposed passed |"
    yield "| --- | --- | ---: | ---: |"
    for ref in (current, LEGACY):
        for key in [*COMMON, "chain", "replies", "review-read", "templates-original", "templates", "local"]:
            if (ref, key) in scores:
                x = scores[ref, key]
                yield f"| {ref} | {LABELS[key]} | {x['a']}/{x['n']} | {x['b']}/{x['m']} |"


def startup(data):
    assert [r[0] for r in data] == ["disabled", "fresh", "warm"]
    yield "| Compile cache | Pairs | Same output | Mean time (ms) | Median startup (ms) |"
    yield "| --- | ---: | ---: | ---: | ---: |"
    for mode, pairs, same, passed, *measurements in data:
        assert int(pairs) == 48 and 0 <= int(same) <= int(pairs) and passed == "1"
        a, b, x, y = map(float, measurements)
        assert all(math.isfinite(v) and v >= 0 for v in (a, b, x, y))
        yield f"| {mode} | {pairs} | {same} | {a:.1f} → {b:.1f} | {x:.1f} → {y:.1f} |"


def help_rows(data, expected=980):
    assert len({r[0] for r in data}) == len(data)
    for i in (1, 2):
        assert all(int(r[i]) >= 0 for r in data)
        assert sum(int(r[i]) for r in data) == expected
    yield "| Type of help | 1.4.0 | Proposed |"
    yield "| --- | ---: | ---: |"
    for label, a, b in data:
        assert label in {"fabric_overview", "fabric_specific", "generic_help", "missing_help", "specific_help", "top_help"}
        yield f"| {label.replace('_', ' ')} | {a} | {b} |"


if __name__ == "__main__":
    if not __debug__ or len(sys.argv) != 1:
        raise SystemExit("Use python3 -IB scenarios.py")
    print("\n".join(score(rows("scenarios.csv",
        "reference group scenario reference_pass reference_count candidate_pass candidate_count"))))
    print("\n## Startup compared with 1.4.0\n")
    print("\n".join(startup(rows("startup.csv", "mode pairs same_output checks_passed reference_mean_ms "
        "candidate_mean_ms reference_startup_median_ms candidate_startup_median_ms"))))
    print("\n## Help coverage\n")
    print("\n".join(help_rows(rows("help.csv", "classification 1.4.0 candidate"))))
