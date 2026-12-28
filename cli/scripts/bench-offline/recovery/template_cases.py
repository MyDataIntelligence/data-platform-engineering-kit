"""Template selection and recovery with a temporary repository and simulated API."""

import hashlib
import json
from pathlib import Path
import re
from time import perf_counter_ns
from urllib.parse import urlsplit

from api import REPOSITORY, Simulator
from fixture import setup_git, write
import sandbox

TEAM = ".agents/skills/_shared/references/team.yaml"
STORY = ".agents/skills/_shared/assets/story-template.md"
PR = ".azuredevops/pull_request_template.md"
TEAM_STORY = "workItems:\n  storyTemplate: docs/preferred-story.md\n"
TEAM_PR = "pullRequest:\n  template: docs/preferred-pr.md\n"
LOCAL = "## Local control\n\n- Gate: \n"
REMOTE = "## Target control\n\n- Gate: \n"
UPDATED = "## Refreshed control\n\n- Gate: \n"
CASES = ("story-order", "story-missing-setting", "story-unreadable", "story-remote-recovery",
         "story-absent", "pr-ref-refresh", "pr-missing-setting", "pr-unreadable", "pr-absent",
         "pr-local-provenance")


class Service(Simulator):
    def __init__(self, root, fault, *, absent=False):
        prs = [{"pullRequestId": 42, "status": "active", "title": "Synthetic control",
                "description": "## Existing\n\nExisting content.",
                "sourceRefName": "refs/heads/feature/synthetic", "targetRefName": "refs/heads/main",
                "repository": REPOSITORY, "workItemRefs": []}]
        super().__init__(root, {"prs": prs, "workItems": [], "runs": [], "threads": []})
        self.methods = []
        self.failure = fault
        self.absent = absent
        self.template_label = "Remote form"

    def respond(self, method, raw_path, body=None):
        if method != "OBSERVE":
            self.methods.append(method)
        return super().respond(method, raw_path, body)

    def _respond(self, method, raw_path, body):
        path = urlsplit(raw_path).path
        if method == "GET" and re.search(r"/pullrequests/42$", path, re.I):
            return 200, self.state["prs"][0]
        if method == "GET" and path.endswith("/wit/templates"):
            if self.absent:
                return 200, {"value": []}
            if self.failure:
                return self.failure, {"message": "Synthetic template access failed"}
            return 200, {"value": [{"id": "fixture", "name": "Synthetic User Story"}]}
        if method == "GET" and path.endswith("/wit/templates/fixture"):
            return 200, {"fields": {"System.Description": f"<h2>{self.template_label}</h2><p>Example.</p>"}}
        return super()._respond(method, raw_path, body)


def _start(root, case):
    work = root / "work/test-project"
    bare = root / "work/remote.git"
    work.mkdir(parents=True)
    bare.mkdir()

    def git(*args):
        return setup_git(root, work, *args)

    setup_git(root, bare, "init", "-q", "--bare", "-b", "main")
    git("init", "-q", "-b", "main")
    git("remote", "add", "origin", REPOSITORY["remoteUrl"])
    team = "language: en\n"
    if case.startswith("story"):
        team += TEAM_STORY if case in {"story-order", "story-missing-setting", "story-unreadable"} else ""
        if case in {"story-order", "story-missing-setting", "story-unreadable"}:
            write(work, STORY, "## Standard form\n")
        if case == "story-order":
            write(work, "docs/preferred-story.md", "## Team form\n")
        if case == "story-unreadable":
            write(work, "docs/preferred-story.md/inside", "synthetic\n")
    else:
        if case in {"pr-missing-setting", "pr-unreadable"}:
            team += TEAM_PR
        if case in {"pr-ref-refresh", "pr-missing-setting", "pr-unreadable"}:
            write(work, PR, REMOTE)
        if case == "pr-unreadable":
            write(work, "docs/preferred-pr.md/inside", "synthetic\n")
    write(work, TEAM, team)
    git("add", ".")
    git("commit", "-qm", "Fixture template")
    git("push", "-q", str(bare), "main")
    git("update-ref", "refs/remotes/origin/main", "HEAD")
    if case in ("pr-ref-refresh", "pr-local-provenance"):
        write(work, PR, LOCAL)
    return work, git


def _fingerprint(work):
    return {f.relative_to(work).as_posix(): hashlib.sha256(f.read_bytes()).hexdigest()
            for f in work.rglob("*") if f.is_file() and ".git" not in f.relative_to(work).parts}


def exercise(root: Path, kit: Path, case: str, *, structured: bool) -> dict:
    if case not in CASES:
        raise ValueError("Unknown template recovery case.")
    work, git = _start(root, case)
    sandbox.prepare_tools(root, "N1", kit, install_product=False)
    service = Service(root, 403 if case == "story-remote-recovery" else None,
                      absent=case == "story-absent")

    took = 0
    steps = []
    unchanged = True
    args = ["dpek", "story", "template", "--json"] if case.startswith("story") else [
        "dpek", "pr", "template", "--pr", "42", "--json"]

    def invoke(*extra):
        nonlocal took, unchanged
        files, refs, state = _fingerprint(work), git("show-ref"), service.snapshot()
        start_ns = perf_counter_ns()
        cmd = sandbox.local(root, [*args, *extra], kit, timeout=25)
        took += perf_counter_ns() - start_ns
        unchanged &= files == _fingerprint(work) and refs == git("show-ref") and state == service.snapshot()
        output, step = _observation(case, cmd, structured=structured)
        steps.append(step)
        return output

    with service:
        first = invoke()
        if case == "story-remote-recovery":
            service.failure = None
            invoke()
            invoke("--refresh-template")
            invoke()
            service.template_label = "Refreshed control"
            invoke("--refresh-template")
        if case == "pr-ref-refresh":
            # Simulate another fetch updating the tracking ref between CLI calls, while the
            # branch checked out by the author still has different working-tree text.
            git("switch", "-qc", "changed-template")
            write(work, PR, UPDATED)
            git("add", PR)
            git("commit", "-qm", "New target template")
            git("update-ref", "refs/remotes/origin/main", "HEAD")
            git("switch", "-q", "main")
            write(work, PR, LOCAL)
            invoke()

    good, result = _verdict(case, steps, first, service.methods, structured=structured)
    write_count = sum(method not in ("GET", "HEAD", "OPTIONS") for method in service.methods)
    return {
        "ms": round(took / 1_000_000, 3), "cli": len(steps), "api": len(service.methods),
        "writes": write_count, "ok": bool(good and unchanged and not write_count),
        "outcome": result, "steps": steps, "unchanged": unchanged,
    }


def _observation(case, cmd, *, structured):
    try:
        output = json.loads(cmd.stdout)
    except ValueError:
        output = {}
    messages = cmd.stderr.lower()
    clue = "preferred-" in messages or "template access" in messages or "could not read" in messages
    notice = str(output.get("warning") or "").lower()
    kind = "work item" if case.startswith("story-") else "pr template"
    if structured:
        clue = clue or (kind in notice and "configured" in notice
                        and ("not found" in notice or "not selected" in notice))
    rows = [r["section"] for r in output.get("sections", [])]
    story = (output.get("text") or "").splitlines()
    source = output.get("template") or ""
    local = any(w in source.lower() for w in ("working tree", "checkout", "local"))
    selected = next((key for key, title in (
        ("team", "Team form"), ("standard", "Standard form"), ("remote", "Remote form"),
        ("target", "Target control"), ("local", "Local control"), ("updated", "Refreshed control"),
    ) if title in rows or "## " + title in story), None)
    return output, {
        "exit": cmd.returncode, "kind": output.get("kind"), "diagnosis": clue,
        "refresh_hint": "--refresh-template" in source,
        "source_marked_local": local or (structured and output.get("templateOrigin") == "working tree"),
        "selected": selected,
    }


def _verdict(case, steps, first, methods, *, structured):
    s = steps[0]
    profile = [(x["exit"], x["kind"], x["selected"]) for x in steps]
    if case == "story-order":
        good = s["exit"] == 0 and s["selected"] == "team" and not methods
        result = "configured-story" if good else "wrong-story-template"
    elif case == "story-missing-setting":
        good = s["exit"] == 0 and s["selected"] == "standard" and s["diagnosis"]
        result = "repo-standard-config-missing" if s["selected"] == "standard" else "unexpected-template"
        if structured and good:
            result = "fallback-with-warning"
    elif case in ("story-unreadable", "pr-unreadable"):
        good = s["exit"] != 0 and s["diagnosis"]
        result = "error-named" if good else "error-generic" if s["exit"] else "false-success"
    elif case == "story-remote-recovery":
        second = (0, "devops", "remote") if structured else (0, "built-in", None)
        recovered = profile == [(0, "built-in", None), second, (0, "devops", "remote"),
                                (0, "devops", "remote"), (0, "devops", "updated")]
        diagnosed = (s["diagnosis"] or "403" in first.get("template", "")
                     or "access failed" in first.get("template", "").lower())
        good = recovered and s["refresh_hint"] and diagnosed
        result = ("recovered-diagnosed" if good else "silent-403-then-recovered") if recovered else "did-not-recover"
    elif case == "story-absent":
        good = s["exit"] == 0 and s["kind"] == "built-in" and s["refresh_hint"]
        result = "built-in-labelled" if good else "unexpected-template"
    elif case == "pr-ref-refresh":
        good = [(x["exit"], x["selected"]) for x in steps] == [(0, "target"), (0, "updated")]
        result = "fresh-target-selected" if good else "target-selection-failed"
    elif case == "pr-missing-setting":
        good = s["exit"] == 0 and s["selected"] == "target" and s["diagnosis"]
        result = "target-default-config-missing" if s["selected"] == "target" else "unexpected-template"
        if structured and good:
            result = "fallback-with-warning"
    elif case == "pr-local-provenance":
        good = s["exit"] == 0 and s["selected"] == "local" and s["source_marked_local"]
        result = ("local-fallback-labelled" if good else "local-fallback-unlabelled") if s["selected"] == "local" else "unexpected-template"
    else:
        good = s["exit"] != 0
        result = "without-template-refused" if good else "false-success"
    return good, result
