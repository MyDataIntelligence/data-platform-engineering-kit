"""Reproduce the published tables using only the aggregated skill results and Python 3."""
import csv
from collections import defaultdict
from decimal import Decimal
from pathlib import Path


def table(head, rows):
    lines = [head, ["---"] + ["---:"] * (len(head) - 1), *rows]
    return "\n".join("| " + " | ".join(map(str, line)) + " |" for line in lines)


def summarize(rows, ref):
    pairs = sum(int(r[ref + "_paired"]) for r in rows)
    columns = []
    for key in ("agent_seconds", "tokens_incl_reuse", "fresh_input", "tool_calls", "user_messages"):
        base = sum(Decimal(r[ref + "_" + key] or "0") for r in rows)
        candidate = sum(Decimal(r[ref + "_candidate_" + key] or "0") for r in rows)
        if not base:
            columns.append("—")
        elif base == candidate:
            columns.append("Same")
        else:
            amount = 100 * abs(base - candidate) / base
            direction = "less" if candidate < base else "more"
            value = f"{amount:.1f}" if amount >= Decimal("0.05") else "<0.1"
            columns.append(f"{value}% {direction}")
    return [pairs, *columns]


def main():
    with Path(__file__).with_name("skill-results.csv").open(newline="", encoding="utf-8") as data:
        rows = list(csv.DictReader(data))
    groups = defaultdict(list)
    versions = ("1.4.0", "1.7.6", "candidate")
    if len(rows) != 41 or len({r["task"] for r in rows}) != 41:
        raise ValueError("Expected 41 unique tasks")
    for row in rows:
        groups[row["category"]].append(row)
        for version in versions:
            passed = int(row["pass_" + version])
            infra = int(row["infra_" + version])
            if int(row["attempts_per_version"]) != 3 or min(passed, infra) < 0 or passed + infra > 3:
                raise ValueError("Invalid attempt counts")
        for ref in versions[:2]:
            n = int(row[ref + "_paired"])
            if not 0 <= n <= min(int(row["pass_" + ref]), int(row["pass_candidate"])):
                raise ValueError("Invalid pair count")
            for key in ("agent_seconds", "tokens_incl_reuse", "fresh_input", "tool_calls", "user_messages"):
                for column in (ref + "_" + key, ref + "_candidate_" + key):
                    if bool(n) != bool(row[column]) or Decimal(row[column] or "0") < 0:
                        raise ValueError("Invalid paired sum")
                lower = int(row[ref + "_candidate_lower_" + key])
                equal = int(row[ref + "_candidate_equal_" + key])
                if min(lower, equal) < 0 or lower + equal > n:
                    raise ValueError("Invalid pair breakdown")

    print("## Completed attempts\n")
    groups["All tasks"] = rows
    print(table(["Work", "Attempts per version", "1.4.0", "1.7.6", "Candidate"], [
        [label, 3 * len(sample), *[sum(int(r["pass_" + v]) for r in sample) for v in versions]]
        for label, sample in groups.items()
    ]))
    for ref in ("1.7.6", "1.4.0"):
        print(f"\n## Candidate compared with {ref}\n")
        print(table(["Work", "Pairs", "Agent time", "Tokens", "Fresh input", "Tools", "User messages"], [
            [label, *summarize(sample, ref)] for label, sample in groups.items()
        ]))


if __name__ == "__main__":
    main()
