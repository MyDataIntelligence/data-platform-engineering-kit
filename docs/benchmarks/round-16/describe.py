"""Generate descriptive views from a collected round 16, retaining the registered judgement."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import sys


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("results", type=Path)
    parser.add_argument("output", type=Path, help="a new, empty destination outside the source data")
    args = parser.parse_args()
    if not (__debug__ and sys.flags.isolated and sys.flags.dont_write_bytecode):
        parser.error("Use python3 -IB without optimisation")
    code = Path(__file__).resolve().parent / "cli/scripts/bench-agents"
    files = sorted(code.rglob("*.py"))
    index = "".join(f"{sha256(p.read_bytes()).hexdigest()}  {p.relative_to(code).as_posix()}\n" for p in files)
    if sha256(index.encode()).hexdigest() != "4dd3724169416f31793482722413eac1cc71da2bb6a3cf68d0a39111ea561582":
        parser.error("Run the copy next to the pinned CLI produced by prepare.sh")
    sys.path.insert(0, str(code))
    import present
    import repeat
    import targets

    root = repeat.saved_directory(args.results)
    destination = args.output.resolve()
    retries_root = repeat.archive_root(root)
    if args.output.is_symlink() or destination.exists() or any(
        destination.is_relative_to(folder) for folder in (root, retries_root, code)
    ):
        parser.error("Choose a new report directory outside the measured data and runner")
    n, registered, primary = repeat.original(root, 16)
    retries = repeat.read_retries(root, n, primary)
    if primary.issues or primary.started_without_result or repeat.saved_quota(root, primary, retries):
        parser.error("Check collection status and the official assessment before rendering")
    expected = {key[:3] for key in primary.keys if repeat.eligible(key[:3], primary)}
    if set(retries) != expected or not all(primary.unique(k) for k in primary.keys):
        parser.error("Complete collection and review all eligible groups first")
    additions = [(json.loads(plan), batch) for _, plan, batch in retries.values()]
    plan = json.loads(registered)
    result = targets.assess(plan, primary, additions)
    selected, problems = targets.retry_blocks(primary, additions, plan)
    blocks, missing, _, issues = targets.verify_blocks(primary, selected, targets.CLIENT_VERSION)
    if (problems or issues or result["issues"] or result["started_without_result"] or
            result["all_recorded_attempts"] != 128 + 4 * len(retries) or
            not blocks or len(blocks) != result["verified_blocks"] or len(missing) + len(blocks) != 32):
        parser.error("The retained groups could not be verified")
    views = {"comparison.md": present.markdown, "phases.md": present.phases,
             "model-workflows.csv": present.chart_totals, "comparison.svg": present.svg}
    reports = {file: render(result, blocks) for file, render in views.items()}
    for field in present.AVERAGES:
        reports[f"{field}.svg"] = present.average(result, blocks, field)
    destination.mkdir(mode=0o700)
    for name, text in reports.items():
        with (destination / name).open("x", encoding="utf-8", newline="\n") as out:
            out.write(text)
    print(f"Descriptive views for {len(blocks)}/32 groups. Official judgement: {result['status']}.")
    print("A successful rendering only confirms that the views were created.")


if __name__ == "__main__":
    main()
