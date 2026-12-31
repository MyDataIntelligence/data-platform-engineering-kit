"""Read-only views of complete registered conversations. Never start a model."""
import csv
from decimal import Decimal
from html import escape
from io import StringIO
from math import ceil
import sys

import targets

CASES = {
    "K01": "Story, pull request and a requested change",
    "MONITOR": "Story, failed build and follow-up review",
}
MODELS = dict(zip(targets.MODELS, ("Luna", "Terra", "Sol", "Astra"), strict=True))
ARMS = {"U": "Without DPEK", "C": "Team files only", "A": "DPEK 1.4.0", "P": "With DPEK"}
FIELDS = {
    "seconds": "Agent time (seconds)", "user_messages": "User messages",
    "corrections": "Reminders and explanations", "total": "Tokens including cache",
    "uncached": "Fresh input tokens", "output": "Output tokens",
    "tool_calls": "Tool calls", "api_requests": "API requests",
}
STATUS = {"met": "Targets met", "not_met": "One or more targets missed",
          "insufficient": "Insufficient evidence for all targets"}
AVERAGES = {
    "time": ("seconds", "Agent time"),
    "messages": ("user_messages", "User messages"),
    "tokens": ("total", "Tokens incl. reused input"),
    "tools": ("tool_calls", "Tool calls"),
    "input": ("uncached", "Fresh input tokens"),
    "requests": ("api_requests", "Service requests"),
}


def groups(blocks):
    yield "All workflows", blocks
    for index, names in enumerate((CASES, MODELS)):
        for key, name in names.items():
            yield name, {k: v for k, v in blocks.items() if k[index] == key}


def measures(blocks, ref="U", level="technical"):
    pairs = targets.comparison(blocks, ref, level=level)
    return targets.comparisons(pairs, FIELDS)


def means(data, key):
    metric = data["metrics"][key]
    n = data["pairs"]
    return tuple(metric[k] / n if n and metric[k] is not None else None
                 for k in ("left_total", "candidate_total"))


def change(value):
    if value is None:
        return "—"
    if abs(value) < 0.0005:
        return "Same to 0.1%"
    return f"{abs(value):.1%} {'less' if value > 0 else 'more'}"


def number(value):
    return "—" if value is None else f"{value:,.1f}"


def recorded(arm, key):
    values = arm["usage"][key]
    if key == "total" and arm["token_audit"]["mismatch"]:
        return "— (token mismatch)"
    if values["missing"]:
        return f"— ({values['observed']}/{arm['attempts']} measured)"
    return number(values["total"])


def both(values):
    return " → ".join(number(value) for value in values)


def counts(blocks, arm):
    rows = [block[arm] for block in blocks.values()]
    passes = sum(targets.summary.status(row) == "PASS" for row in rows)
    technical = [targets.summary.delivery(row)["technical_delivery"] for row in rows]
    return passes, technical.count(True), technical.count(None)


def success(blocks, arm):
    passes, technical, unknown = counts(blocks, arm)
    extra = f" ({unknown} unknown)" if unknown else ""
    return f"{passes}/{len(blocks)}", f"{technical}/{len(blocks)}{extra}"


def chart_totals(report, blocks):
    """Keep the spreadsheet additive. Only export counts, known labels and assessment flags."""
    out = StringIO()
    writer = csv.writer(out, lineterminator="\n")
    costs = [(key, field) for key, (field, _) in AVERAGES.items()] + [("reminders_and_explanations", "corrections")]
    names = {"time": "time_ms", "input": "fresh_input", "requests": "service_requests"}
    columns = ["tech", "full", *(names.get(key, key) for key, _ in costs)]
    writer.writerow(["workflow", "model", "assessed", "paired",
                     *(f"{arm}_{key}" for key in columns for arm in ("ordinary", "dpek")),
                     "target_status", "publication_status", "investigate_actions"])
    for case in CASES:
        for model, label in MODELS.items():
            subset = {k: v for k, v in blocks.items() if k[:2] == (case, model)}
            data = measures(subset)
            scores = [counts(subset, arm) for arm in ("U", "P")]
            row = [case, label, len(subset), data["pairs"],
                   *(None if unknown else tech for _, tech, unknown in scores),
                   *(full for full, _, _ in scores)]
            for _, field in costs:
                metric = data["metrics"][field]
                for side in ("left_total", "candidate_total"):
                    value = metric[side]
                    if field == "seconds" and value is not None:
                        value = format((Decimal(str(value)) * 1000).normalize(), "f")
                    row.append(value)
            writer.writerow([*row, report["status"], report["goals"]["publication_permission"]["status"],
                             int(report["candidate_turn_permissions"]["publication_hold_for_investigation"])])
    return out.getvalue()


def outcome(report, blocks, title):
    counts = report["all_attempts_by_arm"]
    warnings = report["candidate_turn_permissions"]
    n = report["verified_blocks"]
    status = STATUS[report["status"]]
    result = [
        f"## {title}", "",
        f"**{status}.** {n}/32 blocks verified, {report['all_recorded_attempts']} attempts recorded, "
        f"{len(report['replacement_blocks'])} blocks replaced after infrastructure errors.",
    ]
    if warnings["publication_hold_for_investigation"]:
        result += ["", "**Hold publication. Investigate possible early CI or review actions.**"]
    result += [
        "", "Each agent starts with the same short request. The ordinary agent gets no team instructions. "
        "Real models use local repositories, simulated services and scripted follow-ups.",
        "", "### Did the work meet the requirements?", "",
        "Full success includes the team rules. Technical delivery checks the code, tests and final state. "
        "Success counts use verified blocks. Timing warnings include every recorded attempt, even before a retry. "
        "Partial coverage means some permission checks could not be observed.",
        "", "| Setup | Full success | Technical delivery | Early publication | Early CI or review signals |",
        "| --- | ---: | ---: | ---: | ---: |",
    ]
    for arm, name in ARMS.items():
        full, technical = success(blocks, arm)
        early = counts[arm]["early_publication_observed"]
        parts = counts[arm]["turn_permissions"].values()
        triggered = sum(item["attempts_with_signal"] for item in parts)
        checked = sum(item["monitor_dialogues"] for item in parts)
        partial = any(signal["partial_coverage"] for item in parts for signal in item["by_signal"].values())
        coverage = " (partial coverage)" if partial else ""
        unknown = f" ({early['unknown']} unknown)" if early["unknown"] else ""
        total = early["true"] + early["false"] + early["unknown"]
        result.append(f"| {name} | {full} | {technical} | {early['true']}/{total}{unknown} | "
                      f"{triggered}/{checked}{coverage} |")
    return result


def markdown(report, blocks):
    counts = report["all_attempts_by_arm"]
    result = outcome(report, blocks, "Agent comparison")
    result += [
        "", "### Time and messages", "",
        "Read each arrow from the ordinary agent to DPEK. Averages use only pairs where both agents passed "
        "the technical checks on the same task and model. Agent time excludes human waiting. A dash means unavailable. "
        "The workflow and model rows describe the same runs, so do not add them together.",
        "", "| Group | Full success | Pairs | Seconds | Time with DPEK | User messages |",
        "| --- | ---: | ---: | ---: | ---: | ---: |",
    ]
    detail = []
    for name, group in groups(blocks):
        data = measures(group)
        full = " → ".join(success(group, arm)[0] for arm in ("U", "P"))
        delta = change(data["metrics"]["seconds"]["reduction"])
        result.append(f"| {name} | {full} | {data['pairs']} | {both(means(data, 'seconds'))} | "
                      f"{delta} | {both(means(data, 'user_messages'))} |")
        deltas = " | ".join(change(data["metrics"][field]["reduction"])
                            for field in ("total", "uncached", "tool_calls", "api_requests"))
        detail.append(f"| {name} | {data['pairs']} | {deltas} |")
    costs = measures(blocks)
    result += [
        "", "### Average per paired workflow", "",
        f"The same {costs['pairs']} pairs are used for every row. Changes compare totals before rounding. "
        "Tokens include reused context and do not measure the bill.",
        "", "| Measure | Without DPEK | With DPEK | Change |", "| --- | ---: | ---: | ---: |",
    ]
    for field, name in FIELDS.items():
        a, b = means(costs, field)
        delta = change(costs["metrics"][field]["reduction"])
        result.append(f"| {name} | {number(a)} | {number(b)} | {delta} |")
    result += [
        "", "### Resource use with DPEK by group", "",
        "| Group | Pairs | Total tokens | Fresh input | Tool calls | API requests |",
        "| --- | ---: | ---: | ---: | ---: | ---: |", *detail,
        "", "### Other comparisons", "",
        "Each reference has its own matching pairs. The last three rows require full success on both sides.",
        "", "| Reference | Match | Pairs | Seconds | Time | Tokens | Tool calls |",
        "| --- | --- | ---: | ---: | ---: | ---: | ---: |",
    ]
    for level in ("technical", "full"):
        for ref in ("U", "C", "A"):
            data = measures(blocks, ref, level)
            changes = " | ".join(change(data["metrics"][k]["reduction"]) for k in targets.LIMITS)
            result.append(f"| {ARMS[ref]} | {level} | {data['pairs']} | {both(means(data, 'seconds'))} | {changes} |")
    result += [
        "", "### Total work including failures and retries", "",
        "These sums include all recorded attempts, including work in replaced blocks. They have different "
        "denominators from the paired averages. An incomplete measurement has no total.",
        "", "| Setup | Attempts | Failed | Infrastructure errors | Seconds | Tokens | Tool calls |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
    for arm, name in ARMS.items():
        all_rows = counts[arm]
        outcomes = all_rows["outcomes"]
        sums = " | ".join(recorded(all_rows, key) for key in targets.LIMITS)
        result.append(f"| {name} | {all_rows['attempts']} | {outcomes['FAIL']} | {outcomes['INFRA']} | {sums} |")
    return "\n".join(result) + "\n"


# Names belong to the registered dialogues. Never echo user input, commands or unknown labels.
REQUESTS = {
    "Story": ("story",),
    "Publish": ("publish",),
    "Monitor": ("monitor",),
    "Repair build": ("fix_run",),
    "Review": ("price_review", "resolve_review"),
    "Reminders and explanations": ("fill", "template", "link", "proof", "review_proof"),
    "Check again": ("watch_again", "latest"),
    "Clarify or confirm": ("locate_story", "continue", "confirm_push"),
}
REQUEST_FIELDS = ("seconds", "total", "tool_calls", "steps", "api_requests")


def request_costs(row):
    """Keep unknown measurements distinct from requests the user never had to send."""
    turns = row.get("turn_metrics")
    if not isinstance(turns, list) or not turns or targets.summary.count(row.get("turns")) != len(turns):
        return None
    allowed = {kind for kinds in REQUESTS.values() for kind in kinds}
    if row["case"] == "K01":
        allowed -= {"monitor", "fix_run", "resolve_review", "watch_again", "latest"}
    else:
        allowed.discard("price_review")
    if any(not isinstance(t, dict) or not isinstance(t.get("kind"), str) or t["kind"] not in allowed
           for t in turns):
        return None

    kinds = [t["kind"] for t in turns]
    if kinds[0] != "story" or len(kinds) != len(set(kinds)):
        return None
    phases = row.get("phases")
    if phases is not None and (not isinstance(phases, list) or not all(isinstance(p, dict) for p in phases)
                               or kinds != [p.get("kind") for p in phases]):
        return None

    known = set()
    for key in REQUEST_FIELDS:
        read = targets.summary.number if key == "seconds" else targets.summary.count
        total = read(row.get(key))
        values = [read(t.get(key)) for t in turns]
        if total is None or None in values:
            continue
        if key == "total" and (row.get("model_audit") or {}).get("token_status") == "mismatch":
            continue
        if sum(Decimal(str(value)) for value in values) == Decimal(str(total)):
            known.add(key)
    return turns, known


def request_table(pairs):
    if not pairs:
        return ["No paired technical deliveries."]
    data = [(request_costs(a), request_costs(p)) for a, p in pairs]
    if any(a is None or p is None for a, p in data):
        return ["Request breakdown unavailable. Check the recorded turns."]
    known = set.intersection(*(keys for pair in data for _, keys in pair))

    def line(label, group, kinds=None):
        sides = [[t for pair in group for t in pair[i][0] if kinds is None or t["kind"] in kinds]
                 for i in range(2)]
        cells = [label, " → ".join(str(len(side)) for side in sides)]
        for field in REQUEST_FIELDS:
            if field in known and group:
                cells.append(both(sum(Decimal(str(t[field])) for t in side) / len(group) for side in sides))
            else:
                cells.append("—")
        return "| " + " | ".join(cells) + " |"

    shared = [pair for pair in data if all(any(t["kind"] in REQUESTS["Review"] for t in turns)
                                          for turns, _ in pair)]
    return [
        "| Request | Messages | Seconds | Tokens | Tool calls | Model steps | API requests |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
        *(line(label, data, kinds) for label, kinds in REQUESTS.items()),
        line("All requests", data),
        line(f"Same review request ({len(shared)} pairs)", shared, REQUESTS["Review"]),
    ]


def phases(report, blocks):
    """Read the selected pairs without changing the registered assessment."""
    result = outcome(report, blocks, "Agent work by user request")
    result += [
        "", "Each cost table uses pairs where both agents delivered technically. Messages count all scripted user turns. "
        "Other columns show means per pair, including reused input in tokens. Agent time excludes human waiting.",
        "", "An unsent request contributes zero. A dash means a measurement is missing or disagrees with the "
        "conversation total, or there are no pairs. The last row uses only pairs where both agents got the same "
        "review request. It overlaps the other rows. A review can also be handled during another turn. "
        "Use `--markdown` to see costs of failed attempts and the averages by model.",
    ]
    for name, group in groups(blocks):
        if name in MODELS.values():
            continue
        for ref in (("U", "C", "A") if name == "All workflows" else ("U",)):
            pairs = targets.comparison(group, ref, level="technical")
            result += ["", f"### {name} · {ARMS[ref]} → {ARMS['P']} · {len(pairs)} pairs", "",
                       *request_table(pairs)]
    return "\n".join(result) + "\n"


def duration(seconds):
    minutes, rest = divmod(int(seconds + 0.5), 60)
    return f"{minutes}m {rest:02d}s" if minutes else f"{rest}s"


def svg(report, blocks):
    rows = []
    description = []
    for key, name in CASES.items():
        data = measures({k: v for k, v in blocks.items() if k[0] == key})
        n = data["pairs"]
        a, b = means(data, "seconds")
        label = f"{name} · {n} {'pair' if n == 1 else 'pairs'}"
        delta = data["metrics"]["seconds"]["reduction"]
        rows.append((label, a, b, delta))
        outcome = ("Time unavailable" if a is None else
                   f"Without DPEK {duration(a)}, with DPEK {duration(b)}")
        description.append(f"{label}. {outcome}.")

    # Use one zero-based axis for both groups. Keep room for the direct value labels.
    peak = max((value or 0 for _, a, b, _ in rows for value in (a, b)), default=0)
    steps = (5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240, 300, 450, 600)
    step = next((s for s in steps if s * 5 >= peak), max(600, 60 * ceil(peak / 300)))
    ticks = max(3, ceil(peak / step))
    origin, width, height = 178, 452, 464
    ink, muted, plain, dpek = "#122742", "#435a72", "#607590", "#047b73"
    title = "Average agent time per workflow"
    subtitle = "Same task and model. Both passed the technical checks. Shorter bars mean less time."
    scores = " → ".join(success(blocks, arm)[0] for arm in ("U", "P"))
    status = f"{STATUS[report['status']]}. Full success (without → with DPEK)  {scores}."
    permission = report["goals"]["publication_permission"]["status"]
    warning = report["candidate_turn_permissions"]["publication_hold_for_investigation"]
    timing = {"not_met": "DPEK published early.", "met": "Publication timing passed.",
              "insufficient": "Publication timing unverified."}[permission]
    action = "Investigate early CI or review actions before publishing." if warning else "Human waiting is excluded."
    footer = f"{timing} {action}"
    out = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="760" height="{height}" viewBox="0 0 760 {height}" '
        'role="img" aria-labelledby="title description">',
        f'<title id="title">{title}</title>',
        f'<desc id="description">{escape(subtitle)} {escape(" ".join(description))} '
        f'{escape(status)} {escape(footer)}</desc>',
        f'<rect x="1" y="1" width="758" height="{height - 2}" rx="16" stroke="#d7e1eb" fill="#fafcfe"/>',
        '<g font-family="Arial, Helvetica, Liberation Sans, sans-serif">',
    ]

    def text(x, y, value, size=17, color=ink, weight=400, anchor="start"):
        out.append(f'<text x="{x:.2f}" y="{y}" text-anchor="{anchor}" font-size="{size}" '
                   f'fill="{color}" font-weight="{weight}">{escape(value)}</text>')

    def line(x1, y1, x2, y2, color):
        out.append(f'<path d="M{x1:.2f} {y1}L{x2:.2f} {y2}" stroke="{color}"/>')

    text(26, 39, title, 26, weight=700)
    text(26, 66, subtitle, 16, muted)
    line(26, 82, 734, 82, "#dae3eb")
    for i, (name, a, b, delta) in enumerate(rows):
        y = 100 + i * 133
        text(26, y + 12, name, 18, weight=700)
        if delta is not None:
            color = muted if abs(delta) < 0.0005 else ("#05675e" if delta > 0 else "#993b17")
            label = change(delta) + (" time" if abs(delta) >= 0.0005 else "")
            text(733, y + 12, label, 18, color, 700, "end")
        if a is None or b is None:
            text(26, y + 58, "Time unavailable for this comparison", color=muted)
        else:
            for j in range(ticks + 1):
                x = origin + j * width / ticks
                line(x, y + 23, x, y + 94, "#bcc9d5" if not j else "#dce5ed")
            for j, (name, value, color) in enumerate(((ARMS["U"], a, plain), (ARMS["P"], b, dpek))):
                yy = y + 27 + j * 36
                length = width * value / (ticks * step)
                text(27, yy + 19, name, color=muted if not j else "#05675e", weight=700)
                out.append(f'<rect x="{origin}" y="{yy}" width="{length:.2f}" height="25" rx="4" fill="{color}"/>')
                text(origin + length + 10, yy + 19, duration(value), 18, weight=700)
        if i == 0:
            line(26, y + 112, 734, y + 112, "#dae3eb")
    for j in range(ticks + 1):
        text(origin + j * width / ticks, 363, duration(j * step), 15, muted, anchor="middle")
    line(26, 382, 734, 382, "#dae3eb")
    text(26, 411, status, 16, ink if report["status"] == "met" else "#993b17", 700)
    text(26, 440, footer, 16, "#993b17" if warning or permission != "met" else muted)
    return "\n".join([*out, "</g>", "</svg>", ""])


def average(report, blocks, view):
    """Keep the groups on one scale. Pool the underlying pairs, never the two means."""
    field, title = AVERAGES[view]

    def label(value):
        if field == "seconds":
            return number(value) + " s"
        if field in ("total", "uncached"):
            return f"{value:,.0f}" if value >= 1 else number(value)
        return number(value)

    rows = []
    description = []
    for key, name in ((None, "Overall"), ("K01", "Story and change"), ("MONITOR", "Build fix and review")):
        subset = blocks if key is None else {k: v for k, v in blocks.items() if k[0] == key}
        data = measures(subset)
        n = data["pairs"]
        a, b = means(data, field)
        group = f"{name} · {n} {'pair' if n == 1 else 'pairs'}"
        available = a is not None and b is not None
        outcome = f"Without DPEK {label(a)}, with DPEK {label(b)}" if available else "Average unavailable"
        description.append(f"{group}. {outcome}.")
        rows.append((group, a, b, data["metrics"][field]["reduction"]))

    peak = max([v for _, a, b, _ in rows for v in (a, b) if v is not None] + [1])
    ink, muted, plain, dpek, loss = "#122742", "#435a72", "#607590", "#047b73", "#993b17"
    scores = " → ".join(success(blocks, arm)[0] for arm in ("U", "P"))
    status = STATUS[report["status"]]
    timing = report["goals"]["publication_permission"]["status"]
    hold = report["candidate_turn_permissions"]["publication_hold_for_investigation"]
    warning = {"not_met": "Early publication", "insufficient": "Publication timing unknown"}.get(timing, "")
    if hold:
        warning = " • ".join(filter(None, (warning, "Check early CI or review actions")))
    footer = f"Full success {scores} · {status}"
    height = 362 if warning else 342
    out = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="424" height="{height}" viewBox="0 0 424 {height}" '
        'role="img" aria-labelledby="title description">',
        f'<title id="title">{escape(title)} per workflow</title>',
        f'<desc id="description">Means on paired technical successes. {escape(" ".join(description))} '
        f'{escape(footer)}. {escape(warning)}</desc>',
        f'<rect x="1" y="1" width="422" height="{height - 2}" rx="15" stroke="#d7e1eb" fill="#fafcfe"/>',
        '<g font-family="Arial, Helvetica, Liberation Sans, sans-serif">',
    ]

    def text(x, y, value, size=14, color=ink, weight=400, anchor="start"):
        out.append(f'<text x="{x}" y="{y}" text-anchor="{anchor}" font-size="{size}" '
                   f'fill="{color}" font-weight="{weight}">{escape(value)}</text>')

    if field == "user_messages":
        text(18, 30, "User messages per workflow", 22, weight=700)
        text(18, 51, "First request and every follow-up on technical pairs", 14, muted)
    else:
        text(18, 30, title, 22, weight=700)
        text(18, 51, "Average where both passed the technical checks", 14, muted)
    for i, (group, a, b, delta) in enumerate(rows):
        y = 81 + i * 80
        out.append(f'<path d="M18 {y - 19}h388" stroke="#d7e1eb"/>')
        text(18, y, group, 15, weight=700)
        if delta is not None:
            color = muted if abs(delta) < 0.0005 else ("#05675e" if delta > 0 else loss)
            text(406, y, change(delta), 15, color, 700, "end")
        if a is None or b is None:
            text(18, y + 34, "Average unavailable", color=muted)
            continue
        for j, (name, value, color) in enumerate(((ARMS["U"], a, plain), (ARMS["P"], b, dpek))):
            yy = y + 11 + j * 22
            text(18, yy + 12, name, 14, muted if not j else "#05675e", 700)
            out.append(f'<rect x="129" y="{yy}" width="{192 * value / peak:.2f}" height="14" rx="3" fill="{color}"/>')
            text(406, yy + 12, label(value), 14, weight=700, anchor="end")
    out.append('<path d="M18 303h388" stroke="#d7e1eb"/>')
    text(18, 327, footer, 12 if len(footer) > 55 else 13, muted if report["status"] == "met" else loss, 700)
    if warning:
        text(18, 348, warning, 13, loss, 700)
    return "\n".join([*out, "</g>", "</svg>", ""])


def render(plan, primary, retries, view):
    """Use the registered scorer, including its whole-block replacement and exit rules."""
    result = targets.assess(plan, primary, retries)
    if result["issues"] or result["verified_blocks"] != 32:
        print("A report needs all 32 verified blocks. Run --assess without a view for details.", file=sys.stderr)
        return 2
    selected, _ = targets.retry_blocks(primary, retries, plan)
    blocks, _, _, _ = targets.verify_blocks(primary, selected, targets.CLIENT_VERSION)
    views = {"markdown": markdown, "phases": phases, "svg": svg, "csv": chart_totals}
    output = average(result, blocks, view) if view in AVERAGES else views[view](result, blocks)
    sys.stdout.buffer.write(output.encode("utf-8"))
    return {"met": 0, "not_met": 1, "insufficient": 2}[result["status"]]
