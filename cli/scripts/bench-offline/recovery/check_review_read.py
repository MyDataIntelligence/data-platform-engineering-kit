"""Compare reading a review again with reusing a complete, current review before three authorized replies."""
import argparse
from copy import deepcopy
import hashlib
import json
import math
from pathlib import Path
import re
from statistics import mean
import subprocess
import sys
import tempfile
import time

from check_replies import CLI, IDS, OWNER, THREADS, answer, change, comment, initial, notice
import fixture
import monitor
import sandbox
from api import REPOSITORY, Simulator, listing
from run import kit_info

CASES = ("two", "long", "before", "closed")
SOURCE, MERGE = "refs/heads/topic", "refs/pull/42/merge"
AUTHOR = "Synthetic Reviewer"
COMMANDS = {
    "wait": ["dpek", "wait", "--pr", "42", "--review", "--json"],
    "get": ["dpek", "comments", "get", "--pr", "42", "--json"],
    "reply": ["dpek", "comments", "reply", "--pr", "42", "--replies-file", "../replies.yaml", "--json"],
}
READ = {"GET:git/pullrequests:200": 1, "GET:git/threads:200": 1}
WAIT = READ | {"GET:git/refs:200": 1, "GET:build/builds:200": 2, "GET:policy/evaluations:200": 1}
REPLY = READ | {"GET:git/threads:200": 6, "POST:git/threads:200": 3, "PATCH:git/threads:200": 3}


def schedule(repeat, delay):
    for rep in range(1, repeat + 1):
        first = (rep % 2 == 0) != bool(delay)
        for reuse in (first, not first):
            yield "stable", reuse, rep
    for case in CASES:
        yield case, True, 1


def steps(case, reuse):
    if case == "closed":
        return ["wait"]
    if case in ("two", "long"):
        return ["wait", "get"]
    return ["wait", "reply"] if reuse else ["wait", "get", "reply"]


def feedback(threads):
    change(threads)
    threads[8]["comments"][-1]["author"]["displayName"] = AUTHOR


def discussions(case, final=False):
    threads = {i: dict(id=i, status="fixed" if case == "closed" else "active", comments=[initial(i)]) for i in IDS}
    for t in threads.values():
        t["comments"][0]["author"]["displayName"] = AUTHOR
    if case == "two" or (final and case == "before"):
        feedback(threads)
    if case == "long":
        threads[8]["comments"][0]["content"] += " Include the empty export." * 45 + " Keep its header."
    if final and case == "stable":
        for i, t in threads.items():
            t["comments"].append(comment(2, OWNER, answer(i)))
            t["status"] = "fixed"
    return threads


def digest(data):
    return hashlib.sha256(json.dumps(data, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def receipt(name, result):
    """Keep only well-formed references and a digest. Malformed output must leave visible counters."""
    refs = []
    if result.returncode:
        text = result.stdout + result.stderr
        data = {"changed": "thread 8 changed" in text and notice(text, "before", True)}
    else:
        try:
            data = json.loads(result.stdout)
            if name == "wait":
                data.pop("outcome", None)
            if name != "reply":
                items = (data["review"] if name == "wait" else data)["threads"]
                refs = [t["replyRef"] for i, t in zip(IDS, items)
                        if re.fullmatch(rf"{i}@[a-f0-9]{{12}}", t.get("replyRef", ""))]
        except (ValueError, KeyError, TypeError, AttributeError):
            return [], None
    return refs, digest(data)


def expected(case, name, head, refs):
    """The CLI supplies the references. Check the text and author against the original fixture."""
    if name == "reply":
        return {"changed": True} if case == "before" else {"pr": 42, "replied": list(IDS)}
    more = name == "wait" and case in ("two", "long")
    items = []
    for i, thread in discussions(case).items():
        if thread["status"] != "active":
            continue
        comments = [dict(id=c["id"], text=c["content"], author=c["author"]["displayName"]) for c in thread["comments"]]
        point = dict(threadId=i)
        if not more:
            point["replyRef"] = refs[len(items)]
        if name == "get":
            point.update(status="active", comments=comments)
        else:
            text = comments[-1]["text"]
            point.update(author=AUTHOR, comments=len(comments), text=text[:359] + "…" if len(text) > 360 else text)
        items.append(point)
    if name == "get":
        return dict(pr=42, threads=items)
    review = dict(pr=42, status="active", draft=False, head=head, pipeline="succeeded",
                  runs=[dict(id=101, state="succeeded")], open=len(items), threads=items)
    if more:
        review["more"] = "dpek comments get --pr 42"
    return dict(done=True, what="PR !42", failed=False, review=review)


def valid_step(step, case, head):
    name, refs = step["name"], step["refs"]
    refused = name == "reply" and case == "before"
    routes = WAIT if name == "wait" else REPLY if name == "reply" and not refused else READ
    complete = name == "get" or (name == "wait" and case in ("stable", "before"))
    if complete:
        if len(refs) != len(IDS) or not all(re.fullmatch(rf"{i}@[0-9a-f]{{12}}", ref) for i, ref in zip(IDS, refs)):
            return False
    elif refs != []:
        return False
    return (all(type(step[k]) is int and step[k] >= 0 for k in ("exit", "starts", "calls", "stdout", "stderr"))
            and step["exit"] == int(refused) and step["starts"] == 1 and step["stdout"] + step["stderr"] > 0
            and (refused or not step["stderr"]) and step["calls"] == sum(routes.values())
            and step["routes"] == routes and all(type(n) is int for n in step["routes"].values())
            and step["result"] == digest(expected(case, name, head, refs)))


def check(row):
    try:
        return "error" not in row and verified(row)
    except (KeyError, TypeError, ValueError, IndexError, OverflowError):
        return False


def verified(row):
    case, head, trace = row["case"], row["head"], row["steps"]
    if (case not in ("stable", *CASES) or type(row["reuse"]) is not bool
            or any(type(row[k]) is not int for k in ("cli_starts", "calls", "rep", "delay"))
            or not re.fullmatch("[0-9a-f]{40}", head) or head == "0"*40 or row["branch"] != SOURCE
            or row["build_refs"] != [MERGE, SOURCE] or row["clean"] is not True
            or [s["name"] for s in trace] != steps(case, row["reuse"])
            or not all(valid_step(s, case, head) for s in trace)):
        return False
    if trace[-1]["name"] == "reply":
        if not row["used_refs"] == trace[0]["refs"] == trace[-2]["refs"]:
            return False
    elif "used_refs" in row:
        return False
    if case == "stable":
        times = [s["ms"] for s in trace]
        if not all(type(v) in (float, int) and math.isfinite(v) and v > 0 for v in [row["total_ms"], *times]):
            return False
        if sum(times) > row["total_ms"]:
            return False
    elif "total_ms" in row or any("ms" in s for s in trace):
        return False
    writes = [op for i in IDS for op in (f"post-{i}", f"close-{i}")] if case == "stable" else []
    return (row["writes"] == writes and row["posted"] == (list(IDS) if case == "stable" else [])
            and row["fixed"] == (list(IDS) if case in ("closed", "stable") else [])
            and row["final"] == digest(discussions(case, final=True))
            and row["cli_starts"] == len(trace) and row["calls"] == sum(s["calls"] for s in trace))


def summary(rows, repeat, delay):
    planned = list(schedule(repeat, delay))
    if (len(rows) != len(planned) or any(type(r["rep"]) is not int or type(r["delay"]) is not int
            or r["delay"] != delay or (r["case"], r["reuse"], r["rep"]) != key
            for r, key in zip(rows, planned))):
        raise ValueError("Incomplete or reordered comparison")
    for row in rows:
        row["ok"] = check(row)
    paired, differences = [], []
    for i in range(0, 2 * repeat, 2):
        a, b = rows[i:i+2]
        extra, reuse = (b, a) if a["reuse"] else (a, b)
        if (extra["ok"] and reuse["ok"] and extra["head"] == reuse["head"]
                and extra["steps"][0]["result"] == reuse["steps"][0]["result"]):
            paired.append((extra, reuse))
            differences.append(reuse["total_ms"] - extra["total_ms"])
        else:
            differences.append(None)
    means = None
    if paired:
        means = {name: {k: mean(r[k] for r in group) for k in ("total_ms", "cli_starts", "calls")}
                 for name, group in zip(("extra", "reuse"), zip(*paired))}
    return dict(ok=len(paired) == repeat and all(r["ok"] for r in rows), means=means, delta_ms=differences,
                paired=len(paired), dropped=repeat - len(paired),
                slower=sum(d is not None and d > 0 for d in differences))


def prepare(root, kit):
    seed = monitor.setup(root, "P", 1)["seed"]
    repo, remote = root / "work/test-project", root / "work/remote.git"
    fixture.setup_git(root, repo, "checkout", "-qb", "topic")
    fixture.write(repo, "review.txt", "Synthetic change for review.\n")
    fixture.setup_git(root, repo, "add", "review.txt")
    fixture.setup_git(root, repo, "commit", "-qm", "Prepare synthetic review")
    fixture.setup_git(root, remote, "fetch", "-q", str(repo), "topic:refs/heads/topic")
    branch = fixture.setup_git(root, repo, "symbolic-ref", "HEAD")
    head = fixture.setup_git(root, remote, "rev-parse", SOURCE)
    local = fixture.setup_git(root, repo, "rev-parse", "HEAD")
    if branch != SOURCE or head != local or head == seed["monitor"]["base"]:
        raise ValueError("Wrong source branch or revision")
    seed["prs"] = [dict(pullRequestId=42, status="active", isDraft=False, sourceRefName=branch,
                        targetRefName="refs/heads/main", lastMergeSourceCommit={"commitId": head})]
    sandbox.prepare_tools(root, "N1", kit, install_product=False)
    return repo, seed, branch, head


def exercise(root, kit, row):
    repo, seed, branch, head = prepare(root, kit)
    case, delay = row["case"], row["delay"]
    timed = case == "stable"
    threads = discussions(case)
    path = "git/repositories/" + REPOSITORY["name"]
    row.update(head=head, branch=branch, build_refs=[], writes=[])
    build = dict(id=101, buildNumber="101", status="completed", result="succeeded", definition=monitor.DEFINITION,
                 repository=REPOSITORY, sourceBranch=branch, sourceVersion=head, reason="individualCI")

    def serve(method, route, query, body, state, work):
        if method == "GET":
            if route == path + "/pullrequests/42":
                return None  # The simulator serves the seeded PR and repository identity.
            if route == path + THREADS:
                return 200, listing(deepcopy(list(threads.values())))
            if route == path + "/refs" and query.get("filter") == ["heads/topic"]:
                return 200, listing([dict(name=branch, objectId=head)])
            if (route == "build/builds" and monitor._build_scope(query)
                    and query.get("branchName") in ([MERGE], [SOURCE])):
                source = query["branchName"][0]
                row["build_refs"].append(source)
                return 200, listing([build] if source == branch else [])
            if route == "policy/evaluations" and monitor._policy_scope(query):
                return 200, listing([])
            return 404, {}
        if name == "reply":
            for i, t in threads.items():
                target = f"{path}{THREADS}/{i}"
                if method == "POST" and route == target + "/comments" and body == {
                        "content": answer(i), "parentCommentId": 1, "commentType": "text"}:
                    row["writes"].append(f"post-{i}")
                    reply = comment(len(t["comments"]) + 1, OWNER, body["content"])
                    t["comments"].append(reply)
                    return 200, deepcopy(reply)
                if method == "PATCH" and route == target and body == {"status": "fixed"}:
                    row["writes"].append(f"close-{i}")
                    t["status"] = "fixed"
                    return 200, deepcopy(t)
        return 403, {}

    class Delayed(Simulator):
        def respond(self, method, raw_path, body=None):
            if delay and method in ("GET", "POST", "PATCH", "PUT", "DELETE"):
                time.sleep(delay / 1000)
            return super().respond(method, raw_path, body)

    with Delayed(root, seed, extension=serve) as sim:
        files, initial_state = fixture.snapshot(repo), sim.snapshot()
        old = sim.metrics()
        if timed:
            start = time.perf_counter_ns()
        for name in steps(case, row["reuse"]):
            if name == "reply":
                refs = row["steps"][-1]["refs"]
                if refs != row["steps"][0]["refs"]:
                    row["error"] = "inconsistent references"
                    break
                if case == "before":
                    sim.update(lambda state: feedback(threads))
                batch = [dict(threadId=ref, status="fixed", text=answer(i)) for i, ref in zip(IDS, refs, strict=True)]
                row["used_refs"] = [reply["threadId"] for reply in batch]
                with (repo.parent / "replies.yaml").open("x") as f:
                    json.dump(batch, f)
            if timed:
                begin = time.perf_counter_ns()
            result = sandbox.local(root, COMMANDS[name], kit)
            if timed:
                end = time.perf_counter_ns()
            new = sim.metrics()
            routes = {k: n - old["api_routes"].get(k, 0) for k, n in new["api_routes"].items()
                      if n != old["api_routes"].get(k, 0)}
            step = dict(name=name, exit=result.returncode, starts=new["dpek_processes"] - old["dpek_processes"],
                        calls=new["api_requests"] - old["api_requests"], routes=routes,
                        stdout=len(result.stdout.encode()), stderr=len(result.stderr.encode()))
            old = new
            row["steps"].append(step)
            if timed:
                step["ms"] = (end - begin) / 1e6
                row["total_ms"] = (end - start) / 1e6
            step["refs"], step["result"] = receipt(name, result)
            if not valid_step(step, case, head) or row["build_refs"] != [MERGE, SOURCE]:
                row["error"] = "unexpected " + name + " result or requests"
                break
        metrics = sim.metrics()
        row.update(cli_starts=metrics["dpek_processes"], calls=metrics["api_requests"],
                   clean=files == fixture.snapshot(repo) and initial_state == sim.snapshot()
                   and not metrics["ado_cli_processes"] and not metrics["dpek_help_calls"]
                   and metrics["dpek_combination_types"] == {"wait_review": 1} and not metrics["forbidden_api_writes"],
                   final=digest(threads), fixed=[i for i in IDS if threads[i]["status"] == "fixed"],
                   posted=[i for i in IDS for c in threads[i]["comments"] if c["author"]["id"] == OWNER])


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--kit", type=Path, default=CLI, help="Local built CLI or unpacked package")
    parser.add_argument("--repeat", type=int, default=1, help="Stable pairs. Each boundary case runs once.")
    parser.add_argument("--delay", type=int, default=0, help="Added service time per request in ms")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()
    if not 1 <= args.repeat <= 20 or not 0 <= args.delay <= 250:
        parser.error("--repeat must be in 1..20 and --delay in 0..250")
    kit = sandbox.check_kit(args.kit)
    identity = kit_info(kit)
    with tempfile.TemporaryDirectory(prefix="dpek-version-") as directory:
        root = Path(directory)
        sandbox.prepare_tools(root, "N1", kit, install_product=False)
        version = sandbox.local(root, ["dpek", "--version"], kit, api=False)
        actual = version.stdout.strip()
        if (version.returncode or actual != identity["version"]
                or not re.fullmatch(r"\d+\.\d+\.\d+[a-zA-Z0-9.+-]{0,64}", actual)):
            raise ValueError("Package version mismatch")
    rows = []
    for case, reuse, rep in schedule(args.repeat, args.delay):
        row = dict(case=case, reuse=reuse, rep=rep, delay=args.delay, steps=[])
        try:
            with tempfile.TemporaryDirectory(prefix="dpek-review-read-") as directory:
                exercise(Path(directory), kit, row)
        except (OSError, RuntimeError, subprocess.SubprocessError, ValueError, KeyError, TypeError) as error:
            row["error"] = type(error).__name__
        rows.append(row)
    if identity != kit_info(kit):
        for row in rows:
            row.setdefault("error", "package changed during comparison")
    result = summary(rows, args.repeat, args.delay)
    if args.json:
        print(json.dumps(dict(schema=1, kit=identity, rows=rows, **result), indent=2))
    else:
        print("CLI", identity["version"], "|", args.delay, "ms per request | simulated replies only")
        for r in rows:
            mode = "reuse" if r["reuse"] else "extra"
            total = f"| {r['total_ms']:.1f} ms total" if "total_ms" in r and r["ok"] else ""
            print("PASS" if r["ok"] else "FAIL", r["case"], r["rep"], mode, r.get("error", ""), total)
            for s in r["steps"]:
                duration = f" {s['ms']:.1f} ms" if "ms" in s else ""
                print(f"  {s['name']} | exit {s['exit']} | {s['starts']} CLI | {s['calls']} API | "
                      f"{s['stdout']} B out | {s['stderr']} B err{duration}")
        for rep, delta in enumerate(result["delta_ms"], 1):
            if delta is None:
                print("FAIL pair", rep, "| incomplete or different reviews")
            elif delta > 0:
                print("Pair", rep, f"| reuse was {delta:.1f} ms slower")
        print(result["paired"], "comparable pairs |", result["dropped"], "excluded |",
              result["slower"], "slower on reuse")
        for name, stats in (result["means"] or {}).items():
            print(f"{name} mean | {stats['total_ms']:.1f} ms | {stats['cli_starts']} CLI | {stats['calls']} API")
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, RuntimeError, subprocess.SubprocessError, ValueError, KeyError, TypeError) as error:
        print(f"Review comparison incomplete ({type(error).__name__}). Check Linux sandbox and CLI prerequisites.",
              file=sys.stderr)
        sys.exit(2)
