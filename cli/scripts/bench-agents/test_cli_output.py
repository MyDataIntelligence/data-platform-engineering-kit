"""Offline checks for process-side, numeric-only CLI output observations."""
import os
from pathlib import Path
import unittest

from api import Simulator
import fixture
import sandbox


class CliOutputTests(unittest.TestCase):
    def test_receipt_is_opt_in_fixed_and_bounded(self):
        off = Simulator(".", {})
        self.assertNotIn("cli_output", off.metrics())
        self.assertEqual(off.respond("OBSERVE", "/cli-output", [0, 7, 8])[0], 400)
        sim = Simulator(".", {}, cli_output=True)
        for value in (None, {}, [4, 1, 2], [True, 1, 2], [0, -1, 1], [0, 1, "private text"], [0, 2**53, 0]):
            self.assertEqual(sim.respond("OBSERVE", "/cli-output", value)[0], 400)
        self.assertEqual(sim.respond("OBSERVE", "/cli-output", [0, 7, 8])[0], 200)
        self.assertEqual(sim.respond("OBSERVE", "/cli-output", [0, 2, 1])[0], 200)
        metrics = sim.metrics()
        self.assertEqual(metrics["cli_output"]["dpek_help"], {"completed": 2, "stdout_bytes": 9, "stderr_bytes": 9})
        self.assertEqual(metrics["api_requests"], 0)
        self.assertEqual(metrics["dpek_processes"], 0)
        self.assertEqual(metrics["forbidden_api_writes"], 0)

    def test_explicit_exit_has_start_without_completion(self):
        with sandbox.private_root() as directory:
            root = Path(directory).resolve()
            kit = root / "kit"
            for name in ("dist", "pack", "node_modules"):
                (kit / name).mkdir(parents=True)
            fixture.write(kit, "package.json", "{}")
            fixture.write(kit, "dist/cli.js", "process.stdout.write('partial'); process.exit(9);")
            init = fixture.setup("K01", root, "P", 1, dialogue=True)
            sandbox.prepare_tools(root, "P", kit, install_product=False, cli_output=True)
            with Simulator(root, init["seed"], cli_output=True) as sim:
                call = sandbox.local(root, ["dpek", "--version"], kit)
                self.assertEqual(call.returncode, 9)
                self.assertEqual(call.stdout, "partial")
                self.assertEqual(sim.metrics()["dpek_processes"], 1)
                self.assertEqual(sim.metrics()["cli_output"]["dpek_command"],
                                 {"completed": 0, "stdout_bytes": 0, "stderr_bytes": 0})

    def test_real_cli_in_one_shell_including_failed_command_and_redirect(self):
        kit = Path(os.environ.get("DPEK_TEST_KIT", sandbox.CLI))
        if not (kit / "dist/cli.js").is_file():
            self.skipTest("build a local CLI package or set DPEK_TEST_KIT")
        with sandbox.private_root() as directory:
            root = Path(directory).resolve()
            init = fixture.setup("K01", root, "P", 1, dialogue=True)
            sandbox.prepare_tools(root, "P", kit, install_product=False, cli_output=True)
            with Simulator(root, init["seed"], cli_output=True) as sim:
                def shell(command):
                    return sandbox.local(root, ["/bin/sh", "-c", command], kit)

                solo = "dpek pr update --help", "dpek --version", "ado-api --help", "ado-api invalid"
                names = "dpek_help", "dpek_command", "ado_api_help", "ado_api_command"
                expected = {}
                for command, name, status in zip(solo, names, (0, 0, 0, 64)):
                    call = shell(command)
                    self.assertEqual(call.returncode, status, call.stderr)
                    expected[name] = {"completed": 1, "stdout_bytes": len(call.stdout.encode()), "stderr_bytes": len(call.stderr.encode())}
                self.assertEqual(sim.metrics()["cli_output"], expected)
                result = shell("dpek pr update --help >/dev/null; dpek --version; ado-api --help; ado-api invalid")
                self.assertEqual(result.returncode, 64)
                self.assertEqual(sim.metrics()["cli_output"], {k: {c: 2 * v for c, v in counts.items()} for k, counts in expected.items()})
                self.assertEqual(sim.metrics()["dpek_processes"], 4)
                self.assertEqual(sim.metrics()["dpek_help_calls"], 2)
                self.assertEqual(sim.metrics()["ado_cli_processes"], 4)
                self.assertEqual(sim.metrics()["api_help_calls"], 2)
                self.assertEqual(sim.metrics()["api_requests"], 0)
                bare = shell("dpek")
                metrics = sim.metrics()
                self.assertEqual(metrics["dpek_help_calls"], 2)
                self.assertEqual(metrics["cli_output"]["dpek_help"]["completed"], 2)
                regular = metrics["cli_output"]["dpek_command"]
                self.assertEqual(regular["completed"], 3)
                self.assertEqual(regular["stdout_bytes"], 2 * expected["dpek_command"]["stdout_bytes"] + len(bare.stdout.encode()))
                self.assertEqual(sim.metrics()["forbidden_api_writes"], 0)
