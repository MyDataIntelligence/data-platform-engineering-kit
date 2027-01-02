"""Recalculate the PR evidence comparison, or check one complete rerun."""
import csv
import hashlib
import io
from itertools import permutations, product
import json
import math
from pathlib import Path
import re
from statistics import mean
import sys

HERE = Path(__file__).resolve().parent
ARMS = "ABC"
ORDERS = ["".join(order) for order in permutations(ARMS)]
DELAYS = (0, 25, 100)
CALLS = {"proof-current-run": 6, "proof-conflicting-build-id": 2, "detail-new": 9, "detail-after-interruption": 7}
NAMES = {"proof-current-run": "Record a build", "detail-new": "Post details", "detail-after-interruption": "Resume after posting"}
SHARED = ("calls", "bytes", "hash", "exact")
MEASURES = ("ms", "peak", "order")
KEYS = ["delay_ms", "command", "order", *SHARED, *(a + "_" + m for m in MEASURES for a in ARMS)]
START = "<!-- measured PR evidence -->"
END = "<!-- end measured PR evidence -->"


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def encode(rows):
    out = io.StringIO()
    writer = csv.DictWriter(out, fieldnames=list(rows[0]), lineterminator="\n")
    writer.writeheader()
    writer.writerows(rows)
    return out.getvalue().encode()


def collect(directory):
    expected = {directory / f"{order}-{a}.jsonl" for order in ORDERS for a in ARMS}
    require(expected == set(directory.glob("*.jsonl")), "Expected all 18 records")
    records = {}
    for path in sorted(expected):
        order, arm = path.stem.split("-")
        entries = path.read_text().splitlines()
        require(len(entries) == 12, path.name)
        for line in entries:
            row = json.loads(line)
            key = row["delay"], row["command"], order, arm
            require(key not in records and row["i"] == 1, "Duplicate or invalid repetition")
            records[key] = row
    triples = []
    for order, delay, command in product(ORDERS, DELAYS, CALLS):
        group = [records[delay, command, order, a] for a in ARMS]
        common = {f: group[0][f] for f in SHARED}
        for r in group:
            require(all(r[f] == common[f] for f in SHARED), "Requests, output or writes differ")
        values = {a + "_" + m: group[i][m] for m in MEASURES for i, a in enumerate(ARMS)}
        triples.append(dict(delay_ms=delay, command=command, order=order, **common, **values))
    return encode(triples)


def summarize(data):
    triples = list(csv.DictReader(io.StringIO(data.decode())))
    require(len(triples) == 72 and all(list(row) == KEYS for row in triples), "Expected 72 complete triples")
    keys = set(product(DELAYS, CALLS, ORDERS))
    signatures = {}
    times = {}
    for row in triples:
        delay, command, order = int(row["delay_ms"]), row["command"], row["order"]
        key = delay, command, order
        require(key in keys, "Unexpected or duplicate triple")
        keys.remove(key)
        require(int(row["calls"]) == CALLS[command] and int(row["bytes"]) > 0, "Incorrect counts")
        require(all(re.fullmatch("[a-f0-9]{64}", row[f]) for f in ("hash", "exact")), "Invalid comparison digest")
        sig = tuple(row[f] for f in SHARED)
        require(signatures.setdefault(command, sig) == sig, "Inconsistent output for the same case")
        for arm in ARMS:
            ms = float(row[arm + "_ms"])
            require(math.isfinite(ms) and 0 < ms < 120000, "Invalid elapsed time")
            peak = int(row[arm + "_peak"])
            valid = (1, 2) if arm == "C" and delay == 0 else (2 if arm == "C" else 1,)
            require(peak in valid, "Unexpected number of overlapping requests")
            first = row[arm + "_order"]
            require(first == "pr" or (arm == "C" and first == "build"), "Incorrect read order")
            times[delay, command, order, arm] = ms

    def change(before, after):
        return round(100 * (after / before - 1), 3)

    rows = []
    for delay, case in product(DELAYS, [*CALLS, "successful"]):
        cases = NAMES if case == "successful" else [case]

        def average(arm, orders=ORDERS):
            return mean(times[delay, command, order, arm] for command in cases for order in orders)

        a, b, c = map(average, ARMS)
        parts = {}
        for tag, i, j in [("B_first", "B", "C"), ("C_first", "C", "B")]:
            orders = [order for order in ORDERS if order.index(i) < order.index(j)]
            parts[tag] = change(average("B", orders), average("C", orders))
        rows.append(dict(delay_ms=delay, command=case, A=round(a, 4), B=round(b, 4), C=round(c, 4),
                         AB_pct=change(a, b), AC_pct=change(a, c), BC_pct=change(b, c), **parts))
    return encode(rows)


def table(summary):
    labels = {**NAMES, "successful": "**Three completed tasks**", "proof-conflicting-build-id": "Reject a different build"}
    rows = {(int(r["delay_ms"]), r["command"]): r for r in csv.DictReader(io.StringIO(summary.decode()))}
    lines = [START, "| Added delay | Task | Before | Serial checks | Parallel checks | Parallel vs serial |",
             "| ---: | --- | ---: | ---: | ---: | ---: |"]
    for delay, case in product(DELAYS, labels):
        row = rows[delay, case]
        timing = " | ".join(f"{float(row[a]):.1f} ms" for a in ARMS)
        lines.append(f"| {delay} ms | {labels[case]} | {timing} | {float(row['BC_pct']):+.1f}% |")
    return "\n".join([*lines, END])


def main(args):
    if args in (["--check"], ["--table"]):
        data = (HERE / "triples.csv").read_bytes()
        summary = summarize(data)
        require(summary == (HERE / "summary.csv").read_bytes(), "Mismatched timing summary")
        sums = "".join(hashlib.sha256(blob).hexdigest() + "  " + name + "\n"
                       for name, blob in (("triples.csv", data), ("summary.csv", summary)))
        require(sums == (HERE / "SHA256SUMS").read_text(), "Changed result files")
        if args == ["--table"]:
            print(table(summary))
            return
        text = (HERE / "README.md").read_text(encoding="utf-8")
        require(text.count(START) == text.count(END) == 1 and table(summary) in text, "Run results.py --table")
    elif len(args) == 1 and not args[0].startswith("-"):
        folder = Path(args[0])
        data = collect(folder)
        summary = summarize(data)
        for name, blob in (("triples.csv", data), ("summary.csv", summary)):
            with (folder / name).open("xb") as f:
                f.write(blob)
    else:
        raise SystemExit("Pass --check, --table or a directory containing a complete rerun")
    print("Verified 72 matched comparisons of three versions across four tasks and three request delays.")


if __name__ == "__main__":
    main(sys.argv[1:])
