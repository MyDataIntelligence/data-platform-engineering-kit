"""Verify the stored pairs or convert a new measurement into the same table."""
import csv
import json
import math
from itertools import product
from pathlib import Path
from statistics import mean
import sys

HEADER = ["order", "cmd", "paths", "delay_ms", "round", "requests", "bytes",
          "release_ms", "trial_ms", "peak_release", "peak_trial"]


def fresh(folder):
    def records(version, order):
        lines = (folder / f"{version}-{order}.jsonl").read_text().splitlines()
        assert len(lines) == 36
        return [json.loads(line) for line in lines]

    rows = []
    for order in (1, 2):
        for a, b in zip(records("original", order), records("updated", order), strict=True):
            # The digest covers the exact answer and the sorted request URLs.
            assert a.keys() == b.keys() and "hash" in a
            assert all(a[k] == b[k] for k in a if k not in ("ms", "peak"))
            rows.append([order, a["command"], a["files"], a["delay"], a["i"], a["calls"],
                         a["bytes"], a["ms"], b["ms"], a["peak"], b["peak"]])
    return rows


def summary(rows):
    expected = set(product((1, 2), ("get", "show"), (1, 6), (0, 25, 100), (1, 2, 3)))
    assert len(rows) == len(expected) and {tuple(r[:5]) for r in rows} == expected
    for _, cmd, paths, delay, _, count, size, before, after, first, second in rows:
        assert count == paths + (2 if cmd == "get" else 4) and size > 0
        assert first in (1, 2) and second in (1, 2)
        assert not delay or (first == (2 if paths == 6 else 1) and second == 2)
        assert all(math.isfinite(x) and x > 0 for x in (before, after))
    yield "| Action | Files | Delay | Reads | Earlier | Updated | Change | Faster pairs |"
    yield "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"
    for cmd, paths, delay in product(("get", "show"), (1, 6), (0, 25, 100)):
        batch = [r for r in rows if r[1:4] == [cmd, paths, delay]]
        assert len(batch) == 6
        a, b = [mean(r[i] for r in batch) for i in (7, 8)]
        label = "comments get" if cmd == "get" else "review show --no-diff"
        wins = sum(r[8] < r[7] for r in batch)
        yield (f"| {label} | {paths} | {delay} ms | {batch[0][5]} | {a:.2f} ms | "
               f"{b:.2f} ms | {(b / a - 1) * 100:+.1f}% | {wins}/6 |")


def main():
    if not __debug__ or len(sys.argv) > 2:
        raise SystemExit("Use python3 -IB summary.py [new-measurement-directory]")
    if len(sys.argv) == 2:
        folder = Path(sys.argv[1])
        rows = fresh(folder)
        table = list(summary(rows))
        with (folder / "pairs.csv").open("x", newline="") as stream:
            csv.writer(stream, lineterminator="\n").writerows([HEADER, *rows])
    else:
        with Path(__file__).with_name("pairs.csv").open(newline="") as stream:
            reader = csv.reader(stream)
            assert next(reader) == HEADER
            rows = [[x if i == 1 else float(x) if i in (7, 8) else int(x)
                     for i, x in enumerate(r)] for r in reader]
        table = list(summary(rows))
    print("\n".join(table))


if __name__ == "__main__":
    main()
