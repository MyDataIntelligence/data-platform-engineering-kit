"""Model-provenance regressions using only a synthetic disposable SQLite database."""
from __future__ import annotations

import json
from pathlib import Path
import sqlite3
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import model_audit
import run

REQUEST = "openai/gpt-6-luna#low"
SESSION = "private-session-do-not-persist"
TAG = "K01-openai_gpt-6-luna_low-1-U"
METRICS = {"uncached": 20, "cache": 11, "cache_write": 13, "output": 17, "reasoning": 19}
MODEL = {"providerID": "openai", "id": "gpt-6-luna", "variant": "low"}
SCHEMA = """
CREATE TABLE session_v2(id TEXT PRIMARY KEY, title TEXT, parent_id TEXT, fork_session_id TEXT,
    tokens_input INTEGER,tokens_cache_read INTEGER,tokens_cache_write INTEGER,tokens_output INTEGER,tokens_reasoning INTEGER);
CREATE TABLE session_message(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,seq INTEGER,data TEXT);
"""


def database(root, models=({"model": MODEL},), *, title="Bench " + TAG, parent=None, extra_session=False):
    profile = root / "home/.local/share/opencode"
    profile.mkdir(parents=True, exist_ok=True)
    file = profile / "opencode.db"
    with sqlite3.connect(file) as db:
        db.executescript(SCHEMA)
        db.execute("INSERT INTO session_v2 VALUES(?,?,?,?,?,?,?,?,?)", (SESSION,title,parent,None,7,11,13,17,19))
        if extra_session:
            db.execute("INSERT INTO session_v2 VALUES(?,?,?,?,?,?,?,?,?)", ("child-secret","other",SESSION,None,0,0,0,0,0))
        # A conflicting *user* selection is not evidence that the actual assistant used another model.
        db.execute("INSERT INTO session_message VALUES(?,?,?,?,?)", ("user-secret",SESSION,"user",0,json.dumps({
            "model": {"providerID":"other","id":"other"}, "text":"private prompt"})))
        for index, value in enumerate(models, 1):
            payload = value if isinstance(value, str) else json.dumps({**value, "content": "private answer", "credentialID": "private credential"})
            db.execute("INSERT INTO session_message VALUES(?,?,?,?,?)", (f"secret-id-{index}",SESSION,"assistant",index,payload))
    return file


class ModelAudit(unittest.TestCase):
    def inspect(self, root, metrics=METRICS):
        return model_audit.inspect(root, SESSION, TAG, REQUEST, metrics)

    def test_current_schema_and_legacy_match_without_leaking_session_or_text(self):
        for models in (({"model": MODEL},), ({"providerID":"openai","modelID":"gpt-6-luna","variant":"low"},),
                       ({"model": MODEL}, {"providerID":"openai","modelID":"gpt-6-luna","variant":"low"})):
            with self.subTest(models=len(models)), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                db = database(root, models)
                before = db.read_bytes()
                result = self.inspect(root)
                self.assertEqual(result["status"],"verified")
                self.assertEqual(result["model_match"],len(models))
                self.assertEqual(result["variant_match"],len(models))
                self.assertEqual(result["token_status"],"match")
                self.assertEqual(result["observed"], [{"model":"openai/gpt-6-luna","variant":"low","assistant_records":len(models)}])
                self.assertEqual(db.read_bytes(),before)
                serialized = json.dumps(result)
                for secret in (SESSION,"private prompt","private answer","private credential","secret-id"):
                    self.assertNotIn(secret,serialized)

    def test_mismatch_and_variant_mismatch_include_only_approved_labels(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            database(root, ({"model": MODEL}, {"model": {"providerID":"openai","id":"gpt-6.2-sol","variant":"high"}},
                            {"model": {"providerID":"secret-provider","id":"secret-model","variant":"secret-variant"}}))
            result = self.inspect(root)
            self.assertEqual((result["status"],result["model_mismatch"],result["variant_mismatch"]),("mismatch",2,2))
            self.assertIn({"model":"openai/gpt-6.2-sol","variant":"high","assistant_records":1},result["observed"])
            self.assertNotIn("secret",json.dumps(result))
        result = model_audit.compare([("openai","gpt-6-luna","high",None,None,None)],REQUEST)
        self.assertEqual((result["model_status"],result["variant_status"],result["status"]),("verified","mismatch","mismatch"))

    def test_unknown_when_missing_invalid_or_conflicting_metadata_and_no_work(self):
        for values in ((), ({},), ("not-json",), ({"model": {"providerID":"openai","id":"gpt-6-luna"}},),
                       ({"model": MODEL, "modelID":"conflicting"},)):
            with self.subTest(values=values), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                database(root, values)
                self.assertEqual(self.inspect(root)["status"],"unknown")

    def test_one_known_wrong_part_is_a_mismatch(self):
        result = model_audit.compare([("wrong",None,None,None,None,None)],REQUEST)
        self.assertEqual(result["model_status"],"mismatch")
        self.assertEqual(result["status"],"mismatch")

    def test_no_requested_variant_does_not_require_variant_metadata(self):
        result = model_audit.compare([("openai","gpt-6-luna",None,None,None,None)],REQUEST.split("#")[0])
        self.assertEqual(result["status"],"verified")
        self.assertEqual(result["variant_status"],"not_requested")

    def test_unknown_on_missing_profile_schema_or_root_identity(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            self.assertEqual(self.inspect(root)["status"],"unknown")
            profile=root/"home/.local/share/opencode"
            profile.mkdir(parents=True)
            with sqlite3.connect(profile/"opencode.db") as db:
                db.execute("CREATE TABLE irrelevant(secret TEXT)")
            self.assertEqual(self.inspect(root)["status"],"unknown")
        for kwargs in ({"title":"wrong"}, {"parent":"not-root"}):
            with tempfile.TemporaryDirectory() as tmp:
                root=Path(tmp)
                database(root,**kwargs)
                self.assertEqual(self.inspect(root)["status"],"unknown")

    def test_refuses_redirected_database(self):
        with tempfile.TemporaryDirectory() as tmp:
            top=Path(tmp)
            original=database(top/"outside")
            profile=top/"work/home/.local/share/opencode"
            profile.mkdir(parents=True)
            (profile/"opencode.db").symlink_to(original)
            self.assertEqual(self.inspect(top/"work")["status"],"unknown")

    def test_reports_token_delta_and_extra_session_separately(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            database(root, extra_session=True)
            result=self.inspect(root,{**METRICS,"output":18})
            self.assertEqual(result["status"],"verified")
            self.assertEqual(result["token_status"],"mismatch")
            self.assertEqual(result["profile_sessions"],2)
            self.assertEqual(self.inspect(root,{})["token_status"],"unknown")

    def test_summary_separates_verified_mismatch_unknown_and_non_opencode(self):
        from summarize import summarize_attempts
        rows=[{"status":"PASS","model_audit":{"status":"verified","token_status":"match"}},
              {"status":"INFRA","infra":"model_routing","model_audit":{"status":"mismatch","token_status":"mismatch"}},
              {"status":"PASS"}, {"status":"PASS","client":"Claude Code"}]
        report=summarize_attempts(rows,None)
        self.assertEqual(report["model_audit"], {"verified":1,"mismatch":1,"unknown":1,"not_applicable":1})
        self.assertEqual(report["token_audit"], {"match":1,"mismatch":1,"unknown":1,"not_applicable":1})
        self.assertEqual(report["outcomes"]["PASS"],3)

    def test_runner_marks_wrong_model_infra_before_cleanup_and_keeps_claude_compatible(self):
        events=[{"type":"step_finish","sessionID":SESSION,"part":{"reason":"stop","tokens":{
            "input":7,"cache":{"read":11,"write":13},"output":17,"reasoning":19}}}]
        for requested, expected, actual, extra_session, metric_delta in (
            (REQUEST,"PASS",MODEL,False,False),
            (REQUEST,"model_routing",{**MODEL,"id":"gpt-6.2-sol"},False,False),
            (REQUEST,"nested",MODEL,True,False),
            (REQUEST,"PASS",MODEL,False,True),
            ("claude-opus-5-6#low","PASS",MODEL,False,False),
        ):
            with self.subTest(expected=expected,requested=requested,metric_delta=metric_delta), tempfile.TemporaryDirectory() as tmp:
                parent=Path(tmp)
                output=parent/"results";output.mkdir()
                args=SimpleNamespace(output=output,kits={},dialogue=True,timeout=1,client_version="2.6.1")
                private=[]
                def launch(command,root,turn,timeout):
                    private.append(root)
                    database(root,({"model":actual},),extra_session=extra_session)
                    if metric_delta:
                        database_file=root/"home/.local/share/opencode/opencode.db"
                        with sqlite3.connect(database_file) as db:
                            db.execute("UPDATE session_v2 SET tokens_output=999")
                    return 0,.1,events
                def conversation(case,arm,root,init,sim,send,**kw):
                    send("private user message","story")
                    return {"checks":{"synthetic":True}}
                with (patch.object(run.sandbox,"private_root",side_effect=lambda: tempfile.TemporaryDirectory(dir=parent)),
                      patch.object(run.fixture,"setup",return_value={"functional_digest":"synthetic","seed":{}}),
                      patch.object(run.sandbox,"prepare_tools"),
                      patch.object(run.sandbox,"connect_profile",return_value={}),
                      patch.object(run.sandbox,"opencode_command",return_value=[]),
                      patch.object(run,"launch",side_effect=launch),
                      patch("dialogue.run",side_effect=conversation)):
                    result=run.run_trial({"case":"K01","arm":"U","model":requested,"rep":1},args)
                self.assertFalse(private[0].exists())
                self.assertEqual(result["checks"]["synthetic"],True)
                if expected=="PASS":
                    self.assertEqual(result["status"],"PASS")
                else:
                    self.assertEqual((result["status"],result["infra"]),("INFRA",expected))
                if requested.startswith("openai/"):
                    self.assertEqual(result["client_version"],"2.6.1")
                    self.assertEqual(result["total"],None if expected!="PASS" or metric_delta else 67)
                    self.assertEqual(result["observed_tokens"],67)
                else:
                    self.assertNotIn("model_audit",result)
                    self.assertEqual(result["total"],67)
                self.assertNotIn(SESSION,json.dumps(result))


if __name__=="__main__":
    unittest.main()
