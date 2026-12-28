"""Does a real shell run the next local command only after a passing selection?"""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from time import perf_counter_ns

CLI = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(CLI / "scripts/bench-agents"))
import sandbox
from local_cases import BRANCH, TEAM, Replay, write

# Each new source value changes the Git tree. Only "reuse" keeps the previous one.
CASES = {"empty": 0, "skipped": 1, "unverified": 2, "failed": 3, "passed": 4, "reuse": 4, "changed": 5}
CONFIG = 'version: 1\nlanguage: en\ntests:\n  command: "python3 {tests}"\n'
SUITE = '''import sys, unittest
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from src.orders import value
with Path("/work/started").open("a") as out:
    print(value, file=out)

class OrdersTest(unittest.TestCase):
    @unittest.skipIf(value == 1, "not available here")
    def test_valid(self):
        self.assertGreaterEqual(value, 4)

if value == 2:
    print("job started")
else:
    unittest.main()
'''
# Arguments are positional. No host paths or inputs are interpolated into the command.
CHAIN = 'node /kit/dist/cli.js test changed --run --base main --foreground --json "$@" && echo ok > /work/next'


def check(row):
    name = row["case"]
    verified = name in ("passed", "reuse", "changed")
    ran = name not in ("empty", "reuse")
    # Default mode also reports selections that did not produce evidence. Its exit
    # status is not a pass assertion. An actual runner failure stops both modes.
    follows = verified if row["strict"] else name != "failed"
    return (row["exit"] == (0 if follows else 1) and row["next"] is follows and
            row["runner_starts"] == int(ran) and row["ran"] is ran and
            row["failed"] is (not follows) and row["git_starts"] > 0)


def exercise(kit, strict, rep):
    with tempfile.TemporaryDirectory() as td:
        r = Replay(kit, Path(td))
        r.fixture({TEAM: CONFIG, "tests/unit/test_orders.py": SUITE, "src/orders.py": "value = 0\n"}, branch=BRANCH)
        marker, ledger = r.work / "next", r.work / "started"
        seen = []
        for name, value in CASES.items():
            if name not in ("empty", "reuse"):
                write(r.repo, "src/orders.py", f"value = {value}\n")
            marker.unlink(missing_ok=True)
            trace = r.work / f"{name}.jsonl"
            cmd = [*r.base, "--setenv", "GIT_TRACE2_EVENT", f"/work/{trace.name}", "--chdir", "/work/repo-a",
                   "--", "/bin/sh", "-c", CHAIN, "check", *(["--require-pass"] if strict else [])]
            start = perf_counter_ns()
            p = subprocess.run(cmd, capture_output=True, stdin=subprocess.DEVNULL, timeout=30)
            ms = round((perf_counter_ns() - start) / 1e6, 3)
            if p.stderr.startswith((b"bwrap:", b"bubblewrap:")):
                raise RuntimeError("The offline sandbox could not start")
            result = json.loads(p.stdout)
            events = [json.loads(line) for line in trace.read_bytes().splitlines()]
            current = ledger.read_text().splitlines() if ledger.exists() else []
            new = current[len(seen):]
            if seen + new != current or any(x != str(value) for x in new):
                raise ValueError("Unexpected test receipt")
            seen = current
            row = dict(rep=rep, strict=strict, case=name, exit=p.returncode, next=marker.exists(),
                       runner_starts=len(new), ran=result.get("ran"), failed=result.get("failed", False),
                       git_starts=sum(e.get("event") == "start" for e in events), ms=ms)
            yield {**row, "ok": check(row)}


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--kit", type=Path, default=CLI, help="Local built CLI or unpacked package")
    parser.add_argument("--repeat", type=int, default=1)
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()
    if not 1 <= args.repeat <= 20:
        parser.error("--repeat must be in 1..20")
    kit = sandbox.check_kit(args.kit)
    hashes = {k: hashlib.sha256((kit / "dist" / k).read_bytes()).hexdigest() for k in ("cli.js", "run.js")}
    rows = [r for i in range(1, args.repeat + 1) for strict in (i % 2 == 0, i % 2 != 0) for r in exercise(kit, strict, i)]
    ok = all(row["ok"] for row in rows)
    if args.json:
        print(json.dumps(dict(schema=1, bundle=hashes, rows=rows, ok=ok), indent=2))
    else:
        print("mode       case         next   runs  git     ms     expected")
        for r in rows:
            mode = "strict" if r["strict"] else "ordinary"
            print(f"{mode:10} {r['case']:12} {str(r['next']):6} {r['runner_starts']:4} {r['git_starts']:4} "
                  f"{r['ms']:8.1f} {r['ok']}")
    return 0 if ok else 1


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, RuntimeError, subprocess.SubprocessError, ValueError) as error:
        print(f"Chain comparison incomplete ({type(error).__name__}). Check Linux sandbox and CLI prerequisites.", file=sys.stderr)
        sys.exit(2)
