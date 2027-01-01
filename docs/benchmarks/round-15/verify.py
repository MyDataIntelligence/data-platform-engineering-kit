"""Recompute the public tables and chart labels. Standard Python 3.10+, no network or model calls."""
import csv
import hashlib
from collections import Counter, defaultdict
from decimal import Decimal
from itertools import product
from pathlib import Path
from statistics import median
import sys
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parent
CASES = {"K01": "Story, pull request and a requested change", "MONITOR": "Story, failed build and follow-up review"}
MODELS = ("Luna", "Terra", "Sol", "Astra")
GROUPS = ("All workflows", *CASES.values(), *MODELS)
ARMS = ("U", "C", "A", "P")
METRICS = ("seconds", "user_messages", "corrections", "total", "uncached", "output", "tool_calls", "api_requests")
CHARTS = {"time": "seconds", "messages": "user_messages", "tokens": "total",
          "tools": "tool_calls", "input": "uncached", "requests": "api_requests"}


def read(name):
    with (ROOT / name).open(encoding="utf-8", newline="") as stream:
        return list(csv.DictReader(stream))


def value(row, key):
    return Decimal(row[key]) if row[key] else None


def load():
    rows = read("attempts.csv")
    assert len(rows) == 144
    by_attempt, blocks = defaultdict(dict), defaultdict(dict)
    for row in rows:
        key = (row["workflow"], row["model"], int(row["rep"]))
        source, arm = row["source"], row["arm"]
        assert source in ("primary", "retry") and arm in ARMS
        assert row["counted"] in ("0", "1") and row["status"] in ("PASS", "FAIL", "INFRA")
        assert arm not in by_attempt[source, key]
        by_attempt[source, key][arm] = row
        if row["counted"] == "1":
            assert arm not in blocks[key] and row["status"] != "INFRA"
            blocks[key][arm] = row
        for field in ("uncached", "cache_read"):
            counters = (value(row, "first_input_" + field), value(row, "later_input_" + field))
            if None not in counters:
                assert sum(counters) == value(row, "cache" if field == "cache_read" else "uncached")
        roles = [value(row, k) for k in ("requests", "approvals", "clarifications", "reminders", "explanations")]
        if None not in roles:
            assert sum(roles) == value(row, "user_messages") and sum(roles[3:]) == value(row, "corrections")
    planned = set(product(CASES, MODELS, range(207, 211)))
    excluded = ("MONITOR", "Astra", 208)
    assert set(blocks) == planned - {excluded}
    assert {key for source, key in by_attempt if source == "primary"} == planned
    assert len(by_attempt) == 36 and all(set(b) == set(ARMS) for b in by_attempt.values())

    # The last retry also timed out. Exclude all four conversations in that group.
    interrupted = {(source, key, arm) for (source, key), group in by_attempt.items()
                   for arm, row in group.items() if row["status"] == "INFRA"}
    assert interrupted == {
        ("primary", ("K01", "Luna", 209), "A"), ("primary", ("K01", "Luna", 209), "C"),
        ("primary", ("MONITOR", "Sol", 208), "U"), ("primary", ("MONITOR", "Sol", 208), "C"),
        ("primary", ("MONITOR", "Astra", 207), "U"),
        ("primary", excluded, "U"), ("primary", excluded, "A"),
        ("retry", excluded, "C"), ("retry", excluded, "A"),
    }
    for key in planned:
        initial = by_attempt["primary", key]
        timed_out = any(row["status"] == "INFRA" for row in initial.values())
        assert (("retry", key) in by_attempt) == timed_out
        if key != excluded:
            assert blocks[key] == by_attempt["retry" if timed_out else "primary", key]
    return blocks


def groups(blocks):
    for group in GROUPS:
        yield group, [block for (case, model, _), block in blocks.items() if group in (GROUPS[0], CASES[case], model)]


def pairs(sample, ref="U", level="technical"):
    def passed(row):
        return row["status"] == "PASS" if level == "full" else row["technical"] == "1"
    return [(b[ref], b["P"]) for b in sample if passed(b[ref]) and passed(b["P"])]


def costs(sample, key):
    return [(value(a, key), value(b, key)) for a, b in sample if a[key] and b[key]]


def totals(sample, key):
    data = costs(sample, key)
    if not data or len(data) != len(sample):
        return None, None
    return tuple(map(sum, zip(*data)))


def check_groups(blocks):
    outcomes = read("outcomes.csv")
    metrics = read("matched.csv")
    assert len(outcomes) == len(GROUPS) * 4 and len(metrics) == len(GROUPS) * 3 * 2 * len(METRICS)
    scores = {(r["group"], r["arm"]): r for r in outcomes}
    full = {(r["group"], r["reference"], r["success_required"], r["metric"]): r for r in metrics}
    for group, sample in groups(blocks):
        for arm in ARMS:
            outcome = scores[group, arm]
            assert int(outcome["assessed"]) == len(sample)
            assert int(outcome["full"]) == sum(b[arm]["status"] == "PASS" for b in sample)
            for key in ("technical", "early"):
                assert int(outcome[key]) == sum(b[arm][key] == "1" for b in sample)
                assert int(outcome[key + "_unknown"]) == sum(not b[arm][key] for b in sample)
        for ref, level, metric in product(ARMS[:-1], ("technical", "full"), METRICS):
            row = full[group, ref, level, metric]
            compared = pairs(sample, ref, level)
            changes = [b - a for a, b in costs(compared, metric)]
            assert (len(compared), len(changes)) == (int(row["pairs"]), int(row["observed_pairs"]))
            assert totals(compared, metric) == (value(row, "reference_total"), value(row, "candidate_total"))
            if changes and len(compared) == len(changes):
                counts = Counter((x > 0) - (x < 0) for x in changes)
                assert [counts[i] for i in (-1, 0, 1)] == [int(row[k]) for k in ("candidate_lower", "equal", "candidate_higher")]
                assert median(changes) == value(row, "median_change")
            else:
                assert all(not row[k] for k in ("candidate_lower", "equal", "candidate_higher", "median_change"))


def check_models(blocks):
    rows = read("model-workflows.csv")
    assert len(rows) == 8 and {(r["workflow"], r["model"]) for r in rows} == set(product(CASES, MODELS))
    for row in rows:
        sample = [b for (c, m, _), b in blocks.items() if (c, m) == (row["workflow"], row["model"])]
        compared = pairs(sample)
        assert len(sample) == int(row["assessed"]) and len(compared) == int(row["paired"])
        for side, arm in enumerate(("U", "P")):
            prefix = ("ordinary_", "dpek_")[side]
            assert int(row[prefix + "full"]) == sum(b[arm]["status"] == "PASS" for b in sample)
            tech = [value(b[arm], "technical") for b in sample]
            assert value(row, prefix + "tech") == (sum(tech) if None not in tech else None)
            for name, key in {**CHARTS, "reminders_and_explanations": "corrections"}.items():
                label = {"time": "time_ms", "input": "fresh_input", "requests": "service_requests"}.get(name, name)
                amount = totals(compared, key)[side]
                if key == "seconds" and amount is not None:
                    amount *= 1000
                assert value(row, prefix + label) == amount


def check_phases(blocks):
    rows = read("phase-totals.csv")
    assert len(rows) == len({(r["reference"], r["role"], r["metric"]) for r in rows}) == 3 * 8 * 6
    for ref, key in product(ARMS[:-1], ("messages", "seconds", "total", "tool_calls", "steps", "api_requests")):
        phases = [r for r in rows if r["reference"] == ref and r["metric"] == key]
        sample = pairs(blocks.values(), ref)
        assert len(phases) == 8 and all(int(r["pairs"]) == len(sample) for r in phases)
        for i, label in enumerate(("reference_total", "candidate_total")):
            values = [value(r, label) for r in phases]
            if None in values:
                assert all(n is None for n in values)
            else:
                assert sum(values) == totals(sample, "user_messages" if key == "messages" else key)[i]


def check_charts(blocks):
    for name, key in CHARTS.items():
        chart = ET.parse(ROOT / (name + ".svg")).getroot()
        description = chart.find("{*}desc").text
        labels = {(t.get("x"), t.get("y")): t.text for t in chart.iterfind(".//{*}text")}
        bars = [Decimal(r.get("width")) for r in chart.iterfind(".//{*}rect") if r.get("height") == "14"]
        expected = []
        def label(amount):
            if key in ("total", "uncached") and amount >= 1:
                return f"{amount:,.0f}"
            return f"{amount:,.1f}" + (" s" if key == "seconds" else "")
        for group, sample in list(groups(blocks))[:3]:
            compared = pairs(sample)
            left, right = totals(compared, key)
            n = len(compared)
            title = ("Overall", "Story and change", "Build fix and review")[GROUPS.index(group)]
            prefix = f"{title} · {n} {'pair' if n == 1 else 'pairs'}. "
            values = "Average unavailable" if left is None else (
                f"Without DPEK {label(float(left) / n)}, with DPEK {label(float(right) / n)}")
            assert prefix + values + "." in description
            y = 81 + 80 * GROUPS.index(group)
            assert labels["18", str(y)] == prefix[:-2]
            if left is None:
                assert labels["18", str(y + 34)] == values
            else:
                for offset, amount in enumerate((left, right)):
                    mean = float(amount) / n
                    expected.append(mean)
                    assert labels["406", str(y + 23 + 22 * offset)] == label(mean)
                if left:
                    delta = float(1 - right / left)
                    change = "Same to 0.1%" if abs(delta) < .0005 else f"{abs(delta):.1%} {'less' if delta > 0 else 'more'}"
                    assert labels["406", str(y)] == change
        maximum = max([*expected, 1])
        assert bars == [Decimal(f"{192 * amount / maximum:.2f}") for amount in expected]


def main():
    if not __debug__:
        raise SystemExit("Run Python without -O so every assertion is active.")
    checked = set()
    for line in (ROOT / "SHA256SUMS").read_text().splitlines():
        checksum, name = line.split("  ")
        assert name not in checked
        checked.add(name)
        assert Path(name).name == name and hashlib.sha256((ROOT / name).read_bytes()).hexdigest() == checksum
    assert checked == {p.name for p in ROOT.iterdir() if p.suffix in {".csv", ".svg", ".md"} and p.name != "README.md"}
    blocks = load()
    check_groups(blocks)
    check_models(blocks)
    check_phases(blocks)
    check_charts(blocks)
    print("Verified 144 attempts, 31 of 32 selected groups, 336 paired measures and six average charts.")
    if "--quiet" in sys.argv[1:]:
        return
    for group, sample in groups(blocks):
        compared = pairs(sample)
        print(group, len(compared), "technical pairs")
        for key in METRICS:
            a, b = totals(compared, key)
            if a is not None:
                n = len(compared)
                print(f"  {key} {a/n:,.1f} -> {b/n:,.1f}", f"{b/a-1:+.1%}" if a else "")


if __name__ == "__main__":
    main()
