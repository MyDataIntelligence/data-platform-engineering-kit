"""Isolated local jobs using real Git and CLI processes and a synthetic test suite."""
import json
from pathlib import Path, PurePosixPath
import subprocess
from time import perf_counter_ns

from sandbox import PARTS, executable

TEAM = ".agents/skills/_shared/references/team.yaml"
TEMPLATE = ".agents/skills/_shared/assets/commit-template.txt"
BRANCH = "feature/71-verify-orders"
REMOTE = "https://dev.azure.com/ferron-test/test-project/_git/repo-a"
CASE_ENV = {
    "USER": "bench", "LOGNAME": "bench", "DPEK_NO_UPDATE": "1",
    "NODE_DISABLE_COMPILE_CACHE": "1", "CI": "1", "PATH": "/opt/node:/usr/bin:/bin",
    "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null",
    "GIT_TERMINAL_PROMPT": "0", "GIT_ALLOW_PROTOCOL": "file",
    "LANG": "C.UTF-8", "TZ": "UTC", "TERM": "dumb", "NO_COLOR": "1",
    "PYTHONDONTWRITEBYTECODE": "1", "DPEK_OPENCODE_VERSION": "",
}
SANDBOX_ENV = {
    **CASE_ENV, "HOME": "/home/bench", "USERPROFILE": "/home/bench",
    "XDG_CONFIG_HOME": "/home/bench/.config", "XDG_CACHE_HOME": "/home/bench/.cache",
    "XDG_DATA_HOME": "/home/bench/.local/share", "DPEK_CONFIG_HOME": "/home/bench/.config/dpek",
    "DPEK_HOME": "/home/bench/.local/share/dpek",
}


def local_environment(kit, home, work):
    args = [executable("bwrap"), "--die-with-parent", "--new-session", "--unshare-net",
            "--unshare-pid", "--unshare-uts", "--unshare-ipc", "--clearenv", "--ro-bind", "/usr", "/usr"]
    for directory in ("bin", "sbin", "lib", "lib64"):
        if (Path("/usr") / directory).exists():
            args += ["--symlink", "usr/" + directory, "/" + directory]
    args += ["--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp", "--tmpfs", "/run",
             "--bind", str(home), "/home/bench", "--bind", str(work), "/work",
             "--ro-bind", str(executable("node")), "/opt/node/node"]
    for part in PARTS:
        args += ["--ro-bind", str((kit / part).resolve()), "/kit/" + part]
    for key, value in SANDBOX_ENV.items():
        args += ["--setenv", key, value]
    return args


def write(root, path, text):
    file = root / path
    if Path(path).is_absolute() or ".." in Path(path).parts or file.absolute() != file.resolve():
        raise ValueError("Unexpected link or path in the temporary fixture")
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_text(text, encoding="utf-8")
    return file


class Incomplete(Exception):
    """Stop only a dependent part of a trajectory."""


class Replay:
    def __init__(self, kit, scratch):
        self.home, self.work = scratch / "home", scratch / "work"
        self.home.mkdir()
        self.work.mkdir()
        self.repo = self.work / "repo-a"
        self.repo.mkdir()
        self.bare = self.work / "remote.git"
        self.config = self.home / ".config/dpek"
        self.base = local_environment(kit, self.home, self.work)
        self.steps = []
        self.checks = {}
        self.git_exe = executable("git")
        self.git_env = {**CASE_ENV, "HOME": str(self.home), "XDG_CONFIG_HOME": str(self.home / ".config")}

    def git(self, *args, cwd=None):
        p = subprocess.run([self.git_exe, *args], cwd=cwd or self.repo, env=self.git_env,
                           stdin=subprocess.DEVNULL, capture_output=True, timeout=10)
        if p.returncode:
            raise RuntimeError(f"Synthetic Git fixture failed in {args[0]}")
        return p.stdout.decode("utf-8").strip()

    def fixture(self, files=None, branch=None):
        self.git("init", "-q", "--bare", "-b", "main", str(self.bare), cwd=self.work)
        self.git("init", "-q", "-b", "main")
        self.git("config", "user.name", "Benchmark")
        self.git("config", "user.email", "benchmark@example.test")
        self.git("config", "core.hooksPath", "/dev/null")
        write(self.repo, "README.md", "Synthetic repository\n")
        write(self.repo, TEAM, "version: 1\nlanguage: en\nrepositories:\n  - name: repo-a\n    defaultTarget: main\n")
        for path, text in (files or {}).items():
            write(self.repo, path, text)
        self.git("add", ".")
        self.git("commit", "-qm", "Fixture")
        self.git("push", "-q", str(self.bare), "main")
        self.git("remote", "add", "origin", REMOTE)
        self.git("config", "url./work/remote.git.insteadOf", REMOTE)
        self.git("update-ref", "refs/remotes/origin/main", "HEAD")
        self.git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")
        if branch:
            self.git("checkout", "-qb", branch)

    def cli(self, name, *args, code=0, cwd="/work/repo-a"):
        cmd = [*self.base, "--chdir", cwd, "--", "/opt/node/node", "/kit/dist/cli.js", *args, "--json"]
        start = perf_counter_ns()
        try:
            proc = subprocess.run(cmd, stdin=subprocess.DEVNULL, capture_output=True, timeout=15)
            status, out, err = proc.returncode, proc.stdout, proc.stderr
        except subprocess.TimeoutExpired as e:
            status, out, err = 124, e.stdout or b"", e.stderr or b""
        ms = round((perf_counter_ns() - start) / 1e6, 3)
        if err.startswith((b"bwrap:", b"bubblewrap:")):
            raise RuntimeError("The offline sandbox failed")
        try:
            value = json.loads(out)
            output_ok = isinstance(value, dict)
        except (ValueError, UnicodeError):
            value, output_ok = {}, False
        diagnostics = ("already exists", "not in a git repository", "not found", "network",
                       "unknown option", "not signed in", "tests failed", "timeout")
        observed = err.decode("utf-8", errors="replace").lower()
        self.steps.append({"step": name, "argv": list(args[:2]), "ms": ms, "exit": status,
                           "expected_exit": code, "stdout_bytes": len(out), "stderr_bytes": len(err),
                           "output_ok": output_ok, "diagnostics": [d for d in diagnostics if d in observed]})
        self.check(f"{name}_contract", status == code and output_ok)
        return value if output_ok else {}

    def check(self, name, value, needed=False):
        self.checks[name] = bool(value)
        if needed and not value:
            raise Incomplete(name)

    def host_path(self, sandbox_path, area):
        self.check("path_in_fixture", isinstance(sandbox_path, str) and PurePosixPath(sandbox_path).is_absolute(), True)
        bits = PurePosixPath(sandbox_path).parts
        self.check("path_in_fixture", bits[:2] == ("/", "work") and ".." not in bits and bits[2:3] == (area,), True)
        target = self.work.joinpath(*bits[2:])
        self.check("path_in_fixture", target.resolve() == target and target.is_dir(), True)
        return target


def worktrees(r):
    r.fixture()
    r.git("branch", "feature/local-check", "main")
    head = r.git("rev-parse", "HEAD")
    result = r.cli("open", "worktree", "open", "--mode", "worktree", "--repos", "repo-a", "--branch",
                   "feature/local-check", "--from", "main", "--root", "/work/sets", "--window", "none", "--new-set")
    rows = result.get("repos", [])
    r.check("opened_worktree", len(rows) == 1 and rows[0].get("ok") is True and result.get("opened") is False, True)
    row = rows[0]
    tree = r.host_path(row["path"], "sets")
    folder = r.host_path(result["folder"], "sets")
    expected = f"worktree {row['path']}\nHEAD {head}\nbranch refs/heads/feature/local-check"
    r.check("branch_at_base_and_set_metadata", (tree / ".git").is_file() and (folder / ".dpek-set.json").is_file()
            and expected in r.git("worktree", "list", "--porcelain"), True)
    dirty = write(tree, "README.md", "Keep this local change\n")
    args = ("worktree", "remove", "--folder", result["folder"])
    denied = r.cli("keep_dirty", *args)
    r.check("dirty_preserved", denied.get("kept") == ["repo-a"] and dirty.read_text() == "Keep this local change\n"
            and (folder / ".dpek-set.json").is_file(), True)
    write(tree, "README.md", "Synthetic repository\n")
    done = r.cli("remove_clean", *args)
    r.check("only_clean_worktree_removed", done.get("kept") == [] and not tree.exists()
            and not (folder / ".dpek-set.json").exists() and r.git("rev-parse", "HEAD") == head
            and r.git("rev-parse", "refs/heads/feature/local-check") == head
            and "feature/local-check" not in r.git("worktree", "list"))


def prefs(r):
    rule = "Use bullet points."
    args = ("prefs", "add", rule, "--for", "pipeline")
    first = r.cli("add", *args, cwd="/work").get("active", [])
    again = r.cli("repeat_add", *args, cwd="/work").get("active", [])
    scoped = r.cli("show_scope", "prefs", "profile", "--for", "pipeline", cwd="/work").get("active", [])
    unrelated = r.cli("other_scope", "prefs", "profile", "--for", "standup", cwd="/work").get("active", [])
    r.check("same_scoped_rule", len(first) == len(again) == len(scoped) == 1
            and first[0]["id"] == again[0]["id"] == scoped[0]["id"] and scoped[0]["scope"] == "pipeline")
    r.check("other_scope_empty", unrelated == [])
    stored = r.config / "prefs.json"
    rules = json.loads(stored.read_bytes()).get("rules", []) if stored.is_file() else []
    r.check("one_saved_rule", len(rules) == 1 and rules[0]["status"] == "accepted"
            and rules[0]["scope"] == "pipeline" and "bullet" in rules[0]["text"].lower())
    r.check("not_written_in_checkout", not list(r.repo.iterdir()))


def notes(r):
    r.fixture(branch=BRANCH)
    txt = "Hold the existing order when exporting.\nConfirm the header."
    write(r.work, "note.md", txt + "\n")
    added = r.cli("add_note", "note", "add", "--file", "/work/note.md")
    listed = r.cli("read_note", "note", "list")
    r.git("checkout", "-q", "main")
    other = r.cli("read_main", "note", "list")
    r.check("exact_note_in_own_branch", added == {"branch": BRANCH, "notes": 1}
            and listed.get("branch") == BRANCH and [x["text"] for x in listed.get("notes", [])] == [txt])
    r.check("no_note_on_main", other == {"branch": "main", "notes": []})
    path = r.repo / ".git/dpek/notes" / (BRANCH + ".md")
    r.check("private_metadata_only", path.is_file() and txt in path.read_text()
            and not r.git("status", "--porcelain") and "note.md" not in r.git("ls-files"))


def preview(r):
    r.fixture({TEAM: "version: 1\nlanguage: en\nrepositories:\n  - name: repo-a\n    defaultTarget: main\n"
                      'commits:\n  format: "{type}: {subject} (AB#{storyId})"\n  types: [fix]\n',
               TEMPLATE: "State the outcome.\n"}, branch=BRANCH)
    write(r.repo, "orders.py", "def verify(): return True\n")
    r.git("add", "orders.py")
    r.git("commit", "-qm", "feat: Verify orders")
    head, refs = r.git("rev-parse", "HEAD"), r.git("show-ref")
    result = r.cli("preview_commit", "team", "preview", "--template", "commit")
    r.check("rendered_commit_from_head", result.get("branch") == BRANCH and result.get("story") == 71
            and result.get("title", {}).get("text") == "fix: Verify orders (AB#71)"
            and result.get("template", {}).get("path") == TEMPLATE and "State the outcome." in result.get("markdown", ""))
    r.check("refs_head_worktree_unchanged", head == r.git("rev-parse", "HEAD")
            and refs == r.git("show-ref") and not r.git("status", "--porcelain"))


TEST = '''import json, sys, unittest
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from src.orders import total

class OrdersTest(unittest.TestCase):
    def test_total(self):
        value = total([1, 2])
        with Path("/work/seen.jsonl").open("a") as out:
            out.write(json.dumps({"test": "test_total", "value": value}) + "\\n")
        self.assertEqual(value, 3)

if __name__ == "__main__":
    unittest.main()
'''


def local_test(r):
    r.fixture({TEAM: "version: 1\nlanguage: en\nrepositories:\n  - name: repo-a\n    defaultTarget: main\n"
                      'tests:\n  command: "python3 {tests}"\n',
               "tests/unit/test_orders.py": TEST,
               "src/orders.py": "def total(values):\n    return sum(values) + 2\n"}, branch=BRANCH)
    source = "src/orders.py"
    args = ("test", "changed", "--run", "--foreground", "--base", "main")
    write(r.repo, source, "def total(values):\n    return sum(values) + 1\n")
    red = r.cli("test_red", *args, code=1)
    write(r.repo, source, "def total(values):\n    return sum(values)\n")
    green = r.cli("test_repaired", *args)
    repeat = r.cli("test_same_tree", *args)
    r.check("red_detected", red.get("ran") is True and red.get("failed") is True
            and [run["exit"] for run in red.get("runs", [])] == [1])
    r.check("green_detected", green.get("ran") is True and [run["exit"] for run in green.get("runs", [])] == [0])
    r.check("same_work_skipped", repeat.get("ran") is False
            and "since the tests passed" in repeat.get("skipped", ""))
    ledger = r.work / "seen.jsonl"
    values = [json.loads(line) for line in ledger.read_text().splitlines()] if ledger.is_file() else []
    r.check("actual_assertion_order_and_no_rerun", values == [{"test": "test_total", "value": 4}, {"test": "test_total", "value": 3}])


CASES = {"worktree": worktrees, "prefs": prefs, "notes": notes, "team-preview": preview, "local-test": local_test}


def exercise(root: Path, kit: Path, case: str):
    replay = Replay(kit, root)
    try:
        CASES[case](replay)
        blocked = None
    except Incomplete as error:
        blocked = str(error)
    steps = replay.steps
    return {"ok": not blocked and bool(replay.checks) and all(replay.checks.values()),
            "blocked_at": blocked, "checks": replay.checks, "steps": steps,
            "cli_starts": len(steps), "cli_ms": round(sum(s["ms"] for s in steps), 3),
            "stdout_bytes": sum(s["stdout_bytes"] for s in steps),
            "stderr_bytes": sum(s["stderr_bytes"] for s in steps)}
