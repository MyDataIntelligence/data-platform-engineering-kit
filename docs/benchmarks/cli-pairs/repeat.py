"""Replay four CLI comparisons in throwaway network-isolated projects on Linux."""
import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess as sp
import sys
import tempfile

HERE = Path(__file__).resolve().parent
PROJECT = HERE.parents[2]
BASE = "1b4823d087d73e91421ef34e0d81dc6d06068e3a"
CANDIDATE = "069573185bb0d93b78d13c80167db3cdcbf1c3c1"
REPORT = runpy.run_path(str(HERE / "summary.py"))
BOTH = [(1, "base"), (1, "candidate")]
REVERSE = [(2, "candidate"), (2, "base")]


def git(*args):
    return sp.check_output(["git", "-C", PROJECT, *args])


def require_platform():
    if not sys.platform.startswith("linux") or not shutil.which("bwrap"):
        raise SystemExit("Use Linux with Bubblewrap and user namespaces.")
    if sp.check_output(["node", "-p", "process.versions.node.split('.')[0]"], text=True).strip() != "22":
        raise SystemExit("Use Node.js 22 for these comparisons.")
    for tree in (BASE, CANDIDATE):
        if git("cat-file", "-t", tree).strip() != b"tree":
            raise SystemExit("Check out the repository with its complete history.")
    files = ("cli/package-lock.json", "cli/scripts/bench-agents/sandbox.py")
    for path in files:
        assert git("show", BASE + ":" + path) == git("show", CANDIDATE + ":" + path)
    sandbox = files[1]
    if (PROJECT / sandbox).read_bytes() != git("show", CANDIDATE + ":" + sandbox):
        raise SystemExit("The sandbox has changed. Use the revision of this report to repeat the run.")
    return runpy.run_path(str(PROJECT / sandbox))


def write_new(path, data):
    with path.open("x", encoding="utf-8") as file:
        file.write(data)


def execute(cmd, log, **kwargs):
    with log.open("xb") as stream:
        result = sp.run(cmd, stdin=sp.DEVNULL, stdout=stream, stderr=sp.STDOUT, timeout=1200, **kwargs)
    if result.returncode:
        raise SystemExit(f"Command exited with {result.returncode}. Inspect {log}.")


def sandbox(box, root, kit=None):
    cmd = box["base"](root, kit, client=False, network=False, api=False)
    assert "--clearenv" in cmd and "--unshare-net" in cmd and cmd[-1] == "--"
    return cmd[:-1] + ["--setenv", "DPEK_PARALLEL", "15"]


def install(work, output):
    # Only npm ci may download dependencies. It runs once, before the measurements.
    folder = work / "packages"
    folder.mkdir()
    for name in ("package-lock.json", "package.json"):
        (folder / name).write_bytes(git("show", CANDIDATE + ":cli/" + name))
    execute(["npm", "ci", "--ignore-scripts", "--no-audit", "--no-fund"], output / "install.log", cwd=folder)
    return folder / "node_modules"


def checkout(root, tree, modules):
    work = root / "work/test-project"
    with sp.Popen(["git", "-C", PROJECT, "archive", tree], stdout=sp.PIPE) as archive:
        sp.run(["tar", "-xf", "-", "-C", work], stdin=archive.stdout, check=True)
        if archive.wait() != 0:
            raise SystemExit("Could not export the requested source tree.")
    cli = work / "cli"
    shutil.copytree(modules, cli / "node_modules", symlinks=True, ignore=shutil.ignore_patterns(".vite", ".vite-temp", ".dpek"))
    return cli


def save_rows(output, group, order, side, result):
    with (output / (group + ".jsonl")).open("a", encoding="utf-8") as stream:
        for line in result.read_text(encoding="utf-8").splitlines():
            print(json.dumps([order, side, json.loads(line)], separators=(",", ":")), file=stream)
    result.unlink()


def exercise(box, work, modules, output, group):
    commands = {}
    for side, tree in (("base", BASE), ("candidate", CANDIDATE)):
        root = work / group / side
        cmd = sandbox(box, root)
        cli = checkout(root, tree, modules)
        shutil.copyfile(HERE / (group + ".fixture.ts"), cli / "test/pair.test.ts")
        if group == "discussion" and side == "candidate":
            regression = ("git init -q -b main; cd cli; node node_modules/vitest/vitest.mjs run "
                          "test/wait-review-context.test.ts test/wait-repeat-detail.test.ts "
                          "test/wait-long-review-timeline.test.ts --minWorkers=1 --maxWorkers=2")
            execute(cmd + ["--", "/bin/bash", "-euc", regression], output / "regression.log")
        run = ("git init -q -b main; cd cli; node node_modules/vitest/vitest.mjs run "
               "test/pair.test.ts --minWorkers=1 --maxWorkers=1")
        commands[side] = cmd + ["--setenv", "SIDE", side, "--setenv", "DPEK_BENCH_MODE", "full",
                                "--setenv", "MODE", "full", "--setenv", "RECORD", "/home/bench/result.jsonl",
                                "--", "/bin/bash", "-euc", run]
    for order, side in BOTH + (REVERSE if group == "story" else []):
        result = work / group / side / "home/result.jsonl"
        assert not result.exists()
        execute(commands[side], output / f"{group}-{order}-{side}.log")
        save_rows(output, group, order, side, result)


def evidence(box, work, modules, output):
    # Only the candidate contains the combined command. Run both routes on this same binary.
    build = work / "build"
    cmd = sandbox(box, build)
    cli = checkout(build, CANDIDATE, modules)
    execute(cmd + ["--", "/bin/bash", "-euc", "git init -q -b main; cd cli; node scripts/bundle.mjs; node scripts/copy-pack.mjs"],
            output / "build.log")
    for order, side in BOTH + REVERSE:
        root = work / "evidence" / f"{order}-{side}"
        cmd = sandbox(box, root, cli)
        for name in ("evidence.mjs", "mock.mjs"):
            shutil.copyfile(HERE / name, root / "bin" / name)
        execute(cmd + ["--setenv", "DPEK_PAIR_SANDBOX", "1", "--", "node", "/opt/bin/evidence.mjs",
                       "full", str(order), side], output / f"evidence-{order}-{side}.log")
        save_rows(output, "evidence", order, side, root / "home/pairs.jsonl")


def main():
    if sys.version_info < (3, 10):
        raise SystemExit("Use Python 3.10 or later.")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="new directory outside the checkout")
    parser.add_argument("--run", action="store_true", help="install locked dependencies, then run all four groups")
    opt = parser.parse_args()
    output = opt.output.resolve()
    if output.exists() or output.is_relative_to(PROJECT) or not output.parent.is_dir():
        parser.error("Choose a new directory outside the checkout.")
    box = require_platform()
    REPORT["verify"](HERE)
    print("Source trees", BASE, CANDIDATE)
    print("Scenarios", ", ".join(REPORT["GROUPS"]))
    print("Lock SHA-256", sha256(git("show", BASE + ":cli/package-lock.json")).hexdigest())
    if not opt.run:
        print("Plan only. Add --run to measure.")
        return
    os.umask(0o077)
    output.mkdir()
    with tempfile.TemporaryDirectory(prefix="dpek-pairs-") as tmp:
        work = Path(tmp)
        modules = install(work, output)
        for group in REPORT["GROUPS"]:
            print("Measuring", group, flush=True)
            if group == "evidence":
                evidence(box, work, modules, output)
            else:
                exercise(box, work, modules, output, group)
    write_new(output / "tables.md", REPORT["report"](output))
    write_new(output / "SHA256SUMS", "\n".join(REPORT["manifest"](output)) + "\n")
    print("See", output / "tables.md")


if __name__ == "__main__":
    if not __debug__ or not sys.flags.isolated or not sys.flags.dont_write_bytecode:
        raise SystemExit("Use python3 -IB repeat.py NEW_DIRECTORY [--run]")
    main()
