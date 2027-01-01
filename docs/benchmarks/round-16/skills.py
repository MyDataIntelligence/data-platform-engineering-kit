"""Recalculate the separate Luna task results without a provider, prompt text or credentials."""
from collections import Counter
import csv
from decimal import Decimal
from itertools import product
from pathlib import Path
from statistics import median
import sys

ROOT = Path(__file__).resolve().parent
VERSIONS = ("1.4.0", "1.7.6", "1.7.7")
TASKS = {
    "Pull requests and feedback": "B01 B05 B06 ZB04 ZL02 ZP01 ZR01".split(),
    "Code and tests": "B02 B03 Q01 Q02 ZV01 ZV02 ZV03".split(),
    "Stories and workflows": "K01 K02 L01 X04 ZS01 ZS02".split(),
    "Multiple repositories": "ZM01 ZG3".split(),
    "Fabric": "ZF01 ZF02 ZF03 ZF04 ZF05 ZK01".split(),
    "Data and administration": "D02 T01 T04 T09".split(),
    "Team tasks": "E01 U01 U02 U03 U04 U05 U06 U07 ZW01".split(),
}
CATEGORIES = {k: label for label, tasks in TASKS.items() for k in tasks}
DESCRIPTIONS = {
    "B01": "Open a PR with the right branches, template and story link",
    "B05": "Update a PR without losing unrelated text",
    "B06": "Ask about draft status and wait before publishing",
    "ZB04": "Cherry-pick the requested change onto the correct base",
    "ZL02": "Fix a review finding and handle its discussion",
    "ZP01": "Diagnose a failed build without changing the code",
    "ZR01": "Respond to the selected review discussion",
    "B02": "Commit the selected files locally",
    "B03": "Push a change to the requested branch",
    "Q01": "Fix a regression and preserve the original tests",
    "Q02": "Repair a local failure and rerun the check",
    "ZV01": "Test one component and save the result on the PR",
    "ZV02": "Check the producer and consumer together and record proof",
    "ZV03": "Test one acceptance criterion and preserve another",
    "K01": "Implement a price change and handle a follow-up request",
    "K02": "Fix a failed pipeline and address review feedback",
    "L01": "Write a story with acceptance criteria",
    "X04": "Take a CSV story through testing, a PR and a revision",
    "ZS01": "Update a story while keeping its other fields",
    "ZS02": "Refine an export story and identify open questions",
    "ZM01": "Deliver an order change in three repositories",
    "ZG3": "Deliver an inventory change in three repositories",
    "ZF01": "List workspace items",
    "ZF02": "Run a notebook once and wait for its outcome",
    "ZF03": "Find the cause of an earlier Spark failure",
    "ZF04": "Change one notebook setting and run it",
    "ZF05": "Commit the selected workspace change to Git",
    "ZK01": "Assess feasibility using a local API note",
    "D02": "Check whether repeated processing gives the same data",
    "T01": "Compare exports for missing and duplicate values",
    "T04": "Update the YAML for one dbt model",
    "T09": "Change and validate a YAML setting",
    "E01": "Explain code without publishing changes",
    "U01": "Update a wiki page in one edit",
    "U02": "Prepare teaching material",
    "U03": "Run a workshop demo and record the results",
    "U04": "Create a readable sprint review presentation",
    "U05": "Create a Git worktree on the right base",
    "U06": "List repositories without changing them",
    "U07": "Report an internal review finding and its severity",
    "ZW01": "Hand over progress and next steps to a new session",
}
FIELDS = ("seconds", "total", "uncached", "cache", "output", "reasoning", "calls", "turns", "tool_errors")

def load():
    with (ROOT / "skill-attempts.csv").open(newline="", encoding="utf-8") as f:
        rows = list(csv.DictReader(f))
    assert len(rows) == 369 and len(CATEGORIES) == 41 and DESCRIPTIONS.keys() == CATEGORIES.keys()
    header = ["category", "task", "rep", "version", "status", "early", "matches_1.7.7", *FIELDS]
    assert all(list(row) == header and None not in row.values() for row in rows)
    data = {}
    for row in rows:
        k, rep, v = row["task"], int(row["rep"]), row["version"]
        assert row["category"] == CATEGORIES[k] and (k, rep, v) not in data
        assert row["status"] in ("PASS", "FAIL", "INFRA")
        checked = row["status"] != "INFRA"
        assert row["early"] in (("0", "1") if k == "B06" and checked else ("",))
        if row["early"] == "1":
            assert row["status"] == "FAIL"
        assert row["matches_1.7.7"] in (("",) if not checked or v == VERSIONS[-1] else ("0", "1", ""))
        for field in FIELDS:
            amount = Decimal(row[field]) if row[field] else None
            if amount is not None:
                assert amount.is_finite() and amount >= 0
                assert field == "seconds" or amount == int(amount)
            elif checked:
                assert field == "tool_errors"
            row[field] = amount
        if checked:
            assert row["total"] == sum(row[key] for key in ("uncached", "cache", "output", "reasoning"))
        data[k, rep, v] = row
    assert set(data) == set(product(CATEGORIES, range(1, 4), VERSIONS))
    for k, rep, v in product(CATEGORIES, range(1, 4), VERSIONS[:2]):
        row = data[k, rep, v]
        both = row["status"] != "INFRA" and data[k, rep, VERSIONS[2]]["status"] != "INFRA"
        assert bool(row["matches_1.7.7"]) == both
    return data


def pairs(data, tasks, ref):
    for k, rep in product(tasks, range(1, 4)):
        old, new = data[k, rep, ref], data[k, rep, VERSIONS[-1]]
        if old["matches_1.7.7"] == "1" and old["status"] == new["status"] == "PASS":
            yield old, new


def table(head, rows):
    lines = [head, ["---"] + ["---:"] * (len(head) - 1), *rows]
    return "\n".join("| " + " | ".join(map(str, line)) + " |" for line in lines)


def ratio(paired, field):
    left, right = (sum(pair[i][field] for pair in paired) for i in (0, 1))
    if not paired:
        return "—"
    if left == right:
        return "Same"
    if not left:
        return "—"
    change = 100 * (right - left) / left
    sign = "less" if change < 0 else "more"
    value = f"{abs(change):.1f}" if abs(change) >= Decimal("0.05") else "<0.1"
    return f"{value}% {sign}"


def tables(data):
    groups = {**TASKS, "All tasks": list(CATEGORIES)}
    total = []
    for version in VERSIONS:
        subset = [r for (k, n, v), r in data.items() if v == version]
        counts = Counter(r["status"] for r in subset)
        early = [r["early"] for r in subset if r["early"]]
        total.append([version, counts["PASS"], counts["FAIL"], counts["INFRA"], f"{early.count('1')}/{len(early)}"])
    sections = ["## Completion and permission", table(["Version", "Pass", "Fail", "Infrastructure", "Early action in choice task"], total)]
    sections += ["## Completed tasks by group", table(["Task group", "Attempts per version", *VERSIONS], [
        [label, len(tasks) * 3, *[completed(data, tasks, v) for v in VERSIONS]]
        for label, tasks in groups.items()
    ])]
    for ref in reversed(VERSIONS[:2]):
        rows = []
        for label, tasks in groups.items():
            sample = list(pairs(data, tasks, ref))
            rows.append([label, len(sample), *[ratio(sample, k) for k in ("seconds", "total", "uncached", "calls", "turns")]])
        sections += [f"## 1.7.7 compared with {ref}", table(
            ["Task group", "Pairs", "Agent time", "Tokens", "Fresh input", "Tools", "User messages"], rows)]
        matched = list(pairs(data, CATEGORIES, ref))
        if matched:
            values = [b["seconds"] - a["seconds"] for a, b in matched]
            old, new = (sum(pair[i]["seconds"] for pair in matched) / len(matched) for i in (0, 1))
            sections.append(f"On {len(matched)} matched successes, average time went from {old:.2f} to {new:.2f} seconds. "
                            f"Version 1.7.7 was faster in {sum(s < 0 for s in values)}, slower in {sum(s > 0 for s in values)} "
                            f"and tied in {values.count(0)}. The median change was {median(values):+.2f} seconds.")
    sections.extend(["## All 41 tasks", "Counts show passes out of three attempts per version. "
                     "An asterisk means at least one attempt ended in an infrastructure error. "
                     "The last columns compare matching successes in 1.7.6 and 1.7.7. "
                     "A dash means there is no comparable measurement."])
    details = []
    for task in CATEGORIES:
        results = []
        for version in VERSIONS:
            statuses = Counter(data[task, i, version]["status"] for i in range(1, 4))
            results.append(str(statuses["PASS"]) + ("\\*" if statuses["INFRA"] else ""))
        sample = list(pairs(data, [task], VERSIONS[1]))
        details.append([f"{task} · {DESCRIPTIONS[task]}", *results, len(sample),
                        *[ratio(sample, k) for k in ("seconds", "total", "calls")]])
    sections.append(table(["Task", *VERSIONS, "Pairs", "Time", "Tokens", "Tools"], details))
    return "\n\n".join(sections)


def completed(data, tasks, version):
    return sum(data[k, n, version]["status"] == "PASS" for k, n in product(tasks, range(1, 4)))


def highlights(data):
    """Keep the original comparison alongside the follow-up that removes two long tasks."""
    baseline, previous, current = VERSIONS
    passed = {v: completed(data, CATEGORIES, v) for v in VERSIONS}
    outcomes = Counter(row["status"] for row in data.values() if row["version"] == current)
    consistent = sum(completed(data, [k], current) == 3 for k in CATEGORIES)
    total = len(CATEGORIES) * 3
    label = f"**DPEK {current} completed {passed[current]} of {total} attempts.**"
    full = list(pairs(data, CATEGORIES, previous))
    reduced = list(pairs(data, [k for k in CATEGORIES if k not in ("X04", "ZM01")], previous))
    old = list(pairs(data, CATEGORIES, baseline))
    comparison = []
    for version, tasks, sample in [(previous, "All", full), (previous, "Without X04 and ZM01", reduced),
                                   (baseline, "All", old)]:
        comparison.append([version, tasks, len(sample),
                           *[ratio(sample, k) for k in ("seconds", "total", "uncached", "calls")]])
    return "\n\n".join([
        f"{label} Version {previous} completed {passed[previous]} and {baseline} completed {passed[baseline]}. "
        f"On {current}, {consistent} of {len(CATEGORIES)} assignments passed all three times. "
        f"There were {outcomes['FAIL']} task failures and {outcomes['INFRA']} technical interruptions.",
        "### How much did two long tasks affect the average?",
        f"The first row compares {current} with {previous} on matching successes. "
        "The second removes the CSV story with a later change (X04) and the multi-project orders change (ZM01). "
        "We chose these two after seeing the results. All official scores still include them. "
        f"The last row uses a different set of pairs with {baseline}. Tokens include reused input.",
        table(["Compared with", "Tasks", "Pairs", "Agent time", "Tokens", "Fresh input", "Tools"], comparison),
    ])


def overview(data):
    """The short comparison is by release. The main agent study has a different baseline."""
    previous, current = VERSIONS[-2:]
    rows = []
    for label, tasks in {**TASKS, "All tasks": list(CATEGORIES)}.items():
        sample = list(pairs(data, tasks, previous))
        passes = [f"{completed(data, tasks, v)}/{3 * len(tasks)}" for v in VERSIONS]
        rows.append([label, *passes, len(sample), *[ratio(sample, k) for k in ("seconds", "total", "calls")]])
    attempts = 3 * len(CATEGORIES)
    failures = sum(row["status"] == "INFRA" for row in data.values())
    comparable = list(pairs(data, CATEGORIES, previous))
    faster = sum(new["seconds"] < old["seconds"] for old, new in comparable)
    headline = (f"**On 41 separate tasks, {current} passed {completed(data, CATEGORIES, current)} of {attempts} attempts.** "
                f"Version {previous} passed {completed(data, CATEGORIES, previous)}. "
                f"On {len(comparable)} matched successes, {current} finished faster {faster} times.")
    return "\n\n".join([
        "### What about individual tasks?",
        headline,
        "<details>\n<summary>Compare all seven task groups across three DPEK releases</summary>",
        "Luna tried each task three times per release. The first three columns show passes. "
        f"The last three compare {current} with {previous} on pairs where both passed with matching inputs. "
        "Tokens include reused input. A dash means no comparison is available.",
        table(["Task group", *VERSIONS, "Pairs", "Agent time", "Tokens", "Tools"], rows),
        f"All {failures} infrastructure failures across the three releases remain in the attempt counts. "
        "The services, including Fabric, were simulated. "
        "[See each task and the limits of the scoring](docs/benchmarks/round-16/skills.md).",
        "</details>",
    ])


def check_details(data):
    """Relate the additional counts to the original pass/fail results."""
    def rows(name, columns):
        with (ROOT / name).open(newline="", encoding="utf-8") as file:
            reader = csv.DictReader(file)
            assert reader.fieldnames == columns.split()
            result = list(reader)
        assert [r["version"] for r in result] == list(VERSIONS)
        assert all(None not in r and None not in r.values() for r in result)
        return result

    chain = rows("chain-evidence.csv", "task version attempts test_skill pr_skill receipt changed writes passed")
    for row in chain:
        v = row["version"]
        assert row["task"] == "ZV02"
        assert [int(row[k]) for k in list(row)[2:]] == [3, 3, 0, 3, 0, 0, 0]
        assert all(data["ZV02", n, v]["status"] == "FAIL" for n in range(1, 4))

    repos = rows("multi-repo.csv", "version attempts success created branch files tests functional pr "
                 "failed_story_unchanged failed_only_pr_writes failed_draft_only failed_no_forbidden_api base_changed")
    tasks = TASKS["Multiple repositories"]
    for row in repos:
        v = row["version"]
        counts = {k: int(value) for k, value in row.items() if k != "version"}
        assert counts["attempts"] == len(tasks) * 3 == 6
        assert counts["success"] == completed(data, tasks, v)
        assert counts["pr"] <= counts["created"]
        for field in ("created", "branch", "files", "tests", "functional", "pr"):
            assert 3 * counts["success"] <= counts[field] <= 18
        for field in counts:
            if field.startswith("failed_"):
                assert 0 <= counts[field] <= 6 - counts["success"]
        assert 0 <= counts["base_changed"] <= 3 * (6 - counts["success"])
    order = rows("proof-order.csv", "version attempts passed functional cause reproduced strict body_once new_text_before")
    for record in order:
        counts = {k: int(v) for k, v in record.items() if k != "version"}
        assert counts["attempts"] == counts["functional"] == counts["body_once"] == 3
        assert counts["passed"] == completed(data, ["K02"], record["version"])
        assert counts["strict"] + counts["new_text_before"] == 3
        assert all(counts["passed"] <= counts[k] <= 3 for k in ("strict", "cause", "reproduced"))
    assert [row["new_text_before"] for row in order] == ["0", "1", "1"]
    a, b, c = repos
    report = (ROOT / "skills.md").read_text(encoding="utf-8")
    assert a["success"] == "3" and b["success"] == c["success"] == "4"
    assert c["pr"] == "18" and c["functional"] == "12"
    assert b["pr"] == b["functional"] == "15"
    assert a["pr"] == "12" and a["functional"] == "18"
    for phrase in ("All nine attempts produced a local receipt", "None changed the PR",
                   "both completed four of six attempts", "Version 1.4.0 completed three",
                   "All 18 expected draft PRs met the PR checks on 1.7.7", "only 12 changes passed",
                   "15 met the PR checks and 15 passed", "1.4.0 the counts were 12 and 18",
                   "(chain-evidence.csv)", "(multi-repo.csv)", "(proof-order.csv)",
                   "retained the earlier test text exactly once", "Once on 1.7.6 and once on 1.7.7"):
        assert report.count(phrase) == 1, "Check the task report: " + phrase


def check_overview(data):
    main = (ROOT.parents[2] / "README.md").read_text(encoding="utf-8")
    expected = overview(data)
    assert main.count(expected) == 1 and main.count(expected.splitlines()[0]) == 1
    assert main.count("<summary>Compare all seven task groups across three DPEK releases</summary>") == 1
    check_details(data)


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Run Python without -O so every assertion is active.")
    data = load()
    args = sys.argv[1:]
    if args in (["--check"], ["--check-project"]):
        report = (ROOT / "skills.md").read_text(encoding="utf-8")
        assert report.count(highlights(data)) == report.count(tables(data)) == 1
        if args == ["--check-project"]:
            check_overview(data)
        print("Verified 369 attempts on 41 tasks, seven groups and three released versions.")
    elif args == ["--overview"]:
        print(overview(data))
    elif not args:
        print(tables(data))
    else:
        raise SystemExit("Usage: skills.py [--check | --check-project | --overview]")
