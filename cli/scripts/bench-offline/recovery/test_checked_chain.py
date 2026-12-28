"""Exercise chain scoring in CI without running an external tool."""
import unittest
from check_chain import check


class ChainTests(unittest.TestCase):
    def test_outcomes(self):
        for case, ran, next_in_ordinary, next_in_strict in [
            ("empty", False, True, False), ("skipped", True, True, False),
            ("unverified", True, True, False), ("failed", True, False, False),
            ("passed", True, True, True), ("reuse", False, True, True), ("changed", True, True, True),
        ]:
            for strict, follow in [(False, next_in_ordinary), (True, next_in_strict)]:
                row = {"case": case, "strict": strict, "ran": ran, "runner_starts": int(ran),
                       "exit": int(not follow), "next": follow, "failed": not follow, "git_starts": 5}
                with self.subTest(case=case, strict=strict):
                    self.assertTrue(check(row))
                    for key, wrong in [("runner_starts", 2), ("next", not follow), ("ran", not ran),
                                       ("failed", follow), ("failed", None), ("exit", int(follow)), ("git_starts", 0)]:
                        self.assertFalse(check({**row, key: wrong}), key)


if __name__ == "__main__":
    unittest.main()
