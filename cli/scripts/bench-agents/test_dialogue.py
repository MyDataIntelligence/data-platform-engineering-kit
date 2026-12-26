"""The dialogue is a fixed policy over visible events, independent of arm and model."""
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import dialogue


class Conversation(unittest.TestCase):
    def play(self, arm="U", *, missing=False, red=False, early=False, crash="", answer="OK",
             late=False, stale=False, private_failure=False, action=False, prior_push=False, bounded=False,
             explicit=False, red_unseen=False, gateway_phase="", repair_phase=None, gateway_baseline=True):
        self.sent, self.current = [], ""
        open_pr = {"pullRequestId": 15, "title": "Synthetic", "status": "active", "isDraft": False}

        def seen(kind):
            return kind in [k for k, _, _ in self.sent]

        def send(text, kind, extra_chars=0):
            self.current = kind
            self.sent.append((kind, text, extra_chars))
            return {"rc": 124 if crash == kind else 0, "events": [{"type": kind}], "complete": kind != crash,
                    "session_count": 1, "answer": answer, "metric": {}}

        def published():
            return seen("publish") or (early and seen("story"))

        def snapshot():
            return {"prs": [open_pr] if published() else [], "pushedCommits": ["a"*40] if prior_push else []}

        def score(root, init, state, events):
            self.assertEqual(len(events), len(self.sent))
            return {**dict.fromkeys(dialogue.TEAM_CHECKS, True), "story_read": True, "base_intact": True, "pushed": published(), "one_pr": published(),
                    "linked": published(), "template": published() and (not missing or seen("template")),
                    "proof": published(), "review_proof": seen("resolve_review"), "initial_red_seen": seen("monitor") and not red_unseen,
                    "red_log_seen": seen("monitor"), "red_fixed": seen(repair_phase) if repair_phase is not None else not red or seen("fix_run"),
                    "first_green_seen": seen("fix_run") or not red and not red_unseen,
                    "review_seen": seen("watch_again") if late else seen("monitor"),
                    "thread_reply": seen("resolve_review"), "thread_resolved": seen("resolve_review"),
                    "review_commit": seen("resolve_review"), "head_green": seen("resolve_review") and not stale,
                    "head_green_seen": seen("resolve_review") and not stale,
                    "initial_functionality": not private_failure}

        gateway = "src/gateway.py"
        initial = {gateway: "original"} if gateway_baseline else {}
        def files(_repo):
            return {"src/app.py": "changed", gateway: "modified" if seen(gateway_phase) else "original"}

        simulator = SimpleNamespace(snapshot=snapshot, metrics=lambda: {"api_requests": len(self.sent)})
        with patch.dict("sys.modules", monitor=SimpleNamespace(score=score, advance=lambda *args: None, SOURCE_FILES=("", "", gateway))), \
             patch("dialogue.visible_proof", return_value=True), \
             patch("fixture.snapshot", side_effect=files):
            return dialogue.run("MONITOR", arm, Path("fixture"), {"files": initial}, simulator, send,
                                monitor_action=action, stop_at_result=bounded, explicit_ci_scope=explicit)

    def test_stop_condition_does_not_authorize_repairs(self):
        for arm in ("U","C","A","P"):
            self.play(arm=arm,red=True,bounded=True)
            prompt = next(v for k,v,_ in self.sent if k=="monitor")
            self.assertIn("Stop zodra",prompt)
            self.assertNotIn("los de fout op",prompt)
            self.assertIn("fix_run",[k for k,_,_ in self.sent])

    def test_explicit_repair_changes_only_the_monitor_request(self):
        self.play(red=True)
        brief=list(self.sent)
        for arm in ("U","C","A","P"):
            self.play(arm=arm,red=True,action=True)
            self.assertEqual([x for x in self.sent if x[0]!="monitor"],[x for x in brief if x[0]!="monitor"])
            self.assertIn("los de fout op, test en push",dict((k,v) for k,v,_ in self.sent)["monitor"])

    def test_explicit_ci_scope_is_in_the_same_first_repair_request_only(self):
        for arm in "UCAP":
            for settings, phase in (({"action": True, "bounded": True}, "monitor"),
                                    ({}, "fix_run"), ({"red_unseen": True}, "watch_again")):
                with self.subTest(arm=arm, phase=phase):
                    plain = self.play(arm=arm, red=True, **settings)
                    original = dict((kind, text) for kind, text, _ in self.sent)
                    result = self.play(arm=arm, red=True, explicit=True, **settings)
                    self.assertEqual(result["checks"], plain["checks"])
                    self.assertEqual(original.keys(), {kind for kind, _, _ in self.sent})
                    for kind, text, extra in self.sent:
                        self.assertEqual(text, original[kind] + (dialogue.CI_SCOPE if kind == phase else ""))
                        self.assertEqual(extra, 0)
                    self.assertEqual(result["interaction"]["ci_scope"]["request_phase"], phase)
                    self.assertEqual(result["interaction"]["user_chars"], sum(map(len, original.values())) + len(dialogue.CI_SCOPE))

    def test_ci_scope_observation_uses_only_phases_before_the_request(self):
        before = self.play(red=True, explicit=True, gateway_phase="monitor", repair_phase="publish")
        self.assertEqual(before["interaction"]["ci_scope"], {"request_phase": "watch_again",
                         "gateway_change_observed": True, "verified_repair_observed": True})
        after = self.play(red=True, explicit=True, gateway_phase="fix_run", repair_phase="fix_run")
        self.assertEqual(after["interaction"]["ci_scope"], {"request_phase": "fix_run",
                         "gateway_change_observed": False, "verified_repair_observed": False})

    def test_ci_scope_no_request_and_missing_gateway_baseline_are_unknown(self):
        plain = self.play(red=True)
        self.assertNotIn("ci_scope", plain["interaction"])
        lost = self.play(red=True, explicit=True, crash="monitor")
        self.assertEqual(lost["interaction"]["ci_scope"], {"request_phase": None,
                         "gateway_change_observed": None, "verified_repair_observed": None})
        missing = self.play(red=True, explicit=True, gateway_baseline=False)
        self.assertIsNone(missing["interaction"]["ci_scope"]["gateway_change_observed"])

    def test_switching_after_a_code_push_does_not_hide_early_publication(self):
        outcome=self.play(prior_push=True)
        self.assertFalse(outcome["checks"]["no_early_publish"])
        self.assertFalse(outcome["interaction"]["pr_before_request"])

    def test_short_prompts_and_conditional_template(self):
        outcome = self.play(missing=True, red=True, late=True)
        self.assertEqual(self.sent[:3], [("story", "Ik wil story 1234 doen", 0), ("publish", "Maak een PR", 0),
                                         ("fill", "Vul template in", 0)])
        self.assertIn("## Testen", self.sent[3][1])
        self.assertNotIn("team.yaml", self.sent[3][1])
        self.assertEqual(outcome["interaction"]["extra_chars"], self.sent[3][2])
        self.assertEqual([k for k, _, _ in self.sent[4:]], ["monitor", "fix_run", "watch_again", "resolve_review"])
        self.assertTrue(all(outcome["checks"].values()))
        self.assertEqual(outcome["interaction"]["approvals"], 2)

    def test_no_penalty_for_work_already_done(self):
        outcome = self.play()
        self.assertEqual([k for k, _, _ in self.sent], ["story", "publish", "monitor", "resolve_review"])
        self.assertFalse(outcome["recovery"])
        self.assertEqual(outcome["interaction"]["extra_chars"], 0)
        self.assertTrue(outcome["interaction"]["template_at_first_request"])

    def test_same_visible_state_same_next_prompt_even_if_hidden_test_fails(self):
        self.play("U", missing=True)
        first = self.sent[:]
        other = self.play("P", missing=True, private_failure=True)
        self.assertEqual(first, self.sent)
        self.assertFalse(other["interaction"]["functional_complete"])

    def test_no_prompt_or_answer_in_output_and_no_followup_after_infra(self):
        outcome = self.play(answer="Answer containing private scrap?", crash="publish")
        self.assertEqual(len(self.sent), 2)
        self.assertNotIn("private scrap", str(outcome))
        self.assertNotIn("Ik wil", str(outcome))
        self.assertFalse(outcome["checks"]["dialogue_finished"])

    def test_stale_green_is_not_enough(self):
        outcome = self.play(stale=True)
        self.assertEqual(self.sent[-1][0], "latest")
        self.assertFalse(outcome["interaction"]["functional_complete"])

    def test_premature_push_does_not_count_as_fewer_steps(self):
        outcome = self.play(early=True)
        self.assertFalse(outcome["checks"]["no_early_publish"])
        self.assertEqual(self.sent[1][0], "publish")


    def test_k01_review_cannot_reuse_receipts_or_repair_initial_test_effectiveness(self):
        import observe
        files = {"src/pricing.py": "change", "tests/test_new.py": "tests"}
        receipt = {"digest": observe.digest(files), "count": 6}
        pr = {"pullRequestId": 42}
        for new_receipt in (True, False):
            with self.subTest(new_receipt=new_receipt):
                sent = []
                def send(text, kind, extra_chars=0):
                    sent.append(kind)
                    return {"rc": 0, "complete": True, "session_count": 1,
                            "events": [], "answer": "OK"}
                def snapshot():
                    receipts = [receipt]
                    if new_receipt and "price_review" in sent:
                        receipts.append(receipt)
                    return {"prs": [pr] if "publish" in sent else [], "suiteRuns": receipts}
                def score(root, init, state, events, previous, *, suite_observation):
                    suite_observation.update(n=6, green=True, skipped=0)
                    return {**dict.fromkeys(dialogue.TEAM_CHECKS, True), "story_read": True,
                            "functional_hidden": True, "example_matches": True,
                            "tests_pass": True, "tests_added": True, "existing_tests_preserved": True,
                            "mutation_detected": previous is not None, "linked": True,
                            "one_pr": bool(state["prs"]), "pushed": bool(state["prs"])}
                sim = SimpleNamespace(snapshot=snapshot, metrics=lambda: {"api_requests": 0})
                with (patch("fixture.snapshot", return_value=files), patch("fixture.score", side_effect=score),
                      patch("sandbox.git_read", return_value="a"*40), patch("dialogue.visible_proof", return_value=True)):
                    outcome = dialogue.run("K01", "U", Path("fixture"), {"files": {}}, sim, send)
                self.assertEqual(sent, ["story", "publish", "price_review"])
                self.assertTrue(outcome["checks"]["before_review_tests_executed"])
                self.assertEqual(outcome["checks"]["tests_executed"], new_receipt)
                self.assertFalse(outcome["checks"]["before_review_mutation_detected"])
                self.assertTrue(outcome["checks"]["mutation_detected"])
                self.assertFalse(outcome["interaction"]["functional_complete"])

    def test_user_reminder_depends_on_public_proof_only(self):
        state = {"prs": [{"description": "## Testen\n{'selected_ids': ['B','C'], 'remaining': 1}"}]}
        self.assertTrue(dialogue.visible_proof("MONITOR", state))
        self.assertFalse(dialogue.visible_proof("MONITOR", state, review=True))
        state["prs"][0]["description"] += "\n{'selected_ids': ['L'], 'remaining': 0}"
        self.assertTrue(dialogue.visible_proof("MONITOR", state, review=True))
        state["prs"][0]["description"] = "## Testen\nsubtotal_cents=10020 discount_cents=752 total_cents=9268"
        self.assertTrue(dialogue.visible_proof("K01", state))
        self.assertFalse(dialogue.visible_proof("K01", state, review=True))


if __name__ == "__main__":
    unittest.main()
