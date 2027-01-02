"""Compute the published CLI tables or apply the same calculations to new results."""
from collections import Counter
import csv
import json
from pathlib import Path
import runpy
import re
import sys

HERE = Path(__file__).resolve().parent
SHARED = HERE.parent / "1.7.7"
MATRIX, SCENARIOS, COSTS = (runpy.run_path(str(SHARED / name)) for name in ("matrix.py", "scenarios.py", "costs.py"))
PREVIOUS, LEGACY = "1.8.0", "1.4.0"
HEADERS = {
    "costs": COSTS["HEADER"],
    "scenarios": "reference group scenario reference_pass reference_count candidate_pass candidate_count".split(),
    "help": ["classification", LEGACY, "candidate"],
    "startup": ("mode pairs same_output checks_passed reference_mean_ms candidate_mean_ms "
                "reference_startup_median_ms candidate_startup_median_ms").split(),
    **{"matrix-" + ref: [*MATRIX["HEADER"], "baseline_result_sha256", "candidate_result_sha256"]
       for ref in (PREVIOUS, LEGACY)},
}


def archived(directory):
    data = {}
    for name, header in HEADERS.items():
        with (directory / (name + ".csv")).open(newline="", encoding="utf-8") as file:
            rows = csv.reader(file)
            assert next(rows) == header
            data[name] = list(rows)
    return data


def measurements(directory, reference=PREVIOUS):
    def load(name):
        return json.loads((directory / (name + ".json")).read_bytes())

    previous_key = "r" + reference.replace(".", "")
    result = {"costs": list(COSTS["read_results"](directory, reference, previous_key))}
    scores = []

    def add(ref, group, before, after):
        def counts(rows):
            seen, total, passed = set(), Counter(), Counter()
            flags = {"chain": ("strict", "strict", "ordinary"), "replies": ("batch", "batch", "separate"),
                     "review-read": ("reuse", "reuse", "extra")}
            for row in rows:
                name = row.get("case", row.get("scenario"))
                if group in flags:
                    key, yes, no = flags[group]
                    assert type(row[key]) is bool
                    name += " " + (yes if row[key] else no)
                rep = row["rep"]
                assert type(rep) is int and rep > 0 and (name, rep) not in seen and type(row["ok"]) is bool
                seen.add((name, rep))
                total[name] += 1
                passed[name] += row["ok"]
            assert all(rep <= total[name] for name, rep in seen)
            return total, passed

        n, a = counts(before)
        m, b = counts(after)
        for name in sorted(n.keys() | m.keys()):
            scores.append([ref, group, name, a[name], n[name], b[name], m[name]])

    def split(name):
        rows = load(name)["rows"]
        assert {r["arm"] for r in rows} == {"A", "P"}
        return [[r for r in rows if r["arm"] == side] for side in "AP"]

    for group in ("story", "pr", "templates-original", "templates", "local"):
        add(LEGACY, group, *split(group))
    for group in ("story", "pr"):
        add(reference, group, split(previous_key + "-" + group)[1], split(group)[1])
    for key, ref in [(previous_key, reference), ("a", LEGACY)]:
        path = directory / ("matrix-" + key + ".json")
        result["matrix-" + ref] = sorted(MATRIX["read_pairs"](path), key=lambda r: (int(r[0]), r[1], int(r[2])))
        for delay in ("0", "25"):
            add(ref, "fabric-" + delay, *split("fabric-" + key + "-" + delay))
    for group in ("chain", "replies", "review-read"):
        add(reference, group, load(previous_key + "-" + group)["rows"], load("combined-" + group)["rows"])
    result["scenarios"] = scores
    start = load("startup")["summary"]
    result["startup"] = [[r["mode"], r["pairs"], r["same"], int(r["ok"]), *r["mean_ms"], *r["median_startup_ms"]]
                         for r in start]
    help_data = load("help")
    catalog = load("routes")["commands"]
    expected = {(c, sub, side, 1) for c in catalog for sub in catalog[c]["children"] for side in "AP"}
    expected.update((c, None, side, rep) for c in catalog for side in "AP" for rep in range(1, 6))
    counts = {"A": Counter(), "P": Counter()}
    for r in help_data["rows"]:
        expected.remove((r["command"], r["subcommand"], r["arm"], r["rep"]))
        counts[r["arm"]][r["kind"]] += 1
    assert not expected and counts == help_data["classification_counts"]
    result["help"] = [[key, counts["A"][key], counts["P"][key]] for key in sorted(counts["A"] | counts["P"])]
    return {name: [list(map(str, row)) for row in rows] for name, rows in result.items()}


def split_pairs(records):
    # Check every measurement before separating the pairs with different outcomes.
    observations = MATRIX["check"]([row[:-2] for row in records])
    matched, rejected = [], []
    for row, obs in zip(records, observations, strict=True):
        a, b = row[-2:]
        assert all(re.fullmatch(r"[a-f0-9]{64}", digest) for digest in (a, b))
        (matched if a == b else rejected).append(obs)
    return matched, rejected


def tables(data, reference=PREVIOUS, help_count=999):
    matrix = []
    for ref in (reference, LEGACY):
        rows, rejected = split_pairs(data["matrix-" + ref])
        matrix.append(f"## Compared with {ref}\n")
        if rejected:
            why = ", ".join(f"{case} ({n})" for case, n in sorted(Counter(r["case"] for r in rejected).items()))
            matrix.append(f"Excluded {len(rejected)} pairs with different result digests from the timing comparison. "
                          f"Affected workflows include {why}.\n")
        matrix.extend([*MATRIX["table"](rows), ""])
    scores = list(SCENARIOS["score"](data["scenarios"], reference))
    scores.extend(["\n## Startup compared with 1.4.0\n", *SCENARIOS["startup"](data["startup"])])
    scores.extend(["\n## Help coverage\n", *SCENARIOS["help_rows"](data["help"], help_count)])
    costs = COSTS["check"](data["costs"], reference)
    attempts, passes = Counter(), Counter()
    for (ref, group, case, _, side), row in costs.items():
        attempts[ref, group, case, side] += 1
        passes[ref, group, case, side] += row[0]
    for ref, group, case, a, n, b, m in data["scenarios"]:
        if group in COSTS["GROUPS"] and (ref == LEGACY or group.startswith("fabric-")):
            for side, ok, count in (("A", a, n), ("P", b, m)):
                key = ref, group, case, side
                assert (passes[key], attempts[key]) == (int(ok), int(count)), key
    return {name: "\n".join(lines).strip() + "\n" for name, lines in [
        ("matrix", matrix), ("scenarios", scores), ("costs", COSTS["table"](costs, reference))]}


if __name__ == "__main__":
    if not __debug__ or len(sys.argv) > 2:
        raise SystemExit("Use python3 -IB tables.py [results-directory]")
    data = measurements(Path(sys.argv[1])) if len(sys.argv) == 2 else archived(HERE)
    print("\n".join(tables(data).values()), end="")
