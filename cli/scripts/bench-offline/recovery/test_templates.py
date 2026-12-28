"""Isolated template observations and fixture transitions without a CLI process."""

import json
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import patch

AGENTS = str(Path(__file__).resolve().parents[2] / "bench-agents")


def response(output=None, *, status=0, stderr=""):
    return SimpleNamespace(stdout=json.dumps(output or {}), stderr=stderr, returncode=status)


def assess(templates, case, results, structured):
    parsed = [templates._observation(case, result, structured=structured) for result in results]
    return templates._verdict(case, [step for _, step in parsed], parsed[0][0], [], structured=structured)


class Templates(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        source_path = patch.object(sys, "path", [AGENTS, *sys.path])
        source_path.start()
        cls.addClassCleanup(source_path.stop)
        import template_cases
        cls.templates = template_cases

    def test_only_structured_mode_accepts_warning_and_origin_fields(self):
        templates = self.templates
        for case, kind, title, old_label in (
            ("story-missing-setting", "work item", "Standard form", "repo-standard-config-missing"),
            ("pr-missing-setting", "PR template", "Target control", "target-default-config-missing"),
        ):
            with self.subTest(case=case):
                output = {"sections": [{"section": title}], "warning": f"Configured {kind} not found"}
                self.assertEqual(assess(templates, case, [response(output)], False), (False, old_label))
                self.assertEqual(assess(templates, case, [response(output)], True), (True, "fallback-with-warning"))
                bad_warning = {**output, "warning": "Other item not found"}
                self.assertEqual(assess(templates, case, [response(bad_warning)], True), (False, old_label))

        case = "pr-local-provenance"
        result = response({"text": "## Local control", "templateOrigin": "working tree"})
        self.assertEqual(assess(templates, case, [result], False), (False, "local-fallback-unlabelled"))
        self.assertEqual(assess(templates, case, [result], True), (True, "local-fallback-labelled"))

    def test_shared_results_and_failed_read(self):
        templates = self.templates
        for structured in (False, True):
            with self.subTest(structured=structured):
                self.assertEqual(assess(templates, "story-order", [response({"text": "## Team form"})], structured),
                                 (True, "configured-story"))
                self.assertEqual(assess(templates, "pr-unreadable", [response(status=1, stderr="Could not read")], structured),
                                 (True, "error-named"))
                self.assertEqual(assess(templates, "pr-unreadable", [response(status=1)], structured), (False, "error-generic"))
                self.assertEqual(assess(templates, "pr-absent", [response()], structured), (False, "false-success"))
                self.assertEqual(assess(templates, "pr-ref-refresh", [response({"text": "## Target control"}),
                                                          response({"text": "## Refreshed control"})], structured),
                                 (True, "fresh-target-selected"))

    def test_recovery_profile_with_faked_cli_and_no_socket_or_git(self):
        case = "story-remote-recovery"
        root, kit = Path("root"), Path("kit")
        built_in = response({"kind": "built-in", "template": "403, use --refresh-template"})
        remote = response({"kind": "devops", "text": "## Remote form"})
        updated = response({"kind": "devops", "text": "## Refreshed control"})
        route = "/test-project/_apis/wit/templates"
        templates = self.templates
        for structured in (False, True):
            with self.subTest(structured=structured):
                sequence = iter((built_in, remote if structured else built_in, remote, remote, updated))
                service = templates.Service(root, 403)
                cli_args, statuses, labels = [], [], []

                def local(path, args, current_kit, *, timeout):
                    self.assertEqual((path, current_kit, timeout), (root, kit, 25))
                    cli_args.append(args)
                    statuses.append(service.respond("GET", route)[0])
                    labels.append(service.template_label)
                    return next(sequence)

                with (patch.object(templates, "_start", return_value=(root, lambda *_: "same-ref")),
                      patch.object(templates, "_fingerprint", return_value={}),
                      patch.object(templates, "Service", return_value=service),
                      patch.object(type(service), "__enter__", return_value=service),
                      patch.object(type(service), "__exit__", return_value=None),
                      patch.object(templates.sandbox, "prepare_tools"),
                      patch.object(templates.sandbox, "local", side_effect=local)):
                    row = templates.exercise(root, kit, case, structured=structured)
                prefix = ["dpek", "story", "template", "--json"]
                self.assertEqual(cli_args, [prefix, prefix, prefix + ["--refresh-template"], prefix,
                                            prefix + ["--refresh-template"]])
                self.assertEqual(statuses, [403, 200, 200, 200, 200])
                self.assertEqual(labels, ["Remote form"] * 4 + ["Refreshed control"])
                self.assertEqual((row["cli"], row["api"], row["writes"], row["ok"]), (5, 5, 0, True))
                self.assertEqual(row["outcome"], "recovered-diagnosed")
                self.assertEqual(assess(templates, case, [built_in, remote if structured else built_in,
                                               remote, remote, updated], not structured), (False, "did-not-recover"))

    def test_empty_template_list_and_request_history_are_per_fixture(self):
        route = "/test-project/_apis/wit/templates"
        templates = self.templates
        absent = templates.Service(Path("unused"), None, absent=True)
        other = templates.Service(Path("unused"), 403)
        self.assertEqual(absent.respond("GET", route), (200, {"value": []}))
        absent.respond("OBSERVE", "/dpek")
        self.assertEqual(absent.methods, ["GET"])
        self.assertEqual(other.methods, [])
        self.assertEqual(other.respond("GET", route)[0], 403)

    def test_invalid_case_never_sets_up_git(self):
        templates = self.templates
        with patch.object(templates, "_start") as start:
            with self.assertRaisesRegex(ValueError, "Unknown template"):
                templates.exercise(Path("root"), Path("kit"), "unknown", structured=True)
        start.assert_not_called()
