"""Recalculate the archived 1.7.7 CLI comparison from its published inputs. Python 3.10+."""
from collections import Counter
import csv
from decimal import Decimal
import hashlib
from itertools import product
from pathlib import Path
import subprocess
import sys

HERE = Path(__file__).resolve().parent
SOURCES = ("matrix-1.7.6.csv", "matrix-1.4.0.csv", "costs.csv", "scenarios.csv", "startup.csv", "help.csv",
           "../pr-files/pairs.csv", "../pr-reads/pairs.csv", "../pr-tests/pairs.csv", "../pr-choices/decisions.csv")


def read(name):
    return (HERE / name).read_text(encoding="utf-8")


def rows(name):
    with (HERE / name).open(encoding="utf-8", newline="") as stream:
        return list(csv.DictReader(stream))


def require(ok, message):
    if not ok:
        raise ValueError(message)


def original_inputs():
    actual = [hashlib.sha256((HERE / name).read_bytes()).hexdigest() + "  " + name for name in SOURCES]
    require(actual == read("SHA256SUMS").splitlines(), "The published CLI observations have changed")


def published_tables():
    for name in ("matrix", "scenarios", "costs", "../pr-reads/summary", "../pr-tests/summary"):
        result = subprocess.check_output([sys.executable, "-IB", HERE / (name + ".py")], cwd=HERE, encoding="utf-8")
        table = result.rstrip("\n")
        if name.startswith("../"):
            page = read(Path(name).with_name("README.md"))
            valid = page.count(table) == 1
        else:
            valid = read(name + ".md").rstrip("\n") == table
        require(table and valid, f"Stored table differs from {name}.py")


def pr_overview():
    overview = read("README.md")

    def savings(data, original, proposed):
        a, b = [sum(Decimal(r[k]) for r in data) for k in (original, proposed)]
        return 100 * (1 - b / a)

    delta = savings(rows("../pr-tests/pairs.csv"), "separate_wallMs", "combined_wallMs")
    require(f"took {delta:.0f}% less time" in overview, "Test selection headline changed")
    reads = rows("../pr-reads/pairs.csv")
    cases = {(r["cmd"], r["paths"]) for r in reads}
    changes = [savings([r for r in reads if (r["cmd"], r["paths"]) == case and r["delay_ms"] == "25"],
                       "release_ms", "trial_ms") for case in cases]
    headline = f"took {min(changes):.0f}–{max(changes):.0f}% less time with a simulated delay of 25 ms"
    require(headline in overview, "PR read headline changed")


def workflow_overview():
    overview = read("README.md")
    for reference in ("1.7.6", "1.4.0"):
        data = rows(f"matrix-{reference}.csv")
        n = len(data)

        def totals(field):
            return [sum(Decimal(r[side + "_" + field]) for r in data) for side in ("baseline", "candidate")]

        left, right = totals("wallMs")
        time = f"{left/n/1000:.3f} → {right/n/1000:.3f} s ({(right/left - 1)*100:+.1f}%)"
        wins = sum(Decimal(r["candidate_wallMs"]) < Decimal(r["baseline_wallMs"]) for r in data)
        counts = [" → ".join(f"{v:,}" for v in totals(key)) for key in ("apiCalls", "gitCalls")]
        row = "| " + " | ".join([reference, time, f"{wins}/{n}", *counts]) + " |"
        require(overview.splitlines().count(row) == 1, f"Workflow summary changed for {reference}")
        calls = sum(int(r["candidate_apiCalls"]) for r in data if r["case"] == "pipeline-diagnosis")
        require(f"{calls:,} of the {totals('apiCalls')[1]:,} requests" in overview, "Build request total changed")


def scores_and_costs():
    scores = {(r["reference"], r["group"], r["scenario"]): r for r in rows("scenarios.csv")}
    attempts = Counter()
    passes = Counter()
    for r in rows("costs.csv"):
        key = (r["reference"], r["group"], r["case"], r["side"])
        attempts[key] += 1
        passes[key] += int(r["passed"])
    for key, n in attempts.items():
        score = scores[key[:-1]]
        field = {"A": "reference", "P": "candidate"}[key[-1]]
        require(int(score[field + "_count"]) == n and int(score[field + "_pass"]) == passes[key],
                f"Costs and scenario scores disagree for {key}")


def file_list():
    data = rows("../pr-files/pairs.csv")
    page = read("../pr-files/README.md")
    modes = {"auto": "Default", "serial": "Sequential"}
    delays = (0, 25, 100)
    expected = set(product(modes, delays, range(1, 13)))
    for r in data:
        i = int(r["pair"])
        expected.remove((r["mode"], int(r["delay_ms"]), i))
        require(r["first"] == ("patch" if i % 2 else "files"), "File list order changed")
        require(r["patch_peak_gets"] == "1" and r["files_peak_gets"] == ("2" if r["mode"] == "auto" else "1"),
                "Unexpected parallel read count")
    require(not expected, "File list pairs missing")
    for mode, delay in product(modes, delays):
        group = [r for r in data if r["mode"] == mode and int(r["delay_ms"]) == delay]
        a, b = [sum(Decimal(r[f]) for r in group)/len(group) for f in ("patch_ms", "files_ms")]
        wins = sum(Decimal(r["files_ms"]) < Decimal(r["patch_ms"]) for r in group)
        change = f"{abs(100 * (b/a - 1)):.1f}% " + ("less" if b < a else "more")
        row = f"| {delay} ms | {modes[mode]} | {a:.2f} | {b:.2f} | {change} | {wins}/{len(group)} |"
        require(page.splitlines().count(row) == 1, f"File list result changed for {mode}, {delay}")


def choices():
    data = rows("../pr-choices/decisions.csv")
    page = read("../pr-choices/README.md")
    labels = {"single control": "Single repository controls", "explicit choice": "Explicit choice in three repositories",
              "ambiguous input": "Ambiguous input", "waiting for a choice": "Waiting for the user in a group"}
    versions = ("1.7.6", "proposed CLI")
    samples = [[r for r in data if r["version"] == version] for version in versions]
    ids = [{(r["group"], r["command"], r["variant"]) for r in sample} for sample in samples]
    require(ids[0] == ids[1] and len(ids[0]) == 30 and len(data) == 60, "PR choice pairs changed")
    for key, label in labels.items():
        counts = []
        for sample in samples:
            group = [r for r in sample if r["group"] == key]
            counts.append(f"{sum(r['ok'] == 'True' for r in group)}/{len(group)}")
        require(page.count(f"| {label} | {counts[0]} | {counts[1]} |") == 1, f"Changed PR choice score for {key}")
    a, b = [sum(r["ok"] == "True" for r in sample) for sample in samples]
    require(f"| **Total** | **{a}/30** | **{b}/30** |" in page, "PR choice totals changed")
    require(f"from {a} to {b} passes out of 30" in read("README.md"), "PR choice summary changed")
    for r in samples[1]:
        if r["group"] == "ambiguous input":
            require(r["exit"] == "1" and r["requests"] == "0", "Ambiguous PR option made a request")
        if r["group"] == "waiting for a choice":
            require(r["exit"] == "5", "Missing PR choice did not stop the command")


if __name__ == "__main__":
    if len(sys.argv) != 1:
        raise SystemExit("Use python3 -IB verify.py")
    original_inputs()
    published_tables()
    workflow_overview()
    pr_overview()
    scores_and_costs()
    file_list()
    choices()
    print("Verified 252 CLI workflow pairs, 1,036 timing records, 131 scenario scores and four PR comparisons.")
