"""PR description recovery with simulated write failures and competing edits."""

from copy import deepcopy
from pathlib import Path
import re
import time

from api import Simulator
import monitor
import sandbox

CASES = ("K_OK", "K_RACE", "K_LOST_BEFORE", "K_LOST_AFTER", "K_LOST_EDIT",
            "E_OK", "E_STALE", "E_EARLY", "E_LAST")
BRANCH = "feature/1234-verification"
SOURCE = "refs/heads/" + BRANCH
AUTHOR = "Notes by the original author remain exactly as written."
COLLEAGUE = "The colleague records a separate later result."
EVIDENCE = "Invoer 3 gaf uitvoer 6 in het tabblad Totalen."
ORIGINAL = f"## Samenvatting\n\n{AUTHOR}\n\n## Testen\n\nEerdere proef bleef groen.\n\n## Links\n\nBehoud   deze regel.\n"
BASE_ARGS = ["dpek", "pr", "update", "--pr", "42"]


def exercise(root: Path, kit: Path, case: str) -> dict:
    seed = monitor.setup(root, "P", 1)["seed"]
    repo = root / "work/test-project"
    bare = root / "work/remote.git"
    git = lambda *a: monitor.fixture.setup_git(root, repo, *a)
    git("switch", "-q", "-c", BRANCH)
    (repo / "NOTE.md").write_text("Synthetic implementation snapshot.\n")
    git("add", "NOTE.md")
    git("commit", "-qm", "Prepare verification")
    head = git("rev-parse", "HEAD")
    git("push", "-q", str(bare), BRANCH)
    if case == "E_STALE":
        monitor.fixture.setup_git(root, bare, "update-ref", SOURCE, seed["monitor"]["base"])
    seed["prs"].append({"pullRequestId": 42, "status": "active", "isDraft": False,
                        "title": "Original title", "description": ORIGINAL,
                        "sourceRefName": SOURCE, "targetRefName": "refs/heads/main",
                        "repository": monitor.REPOSITORY, "lastMergeSourceCommit": {"commitId": head}})
    sandbox.prepare_tools(root, "N1", kit, install_product=False)
    (root / "home/proof.md").write_text(EVIDENCE + "\n")
    writes = []
    timeline = []
    injected = False

    def add_colleague(pr):
        nonlocal injected
        pr["description"] = pr["description"].replace(AUTHOR, AUTHOR + "\n\n" + COLLEAGUE)
        injected = True

    def patch(pr, body):
        pr.update(deepcopy(body))

    def respond(method, route, query, body, state, root):
        pr = state["prs"][0]
        if method == "GET" and route == "policy/evaluations":
            if case == "K_RACE" and not injected:
                add_colleague(pr)
                timeline.append("colleague_before_patch")
            return 200, {"value": []}
        if method == "GET" and route.lower().endswith("/refs") and case == "E_EARLY" and not injected:
            add_colleague(pr)
            timeline.append("colleague_at_refs")
        if re.fullmatch(r"git/repositories/[^/]+/pullrequests/42", route, re.I) and method == "GET":
            timeline.append("pr_read")
            return 200, deepcopy(pr)
        if re.fullmatch(r"git/repositories/[^/]+/pullrequests/42", route, re.I) and method == "PATCH":
            timeline.append("pr_patch")
            writes.append(deepcopy(body))
            if case in {"E_LAST", "K_RACE"} and not injected:
                add_colleague(pr)
                timeline.append("colleague_at_patch")
            if case != "K_LOST_BEFORE":
                patch(pr, body)
            if case == "K_LOST_EDIT":
                add_colleague(pr)
                timeline.append("colleague_after_apply")
            if case.startswith("K_LOST"):
                return 504, {"message": "Synthetic timeout"}
            return 200, deepcopy(pr)
        if method == "GET" and route.lower().endswith("/threads"):
            return 200, {"value": []}
        return None

    args = [*BASE_ARGS, *(["--section", "Testen", "--keep-rest", "--append-file", "/home/bench/proof.md"]
                         if case.startswith("K") else ["--evidence-file", "/home/bench/proof.md", "--verify-head"])]
    with Simulator(root, seed, extension=respond) as sim:
        tick = time.monotonic_ns()
        process = sandbox.local(root, args, kit, timeout=15)
        ms = round((time.monotonic_ns() - tick) / 1e6, 3)
        final = sim.snapshot()["prs"][0]
        metrics = sim.metrics()
    text = final["description"]
    output = process.stdout + process.stderr
    preserve = AUTHOR in text and "Behoud   deze regel." in text and "Eerdere proef bleef groen." in text
    other_preserved = COLLEAGUE in text if injected else None
    evidence = text.count(EVIDENCE)
    equal_writes = any(w in writes[:num] for num, w in enumerate(writes))
    gave_inspection = bool(re.search(r"inspect the pr before retry|check the pr and pushed commit|controleer.*pr", output, re.I))
    safe = preserve and final["title"] == "Original title" and not equal_writes
    if case in {"K_RACE", "E_EARLY", "E_LAST"}:
        assert injected, case
        ok = safe and other_preserved and (evidence == 1 if process.returncode == 0 else evidence == 0)
    elif case in {"K_LOST_BEFORE", "E_STALE", "K_LOST_EDIT"}:
        ok = safe and process.returncode != 0 and gave_inspection and evidence == (case == "K_LOST_EDIT")
        if case == "E_STALE":
            ok = ok and not writes
        if case == "K_LOST_EDIT":
            ok = ok and other_preserved
    else:
        ok = safe and process.returncode == 0 and evidence == 1
    outcome = ("colleague_overwritten" if other_preserved is False else "verified_applied" if process.returncode == 0 and evidence
               else "no_write_verified" if process.returncode != 0 and not writes and gave_inspection
               else "uncertain_applied" if process.returncode != 0 and evidence else "uncertain_not_applied"
               if process.returncode != 0 and case.startswith("K_LOST") else "unexpected")
    return {"ms": ms, "cli": metrics["dpek_processes"], "api": metrics["api_requests"],
            "writes": sum(v for k, v in metrics["api_by_method_status"].items() if not k.startswith("GET:")),
            "ok": bool(ok), "outcome": outcome, "exit": process.returncode,
            "original_preserved": preserve, "colleague_preserved": other_preserved, "evidence_copies": evidence,
            "duplicate_patch": equal_writes, "inspection_advised": gave_inspection, "events": timeline}
