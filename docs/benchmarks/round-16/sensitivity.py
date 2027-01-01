"""Additional comparisons. The prespecified judgement always uses all verified groups."""
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import verify as v


def key(row):
    return row["workflow"], row["model"], int(row["rep"])


def samples():
    all_groups = v.load()
    hints = v.read("suspends.csv")
    attempts = v.read("attempts.csv")
    assert len(attempts) == len(hints)
    def slot(r):
        return r["source"], key(r), r["arm"]
    assert {slot(r) for r in attempts} == {slot(r) for r in hints}
    assert all(r["suspends"].isascii() and r["suspends"].isdigit() for r in hints)
    touched = {slot(r) for r in hints if int(r["suspends"])}
    directly = {key(r) for r in attempts if r["counted"] == "1" and slot(r) in touched}
    adjacent = {k for _, k, _ in touched}
    retried = {key(r) for r in attempts if r["source"] == "retry"}
    yield "All verified groups", all_groups
    for title, excluded in [
        ("Exclude selected groups spanning a suspend", directly),
        ("Exclude groups where any attempt spanned a suspend", adjacent),
        ("Exclude those groups and all retries", adjacent | retried),
    ]:
        yield title, {k: b for k, b in all_groups.items() if k not in excluded}


def render():
    lines = ["| Groups kept | Groups | DPEK passes | Technical pairs | Time | Tokens | Tool calls | Service requests |",
             "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"]
    for title, data in samples():
        pairs = v.pairs(data.values())
        passed = sum(b["P"]["status"] == "PASS" for b in data.values())
        cells = [title, len(data), passed, len(pairs)]
        for field in ("seconds", "total", "tool_calls", "api_requests"):
            a, b = v.totals(pairs, field)
            cells.append(f"{(b / a - 1) * 100:+.1f}%" if a else "—")
        lines.append("| " + " | ".join(map(str, cells)) + " |")
    return "\n".join(lines)


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Run Python without -O.")
    output = render()
    if sys.argv[1:] == ["--check"]:
        assert (v.ROOT / "sensitivity.md").read_text(encoding="utf-8").count(output) == 1
        print("Verified sensitivity analysis.")
    elif not sys.argv[1:]:
        print(output)
    else:
        raise SystemExit("Expected no arguments or --check.")
