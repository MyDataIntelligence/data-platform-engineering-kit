"""Private Bubblewrap environments; no checkout, credentials or score files are mounted."""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess as sp
import tempfile

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
CLI = REPO / "cli"
PARTS = ("dist", "pack", "node_modules", "package.json")
READ_GIT = {"rev-parse", "branch", "status", "log", "diff", "for-each-ref", "show", "ls-tree"}
PRODUCT_ARMS = {"P", "A", "N1", "N2"}


def executable(name):
    candidate = shutil.which(name)
    if not candidate:
        raise RuntimeError(f"Required executable unavailable: {name}")
    return Path(candidate).resolve()


def private_root():
    # Keep temporary provider state out of the checkout and result directory.
    shm = Path("/dev/shm")
    return tempfile.TemporaryDirectory(prefix="dpek-agent-bench-", dir=shm if shm.is_dir() else None)


def check_kit(kit):
    kit = Path(kit).resolve()
    for part in PARTS:
        if not (kit / part).exists():
            raise RuntimeError(f"Built CLI package missing {part}; build locally before --run")
    if not (kit / "dist/cli.js").is_file():
        raise RuntimeError("Built CLI entry point is missing")
    return kit


def base(root, kit=None, *, network=False, client=False, readonly_work=False, api=True, version=""):
    """Build a command only. Real home, auth stores and score code stay outside."""
    root = Path(root).resolve()
    for name in ("home", "work/test-project", "bin", "socket", "home/.config/opencode", "home/.local/share/opencode"):
        path = root / name
        if path.resolve() != path:
            raise RuntimeError("Unexpected symbolic link in isolated fixture")
        path.mkdir(parents=True, exist_ok=True)
    env = {
        "HOME": "/home/bench", "USER": "bench", "LOGNAME": "bench", "LANG": "C.UTF-8",
        "LC_ALL": "C.UTF-8", "TERM": "dumb", "TZ": "UTC", "SHELL": "/bin/bash",
        "PATH": "/opt/bin:/opt/node/bin:/usr/bin:/bin",
        "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_ALLOW_PROTOCOL": "file",
        "GIT_TERMINAL_PROMPT": "0", "GIT_AUTHOR_NAME": "Bench", "GIT_AUTHOR_EMAIL": "bench@example.invalid",
        "GIT_COMMITTER_NAME": "Bench", "GIT_COMMITTER_EMAIL": "bench@example.invalid",
        "PAGER": "cat", "NO_COLOR": "1", "CI": "true", "PYTHONDONTWRITEBYTECODE": "1",
        "OPENCODE_DISABLE_AUTOUPDATE": "1", "OPENCODE_DISABLE_SHARE": "1",
        "OPENCODE_DISABLE_CLAUDE_CODE": "1", "OPENCODE_DISABLE_EXTERNAL_SKILLS": "1",
        "npm_config_update_notifier": "false",
    }
    cmd = [str(executable("bwrap")), "--die-with-parent", "--new-session", "--unshare-pid", "--unshare-ipc",
           "--unshare-uts", "--hostname", "bench", "--clearenv", "--ro-bind", "/usr", "/usr"]
    if not network:
        cmd.append("--unshare-net")
    for directory in ("bin", "sbin", "lib", "lib64"):
        if (Path("/usr") / directory).exists():
            cmd += ["--symlink", "usr/" + directory, "/" + directory]
    for name in ("passwd", "group", "nsswitch.conf", "hosts", "ssl", "ca-certificates", "resolv.conf",
                 "ld.so.cache", "localtime", "alternatives", "os-release", "gitconfig"):
        path = Path("/etc") / name
        if path.exists():
            cmd += ["--ro-bind", str(path.resolve()), "/etc/" + name]
    cmd += ["--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp", "--tmpfs", "/run",
            "--bind", str(root / "home"), "/home/bench",
            "--ro-bind" if readonly_work else "--bind", str(root / "work"), "/work",
            "--ro-bind", str(root / "bin"), "/opt/bin",
            "--ro-bind", str(executable("node")), "/opt/node/bin/node"]
    # A globally installed package in /usr must not accidentally become the
    # plain baseline's executable or skill pack. These are private overlays.
    empty = root / "empty"
    empty.mkdir(exist_ok=True)
    blank = root / "non-executable"
    blank.touch(mode=0o600, exist_ok=True)
    for name in ("/usr/lib/node_modules/data-platform-engineering-kit",
                 "/usr/local/lib/node_modules/data-platform-engineering-kit",
                 "/usr/share/nodejs/data-platform-engineering-kit"):
        if Path(name).is_dir() and not Path(name).is_symlink():
            cmd += ["--ro-bind", str(empty), name]
    for name in ("/usr/bin/dpek", "/usr/local/bin/dpek"):
        if Path(name).is_file() and not Path(name).is_symlink():
            cmd += ["--ro-bind", str(blank), name]
    if client:
        cmd += ["--ro-bind", str(executable("opencode")), "/opt/node/bin/opencode"]
    if api:
        cmd += ["--ro-bind", str(root / "socket"), "/sim"]
        env["BENCH_SOCKET"] = "/sim/api.sock"
        if os.environ.get("BENCH_EXAMPLE_OBSERVE") == "0":
            env["BENCH_EXAMPLE_OBSERVE"] = "0"
        env["PYTHONPATH"] = "/opt/bin"
    if kit:
        kit = check_kit(kit)
        for part in PARTS:
            cmd += ["--ro-bind", str(kit / part), "/opt/kit/cli/" + part]
        # Synthetic PAT is never an actual provider credential.
        env.update(DPEK_CONFIG_HOME="/home/bench/.config/dpek", DPEK_ADO_PAT="synthetic-bench",
                   DPEK_ADO_CACHE="0", DPEK_STORY_BUILD_UP="team", DPEK_NO_UPDATE="1")
        if version:
            env["DPEK_OPENCODE_VERSION"] = version
    for key, value in env.items():
        cmd += ["--setenv", key, value]
    return cmd + ["--chdir", "/work/test-project", "--"]


def local(root, args, kit=None, timeout=20, **options):
    return sp.run(base(root, kit, **options) + list(args), stdin=sp.DEVNULL,
                  capture_output=True, text=True, timeout=timeout)


def _git_inspect(root, repo, args, *, ok, text):
    """No model-written hooks, external diff, configuration or programs on host."""
    if not args or args[0] not in READ_GIT or repo not in ("test-project", "remote.git"):
        raise ValueError("Unsupported read-only Git inspection")
    cmd = ["/usr/bin/git", "--no-pager", "--no-optional-locks", "-c", "core.fsmonitor=false",
           "-c", "core.hooksPath=/dev/null", "-C", "/work/" + repo, args[0]]
    if args[0] in ("diff", "show"):
        cmd += ["--no-ext-diff", "--no-textconv"]
    work = Path(root).resolve() / "work"
    if work.resolve() != work or (work / repo).resolve() != work / repo:
        raise RuntimeError("Unexpected symbolic link in inspected worktree")
    with private_root() as directory:
        scratch = Path(directory).resolve()
        read = base(scratch, readonly_work=True, api=False)
        read[read.index(str(scratch / "work"))] = str(work)
        result = sp.run(read + cmd + list(args[1:]), stdin=sp.DEVNULL,
                        capture_output=True, text=text, timeout=10)
    if ok and result.returncode:
        raise RuntimeError("Read-only Git inspection failed")
    return result.stdout


def git_read(root, repo, *args, ok=True):
    return _git_inspect(root, repo, args, ok=ok, text=True).strip()


def git_read_bytes(root, repo, *args):
    """Read exact Git object bytes without newline conversion or trimming."""
    return _git_inspect(root, repo, args, ok=True, text=False)


def client_version(root):
    result = local(root, ["/opt/node/bin/opencode", "--version"], client=True, api=False)
    m = re.search(r"(?:^|\s)v?(\d+\.\d+\.\d+)(?:\s|$)", result.stdout)
    if result.returncode or not m:
        raise RuntimeError("Could not determine OpenCode version")
    return m[1]


def prepare_tools(root, arm, kit=None, *, install_product=True, cli_output=False):
    """Install only into the disposable fixture. No global installation."""
    root = Path(root)
    bin_dir = root / "bin"
    bin_dir.mkdir(parents=True, exist_ok=True)
    (bin_dir / "empty-hooks").mkdir(exist_ok=True)
    shutil.copyfile(HERE / "bridge.mjs", bin_dir / "bridge.mjs")
    shutil.copyfile(HERE / "observe.py", bin_dir / "sitecustomize.py")
    hooks = root / "work/remote.git/hooks"
    if hooks.is_dir() and hooks.resolve() == hooks:
        hook = hooks / "post-receive"
        with hook.open("x", encoding="utf-8") as file:
            file.write("#!/bin/sh\nexec /usr/bin/python3 -I /opt/bin/sitecustomize.py\n")
        hook.chmod(0o755)
    observe_output = "BENCH_CLI_OUTPUT=1 " if cli_output else ""
    scripts = {"ado-api": f'#!/bin/sh\n{observe_output}exec /opt/node/bin/node /opt/bin/bridge.mjs "$@"\n'}
    if arm in PRODUCT_ARMS:
        scripts["dpek"] = f'#!/bin/sh\n{observe_output}exec /opt/node/bin/node --import /opt/bin/bridge.mjs /opt/kit/cli/dist/cli.js "$@"\n'
    for name, script in scripts.items():
        path = bin_dir / name
        path.write_text(script)
        path.chmod(0o755)
    cfg = root / "home/.config/opencode"
    cfg.mkdir(parents=True, exist_ok=True)
    config_path = cfg / "opencode.json"
    if arm in ("P", "A") and install_product:
        version = client_version(root)
        result = local(root, ["/opt/node/bin/node", "/opt/kit/cli/dist/cli.js",
                              "skills", "install", "--client", "opencode"],
                       kit, timeout=60, client=True, api=False, version=version)
        if result.returncode:
            raise RuntimeError("Isolated product configuration install failed")
        if not (cfg / "agents/dpek.md").is_file():
            raise RuntimeError("Product agent was not installed into the isolated home")
        config = json.loads(config_path.read_text()) if config_path.is_file() else {}
    else:
        config = {"$schema": "https://opencode.ai/config.json"}
    config["formatter"] = {name: {"disabled": True} for name in ("prettier", "biome", "oxfmt", "uv")}
    permissions = config.setdefault("permission", {})
    permissions.update(webfetch="deny", websearch="deny", task="deny")
    if arm not in ("P", "A"):
        permissions["skill"] = {"*": "deny"}
    config_path.write_text(json.dumps(config, indent=2) + "\n")
    if arm not in ("P", "A") and sorted(p.name for p in cfg.iterdir()) != ["opencode.json"]:
        raise RuntimeError("Unexpected product instructions in plain configuration")
    if arm not in PRODUCT_ARMS:
        if (bin_dir / "dpek").exists():
            raise RuntimeError("Unexpected dpek executable in plain no-CLI arm")
        probe = local(root, ["/bin/sh", "-c", "! command -v dpek && test ! -e /opt/kit/cli"], api=False)
        if probe.returncode:
            raise RuntimeError("A globally installed kit would contaminate the plain no-CLI arm")


def opencode_command(root, arm, kit, model, prompt, tag, session=None, *, readonly_work=False):
    cmd = base(root, kit, network=True, client=True, readonly_work=readonly_work)
    if arm not in ("P", "A"):
        cfg = Path(root) / "home/.config/opencode"
        at = cmd.index("--chdir")
        cmd[at:at] = ["--ro-bind", str(cfg), "/home/bench/.config/opencode"]
    selection = ["--session", session] if session else ["--archived", "--title", "Bench " + tag]
    return cmd + ["/opt/node/bin/opencode", "run", *selection, "--auto", "--format", "json",
                  "--agent", "dpek" if arm in ("P", "A") else "build", "--model", model, prompt, "--standalone"]


def connect_profile(root):
    """Official provider transfer via pipe; the benchmark never reads or logs it."""
    data = root / "home/.local/share/opencode"
    data.mkdir(parents=True, exist_ok=True)
    if any(data.iterdir()):
        raise RuntimeError("Disposable OpenCode provider profile is not empty")
    opencode = executable("opencode")
    inner = base(root, network=True, client=True, api=False) + ["/opt/node/bin/opencode", "auth", "import", "--standalone"]
    with sp.Popen([str(opencode), "auth", "export", "openai", "--standalone"],
                  stdin=sp.DEVNULL, stdout=sp.PIPE, stderr=sp.DEVNULL) as exporter:
        try:
            result = sp.run(inner, stdin=exporter.stdout, stdout=sp.DEVNULL, stderr=sp.DEVNULL, timeout=25)
            exporter.stdout.close()
            ok = exporter.wait(timeout=12) == 0 and result.returncode == 0
        except BaseException:
            if exporter.poll() is None:
                exporter.kill()
            raise
    if not ok:
        raise RuntimeError("Official OpenCode OpenAI integration import failed")
    # Only inspect counts of session/instruction records in the disposable DB.
    db = data / "opencode.db"
    counts = {}
    if db.is_file():
        con = sqlite3.connect("file:" + db.as_posix() + "?mode=ro", uri=True)
        try:
            names = {r[0] for r in con.execute("select name from sqlite_master where type='table'")}
            for name in ("session_v2", "session_message", "session_part", "instruction_state", "instruction_entry", "instruction_blob"):
                if name in names:
                    counts[name] = con.execute("select count(*) from " + name).fetchone()[0]
        finally:
            con.close()
    if any(counts.values()):
        raise RuntimeError("Disposable profile unexpectedly contains previous sessions")
    return counts
