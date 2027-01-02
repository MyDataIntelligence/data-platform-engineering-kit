"""Verify the stored 1.8.1 results offline, including the overview in the CLI report."""
from decimal import Decimal
import hashlib
from pathlib import Path
import runpy
import sys

HERE = Path(__file__).resolve().parent
REPORT = runpy.run_path(str(HERE / "tables.py"))


def manifest(directory):
    for name in sorted(REPORT["HEADERS"]):
        file = directory / (name + ".csv")
        yield f"{hashlib.sha256(file.read_bytes()).hexdigest()}  {file.name}"


def overview(pages):
    yield "| Reference | Pairs | Earlier (s) | 1.8.1 (s) | Time | Faster pairs | API calls | Git calls |"
    yield "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"
    totals = [line for line in pages["matrix"].splitlines() if line.startswith("| **All workflows** |")]
    for ref, row in zip((REPORT["PREVIOUS"], REPORT["LEGACY"]), totals, strict=True):
        yield row.replace("**All workflows**", ref)
    yield ""
    yield "| Reference | Check | Reference passed | 1.8.1 passed |"
    yield "| --- | --- | ---: | ---: |"
    for line in pages["scenarios"].splitlines():
        if line.startswith("| " + REPORT["PREVIOUS"] + " |"):
            yield line


def headline(data):
    averages = []
    for ref in (REPORT["PREVIOUS"], REPORT["LEGACY"]):
        rows, rejected = REPORT["split_pairs"](data["matrix-" + ref])
        assert len(rows) == (126 if ref == REPORT["PREVIOUS"] else 117)
        assert all(row["case"] == "pipeline-diagnosis" for row in rejected)
        a, b = [sum(Decimal(r[side + "_wallMs"]) for r in rows) for side in ("baseline", "candidate")]
        change = (b / a - 1) * 100
        label = f"{abs(change):.1f}% " + ("less" if b < a else "more")
        averages.append(f"{label} time than {ref}" if abs(change) >= Decimal("0.05") else f"about as long as {ref}")
    return ("Across [14 simulated workflows](docs/benchmarks/1.8.1/README.md), CLI 1.8.1 took "
            + averages[0] + " on average (126 pairs). On the 13 comparable workflows with 1.4.0, it took "
            + averages[1] + " (117 pairs). In nine other pairs, the same pipeline diagnosis used a different order for two JSON fields.")


def check_project(data, readme):
    if readme.count(headline(data)) != 1:
        raise ValueError("Check the CLI 1.8.1 comparison in the project README")


def verify(directory):
    def read(name):
        return (directory / name).read_text(encoding="utf-8")

    if list(manifest(directory)) != read("SHA256SUMS").splitlines():
        raise ValueError("The published CLI observations have changed")
    data = REPORT["archived"](directory)
    headline(data)
    pages = REPORT["tables"](data)
    for name, table in pages.items():
        if read(name + ".md") != table:
            raise ValueError(f"The published {name} table differs from the recalculation")
    if read("README.md").count("\n".join(overview(pages))) != 1:
        raise ValueError("The CLI overview differs from the recalculation")


if __name__ == "__main__":
    if not __debug__ or sys.argv[1:] not in ([], ["--check-project"]):
        raise SystemExit("Use python3 -IB verify.py [--check-project]")
    verify(HERE)
    if sys.argv[1:]:
        check_project(REPORT["archived"](HERE), (HERE.parents[2] / "README.md").read_text(encoding="utf-8"))
    print("Verified the CLI 1.8.1 input files, matched workflow pairs, scores, timings and overview.")
