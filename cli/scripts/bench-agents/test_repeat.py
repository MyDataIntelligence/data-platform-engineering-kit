"""Offline checks for the benchmark entry point; no model client is invoked."""
from contextlib import nullcontext, redirect_stderr, redirect_stdout
import hashlib
from io import BytesIO, StringIO
import json
import os
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch

import components
import repeat
import targets


BLOCK = ("K01", targets.MODELS[0], 151)
NEW_KIT = {field: "3" * 64 for field in ("cli_sha256", "run_sha256", "dist_sha256", "pack_sha256")}
NEW_KIT["version"] = "1.5.0"


def sample(directory, block=None, failure="timeout"):
    directory.mkdir()
    design = json.loads(repeat.plan(1, block))
    design.update(kits={"A": repeat.BASE_KIT, "P": NEW_KIT}, client="OpenCode",
                  client_version=targets.CLIENT_VERSION)
    (directory / "design.json").write_text(json.dumps(design))
    if failure:
        key = (*BLOCK, "U")
        output = directory / targets.result_name(key)
        output.mkdir()
        (output / "result.json").write_text(json.dumps({
            "case": key[0], "model": key[1], "rep": key[2], "arm": key[3],
            "status": "INFRA", "infra": failure, "rc": 124 if failure == "timeout" else 0,
        }))


class Repeat(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)

    def test_default_and_next_registered_plans(self):
        with patch.dict(os.environ, {"BENCH_EXAMPLE_OBSERVE": "0"}):
            raw = repeat.plan(1)
            plan = json.loads(raw)
        self.assertEqual(hashlib.sha256(raw).hexdigest(),
                         "37fd84d0172c365be647b7b52c3ea79eb369c8b6baf21b481d6ac6f9f7954570")
        self.assertEqual(len(plan["jobs"]), 128)
        self.assertEqual(plan["reps"], [151, 152, 153, 154])
        self.assertEqual(plan["seed"], 150127)
        self.assertTrue(plan["cli_output"] and plan["example_observation"])
        following = json.loads(repeat.plan(2))
        self.assertEqual(following["seed"], 150128)
        self.assertEqual(following["reps"], [155, 156, 157, 158])
        for design in (plan, following):
            self.assertEqual(len(targets.primary_plan(design)), 128)

    def test_modes_reject_ambiguous_or_unasked_side_effects(self):
        invalid = [
            ["--output", "fresh"], ["--retry", "a", *map(str, BLOCK)],
            ["--run"], ["--run", "--output", "x", "--retry", "a", *map(str, BLOCK)],
            ["--assess", "x", "--kit", "q"], ["--round", "0"],
            ["--run", "--output", "x", "--baseline", "a", "--tarball", "b"],
            ["--check", "--run"], ["--check", "--output", "x"], ["--check", "--round", "1"],
            ["--ru", "--output", "x"],
        ]
        for argv in invalid:
            with self.subTest(argv=argv), redirect_stderr(StringIO()), self.assertRaises(SystemExit) as caught:
                repeat.parse_args(argv)
            self.assertEqual(caught.exception.code, 2)

    def test_would_not_overwrite_existing_or_linked_output(self):
        link = self.root / "dangling"
        link.symlink_to(self.root / "elsewhere")
        for path in (self.root, link):
            with self.assertRaisesRegex(repeat.RepeatError, "fresh output"):
                repeat.fresh_output(path)
        self.assertFalse((self.root / "elsewhere").exists())
        repeat.archive_root(self.root / "new").mkdir()
        with self.assertRaisesRegex(repeat.RepeatError, "retry archive"):
            repeat.fresh_output(self.root / "new")

    def test_local_checks_do_not_fetch_the_baseline_or_invoke_models(self):
        args = repeat.parse_args(["--check"])
        message = StringIO()
        with (
            patch.object(repeat.sandbox, "check_kit", lambda path: path),
            patch.object(repeat.sandbox, "executable", return_value="npm"),
            patch.object(repeat, "check_client") as probe,
            patch.object(repeat, "baseline_modules") as modules,
            patch.object(repeat.run, "kit_info", return_value=NEW_KIT),
            patch.object(repeat.sp, "run", side_effect=AssertionError("unexpected command")),
            redirect_stdout(message),
        ):
            self.assertEqual(repeat.check_local(args), 0)
        modules.assert_called_once()
        probe.assert_called_once_with(targets.CLIENT_VERSION)
        self.assertIn("1.5.0", message.getvalue())

    def test_assess_rejects_an_unpinned_baseline_even_with_the_right_version(self):
        main = self.root / "altered"
        sample(main)
        file = main / "design.json"
        design = json.loads(file.read_text())
        design["kits"]["A"]["pack_sha256"] = "b" * 64
        file.write_text(json.dumps(design))
        with self.assertRaisesRegex(repeat.RepeatError, "pinned"):
            repeat.assess_saved(main)

    def test_isolated_pack_uses_distinct_npm_config_files_and_no_user_credentials(self):
        with (
            patch.dict(os.environ, {"NODE_AUTH_TOKEN": "private", "NPM_CONFIG_USERCONFIG": "outside"}),
            patch.object(repeat.sp, "run", return_value=repeat.sp.CompletedProcess([], 0)) as command,
        ):
            repeat.npm_pack(self.root)
        env = command.call_args.kwargs["env"]
        self.assertNotIn("NODE_AUTH_TOKEN", env)
        self.assertIn("--ignore-scripts", command.call_args.args[0])
        self.assertNotEqual(env["NPM_CONFIG_USERCONFIG"], env["NPM_CONFIG_GLOBALCONFIG"])
        for key in ["NPM_CONFIG_USERCONFIG", "NPM_CONFIG_GLOBALCONFIG"]:
            self.assertEqual(Path(env[key]).parent, self.root / "npm-home")

    def test_digest_precedes_extraction(self):
        invalid = self.root / "invalid.tgz"
        invalid.write_bytes(b"synthetic mismatching content")
        with self.assertRaisesRegex(repeat.RepeatError, "pinned 1.4.0 SHA-256"):
            repeat.verified_archive(invalid)

    def test_archive_rejects_traversal_and_nonregular_members(self):
        for i, (name, kind) in enumerate((
                ("package/../../escaped", tarfile.REGTYPE),
                ("/package/outside", tarfile.REGTYPE),
                ("package/unsafe", tarfile.SYMTYPE),
                ("package/linked", tarfile.LNKTYPE),
                ("package/device", tarfile.CHRTYPE),
                ("package/a\\evil.txt", tarfile.REGTYPE),
        )):
            with self.subTest(name=name, kind=kind):
                encoded = BytesIO()
                with tarfile.open(fileobj=encoded, mode="w:gz") as archive:
                    info = tarfile.TarInfo(name)
                    info.type = kind
                    info.linkname = "../outside"
                    archive.addfile(info)
                with self.assertRaisesRegex(repeat.RepeatError, "unsafe"):
                    repeat.unpack(encoded.getvalue(), self.root / f"fixture-{i}")
        self.assertFalse((self.root / "escaped").exists())

    @unittest.skipUnless(os.environ.get("DPEK_REPEAT_TEST_TARBALL"), "optional local release artifact")
    def test_real_baseline_archive_and_installed_lock(self):
        local = Path(os.environ["DPEK_REPEAT_TEST_TARBALL"])
        with patch.object(repeat, "npm_pack", side_effect=AssertionError("unexpected npm")):
            with repeat.baseline(None, local) as baseline:
                self.assertEqual(repeat.run.kit_info(baseline), repeat.BASE_KIT)
                self.assertEqual((baseline / "node_modules").resolve(), (repeat.CLI / "node_modules").resolve())

    def retry_args(self, directory):
        return repeat.parse_args(["--run", "--retry", str(directory), *map(str, BLOCK)])

    def test_quota_and_unstarted_block_refuse_retry_without_opening_client(self):
        for i, (failure, message) in enumerate((("quota", "hit quota"), ("quota_stop", "hit quota"),
                                                ("timeout", "hit quota"), (None, "observed infrastructure failure"))):
            run = self.root / f"original-{i}"
            sample(run, failure=failure)
            if failure == "timeout":
                result = run / targets.result_name((*BLOCK, "U")) / "result.json"
                result.write_text(json.dumps({**json.loads(result.read_text()), "quota_error": True}))
            with (
                patch.object(repeat, "check_client", side_effect=AssertionError("unexpected client")),
                patch.object(repeat, "launch_round", side_effect=AssertionError("unexpected provider")),
                self.assertRaisesRegex(repeat.RepeatError, message),
            ):
                repeat.launch(self.retry_args(run))
            self.assertFalse(repeat.archive_root(run).exists())

    def test_quota_marker_survives_worker_failure_and_blocks_a_different_retry(self):
        directory = self.root / "original"
        sample(directory)
        marker = directory / "quota.stop"
        marker.touch()
        with (patch.object(repeat, "check_client", side_effect=AssertionError("unexpected client")),
              patch.object(repeat, "launch_round", side_effect=AssertionError("unexpected collection"))):
            output = StringIO()
            with redirect_stdout(output):
                self.assertEqual(repeat.collection_status(directory), 2)
            self.assertTrue(json.loads(output.getvalue())["quota_observed"])
            with self.assertRaisesRegex(repeat.RepeatError, "hit quota"):
                repeat.launch(self.retry_args(directory))
            self.assertFalse(repeat.archive_root(directory).exists())
            marker.unlink()
            other = ("K01", targets.MODELS[1], BLOCK[2])
            retry = repeat.archive_root(directory) / repeat.block_name(other) / "results"
            retry.mkdir(parents=True)
            marker = retry / "quota.stop"
            marker.touch()
            with self.assertRaisesRegex(repeat.RepeatError, "hit quota"):
                repeat.launch(self.retry_args(directory))
            marker.write_bytes(b"unexpected content")
            with self.assertRaisesRegex(repeat.RepeatError, "Unverified quota"):
                repeat.launch(self.retry_args(directory))
            marker.unlink()
            marker.symlink_to("missing")
            with self.assertRaisesRegex(repeat.RepeatError, "Unverified quota"):
                repeat.launch(self.retry_args(directory))

    def test_archive_restores_the_quota_stop_without_creating_a_result(self):
        main = self.root / "source"
        sample(main)
        (main / "quota.stop").touch()
        saved = self.root / "saved.tar"
        with tarfile.open(saved, "w") as archive:
            archive.add(main, arcname="saved")
        with tarfile.open(saved) as archive:
            for name in ("saved/design.json", "saved/quota.stop"):
                entry = archive.getmember(name)
                self.assertTrue(entry.isfile())
                target = self.root / name
                target.parent.mkdir(exist_ok=True)
                target.write_bytes(archive.extractfile(entry).read())
        restored = self.root / "saved"
        # This archive has no result row. The stop alone must remain visible.
        snapshot = StringIO()
        with redirect_stdout(snapshot):
            self.assertEqual(repeat.collection_status(restored), 2)
        report = json.loads(snapshot.getvalue())
        self.assertTrue(report["quota_observed"])
        self.assertEqual(report["counts"]["no_slot_directory"], 128)
        self.assertEqual(report["counts"]["infra"], 0)

    def test_assessment_retains_the_score_but_withholds_retry_hints_after_worker_failure(self):
        main = self.root / "main"
        sample(main)
        runner = repeat.sp.run

        def observe(command, **kwargs):
            if command[2].endswith("targets.py"):
                return repeat.sp.CompletedProcess(command, 2)
            self.assertIn("--plan", command)
            return runner(command, **kwargs)

        with patch.object(repeat.sp, "run", side_effect=observe):
            for failed, marker in ((False, False), (True, False), (False, True)):
                stderr = StringIO()
                if marker:
                    (main / "quota.stop").touch()
                with redirect_stderr(stderr):
                    self.assertEqual(repeat.assess_saved(main, worker_failed=failed), 2)
                self.assertEqual("--run --retry" in stderr.getvalue(), not (failed or marker))
                self.assertEqual("Do not retry" in stderr.getvalue(), marker)

    def test_one_reserved_retry_has_four_arms_and_assess_auto_detects_it(self):
        main = self.root / "original"
        sample(main)
        older, candidate = self.root / "old-kit", self.root / "new-kit"
        args = self.retry_args(main)
        args.kit = candidate
        expected = repeat.archive_root(main) / repeat.block_name(BLOCK)

        def fake_run(number, current, previous, output, block):
            self.assertEqual((number, current, previous, output, block),
                             (1, candidate, older, expected / "results", BLOCK))
            self.assertFalse(output.exists())
            sample(output, block, failure=None)
            saved = json.loads((output / "design.json").read_text())
            self.assertEqual({job["arm"] for job in saved["jobs"]}, set(targets.ARMS))
            return 0

        with (
            patch.object(repeat.sandbox, "check_kit", lambda path: path),
            patch.object(repeat, "baseline", return_value=nullcontext(older)),
            patch.object(repeat.run, "kit_info", side_effect=lambda path: repeat.BASE_KIT if path == older else NEW_KIT),
            patch.object(repeat, "check_client", return_value=None),
            patch.object(repeat, "launch_round", side_effect=fake_run) as called,
            patch.object(repeat, "assess_saved", return_value=2),
        ):
            self.assertEqual(repeat.launch(args), 2)
            called.assert_called_once()
            with self.assertRaisesRegex(repeat.RepeatError, "reserved retry"):
                repeat.launch(args)

        runner = repeat.sp.run
        observed = []

        def observe(command, **kwargs):
            if command[2].endswith("targets.py"):
                observed.extend(command)
                return repeat.sp.CompletedProcess(command, 2)
            self.assertTrue(command[2].endswith("run.py") and "--plan" in command)
            return runner(command, **kwargs)

        with patch.object(repeat.sp, "run", side_effect=observe):
            self.assertEqual(repeat.assess_saved(main), 2)
        self.assertIn("--retry", observed)
        self.assertIn(str(expected / "results"), observed)

    def test_changed_candidate_refuses_before_reserving_retry(self):
        main = self.root / "original"
        sample(main)
        with (
            patch.object(repeat.sandbox, "check_kit", lambda path: path),
            patch.object(repeat, "baseline", return_value=nullcontext(self.root / "older")),
            patch.object(repeat, "check_client", return_value=None),
            patch.object(repeat.run, "kit_info", return_value=repeat.BASE_KIT),
            patch.object(repeat, "launch_round", side_effect=AssertionError("unexpected provider")),
        ):
            with self.assertRaisesRegex(repeat.RepeatError, "exact two kits"):
                repeat.launch(self.retry_args(main))
        self.assertFalse(repeat.archive_root(main).exists())


class Components(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.old = self.root / "previous"
        self.new = self.root / "candidate"
        for directory, version in ((self.old, "1.4.0"), (self.new, "1.5.0")):
            for name in ("dist", "node_modules", "pack/agents", "pack/skills", "pack/extras"):
                (directory / name).mkdir(parents=True)
            for name in ("dist/cli.js", "dist/run.js", "pack/agents/main", "pack/skills/code", "pack/CHANGELOG.md"):
                (directory / name).write_text(version)
            (directory / "pack/extras/rules").write_text("unchanged")
            (directory / "package.json").write_text(json.dumps({"version": version}))

    def test_exact_diagnostic_plans_without_client_or_baseline(self):
        for kind, seed, rep in (("cli", 150342, 241), ("agent", 150343, 242)):
            args = repeat.parse_args(["--component", kind])
            with patch.object(repeat, "check_client", side_effect=AssertionError), \
                    patch.object(repeat, "baseline", side_effect=AssertionError), \
                    patch.object(repeat.sys, "stdout") as out:
                self.assertEqual(repeat.component_trial(args), 0)
                plan = json.loads(out.buffer.write.call_args.args[0])
            self.assertEqual((plan["seed"], plan["reps"]), (seed, [rep]))
            self.assertEqual(plan["arms"], "A,P")
            self.assertEqual(len(targets.plan_keys(plan)), 16)
            self.assertTrue(plan["dialogue"] and plan["cli_output"] and plan["example_observation"])
            with self.assertRaises(ValueError):
                targets.primary_plan(plan)
        for args in (["--round", "1"], ["--status", "a"], ["--assess", "a", "--svg"], ["--output", "a"]):
            with self.assertRaises(SystemExit), redirect_stderr(StringIO()):
                repeat.parse_args(["--component", "cli", *args])

    def test_saved_directories_reject_links_before_looking_up_retry_archives(self):
        link = self.root / "other"
        link.symlink_to(self.old, target_is_directory=True)
        for component in ([], ["--component", "agent"]):
            for mode in (["--assess", str(link)], ["--run", "--retry", str(link), "K01", targets.MODELS[0], "242"]):
                with self.subTest(component=component, mode=mode), patch.object(
                        repeat.sys, "argv", ["repeat.py", *component, *mode]), redirect_stderr(StringIO()) as err:
                    self.assertEqual(repeat.main(), 2)
                    self.assertIn("symbolic link", err.getvalue())

    def test_both_legs_share_the_same_temporary_middle_kit(self):
        info = repeat.run.kit_info
        before = info(self.old), info(self.new)
        with components.pair("cli", self.old, self.new) as (a, b, manifest):
            self.assertEqual(a, self.old)
            self.assertEqual(set(manifest), {"previous", "current"})
            mixed = info(b)
            self.assertEqual(mixed["dist_sha256"], before[1]["dist_sha256"])
            for item in ("agents/main", "skills/code"):
                self.assertEqual((b / "pack" / item).read_text(), "1.4.0")
            self.assertEqual((b / "pack/CHANGELOG.md").read_text(), "1.5.0")
        self.assertFalse(b.exists())
        with components.pair("agent", self.old, self.new) as (b, p, inputs):
            self.assertEqual(inputs, manifest)
            self.assertEqual((info(b), p), (mixed, self.new))
        self.assertFalse(b.exists())
        self.assertEqual(before, (info(self.old), info(self.new)))

    def test_refuses_unrelated_or_unchanged_inputs_and_links(self):
        for kind in components.SETTINGS:
            with self.assertRaises(ValueError), components.pair(kind, self.new, self.new):
                self.fail("no component changed")
        file = self.old / "pack/extras/rules"
        file.write_text("changed")
        with self.assertRaises(ValueError), components.pair("agent", self.old, self.new):
            self.fail("uncontrolled difference in pack")
        file.unlink()
        file.symlink_to(self.new / "pack/extras/rules")
        with self.assertRaises(ValueError), components.pair("cli", self.old, self.new):
            self.fail("linked pack file")

    def install_files(self, names):
        for root in (self.old, self.new):
            for name in names:
                file = root / "pack" / name
                file.parent.mkdir(parents=True, exist_ok=True)
                file.write_text(root.name + name)
        return names

    def install_plugins(self):
        return self.install_files(["plugins/" + client + "/dpek-run-state.js" for client in ("opencode", "opencode2")])

    def install_story_pr(self):
        return self.install_files(["prompts/story-pr.md", "prompts/en/story-pr.md"])

    def install_opencode_plugins(self, *, context=True):
        names = ["plugins/opencode2/" + name for name in (
            "dpek-watch.js", "dpek-session-size.js", "lib/preferences.mjs", "lib/preferences.d.mts")]
        sidebar = "plugins/opencode2-sidebar/"
        names.extend(sidebar + name for name in ("pages.tsx", "tui.tsx", "view.ts"))
        added = [sidebar + name for name in ("budget.ts", "chat-preferences.ts", "overview.tsx", "summary.ts")]
        if context:
            names.extend(["plugins/opencode2/lib/agent-rules.mjs", "plugins/opencode2/lib/agent-rules.d.mts"])
            added.extend([sidebar + "preference-browser.ts", sidebar + "project-context.ts",
                          "plugins/opencode2/lib/project-context.mjs"])
        self.install_files(names + added)
        for name in added:
            (self.old / "pack" / name).unlink()
        return names + added

    def test_earlier_opencode_pack_keeps_unchanged_rules_out_of_the_plugin_comparison(self):
        names = self.install_opencode_plugins(context=False)
        rules = ("plugins/opencode2/lib/agent-rules.mjs", "plugins/opencode2/lib/agent-rules.d.mts")
        for root in (self.old, self.new):
            for name in rules:
                (root / "pack" / name).write_text("unchanged")
        with components.pair("cli", self.old, self.new, include_opencode_plugins=True) as (_, middle, manifest):
            self.assertEqual(set(manifest["opencode_plugins"]), set(names))
            self.assertEqual(len(names), 11)
            self.assertEqual((middle / "pack" / rules[0]).read_text(), "unchanged")
        (self.new / "pack" / rules[0]).write_text("different")
        with self.assertRaisesRegex(components.ComponentError, "OpenCode"), components.pair(
                "cli", self.old, self.new, include_opencode_plugins=True):
            self.fail("missing project context files")

    def test_handover_pack_includes_status_and_transfer_in_both_component_plans(self):
        names = self.install_opencode_plugins()
        status = "plugins/opencode2/dpek-agent-status.js"
        transfer = "plugins/opencode2-sidebar/transfer.ts"
        self.install_files([status, transfer])
        (self.old / "pack" / transfer).unlink()
        for kind in ("cli", "agent"):
            with components.pair(kind, self.old, self.new, include_opencode_plugins=True) as (a, p, manifest):
                changes = manifest["opencode_plugins"]
                self.assertEqual(set(changes), set(names + [status, transfer]))
                self.assertIsNone(changes[transfer]["previous"])
                self.assertNotEqual(changes[status]["previous"], changes[status]["current"])
                middle = p if kind == "cli" else a
                for name in (status, transfer):
                    self.assertEqual((middle / "pack" / name).read_bytes(), (self.new / "pack" / name).read_bytes())

    def test_handover_rejects_part_of_a_bundle_and_a_transfer_in_the_baseline(self):
        self.install_opencode_plugins()
        status = "plugins/opencode2/dpek-agent-status.js"
        transfer = "plugins/opencode2-sidebar/transfer.ts"
        self.install_files([status])
        for case in ("missing transfer", "old transfer", "missing status"):
            with self.subTest(case=case):
                if case == "old transfer":
                    self.install_files([transfer])
                elif case == "missing status":
                    (self.old / "pack" / transfer).unlink()
                    (self.new / "pack" / status).unlink()
                with self.assertRaisesRegex(components.ComponentError, "OpenCode"), components.pair(
                        "cli", self.old, self.new, include_opencode_plugins=True):
                    self.fail("incomplete handover bundle")

    def test_handover_requires_project_context(self):
        self.install_opencode_plugins(context=False)
        transfer = "plugins/opencode2-sidebar/transfer.ts"
        self.install_files(["plugins/opencode2/dpek-agent-status.js", transfer])
        (self.old / "pack" / transfer).unlink()
        with self.assertRaisesRegex(components.ComponentError, "OpenCode"), components.pair(
                "cli", self.old, self.new, include_opencode_plugins=True):
            self.fail("missing project context bundle")

    def test_opencode_plugins_require_explicit_component_selection_and_share_one_control(self):
        names = self.install_opencode_plugins()
        self.assertEqual(len(names), 16)
        self.install_plugins()
        self.install_story_pr()
        for flags in ([], ["--check"], ["--run", "--output", "fresh"], ["--component", "cli"],
                      ["--component", "agent", "--assess", "saved"]):
            with self.assertRaises(SystemExit), redirect_stderr(StringIO()):
                repeat.parse_args(["--include-opencode-plugins", *flags])
        expected = {name: {
            side: hashlib.sha256(file.read_bytes()).hexdigest() if file.exists() else None
            for side, file in (("previous", self.old / "pack" / name), ("current", self.new / "pack" / name))
        } for name in names}
        for kind in ("cli", "agent"):
            flags = ["--component", kind, "--check", "--include-run-state", "--include-story-pr",
                     "--kit", str(self.new), "--baseline", str(self.old)]
            with patch.object(repeat, "check_client"), patch.object(repeat, "BASE_KIT", repeat.run.kit_info(self.old)):
                with self.assertRaisesRegex(components.ComponentError, "outside"):
                    repeat.component_trial(repeat.parse_args(flags))
                with redirect_stdout(StringIO()) as out:
                    args = repeat.parse_args([*flags, "--include-opencode-plugins"])
                    self.assertEqual(repeat.component_trial(args), 0)
            result = json.loads(out.getvalue())
            self.assertEqual(set(result), {"component", "kits", "run_state", "story_pr", "opencode_plugins"})
            self.assertEqual(result["opencode_plugins"], expected)
            if kind == "cli":
                middle = result["kits"]["P"]
            else:
                self.assertEqual(result["kits"]["A"], middle)

    def test_opencode_plugins_require_exact_files_on_each_side_and_no_extra_changes(self):
        names = self.install_opencode_plugins()
        for kit in (self.old, self.new):
            for name in names:
                file = kit / "pack" / name
                if file.exists():
                    file.unlink()
                else:
                    file.write_text("unexpected baseline file")
                with self.subTest(kit=kit.name, name=name), self.assertRaisesRegex(
                        components.ComponentError, "OpenCode"), components.pair(
                        "cli", self.old, self.new, include_opencode_plugins=True):
                    self.fail("unexpected plugin layout")
                if file.exists():
                    file.unlink()
                else:
                    file.write_text(kit.name + name)
        for name in ("plugins/opencode2-sidebar/extra.ts", "plugins/opencode2/lib/extra.mjs",
                     "plugins/opencode2/dpek-run-state.js", "extras/other"):
            file = self.new / "pack" / name
            file.write_text("changed")
            with self.assertRaisesRegex(components.ComponentError, "outside"), components.pair(
                    "agent", self.old, self.new, include_opencode_plugins=True):
                self.fail("unselected pack change")
            file.unlink()

    def test_opencode_plugin_manifest_rejects_missing_or_forged_hashes_including_absent_files(self):
        names = self.install_opencode_plugins()
        with components.pair("cli", self.old, self.new, include_opencode_plugins=True) as (a, middle, manifest):
            kits = {"A": repeat.run.kit_info(a), "P": repeat.run.kit_info(middle)}
            for name in names:
                self.assertEqual((middle / "pack" / name).read_bytes(), (self.new / "pack" / name).read_bytes())
        metadata = manifest["opencode_plugins"]
        for invalid in (None, {}, {k: v for k, v in metadata.items() if k != names[0]},
                        {**metadata, "plugins/opencode2/extra.js": metadata[names[0]]}):
            with self.assertRaises(components.ComponentError):
                components.identities(dict(manifest, opencode_plugins=invalid))
        for name in names:
            for side in ("previous", "current"):
                missing = {k: v for k, v in metadata[name].items() if k != side}
                altered = {**metadata[name], side: "0" * 64}
                for pair in (missing, altered, {**metadata[name], side: "invalid"}):
                    with self.assertRaises(components.ComponentError):
                        components.identities(dict(manifest, opencode_plugins={**metadata, name: pair}))
                forged = {**manifest, "opencode_plugins": {**metadata, name: altered},
                          side: {**manifest[side], name: "0" * 64}}
                with self.assertRaises(components.ComponentError):
                    components.verify_manifest("cli", forged, kits, kits["A"])

    def test_run_state_is_explicit_and_both_controls_share_identical_runtime_bytes(self):
        names = self.install_plugins()
        info = repeat.run.kit_info
        pinned = info(self.old)
        with self.assertRaisesRegex(components.ComponentError, "outside"), components.pair(
                "cli", self.old, self.new):
            self.fail("default allowed plugins")
        for kind in ("cli", "agent"):
            with components.pair(kind, self.old, self.new, include_run_state=True) as (a, p, manifest):
                kits = {"A": info(a), "P": info(p)}
                components.verify_manifest(kind, manifest, kits, pinned)
                self.assertEqual(set(manifest), {"previous", "current", "run_state"})
                self.assertEqual(set(manifest["run_state"]), set(names))
                for name in names:
                    self.assertEqual(manifest["run_state"][name], {
                        side: manifest[side][name] for side in ("previous", "current")})
                if kind == "cli":
                    mixed = info(p)
                    for name in names:
                        self.assertEqual((p / "pack" / name).read_bytes(), (self.new / "pack" / name).read_bytes())
                    for name in ("skills/code", "agents/main"):
                        self.assertEqual((p / "pack" / name).read_bytes(), (self.old / "pack" / name).read_bytes())
                else:
                    self.assertEqual(info(a), mixed)
            for invalid in (None, {}, True, [names[0]], {names[0]: manifest["run_state"][names[0]]}):
                with self.assertRaises(components.ComponentError):
                    components.verify_manifest(kind, dict(manifest, run_state=invalid), kits, pinned)
            manifest["run_state"][names[1]]["current"] = "0" * 64
            with self.assertRaises(components.ComponentError):
                components.verify_manifest(kind, manifest, kits, pinned)

    def test_run_state_refuses_unrelated_differences_incomplete_inputs_or_extra_plugins(self):
        names = self.install_plugins()
        for name in ("plugins/opencode/other.js", "plugins/another/dpek-run-state.js", "extras/rules"):
            target = self.new / "pack" / name
            target.parent.mkdir(exist_ok=True)
            target.write_text("changed")
            with self.assertRaises(components.ComponentError), components.pair(
                    "agent", self.old, self.new, include_run_state=True):
                self.fail("uncontrolled difference in pack")
            target.unlink()
        (self.new / "pack/extras/rules").write_text("unchanged")
        for root in (self.old, self.new):
            file = root / "pack" / names[0]
            value = file.read_bytes()
            file.unlink()
            with self.assertRaises(components.ComponentError), components.pair(
                    "cli", self.old, self.new, include_run_state=True):
                self.fail("missing plugin")
            file.write_bytes(value)

    def test_run_state_probe_records_digests_and_cannot_change_main_rounds(self):
        names = self.install_plugins()
        for flags in ([], ["--run", "--output", "fresh"], ["--check"], ["--component", "cli"]):
            with self.assertRaises(SystemExit), redirect_stderr(StringIO()):
                repeat.parse_args(["--include-run-state", *flags])
        options = ["--component", "cli", "--check", "--include-run-state",
                   "--kit", str(self.new), "--baseline", str(self.old)]
        with patch.object(repeat, "check_client"), patch.object(repeat, "BASE_KIT", repeat.run.kit_info(self.old)), \
                redirect_stdout(StringIO()) as out:
            self.assertEqual(repeat.component_trial(repeat.parse_args(options)), 0)
        measured = json.loads(out.getvalue())
        self.assertEqual(set(measured), {"component", "kits", "run_state"})
        self.assertEqual(set(measured["run_state"]), set(names))
        for name in names:
            self.assertEqual(measured["run_state"][name]["current"],
                             hashlib.sha256((self.new / "pack" / name).read_bytes()).hexdigest())

    def test_saved_plugin_metadata_is_verified_offline_and_retries_require_same_full_manifest(self):
        from test_targets import infra, prepared, write_batch

        self.install_plugins()
        self.install_opencode_plugins()
        directory = self.root / "control"
        registration = json.loads(repeat.render_plan(components.flags("cli")))
        original = prepared(registration)
        pinned = repeat.run.kit_info(self.old)
        block = "K01", targets.MODELS[0], registration["reps"][0]
        with components.pair("cli", self.old, self.new, include_run_state=True,
                             include_opencode_plugins=True) as (a, p, manifest):
            original.design["kits"] = {"A": repeat.run.kit_info(a), "P": repeat.run.kit_info(p)}
        infra(original.unique((*block, "P")))
        write_batch(directory, original)
        components.save_manifest(directory, manifest)
        args = repeat.parse_args(["--component", "cli", "--assess", str(directory), "--json"])
        with redirect_stdout(StringIO()) as out, patch.object(repeat, "check_client", side_effect=AssertionError), \
                patch.object(repeat, "BASE_KIT", pinned):
            self.assertEqual(repeat.component_trial(args), 2)
        for group in ("run_state", "opencode_plugins"):
            self.assertEqual(json.loads(out.getvalue())[group], manifest[group])

        retry = prepared(json.loads(repeat.render_plan(components.flags("cli", block))))
        retry.design["kits"] = original.design["kits"]
        folder = repeat.archive_root(directory) / repeat.block_name(block)
        folder.mkdir(parents=True)
        write_batch(folder / "results", retry)
        # A CLI control measures the earlier text. A different candidate text must still invalidate a retry.
        manifest["current"]["skills/code"] = "c" * 64
        components.save_manifest(folder / "results", manifest)
        with patch.object(repeat, "BASE_KIT", pinned), self.assertRaisesRegex(components.ComponentError, "different"):
            repeat.component_trial(args)

    def test_story_pr_checks_both_legs_with_or_without_run_state(self):
        templates = self.install_story_pr()
        for flags in ([], ["--check"], ["--run", "--output", "fresh"], ["--component", "cli"],
                      ["--component", "agent", "--assess", "saved"]):
            with self.assertRaises(SystemExit), redirect_stderr(StringIO()):
                repeat.parse_args(["--include-story-pr", *flags])
        for plugins in (False, True):
            groups = {"story_pr": templates}
            flags = ["--include-story-pr"]
            middle = None
            if plugins:
                groups["run_state"] = self.install_plugins()
                flags.append("--include-run-state")
            for kind in ("cli", "agent"):
                with self.subTest(kind=kind, plugins=plugins):
                    with self.assertRaisesRegex(components.ComponentError, "outside"), components.pair(
                            kind, self.old, self.new, include_run_state=plugins):
                        self.fail("unselected template changes")
                    if plugins:
                        with self.assertRaisesRegex(components.ComponentError, "outside"), components.pair(
                                kind, self.old, self.new, include_story_pr=True):
                            self.fail("unselected plugin changes")
                    args = repeat.parse_args(["--component", kind, "--check", *flags,
                                              "--kit", str(self.new), "--baseline", str(self.old)])
                    with patch.object(repeat, "check_client"), patch.object(
                            repeat, "BASE_KIT", repeat.run.kit_info(self.old)), redirect_stdout(StringIO()) as out:
                        self.assertEqual(repeat.component_trial(args), 0)
                    result = json.loads(out.getvalue())
                    self.assertEqual(set(result), {"component", "kits", *groups})
                    for group, names in groups.items():
                        self.assertEqual(result[group], {name: {
                            side: hashlib.sha256((kit / "pack" / name).read_bytes()).hexdigest()
                            for side, kit in (("previous", self.old), ("current", self.new))
                        } for name in names})
                    if kind == "cli":
                        middle = result["kits"]["P"]
                        self.assertEqual(result["kits"]["A"], repeat.run.kit_info(self.old))
                    else:
                        self.assertEqual(result["kits"], {"A": middle, "P": repeat.run.kit_info(self.new)})

    def test_story_pr_requires_both_templates_and_rejects_any_other_changes(self):
        names = self.install_story_pr()
        self.install_plugins()
        options = dict(include_story_pr=True, include_run_state=True)
        for kit in (self.old, self.new):
            for name in names:
                file = kit / "pack" / name
                original = file.read_bytes()
                file.unlink()
                with self.assertRaisesRegex(components.ComponentError, "both templates"), components.pair(
                        "cli", self.old, self.new, **options):
                    self.fail("missing story-pr template")
                file.write_bytes(original)
        for name in ("prompts/other.md", "prompts/en/other.md", "prompts/de/story-pr.md", "plugins/other.js"):
            file = self.new / "pack" / name
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_text("changed")
            with self.assertRaisesRegex(components.ComponentError, "outside"), components.pair(
                    "agent", self.old, self.new, **options):
                self.fail("uncontrolled difference in pack")
            file.unlink()
        with components.pair("cli", self.old, self.new, **options) as (a, middle, manifest):
            kits = {"A": repeat.run.kit_info(a), "P": repeat.run.kit_info(middle)}
            for name in names:
                self.assertEqual((middle / "pack" / name).read_bytes(), (self.new / "pack" / name).read_bytes())
            for name in ("agents/main", "skills/code"):
                self.assertEqual((middle / "pack" / name).read_bytes(), (self.old / "pack" / name).read_bytes())
        metadata = manifest["story_pr"]
        for invalid in (None, {}, True, names, {names[0]: metadata[names[0]]},
                        {**metadata, "prompts/other.md": metadata[names[0]]}):
            with self.assertRaises(components.ComponentError):
                components.identities(dict(manifest, story_pr=invalid))
        for name in names:
            for side in ("previous", "current"):
                altered = {**metadata, name: {**metadata[name], side: "0" * 64}}
                with self.assertRaises(components.ComponentError):
                    components.identities(dict(manifest, story_pr=altered))
                forged = {**manifest, "story_pr": altered, side: {**manifest[side], name: "0" * 64}}
                with self.assertRaisesRegex(components.ComponentError, "identities"):
                    components.verify_manifest("cli", forged, kits, kits["A"])

    def test_story_pr_runs_and_retries_require_identical_selections_even_for_identical_files(self):
        from test_targets import infra, prepared, write_batch

        self.install_plugins()
        for name in self.install_story_pr():
            (self.new / "pack" / name).write_bytes((self.old / "pack" / name).read_bytes())
        for kind, (_, rep) in components.SETTINGS.items():
            directory = self.root / kind
            block = "K01", targets.MODELS[0], rep
            plans = {tuple(flags): repeat.render_plan(flags) for flags in (
                components.flags(kind), components.flags(kind, block))}

            def collect(command, **kwargs):
                output = Path(command[command.index("--output") + 1])
                flags = command[command.index("--run") + 1:command.index("--kit")]
                batch = prepared(json.loads(plans[tuple(flags)]))
                for arm, option in (("A", "--baseline"), ("P", "--kit")):
                    kit = Path(command[command.index(option) + 1])
                    batch.design["kits"][arm].update(repeat.run.kit_info(kit))
                if output == directory:
                    infra(batch.unique((*block, "P")))
                write_batch(output, batch)
                return repeat.sp.CompletedProcess(command, 0)

            args = ["--component", kind, "--run", "--kit", str(self.new), "--baseline", str(self.old),
                    "--include-run-state"]
            retry = ["--retry", str(directory), *map(str, block)]
            assess = repeat.parse_args(["--component", kind, "--assess", str(directory), "--json"])
            with (
                self.subTest(kind=kind),
                patch.object(repeat, "check_client"),
                patch.object(repeat, "BASE_KIT", repeat.run.kit_info(self.old)),
                patch.object(repeat, "render_plan", side_effect=lambda flags: plans[tuple(flags)]),
                patch.object(repeat.sp, "run", side_effect=collect) as launch,
            ):
                initial = repeat.parse_args([*args, "--include-story-pr", "--output", str(directory)])
                self.assertEqual(repeat.component_trial(initial), 0)
                manifest = targets.read_object(directory / "components.json")
                with self.assertRaisesRegex(repeat.RepeatError, "changed"):
                    repeat.component_trial(repeat.parse_args([*args, *retry]))
                self.assertFalse(repeat.archive_root(directory).exists())
                self.assertEqual(repeat.component_trial(repeat.parse_args([*args, "--include-story-pr", *retry])), 0)
                saved = repeat.archive_root(directory) / repeat.block_name(block) / "results/components.json"
                self.assertEqual(targets.read_object(saved), manifest)
                with redirect_stdout(StringIO()) as out:
                    self.assertEqual(repeat.component_trial(assess), 0)
                report = json.loads(out.getvalue())
                for group in ("run_state", "story_pr"):
                    self.assertEqual(report[group], manifest[group])
                self.assertEqual(launch.call_count, 2)
                del manifest["story_pr"]
                saved.write_text(json.dumps(manifest))
                with self.assertRaisesRegex(components.ComponentError, "different"):
                    repeat.component_trial(assess)

    def test_local_probe_never_fetches_and_no_run_can_replace_an_output(self):
        options = ["--component", "agent", "--kit", str(self.new)]
        with patch.object(repeat, "npm_pack", side_effect=AssertionError), \
                patch.object(repeat, "check_client"), patch.object(repeat, "BASE_KIT", repeat.run.kit_info(self.old)):
            with self.assertRaises(repeat.RepeatError):
                repeat.component_trial(repeat.parse_args([*options, "--check"]))
            with redirect_stdout(StringIO()) as out:
                repeat.component_trial(repeat.parse_args([*options, "--check", "--baseline", str(self.old)]))
            measured = json.loads(out.getvalue())
            self.assertEqual(set(measured), {"component", "kits"})
            self.assertEqual(measured["kits"]["P"], repeat.run.kit_info(self.new))
            with self.assertRaises(repeat.RepeatError):
                repeat.component_trial(repeat.parse_args([*options, "--run", "--output", str(self.root)]))

    def test_retry_reserves_only_the_two_original_arms_after_infrastructure_failure(self):
        directory = self.root / "original"
        directory.mkdir()
        design = json.loads(repeat.render_plan(components.flags("agent")))
        with components.pair("agent", self.old, self.new) as (a, p, manifest):
            kits = {"A": repeat.run.kit_info(a), "P": repeat.run.kit_info(p)}
        components.save_manifest(directory, manifest)
        (directory / "design.json").write_text(json.dumps(dict(
            design, kits=kits, client="OpenCode", client_version=targets.CLIENT_VERSION)))
        for job in design["jobs"]:
            folder = directory / targets.result_name(targets.summary.job_key(job))
            folder.mkdir()
            (folder / "result.json").write_text(json.dumps(dict(job, status="FAIL")))
        job = design["jobs"][0]
        key = targets.summary.job_key(job)
        result = directory / targets.result_name(key) / "result.json"
        args = repeat.parse_args(["--component", "agent", "--run", "--retry", str(directory), *map(str, key[:3]),
                                  "--kit", str(self.new), "--baseline", str(self.old)])
        with patch.object(repeat, "check_client"), patch.object(repeat, "BASE_KIT", repeat.run.kit_info(self.old)), \
                patch.object(repeat, "render_plan", return_value=json.dumps(design)), patch.object(repeat.sp, "run") as call:
            for state in (dict(status="FAIL"), dict(status="INFRA", infra="quota")):
                result.write_text(json.dumps(dict(job, **state)))
                with self.assertRaises(repeat.RepeatError):
                    repeat.component_trial(args)
            result.write_text(json.dumps(dict(job, status="INFRA", infra="timeout")))
            marker = directory / "quota.stop"
            marker.touch()
            with self.assertRaisesRegex(repeat.RepeatError, "quota error"):
                repeat.component_trial(args)
            call.assert_not_called()
            self.assertFalse(repeat.archive_root(directory).exists())
            marker.unlink()
            source = self.new / "dist/cli.js"
            source.write_text("changed")
            with self.assertRaises(repeat.RepeatError):
                repeat.component_trial(args)
            source.write_text("1.5.0")
            call.assert_not_called()
            self.assertFalse(repeat.archive_root(directory).exists())
            call.return_value.returncode = 0
            self.assertEqual(repeat.component_trial(args), 2)  # No design was produced by the stub.
            command = call.call_args.args[0]
            for option, value in (("--arms", "A,P"), ("--cases", key[0]), ("--models", key[1]), ("--reps", "242")):
                self.assertEqual(command[command.index(option) + 1], value)
            with self.assertRaises(ValueError):
                repeat.component_trial(args)
            call.assert_called_once()

    def test_scoring_uses_only_complete_matching_pairs_and_preserves_every_attempt(self):
        from test_targets import fail, infra, prepared, write_batch

        for kind in components.SETTINGS:
            path = self.root / kind
            registration = json.loads(repeat.render_plan(components.flags(kind)))
            original = prepared(registration)
            kits = original.design["kits"]
            pinned = repeat.run.kit_info(self.old)
            with components.pair(kind, self.old, self.new) as (a, p, manifest):
                kits["A"].update(repeat.run.kit_info(a))
                kits["P"].update(repeat.run.kit_info(p))
            missing = "MONITOR", targets.MODELS[0], registration["reps"][0]
            infra(original.unique((*missing, "P")))
            fail(original.unique((*missing, "A")))
            lost = "K01", targets.MODELS[1], registration["reps"][0], "P"
            fail(original.unique(lost))
            write_batch(path, original)
            components.save_manifest(path, manifest)
            saved = components.collection(path, registration, pinned)
            result = components.report(kind, saved, {}, pinned)
            self.assertEqual((result["verified_pairs"], len(result["excluded"])), (7, 1))
            self.assertEqual(result["comparisons"]["technical"]["pairs"], 7)
            self.assertEqual(result["comparisons"]["full"]["pairs"], 6)
            fix = prepared(json.loads(repeat.render_plan(components.flags(kind, missing))))
            fix.design["kits"]["A"].update(kits["A"])
            fix.design["kits"]["P"].update(kits["P"])
            folder = repeat.archive_root(path) / repeat.block_name(missing)
            folder.mkdir(parents=True)
            write_batch(folder / "results", fix)
            components.save_manifest(folder / "results", manifest)
            args = repeat.parse_args(["--component", kind, "--assess", str(path), "--json"])
            with redirect_stdout(StringIO()) as out, patch.object(repeat, "check_client", side_effect=AssertionError), \
                    patch.object(repeat, "BASE_KIT", pinned):
                self.assertEqual(repeat.component_trial(args), 0)
            report = json.loads(out.getvalue())
            self.assertEqual(report["arms"]["P"]["attempts"], 9)
            self.assertEqual(report["arms"]["P"]["infra"], 1)
            self.assertEqual(report["arms"]["A"]["failures_in_all_attempts"], 1)
            self.assertEqual(report["arms"]["A"]["full"], 8)
            self.assertEqual(report["arms"]["P"]["full"], 7)
            self.assertEqual(report["comparisons"]["technical"]["pairs"], 8)
            self.assertEqual(report["comparisons"]["technical"]["metrics"]["seconds"]["reduction"], 0.4)
            self.assertEqual(report["comparisons"]["full"]["pairs"], 7)
            self.assertEqual(len(report["replacements"]), 1)
            self.assertFalse(report["excluded"])
            for reason in ("quota", "quota_stop"):
                saved.unique((*missing, "P"))["infra"] = reason
                with self.assertRaisesRegex(ValueError, "quota"):
                    components.report(kind, saved, {missing: fix}, pinned)
                stopped = components.report(kind, saved, {}, pinned)
                self.assertEqual(stopped["arms"]["P"]["quota_errors"], int(reason == "quota"))
                self.assertEqual(stopped["arms"]["P"]["infra"], 1)
            changed = json.loads((path / "components.json").read_text())
            changed["previous"]["agents/main"] = "c" * 64
            (path / "components.json").write_text(json.dumps(changed))
            with self.assertRaisesRegex(ValueError, "identities"):
                components.collection(path, registration, pinned)

    def test_mismatched_tasks_and_builds_cannot_supply_a_control_result(self):
        from test_targets import prepared

        primary = prepared(json.loads(repeat.render_plan(components.flags("cli"))))
        with self.assertRaises(ValueError):
            components.report("cli", primary, {}, repeat.BASE_KIT)
        with self.assertRaises(ValueError):
            components.report("agent", primary, {}, repeat.BASE_KIT)
        primary.design["kits"]["A"].update(repeat.BASE_KIT)
        primary.unique(("MONITOR", targets.MODELS[0], 241, "P"))["functional_digest"] = "0" * 64
        report = components.report("cli", primary, {}, repeat.BASE_KIT)
        self.assertEqual(report["issues"], {"functional_digest_mismatch": 1})
        self.assertEqual(report["verified_pairs"], 7)


if __name__ == "__main__":
    unittest.main()
