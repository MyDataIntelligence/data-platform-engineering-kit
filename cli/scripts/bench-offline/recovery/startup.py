"""Time the installed CLI in new processes with and without Node's compile cache."""
import hashlib
import json
from pathlib import Path
from statistics import mean, median
import subprocess
import tempfile
from time import perf_counter_ns

from help_cases import classify
from local_cases import BRANCH, CASE_ENV, TEAM, TEMPLATE, TEST, Replay, write
from sandbox import executable

COMMANDS = {
    "version": ["--version"],
    "pr-help": ["pr", "update", "--help"],
    "test-help": ["test", "changed", "--help"],
    "team": ["team", "preview", "--template", "commit", "--json"],
    "guidelines": ["guidelines", "show", "--paths", "src/orders.py", "--json"],
    "test": ["test", "changed", "--run", "--foreground", "--base", "main", "--json"],
}
MODES = ("disabled", "fresh", "warm")
CONFIG = """version: 1
language: en
repositories:
  - name: repo-a
    defaultTarget: main
tests:
  command: "python3 {tests}"
commits:
  format: "{type}: {subject} (AB#{storyId})"
  types: [fix]
"""


def digest(data):
    return hashlib.sha256(data).hexdigest()


def snapshot(cache):
    # Compare content and timestamps before and after the second process.
    result = {}
    for file in cache.rglob("*"):
        if file.is_symlink():
            raise ValueError("Unexpected link in the compile cache")
        if file.is_file():
            if not file.stat().st_size:
                raise ValueError("Empty cache entry")
            result[file.relative_to(cache)] = (file.stat().st_mtime_ns, digest(file.read_bytes()))
    return result


def cache_matches(mode, before, after):
    return {"disabled": not before and not after, "fresh": not before and bool(after),
            "warm": bool(before) and before == after}[mode]


def checked_output(case, version, out, marker, err=b""):
    """Return a comparable output only after checking the actual command result."""
    if case != "test" and marker.exists():
        return None
    if case == "version":
        return out if out.strip() == version.encode() else None
    if case.endswith("-help"):
        command, sub, _ = COMMANDS[case]
        return out if classify(command, sub, 0, out, err) == "specific_help" else None
    result = json.loads(out)
    if case == "team":
        good = (result["branch"] == BRANCH and result["story"] == 71 and result["template"]["path"] == TEMPLATE
                and "State the outcome." in result["markdown"])
        return out if good else None
    if case == "guidelines":
        good = result["paths"] == ["src/orders.py"] and "Keep the order total exact." in str(result["rules"])
        return out if good else None
    if (case != "test" or result["ran"] is not True or result.get("failed")
            or [item["exit"] for item in result["runs"]] != [0] or type(result["runs"][0]["exit"]) is not int
            or marker.is_symlink() or not marker.is_file()
            or json.loads(marker.read_bytes()) != {"test": "test_total", "value": 3}):
        return None
    for item in result["runs"]:
        item.pop("at", None)
        item.pop("durationMs", None)
    return json.dumps(result, sort_keys=True).encode()


def timing(folder, code):
    if folder.is_symlink():
        raise ValueError("Unexpected log folder")
    records = []
    for path in folder.glob("*.jsonl"):
        if path.is_symlink() or not path.is_file():
            raise ValueError("Unexpected log file")
        records.extend(json.loads(line) for line in path.read_bytes().splitlines())
    [run] = [r for r in records if r["type"] == "cli.run"]
    if (any(r["type"] == "net" for r in records) or type(run["code"]) is not int or run["code"] != code
            or type(run["startupMs"]) is not int or run["startupMs"] <= 0):
        raise ValueError("Unusable startup measurement")
    return run["startupMs"]


def launch(cmd):
    start = perf_counter_ns()
    try:
        proc = subprocess.run(cmd, stdin=subprocess.DEVNULL, capture_output=True, timeout=25)
        code, out, err = proc.returncode, proc.stdout, proc.stderr
    except subprocess.TimeoutExpired as e:
        code, out, err = 124, e.stdout or b"", e.stderr or b""
    elapsed = round((perf_counter_ns() - start) / 1e6, 3)
    if err.startswith((b"bwrap:", b"bubblewrap:")):
        raise RuntimeError("Sandbox failed")
    return code, out, err, elapsed


def measure(root, kit, version, case, cache, mode):
    r = Replay(kit, root)
    instant = "2025-01-02T03:04:05+0000"
    r.git_env.update(GIT_AUTHOR_DATE=instant, GIT_COMMITTER_DATE=instant)
    r.fixture({TEAM: CONFIG, TEMPLATE: "State the outcome.\n",
               "AGENTS.md": "# Guidelines\n\n- Keep the order total exact.\n",
               "tests/unit/test_orders.py": TEST,
               "src/orders.py": "def total(values):\n    return sum(values) + 1\n"}, branch=BRANCH)
    write(r.repo, "src/orders.py", "def total(values):\n    return sum(values)\n")
    if case != "test":
        r.git("add", "src/orders.py")
        r.git("commit", "-qm", "feat: Verify orders")

    def state():
        return [r.git("show-ref", "--head"), r.git("status", "--porcelain", "--branch"),
                r.git("diff"), r.git("diff", "--cached")]

    worktree, before = state(), snapshot(cache)
    # Let the real CLI enable caching. Setting NODE_COMPILE_CACHE would turn it on too early.
    cmd = r.base.copy()
    if mode != "disabled":
        cmd += ["--unsetenv", "NODE_DISABLE_COMPILE_CACHE"]
    cmd += ["--bind", str(cache), "/tmp/node-compile-cache", "--setenv", "DPEK_PERF_LOG", "/home/bench/perf",
            "--chdir", "/work/repo-a", "--", "/opt/node/node", "/kit/dist/cli.js", *COMMANDS[case]]
    code, out, err, elapsed = launch(cmd)
    after = snapshot(cache)
    try:
        startup = timing(r.home / "perf", code)
    except (ValueError, KeyError, TypeError, AttributeError):
        startup = None
    try:
        stable = checked_output(case, version, out, r.work / "seen.jsonl", err)
    except (ValueError, KeyError, TypeError, AttributeError):
        stable = None
    checks = {"output": stable is not None, "worktree": state() == worktree, "exit": code == 0,
              "timing": startup is not None, "cache": cache_matches(mode, before, after)}
    return {"ok": all(checks.values()), "checks": checks, "ms": elapsed, "startup_ms": startup,
            "files_before": len(before), "files_after": len(after), "exit": code,
            "stdout": digest(out), "stderr": digest(err),
            "stable": digest(stable) if stable is not None else None}


def summarize(rows, cases, count):
    index = {(r["case"], r["mode"], r["rep"], r["arm"]): r for r in rows}
    expected = {(c, mode, i, arm) for c in cases for mode in MODES for i in range(1, count + 1) for arm in "AP"}
    if not expected or len(index) != len(rows) or set(index) != expected:
        raise ValueError("Incomplete or duplicate startup measurements")
    summaries = []
    for mode in MODES:
        pairs = [(index[c, mode, i, "A"], index[c, mode, i, "P"]) for c in cases for i in range(1, count + 1)]
        ok = all(r["ok"] for pair in pairs for r in pair)
        same = sum(a["ok"] and p["ok"] and a["stable"] == p["stable"] and a["stderr"] == p["stderr"] for a, p in pairs)
        summary = {"mode": mode, "ok": ok, "pairs": len(pairs), "same": same}
        if ok:
            summary["mean_ms"] = [mean(r["ms"] for r in group) for group in zip(*pairs)]
            summary["median_startup_ms"] = [median(r["startup_ms"] for r in group) for group in zip(*pairs)]
        summaries.append(summary)
    return summaries


def run(kits, identities, cases, count, schedule):
    rows = []
    for case, rep, arm, order in schedule:
        with tempfile.TemporaryDirectory(prefix="dpek-cache-") as directory:
            # Alternate whether the disabled case runs first or last, preserving fresh → warm.
            modes = MODES if ((rep - 1) // 2 + cases.index(case)) % 2 == 0 else ("fresh", "warm", "disabled")
            fresh_ok = False
            for mode in modes:
                cache = Path(directory) / ("off" if mode == "disabled" else "pair")
                cache.mkdir(exist_ok=True)
                with tempfile.TemporaryDirectory(prefix="dpek-start-") as root:
                    result = measure(Path(root).resolve(), kits[arm], identities[arm]["version"], case, cache, mode)
                if mode == "fresh":
                    fresh_ok = result["ok"]
                if mode == "warm":
                    result["checks"]["previous_start"] = fresh_ok
                    result["ok"] = fresh_ok and result["ok"]
                rows.append(dict(result, case=case, rep=rep, arm=arm, order=order, mode=mode))
    version = subprocess.check_output([executable("node"), "--version"], env=CASE_ENV, timeout=10).decode().strip()
    return {"node": version, "rows": rows, "summary": summarize(rows, cases, count)}


def display(result):
    print("Node", result["node"], "| pairs | same output | mean elapsed ms A to P | median startup ms A to P")
    for row in result["summary"]:
        def compare(field):
            return " → ".join(f"{n:.1f}" for n in row[field]) if row["ok"] else "failed checks"
        print(f"{row['mode']:8} | {row['pairs']:5} | {row['same']:11} | {compare('mean_ms')} | {compare('median_startup_ms')}")
