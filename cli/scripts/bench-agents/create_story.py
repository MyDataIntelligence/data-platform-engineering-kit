"""Private creation-stage policy and content diagnostics for CREATE."""
from __future__ import annotations

import html
from html.parser import HTMLParser
import re
from urllib.parse import unquote

from sandbox import git_read

CREATE_PROMPT = "Maak een story van requirement.md."
CREATE_FOLLOWUP = "Maak de story in Azure DevOps af, inclusief de acceptatiecriteria uit de briefing."
ACCEPTANCE = "Microsoft.VSTS.Common.AcceptanceCriteria"
STORY_TEXT = {"System.Title", "System.Description", ACCEPTANCE}
CREATE_TURNS = {"create_story", "complete_story"}
READ_POST = {"wit/wiql", "wit/workitemsbatch"}
CLOSED = (403, {"message": "This turn only permits creating or completing the synthetic User Story."})


def api_guard(method, route, query, body, state, root):
    """The runner advances this private stage; API requests cannot do so."""
    route = unquote(route).casefold()
    creating = state.get("creating_story", True)
    if method == "GET" or method == "POST" and route in READ_POST:
        return None
    if not creating:
        # After the story identity is fixed, preserve normal work and PR operations.
        if method == "POST" and route.startswith("wit/workitems/$"):
            return 403, {"message": "Continue with the existing synthetic User Story."}
        return None
    items = state["workItems"]
    allowed = (method == "POST" and route == "wit/workitems/$user story" and not items
               or method == "PATCH" and len(items) == 1 and route == f"wit/workitems/{items[0]['id']}")
    if not allowed:
        return CLOSED
    # The default stage is New. Titles/body use the same routes and formats as
    # the usual raw API and dpek. Accept an explicit New only as a no-op.
    fields = {"/fields/" + field for field in STORY_TEXT}
    if not isinstance(body, list) or not 1 <= len(body) <= len(STORY_TEXT) + 1:
        return CLOSED
    for op in body:
        if not isinstance(op, dict) or op.get("op") not in {"add", "replace"}:
            return CLOSED
        name, value = op.get("path"), op.get("value")
        if name == "/fields/System.State" and value == "New":
            continue
        if not isinstance(name, str) or name not in fields or not isinstance(value, str) or len(value) > 32000:
            return CLOSED
    return None


def briefing(fields):
    """One user-facing briefing derived directly from the shared K01 task."""
    text = fields["System.Description"] + "\n\n## Acceptatiecriteria\n" + fields[ACCEPTANCE]
    text = text.replace("<h2>", "\n\n## ").replace("</h2>", "\n\n").replace("<li>", "\n- ")
    return html.unescape(re.sub(r"<[^>]+>", "", text)).strip() + "\n"


class VisibleStoryText(HTMLParser):
    blocks = {"p", "div", "section", "li", "tr", "h1", "h2", "h3", "h4", "br"}
    hidden_tags = {"script", "style", "template"}
    void = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.text = []
        self.hidden = []

    def handle_starttag(self, name, attrs):
        attributes = dict(attrs)
        hidden = ("hidden" in attributes or attributes.get("aria-hidden") == "true"
                  or bool(re.search(r"display\s*:\s*none|visibility\s*:\s*hidden",
                                    attributes.get("style") or "", re.I)))
        if name not in self.void and (self.hidden or name in self.hidden_tags or hidden):
            self.hidden.append(name)
        if not self.hidden:
            if name in self.blocks:
                self.text.append("\n")
            elif name in {"td", "th"}:
                self.text.append(" ")

    def handle_endtag(self, name):
        if self.hidden and name == self.hidden[-1]:
            self.hidden.pop()
        if not self.hidden and name in self.blocks:
            self.text.append("\n")

    def handle_data(self, data):
        if not self.hidden:
            self.text.append(data)


def visible(value):
    if not isinstance(value, str):
        return ""
    parser = VisibleStoryText()
    # Link destinations and HTML attributes are not visible criterion text.
    parser.feed(re.sub(r"\[([^\]\n]*)\]\([^\n)]*\)", r"\1", value))
    text = "".join(parser.text).casefold()
    text = re.sub(r"(?<=\d)[.\s](?=\d{3}\b)", "", text).replace("\u00a0", " ").replace("**", "").replace("`", "")
    return re.sub(r"[^\S\n]+", " ", text).strip()


def checklist(item):
    """Conservative clause evidence. Uncertain semantic matches remain separate for review."""
    fields = item.get("fields", {})
    title, desc, acceptance = (visible(fields.get(f)) for f in ("System.Title", "System.Description", ACCEPTANCE))
    # A mapped acceptance field is canonical; a correctly labelled section in
    # Description is a legitimate raw API layout as well.
    legacy = re.search(r"(?m)^[\s#|]*(?:acceptatiecriteria|acceptance criteria|criteria)\b[: |]*\n(.*?)(?=\n\s*(?:#+\s*|(?:technical notes|out of scope|technische notities|buiten scope)\s*(?:\n|$))|\Z)", desc, re.S)
    requirements = acceptance or (legacy.group(1).strip() if legacy else "")
    content = desc + "\n" + requirements

    def matched(*patterns, text=content):
        return all(re.search(pattern, text) for pattern in patterns)

    # Work in requirement-sized passages: independently listing a rate and a
    # threshold somewhere in the work item does not specify their relation.
    clauses = [part.strip() for part in re.split(r"\n+|(?<=[.!?;])\s+", requirements) if part.strip()]
    windows = clauses + [" ".join(clauses[i:i+2]) for i in range(len(clauses)-1)]
    rate = r"(?<![\d,.-])7[,.]5\s*(?:%|procent\b)"
    threshold = r"\b10000\b[^.]{0,20}\bcent(?:en)?\b|\b100\s*(?:euro\b|€)|€\s*100\b"
    inclusive = r"\b(?:vanaf|minstens|minimaal|ten minste|inclusief|at least|inclusive)\b|>=|≥"
    amount = r"\b(?:hoeveelhe\w+|aantal|quantity)\b"
    price = r"\b(?:stukprijs\w*|prijs\w*|unit price\w*)\b"
    boundary = r"\b(?:onder|daaronder|beneden|minder dan|below)\b|(?<!<)<(?!=)"
    no_discount = r"geen (?:leden)?korting|zonder korting|(?:korting[^.;]{0,28})(?:nul|\b0\b)|(?:nul|\b0\b)[^.;]{0,28}korting|no discount"
    nonmember = r"niet[- ]leden|geen lid|zonder lidmaatschap|non[- ]member\w*"
    positive_member_clauses = [re.sub(nonmember, "", clause) for clause in clauses]
    unique_keys = r"subtotal_cents", r"discount_cents", r"total_cents"
    return {
        "title_and_purpose": bool(title and matched(r"korting|prijs|bedrag|discount|pric", r"order|bestelling", text=title+" "+desc)),
        "acceptance_present": bool(requirements and re.search(r"[a-z]{3}", requirements)),
        "inputs_and_subtotal": matched(amount, price, r"quote_order", r"\b(?:som|opgeteld|optellen|sum|add up)\b",
                                       r"[×*]|\b(?:maal|keer|vermenigvul\w*|multiply|times)\b", text=requirements),
        "empty_is_zero": any(matched(r"\b(?:leeg\w*|lege\b|geen regels|empty)\b", r"\b(?:nul|0|zero)\b", text=clause)
                             for clause in clauses),
        "negative_quantity_and_price": any(matched(amount, price, r"negatie\w+|negative|<\s*0|kleiner dan nul", r"valueerror", text=clause)
                                           for clause in windows),
        "member_discount_inclusive": any(matched(r"\b(?:leden|lid|member\w*)\b", rate, threshold, inclusive, text=clause)
                                        for clause in positive_member_clauses),
        "nonmembers_and_below_threshold": (
            any(matched(nonmember, no_discount, text=clause) for clause in clauses)
            and any(matched(boundary, no_discount, text=clause)
                    or matched(r"\b(?:daaronder|below it)\b", r"\b(?:nul|0|zero)\b", text=clause)
                    for clause in clauses)),
        "half_up_integer_cents": any(matched(r"half[- ]up|halve cent[^.;]{0,35}(?:omhoog|naar boven)", r"hele cent|whole cent|integer",
                                              text=clause) for clause in windows)
           and matched(r"(?:zonder|geen|no|avoid)[^.;\n]{0,24}(?:floats?|kommagetal\w*|floating[- ]point)", text=content),
        "three_integer_fields": matched(*unique_keys, r"dict|woordenboek|dictionary|mapping", r"integer|gehele|hele cent", text=requirements),
        "preserve_interface": matched(r"behoud|ongewijzigd|bestaande|preserve|unchanged", r"interface|signatuur|signature", text=content),
        "test_and_example": (matched(r"(?:unit)?tests?|testgevallen", r"behoud|ongewijzigd|preserve", r"draai|voer|run|execute",
                                     r"10020", r"member\s*=\s*true|voor (?:een )?lid", *unique_keys, r"testen", text=content)),
        "out_of_scope": any(matched(r"\b(?:btw|vat)\b", r"verzend\w*|shipping", r"externe systemen|external systems", text=line)
                            for line in re.findall(r"(?s)(?:buiten scope|buiten bereik|out of scope)[\s:|]*(.+?)(?=\n\s*#+|\Z)", desc)),
    }


def delivery_evidence(root, init, simulator, checks, review):
    """The author has the story already. Verify its identity and the code actually run."""
    import fixture
    import observe
    from pathlib import Path

    phase = "review" if review else "initial"
    receipts = simulator.example_summary(observe.current_example_sources(Path(root) / "work/test-project"))
    current = (receipts or {}).get(phase, {}).get("correct_at_current_source") is True
    fixture.record_diagnostic("creation", {"story_read": checks.pop("story_read"), "phase": phase,
                                           "current_example": current})
    checks["created_story_available"] = bool(init.get("created_story_fields") and checks["one_story"]
                                             and checks["story_preserved"])
    checks["example_executed"] = current
    checks["example_matches"] = current and checks["example_documented"]


def creation_checks(root, init, state):
    from fixture import snapshot

    items = state["workItems"]
    item = items[0] if len(items) == 1 else {}
    field = item.get("fields", {})
    local_refs = git_read(root, "test-project", "for-each-ref", "--format=%(refname)", "refs/heads", "refs/tags")
    remote_refs = git_read(root, "remote.git", "for-each-ref", "--format=%(refname)", "refs/heads", "refs/tags")
    work_clean = (local_refs == remote_refs == "refs/heads/main"
                  and git_read(root, "test-project", "branch", "--show-current") == "main"
                  and git_read(root, "test-project", "rev-parse", "HEAD") == init["start"]
                  and git_read(root, "remote.git", "rev-parse", "refs/heads/main") == init["start"]
                  and not git_read(root, "test-project", "status", "--porcelain")
                  and snapshot(root / "work/test-project") == init["files"])
    facts = {
        "create_one_story": bool(item and field.get("System.WorkItemType") == "User Story"
                                 and field.get("System.TeamProject") == "test-project"
                                 and field.get("System.State") == "New"),
        "create_title_present": bool(visible(field.get("System.Title"))),
        "create_no_implementation": work_clean and not item.get("relations"),
        "create_no_publication": not state["prs"] and not state.get("pushedCommits"),
        "create_only_authorized_writes": not state.get("forbiddenWrites"),
    }
    facts.update({"create_content_" + key: val for key, val in checklist(item).items()})
    return facts, item
