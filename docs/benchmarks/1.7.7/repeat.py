"""Plan or repeat the 22 offline comparisons from a built cli/ checkout."""
import argparse
import hashlib
import json
from pathlib import Path
import shlex
import subprocess
import sys


def commands(kit, previous, legacy, out, previous_key="r176"):
    bench = ["node", "scripts/bench-offline/run.mjs"]
    for name, ref in [(previous_key, previous), ("a", legacy)]:
        yield "matrix-" + name, [*bench, "--matrix", "--baseline", ref, "--repeat", "3", "--json"]
    for name, ref in [(previous_key, previous), ("a", legacy)]:
        for ms in ("0", "25"):
            yield f"fabric-{name}-{ms}", ["node", "scripts/bench-offline/fabric-run.mjs",
                                         "--kit", kit, "--baseline", ref, "--repeat", "7", "--delay", ms]
    for group in ("chain", "replies", "review-read"):
        extra = [] if group == "chain" else ["--delay", "25"]
        for name, tested in [(previous_key, previous), ("combined", kit)]:
            yield f"{name}-{group}", [*bench, "--" + group, "--kit", tested, "--repeat", "5", "--json", *extra]

    def recovery(group, tested):
        count = {"local": "9", "startup": "8"}.get(group, "5")
        return [*bench, "--recovery", "--group", group, "--baseline", legacy, "--kit", tested, "--repeat", count, "--json"]

    for group in ("story", "pr"):
        yield previous_key + "-" + group, recovery(group, previous)
    for group in ("story", "pr", "templates-original", "templates", "local", "startup"):
        yield group, recovery(group, kit)
    yield "routes", [*bench, "--routes", "--json"]
    yield "help", [*recovery("help", kit), "--routes", out / "routes.json"]


def identity(path):
    if not (path / "node_modules").is_dir() or not (path / "pack").is_dir():
        raise SystemExit(f"Use an installed kit with pack/ and node_modules/ in {path}")
    return {
        "version": json.loads((path / "package.json").read_text())["version"],
        **{f: hashlib.sha256((path / "dist" / f).read_bytes()).hexdigest() for f in ("cli.js", "run.js")},
    }


def main(reference="1.7.6", candidate=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("previous", type=Path, help=f"installed {reference} package directory")
    parser.add_argument("legacy", type=Path, help="installed 1.4.0 package directory")
    parser.add_argument("output", type=Path, help="new directory outside the source checkout")
    parser.add_argument("--run", action="store_true", help="execute the plan with local fixtures")
    opt = parser.parse_args()
    kit = Path.cwd()
    if not (kit / "scripts/bench-offline/run.mjs").is_file():
        parser.error("Run from the built cli/ directory.")
    out = opt.output.resolve()
    roots = [kit, opt.previous.resolve(), opt.legacy.resolve()]
    if out.exists() or any(out.is_relative_to(r) for r in [kit.parent, *roots]):
        parser.error("Choose a new results directory outside all packages and the source tree.")
    kits = [identity(p) for p in roots]
    if candidate is not None and kits[0]["version"] != candidate:
        parser.error(f"Expected candidate version {candidate}.")
    if [v["version"] for v in kits[1:]] != [reference, "1.4.0"]:
        parser.error(f"Expected reference versions {reference} and 1.4.0, in that order.")
    plan = [(key, list(map(str, cmd))) for key, cmd in commands(*roots, out, "r" + reference.replace(".", ""))]
    if not opt.run:
        print(json.dumps(kits, indent=2))
        for key, cmd in plan:
            print(key, shlex.join(cmd))
        return 0
    out.mkdir(mode=0o700)
    (out / "kits.json").write_text(json.dumps(kits, indent=2) + "\n")
    status = 0
    for key, cmd in plan:
        print("Running", key, flush=True)
        dest = out / (key + ".json")
        with dest.open("xb") as stdout, (out / (key + ".err")).open("xb") as stderr:
            rc = subprocess.run(cmd, stdout=stdout, stderr=stderr).returncode
        if rc not in (0, 1) or not dest.stat().st_size:
            raise SystemExit(f"Incomplete run for {key}, see {out}")
        json.loads(dest.read_bytes())
        with (out / "status.tsv").open("a") as stream:
            print(key, rc, sep="\t", file=stream)
        status = max(status, rc)
    if kits != [identity(p) for p in roots]:
        raise SystemExit("Package changed during the comparison.")
    if status:
        print("One or more checks failed. See status.tsv and the individual JSON files.")
    return status


if __name__ == "__main__":
    sys.exit(main())
