"""No model, Git, network or credentials needed."""
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
import json
from pathlib import Path
import tempfile
import threading
from types import SimpleNamespace
from unittest.mock import patch
import unittest

import run
from api import Simulator, PREFIX


class Provenance(unittest.TestCase):
    def test_digest_covers_implementation_and_pack_independently(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for name in ("pack", "dist"):
                (root / name).mkdir()
            (root / "package.json").write_text('{"version":"1.0.0"}')
            (root / "dist/cli.js").write_text("import './run.js'")
            (root / "dist/run.js").write_text("true")
            a = run.kit_info(root)
            (root / "dist/run.js").write_text("false")
            b = run.kit_info(root)
            self.assertEqual(a["cli_sha256"], b["cli_sha256"])
            self.assertNotEqual(a["run_sha256"], b["run_sha256"])
            self.assertNotEqual(a["dist_sha256"], b["dist_sha256"])
            self.assertEqual(a["pack_sha256"], b["pack_sha256"])
            (root / "pack/body.md").write_text("Changed")
            self.assertNotEqual(b["pack_sha256"], run.kit_info(root)["pack_sha256"])

    def test_discovery_does_not_count_as_reading_the_story_or_writing(self):
        sim = Simulator(".", {"workItems": [{"id": 2345, "fields": {
            "System.Title": "Test", "Microsoft.VSTS.Common.AcceptanceCriteria": "Required"}}], "prs": []})
        self.assertEqual(sim.respond("GET", "/ferron-test/_apis/connectionData")[0], 200)
        code, result = sim.respond("POST", PREFIX+"wit/wiql", {"query":
            "SELECT [System.Id] FROM WorkItems WHERE [System.AssignedTo] = @Me"})
        self.assertEqual((code, result["workItems"]), (200, [{"id": 2345}]))
        code, result = sim.respond("GET", PREFIX+"wit/workitems?ids=2345&fields=System.Title")
        self.assertEqual(result["value"][0]["fields"], {"System.Title": "Test"})
        self.assertNotIn("storyReads", sim.snapshot())
        self.assertEqual(sim.respond("POST", PREFIX+"wit/workitemsbatch", {"ids": [2345]})[0], 200)
        self.assertEqual(sim.snapshot()["storyReads"], [2345])
        self.assertEqual(sim.metrics()["forbidden_api_writes"], 0)
        self.assertEqual(sim.metrics()["api_requests"], 4)
        self.assertEqual(sim.metrics()["api_routes"]["POST:wit/wiql:200"], 1)

    def test_discovery_rejects_bad_inputs_and_metrics_are_bounded(self):
        sim = Simulator(".", {"workItems": [], "prs": []})
        for query in ("", "DELETE workitems", "SELECT id FROM WorkItems; SELECT id FROM WorkItems"):
            self.assertEqual(sim.respond("POST", PREFIX+"wit/wiql", {"query":query})[0], 400)
        for ids in ([], list(range(201)), ["invalid"], None):
            self.assertEqual(sim.respond("POST", PREFIX+"wit/workitemsbatch", {"ids":ids})[0], 400)
        self.assertEqual(sim.respond("GET", PREFIX+"secret-path?user=private-value")[0], 404)
        self.assertNotIn("secret", str(sim.metrics()))
        self.assertNotIn("private", str(sim.metrics()))
        self.assertEqual(sim.metrics()["api_requests"], 8)
        self.assertEqual(sim.metrics()["api_routes"]["GET:other:404"], 1)


    def test_each_turn_requires_its_own_completed_response_and_session(self):
        def finish(session="session-a", reason="stop"):
            return {"type": "step_finish", "sessionID": session, "part": {
                "reason": reason, "tokens": {"input": 10, "output": 4}}}

        for label, second, rc, expected in (
                ("valid", [finish()], 0, "PASS"),
                ("empty", [], 0, "client"),
                ("text-only", [{"type": "text", "sessionID": "session-a", "part": {"text": "ok"}}], 0, "client"),
                ("incomplete", [finish(reason="tool-calls")], 0, "client"),
                ("different-session", [finish("session-b")], 0, "nested"),
                ("timeout", [], 124, "timeout")):
            with self.subTest(label=label), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                args = SimpleNamespace(output=root / "results", kits={}, dialogue=True, timeout=1)
                args.output.mkdir()
                job = {"case": "K01", "arm": "U", "model": "synthetic", "rep": 1}
                seen = []

                def conversation(case, arm, path, init, simulator, send, **kw):
                    seen.append(send("first", "story")["complete"])
                    seen.append(send("second", "publish")["complete"])
                    return {"checks": {"both_turns": all(seen)}}

                with (patch.object(run.sandbox, "private_root", side_effect=lambda: tempfile.TemporaryDirectory(dir=root)),
                      patch.object(run.fixture, "setup", return_value={"functional_digest": "synthetic", "seed": {}}),
                      patch.object(run.sandbox, "prepare_tools"),
                      patch.object(run.sandbox, "connect_profile", return_value={}),
                      patch.object(run.sandbox, "opencode_command", return_value=[]),
                      patch.object(run, "launch", side_effect=[(0, 0.1, [finish()]), (rc, 0.1, second)]),
                      patch("dialogue.run", side_effect=conversation)):
                    result = run.run_trial(job, args)
                self.assertEqual(seen, [True, expected == "PASS"])
                self.assertEqual(result["status"], "PASS" if expected == "PASS" else "INFRA")
                self.assertEqual(result["infra"], "" if expected == "PASS" else expected)
                self.assertEqual(result["complete"], expected == "PASS")
                self.assertEqual(result["total"], 28 if expected == "PASS" else None)
                self.assertEqual(result["turns"], 2)


class Collection(unittest.TestCase):
    quota = {"type": "session.error", "error": "quota exceeded"}
    success = [{"type": "text", "sessionID": "s", "part": {"text": "quota"}},
               {"type": "step_finish", "sessionID": "s", "part": {
                    "reason": "stop", "tokens": {"input": 10, "output": 4}}}]

    def collect(self, launch, *, workers=1, code=2, dialogue=True, command=None, audit=None):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        args = SimpleNamespace(output=root / "results", kits={}, dialogue=dialogue, timeout=1, workers=workers)
        args.output.mkdir()
        jobs = [{"case": "K01", "arm": "U", "model": "openai/test#low", "rep": n} for n in range(1, 6)]
        stdout = StringIO()
        with (patch.dict(run.os.environ, {"BENCH_EXAMPLE_OBSERVE": "0"}),
              patch.object(run.sandbox, "private_root", side_effect=lambda: tempfile.TemporaryDirectory(dir=root)),
              patch.object(run.fixture, "setup", return_value={"functional_digest": "test", "seed": {}, "files": {}}),
              patch.object(run.fixture, "snapshot", return_value={}),
              patch.object(run.fixture, "score", side_effect=lambda *a, **k: {"synthetic": True}),
              patch.object(run.fixture, "review_snapshot", return_value={"synthetic": True}),
              patch.object(run.fixture, "prompt", return_value=("synthetic", 0)),
              patch.object(run, "Simulator") as simulator,
              patch.object(run.sandbox, "prepare_tools"),
              patch.object(run.sandbox, "connect_profile", return_value={}),
              patch.object(run.sandbox, "opencode_command", side_effect=command or (lambda *a: a[5])),
              patch.object(run.model_audit, "inspect", side_effect=audit, return_value={"status": "verified", "token_status": "match"}),
              patch.object(run, "launch", side_effect=launch) as launched,
              redirect_stdout(stdout), redirect_stderr(StringIO())):
            sim = simulator.return_value.__enter__.return_value
            sim.metrics.return_value = {"forbidden_api_writes": 0}
            sim.snapshot.return_value = {"prs": []}
            if code:
                with self.assertRaises(SystemExit) as stopped:
                    run.collect(jobs, args)
                self.assertEqual(stopped.exception.code, code)
            else:
                run.collect(jobs, args)
        self.output = args.output
        rows = [json.loads(path.read_text()) for path in args.output.glob("*/result.json")]
        if code != 1:
            self.assertEqual(len(rows), len(list(args.output.iterdir())))
        self.assertTrue(all(row["error_type"] is None for row in rows), rows)
        self.calls = [(int(c.args[0].split("-")[-2]), c.args[2]) for c in launched.call_args_list]
        self.counts = json.loads(stdout.getvalue().splitlines()[-1])
        return {r["rep"]: r for r in rows}

    def test_first_quota_stops_even_when_timeout_takes_precedence(self):
        for rc, reason in ((1, "quota"), (124, "timeout")):
            with self.subTest(rc=rc):
                rows = self.collect(lambda *a: (rc, 0.25, [self.quota]))
                self.assertEqual(self.calls, [(1, 1)])
                self.assertEqual(self.counts, {"INFRA": 1})
                self.assertEqual(set(rows), {1})
                self.assertTrue(rows[1]["quota_error"])
                self.assertEqual((rows[1]["infra"], rows[1]["seconds"]), (reason, 0.25))

    def test_quota_survives_an_unreadable_measurement_in_the_same_turn(self):
        for events in ([None, self.quota], [self.quota, {"type": "step_finish", "part": {"tokens": {"input": "?"}}}]):
            with self.subTest(events=events):
                def launch(tag, root, turn, timeout):
                    if tag.endswith("-2-U"):
                        return 1, 0.125, events
                    return 0, 0.125, self.success

                rows = self.collect(launch, code=1, dialogue=False)
                self.assertEqual(self.calls, [(1, 1), (1, 2), (2, 1)])
                self.assertEqual(self.counts, {"PASS": 1, "error": 1})
                self.assertEqual(set(rows), {1})
                self.assertEqual((self.output / "quota.stop").read_bytes(), b"")
                self.assertEqual(len(list(self.output.iterdir())), 3)

    def test_quota_during_a_turn_and_during_setup_preserves_only_sent_turns(self):
        # Both peers must encounter the stop before the quota row is published.
        ready = threading.Barrier(3, timeout=5)
        observed, drained = threading.Event(), threading.Barrier(3, timeout=5)

        def command(root, arm, kit, model, text, tag, session):
            if tag.endswith("-3-U"):
                ready.wait()
                self.assertTrue(observed.wait(5))
            return tag

        def launch(tag, root, turn, timeout):
            self.assertEqual(turn, 1)
            ready.wait()
            if tag.endswith("-1-U"):
                return 1, 0.25, [self.quota]
            self.assertTrue(observed.wait(5))
            return 0, 0.5, self.success

        def audit(root, session, tag, model, metrics, models):
            if metrics["quota_error"]:
                observed.set()
            drained.wait()
            return {"status": "verified", "token_status": "match"}

        rows = self.collect(launch, workers=3, command=command, audit=audit)
        self.assertCountEqual(self.calls, [(1, 1), (2, 1)])
        self.assertEqual(self.counts, {"INFRA": 3})
        self.assertEqual(set(rows), {1, 2, 3})
        self.assertEqual(rows[1]["infra"], "quota")
        for rep in (2, 3):
            self.assertEqual(rows[rep]["infra"], "quota_stop")
            self.assertFalse(rows[rep]["quota_error"])
            self.assertIsNone(rows[rep]["total"])
            self.assertEqual(rows[rep]["interaction"]["user_turns"], rows[rep]["turns"])
        self.assertEqual((rows[2]["turns"], rows[2]["observed_tokens"], rows[2]["seconds"]), (1, 14, 0.5))
        self.assertEqual([p["kind"] for p in rows[2]["phases"]], ["story"])
        self.assertEqual((rows[3]["turns"], rows[3]["phases"]), (0, []))

    def test_quota_keeps_the_result_of_a_peer_finishing_its_last_turn(self):
        ready, observed = threading.Barrier(2, timeout=5), threading.Event()

        def launch(tag, root, turn, timeout):
            if tag.endswith("-1-U"):
                ready.wait()
                return 1, 0.25, [self.quota]
            if turn == 2:
                ready.wait()
                self.assertTrue(observed.wait(5))
            return 0, 0.5, self.success

        def audit(root, session, tag, model, metrics, models):
            if metrics["quota_error"]:
                observed.set()
            return {"status": "verified", "token_status": "match"}

        rows = self.collect(launch, workers=2, dialogue=False, audit=audit)
        self.assertCountEqual(self.calls, [(1, 1), (2, 1), (2, 2)])
        self.assertEqual(self.counts, {"INFRA": 1, "PASS": 1})
        self.assertEqual((rows[2]["status"], rows[2]["total"], rows[2]["seconds"]), ("PASS", 28, 1))

    def test_plain_error_and_success_keep_order_and_do_not_retry(self):
        def launch(tag, root, turn, timeout):
            if tag.endswith("-2-U"):
                return 1, 0.125, [{"type": "error", "error": "client unavailable"}]
            return 0, 0.125, self.success

        rows = self.collect(launch, code=0, dialogue=False)
        self.assertEqual(self.calls, [(n, t) for n in range(1, 6) for t in ((1,) if n == 2 else (1, 2))])
        self.assertEqual(self.counts, {"PASS": 4, "INFRA": 1})
        self.assertEqual(rows[2]["infra"], "client")
        self.assertEqual((rows[5]["turns"], rows[5]["seconds"], rows[5]["total"]), (2, 0.25, 28))

    def test_worker_exception_is_counted_once_and_dispatch_continues(self):
        stdout = StringIO()
        row = dict(tag="second", status="FAIL", infra="", seconds=1, total=3, tool_calls=0)
        with (patch.object(run, "run_trial", side_effect=[RuntimeError(), row]) as trial,
              redirect_stdout(stdout), self.assertRaises(SystemExit) as stopped):
            run.collect([1, 2], SimpleNamespace(workers=1))
        self.assertEqual(stopped.exception.code, 1)
        self.assertEqual([call.args[0] for call in trial.call_args_list], [1, 2])
        self.assertEqual(json.loads(stdout.getvalue().splitlines()[-1]), {"error": 1, "FAIL": 1})

    def test_plan_never_opens_provider(self):
        output = StringIO()
        with (patch.object(run.sys, "argv", ["run.py", "--plan", "--models", "openai/test"]),
              patch.object(run.os, "umask"), patch.object(run.sandbox, "executable") as probe,
              patch.object(run.sandbox, "connect_profile") as profile, patch.object(run, "collect") as collect,
              redirect_stdout(output)):
            run.main()
        self.assertTrue(json.loads(output.getvalue())["jobs"])
        probe.assert_not_called()
        profile.assert_not_called()
        collect.assert_not_called()
