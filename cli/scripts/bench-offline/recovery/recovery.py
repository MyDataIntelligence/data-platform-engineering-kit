"""Repeat offline CLI diagnostics with two local kits, without provider or tenant access."""
from __future__ import annotations

import argparse
from functools import partial
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

CLI = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(CLI / "scripts/bench-agents"))

import repeat
import run
import sandbox
import targets
import help_cases
import local_cases
import pr_cases
import story_cases
import startup
import template_cases

GROUPS = {
    "story": (story_cases.CASES, story_cases.exercise),
    "pr": (pr_cases.CASES, pr_cases.exercise),
    "templates": (template_cases.CASES, partial(template_cases.exercise, structured=True)),
    "templates-original": (template_cases.CASES, partial(template_cases.exercise, structured=False)),
    "local": (tuple(local_cases.CASES), local_cases.exercise),
}


def arguments(argv):
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--group", choices=[*GROUPS, "help", "startup"], required=True)
    parser.add_argument("--case", help="Run one named scenario outside the help inventory")
    parser.add_argument("--repeat", type=int, default=1, help="1 to 15 runs per case or top-level help command")
    parser.add_argument("--kit", type=Path, default=CLI, help="Built candidate CLI or installed package")
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--baseline", type=Path, help="Unpacked 1.4.0 kit including dependencies")
    source.add_argument("--tarball", type=Path, help="Local 1.4.0 npm archive")
    parser.add_argument("--routes", type=Path, help="For help, JSON from npm run --silent bench -- --routes --json")
    parser.add_argument("--json", action="store_true", help="Include both kit identities and every measured row")
    args = parser.parse_args(argv)
    if not 1 <= args.repeat <= 15:
        parser.error("--repeat must be in the range 1 to 15")
    if (args.group == "help") != bool(args.routes):
        parser.error("--routes is required for help and only valid for help")
    if args.case is not None:
        if args.group == "help":
            parser.error("The help inventory does not select individual cases")
        cases = startup.COMMANDS if args.group == "startup" else GROUPS[args.group][0]
        if args.case not in cases:
            parser.error("Choose an existing scenario in the selected group")
    return args


def schedule(group, cases, count):
    for rep in range(1, count + 1):
        for index, name in enumerate(cases):
            for position, arm in enumerate("AP" if (rep + index) % 2 else "PA", start=1):
                if group == "pr" and name.startswith("E_") and arm == "A":
                    continue  # --evidence-file was first shipped after 1.4.
                yield name, rep, arm, position


def scenarios(group, kits, count, selected):
    cases, exercise = GROUPS[group]
    rows = []
    for name, rep, arm, order in schedule(group, [selected] if selected else cases, count):
        with tempfile.TemporaryDirectory(prefix="dpek-recovery-") as directory:
            result = exercise(Path(directory).resolve(), kits[arm], name)
        if type(result.get("ok")) is not bool:
            raise ValueError("Missing functional result")
        key = {"scenario": name, "order": order} if group == "local" else {"case": name}
        rows.append(dict(result, arm=arm, rep=rep, **key))
    return {"rows": rows}


def compare(args):
    with repeat.baseline(args.baseline, args.tarball) as base:
        kits = {"A": base, "P": sandbox.check_kit(args.kit)}
        identities = {arm: run.kit_info(path) for arm, path in kits.items()}
        if args.group == "help":
            catalog = help_cases.catalog(targets.read_object(args.routes))
            data = help_cases.run(kits, catalog, args.repeat)
        elif args.group == "startup":
            cases = [args.case] if args.case else list(startup.COMMANDS)
            data = startup.run(kits, identities, cases, args.repeat, schedule(args.group, cases, args.repeat))
            data["shared_modules"] = (kits["A"] / "node_modules").samefile(kits["P"] / "node_modules")
        else:
            data = scenarios(args.group, kits, args.repeat, args.case)
        if identities != {arm: run.kit_info(path) for arm, path in kits.items()}:
            raise ValueError("A kit changed during the comparison")
        return {"schema": 1, "group": args.group, "kits": identities, **data}


def display(result):
    print(result["group"], " | A 1.4.0 | P", result["kits"]["P"]["version"])
    if result["group"] == "startup":
        return startup.display(result)
    if result["group"] == "help":
        for arm in ("A", "P"):
            print(arm, json.dumps(result["classification_counts"][arm], sort_keys=True))
        return
    field = "scenario" if result["group"] == "local" else "case"
    for case in dict.fromkeys(r[field] for r in result["rows"]):
        def summary(arm):
            rows = [r for r in result["rows"] if r[field] == case and r["arm"] == arm]
            return f"{sum(r['ok'] for r in rows)}/{len(rows)}" if rows else "n/a"
        print(f"{case:28} | {summary('A'):7} | {summary('P')}")


def main(argv=None):
    args = arguments(argv)
    if not __debug__:
        raise RuntimeError("Do not disable assertions")
    os.umask(0o077)
    try:
        result = compare(args)
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError, AssertionError) as error:
        print(f"Offline comparison interrupted ({type(error).__name__}). Check packages, inputs and isolation.", file=sys.stderr)
        return 2
    if args.json:
        print(json.dumps(result, indent=2, allow_nan=False))
    else:
        display(result)
    if args.group == "help":
        return 0  # Diagnostics only. A matching name does not establish that the advice is correct.
    if args.group == "startup":
        return int(any(not item["ok"] for item in result["summary"]))
    return int(any(not row["ok"] for row in result["rows"] if row["arm"] == "P"))


if __name__ == "__main__":
    raise SystemExit(main())
