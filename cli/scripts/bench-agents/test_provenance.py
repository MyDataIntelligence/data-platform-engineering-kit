"""No model, Git, network or credentials needed."""
from pathlib import Path
import tempfile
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
