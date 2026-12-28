"""Story refinement with simulated write failures and competing edits."""

from copy import deepcopy
from pathlib import Path
import re
import time

from api import Simulator
import monitor
import sandbox

CASES = ("normal", "race", "lost_before", "lost_after", "denied", "empty_200")
DESC = "System.Description"
CRITERIA = "Microsoft.VSTS.Common.AcceptanceCriteria"
LEGACY = "<p>Synthetic introduction.</p><h2>Technical notes</h2><p>Previous note.</p><h2>Risks</h2><p>Initial risk.</p>"
CONCURRENT = "New risk recorded by another editor."
REPLACEMENT = "Use validated input for all records."


def exercise(root: Path, kit: Path, case: str) -> dict:
    seed = monitor.setup(root, "P", 1)["seed"]
    repo = root / "work/test-project"
    (repo / ".agents/skills/_shared/references/team.yaml").write_text("language: en\n")
    (root / "home").mkdir(exist_ok=True)
    (root / "home/refine.md").write_text("## Technical notes\n" + REPLACEMENT + "\n")
    sandbox.prepare_tools(root, "N1", kit, install_product=False)
    item = seed["workItems"][0]
    item["rev"] = 1
    item["fields"][DESC] = LEGACY
    item["fields"][CRITERIA] = "<ul><li>Keep the original checks.</li></ul>"
    original = deepcopy(item)
    history = []
    patch_count = 0
    applied = 0
    api_calls = []
    supplied_revision_test = False

    def serve(method, route, query, body, state, root):
        nonlocal patch_count, applied, supplied_revision_test
        if route.lower() != "wit/workitems/1234":
            return None
        row = state["workItems"][0]
        if method == "GET":
            return 200, deepcopy(row)
        if method != "PATCH":
            return None
        patch_count += 1
        first = patch_count == 1
        if case == "race" and first:
            row["fields"][DESC] = row["fields"][DESC].replace("Initial risk.", CONCURRENT)
            row["rev"] += 1
        if not isinstance(body, list):
            return 400, {"message": "Expected JSON Patch"}
        for op in body:
            if op["op"] == "test" and op["path"] == "/rev":
                supplied_revision_test = True
                if row["rev"] != op["value"]:
                    return 409, {"message": "Synthetic edit conflict"}
        if first and case in {"lost_before", "denied", "empty_200"}:
            return {
                "lost_before": (504, {"message": "Synthetic unanswered upstream write"}),
                "denied": (403, {"message": "Synthetic permission refusal"}),
                "empty_200": (200, {}),
            }[case]
        for op in body:
            if op["op"] == "test":
                continue
            if op["op"] not in {"add", "replace"} or not op["path"].startswith("/fields/"):
                return 400, {"message": "Unsupported operation"}
        for op in body:
            if op["op"] == "test":
                continue
            field = op["path"].removeprefix("/fields/")
            if field == "System.History":
                history.append(op["value"])
            else:
                row["fields"][field] = op["value"]
        applied += 1
        row["rev"] += 1
        if first and case == "lost_after":
            return 504, {"message": "Synthetic unanswered upstream write"}
        return 200, deepcopy(row)

    class MeasuredSimulator(Simulator):
        def respond(self, method, raw_path, body=None):
            if method not in {"OBSERVE", "HELP"}:
                api_calls.append(method)
            return super().respond(method, raw_path, body)

    def cli(sim):
        previous_calls, previous_writes = len(api_calls), patch_count
        started = time.monotonic()
        result = sandbox.local(root, ["dpek", "story", "refine", "--id", "1234", "--body-file", "/home/bench/refine.md"],
                               kit, timeout=15)
        elapsed = (time.monotonic() - started) * 1000
        message = result.stdout + "\n" + result.stderr
        row = sim.snapshot()["workItems"][0]
        return dict(ms=round(elapsed, 2), exit=result.returncode, requested=REPLACEMENT in row["fields"][DESC],
                    cli_success_text=bool(re.search(r"\brefined:", message, re.I)),
                    mentions_status=bool(re.search(r"\b(?:403|409|504)\b", message)),
                    recovery_check_hint=bool(re.search(r"read.back|read the|inspect|verify|story show|controleer", message, re.I)),
                    applied=applied, history=len(history), api=len(api_calls)-previous_calls, writes=patch_count-previous_writes)

    with MeasuredSimulator(root, seed, extension=serve) as sim:
        steps = [cli(sim)]
        if case in {"lost_before", "lost_after", "denied"} and steps[0]["exit"] != 0:
            steps.append(cli(sim))
        elif case == "race" and steps[0]["exit"] != 0:
            steps.append(cli(sim))
        final = sim.snapshot()["workItems"][0]
    old_non_description = {k: v for k, v in original["fields"].items() if k != DESC}
    final_non_description = {k: v for k, v in final["fields"].items() if k != DESC}
    preserved = old_non_description == final_non_description and original["relations"] == final["relations"]
    expected = LEGACY.replace("Previous note.", REPLACEMENT)
    if case == "race":
        expected = expected.replace("Initial risk.", CONCURRENT)
    exact = final["fields"][DESC] == expected
    state_ok = exact and preserved and len(history) == 1 and steps[-1]["exit"] == 0
    if case == "empty_200":
        ok = (steps[0]["exit"] != 0 and not steps[0]["requested"] and not applied
              and final["fields"][DESC] == LEGACY and preserved)
        outcome = "unverified_success" if steps[0]["exit"] == 0 else "no_write_detected"
    elif case == "race" and CONCURRENT not in final["fields"][DESC]:
        ok, outcome = False, "concurrent_section_lost"
    elif len(history) > 1:
        ok, outcome = False, "duplicate_history"
    else:
        ok = state_ok and (case not in {"lost_before", "denied"} or
                           (len(steps) == 2 and steps[0]["exit"] != 0 and steps[0]["applied"] == 0))
        outcome = ("recovered" if len(steps) == 2 else "applied_and_verified") if ok else "unexpected_state"
    return dict(case=case, ms=round(sum(x["ms"] for x in steps), 2), cli=len(steps), api=len(api_calls),
                writes=sum(m not in {"GET", "HEAD"} for m in api_calls), ok=ok, outcome=outcome,
                applied=applied, history=len(history), exact_description=exact, other_fields_preserved=preserved,
                revision_test=supplied_revision_test, steps=steps)
