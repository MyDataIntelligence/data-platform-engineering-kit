"""Exercise the actual offline CLI preload without launching Git or opening sockets."""
import json
from pathlib import Path
import shutil
import subprocess
import unittest
from urllib.parse import quote

HERE = Path(__file__).resolve().parent
CLI = "/opt/kit/cli/dist/cli.js"
ROOT = "/work/test-project"
TEMP = "/tmp/dpek-wt-123xyz/wt"
INDEX = "/tmp/dpek-tree-19-12345678-9abc-4def-8012-3456789abcde.idx"
LOCK = ROOT + "/.git/index.lock"
REF = "refs/heads/feature/123-price-fix"
FILES = ["src/price.py", "tests/test_price.py"]
COMMIT = [CLI, "commit", "--type", "fix", "--subject", "Adjust totals"]
ARGV = [*COMMIT, "--only", FILES[0], "--only=" + FILES[1], "--push"]
ENV = {"GIT_ALLOW_PROTOCOL": "file", "GIT_NO_REPLACE_OBJECTS": "1"}

# Install inert originals before the real --import. A denied call must never reach these functions.
MOCK = """
import child from 'node:child_process';
import net from 'node:net';
import dgram from 'node:dgram';
import { syncBuiltinESMExports } from 'node:module';
globalThis.calls = [];
for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork']) {
  child[name] = (...args) => calls.push([name, ...args]);
}
const noIO = () => { throw new Error('Unexpected I/O'); };
net.Socket.prototype.connect = dgram.Socket.prototype.send = globalThis.fetch = noIO;
syncBuiltinESMExports();
"""
PROBE = """
import assert from 'node:assert/strict';
import * as child from 'node:child_process';
import net from 'node:net';
import dgram from 'node:dgram';
import { readFileSync } from 'node:fs';
const blocked = { message: 'Offline synthetic CLI: external connection or executable blocked' };
assert.throws(() => net.Socket.prototype.connect(), blocked);
assert.throws(() => dgram.Socket.prototype.send(), blocked);
assert.equal((await fetch('https://example.invalid/')).status, 404);
const results = JSON.parse(readFileSync(0, 'utf8')).map(([argv, api, ...args]) => {
  process.argv = [process.execPath, ...argv];
  calls.length = 0;
  try {
    assert.equal(child[api](...args), 1);
    assert.equal(calls.length, 1);
    return calls[0];
  } catch (error) {
    if (error.message !== blocked.message) throw error;
    assert.equal(calls.length, 0);
    return null;
  }
});
process.stdout.write(JSON.stringify(results));
"""


def options(cwd=ROOT, index=None):
    env = dict(ENV, GIT_LITERAL_PATHSPECS="1", GIT_OPTIONAL_LOCKS="0")
    if index is not None:
        env["GIT_INDEX_FILE"] = index
    return {"cwd": cwd, "env": env}


def operations(size=40):
    old, new = "a" * size, "b" * size
    return [
        ["spawnSync", ["read-tree", old], options(index=INDEX)],
        ["spawnSync", ["read-tree", "--reset", "-u", old], options(TEMP)],
        ["spawnSync", ["restore", "--source", new, "--staged", "--", *FILES], options(index=LOCK)],
        ["spawnSync", ["update-ref", "--no-deref", "-m", "dpek commit --only", REF, new, old], options()],
        ["spawnSync", ["update-ref", "--no-deref", REF, old, new], options()],
        ["spawn", ["-c", "remote.origin.mirror=false", "-c", "push.pushOption=", "push", "--porcelain",
                   "--no-follow-tags", "--recurse-submodules=no", f"--force-with-lease={REF}:{old}",
                   "origin", f"{new}:{REF}"], {"cwd": TEMP, "env": ENV}],
    ]


class BridgeTests(unittest.TestCase):
    def probe(self, cases, *, allowed=False):
        node = shutil.which("node")
        self.assertIsNotNone(node, "The benchmark requires Node.js 22 or newer")
        command = [node, "--experimental-permission", "--allow-fs-read=.",
                   "--import", "data:text/javascript," + quote(MOCK, safe=""), "--import", "./bridge.mjs",
                   "--input-type=module", "--eval", PROBE, "--", *ARGV]
        run = subprocess.run(command, cwd=HERE, input=json.dumps(cases), env={"PATH": ""}, timeout=10,
                             capture_output=True, text=True)
        self.assertEqual(run.returncode, 0, run.stderr)
        results = json.loads(run.stdout)
        self.assertEqual(len(results), len(cases))
        for case, result in zip(cases, results):
            with self.subTest(case=case):
                self.assertEqual(result, case[1:] if allowed else None)

    def test_selected_file_operations_are_forwarded_unchanged(self):
        cases = [[ARGV, api, "git", args, opts] for size in (40, 64) for api, args, opts in operations(size)]
        local = [*COMMIT, "--only=" + FILES[0], "--only=" + FILES[1], "--only=" + FILES[0]]
        cases += [[local, api, "git", args, opts] for api, args, opts in operations()[:-1]]
        self.probe(cases, allowed=True)

    def test_permissions_are_specific_to_the_command_process_and_environment(self):
        cases = []
        for api, args, opts in operations():
            for argv in ([CLI, "commit", "--push"], [CLI, "status", *ARGV[2:]], ["/tmp/tool.js", *ARGV[1:]]):
                cases.append([argv, api, "git", args, opts])
            for other in ("spawn", "spawnSync", "execFile", "execFileSync"):
                if other != api:
                    cases.append([ARGV, other, "git", args, opts])
            for change in ({"shell": True}, {"cwd": "/work/other"}, {"env": {}}):
                cases.append([ARGV, api, "git", args, opts | change])
            for key, value in (("GIT_ALLOW_PROTOCOL", "https"), ("GIT_NO_REPLACE_OBJECTS", "0"),
                               ("GIT_LITERAL_PATHSPECS", "0")):
                if key in opts["env"]:
                    cases.append([ARGV, api, "git", args, dict(opts, env=opts["env"] | {key: value})])
            zeros = [arg.replace("a" * 40, "0" * 40).replace("b" * 40, "0" * 40) for arg in args]
            for bad in (args[:-1], [*args, "--extra"], [*args[:-1], 42], ["-C", ROOT, *args], zeros):
                cases.append([ARGV, api, "git", bad, opts])
            for i, arg in enumerate(args):
                if arg.startswith("-") or arg == "dpek commit --only":
                    cases.append([ARGV, api, "git", args[:i] + ["--extra"] + args[i+1:], opts])
        self.probe(cases)

    def test_source_index_temporary_checkout_and_exact_literal_selection(self):
        (_, read, _), (_, reset, _), (_, restore, lock) = operations()[:3]
        cases = [[ARGV, "spawnSync", "git", read, options(index=idx)] for idx in (None, LOCK, "/tmp/other.idx")]
        for opts in (options(), options(TEMP, INDEX), options(TEMP + "/..")):
            cases.append([ARGV, "spawnSync", "git", reset, opts])
        cases += [[ARGV, "spawnSync", "git", restore, options(index=INDEX)],
                  [ARGV, "spawnSync", "git", restore[:-2] + FILES[::-1], lock],
                  [ARGV, "spawnSync", "git", restore[:-1] + ["another.py"], lock],
                  [ARGV, "spawnSync", "git", restore[:3] + ["--worktree", "--", *FILES], lock]]
        for path in ("/tmp/x", "./x", "a/../b", "a//b", "dir/.Git. /config", "*.py", "a:b", "a\\b", "a\nb"):
            argv = [path if arg == FILES[0] else arg for arg in ARGV]
            cases.append([argv, "spawnSync", "git", restore[:-2] + [path, FILES[1]], lock])
        self.probe(cases)

    def test_only_feature_updates_and_the_exact_leased_push(self):
        operations_with_refs = operations()[3:]
        cases = []
        for api, args, opts in operations_with_refs:
            for ref in ("HEAD", "refs/heads/main", "refs/tags/v1", "refs/heads/feature/../main"):
                cases.append([ARGV, api, "git", [arg.replace(REF, ref) for arg in args], opts])
            for bad in ("0" * 40, "a" * 40, "b" * 64, "b" * 39):
                cases.append([ARGV, api, "git", [arg.replace("b" * 40, bad) for arg in args], opts])
        api, push, opts = operations_with_refs[-1]
        cases.append([ARGV[:-1], api, "git", push, opts])
        for pos, bad in ((1, "remote.origin.mirror=true"), (3, "push.pushOption=extra"), (4, "pull"),
                         (6, "--tags"), (7, "--recurse-submodules=on-demand"), (8, "--force"),
                         (8, f"--force-with-lease={REF}:" + "0" * 40), (9, "upstream"),
                         (10, "b" * 40 + ":refs/heads/feature/other")):
            cases.append([ARGV, api, "git", push[:pos] + [bad] + push[pos+1:], opts])
        self.probe(cases)

    def test_worktree_diff_only_reads_from_a_private_index(self):
        args = ["-c", "core.splitIndex=false", "-c", "core.quotepath=false",
                "diff", "--no-color", "-U0", "--raw", "-p"]
        opts = options(index="/tmp/dpek-diff-12Xabc/index")
        test = [CLI, "test", "changed"]
        variants = [[], ["-M"], ["--no-ext-diff", "--src-prefix=a/", "--dst-prefix=b/"]]
        self.probe([[test, "spawnSync", "git", args + extra + [ref], {**opts, "cwd": cwd}]
                    for cwd in (ROOT, TEMP) for extra in variants for ref in ("HEAD", "a" * 40, "b" * 64)], allowed=True)

        cmd = [*args, "HEAD"]
        cases = [[test, name, "git", cmd, opts] for name in ("spawn", "execFile", "execFileSync")]
        cases += [[[], "spawnSync", "git", cmd, opts], [test, "spawnSync", "git", cmd, {**opts, "shell": True}]]
        for bad in (None, LOCK, INDEX, "/tmp/dpek-diff-12Xabc/../index", "/tmp/dpek-diff-12Xabc/index\n"):
            cases.append([test, "spawnSync", "git", cmd, options(index=bad)])
        for cwd in ("/work", ROOT + "/..", TEMP + "/.."):
            cases.append([test, "spawnSync", "git", cmd, {**opts, "cwd": cwd}])
        for env in ({"GIT_OPTIONAL_LOCKS": "1"}, {"GIT_ALLOW_PROTOCOL": "https"}):
            cases.append([test, "spawnSync", "git", cmd, {**opts, "env": {**opts["env"], **env}}])
        for pos, bad in ((1, "core.splitIndex=true"), (3, "core.quotePath=true"), (4, "status"),
                         (5, "--ext-diff"), (6, "--cached"), (7, "--output=abc"), (8, "--help"), (9, "--stat")):
            cases.append([test, "spawnSync", "git", cmd[:pos] + [bad] + cmd[pos+1:], opts])
        for tail in ([], ["-M", "--ext-diff", "HEAD"], ["HEAD", "--"], ["a" * 39], ["HEAD\n"],
                     ["--no-ext-diff --src-prefix=a/ --dst-prefix=b/", "HEAD"]):
            cases.append([test, "spawnSync", "git", args + tail, opts])
        self.probe(cases)

    def test_test_suggestions_can_only_list_the_checked_out_index(self):
        argv = [CLI, "pr", "changes", "--pr", "42", "--tests"]
        args = ["-c", "core.fsmonitor=false", "ls-files", "-z", "--cached", "--sparse"]
        env = {"GIT_ALLOW_PROTOCOL": "file", "GIT_OPTIONAL_LOCKS": "0", "GIT_NO_LAZY_FETCH": "1"}
        opts = {"cwd": ROOT, "env": env, "encoding": "utf8", "maxBuffer": 2 * 1024 * 1024}
        self.probe([[cmd, "spawnSync", "git", args, opts] for cmd in
                    (argv, [CLI, "pr", "changes", "--tests", "--json"])], allowed=True)
        cases = [[argv, api, "git", args, opts] for api in ("spawn", "execFile", "execFileSync")]
        for cmd in (argv[:-1], ["other", *argv[1:]], [CLI, "status", *argv[1:]],
                    [CLI, "pr", "show", "--tests"], [CLI, "pr", "changes", "--", "--tests"]):
            cases.append([cmd, "spawnSync", "git", args, opts])
        for extra in ({"shell": True}, {"cwd": TEMP}, {"cwd": ROOT + "/.."}, {"env": {}},
                      {"maxBuffer": 3 * 1024 * 1024}, {"encoding": "binary"}):
            cases.append([argv, "spawnSync", "git", args, {**opts, **extra}])
        for key in (*env, "GIT_INDEX_FILE"):
            cases.append([argv, "spawnSync", "git", args, {**opts, "env": {**env, key: "other"}}])
        for pos, bad in enumerate(("--literal-pathspecs", "core.fsmonitor=true", "status", "--help", "--others", "--debug")):
            cases.append([argv, "spawnSync", "git", args[:pos] + [bad] + args[pos+1:], opts])
        for other in (args[:-1], args + ["--stage"], args + ["--", "src/"]):
            cases.append([argv, "spawnSync", "git", other, opts])
        self.probe(cases)

    def test_existing_process_limits_still_apply(self):
        self.probe([[ARGV, "spawnSync", "git", ["-C", ROOT, "-c", "core.quotepath=false", "status"], {}],
                    [ARGV, "spawnSync", "/usr/bin/python3", ["-m", "unittest", "-v", FILES[1]], {"shell": False}]],
                   allowed=True)
        self.probe([[ARGV, name, "git", ["status"]] for name in ("exec", "execSync", "fork")] + [
            [ARGV, "spawn", "other", []], [ARGV, "spawnSync", "git", ["reset", "--hard"]],
            [ARGV, "spawnSync", "/usr/bin/git", ["status"]],
            [ARGV, "spawnSync", "git", ["read-tree", "HEAD"], options(index=INDEX)],
            [ARGV, "spawnSync", "python3", ["-m", "unittest", "-v", "../test_other.py"]],
            [ARGV, "spawnSync", "python3 -m unittest -v tests/test_price.py && other", {"shell": True}],
        ])


if __name__ == "__main__":
    unittest.main()
