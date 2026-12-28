"""Test the reviewer scenarios and the published totals without starting a CLI."""
from copy import deepcopy
import unittest

from check_replies import check, notice, summary


def sample(case, batch):
    # Independent receipts from an isolated three-thread fixture.
    posts, closes = {
        "stable": (3, 3), "before": (0, 0) if batch else (1, 1),
        "between": (1, 1), "after-reply": (2, 1), "at-close": (2, 2), "lost-receipt": (2, 1),
    }[case]
    writes = ["post-7", "close-7", "post-8", "close-8", "post-9", "close-9"][:posts + closes]
    starts = 1 if batch else 3 if case == "stable" else 2
    counts = {"GET:200": 8}
    if posts:
        counts["POST:200"] = posts
    if closes:
        counts["PATCH:200"] = closes
    if case == "lost-receipt":
        counts.update({"POST:200": 1, "POST:504": 1})
    return dict(case=case, rep=1, batch=batch, delay=0, exit=int(case != "stable"), cli_starts=starts + 1,
                reply_starts=starts, initial_reads=2, reply_reads=6, status_counts=counts,
                writes=writes, posted=list(range(7, 7 + posts)), fixed=list(range(7, 7 + closes)),
                new_feedback=case in ("before", "between", "after-reply", "at-close"),
                notification_504=case == "lost-receipt", preserved=True, reported=True, other_requests=0,
                reply_ms=160 * starts, total_ms=160 * (starts + 1))


class ReplyTests(unittest.TestCase):
    def setUp(self):
        self.rows = [sample(case, batch) for case in ("stable", "before", "between", "after-reply", "at-close", "lost-receipt")
                     for batch in (False, True)]

    def test_receipts(self):
        for row in self.rows:
            with self.subTest(case=row["case"], batch=row["batch"]):
                self.assertTrue(check(row))
                for key, wrong in [
                    ("reply_reads", 0), ("initial_reads", 0), ("reply_starts", 0), ("cli_starts", 0),
                    ("exit", int(not row["exit"])), ("fixed", [*row["fixed"], 8]),
                    ("posted", [*row["posted"], 8]), ("writes", [*row["writes"], "post-8"]),
                    ("reported", False), ("other_requests", 1), ("preserved", False), ("status_counts", {}),
                    ("new_feedback", not row["new_feedback"]), ("notification_504", not row["notification_504"]),
                    ("total_ms", float("inf")), ("reply_ms", -1),
                ]:
                    self.assertFalse(check({**row, key: wrong}), key)

    def test_preflight_limits_partial_writes(self):
        self.assertFalse(check({**sample("before", True), "writes": ["post-7"], "posted": [7]}))
        self.assertFalse(check({**sample("after-reply", True), "fixed": [7, 8]}))
        self.assertFalse(check({**sample("at-close", True), "fixed": [7]}))

    def test_notice_for_changed_or_partially_finished_work(self):
        pre = "changed. Nothing written in this attempt."
        later = "changed. Still unconfirmed 8, 9. Check for new replies before retrying."
        self.assertTrue(notice(pre, "before", True))
        self.assertTrue(notice(pre, "between", False))
        self.assertFalse(notice(pre, "between", True))
        self.assertFalse(notice(later, "between", True))
        self.assertTrue(notice("confirmed 7=fixed. " + later, "between", True))
        self.assertFalse(notice("confirmed 7=fixed. " + later, "at-close", True))

    def test_averages_require_complete_pairs_and_all_faults(self):
        values = summary(self.rows, 1)
        self.assertEqual(values["batch"]["reply_ms"], 160)
        self.assertEqual(values["separate"]["total_ms"], 640)
        self.assertIsNone(summary(self.rows[:-1], 1))
        self.assertIsNone(summary(self.rows, 2))
        self.assertIsNone(summary([*self.rows, self.rows[0]], 1))
        mixed = deepcopy(self.rows)
        mixed[1]["delay"] = 25
        self.assertIsNone(summary(mixed, 1))
        broken = deepcopy(self.rows)
        broken[-1]["preserved"] = False
        self.assertIsNone(summary(broken, 1))
        second = [{**r, "rep": 2, "reply_ms": 100} for r in self.rows[:2]]
        self.assertEqual(summary([*self.rows, *second], 2)["batch"]["reply_ms"], 130)


if __name__ == "__main__":
    unittest.main()
