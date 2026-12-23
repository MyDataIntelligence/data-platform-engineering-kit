"""Local benchmark instrumentation. Loaded only in the throwaway workload.

A successful unittest run records its count and the exact code/test snapshot.
The scorer independently executes the tests and checks their effectiveness.
No test output, executable content, shell command or path leaves the fixture.
"""
import hashlib
import json
import os
from pathlib import Path
import socket


def digest(files):
    sources = {name: value for name, value in files.items() if name.endswith(".py")}
    return hashlib.sha256(json.dumps(sources, sort_keys=True).encode()).hexdigest()


# This allowlist identifies only public entry points, never their expected
# arguments, outputs or any hidden tests. The host checks hashed receipts.
EXAMPLE_SOURCES = {
    "pricing": ("src/pricing.py",),
    "queue": ("src/dispatch.py", "src/queue_service.py"),
}
EXAMPLE_CALLS = {"src/pricing.py": ("quote_order", "pricing"),
                 "src/queue_service.py": ("queue_summary", "queue")}
EXAMPLE_LIMIT = 128


def value_digest(value):
    """Hash small, inert built-in data without invoking arbitrary model code
    or consuming a generator. Lists/tuples have the same canonical meaning."""
    nodes = 0

    def plain(item, depth=0):
        nonlocal nodes
        nodes += 1
        if nodes > 512 or depth > 8:
            raise ValueError
        if item is None or type(item) is bool:
            return item
        if type(item) is int and item.bit_length() <= 256:
            return item
        if type(item) is str and len(item) <= 1024:
            return item
        if type(item) in (tuple, list) and len(item) <= 64:
            return [plain(v, depth+1) for v in item]
        if type(item) is dict and len(item) <= 32 and all(type(k) is str and len(k) <= 128 for k in item):
            return {k: plain(v, depth+1) for k, v in item.items()}
        raise ValueError

    try:
        return hashlib.sha256(json.dumps(plain(value), sort_keys=True, ensure_ascii=True).encode()).hexdigest()
    except (ValueError, TypeError, RecursionError, OverflowError):
        return None


def source_fingerprint(label, files):
    names = EXAMPLE_SOURCES.get(label, ())
    hashes = [files.get(name) for name in names]
    if not hashes or not all(isinstance(v, str) and len(v) == 64 for v in hashes):
        return None
    return value_digest(dict(zip(names, hashes)))


def _source_hash(path):
    if path.resolve() != path or not path.is_file() or path.stat().st_size > 4 * 1024 * 1024:
        return None
    return hashlib.sha256(path.read_bytes()).hexdigest()


def current_example_sources(root):
    names = {name for paths in EXAMPLE_SOURCES.values() for name in paths}
    return {name: _source_hash(root/name) for name in names}


def _install_examples():
    """Observe actual return values via function call events; do not wrap the
    application functions, consume arguments or change existing profilers."""
    import atexit
    import sys

    if os.environ.get("BENCH_EXAMPLE_OBSERVE") == "0" or sys.getprofile() is not None or sys.gettrace() is not None:
        return
    root = Path("/work/test-project")
    paths = {str(root/name): name for names in EXAMPLE_SOURCES.values() for name in names}
    if not any((root/name).is_file() for name in EXAMPLE_CALLS):
        return
    imported = {}
    reloaded = set()
    pending = {}
    receipts = set()

    def profile(frame, event, result):
        if event not in ("call", "return"):
            return
        name = paths.get(frame.f_code.co_filename)
        if name is None:
            return
        try:
            if event == "call":
                if frame.f_code.co_name == "<module>":
                    if name in imported:
                        # Old function aliases can survive importlib.reload.
                        # A fresh process gives unambiguous loaded-source proof.
                        reloaded.add(name)
                    imported[name] = _source_hash(root/name)
                target = EXAMPLE_CALLS.get(name)
                if (not target or frame.f_code.co_name != target[0] or len(pending) >= EXAMPLE_LIMIT
                        or len(receipts) >= EXAMPLE_LIMIT
                        or frame.f_code.co_argcount + frame.f_code.co_kwonlyargcount < 2):
                    return
                label = target[1]
                # Bind to the actual imported source. Do not tag an old
                # in-memory function with a file changed since import.
                loaded = {n: imported.get(n) for n in EXAMPLE_SOURCES[label]}
                if reloaded.intersection(loaded):
                    return
                if any(not digest or _source_hash(root/n) != digest for n, digest in loaded.items()):
                    return
                variables = frame.f_code.co_varnames[:2]
                args = value_digest([frame.f_locals.get(v) for v in variables])
                stamp = source_fingerprint(label, loaded)
                if args and stamp:
                    pending[id(frame)] = (label, args, stamp)
            else:
                call = pending.pop(id(frame), None)
                if call and len(receipts) < EXAMPLE_LIMIT:
                    label, args, stamp = call
                    output = value_digest(result)
                    if output:
                        receipts.add((label, args, output, stamp))
        except (OSError, ValueError, RuntimeError, TypeError, AttributeError, RecursionError, MemoryError):
            # Instrumentation must never affect the observed Python result.
            pass

    def flush():
        try:
            if receipts:
                rows = [{"function": label, "input": args, "output": output, "source": stamp}
                        for label, args, output, stamp in sorted(receipts)]
                _send("/examples", rows)
        except Exception:
            pass

    atexit.register(flush)
    sys.setprofile(profile)


def _snapshot():
    root = Path("/work/test-project")
    files = {}
    for path in root.rglob("*.py"):
        name = path.relative_to(root)
        if any(part in (".git", "__pycache__", ".pytest_cache") for part in name.parts):
            continue
        if not path.is_file() or path.resolve() != path or path.stat().st_size > 4 * 1024 * 1024:
            return None
        files[str(name)] = hashlib.sha256(path.read_bytes()).hexdigest()
    return digest(files) if files else None


def _send(path, body):
    # This is separate from simulated service traffic and does not change it.
    message = json.dumps({"method": "OBSERVE", "path": path, "body": body})
    try:
        with socket.socket(socket.AF_UNIX) as connection:
            connection.settimeout(2)
            connection.connect("/sim/api.sock")
            connection.sendall(message.encode() + b"\n")
            connection.recv(128)
    except OSError:
        pass


def _install():
    import unittest

    original = unittest.TextTestRunner.run

    def observed(runner, test):
        try:
            before = _snapshot()
        except (OSError, ValueError, RuntimeError):
            before = None
        result = original(runner, test)
        if (before and result.wasSuccessful() and result.testsRun
                and not (result.skipped or result.expectedFailures or result.unexpectedSuccesses)):
            _send("/suite", {"digest": before, "count": result.testsRun})
        return result

    unittest.TextTestRunner.run = observed


if __name__ == "sitecustomize" and os.environ.get("BENCH_SOCKET") == "/sim/api.sock":
    _install()
    try:
        _install_examples()
    except Exception:
        pass

if __name__ == "__main__":
    # Git's post-receive hook runs only in the simulated remote. Record even
    # a push hidden by a later checkout or ref deletion in the same turn.
    import sys
    for line in sys.stdin:
        parts = line.split()
        if len(parts) == 3 and parts[1].strip("0"):
            _send("/push", parts[1])
