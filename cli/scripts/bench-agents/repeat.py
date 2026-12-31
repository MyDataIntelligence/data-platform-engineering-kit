"""Plan, run and assess the registered DPEK 1.5 agent comparison."""
from __future__ import annotations

import argparse
from contextlib import contextmanager
import hashlib
from io import BytesIO
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess as sp
import sys
import tarfile
import tempfile

import present
import run
import sandbox
import targets

HERE = Path(__file__).resolve().parent
CLI = HERE.parents[1]
PACKAGE = "data-platform-engineering-kit"
BASE_VERSION = "1.4.0"
BASE_DIGEST = "e2e971a9375ec5658cf1b3c14cbd309b51ce425eb3d0bd7fc9f570255e14bc96"
BASE_LOCK_GRAPH = "b4c812c4e2cb4c7b96faed7224a46a89654a026fd735542a9d64841a8f5ff3a1"
BASE_KIT = {
    "version": BASE_VERSION,
    "cli_sha256": "1819fc8ea7cfb610b5d8f216e0f14a80e6fa8cea417c7d856698088ad53d5fd8",
    "run_sha256": "da86d9c143671515180c2f04edbea6c09eaa656fe5b7476b0e63214c1686d03a",
    "dist_sha256": "bc1ec74c8c01f295cfd4380b036a5260d461726fe42569976a033f8dc571d8c6",
    "pack_sha256": "af72e038d8916689e4050ece6b434d0189a670d630ac6ed9b75928754bda6b88",
}
MAX_ARCHIVE = 16 * 1024 * 1024
MAX_UNPACKED = 64 * 1024 * 1024


class RepeatError(ValueError):
    """Fixed operator-facing messages. Paths and credentials stay out of reports."""


def flags(round_number, block=None):
    start = 151 + 4 * (round_number - 1)
    cases, models, reps = targets.CASES, targets.MODELS, range(start, start + 4)
    if block:
        case, model, rep = block
        cases, models, reps = [case], [model], [rep]
    return ["--dialogue", "--cases", ",".join(cases), "--arms", ",".join(targets.ARMS),
            "--models", ",".join(models), "--reps", *map(str, reps),
            "--seed", str(150126 + round_number), "--workers", "4", "--timeout", "375", "--cli-output"]


def python_args(file, args):
    return [sys.executable, "-B", str(HERE / file), *map(str, args)]


def runner_env():
    return {**os.environ, "BENCH_EXAMPLE_OBSERVE": "1"}


def plan(round_number, block=None):
    return render_plan(flags(round_number, block))


def render_plan(options):
    result = sp.run(python_args("run.py", ["--plan", "--baseline", ".", *options]),
                    env=runner_env(), capture_output=True, check=True, timeout=30)
    return result.stdout


def unpack(archive, destination):
    """Unpack only local regular payload files into a new directory."""
    seen = set()
    total = 0
    destination.mkdir(mode=0o700)
    try:
        with tarfile.open(fileobj=BytesIO(archive), mode="r:gz") as payload:
            for member in payload:
                parts = member.name.rstrip("/").split("/")
                if (len(seen) >= 1024 or parts[0] != "package"
                        or any(not part or part in (".", "..") or "\\" in part or ":" in part for part in parts)
                        or not (member.isdir() or member.isfile()) or member.size < 0
                        or member.isfile() and len(parts) == 1 or tuple(parts) in seen):
                    raise RepeatError("The baseline archive contains an unsafe or duplicate member.")
                seen.add(tuple(parts))
                target = destination.joinpath(*parts[1:])
                if member.isdir():
                    target.mkdir(parents=True, exist_ok=True)
                    continue
                total += member.size
                if total > MAX_UNPACKED:
                    raise RepeatError("The baseline archive exceeds the extraction limit.")
                target.parent.mkdir(parents=True, exist_ok=True)
                with payload.extractfile(member) as content, target.open("xb") as file:
                    shutil.copyfileobj(content, file)
                target.chmod(0o700 if member.mode & 0o111 else 0o600)
    except (OSError, tarfile.TarError, EOFError):
        raise RepeatError("The baseline archive cannot be safely extracted.") from None


def verified_archive(file):
    if not file.is_file():
        raise RepeatError("Supply the local 1.4.0 npm tarball or omit --tarball to download it.")
    with file.open("rb") as stream:
        contents = stream.read(MAX_ARCHIVE + 1)
    if len(contents) > MAX_ARCHIVE or hashlib.sha256(contents).hexdigest() != BASE_DIGEST:
        raise RepeatError("The baseline archive does not match the pinned 1.4.0 SHA-256.")
    return contents


def npm_pack(directory):
    home = directory / "npm-home"
    home.mkdir(mode=0o700)
    # npm rejects two configuration levels pointing to one file, even /dev/null.
    env = {"PATH": os.environ.get("PATH", os.defpath), "HOME": str(home), "CI": "1",
           "NPM_CONFIG_USERCONFIG": str(home / "user.npmrc"), "NPM_CONFIG_GLOBALCONFIG": str(home / "global.npmrc"),
           "NPM_CONFIG_UPDATE_NOTIFIER": "false"}
    result = sp.run(["npm", "pack", f"{PACKAGE}@{BASE_VERSION}", "--ignore-scripts",
                     "--registry=https://registry.npmjs.org/", "--no-audit", "--no-fund", "--fetch-retries=0",
                     "--pack-destination", str(directory)], cwd=home, env=env, capture_output=True, timeout=90)
    if result.returncode:
        raise RepeatError("npm could not fetch the pinned baseline. Supply an existing archive with --tarball.")
    return directory / f"{PACKAGE}-{BASE_VERSION}.tgz"


def baseline_modules():
    lock = targets.read_object(CLI / "package-lock.json")
    packages = lock.get("packages")
    modules = CLI / "node_modules"
    if (not isinstance(packages, dict) or not modules.is_dir()
            or hashlib.sha256(json.dumps({k: v for k, v in packages.items() if k},
                                          sort_keys=True, separators=(",", ":")).encode()).hexdigest() != BASE_LOCK_GRAPH):
        raise RepeatError("Install dependencies from the 1.4 lock, or supply a self-contained verified --baseline kit.")
    return modules


@contextmanager
def baseline(custom, tarball):
    if custom:
        local = sandbox.check_kit(custom)
        if run.kit_info(local) != BASE_KIT:
            raise RepeatError("--baseline must contain the pinned 1.4.0 CLI and agent pack.")
        yield local
        return
    modules = baseline_modules()
    with tempfile.TemporaryDirectory(prefix="dpek-bench-baseline-") as work:
        root = Path(work)
        contents = verified_archive(tarball or npm_pack(root))
        kit = root / "kit"
        unpack(contents, kit)
        (kit / "node_modules").symlink_to(modules.resolve(strict=True), target_is_directory=True)
        if run.kit_info(sandbox.check_kit(kit)) != BASE_KIT:
            raise RepeatError("The extracted baseline does not match the pinned CLI and agent pack.")
        yield kit


def fresh_output(path):
    if path.exists() or path.is_symlink():
        raise RepeatError("Choose a fresh output directory.")
    if archive_root(path).exists():
        raise RepeatError("Choose a fresh output name without a previous retry archive.")
    return path.resolve()


def saved_directory(path):
    directory = Path(path)
    if directory.is_symlink():
        raise RepeatError("The saved benchmark directory must not be a symbolic link.")
    return directory.resolve(strict=True)


def original(directory, requested_round=None):
    if (directory / "design.json").is_symlink():
        raise RepeatError("The saved benchmark design must be a regular file.")
    design = targets.read_object(directory / "design.json")
    if not isinstance(design.get("kits"), dict) or design["kits"].get("A") != BASE_KIT:
        raise RepeatError("The saved comparison does not match the pinned 1.4.0 CLI and agent pack.")
    seed = design.get("seed")
    if type(seed) is not int or seed < 150127:
        raise RepeatError("The result directory does not contain a registered main benchmark.")
    round_number = seed - 150126
    if requested_round is not None and requested_round != round_number:
        raise RepeatError("--round does not match the saved main benchmark.")
    expected = plan(round_number)
    registered = json.loads(expected)
    targets.primary_plan(registered)
    return round_number, expected, targets.read_batch(registered, directory, targets.CLIENT_VERSION)


def archive_root(directory):
    root = directory.with_name(directory.name + ".retries")
    if root.is_symlink() or root.exists() and not root.is_dir():
        raise RepeatError("The retry archive must be a regular directory.")
    return root


def block_name(block):
    return targets.result_name((*block, "P")).removesuffix("-P")


def read_retries(directory, round_number, primary):
    root = archive_root(directory)
    existing = {}
    for block in {key[:3] for key in primary.keys}:
        attempt = root / block_name(block)
        if attempt.is_symlink() or attempt.exists() and not attempt.is_dir():
            raise RepeatError("An existing retry entry is not a regular directory.")
        if attempt.is_dir():
            results = attempt / "results"
            if results.is_symlink() or (results / "design.json").is_symlink():
                raise RepeatError("Retry results must be in regular files and directories.")
            registration = plan(round_number, block)
            existing[block] = (attempt, registration,
                               targets.read_batch(json.loads(registration), results, targets.CLIENT_VERSION)
                               if (results / "design.json").is_file() else None)
    return existing


def saw_quota(batch, directory):
    try:
        marker = (directory / "quota.stop").lstat()
    except FileNotFoundError:
        return batch is not None and any(run.quota_observed(row) for rows in batch.records.values() for row in rows)
    if not stat.S_ISREG(marker.st_mode) or marker.st_size:
        raise RepeatError("Unverified quota stop marker. Do not retry.")
    return True


def saved_quota(directory, primary, retries):
    return saw_quota(primary, directory) or any(
        saw_quota(batch, attempt / "results") for attempt, _, batch in retries.values())


def eligible(block, primary):
    for arm in targets.ARMS:
        one = primary.unique((*block, arm))
        if one and one.get("status") == "INFRA" and isinstance(one.get("infra"), str) and one["infra"].strip():
            return True
    return False


def assess_saved(directory, requested_round=None, json_output=False, view=None, *, worker_failed=False):
    number, registration, primary = original(directory, requested_round)
    retries = read_retries(directory, number, primary)
    quota = saved_quota(directory, primary, retries)
    if quota:
        print("Collection hit quota. Do not retry.", file=sys.stderr)
    if view:
        if any(batch is None for _, _, batch in retries.values()):
            raise RepeatError("A reserved retry has no saved design. Use --assess for the collection details.")
        additions = [(json.loads(plan), batch) for _, plan, batch in retries.values()]
        return present.render(json.loads(registration), primary, additions, view)
    with tempfile.TemporaryDirectory(prefix="dpek-repeat-plans-") as work:
        path = Path(work) / "primary.json"
        path.write_bytes(registration)
        args = ["--plan", path, directory]
        if json_output:
            args.append("--json")
        for i, (block, (attempt, reg, batch)) in enumerate(sorted(retries.items())):
            if batch is None:
                print(f"Retry {block_name(block)} was reserved but has no saved design.", file=sys.stderr)
                continue
            saved = Path(work) / f"retry-{i}.json"
            saved.write_bytes(reg)
            args.extend(["--retry", saved, attempt / "results"])
        if not worker_failed and not quota and not primary.issues:
            for block in sorted({k[:3] for k in primary.keys} - retries.keys()):
                if eligible(block, primary):
                    print(f"Infrastructure block {block_name(block)}: --run --retry <main-dir> {' '.join(map(str, block))}",
                          file=sys.stderr)
        return sp.run(python_args("targets.py", args), check=False).returncode


def slot_mode(path):
    try:
        return path.lstat().st_mode
    except FileNotFoundError:
        return None


def collection_status(directory, requested_round=None):
    """Describe the saved primary slots in registered order without authorizing any work."""
    number, registration, primary = original(directory, requested_round)
    registered = json.loads(registration)
    slots = []
    counts = dict.fromkeys(("pass", "fail", "infra", "started_without_result", "no_slot_directory", "unverified"), 0)
    design_verified = not any(name.startswith(("registered_design", "run_client", "run_kits"))
                              for name in primary.issues)
    for job in registered["jobs"]:
        key = (job["case"], job["model"], job["rep"], job["arm"])
        tag = targets.result_name(key)
        folder = directory / tag
        mode = slot_mode(folder)
        rows = primary.records.get(key, [])
        state = "unverified"
        if design_verified and mode is None and not rows:
            state = "no_slot_directory"
        elif design_verified and mode is not None and stat.S_ISDIR(mode):
            result_file = folder / "result.json"
            result = slot_mode(result_file)
            if result is None and not rows:
                state = "started_without_result"
            elif result is not None and stat.S_ISREG(result) and len(rows) == 1:
                try:
                    row = targets.read_object(result_file) if result_file.resolve() == result_file else {}
                except ValueError:
                    row = {}
                if row != rows[0]:
                    row = {}
                kit = primary.design["kits"].get(job["arm"])
                outcome = row.get("status")
                if row.get("tag") == tag and outcome == "INFRA":
                    if (row.get("client_version") == targets.CLIENT_VERSION and "kit" in row
                            and row["kit"] == kit and isinstance(row.get("infra"), str) and row["infra"].strip()):
                        state = "infra"
                elif row.get("tag") == tag and outcome in ("PASS", "FAIL"):
                    if not targets.selected_issues(row, kit, targets.CLIENT_VERSION):
                        state = outcome.lower()
        counts[state] += 1
        slots.append({**job, "slot": tag, "state": state})
    report = {
        "round": number,
        "planned": len(slots),
        "snapshot_only": True,
        "design_verified": design_verified,
        "quota_observed": saw_quota(primary, directory),
        "counts": counts,
        "validation_issues": dict(sorted(primary.issues.items())),
        "primary_slots": slots,
    }
    print(json.dumps(report, indent=2))
    complete = counts["pass"] + counts["fail"] == len(slots) and not primary.issues
    return 0 if complete else 2


def launch_round(number, candidate, older, output, block=None):
    return sp.run(python_args("run.py", ["--run", *flags(number, block), "--kit", candidate,
                                        "--baseline", older, "--output", output]), env=runner_env()).returncode


def check_client(expected):
    if sys.platform != "linux":
        raise RepeatError("Running the benchmark requires Linux.")
    for executable in ("bwrap", "node", "opencode", "git", "python3"):
        sandbox.executable(executable)
    with sandbox.private_root() as root:
        if sandbox.client_version(Path(root)) != expected:
            raise RepeatError("The installed OpenCode version does not match the registered benchmark.")


def check_local(args):
    """Local only. Probing a client cannot establish provider access or remaining quota."""
    candidate = sandbox.check_kit(args.kit)
    check_client(targets.CLIENT_VERSION)
    if args.baseline or args.tarball:
        with baseline(args.baseline, args.tarball):
            print("Local 1.4.0 baseline verified.")
    else:
        sandbox.executable("npm")
        baseline_modules()
        print("Lock graph verified. The pinned 1.4.0 archive will be fetched only with --run.")
    print(f"Candidate {run.kit_info(candidate)['version']}, OpenCode {targets.CLIENT_VERSION}, local runtime ready.")
    print("Provider authentication, model availability and quota were not checked.")
    return 0


def launch(args):
    if not args.retry:
        output = fresh_output(args.output)
        candidate = sandbox.check_kit(args.kit)
        check_client(targets.CLIENT_VERSION)
        with baseline(args.baseline, args.tarball) as older:
            code = launch_round(args.round or 1, candidate, older, output)
        if not (output / "design.json").is_file():
            return code or 2
        return assess_saved(output, args.round, worker_failed=code == 1)

    dirname, case, model, rep = args.retry
    directory = saved_directory(dirname)
    number, _, primary = original(directory, args.round)
    block = (case, model, int(rep)) if rep.isascii() and rep.isdecimal() and len(rep) <= 8 else None
    if block is None or any((*block, arm) not in primary.keys for arm in targets.ARMS):
        raise RepeatError("Use a case, exact model with effort, and repetition from the registered main design.")
    retries = read_retries(directory, number, primary)
    if block in retries:
        raise RepeatError("This block already has a reserved retry.")
    if saved_quota(directory, primary, retries):
        raise RepeatError("A saved attempt hit quota. No retry was started.")
    if primary.issues or not eligible(block, primary):
        raise RepeatError("Retry requires a verified original block with an observed infrastructure failure.")
    candidate = sandbox.check_kit(args.kit)
    check_client(primary.design["client_version"])
    with baseline(args.baseline, args.tarball) as older:
        if primary.design["kits"] != {"A": run.kit_info(older), "P": run.kit_info(candidate)}:
            raise RepeatError("Retry must use the exact two kits recorded by the original run.")
        root = archive_root(directory)
        root.mkdir(mode=0o700, exist_ok=True)
        attempt = root / block_name(block)
        try:
            attempt.mkdir(mode=0o700)
        except FileExistsError:
            raise RepeatError("This block already has a reserved retry.") from None
        code = launch_round(number, candidate, older, attempt / "results", block)
    return assess_saved(directory, number, worker_failed=code == 1)


def component_trial(args):
    """Keep the two small controls out of the four-arm release assessment."""
    import components
    options = components.flags(args.component)
    if args.assess or args.retry:
        directory = saved_directory(args.assess or args.retry[0])
        root = archive_root(directory)
        primary = components.collection(directory, json.loads(render_plan(options)), BASE_KIT)
        retries = components.replacements(root, primary, lambda block: json.loads(
            render_plan(components.flags(args.component, block))), BASE_KIT)
        if args.assess:
            data = components.report(args.component, primary, retries, BASE_KIT)
            data.update(components.included_files(primary.design["component_manifest"]))
            if args.json:
                print(json.dumps(data, indent=2))
            else:
                label = "1.4.0 to new CLI" if args.component == "cli" else "new CLI to new CLI with updated agent and skills"
                print(f"{label}, {data['verified_pairs']} of 8 verified pairs")
                if "run_state" in data:
                    print("The candidate CLI includes both OpenCode run-state plugins. See --json for digests.")
                if "story_pr" in data:
                    print("The candidate CLI includes both story-pr templates. See --json for digests.")
                if "opencode_plugins" in data:
                    print(f"The candidate CLI includes {len(data['opencode_plugins'])} OpenCode plugin files."
                          " See --json for digests.")
                for arm, totals in data["arms"].items():
                    print(f"{arm}: {totals['full']} passed and {totals['technical']} delivered in verified pairs. "
                          f"Across {totals['attempts']} attempts, {totals['failures_in_all_attempts']} conversations "
                          f"failed a check and {totals['infra']} hit an infrastructure error.")
                print(f"{len(retries)} replacement pairs. Use --json for exclusions and permission checks.")
                for level, group in data["comparisons"].items():
                    print(f"{level}, {group['pairs']} pairs. Reduction from A to P")
                    for field, counts in group["metrics"].items():
                        change = counts["reduction"]
                        print(f"  {field} {change:.1%}" if change is not None else f"  {field} unknown")
            return 2 if data["excluded"] or any(a["quota_errors"] for a in data["arms"].values()) else 0
    if not (args.check or args.run):
        sys.stdout.buffer.write(render_plan(options))
        return 0
    if args.check and not (args.baseline or args.tarball):
        raise RepeatError("The offline component check needs a local 1.4.0 --tarball or --baseline.")
    if args.retry:
        _, case, model, rep = args.retry
        if rep != str(components.SETTINGS[args.component][1]):
            raise RepeatError("Choose the repetition of this component comparison.")
        block = case, model, int(rep)
        if (not eligible(block, primary) or saw_quota(primary, directory) or any(
                saw_quota(b, root / block_name(k) / "results") for k, b in retries.items())):
            raise RepeatError("A component retry requires an infrastructure failure and no quota error.")
        attempt = root / block_name(block)
        if block in retries or attempt.exists() or attempt.is_symlink():
            raise RepeatError("A retry was already reserved for that pair.")
        options = components.flags(args.component, block)
        output = attempt / "results"
    elif args.run:
        output = fresh_output(args.output)
    current = sandbox.check_kit(args.kit)
    check_client(targets.CLIENT_VERSION)
    with baseline(args.baseline, args.tarball) as previous:
        with components.pair(args.component, previous, current, include_run_state=args.include_run_state,
                             include_story_pr=args.include_story_pr,
                             include_opencode_plugins=args.include_opencode_plugins) as (left, right, manifest):
            kits = {"A": run.kit_info(left), "P": run.kit_info(right)}
            components.verify_manifest(args.component, manifest, kits, BASE_KIT)
            if args.check:
                summary = {"component": args.component, "kits": kits, **components.included_files(manifest)}
                print(json.dumps(summary, indent=2))
                return 0
            if args.retry:
                if primary.design["kits"] != kits or primary.design["component_manifest"] != manifest:
                    raise RepeatError("The component builds changed since collection.")
                root.mkdir(mode=0o700, exist_ok=True)
                attempt.mkdir(mode=0o700)
            result = sp.run(python_args("run.py", ["--run", *options, "--kit", right,
                                                  "--baseline", left, "--output", output]), env=runner_env())
            if not output.is_dir() or output.is_symlink() or not (output / "design.json").is_file():
                return result.returncode or 2
            components.save_manifest(output, manifest)
            return result.returncode


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true", help="Check the installed runtime and local packages offline")
    mode.add_argument("--run", action="store_true", help="Explicitly opt in to provider usage")
    mode.add_argument("--assess", type=Path, metavar="MAIN_DIR", help="Score local saved results, including reserved retries")
    mode.add_argument("--status", type=Path, metavar="MAIN_DIR", help="List registered primary slots and saved collection state as JSON")
    output = parser.add_mutually_exclusive_group()
    output.add_argument("--json", action="store_true", help="Print the saved assessment as JSON")
    output.add_argument("--markdown", dest="view", action="store_const", const="markdown",
                        help="Print comparison tables for a completed assessment")
    output.add_argument("--phases", dest="view", action="store_const", const="phases",
                        help="Show costs by user request and compare matching review questions")
    output.add_argument("--csv", dest="view", action="store_const", const="csv",
                        help="Export scores and matched chart totals by workflow and model")
    output.add_argument("--svg", dest="view", action="store_const", const="svg",
                        help="Print a bar chart for a completed assessment")
    output.add_argument("--average", dest="view", choices=present.AVERAGES,
                        help="Print a compact SVG with the two workflow means and the pooled mean")
    parser.add_argument("--round", type=int, help="Registered round; defaults to 1 in plan/run mode")
    parser.add_argument("--component", choices=("cli", "agent"),
                        help="Separate two-arm comparison changing only the CLI or the agent and skills")
    parser.add_argument("--include-run-state", action="store_true",
                        help="Include both OpenCode run-state plugins with the CLI in a component check or run")
    parser.add_argument("--include-story-pr", action="store_true",
                        help="Include both story-pr templates with the CLI in a component check or run")
    parser.add_argument("--include-opencode-plugins", action="store_true",
                        help="Include the supported OpenCode plugin files with the CLI in a component check or run")
    parser.add_argument("--output", type=Path, help="Fresh main result directory")
    parser.add_argument("--retry", nargs=4, metavar=("MAIN_DIR", "CASE", "MODEL", "REP"),
                        help="With --run, retry one original infrastructure block")
    parser.add_argument("--kit", type=Path, help="Built candidate CLI directory")
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--baseline", type=Path, help="Locally unpacked pinned baseline kit")
    source.add_argument("--tarball", type=Path, help="Use an existing pinned 1.4.0 npm tarball")
    args = parser.parse_args(argv)
    for name in ("include_run_state", "include_story_pr", "include_opencode_plugins"):
        if getattr(args, name) and not (args.component and (args.run or args.check)):
            parser.error(f"--{name.replace('_', '-')} is only for --component with --check or --run")
    if args.component and (args.round is not None or args.status or args.view):
        parser.error("--component is separate from main rounds, collection status and release charts")
    if args.json and not args.assess:
        parser.error("--json requires --assess")
    if args.view and not args.assess:
        parser.error("--markdown, --phases, --csv, --svg and --average require --assess")
    if args.round is not None and args.round < 1:
        parser.error("--round must be positive")
    if args.run:
        if bool(args.output) == bool(args.retry):
            parser.error("--run requires either --output or --retry")
    elif args.output or args.retry:
        parser.error("Output and retry options require --run")
    elif not args.check and any(value is not None for value in (args.kit, args.baseline, args.tarball)):
        parser.error("Kit options require --check or --run")
    if args.check and args.round:
        parser.error("--check tests the local environment independently of the round")
    args.kit = args.kit or CLI
    return args


def main():
    args = parse_args()
    try:
        if args.component:
            import components
            try:
                return component_trial(args)
            except components.ComponentError as error:
                raise RepeatError(str(error)) from None
        if args.assess:
            return assess_saved(saved_directory(args.assess), args.round, args.json, args.view)
        if args.status:
            return collection_status(saved_directory(args.status), args.round)
        if args.check:
            return check_local(args)
        if args.run:
            return launch(args)
        sys.stdout.buffer.write(plan(args.round or 1))
        return 0
    except RepeatError as error:
        print(str(error), file=sys.stderr)
    except (OSError, ValueError, RuntimeError, sp.SubprocessError):
        print("The benchmark could not continue. Check the local kit, design and runtime prerequisites.", file=sys.stderr)
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
