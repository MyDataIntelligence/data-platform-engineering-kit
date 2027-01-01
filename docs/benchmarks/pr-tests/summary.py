"""Recalculate the selection table from 54 saved pairs or three fresh CLI JSON reports."""
import csv
from itertools import product
import json
import math
from pathlib import Path
from statistics import mean
import sys

CASES = {"changed": "Changed test", "imports": "Imports", "mapped": "Team map"}
DELAYS = (0, 25, 100)
ROUTES = ("separate", "combined")
FIELDS = ("cliCalls", "apiCalls", "gitCalls", "wallMs", "outputBytes",
          "maxParallelRequests", "selected", "firstMs", "firstBytes")


def stored():
    with Path(__file__).with_name("pairs.csv").open(newline="") as stream:
        for record in csv.DictReader(stream):
            rep = int(record["pair"])
            assert record["first"] == ROUTES[(rep - 1) % 2]
            yield (record["case"], int(record["delay_ms"]), rep,
                   *({k: float(record[r + "_" + k]) for k in FIELDS} for r in ROUTES))


def fresh(folder):
    for delay in DELAYS:
        report = json.loads((folder / f"pr-tests-{delay}.json").read_bytes())
        assert report["delayMs"] == delay and report["repeat"] == 6 and len(report["pairs"]) == 18
        for i, pair in enumerate(report["pairs"]):
            rep, case = divmod(i, 3)
            assert pair["mode"] == list(CASES)[case]
            x, y = pair["results"][::(-1 if rep % 2 else 1)]
            assert (x["route"], y["route"]) == ROUTES and x["routes"] == y["routes"]
            for row in (x, y):
                assert row["gets"] == 3 and sum(row["routes"].values()) == 3
                assert all(row[field] == 0 for field in ("writes", "blocked", "testCalls", "badRequests", "injectedFaults"))
            yield pair["mode"], delay, rep + 1, x, y


def mean_pair(rows, field):
    return [mean(r[i][field] for r in rows) for i in (3, 4)]


def table(rows):
    assert len(rows) == 54 and {r[:3] for r in rows} == set(product(CASES, DELAYS, range(1, 7)))
    for case, _, _, x, y in rows:
        for side, starts in ((x, 2), (y, 1)):
            assert all(math.isfinite(side[k]) and side[k] >= 0 for k in FIELDS)
            assert side["apiCalls"] == 3 and side["cliCalls"] == starts and side["maxParallelRequests"] <= 2
            assert side["selected"] >= (1 if case == "changed" else 3)
            assert 0 < side["firstMs"] <= side["wallMs"] and side["firstBytes"] <= side["outputBytes"]
        assert y["wallMs"] == y["firstMs"] and y["outputBytes"] == y["firstBytes"]
    yield "| Example | Delay | Pairs | List only | Two commands | One command | Change | Faster pairs |"
    yield "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"
    for case, delay in [*product(CASES, DELAYS), (None, None)]:
        group = [r for r in rows if not case or (r[0] == case and r[1] == delay)]
        a, b = mean_pair(group, "wallMs")
        first = mean_pair(group, "firstMs")[0]
        wins = sum(r[4]["wallMs"] < r[3]["wallMs"] for r in group)
        name = CASES.get(case, "**All examples**")
        wait = f"{delay} ms" if case else "All"
        yield (f"| {name} | {wait} | {len(group)} | {first:.1f} ms | {a:.1f} ms | "
               f"{b:.1f} ms | {(b / a - 1) * 100:+.1f}% | {wins}/{len(group)} |")
    yield ""
    yield "| Per task | Two commands | One command |"
    yield "| --- | ---: | ---: |"
    for title, field in (("CLI starts", "cliCalls"), ("Git commands", "gitCalls"),
                         ("Service requests", "apiCalls"), ("Output bytes", "outputBytes")):
        x, y = mean_pair(rows, field)
        yield f"| {title} | {x:,.1f} | {y:,.1f} |"


if __name__ == "__main__":
    if not __debug__ or len(sys.argv) > 2:
        raise SystemExit("Use python3 -IB summary.py [new-measurement-directory]")
    data = fresh(Path(sys.argv[1])) if len(sys.argv) == 2 else stored()
    print("\n".join(table(list(data))))
