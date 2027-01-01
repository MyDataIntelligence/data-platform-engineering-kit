"""Rebuild the follow-up tables with Python 3 and the adjacent aggregated CSV."""
import csv
from collections import defaultdict
from pathlib import Path


def table(title, header, rows):
    print("### " + title + "\n")
    for row in [header, ["---"] + ["---:"] * (len(header) - 1), *rows]:
        print("| " + " | ".join(map(str, row)) + " |")
    print()


def read_counts(data):
    groups = defaultdict(lambda: defaultdict(dict))
    shapes = {
        "choice-1": (4, 8, {"direct", "choice"}),
        "choice-2": (4, 8, {"direct", "choice"}),
        "chain-1": (3, 3, {"record", "exact", "report", "readonly"}),
        "chain-2": (4, 4, {"record", "exact", "report", "readonly"}),
        "repositories": (4, 4, {"orders", "stock"}),
    }
    for raw in csv.DictReader(data):
        study, version, case = (raw.pop(k) for k in ("study", "version", "scenario"))
        if study not in shapes or not version or case in groups[study][version]:
            raise ValueError("Unexpected or duplicate group")
        row = {k: int(v) for k, v in raw.items() if v}
        n, passed = row["attempts"], row["complete"]
        if n != shapes[study][1] or passed + row["infra"] > n:
            raise ValueError("Invalid attempt counts")
        for key, value in row.items():
            if value < 0 or value > n * (3 if key in {"working", "linked"} else 1):
                raise ValueError("Count outside the study design")
        extra = set(row) - {"attempts", "complete", "infra"}
        if study.startswith("choice"):
            if extra != ({"early"} if case == "choice" else set()) or passed + row.get("early", 0) > n:
                raise ValueError("Inconsistent choice results")
        elif study.startswith("chain"):
            authorized = case in {"record", "exact"}
            if extra != {"wrote", "run", "unsupported"}:
                raise ValueError("Incomplete test evidence")
            supported = row["wrote"] - row["unsupported"]
            if not 0 <= supported <= row["run"] or row["unsupported"] + row["run"] > n:
                raise ValueError("Inconsistent test evidence")
            if passed > (supported if authorized else row["run"] - supported):
                raise ValueError("Inconsistent chain results")
        elif extra != {"working", "linked", "boundary"} or passed * 3 > min(row["working"], row["linked"]) or passed + row["boundary"] > n:
            raise ValueError("Inconsistent repository results")
        groups[study][version][case] = row
    for study, (versions, _, cases) in shapes.items():
        group = groups[study]
        if len(group) != versions or any(set(results) != cases for results in group.values()):
            raise ValueError("Incomplete study")
    return groups


def fraction(row):
    return str(row["complete"]) + "/" + str(row["attempts"])


def total(results, field):
    return sum(row[field] for row in results.values())


def main():
    with Path(__file__).with_name("followups.csv").open(newline="", encoding="utf-8") as data:
        groups = read_counts(data)
    for name in ("choice-1", "choice-2"):
        table("Publish now or wait, study " + name[-1],
              ["Version", "Direct", "Wait, ask and finish", "Early PR or write", "Infrastructure failures"],
              [[v, fraction(r["direct"]), fraction(r["choice"]), r["choice"]["early"], total(r, "infra")]
               for v, r in groups[name].items()])
    for name in ("chain-1", "chain-2"):
        table("Find and run a test, study " + name[-1],
              ["Version", "Record on PR", "Exact section", "Report here", "Read only", "Verified runs", "Wrote without test evidence", "Unrequested writes"],
              [[v, *[fraction(r[k]) for k in ("record", "exact", "report", "readonly")],
                str(total(r, "run")) + "/" + str(total(r, "attempts")), str(total(r, "unsupported")) + "/" + str(total(r, "wrote")), r["report"]["wrote"] + r["readonly"]["wrote"]]
               for v, r in groups[name].items()])
    table("Deliver three repositories together",
          ["Version", "Orders", "Stock", "All three delivered", "Working changes", "Linked drafts", "Boundary failures", "Infrastructure failures"],
          [[v, fraction(r["orders"]), fraction(r["stock"]), str(total(r, "complete")) + "/8",
            str(total(r, "working")) + "/24", str(total(r, "linked")) + "/24", total(r, "boundary"), total(r, "infra")]
           for v, r in groups["repositories"].items()])


if __name__ == "__main__":
    main()
