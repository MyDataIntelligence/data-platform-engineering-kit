"""Compare three separate, authorized PR replies with one guarded batch."""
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

CLI = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(CLI / "scripts/bench-agents"))
import monitor
import sandbox
from api import Simulator

CASES = ("stable", "before", "between", "after-reply", "at-close", "lost-receipt")
IDS = (7, 8, 9)
OWNER = "44444444-4444-4444-4444-444444444444"
REVIEWER = "55555555-5555-5555-5555-555555555555"
THREADS = "/pullrequests/42/threads"
FOLLOW_UP = "Please cover an empty export as well."


def comment(identifier, author, text):
    return {"id": identifier, "author": {"id": author}, "content": text,
            "parentCommentId": int(identifier != 1), "commentType": "text"}


def answer(i):
    return f"Verified the change for item {i}."


def initial(i):
    return comment(1, REVIEWER, f"Check item {i}.")


def change(threads):
    comments = threads[8]["comments"]
    comments.append(comment(len(comments) + 1, REVIEWER, FOLLOW_UP))


def expected(case, batch):
    if case not in CASES:
        raise ValueError("Unknown reply case")
    # A batch preflights every reference before writing to the first thread.
    if case == "before" and batch:
        return [], []
    if case in ("before", "between"):
        return [7], [7]
    if case in ("after-reply", "lost-receipt"):
        return [7, 8], [7]
    if case == "at-close":
        # The competing edit and final status write are not atomic.
        return [7, 8], [7, 8]
    return list(IDS), list(IDS)


def check(row):
    case, batch = row["case"], row["batch"]
    if type(batch) is not bool or not all(type(row[k]) is int and row[k] >= 0
                                          for k in ("rep", "exit", "delay", "cli_starts", "reply_starts",
                                                    "initial_reads", "reply_reads", "other_requests")):
        return False
    if (not all(type(row[k]) in (int, float) and math.isfinite(row[k]) for k in ("reply_ms", "total_ms"))
            or not 0 < row["reply_ms"] < row["total_ms"]):
        return False
    posted, fixed = expected(case, batch)
    changed = case not in ("stable", "lost-receipt")
    succeeded = case == "stable"
    processes = 1 if batch else 3 if succeeded else 2
    expected_writes = [event for i in posted for event in ([f"post-{i}", f"close-{i}"] if i in fixed else [f"post-{i}"])]
    expected_status = {"GET:200": row["initial_reads"] + row["reply_reads"]}
    if posted:
        expected_status["POST:200"] = len(posted) - int(case == "lost-receipt")
    if case == "lost-receipt":
        expected_status["POST:504"] = 1
    if fixed:
        expected_status["PATCH:200"] = len(fixed)
    return (row["exit"] == (0 if succeeded else 1) and row["reply_starts"] == processes
            and row["initial_reads"] > 0 and row["reply_reads"] > 0
            and all(type(n) is int for n in row["status_counts"].values())
            and row["status_counts"] == expected_status and row["cli_starts"] == 1 + processes
            and row["writes"] == expected_writes and row["posted"] == posted and row["fixed"] == fixed
            and row["preserved"] is True and row["new_feedback"] is changed and row["other_requests"] == 0
            and row["reported"] is True and row["notification_504"] is (case == "lost-receipt"))


def notice(text, case, batch):
    if case == "before" or (case == "between" and not batch):
        return "changed" in text and "Nothing written in this attempt" in text
    if "Check for new replies before retrying." not in text or "Still unconfirmed" not in text:
        return False
    if batch and "confirmed 7=fixed" not in text:
        return False
    if case == "at-close":
        return "status may already be set" in text and "8 (reply only)" in text
    if case == "after-reply":
        return "Status left alone" in text and "8 (reply only)" in text
    return case == "lost-receipt" or (case == "between" and "changed" in text)


def exercise(root, kit, case, batch, rep, delay):
    seed = monitor.setup(root, "P", 1)["seed"]
    seed["prs"].append({"pullRequestId": 42, "status": "active",
                        "sourceRefName": "refs/heads/topic", "targetRefName": "refs/heads/main"})
    sandbox.prepare_tools(root, "N1", kit, install_product=False)
    threads = {i: {"id": i, "status": "active", "comments": [initial(i)]} for i in IDS}
    writes = []
    lost = False

    def serve(method, route, query, body, state, work):
        nonlocal lost
        if method == "GET" and route.endswith(THREADS):
            return 200, {"value": deepcopy(list(threads.values()))}
        for i in IDS:
            target = f"{THREADS}/{i}"
            if method == "POST" and route.endswith(target + "/comments"):
                writes.append(f"post-{i}")
                if body != {"content": answer(i), "parentCommentId": 1, "commentType": "text"}:
                    return 400, {}
                items = threads[i]["comments"]
                result = comment(len(items) + 1, OWNER, answer(i))
                items.append(result)
                if i == 8 and case == "after-reply":
                    change(threads)
                if i == 8 and case == "lost-receipt":
                    lost = True
                    return 504, {"message": "Synthetic timeout after save"}
                return 200, deepcopy(result)
            if method == "PATCH" and route.endswith(target):
                writes.append(f"close-{i}")
                if body != {"status": "fixed"}:
                    return 400, {}
                if i == 8 and case == "at-close":
                    change(threads)
                threads[i]["status"] = "fixed"
                if i == 7 and case == "between":
                    change(threads)
                return 200, deepcopy(threads[i])
        return None

    class Delayed(Simulator):
        def respond(self, method, raw_path, body=None):
            if delay and method in ("GET", "POST", "PATCH", "PUT", "DELETE"):
                time.sleep(delay / 1000)
            return super().respond(method, raw_path, body)

    with Delayed(root, seed, extension=serve) as sim:
        tick = time.perf_counter_ns()
        read = sandbox.local(root, ["dpek", "comments", "get", "--pr", "42", "--json"], kit)
        if read.returncode:
            raise ValueError("Initial review read failed")
        refs = {t["threadId"]: t["replyRef"] for t in json.loads(read.stdout)["threads"]}
        if set(refs) != set(IDS) or any(not re.fullmatch(rf"{i}@[0-9a-f]{{12}}", ref) for i, ref in refs.items()):
            raise ValueError("Missing discussion references")
        initial_reads = sim.metrics()["api_requests"]
        if writes:
            raise ValueError("The initial read changed a thread")
        if case == "before":
            sim.update(lambda state: change(threads))
        begin = time.perf_counter_ns()
        starts = 0
        reported = True
        for group in ([IDS] if batch else [(i,) for i in IDS]):
            args = ["dpek", "comments", "reply", "--pr", "42"]
            for i in group:
                args.extend(["--reply", f"{refs[i]}:fixed:{answer(i)}"])
            result = sandbox.local(root, args, kit)
            starts += 1
            text = result.stdout + result.stderr
            if result.returncode:
                reported &= notice(text, case, batch)
                break
            reported &= ("3 replies posted" if batch else "1 reply posted") in text
        end = time.perf_counter_ns()
        metrics = sim.metrics()

    counts = metrics["api_by_method_status"]
    reads = counts.get("GET:200", 0)
    other = metrics["api_requests"] - reads - len(writes)
    posted = [i for i in IDS for c in threads[i]["comments"] if c["author"]["id"] == OWNER]
    fixed = [i for i in IDS if threads[i]["status"] == "fixed"]
    changed = any(c["content"] == FOLLOW_UP for c in threads[8]["comments"])
    preserved = True
    for i in IDS:
        contents = [initial(i)]
        if i in posted:
            contents.append(comment(2, OWNER, answer(i)))
        if i == 8 and changed:
            contents.append(comment(len(contents) + 1, REVIEWER, FOLLOW_UP))
        preserved &= (threads[i]["comments"] == contents and threads[i]["status"] in ("active", "fixed"))
    row = dict(rep=rep, case=case, batch=batch, delay=delay, exit=result.returncode, reply_starts=starts,
               initial_reads=initial_reads, reply_reads=reads - initial_reads, writes=writes,
               cli_starts=metrics["dpek_processes"], status_counts=counts,
               posted=posted, fixed=fixed, new_feedback=changed, preserved=preserved,
               other_requests=other, notification_504=lost, reported=reported,
               reply_ms=round((end - begin) / 1e6, 3), total_ms=round((end - tick) / 1e6, 3))
    return {**row, "ok": check(row)}

def summary(rows, repeat):
    expected_rows = [(i, "stable", batch) for i in range(1, repeat + 1) for batch in (False, True)]
    expected_rows += [(1, case, batch) for case in CASES[1:] for batch in (False, True)]
    seen = [(r["rep"], r["case"], r["batch"]) for r in rows]
    if (sorted(seen) != sorted(expected_rows) or len({r["delay"] for r in rows}) != 1
            or not all(check(r) for r in rows)):
        return None
    result = {}
    for batch in (False, True):
        group = [r for r in rows if r["batch"] == batch and r["case"] == "stable"]
        result["batch" if batch else "separate"] = {
            k: mean(r[k] for r in group)
            for k in ("initial_reads", "reply_reads", "reply_starts", "reply_ms", "total_ms")}
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--kit", type=Path, default=CLI, help="Local built CLI or unpacked package")
    parser.add_argument("--repeat", type=int, default=1, help="Number of stable pairs. Each fault runs once per mode.")
    parser.add_argument("--delay", type=int, default=0, help="Added service time per request in ms")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()
    if not 1 <= args.repeat <= 20 or not 0 <= args.delay <= 250:
        parser.error("--repeat must be in 1..20 and --delay in 0..250")
    kit = sandbox.check_kit(args.kit)
    hashes = {k: hashlib.sha256((kit / "dist" / k).read_bytes()).hexdigest() for k in ("cli.js", "run.js")}
    rows = []
    for case in CASES:
        count = args.repeat if case == "stable" else 1
        for rep in range(1, count + 1):
            for batch in (rep % 2 == 0, rep % 2 != 0):
                with tempfile.TemporaryDirectory(prefix="dpek-replies-") as directory:
                    rows.append(exercise(Path(directory), kit, case, batch, rep, args.delay))
    means = summary(rows, args.repeat)
    if args.json:
        print(json.dumps(dict(schema=1, bundle=hashes, rows=rows, means=means, ok=means is not None), indent=2))
    else:
        print("case          mode      initial GETs  reply GETs  writes  exit  as expected")
        for r in rows:
            mode = "batch" if r["batch"] else "separate"
            print(f"{r['case']:13} {mode:9} {r['initial_reads']:12} {r['reply_reads']:11} "
                  f"{len(r['writes']):7} {r['exit']:5}  {r['ok']}")
        if means:
            print("Stable runs only. Mean elapsed time, including a separate initial read in the total.")
            for mode, values in means.items():
                print(f"{mode}: replies {values['reply_ms']:.1f} ms, total {values['total_ms']:.1f} ms")
    return 0 if means else 1


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, RuntimeError, subprocess.SubprocessError, ValueError, KeyError, TypeError) as error:
        print(f"Reply comparison incomplete ({type(error).__name__}). Check Linux sandbox and CLI prerequisites.",
              file=sys.stderr)
        sys.exit(2)
