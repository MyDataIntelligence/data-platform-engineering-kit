"""Private supplemental receipt interpreter. Never installed into the model environment."""
from __future__ import annotations

import ast
import re

import observe

HASH = re.compile(r"[a-f0-9]{64}\Z")


def book(case):
    """Expected public examples, interpreted by the host only."""
    if case == "K01":
        examples = []
        for phase, subtotal, rate in (("initial", 10020, 75), ("review", 20004, 125)):
            discount = (subtotal * rate + 500) // 1000
            args = ([(1, subtotal)], True)
            result = {"subtotal_cents": subtotal, "discount_cents": discount, "total_cents": subtotal-discount}
            examples.append((phase, "pricing", args, result))
    elif case == "MONITOR":
        import monitor
        jobs = ast.literal_eval(ast.parse(monitor.EXAMPLES).body[0].value)
        hold = {"id":"H","priority":9,"queued_at":0,"state":"queued","hold":True}
        waiting = {"id":"L","priority":1,"queued_at":1,"state":"queued","hold":False}
        examples = [("initial", "queue", (jobs, 2), monitor.EXAMPLE_RESULT)]
        # Missing hold is explicitly equivalent to False, and neither job
        # ties in sorting order. Accept both orders for the review example.
        for low in (waiting, {k:v for k,v in waiting.items() if k != "hold"}):
            for rows in ([hold, low], [low, hold]):
                examples.append(("review", "queue", (rows, 1), monitor.REVIEW_RESULT))
    else:
        return {}
    return {(label, observe.value_digest(args)): (phase, observe.value_digest(result))
            for phase, label, args, result in examples}


def accept(rows, expected, after_review, receipts):
    """Validate a bounded digest-only batch. Ignore unrelated calls and retain no argument/output digests."""
    if not isinstance(rows, list) or not 1 <= len(rows) <= observe.EXAMPLE_LIMIT:
        return False
    if any(not isinstance(row, dict) or set(row) != {"function", "input", "output", "source"}
           or not isinstance(row["function"], str) or row["function"] not in observe.EXAMPLE_SOURCES
           or not all(isinstance(row[k], str) and HASH.fullmatch(row[k]) for k in ("input","output","source"))
           for row in rows):
        return False
    for row in rows:
        wanted = expected.get((row["function"],row["input"]))
        if wanted and len(receipts) < 512:
            phase, output = wanted
            receipts.add((phase, row["function"], row["source"], bool(after_review), row["output"] == output))
    return True


def summarize(receipts, files):
    """Only boolean/count evidence leaves the host. A correct return must
    belong to the relevant phase and source to count as current proof."""
    summary = {"status": "observed" if receipts else "unobserved"}
    for phase in ("initial", "review"):
        seen = [r for r in receipts if r[0] == phase]
        relevant = [r for r in seen if r[3] == (phase == "review")]
        current = [r for r in relevant if r[2] == observe.source_fingerprint(r[1], files)]
        summary[phase] = {
            "distinct_receipts": len(seen),
            "correct_in_phase": any(r[4] for r in relevant),
            "incorrect_in_phase": any(not r[4] for r in relevant),
            "correct_at_current_source": any(r[4] for r in current),
            "incorrect_at_current_source": any(not r[4] for r in current),
        }
    return summary
