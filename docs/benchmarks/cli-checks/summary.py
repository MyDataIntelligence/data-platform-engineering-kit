"""Verify the stored pairs or combine the records of one independent rerun."""
import csv
import hashlib
import io
import json
import math
from pathlib import Path
import re
from statistics import mean
import sys

HERE = Path(__file__).resolve().parent
# Each item gives the expected service calls before and after the change.
GROUPS = {
    "source": {"src-known-iteration": (3, 3), "src-missing-iteration": (3, 4), "src-tested-commit": (4, 4)},
    "detail": {"detail-new": (6, 9), "detail-after-interruption": (6, 7)},
    "parameters": {"screen-green-different": (4, 5), "screen-vars-definition": (2, 2), "screen-vars-run": (2, 2)},
    "proof": {"proof-current-run": (5, 6), "proof-conflicting-build-id": (5, 2)},
    "wait": {"wait-current-after-push": (12, 12), "wait-late-review": (22, 22)},
    "pipeline": {"history-1": (6, 6), "history-5": (14, 14), "green-first": (4, 4), "green-late": (10, 5)},
    "review": {"review-text-none": (6, 4), "review-text-one": (7, 6), "review-json-none": (6, 6), "review-json-one": (7, 7)},
    "status": {"status-text-ok": (6, 4), "status-text-denied": (6, 4), "status-json-ok": (6, 6), "status-json-denied": (6, 6)},
}
# Six cases have an intentional change in the CLI output. The comment retry
# also changes the writes. Its resulting visible text stays the same.
DIFFERENT = {"src-missing-iteration", "screen-vars-run", "wait-late-review", "proof-conflicting-build-id",
             "status-json-denied", "status-text-denied"}
SIDES = ("base", "candidate")
DELAYS = (0, 25, 100)
MEASURES = ("ms", "calls", "peak", "bytes")
FIELDS = ("command", "delay", "i", "hash", *MEASURES)


def require(ok, message):
    if not ok:
        raise ValueError(message)


def encode(rows):
    s = io.StringIO()
    writer = csv.DictWriter(s, fieldnames=rows[0].keys(), lineterminator="\n")
    writer.writeheader()
    writer.writerows(rows)
    return s.getvalue().encode()


def slots(cases):
    for case in cases:
        for delay in DELAYS:
            for i in range(1, 4):
                yield case, delay, i


def read_run(folder):
    files, pairs = set(), []
    for group, cases in GROUPS.items():
        for order in (1, 2):
            pair = {}
            for side in SIDES:
                path = folder / f"{group}-{order}-{side}.jsonl"
                files.add(path)
                events = [json.loads(line) for line in path.read_text().splitlines()]
                require(all(set(x) == set(FIELDS) for x in events), path)
                index = {(x["command"], x["delay"], x["i"]): x for x in events}
                require(len(index) == len(events) and set(index) == set(slots(cases)), path)
                pair[side] = index
            for key in slots(cases):
                a, b = [pair[side][key] for side in SIDES]
                require(a["hash"] == b["hash"], key)
                row = dict(command=key[0], delay_ms=key[1], order=order, repetition=key[2], common_sha256=a["hash"])
                for side, event in zip(SIDES, (a, b)):
                    row.update({side + "_" + m: event[m] for m in MEASURES})
                pairs.append(row)
    require(files == set(folder.glob("*.jsonl")), "Unexpected input file")
    return encode(pairs)


def summarize(blob):
    pairs = list(csv.DictReader(io.StringIO(blob.decode())))
    expected = ["command", "delay_ms", "order", "repetition", "common_sha256"]
    expected.extend(side + "_" + m for side in SIDES for m in MEASURES)
    require(len(pairs) == 432 and all(list(row) == expected for row in pairs), "Expected 432 pairs")
    index = {(p["command"], int(p["delay_ms"]), int(p["order"]), int(p["repetition"])): p for p in pairs}
    require(len(index) == len(pairs), "Duplicate pair")
    summary = []
    for group in GROUPS.values():
        for case, calls in group.items():
            for delay in DELAYS:
                block = [index[case, delay, order, i] for order in (1, 2) for i in range(1, 4)]
                for row in block:
                    require(re.fullmatch(r"[a-f0-9]{64}", row["common_sha256"]), case)
                    for side, count in zip(SIDES, calls):
                        ms = float(row[side + "_ms"])
                        require(math.isfinite(ms) and ms > 0, case)
                        require(int(row[side + "_calls"]) == count and 0 < int(row[side + "_peak"]) <= count, case)
                        require(int(row[side + "_bytes"]) > 0, case)
                    delta = int(row["candidate_bytes"]) - int(row["base_bytes"])
                    if case not in DIFFERENT:
                        require(delta == 0, case)
                    if case in ("src-missing-iteration", "screen-vars-run"):
                        require(delta == (29 if case == "src-missing-iteration" else -8), case)

                def elapsed(rows, side):
                    return mean(float(r[side + "_ms"]) for r in rows)

                def change(rows):
                    return round(100 * (elapsed(rows, "candidate") / elapsed(rows, "base") - 1), 2)

                result = dict(command=case, delay_ms=delay, pairs=6,
                              base_ms=round(elapsed(block, "base"), 4), candidate_ms=round(elapsed(block, "candidate"), 4),
                              change_pct=change(block), base_first_pct=change(block[:3]), candidate_first_pct=change(block[3:]),
                              base_calls=calls[0], candidate_calls=calls[1])
                for side in SIDES:
                    result[side + "_peak"] = max(int(p[side + "_peak"]) for p in block)
                for side in SIDES:
                    result[side + "_bytes"] = round(mean(int(p[side + "_bytes"]) for p in block), 3)
                result["changed_behavior"] = "yes" if case in DIFFERENT else "no"
                summary.append(result)
    require(len(summary) == 72, "Expected 24 cases at three delays")
    return encode(summary)


LABELS = {
    "review-text-none": "Text review without diffs",
    "review-text-one": "Text review with one diff",
    "review-json-none": "JSON review without diffs",
    "review-json-one": "JSON review with one diff",
    "status-text-ok": "Text status for two projects",
    "status-text-denied": "Text status with unreadable PRs",
    "status-json-ok": "JSON status for two projects",
    "status-json-denied": "JSON status with unreadable PRs",
    "wait-current-after-push": "New build after a push",
    "wait-late-review": "Late review after a push",
    "src-known-iteration": "Test suggestions with known iteration",
    "src-missing-iteration": "Test suggestions with unknown iteration",
    "history-1": "Failed tests across one earlier build",
    "history-5": "Failed tests across five earlier builds",
    "green-first": "First build matches",
    "green-late": "Seventh build matches",
    "screen-green-different": "Different inputs on a green build",
    "screen-vars-definition": "Protected value in definition",
    "screen-vars-run": "Protected value in build",
    "src-tested-commit": "Record evidence for the tested commit",
    "proof-current-run": "Record a successful build",
    "detail-new": "Add a new detail comment",
    "detail-after-interruption": "Retry after posting a detail comment",
    "proof-conflicting-build-id": "Mismatched build returned",
}
START = "<!-- measured CLI comparison -->"
END = "<!-- end measured CLI comparison -->"


def table(summary, repeat):
    def selected(data):
        rows = {r["command"]: r for r in csv.DictReader(io.StringIO(data.decode())) if r["delay_ms"] == "25"}
        require(rows.keys() == LABELS.keys(), "Task labels do not match the measured set")
        return rows

    first, second = selected(summary), selected(repeat)
    lines = [START, "| Task | Requests | 1.7.7 | Updated | Change | Change on repeat |", "| --- | ---: | ---: | ---: | ---: | ---: |"]
    for key, label in LABELS.items():
        row = first[key]
        changed = row["changed_behavior"] == "yes" or key == "detail-after-interruption"
        mark = " †" if changed else ""
        requests = f"{row['base_calls']} → {row['candidate_calls']}"
        before, after = float(row["base_ms"]), float(row["candidate_ms"])
        delta = float(row["change_pct"])
        again = float(second[key]["change_pct"])
        lines.append(f"| {label}{mark} | {requests} | {before:.1f} ms | {after:.1f} ms | {delta:+.2f}% | {again:+.2f}% |")
    return "\n".join([*lines, END])


def stored(folder):
    pairs = (folder / "pairs.csv").read_bytes()
    summary = summarize(pairs)
    require(summary == (folder / "summary.csv").read_bytes(), "The summary disagrees with the pairs")
    expected = "".join(hashlib.sha256(blob).hexdigest() + "  " + name + "\n"
                       for name, blob in (("pairs.csv", pairs), ("summary.csv", summary)))
    require(expected == (folder / "SHA256SUMS").read_text(), "Changed measurement files")
    return pairs, summary


def main(args):
    if args in (["--table"], ["--check"]):
        original, summary = stored(HERE)
        second, repeat = stored(HERE / "repeat")
        require(original != second, "The repeat contains a copy of the first measurement")
        expected = table(summary, repeat)
        if args == ["--table"]:
            print(expected)
            return
        text = (HERE / "README.md").read_text(encoding="utf-8")
        require(text.count(START) == text.count(END) == 1 and expected in text, "Run summary.py --table to see the expected table")
        print("Verified both sets of 432 pairs and all 24 rows in the timing table.")
        return
    if len(args) == 1 and not args[0].startswith("-"):
        folder = Path(args[0])
        data = read_run(folder)
        summary = summarize(data)
        for name, blob in (("pairs.csv", data), ("summary.csv", summary)):
            with (folder / name).open("xb") as out:
                out.write(blob)
    else:
        raise SystemExit("Use --check, --table or give a directory with raw results")
    print("Verified 432 pairs across 24 cases, two orders and three delays.")


if __name__ == "__main__":
    main(sys.argv[1:])
