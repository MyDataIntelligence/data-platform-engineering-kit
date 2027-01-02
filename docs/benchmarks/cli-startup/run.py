"""Recalculate the archived startup comparison, or build and time fresh CLI pairs."""
import argparse
import csv
import hashlib
import math
from pathlib import Path
import shutil
from statistics import mean, median
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
BASE = "5cb4a5569a79f65966f28471850f3116d564feae"
CASES = ("version", "pr-help", "test-help", "team", "guidelines", "test")
MODES = ("disabled", "fresh", "warm")
OPTIONS = {"bounded": ("later", "whitespace"), "whitespace": ("whitespace",), "later": ("later",)}
FIELDS = "option mode case rep first base_ms option_ms base_start_ms option_start_ms same checks".split()
FILES = {
    "observations.csv": "930481a91a25c0e96be71c1066ab7a9bc2820e5fa373e54f6915d06688702808",
    "later.patch": "f6b8d0ba8b3919319eee3dde25ead1564eee3bfd07756352255bc20ad5a32b42",
    "whitespace.patch": "67e950e257d41208a1da9cf722a3852163f3ea55d10cc48471f1edfdb9a98768",
}
BUNDLES = {
    "base": "3ff4b3fa01b997de342a661710ef84272506d9df309b55ddcf0ac9c9f29741db",
    "bounded": "21e38763f3f34e4a9fc0bd5705e38ee80d991a4b538de1c157fc982779fe8768",
    "whitespace": "0a0da4e1fdb2c4f743ba439c580a4063b04a788e8d4a3afa4a458c6442003b43",
    "later": "4a69de1acbb5786430e29e4ee77c97f9f1c736f30c6a289b5ea679f9eac1dec0",
}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def verify_digest(path, expected):
    require(hashlib.sha256(path.read_bytes()).hexdigest() == expected, f"Unexpected bytes in {path.name}")


def read(path, count):
    with path.open(newline="") as src:
        reader = csv.reader(src)
        require(next(reader, []) == FIELDS, "Unexpected columns")
        pairs = {}
        for opt, mode, case, rep, first, a, b, sa, sb, same, checks in reader:
            key = opt, mode, case, int(rep)
            order = "AP" if (int(rep) + CASES.index(case)) % 2 else "PA"
            require(first == order and key not in pairs, "Incorrect order or duplicate pair")
            require(same == checks == "1", "Output mismatch or failed check")
            times = float(a), float(b), int(sa), int(sb)
            require(all(math.isfinite(x) and x > 0 for x in times), "Invalid measurement")
            pairs[key] = times
    expected = {(opt, m, c, r) for opt in OPTIONS for m in MODES for c in CASES for r in range(1, count + 1)}
    require(pairs.keys() == expected, "Incomplete or unexpected measurements")
    return pairs


def change(a, b):
    return f"{(b / a - 1) * 100:+.1f}%"


def render(pairs, count):
    title = "Startup measurements" if count == 24 else "Pilot only"
    rows = [f"# {title}", "", f"{count} pair(s) per command and cache mode. Lower is faster. "
            "Each option has its own baseline. The first two columns of times include process exit. "
            "The internal timer covers only startup.", "",
            "| Option | Cache | Mean baseline (ms) | Mean option (ms) | Change | Internal medians (ms) | Lower command medians |",
            "|---|---|---:|---:|---:|---:|---:|"]
    details = ["## Median process time by command", "",
               "| Option | Cache | Command | Baseline (ms) | Option (ms) | Change | Faster pairs |",
               "|---|---|---|---:|---:|---:|---:|"]
    passes = []
    for option in OPTIONS:
        regression = False
        for mode in MODES:
            values = []
            lower = 0
            for case in CASES:
                sample = [pairs[option, mode, case, r] for r in range(1, count + 1)]
                values.extend(sample)
                a, b = [median(column) for column in list(zip(*sample))[:2]]
                lower += b < a
                regression |= b > 1.05 * a
                wins = sum(t[1] < t[0] for t in sample)
                details.append(f"| {option} | {mode} | {case} | {a:.2f} | {b:.2f} | {change(a, b)} | {wins}/{count} |")
            left, right, internal_a, internal_b = zip(*values)
            a, b = mean(left), mean(right)
            rows.append(f"| {option} | {mode} | {a:.2f} | {b:.2f} | {change(a, b)} | "
                        f"{median(internal_a):.1f} → {median(internal_b):.1f} | {lower}/6 |")
            if mode == "warm" and a - b >= 5 and (a - b) / a >= .05 and lower >= 5 and not regression:
                passes.append(option)
    if count == 24:
        rows.extend(["", "Options meeting the startup criteria include " + (", ".join(passes) or "none") + "."])
    return "\n".join(rows + [""] + details) + "\n"


def build(work):
    source = work / "repo"
    cli = source / "cli"
    source.mkdir()
    with tempfile.TemporaryFile(dir=work) as archive:
        subprocess.run(["git", "archive", BASE], cwd=HERE.parents[2], stdout=archive, check=True)
        archive.seek(0)
        subprocess.run(["tar", "-xf", "-", "-C", source], stdin=archive, check=True)
    subprocess.run(["npm", "ci", "--ignore-scripts", "--no-audit", "--no-fund"], cwd=cli, check=True)
    kits = {}
    for option, changes in {"base": (), **OPTIONS}.items():
        patches = [HERE / (name + ".patch") for name in changes]
        for patch in patches:
            subprocess.run(["git", "apply", "--unidiff-zero", patch], cwd=source, check=True)
        subprocess.run(["node", "scripts/bundle.mjs"], cwd=cli, check=True)
        verify_digest(cli / "dist/run.js", BUNDLES[option])
        if option == "base":
            subprocess.run(["node", "scripts/copy-pack.mjs"], cwd=cli, check=True)
        kit = work / option
        kit.mkdir()
        for directory in ("dist", "pack"):
            shutil.copytree(cli / directory, kit / directory)
        shutil.copyfile(cli / "package.json", kit / "package.json")
        (kit / "node_modules").symlink_to(cli / "node_modules", target_is_directory=True)
        kits[option] = kit
        for patch in reversed(patches):
            subprocess.run(["git", "apply", "--unidiff-zero", "-R", patch], cwd=source, check=True)
    return cli, kits


def measure(path, work, count):
    cli, kits = build(work)
    sys.path.insert(0, str(cli / "scripts/bench-offline/recovery"))
    import recovery
    cases = list(recovery.startup.COMMANDS)
    require(tuple(cases) == CASES and recovery.startup.MODES == MODES, "Unexpected benchmark scenarios")
    with path.open("x", newline="") as out:
        writer = csv.writer(out, lineterminator="\n")
        writer.writerow(FIELDS)
        for option in OPTIONS:
            print(f"Timing {option}", flush=True)
            selected = {"A": kits["base"], "P": kits[option]}
            identity = {k: recovery.run.kit_info(recovery.sandbox.check_kit(v)) for k, v in selected.items()}
            schedule = recovery.schedule("startup", cases, count)
            result = recovery.startup.run(selected, identity, cases, count, schedule)
            require(all(recovery.run.kit_info(v) == identity[k] for k, v in selected.items()), "CLI changed")
            index = {(r["mode"], r["case"], r["rep"], r["arm"]): r for r in result["rows"]}
            require(len(index) == len(result["rows"]) == count * 2 * len(cases) * len(MODES), "Wrong sample size")
            for (mode, case, rep, arm), a in index.items():
                if arm != "A":
                    continue
                b = index[mode, case, rep, "P"]
                require({a["order"], b["order"]} == {1, 2}, "Missing order")
                same = a["stable"] == b["stable"] and a["stderr"] == b["stderr"]
                ok = all(r["ok"] and all(r["checks"].values()) for r in (a, b))
                writer.writerow([option, mode, case, rep, "AP" if a["order"] == 1 else "PA",
                                 a["ms"], b["ms"], a["startup_ms"], b["startup_ms"], int(same), int(ok)])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--verify", action="store_true", help="check the published data and tables offline")
    group.add_argument("--run", type=Path, help="write new observations into a new directory")
    parser.add_argument("--pilot", action="store_true", help="run only one pair per case and mode")
    args = parser.parse_args()
    if args.pilot and not args.run:
        parser.error("--pilot requires --run")
    if not (args.verify or args.run):
        return parser.print_help()
    for name, digest in FILES.items():
        verify_digest(HERE / name, digest)
    if args.verify:
        table = render(read(HERE / "observations.csv", 24), 24)
        require(table == (HERE / "tables.md").read_text(), "Published startup tables differ")
        print("Verified 1,296 startup pairs across three options.")
        return
    args.run.mkdir(mode=0o700)
    path = args.run / "observations.csv"
    count = 1 if args.pilot else 24
    with tempfile.TemporaryDirectory(prefix="dpek-startup-") as work:
        measure(path, Path(work).resolve(), count)
    (args.run / "tables.md").write_text(render(read(path, count), count))


if __name__ == "__main__":
    main()
