"""Verify matching CLI workflows from a new offline measurement or the published pairs."""
import csv
from decimal import Decimal
from itertools import product
import json
import re
from pathlib import Path
import sys

CASES = ("combined split late-proof scoped properties property-repair test-stop explain lost-pr "
         "lost-pr-wrong-head wait-review pr-set hook-watch pipeline-diagnosis").split()
FIELDS = "cliCalls gitCalls apiCalls gets writes testCalls outputBytes wallMs".split()
DELAYS = (0, 25, 75)
REFS = ("1.7.6", "1.4.0")
SIDES = ("baseline", "candidate")
HEADER = ["delay_ms", "case", "repeat", *(s + "_" + f for f in FIELDS for s in (*SIDES, "delta"))]
HERE = Path(__file__).resolve().parent


def read_pairs(path):
    raw = json.loads(path.read_text())
    assert raw["schema"] == 2
    assert raw["same"] is raw["ok"] is all(g["comparison"]["same"] for g in raw["measurements"])
    assert raw["cases"] == CASES and raw["repeats"] == 3
    assert [g["delayMs"] for g in raw["measurements"]] == list(DELAYS)
    for group in raw["measurements"]:
        pairs = group["comparison"]["pairs"]
        assert group["comparison"]["same"] is all(p["same"] for p in pairs)
        runs = {}
        for role in SIDES:
            assert group[role]["ok"] is True
            observations = group[role]["runs"]
            assert len(observations) == 42
            runs[role] = {(r["case"], r["repeat"]): r for r in observations}
            assert len(runs[role]) == 42
        for pair in pairs:
            n, rep = pair["case"], pair["repeat"]
            sides = [runs[s][n, rep] for s in SIDES]
            a, b = [s["functionalDigest"] for s in sides]
            assert all(re.fullmatch(r"[a-f0-9]{64}", digest) for digest in (a, b))
            assert pair["same"] is (a == b)
            for role, run in zip(SIDES, sides):
                assert pair[role]["passed"] is True and run["ok"] is True
                assert run["delayMs"] == group["delayMs"] and run["checks"] and all(run["checks"].values())
                values = pair[role]["timing"] | pair[role]["costs"]
                for key in FIELDS:
                    assert values[key] == run["metrics"][key]
            row = [group["delayMs"], n, rep]
            for key in FIELDS:
                x, y = (obs["metrics"][key] for obs in sides)
                row.extend(f"{v:.6f}" if key == "wallMs" else str(v) for v in (x, y, y - x))
            yield [*map(str, row), a, b]


def read_matrix(path):
    for *row, a, b in read_pairs(path):
        assert a == b
        yield row


def check(rows):
    assert len(rows) == 126
    assert {(int(r[0]), r[1], int(r[2])) for r in rows} == set(product(DELAYS, CASES, range(1, 4)))
    for row in rows:
        assert len(row) == len(HEADER)
        for i, key in enumerate(FIELDS):
            x, y, change = map(Decimal, row[3 + 3*i:6 + 3*i])
            assert all(v.is_finite() for v in (x, y, change)) and min(x, y) >= 0
            if key == "wallMs":
                assert min(x, y) > 0 and abs(y - x - change) <= Decimal("0.000001")
            else:
                assert all(n == int(n) for n in (x, y)) and y - x == change
    return [dict(zip(HEADER, row)) for row in rows]


def table(observations):
    yield "| Workflow | Pairs | Earlier (s) | Proposed (s) | Time | Faster pairs | API calls | Git calls |"
    yield "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"
    for label in [*CASES, "**All workflows**"]:
        sample = observations if label.startswith("**") else [r for r in observations if r["case"] == label]

        if not sample:
            yield f"| {label} | 0 |" + " — |" * 6
            continue

        def totals(key):
            return [sum(Decimal(r[side + "_" + key]) for r in sample) for side in SIDES]

        def change(key):
            x, y = totals(key)
            return f"{x} → {y}"

        a, b = totals("wallMs")
        n = len(sample)
        faster = sum(Decimal(r["candidate_wallMs"]) < Decimal(r["baseline_wallMs"]) for r in sample)
        delta = 100 * (b/a - 1)
        percent = f"{delta:+.1f}%" if abs(delta) >= Decimal("0.05") else "≈ 0%"
        yield (f"| {label} | {n} | {a/n/1000:.3f} | {b/n/1000:.3f} | "
               f"{percent} | {faster}/{n} | {change('apiCalls')} | {change('gitCalls')} |")


def main():
    if not __debug__ or len(sys.argv) > 2:
        raise SystemExit("Use python3 -IB matrix.py [new-matrix.json]")
    if len(sys.argv) == 2:
        print("\n".join(table(check(list(read_matrix(Path(sys.argv[1])))))))
        return
    for ref in REFS:
        with (HERE / f"matrix-{ref}.csv").open(newline="", encoding="utf-8") as stream:
            reader = csv.reader(stream)
            assert next(reader) == HEADER
            print(f"## Compared with {ref}\n")
            print("\n".join(table(check(list(reader)))) + "\n")


if __name__ == "__main__":
    main()
