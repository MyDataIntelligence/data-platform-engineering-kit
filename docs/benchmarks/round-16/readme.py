"""Verify the stored observations, summary rows and chart alternatives in both READMEs."""
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
import verify as v

SETUPS = ("Ordinary agent", "Team files only", "DPEK 1.4.0", "**DPEK 1.7.7**")
LABELS = ("Agent time in seconds", "User messages", "Tokens including reused input",
          "Tool calls", "Fresh input tokens", "Service requests")
COSTS = ("seconds", "user_messages", "total", "tool_calls", "api_requests")


def change(pairs, field):
    left, right = v.totals(pairs, field)
    if not left or right is None:
        return "—"
    return f"{right / left - 1:+.1%}".replace("-", "−")


def charts(groups):
    for (name, field), title in zip(v.CHARTS.items(), LABELS, strict=True):
        alt = [f"{title}, ordinary agent to DPEK 1.7.7."]
        digits = int(field not in ("total", "uncached"))
        for label, sample in zip(("Overall", "Story and PR", "Build fix and review"), list(groups.values())[:3], strict=True):
            pairs = v.pairs(sample)
            numbers = (f"{x / len(pairs):,.{digits}f}" for x in v.totals(pairs, field))
            alt.append(f"{label} ({len(pairs)} pairs) {' → '.join(numbers)}.")
        yield name + ".svg", " ".join(alt)


def row(text, *values):
    expected = "| " + " | ".join(map(str, values)) + " |"
    assert text.splitlines().count(expected) == 1, "Missing or repeated summary row: " + expected


def check(blocks):
    groups = dict(v.groups(blocks))
    overall = groups[v.GROUPS[0]]
    pairs = v.pairs(overall)
    n = len(pairs)
    a, b = v.totals(pairs, "seconds")
    notes, _ = v.totals(pairs, "reminders")
    explanations, _ = v.totals(pairs, "explanations")
    assert v.totals(pairs, "corrections") == (notes + explanations, 0)
    report = (ROOT / "README.md").read_text(encoding="utf-8")
    main = (ROOT.parents[2] / "README.md").read_text(encoding="utf-8")
    for fragment in (
        f"saved {(a - b) / n:.0f} seconds per workflow",
        f"In {n} matched comparisons",
        f"agent took **{a / n:.0f} seconds**",
        f"DPEK took **{b / n:.0f} seconds**",
        f"{notes} reminders and {explanations} explanations",
        f"token saving of {change(pairs, 'total').lstrip('−')}",
    ):
        assert main.count(fragment) == 1, "Check the README summary: " + fragment
    for text, prefix in ((report, ""), (main, "docs/benchmarks/round-16/")):
        images = re.findall(r'<img src="' + re.escape(prefix) + r'([^/"]+\.svg)" alt="([^"]*)"', text)
        assert images == list(charts(groups)), "Check chart links, order and alternative text"
        for label, arm in zip(SETUPS, v.ARMS, strict=True):
            rows = [block[arm] for block in overall]
            fields = (("technical", "1"), ("status", "PASS"), ("early", "1"))
            row(text, label, *(f"{sum(r[key] == expected for r in rows)}/{len(rows)}" for key, expected in fields))
    for group, sample in groups.items():
        subset = v.pairs(sample)
        row(report, group, len(subset), *(change(subset, key) for key in (*COSTS[:3], "uncached", *COSTS[3:])))
    for arm, label in zip(v.ARMS[:-1], SETUPS[:-1], strict=True):
        for level in ("technical", "full"):
            subset = v.pairs(overall, arm, level)
            row(report, label, level.capitalize(), len(subset), *(change(subset, key) for key in COSTS))


if __name__ == "__main__":
    v.main()
    check(v.load())
    print("Verified the summary rows, selected headline figures and six chart descriptions in both READMEs.")
