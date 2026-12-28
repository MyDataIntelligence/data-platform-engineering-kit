"""Synthetic review receipts for release checks. No process or service is started."""
from copy import deepcopy
import json
from types import SimpleNamespace
import unittest

import check_review_read as review


HEAD = "a" * 40
REFS = ["7@0123456789ab", "8@abcdefabcdef", "9@123456789abc"]


def read(case, name, refs):
    items = []
    for i, ref in zip((7, 8, 9), refs):
        text = f"Check item {i}."
        if i == 8 and case == "long":
            text += " Include the empty export." * 45 + " Keep its header."
        messages = [dict(id=1, author="Synthetic Reviewer", text=text)]
        if i == 8 and case == "two":
            messages.append(dict(id=2, author="Synthetic Reviewer", text="Please cover an empty export as well."))
        if name == "get":
            items.append(dict(threadId=i, replyRef=ref, status="active", comments=messages))
        elif case != "closed":
            latest = messages[-1]["text"]
            point = dict(threadId=i, author="Synthetic Reviewer", comments=len(messages),
                         text=latest[:359] + "…" if len(latest) > 360 else latest)
            if case not in ("long", "two"):
                point["replyRef"] = ref
            items.append(point)
    if name == "get":
        return dict(pr=42, threads=items)
    data = dict(pr=42, status="active", draft=False, head=HEAD, pipeline="succeeded",
                runs=[dict(id=101, state="succeeded")], open=len(items), threads=items)
    if case in ("two", "long"):
        data["more"] = "dpek comments get --pr 42"
    return dict(what="PR !42", done=True, failed=False, review=data)


def sample(case="stable", reuse=False, rep=1, delay=0, refs=REFS):
    ids = [7, 8, 9]
    posted = ids if case == "stable" else []
    writes = ["post-7", "close-7", "post-8", "close-8", "post-9", "close-9"] if posted else []
    row = dict(case=case, reuse=reuse, rep=rep, delay=delay, branch="refs/heads/topic", head=HEAD,
               build_refs=["refs/pull/42/merge", "refs/heads/topic"], clean=True, steps=[], writes=writes,
               posted=posted, fixed=ids if case == "closed" else posted,
               final=review.digest(review.discussions(case, True)))
    names = ["wait"]
    if not reuse or case in ("two", "long"):
        names.append("get")
    if case in ("stable", "before"):
        names.append("reply")
        row["used_refs"] = list(refs)
    for name in names:
        refused = name == "reply" and case == "before"
        data = {"pr": 42, "replied": ids} if name == "reply" else read(case, name, refs)
        p = SimpleNamespace(returncode=int(refused), stdout="" if refused else json.dumps(data),
                            stderr="thread 8 changed. Nothing written in this attempt." if refused else "")
        routes = {"GET:git/pullrequests:200": 1, "GET:git/threads:200": 1}
        if name == "wait":
            routes.update({"GET:git/refs:200": 1, "GET:build/builds:200": 2, "GET:policy/evaluations:200": 1})
        if name == "reply" and not refused:
            routes.update({"GET:git/threads:200": 6, "POST:git/threads:200": 3, "PATCH:git/threads:200": 3})
        step = dict(name=name, starts=1, exit=p.returncode, calls=sum(routes.values()), routes=routes,
                    stdout=len(p.stdout.encode()), stderr=len(p.stderr.encode()))
        step["refs"], step["result"] = review.receipt(name, p)
        if case == "stable":
            step["ms"] = 100 + delay * step["calls"]
        row["steps"].append(step)
    row.update(cli_starts=len(names), calls=sum(s["calls"] for s in row["steps"]))
    if case == "stable":
        row["total_ms"] = sum(s["ms"] for s in row["steps"])
    return row


class ReviewReadTests(unittest.TestCase):
    def test_schedule_and_costs(self):
        for d in (0, 25):
            rows = [sample(*key, d) for key in review.schedule(5, d)]
            self.assertEqual(len(rows), 14)
            self.assertEqual([r["case"] for r in rows[10:]], ["two", "long", "before", "closed"])
            order = [False, True, True, False] * 2 + [False, True]
            self.assertEqual([r["reuse"] for r in rows[:10]], order[::-1] if d else order)
            result = review.summary(rows, 5, d)
            self.assertTrue(result["ok"])
            self.assertEqual(result["means"]["extra"], dict(total_ms=300+21*d, calls=21, cli_starts=3))
            self.assertEqual(result["means"]["reuse"], dict(total_ms=200+19*d, calls=19, cli_starts=2))
            self.assertEqual(result["delta_ms"], [-100-2*d]*5)
            for bad in (rows[:-1], rows[::-1], rows+[rows[0]]):
                with self.assertRaises(ValueError):
                    review.summary(bad, 5, d)

    def test_unverified_read(self):
        original = sample()
        for name in ("wait", "get"):
            data = read("stable", name, REFS)
            output = data.get("review", data)
            point = output["threads"][1]
            message = point if name == "wait" else point["comments"][0]
            for target, key, wrong in [
                (output, "pr", 41), (output, "more", "read again"), (point, "threadId", 7),
                (point, "replyRef", ""), (point, "comments", 2 if name == "wait" else []),
                (output, "head", "b"*40), (output, "runs", []), (output, "open", 2),
                (message, "author", "?"), (message, "text", "partial…"),
            ]:
                with self.subTest(name=name, field=key):
                    before = dict(target)
                    target[key] = wrong
                    bad = deepcopy(original)
                    bad["steps"][int(name == "get")]["result"] = review.digest(data)
                    self.assertFalse(review.check(bad))
                    target.clear()
                    target.update(before)
        self.assertEqual(review.receipt("wait", SimpleNamespace(returncode=0, stdout="invalid input")), ([], None))

    def test_missed_evidence(self):
        for path, wrong in [
            (["branch"], "refs/heads/main"), (["build_refs"], []), (["clean"], False), (["head"], "b"*40),
            (["used_refs", 1], "8@000000000000"),
            (["final"], "a"*64), (["fixed"], []), (["posted"], [7, 8]), (["writes"], []), (["cli_starts"], 2),
            (["steps", 0, "calls"], 5), (["steps", 0, "routes", "GET:git/pullrequests:200"], 0),
            (["steps", 1, "refs"], []), (["steps", 1, "starts"], 2), (["steps", 2, "result"], None),
            (["steps", 2, "exit"], True), (["steps", 2, "stdout"], -1), (["steps", 2, "stderr"], 1),
            (["total_ms"], 0), (["steps", 0, "ms"], float("inf")), (["total_ms"], 299),
        ]:
            with self.subTest(path=path):
                bad = sample()
                target = bad
                for field in path[:-1]:
                    target = target[field]
                target[path[-1]] = wrong
                self.assertFalse(review.check(bad))
        bad = sample()
        del bad["steps"][1]["result"]
        self.assertFalse(review.check(bad))

    def test_receipt_must_match_stored_result(self):
        threads = review.discussions("stable", final=True)
        threads[8]["comments"][-1]["content"] = "Different answer"
        self.assertFalse(review.check(dict(sample(), final=review.digest(threads))))
        for warning in ("thread 8 changed", "thread 7 changed. Nothing written in this attempt."):
            bad = sample("before", True)
            result = SimpleNamespace(returncode=1, stderr=warning, stdout="")
            bad["steps"][-1]["result"] = review.receipt("reply", result)[1]
            self.assertFalse(review.check(bad))

    def test_boundaries(self):
        for case in ("two", "long", "before", "closed"):
            row = sample(case, True)
            self.assertTrue(review.check(row))
            for change in (dict(total_ms=1), dict(writes=["post-7"]), dict(steps=row["steps"][:-1])):
                self.assertFalse(review.check(dict(row, **change)))
            row["steps"][-1]["result"] = review.digest({"changed": False})
            self.assertFalse(review.check(row))

    def test_compare_only_matching_pairs_and_keep_slow_results(self):
        rows = [sample(*key) for key in review.schedule(3, 0)]
        rows[1] = sample("stable", True, refs=[REFS[0], "8@000000000000", REFS[2]])
        rows[3]["error"] = "TimeoutExpired"
        rows[5]["total_ms"] = 350
        out = review.summary(rows, 3, 0)
        self.assertFalse(out["ok"])
        self.assertEqual((out["paired"], out["dropped"], out["slower"]), (1, 2, 1))
        self.assertEqual(out["delta_ms"], [None, None, 50])
        self.assertEqual(out["means"]["reuse"]["total_ms"], 350)
        rows[4]["steps"][1] = rows[1]["steps"][0]
        self.assertIsNone(review.summary(rows, 3, 0)["means"])


if __name__ == "__main__":
    unittest.main()
