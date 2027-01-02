"""Verify the stored CLI pairs or calculate the same tables for a fresh run."""
from hashlib import sha256
from itertools import product
import json
import math
from pathlib import Path
import re
from statistics import mean
import sys

HERE = Path(__file__).resolve().parent
GROUPS = ("story", "evidence", "diagnosis", "discussion")
SIDES = ("base", "candidate")
DELAYS = (0, 25, 100)
STORIES = {"none": (0, 0), "two": (8, 6), "three": (15, 9), "duplicate": (4, 4), "unknown": (4, 4), "denied": (2, 2)}
EVIDENCE = tuple(product(("normal", "short"), (False, True)))
LOGS = ("known same-error crlf marker trimmed long-line wide hidden skipped partial more-pages carriage-return "
        "shared-log denied unavailable old green no-log").split()
LINES = {"known": 4, "same-error": 2, "crlf": 3, "marker": 12, "trimmed": 2, "long-line": 2, "skipped": 1, "shared-log": 4}
THREADS = ("no-open single short-pair mixed-inline ten-messages exact-3600 eleven-messages eleven-threads over-3600 "
           "over-900 long-latest multiline-pair missing-author missing-comment-id single-multiline").split()


def read(directory, group):
    def unique(items):
        if len(dict(items)) != len(items):
            raise ValueError(f"Duplicate field in {group}")
        return dict(items)

    for line in (directory / (group + ".jsonl")).read_text(encoding="utf-8").splitlines():
        order, side, row = json.loads(line, object_pairs_hook=unique)
        assert type(order) is int and order in (1, 2) and side in SIDES and isinstance(row, dict)
        yield order, side, row


def counts(row, columns):
    assert all(type(row[c]) is int and row[c] >= 0 for c in columns)


def digest(value):
    assert re.fullmatch("[0-9a-f]{64}", value)


def compare_timing(directory, group):
    story = group == "story"
    cases = STORIES if story else EVIDENCE
    records = {}
    for order, side, r in read(directory, group):
        digest(r["hash"])
        assert type(r["ms"]) in (int, float) and math.isfinite(r["ms"]) and r["ms"] > 0
        counts(r, ("delay", "bytes", "calls", "writes", "peak"))
        assert r["bytes"] > 0 and r["calls"] > r["writes"] and r["delay"] in DELAYS
        if story:
            assert set(r) == set("kind i delay ms hash bytes pr calls writes peak prPeak".split())
            case, rep = r["kind"], r["i"]
            counts(r, ("pr", "prPeak"))
            assert r["pr"] == STORIES[case][SIDES.index(side)]
            assert 0 < r["peak"] <= 15 and r["prPeak"] <= min(r["peak"], r["pr"])
            assert r["writes"] == (4 if case == "three" else 3)
            assert r["calls"] - r["pr"] == (9 if case == "three" else 7)
        else:
            assert set(r) == set("receipt again delay rep side order calls writes peak bytes hash ms starts".split())
            assert r["order"] == order and r["side"] == side and type(r["again"]) is bool
            counts(r, ("order", "starts"))
            case, rep = (r["receipt"], r["again"]), r["rep"]
            assert r["starts"] == (2 if side == "base" else 1) and r["peak"] in (1, 2)
            assert r["writes"] == (0 if r["again"] else 3)
            extra = side == "candidate" and (r["again"] or r["receipt"] == "short")
            assert r["calls"] == (6 if r["again"] else 9) + int(extra)
        assert case in cases and type(rep) is int and rep in (1, 2, 3)
        key = case, r["delay"], order, rep, side
        assert key not in records
        records[key] = r
    rows = []
    for case, delay in product(cases, DELAYS):
        pairs = [[records[case, delay, o, i, side] for side in SIDES] for o, i in product((1, 2), (1, 2, 3))]
        for a, b in pairs:
            assert a["hash"] == b["hash"] and a["writes"] == b["writes"]
            assert b["bytes"] - a["bytes"] == (0 if story else 11)
        before, after = zip(*pairs)
        title = case if story else case[0] + (" retry" if case[1] else " first")
        times = tuple(mean(r["ms"] for r in side) for side in (before, after))
        change = [delta(sum(r["ms"] for r in a), sum(r["ms"] for r in b))
                  for a, b in ((before, after), (before[:3], after[:3]), (before[3:], after[3:]))]
        rows.append((title, delay, times, change, (before[0]["calls"], after[0]["calls"]), before[0]["writes"]))
    return rows


def delta(a, b):
    return 100 * (b / a - 1)


def diagnosis(directory):
    data = {}
    for order, side, r in read(directory, "diagnosis"):
        assert order == 1 and set(r) == set("kind hash json text calls logs timeline lines step".split())
        case = r["kind"]
        assert case in LOGS and (case, side) not in data
        digest(r["hash"])
        counts(r, set(r) - {"kind", "hash"})
        assert min(r["json"], r["text"], r["calls"]) > 0
        assert r["logs"] == int(case not in ("green", "no-log", "old"))
        assert r["step"] == int(side == "candidate" and case in LOGS[:12] and case not in ("partial", "more-pages"))
        assert r["lines"] == (LINES.get(case, 0) if side == "candidate" else 0)
        data[case, side] = r
    for case in LOGS:
        a, b = [data[case, side] for side in SIDES]
        assert all(a[k] == b[k] for k in ("hash", "calls", "timeline", "logs"))
    return data


def discussion(directory):
    data = {}
    for order, side, r in read(directory, "discussion"):
        assert set(r) == set(("side scenario format threads messages hint reason references missingAuthor missingId wait "
                              "followup review waitHash followupHash").split())
        name, fmt = r["scenario"], r["format"]
        assert order == 1 and side == r["side"] and name in THREADS and fmt in ("text", "json")
        assert (name, fmt, side) not in data
        counts(r, ("threads", "messages", "references"))
        assert all(type(r[k]) is bool for k in ("hint", "missingAuthor", "missingId"))
        assert r["hint"] == (r["reason"] == "hint")
        reason = "none" if name in ("no-open", "single") else "hint"
        if name == "single-multiline" and (fmt == "json" or side == "base"):
            reason = "source-gap"
        if fmt == "text" and side == "candidate" and name in ("short-pair", "mixed-inline"):
            reason = "none"
        assert r["reason"] == reason
        wait, extra, review = r["wait"], r["followup"], r["review"]
        for metrics in (wait, extra, review):
            assert set(metrics) == {"calls", "toolcalls", "writes", "bytes"}
            counts(metrics, metrics.keys())
            assert metrics["writes"] == 0
        digest(r["waitHash"])
        assert wait["calls"] == 6 and wait["toolcalls"] == 1 and wait["bytes"] > 0
        assert all(review[k] == wait[k] + extra[k] for k in review)
        if reason == "none":
            assert not any(extra.values()) and r["followupHash"] is None
        else:
            digest(r["followupHash"])
            assert extra["calls"] in (2, 3) and extra["toolcalls"] == 1 and extra["bytes"] > 0
        data[name, fmt, side] = r
    for name, fmt in product(THREADS, ("text", "json")):
        a, b = [data[name, fmt, side] for side in SIDES]
        assert all(a[k] == b[k] for k in ("threads", "messages", "references", "missingAuthor", "missingId"))
        if fmt == "json":
            assert all(a[k] == b[k] for k in a if k != "side")
        if a["followupHash"] and b["followupHash"]:
            assert a["followupHash"] == b["followupHash"]
        if fmt == "text" and name in ("short-pair", "mixed-inline"):
            assert b["review"]["bytes"] <= a["review"]["bytes"]
            assert b["review"]["calls"] < a["review"]["calls"]
        else:
            assert a["review"]["calls"] == b["review"]["calls"]
    return data


def arrow(values):
    return " → ".join(map(str, values))


def report(directory):
    story, evidence = [compare_timing(directory, group) for group in GROUPS[:2]]
    logs, threads = diagnosis(directory), discussion(directory)
    lines = ["# Paired CLI measurements", "",
             ("All values come from the [scenario records](observations). See [how to run these checks](README.md)."
              if (directory.parent / "README.md").is_file() and directory.name == "observations"
              else "All values come from the four JSON line files in this directory."),
             "", "## Time and service requests", "",
             "Each row covers six pairs, three with each execution order. Time is the mean in milliseconds. "
             "Requests and writes are per attempt. A negative percentage means less time.", ""]
    for title, items in (("Linked pull requests in a story", story), ("PR evidence and a review reply", evidence)):
        lines.extend(["### " + title, "", "| Case | Delay | Before | After | Change | First order | Reverse | Requests | Writes |",
                      "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"])
        for name, delay, (a, b), (change, first, second), calls, writes in items:
            lines.append(f"| {name} | {delay} ms | {a:.1f} | {b:.1f} | {change:+.1f}% | {first:+.1f}% | "
                         f"{second:+.1f}% | {arrow(calls)} | {writes} |")
        lines.append("")
    check = next(changes for key, delay, _, changes, _, _ in evidence if key == "normal first" and delay == 25)
    met = "met" if all(value <= -5 for value in check[1:]) else "missed"
    lines.extend([f"The first complete receipt at 25 ms {met} the 5% time target across both orders.", ""])
    lines.extend(["## Sources in a failed build", "",
                  "Both formats made the same number of requests. The last two columns give bytes before and after.", "",
                  "| Case | Requests | Log reads | Identified step | Numbered lines | JSON | Text |",
                  "| --- | ---: | ---: | ---: | ---: | ---: | ---: |"])
    for case in LOGS:
        a, b = [logs[case, side] for side in SIDES]
        lines.append(f"| {case} | {a['calls']} | {a['logs']} | {b['step']} | {b['lines']} | "
                     f"{arrow([a['json'], b['json']])} | {arrow([a['text'], b['text']])} |")
    lines.extend(["", "## Reading a discussion after a push", "",
                  "These totals cover 15 discussions. The complete read includes the extra command when necessary.", "",
                  "| Format | Scope | CLI calls | Service requests | Bytes |",
                  "| --- | --- | ---: | ---: | ---: |"])
    for fmt, stage in product(("text", "json"), ("wait", "review")):
        values = [arrow(sum(threads[name, fmt, side][stage][metric] for name in THREADS) for side in SIDES)
                  for metric in ("toolcalls", "calls", "bytes")]
        scope = "wait only" if stage == "wait" else "complete read"
        lines.append(f"| {fmt} | {scope} | " + " | ".join(values) + " |")
    return "\n".join(lines) + "\n"


def manifest(directory):
    for group in GROUPS:
        name = group + ".jsonl"
        yield sha256((directory / name).read_bytes()).hexdigest() + "  " + name


def verify_overview(directory):
    source = directory / "observations"
    readme = (directory / "README.md").read_text(encoding="utf-8")
    timeline = {(key, delay): (times, changes, calls)
                for group in GROUPS[:2] for key, delay, times, changes, calls, _ in compare_timing(source, group)}

    def confirmed(delay):
        means = [timeline[key, delay][0] for key in ("two", "three")]
        return -delta(*(sum(t) for t in zip(*means)))

    (a, b), changes, calls = timeline["normal first", 25]
    assert all(value <= -5 for value in changes[1:]) and calls == (9, 9)
    assert confirmed(25) > 0 and confirmed(100) > 0
    logs, threads = diagnosis(source), discussion(source)
    log_totals = [sum(logs[k, "candidate"][field] for k in LOGS) for field in ("step", "lines", "calls")]
    assert log_totals == [10, 30, 135]
    for metric in ("json", "text"):
        values = [sum(logs[k, side][metric] for k in LOGS) for side in SIDES]
        assert round(delta(*values)) == 13

    def totals(scope, metric):
        return tuple(sum(threads[k, "text", side][scope][metric] for k in THREADS) for side in SIDES)

    assert totals("review", "toolcalls") == (28, 26) and totals("review", "calls") == (118, 113)
    claims = [
        f"the confirmed links took {confirmed(25):.1f}% less time",
        f"averaged {confirmed(100):.1f}% less time",
        f"A denied read took {timeline['denied', 25][1][0]:.1f}% more time",
        f"took {a:.0f} ms in two CLI calls and {b:.0f} ms in one",
        "Ten of 18 cases identified a step. Eight supplied 30 traceable source lines in total.",
        "Both sides made 135 requests per format.",
        "26 CLI calls instead of 28 and 113 service reads instead of 118",
        f"Waiting alone produced {delta(*totals('wait', 'bytes')):.1f}% more text",
    ]
    if any(readme.count(value) != 1 for value in claims):
        raise ValueError("Check the workflow measurements in the overview")


def same_results(source, repeated):
    def signatures(folder, group):
        # The second execution used the opposite order halfway through the timings.
        # Compare matched scenarios and repetitions, independent of file order.
        rows = []
        for order, side, row in read(folder, group):
            if group in GROUPS[:2]:
                del row["ms"]
            rows.append((order, side, json.dumps(row, sort_keys=True)))
        return sorted(rows)

    for group in GROUPS:
        if signatures(source, group) != signatures(repeated, group):
            raise ValueError(f"Recorded outcomes differ between the two runs of {group}")


def verify(directory):
    source, repeated = directory / "observations", directory / "rerun"
    for folder, table in ((source, directory / "tables.md"), (repeated, repeated / "tables.md")):
        expected = (folder / "SHA256SUMS").read_text(encoding="utf-8").splitlines()
        if expected != list(manifest(folder)):
            raise ValueError("Check the four input files against their checksums")
        if report(folder) != table.read_text(encoding="utf-8"):
            raise ValueError("Check the CLI scenario tables against the observations")
    same_results(source, repeated)
    verify_overview(directory)
    linked = [times for name, delay, times, *_ in compare_timing(repeated, "story")
              if delay == 25 and name in ("two", "three")]
    change = -delta(*(sum(t) for t in zip(*linked)))
    (a, b), changes = next(row[2:4] for row in compare_timing(repeated, "evidence")
                           if row[:2] == ("normal first", 25))
    denied = next(row[3][0] for row in compare_timing(repeated, "story") if row[:2] == ("denied", 0))
    assert change > 0 and denied > 0 and max(changes[1:]) <= -5
    claims = (f"confirmed links saved {change:.1f}%", f"fell from {a:.0f} to {b:.0f} ms",
              f"a denied read took {denied:.1f}% longer")
    readme = (directory / "README.md").read_text(encoding="utf-8")
    if any(readme.count(value) != 1 for value in claims):
        raise ValueError("Check the results of the second measurement in the overview")


if __name__ == "__main__":
    if not __debug__ or not sys.flags.isolated or not sys.flags.dont_write_bytecode or len(sys.argv) > 2:
        raise SystemExit("Use python3 -IB summary.py [new-observations-directory]")
    if len(sys.argv) == 1:
        verify(HERE)
        print("Verified two sets of 108 story pairs, 72 reply pairs, 18 diagnoses and 30 discussion comparisons.")
    else:
        print(report(Path(sys.argv[1])), end="")
