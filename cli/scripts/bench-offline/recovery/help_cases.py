"""Measure registered DPEK help commands only, in a networkless Bubblewrap."""

from collections import Counter
import hashlib
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time

NAME = re.compile(r"[a-z][a-z0-9-]*\Z")
DIAGNOSTIC = re.compile(r"(?im)^(?:dpek:\s*)?(?:unknown (?:fabric )?(?:command|subcommand)\b|dpek\s+[\w-]+:\s+no subcommand\b)")
ROW = re.compile(r"^\s*(?:usage:\s*)?dpek ([a-z0-9-]+)(?=\s|:|$)(?:\s+(\S+))?")


def _validate_catalog(value):
    if not isinstance(value, dict) or not value:
        raise ValueError("Expected a nonempty command catalog")
    for command, subs in value.items():
        if (not isinstance(command, str) or not NAME.fullmatch(command) or not isinstance(subs, list)
                or not all(isinstance(s, str) and NAME.fullmatch(s) for s in subs)
                or len(subs) != len(set(subs))):
            raise ValueError("Invalid command or duplicate subcommand in catalog")


def catalog(report: dict) -> dict[str, list[str]]:
    """Extract registered command names from a parsed bench routes report."""
    if not isinstance(report, dict) or not isinstance(report.get("commands"), dict):
        raise ValueError("Expected commands in the routes report")
    if "schema" in report and (type(report["schema"]) is not int or report["schema"] != 1):
        raise ValueError("Unsupported routes report schema")
    result = {}
    for command, row in report["commands"].items():
        if not isinstance(row, dict) or not isinstance(row.get("children"), dict):
            raise ValueError("Expected child command rows in the routes report")
        if any(not isinstance(child, dict) for child in row["children"].values()):
            raise ValueError("Expected a record for each child command")
        result[command] = list(row["children"])
    _validate_catalog(result)
    for label, count in (("top", len(result)), ("sub", sum(map(len, result.values())))):
        if label in report:
            summary = report[label]
            if not isinstance(summary, dict) or type(summary.get("total")) is not int or summary["total"] != count:
                raise ValueError("Routes report counts do not match its catalog")
    return result


def advertised(output):
    match = re.search(r"Commands:\s+([a-z0-9, -]+)\.\s+Usage of one:", output)
    return sorted(set(match[1].split(", "))) if match else []


def usage_rows(output, command):
    for line in output.splitlines():
        if match := ROW.match(line):
            if match[1] == command:
                token = (match[2] or "").strip("<>")
                yield set(token.split("|")) if token else set(), line


def classify(command, sub, code, stdout, stderr, top=None):
    text = stdout.decode("utf-8", errors="replace")
    errors = stderr.decode("utf-8", errors="replace")
    if DIAGNOSTIC.search(text) or DIAGNOSTIC.search(errors):
        return "missing_help"
    if code == 124:
        return "timeout"
    if code:
        return "error_exit"
    if not text.strip():
        return "empty_help"
    rows = list(usage_rows(text, command))
    fabric = command == "fabric"
    if fabric and text.startswith("dpek fabric <command>"):
        return "fabric_overview" if not sub else "fabric_generic"
    if not sub:
        return "top_help" if rows else "unrecognized_help"
    targeted = any(sub in names for names, _ in rows)
    top_fallback = top is not None and stdout == top
    if targeted and (not top_fallback or not any(names - {sub} for names, _ in rows)):
        return "fabric_specific" if fabric else "specific_help"
    if top_fallback:
        return "fabric_generic" if fabric else "generic_help"
    if rows or any(ROW.match(line) for line in text.splitlines()):
        return "wrong_help"
    return "unrecognized_help"


def executable(name):
    found = shutil.which(name)
    if not found:
        raise RuntimeError(f"Required executable {name} is unavailable")
    return str(Path(found).resolve(strict=True))


def isolated(kit, home, work):
    required = ("dist", "node_modules", "pack", "package.json")
    if not (kit / "dist/cli.js").is_file() or any(not (kit / x).exists() for x in required):
        raise ValueError("Expected an installed and built CLI package")
    args = [executable("bwrap"), "--die-with-parent", "--new-session", "--unshare-net",
            "--unshare-pid", "--unshare-uts", "--unshare-ipc", "--clearenv", "--ro-bind", "/usr", "/usr"]
    for directory in ("bin", "sbin", "lib", "lib64"):
        if (Path("/usr") / directory).exists():
            args += ["--symlink", "usr/" + directory, "/" + directory]
    args += ["--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp", "--tmpfs", "/run",
             "--bind", str(home), "/home/bench", "--bind", str(work), "/work",
             "--ro-bind", executable("node"), "/opt/node/node"]
    for part in required:
        args += ["--ro-bind", str((kit / part).resolve()), "/kit/" + part]
    env = {
        "HOME": "/home/bench", "USERPROFILE": "/home/bench", "USER": "bench",
        "XDG_CONFIG_HOME": "/home/bench/.config", "XDG_CACHE_HOME": "/home/bench/.cache",
        "XDG_DATA_HOME": "/home/bench/.local/share", "DPEK_CONFIG_HOME": "/home/bench/.config/dpek",
        "DPEK_NO_UPDATE": "1", "NODE_DISABLE_COMPILE_CACHE": "1", "CI": "1",
        "PATH": "/usr/bin:/bin", "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null",
        "GIT_TERMINAL_PROMPT": "0", "GIT_ALLOW_PROTOCOL": "file",
        "LANG": "C.UTF-8", "TZ": "UTC", "TERM": "dumb", "NO_COLOR": "1",
    }
    for key, value in env.items():
        args += ["--setenv", key, value]
    return [*args, "--chdir", "/work", "--", "/opt/node/node", "/kit/dist/cli.js"]


def measure(base, words):
    # This is the only DPEK invocation, with help always appended.
    start = time.perf_counter_ns()
    try:
        proc = subprocess.run([*base, *words, "--help"], stdin=subprocess.DEVNULL,
                              capture_output=True, timeout=8)
        code, stdout, stderr = proc.returncode, proc.stdout, proc.stderr
    except subprocess.TimeoutExpired as e:
        code, stdout, stderr = 124, e.stdout or b"", e.stderr or b""
    ms = round((time.perf_counter_ns() - start) / 1e6, 3)
    if stderr.startswith((b"bwrap:", b"bubblewrap:")):
        raise RuntimeError("The offline sandbox failed; no alternate invocation was attempted")
    return code, stdout, stderr, ms


def run(kits: dict[str, Path], catalog: dict[str, list[str]], repeats: int) -> dict:
    """Measure root help, repeated top-level help and one pair per subcommand."""
    if set(kits) != {"A", "P"}:
        raise ValueError("Expected A and P CLI kits")
    if type(repeats) is not int or not 1 <= repeats <= 15:
        raise ValueError("Choose 1 to 15 top-level help repeats")
    _validate_catalog(catalog)
    kits = {arm: Path(kits[arm]) for arm in ("A", "P")}
    selection = sorted(
        [(c, None) for c in catalog] + [(c, s) for c, subs in catalog.items() for s in subs],
        key=lambda pair: (pair[0], pair[1] or ""),
    )
    rows = []
    top = {}
    offer = {}
    with tempfile.TemporaryDirectory(prefix="dpek-help-") as name:
        scratch = Path(name)
        bases = {}
        for arm, kit in kits.items():
            home, work = scratch / f"home-{arm}", scratch / f"work-{arm}"
            home.mkdir()
            work.mkdir()
            bases[arm] = isolated(kit, home, work)
            code, out, err, ms = measure(bases[arm], [])
            allow = advertised(out.decode("utf-8", errors="replace"))
            if code or not allow or any(not NAME.fullmatch(x) for x in allow):
                raise RuntimeError("Root help did not advertise a valid command roster")
            offer[arm] = {"registered": len(allow), "missing": sorted(set(catalog) - set(allow)),
                          "extra": sorted(set(allow) - set(catalog)), "ms": ms, "exit": code,
                          "stdout_bytes": len(out), "stderr_bytes": len(err)}
        tops = [(c, s) for c, s in selection if s is None]
        subs = [(c, s) for c, s in selection if s is not None]
        cases = [(c, s, rep, ((index + rep - 1) % 2 == 0))
                 for rep in range(1, repeats + 1) for index, (c, s) in enumerate(tops)]
        cases += [(c, s, 1, index % 2 == 0) for index, (c, s) in enumerate(subs)]
        for command, sub, rep, a_first in cases:
            for arm in (("A", "P") if a_first else ("P", "A")):
                words = [command, sub] if sub else [command]
                code, out, err, ms = measure(bases[arm], words)
                kind = classify(command, sub, code, out, err, top.get((arm, command)))
                if not sub and rep == 1:
                    top[arm, command] = out
                rows.append(dict(command=command, subcommand=sub, arm=arm, rep=rep, ms=ms,
                                 exit=code, stdout_bytes=len(out), stderr_bytes=len(err), kind=kind,
                                 stdout_sha256=hashlib.sha256(out).hexdigest()))
        worktree_empty = {arm: not any((scratch / f"work-{arm}").iterdir()) for arm in kits}
    counts = {arm: dict(Counter(r["kind"] for r in rows if r["arm"] == arm)) for arm in kits}
    return {"catalog_commands": len(catalog), "catalog_subcommands": sum(map(len, catalog.values())),
            "top_repeats": repeats, "compile_cache": "disabled", "root_offer": offer,
            "classification_counts": counts, "worktree_empty": worktree_empty, "rows": rows,
            "package_run_sha256": {arm: hashlib.sha256((kit / "dist/run.js").read_bytes()).hexdigest()
                                   for arm, kit in kits.items()}}
