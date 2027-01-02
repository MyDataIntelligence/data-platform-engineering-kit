"""Count work and elapsed time on the same successful scenarios."""
import csv
from decimal import Decimal
import json
from pathlib import Path
import runpy
import sys

HERE = Path(__file__).resolve().parent
SCENARIOS = runpy.run_path(str(HERE / "scenarios.py"))
HEADER = "reference group case repeat side passed ms commands api writes git bytes".split()
GROUPS = ("fabric-0", "fabric-25", "story", "pr", "templates-original", "templates", "local")
CURRENT, LEGACY = SCENARIOS["CURRENT"], SCENARIOS["LEGACY"]


def read_results(path, current=CURRENT, previous_key="r176"):
    for ref, key in [(current, previous_key), (LEGACY, "a")]:
        for group in GROUPS:
            if group.startswith("fabric-"):
                name = "fabric-" + key + "-" + group.removeprefix("fabric-")
            elif ref == LEGACY:
                name = group
            else:
                continue
            doc = json.loads((path / (name + ".json")).read_text())
            assert doc["schema"] == 1
            if group.startswith("fabric-"):
                assert doc["delayMs"] == int(group.split("-")[1])
            else:
                assert doc["group"] == group
            for r in doc["rows"]:
                assert type(r["ok"]) is bool and type(r["rep"]) is int
                if group == "local":
                    keys = ("cli_ms", "cli_starts", None, None, None, "stdout_bytes")
                elif group.startswith("fabric-"):
                    keys = ("ms", "cli", "api", "writes", "git", "stdoutBytes")
                else:
                    keys = ("ms", "cli", "api", "writes", None, None)
                yield [ref, group, r.get("case", r.get("scenario")), r["rep"], r["arm"],
                       int(r["ok"]), *(r[k] if k else "" for k in keys)]


def check(rows, current=CURRENT):
    expected = {(ref, group, name, rep, arm)
                for (ref, group, name), counts in SCENARIOS["cases"](current)
                if group in GROUPS and (ref == LEGACY or group.startswith("fabric-"))
                for arm, n in zip("AP", counts) for rep in range(1, n + 1)}
    by_key = {}
    for ref, group, case, rep, role, passed, ms, *counts in rows:
        key = ref, group, case, int(rep), role
        assert key in expected and key not in by_key, key
        time = Decimal(str(ms))
        assert time.is_finite() and time >= 0 and str(passed) in ("0", "1")
        mask = "11111" if group.startswith("fabric-") else "10001" if group == "local" else "11100"
        assert "".join("0" if c == "" else "1" for c in counts) == mask
        assert all(str(c).isdigit() for c in counts if c != "")
        by_key[key] = (int(passed), time, *(int(c) if c != "" else None for c in counts))
    assert by_key.keys() == expected
    return by_key


def table(by_key, current=CURRENT):
    yield "| Reference | Check | Pairs | Mean time (ms) | Change | CLI calls | API calls | Writes | Git calls | Output bytes |"
    yield "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"
    for ref in (current, LEGACY):
        for group in GROUPS:
            pairs = [(r, by_key[(*key[:4], "P")]) for key, r in by_key.items()
                     if key[:2] == (ref, group) and key[4] == "A"]
            if not pairs:
                continue
            ok = [(a, b) for a, b in pairs if a[0] and b[0]]
            n = len(ok)
            start = f"| {ref} | {SCENARIOS['LABELS'][group]} | {n}/{len(pairs)} |"
            if not n:
                yield start + " — |" * 7
                continue
            a, b = [sum(r[1] for r in arm) for arm in zip(*ok)]
            time = f"{a / n:.1f} → {b / n:.1f}"
            delta = f"{100 * (b / a - 1):+.1f}%" if a else "—"
            counts = [" → ".join(str(sum(r[i] for r in arm)) for arm in zip(*ok))
                      if ok[0][0][i] is not None else "—" for i in range(2, 7)]
            yield start + " " + " | ".join([time, delta, *counts]) + " |"


if __name__ == "__main__":
    if not __debug__ or len(sys.argv) > 2:
        raise SystemExit("Use python3 -IB costs.py [results-directory]")
    if len(sys.argv) == 2:
        data = check(read_results(Path(sys.argv[1])))
    else:
        with (HERE / "costs.csv").open(newline="", encoding="utf-8") as f:
            reader = csv.reader(f)
            assert next(reader) == HEADER
            data = check(reader)
    print("\n".join(table(data)))
