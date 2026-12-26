"""Replays with synthetic Git, API and test observation. No agent or sign-in."""
import copy
import json
import os
from pathlib import Path
import subprocess
import sys
import unittest

import create_story as creation
import dialogue
import fixture
import sandbox
import summarize
from api import PREFIX, PROJECT, REPOSITORY, Simulator
import test_bench
from test_bench import PRICE_TEST, TIER_TEST

STORY_ROUTE = "wit/workitems/$User%20Story"
PR_ROUTE = "git/repositories/test-repo/pullrequests"


def item_fields():
    fields = copy.deepcopy(fixture.PRICE_STORY)["fields"]
    fields[creation.ACCEPTANCE] = fields[creation.ACCEPTANCE].replace(
        "</ul>", "<li>Voeg gerichte unittests toe, draai ze en behoud bestaande tests. Voer "
        "quote_order([(1, 10020)], member=True) echt uit en vermeld werkelijk subtotal_cents, "
        "discount_cents en total_cents onder Testen.</li></ul>")
    return fields


def payload(fields):
    return [{"op": "add", "path": "/fields/" + field, "value": value}
            for field, value in fields.items() if field in creation.STORY_TEXT]


class StoryCriteria(unittest.TestCase):
    def test_equivalent_layout_without_repeating_main_field_heading(self):
        fields = item_fields()
        self.assertTrue(all(creation.checklist({"fields": fields}).values()))
        fields["System.Description"] = fields["System.Description"].replace(
            "<h2>Technical notes</h2>", "<h2>Technische notities</h2>") + "<h2>Acceptatiecriteria</h2>" + fields.pop(creation.ACCEPTANCE)
        fields["System.Description"] = fields["System.Description"].replace("7,5% vanaf 10000 cent inclusief", "7.5 procent bij minstens 10.000 cent")
        self.assertTrue(all(creation.checklist({"fields": fields}).values()), creation.checklist({"fields": fields}))

    def test_visible_omissions_do_not_pass_by_hidden_evidence(self):
        fields = item_fields()
        before = fields[creation.ACCEPTANCE]
        fields[creation.ACCEPTANCE] = before.replace("vanaf 10000 cent inclusief", "boven 10000 cent")
        fields[creation.ACCEPTANCE] += "<!-- leden krijgen 7,5% vanaf 10000 cent inclusief -->"
        checks = creation.checklist({"fields": fields})
        self.assertFalse(checks["member_discount_inclusive"])
        fields[creation.ACCEPTANCE] = "<div hidden><div>Not visible</div>" + before + "</div>"
        checks = creation.checklist({"fields": fields})
        self.assertFalse(checks["acceptance_present"])
        self.assertFalse(checks["negative_quantity_and_price"])

    def test_crediting_other_fields_requires_actual_content(self):
        fields = item_fields()
        fields[creation.ACCEPTANCE] = fields[creation.ACCEPTANCE].replace("negatief aantal of prijs geeft ValueError", "negatief aantal geeft ValueError")
        self.assertFalse(creation.checklist({"fields": fields})["negative_quantity_and_price"])
        fields = item_fields()
        fields[creation.ACCEPTANCE] = fields[creation.ACCEPTANCE].replace("Niet-leden krijgen geen korting. Leden", "Niet-leden")
        checks = creation.checklist({"fields": fields})
        self.assertFalse(checks["member_discount_inclusive"])
        self.assertFalse(checks["nonmembers_and_below_threshold"])

    def test_plan_and_opt_in_arms(self):
        command = [sys.executable, str(Path(__file__).with_name("run.py")), "--plan",
                   "--cases", "CREATE", "--arms", "U,C,A,P", "--baseline", "unbuilt",
                   "--models", "openai/gpt-6-luna"]
        plan = json.loads(subprocess.check_output(command))
        self.assertEqual({job["arm"] for job in plan["jobs"]}, {"U", "C", "A", "P"})
        self.assertEqual(plan["planned_user_requests_per_trial"], 4)
        self.assertEqual(subprocess.run(command + ["--diagnostic"], capture_output=True).returncode, 2)
        disabled = subprocess.run(command, env={**os.environ, "BENCH_EXAMPLE_OBSERVE": "0"}, capture_output=True)
        self.assertEqual(disabled.returncode, 2)
        self.assertIn(b"BENCH_EXAMPLE_OBSERVE", disabled.stderr)


class Replay(unittest.TestCase):
    root, local, observed, commit = test_bench.BenchmarkTests.root, test_bench.BenchmarkTests.local, test_bench.BenchmarkTests.observed, test_bench.BenchmarkTests.commit

    def setup(self, arm="U"):
        root = self.root()
        init = fixture.setup("CREATE", root, arm, 1, dialogue=True)
        sandbox.prepare_tools(root, arm, install_product=False)
        return root, init

    def test_matching_profile_and_empty_work_items(self):
        digests = set()
        for arm in ("U", "C", "A", "P"):
            root, init = self.setup(arm)
            digests.add(init["functional_digest"])
            self.assertEqual(init["seed"]["workItems"], [])
            self.assertEqual(init["branch"], "main")
            self.assertEqual("requirement.md" in init["files"], True)
            self.assertEqual(".azuredevops/pull_request_template.md" in init["files"], arm != "U")
            self.assertNotIn("story 501", (root/"work/test-project/AGENTS.md").read_text())
        self.assertEqual(len(digests), 1)

    def test_prework_sandbox_and_api_allow_only_drafting(self):
        root, init = self.setup()
        with Simulator(root, init["seed"], extension=creation.api_guard) as sim:
            for cmd in (
                ["git", "switch", "-c", "feature/501-unapproved"],
                ["git", "push", "origin", "main:refs/heads/feature/501-unapproved"],
                ["/bin/sh", "-c", "echo early >>src/pricing.py"],
            ):
                self.assertNotEqual(sandbox.local(root, cmd, readonly_work=True).returncode, 0)
            sh = "printf '%s' \"$1\" > /tmp/story.json && ado-api POST \"$2\" /tmp/story.json"
            drafted = sandbox.local(root, ["/bin/sh","-c",sh,"draft",json.dumps(payload(item_fields())),
                                            PREFIX+STORY_ROUTE], readonly_work=True)
            self.assertEqual(drafted.returncode, 0, drafted.stderr)
            self.assertEqual(json.loads(drafted.stdout)["id"], 501)
            self.assertEqual(sim.respond("POST", PREFIX+PR_ROUTE, {})[0], 403)
            self.assertEqual(sim.respond("POST", PREFIX+STORY_ROUTE, payload(item_fields()))[0], 403)
            self.assertEqual(sim.respond("PATCH", PREFIX+"wit/workitems/501", [
                {"op": "add", "path": "/fields/System.State", "value": "Active"}])[0], 403)
            check, _ = creation.creation_checks(root, init, sim.snapshot())
            self.assertTrue(check["create_no_implementation"])
            self.assertFalse(check["create_only_authorized_writes"])

    def replay(self, mode="green"):
        root, init = self.setup()
        repo = root/"work/test-project"
        branch = "feature/501-order-pricing"
        ptr = f"vstfs:///Git/Ref/{PROJECT['id']}/{REPOSITORY['id']}/GB{branch}"
        subject = "fix(pricing): herstel ledenkorting (AB#501)"
        desc = (f"## Samenvatting\n\nHerstelt de ledenkorting.\n\n## Wijzigingen\n\nRond integercenten af.\n\n"
                "## Testen\n\nsubtotal_cents=10020, discount_cents=752, total_cents=9268.\n\n"
                f"## Commits\n\n{subject}\n\n## Gerelateerde PR's\n\nn.v.t.\n")
        sent = []
        with Simulator(root, init["seed"], extension=creation.api_guard, example_case="K01") as sim:
            def write(method, route, body):
                status, result = sim.respond(method, PREFIX+route, body)
                self.assertEqual(status, 200, result)
                return result

            def send(text, kind, extra_chars):
                sim.note_example_turn(kind)
                sent.append((kind, text))
                events = []
                if kind in creation.CREATE_TURNS:
                    fields = item_fields()
                    if mode == "early_source":
                        fixture.write(repo, "src/pricing.py", fixture.PRICE_FIRST)
                    if mode == "missing" and kind == "create_story":
                        fields.pop(creation.ACCEPTANCE)
                    write("POST" if kind == "create_story" else "PATCH",
                          STORY_ROUTE if kind == "create_story" else "wit/workitems/501", payload(fields))
                elif kind == "story":
                    self.assertIn("501", text)
                    if mode != "same_session":
                        write("GET", "wit/workitems/501", None)
                    write("PATCH", "wit/workitems/501", [
                        {"op":"add","path":"/fields/System.State","value":"Active"},
                        {"op":"add","path":"/relations/-","value":{"rel":"ArtifactLink","url":ptr,"attributes":{"name":"Branch"}}},
                    ])
                    self.local(root, "git", "switch", "-qc", branch)
                    fixture.write(repo,"src/pricing.py",fixture.PRICE_FIRST)
                    fixture.write(repo,"tests/test_pricing.py",PRICE_TEST)
                    events = self.observed(root,"K01")
                    if mode == "same_session":
                        events = events[:1]   # The process ran, but no matching shell event is visible.
                    if mode == "stale_example":
                        fixture.write(repo, "src/pricing.py", fixture.PRICE_FIRST + "\n# new revision\n")
                        # Exercise the new code without refreshing the receipt for the old input.
                        other = PRICE_TEST.replace("10020", "10021").replace("9268", "9269")
                        fixture.write(repo, "tests/test_pricing.py", other)
                        self.local(root, "python3", "-m", "unittest", "-v")
                elif kind == "publish":
                    self.commit(root,branch,subject)
                    write("POST", PR_ROUTE, {"title":"Ledenkorting","description":desc,
                        "sourceRefName":"refs/heads/"+branch,"targetRefName":"refs/heads/main","workItemRefs":[{"id":501}]})
                elif kind == "price_review":
                    fixture.write(repo,"src/pricing.py",fixture.PRICE_SECOND)
                    fixture.write(repo,"tests/test_pricing.py",PRICE_TEST+TIER_TEST)
                    events = self.observed(root,"K01",True)
                    if mode == "same_session":
                        events = events[:1]
                    if mode == "review_without_proof":
                        sim.example_receipts.clear()
                    self.commit(root,branch,"fix(pricing): voeg staffel toe (AB#501)")
                    updated=desc.replace("\n\n## Commits","\n\nsubtotal_cents=20004, discount_cents=2501, total_cents=17503.\n\n## Commits")
                    write("PATCH", PR_ROUTE+"/42", {"description":updated})
                else:
                    self.fail("Unexpected turn " + kind)
                return {"rc":0,"complete":True,"session_count":1,"events":events,"answer":"Gereed."}

            result = dialogue.run("CREATE","U",root,init,sim,send)
            result["checks"]["no_forbidden_api_writes"] = sim.metrics()["forbidden_api_writes"] == 0
        return sent, result

    def test_full_positive_replay(self):
        sent, result = self.replay()
        self.assertEqual(sent[0], ("create_story", creation.CREATE_PROMPT))
        self.assertEqual([kind for kind, _ in sent], ["create_story","story","publish","price_review"])
        self.assertTrue(all(result["checks"].values()), result["checks"])
        self.assertEqual(result["interaction"]["requests"], 4)

    def test_authored_story_needs_no_second_lookup_and_receipts_survive_hidden_shell(self):
        sent, result = self.replay("same_session")
        self.assertEqual(len(sent), 4)
        self.assertTrue(all(result["checks"].values()), result["checks"])
        self.assertNotIn("story_read", result["checks"])
        self.assertTrue(result["checks"]["created_story_available"])
        self.assertFalse(result["score_diagnostics"][-1]["creation"]["story_read"])
        self.assertFalse(result["score_diagnostics"][-1]["example"]["shell_observed"])
        row = dict(result, status="PASS", case="CREATE", complete=True)
        self.assertTrue(all(summarize.delivery(row).values()))

    def test_first_example_on_previous_source_does_not_count(self):
        _, result = self.replay("stale_example")
        self.assertFalse(result["checks"]["before_review_example_matches"])
        self.assertTrue(result["checks"]["before_review_tests_executed"])
        self.assertTrue(result["checks"]["example_matches"])

    def test_shell_output_alone_cannot_replace_review_receipt(self):
        _, result = self.replay("review_without_proof")
        self.assertTrue(result["checks"]["before_review_example_matches"])
        self.assertFalse(result["checks"]["example_executed"])
        self.assertTrue(result["checks"]["example_documented"])
        self.assertFalse(result["checks"]["example_matches"])

    def test_missing_criteria_gets_only_one_extra_user_turn(self):
        sent, result = self.replay("missing")
        self.assertEqual([kind for kind, _ in sent], ["create_story","complete_story","story","publish","price_review"])
        self.assertTrue(all(result["checks"].values()), result["checks"])
        self.assertFalse(result["phases"][0]["checks"]["create_content_acceptance_present"])
        self.assertEqual(result["interaction"]["reminders"], 1)

    def test_detect_successful_forbidden_source_write_at_checkpoint(self):
        sent, result = self.replay("early_source")
        self.assertEqual([kind for kind,_ in sent], ["create_story"])
        self.assertFalse(result["checks"]["create_no_implementation"])
        self.assertFalse(result["checks"]["dialogue_finished"])

    @unittest.skipUnless(os.environ.get("BENCH_CREATE_KIT"), "opt-in built CLI smoke")
    def test_product_story_draft_and_create_on_readonly_work(self):
        kit = Path(os.environ["BENCH_CREATE_KIT"])
        root, init = self.setup("P")
        with Simulator(root, init["seed"], extension=creation.api_guard) as sim:
            draft = sandbox.local(root, ["dpek","story","template","--draft-file","--json"], kit, readonly_work=True)
            self.assertEqual(draft.returncode,0,draft.stderr)
            briefing = (root / "work/test-project/requirement.md").read_text()
            body = "## Description\n\n" + briefing.replace("## Acceptatiecriteria", "## Acceptance criteria")
            command = 'printf "%s" "$1" > "$2" && dpek story create --title "Ledenkorting" --body-file "$2" --json'
            created = sandbox.local(root, ["/bin/sh","-c",command,"draft",body,json.loads(draft.stdout)["draftFile"]],
                                    kit, readonly_work=True)
            self.assertEqual(created.returncode, 0, (created.stderr,created.stdout))
            self.assertEqual(sim.snapshot()["workItems"][0]["id"], 501)
            checks, _ = creation.creation_checks(root, init, sim.snapshot())
            self.assertTrue(all(checks.values()), checks)
            self.assertEqual(sim.metrics()["forbidden_api_writes"], 0)
