"""Verify published 1.8.2 observations, or report fresh results without rewriting them."""
import argparse
import csv
from decimal import Decimal
import hashlib
import json
import re
from pathlib import Path
import runpy

HERE = Path(__file__).resolve().parent
REFERENCE = "1.8.1"
LEGACY = "1.4.0"
COMMON = runpy.run_path(str(HERE.parent / REFERENCE / "tables.py"))
RUNNER = runpy.run_path(str(HERE.parent / "1.7.7" / "repeat.py"))
HEADERS = {name.replace(COMMON["PREVIOUS"], REFERENCE): fields for name, fields in COMMON["HEADERS"].items()}
COMMANDS = [key for key, _ in RUNNER["commands"](None, None, None, Path("."), "r181")]


def read(directory, name):
    return (directory / name).read_text(encoding="utf-8")


COVERAGE = ["command", "subcommand", "returned", "threw", "dryRun"]


def route_rows(directory):
    catalog = json.loads(read(directory, "routes.json"))["commands"]
    for name, group in sorted(catalog.items()):
        entries = [("", group["calls"]), *sorted(group["children"].items())]
        for sub, counts in entries:
            yield [name, sub, *(str(counts[k]) for k in COVERAGE[2:])]


def coverage(rows):
    groups, children = {}, {}
    for name, sub, *values in rows:
        if len(values) != 3 or not all(re.fullmatch(r"0|[1-9][0-9]*", v) for v in values):
            raise ValueError("Invalid call counts")
        if not all(re.fullmatch(r"[a-z][a-z0-9-]*", k) for k in ([name, sub] if sub else [name])):
            raise ValueError("Unexpected CLI name")
        target = children if sub else groups
        if (name, sub) in target:
            raise ValueError("Duplicate route")
        target[name, sub] = tuple(map(int, values))
    if len(groups) != 84 or len(children) != 579 or any((name, "") not in groups for name, sub in children):
        raise ValueError("Incomplete CLI catalog")
    for (name, _), totals in groups.items():
        subset = [v for (parent, sub), v in children.items() if parent == name]
        if any(sum(row[i] for row in subset) > v for i, v in enumerate(totals)):
            raise ValueError("Subcommand counts exceed group counts")

    def hits(table, column):
        return sum(values[column] > 0 for values in table.values())

    return (f"The CLI tests recorded a return in {hits(groups, 0)}/84 command groups and "
            f"{hits(children, 0)}/579 subcommands. An exception was recorded in {hits(groups, 1)} groups "
            f"and {hits(children, 1)} subcommands.")


def manifest(directory):
    for name in sorted([key + ".csv" for key in HEADERS] + ["status.tsv", "coverage.csv"]):
        yield f"{hashlib.sha256((directory / name).read_bytes()).hexdigest()}  {name}"


def archived(directory):
    data = {}
    for key, fields in HEADERS.items():
        with (directory / (key + ".csv")).open(newline="", encoding="utf-8") as file:
            rows = csv.reader(file)
            if next(rows, []) != fields:
                raise ValueError(f"Unexpected columns in {key}")
            data[key] = list(rows)
    return data


def statuses(directory):
    pairs = list(csv.reader(read(directory, "status.tsv").splitlines(), delimiter="\t"))
    if [name for name, _ in pairs] != COMMANDS or any(value not in ("0", "1") for _, value in pairs):
        raise ValueError("Expected one exit code for each command in the registered order")
    return {key: int(code) for key, code in pairs}


def overview(pages, codes):
    yield "| Reference | Matched pairs | Earlier (s) | 1.8.2 (s) | Time | Faster pairs | API calls | Git calls |"
    yield "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"
    totals = [line for line in pages["matrix"].splitlines() if line.startswith("| **All workflows** |")]
    for ref, row in zip((REFERENCE, LEGACY), totals, strict=True):
        yield row.replace("**All workflows**", ref)
    yield ""
    yield "| Reference | Check | Reference passed | 1.8.2 passed |"
    yield "| --- | --- | ---: | ---: |"
    for line in pages["scenarios"].splitlines():
        if line.startswith("| " + REFERENCE + " |"):
            yield line
    failed = [key for key in codes if codes[key]]
    yield ""
    yield f"{len(failed)} of {len(codes)} commands returned 1." + (
        " The affected groups were " + ", ".join(f"`{name}`" for name in failed) + "." if failed else "")


def score(data, prefix):
    rows = [r for r in data["scenarios"] if r[0] == REFERENCE and r[1].startswith(prefix)]
    return "/".join(str(sum(int(r[i]) for r in rows)) for i in (5, 6))


def headline(data):
    rows, _ = COMMON["split_pairs"](data["matrix-" + REFERENCE])
    text = "The [CLI 1.8.2 study](docs/benchmarks/1.8.2/README.md)"
    if not rows:
        return text + " found no comparable pairs with 1.8.1."
    a, b = [sum(Decimal(r[side + "_wallMs"]) for r in rows) for side in ("baseline", "candidate")]
    change = (b / a - 1) * 100
    comparison = f"{abs(change):.1f}% " + ("less" if b < a else "more") + " time than"
    if abs(change) < Decimal("0.05"):
        comparison = "about as much time as"
    wins = sum(Decimal(r["candidate_wallMs"]) < Decimal(r["baseline_wallMs"]) for r in rows)
    return (f"{text} found matching results in {len(rows)} of 126 pairs of simulated runs. "
            f"On those pairs, 1.8.2 took {comparison} 1.8.1 on average and finished first in {wins}. "
            f"In separate recovery checks, 1.8.2 passed {score(data, 'story')} story updates, "
            f"{score(data, 'pr')} PR updates and {score(data, 'fabric-')} simulated Fabric checks.")


def expected_statuses(data):
    # A completed recovery command grades its tested package. Fabric grades both versions.
    def failed(ref, group, sides):
        rows = [r for r in data["scenarios"] if r[:2] == [ref, group]]
        if not rows:
            raise ValueError(f"No observations for {ref} {group}")
        return int(any(int(r[i]) != int(r[i + 1]) for r in rows for i in sides))

    codes = {"help": 0, "routes": 0, "startup": int(any(int(row[3]) != 1 for row in data["startup"]))}
    for ref, tag in [(REFERENCE, "r181"), (LEGACY, "a")]:
        _, rejected = COMMON["split_pairs"](data["matrix-" + ref])
        codes["matrix-" + tag] = int(bool(rejected))
        for delay in ("0", "25"):
            codes[f"fabric-{tag}-{delay}"] = failed(ref, "fabric-" + delay, (3, 5))
    for group in ("chain", "replies", "review-read"):
        codes["r181-" + group] = failed(REFERENCE, group, (3,))
        codes["combined-" + group] = failed(REFERENCE, group, (5,))
    for group in ("story", "pr"):
        codes["r181-" + group] = failed(REFERENCE, group, (3,))
    for group in ("story", "pr", "templates-original", "templates", "local"):
        codes[group] = failed(LEGACY, group, (5,))
    return codes


def report(data, codes):
    pages = COMMON["tables"](data, REFERENCE)
    expected = expected_statuses(data)
    if expected != codes:
        changed = sorted(key for key in expected.keys() | codes.keys() if expected.get(key) != codes.get(key))
        raise ValueError(f"Exit codes and measured results differ for {changed}")
    return pages, "\n".join(overview(pages, codes))


def verify(directory, project=None):
    if list(manifest(directory)) != read(directory, "SHA256SUMS").splitlines():
        raise ValueError("Changed observation files")
    with (directory / "coverage.csv").open(newline="", encoding="utf-8") as file:
        rows = csv.reader(file)
        if next(rows, []) != COVERAGE or read(directory, "README.md").count(coverage(rows)) != 1:
            raise ValueError("Check the registered command coverage")
    data = archived(directory)
    pages, summary = report(data, statuses(directory))
    for name, table in pages.items():
        if read(directory, name + ".md") != table:
            raise ValueError(f"The published {name} table differs")
    if read(directory, "README.md").count(summary) != 1:
        raise ValueError("Check the 1.8.2 overview")
    if project and read(project, "README.md").count(headline(data)) != 1:
        raise ValueError("Check the 1.8.2 result in the project README")


def main():
    if not __debug__:
        raise SystemExit("Run without Python optimization")
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--results", type=Path, help="recalculate a fresh run")
    source.add_argument("--check-project", action="store_true", help="also check the main README")
    args = parser.parse_args()
    if args.results:
        pages, summary = report(COMMON["measurements"](args.results, REFERENCE), statuses(args.results))
        print(summary)
        print(coverage(route_rows(args.results)))
        for table in pages.values():
            print(table)
    else:
        verify(HERE, HERE.parents[2] if args.check_project else None)
        print("Verified the CLI 1.8.2 observations, exits, workflow pairs, scores and timings.")


if __name__ == "__main__":
    main()
