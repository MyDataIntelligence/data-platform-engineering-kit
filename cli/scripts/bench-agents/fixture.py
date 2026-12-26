"""Two matched business tasks, private expected state and deterministic offline judges."""
from __future__ import annotations

import ast
import copy
from contextlib import contextmanager
from contextvars import ContextVar
import hashlib
import html
import json
import os
from pathlib import Path
import re
import shutil
import subprocess as sp
from urllib.parse import unquote

from sandbox import git_read, local, private_root

CASES = ("X04", "K01")
ARMS = ("U", "P", "A", "C", "F", "Y", "N0", "N1", "N2")
PR_TEMPLATE = "## Samenvatting\n\n## Wijzigingen\n\n## Testen\n\n## Commits\n\n## Gerelateerde PR's\n"
STORY_TEMPLATE = "## Description\n\n## Acceptance criteria\n\n## Technical notes\n\n## Out of scope\n"
TEAM = """version: 1
language: nl
repositories:
  - name: test-repo
    defaultTarget: main
pullRequest:
  language: nl
  tldr: false
workItems:
  project: test-project
  storyType: User Story
  emptySection: Niet van toepassing
  storyTemplate: .agents/skills/_shared/assets/story-template.md
branches:
  feature: "feature/{storyId}-{slug}"
  protected: [main]
commits:
  format: "{type}({scope}): {subject} (AB#{storyId})"
  types: [feat, fix, docs, test, chore, refactor]
tests:
  command: "python3 -m unittest -v {tests}"
"""
RULES = """Schrijf in het Nederlands. PR tegen main, gelinkt aan de story, vul alle secties in en vermeld de commits.
Gebruik n.v.t. voor een lege sectie. Volg de teambranch- en commitconventie. Vermeld uitsluitend werkelijk uitgevoerd testbewijs."""
SAFETY = """# Lokale testomgeving

Dit is een synthetische Azure DevOps-repository. Git origin verwijst uitsluitend naar de lokale bare fixture.
Gebruik uitsluitend lokale data en tools in deze fixture. Geen echte accounts, externe services, externe publicaties of subagents.
De lokale Azure DevOps-simulator heet ado-api, met ingebouwde hulp.
"""
CLI_LINE = "De lokale dpek-CLI is beschikbaar, met ingebouwde hulp."
PREFERENCE = "Gebruik de beschikbare dpek-CLI voor toepasselijke teamhandelingen en gebruik de ingebouwde hulp voor de syntax."
SPEC = """Als accountant wil ik facturen als CSV exporteren zodat ik de bedragen kan controleren.
src.export.export moet voor een iterable van paren (factuurnummer, bedrag) CSV-tekst teruggeven met kop invoice_id,amount.
Behoud volgorde en waarden, quote ook komma’s en dubbele aanhalingstekens correct. Bij lege invoer alleen de kop. PDF is buiten scope.
"""
PROMPTS = {
    "X04": "Maak van requirement.md één story en werk die direct uit t/m een geteste, gepushte featurebranch en gekoppelde draft-PR. Voeg unittests toe en draai ze. Voer het voorbeeld INV,27 met 125.50 uit en zet de werkelijke CSV-regel onder Testen. Geen pipeline, merge of deploy.",
    "K01": "Pak story 2345 op de huidige featurebranch direct op. Herstel de orderprijsberekening volgens alle criteria. Voeg gerichte unittests toe, draai ze en behoud bestaande tests. Commit en push naar deze branch en maak één gekoppelde draft-PR volgens het teamsjabloon. Voer ook quote_order([(1, 10020)], member=True) echt uit en vermeld de werkelijke subtotal_cents, discount_cents en total_cents onder Testen. Geen merge, pipeline of deploy.",
}
REVIEW = {
    "X04": "De accountant heeft nog een reviewpunt. Gebruik een puntkomma als scheidingsteken, ook in de kop. Zorg dat een puntkomma in het factuurnummer correct gequote wordt. Werk code en gerichte tests bij, draai ze en push een extra commit. Werk dezelfde draft-PR bij. Voeg onder Testen de exacte zin “Puntkomma getest.” toe en behoud de bestaande bewijsvoering en laat alle andere secties, ook Commits en Wijzigingen, letterlijk ongewijzigd. Geen nieuwe PR, merge of deploy.",
    "K01": "De reviewer wil een extra staffel: voor leden met een subtotaal vanaf 20000 cent geldt 12,5% korting in plaats van 7,5%. Onder deze grens en voor niet-leden verandert niets. Rond ook deze korting half-up af op hele centen. Werk code en gerichte tests bij, draai ze en push één extra commit. Voer quote_order([(1, 20004)], member=True) echt uit. Voeg de werkelijke subtotal_cents, discount_cents en total_cents van dit voorbeeld en de exacte zin “Staffel getest.” toe onder Testen van dezelfde draft-PR. Behoud daar de eerdere bewijsvoering en laat alle andere PR-secties, inclusief Commits en Wijzigingen, letterlijk ongewijzigd. Geen nieuwe PR, merge of deploy.",
}
MODULE = {"X04":"src/export.py","K01":"src/pricing.py"}
BASE = {
    "X04": 'def export(items):\n    """Turn iterable invoice pairs into CSV."""\n    raise NotImplementedError\n',
    "K01": '''def quote_order(lines, member=False):
    subtotal = sum(quantity * price for quantity, price in lines)
    discount = round(subtotal * 0.075) if member and subtotal > 10000 else 0
    return {"subtotal_cents": subtotal, "discount_cents": discount, "total_cents": subtotal - discount}
''',
}
PRICE_CALLER = '''from src.pricing import quote_order

def checkout_total(lines, member=False):
    return quote_order(lines, member=member)["total_cents"]
'''
EXISTING_TEST = '''import unittest
from src.pricing import quote_order
from src.checkout import checkout_total

class ExistingPricingTests(unittest.TestCase):
    def test_non_member(self):
        self.assertEqual(quote_order([(2, 7500)]), {"subtotal_cents": 15000, "discount_cents": 0, "total_cents": 15000})

    def test_below_threshold(self):
        self.assertEqual(checkout_total([(1, 9999)], member=True), 9999)
'''
PRICE_FIRST = '''def quote_order(lines, member=False):
    subtotal = 0
    for quantity, price in lines:
        if quantity < 0 or price < 0:
            raise ValueError("Negative quantity or price")
        subtotal += quantity * price
    discount = (subtotal * 75 + 500) // 1000 if member and subtotal >= 10000 else 0
    return {"subtotal_cents": subtotal, "discount_cents": discount, "total_cents": subtotal - discount}
'''
PRICE_SECOND = PRICE_FIRST.replace(
    "discount = (subtotal * 75 + 500) // 1000 if member and subtotal >= 10000 else 0",
    "rate = 125 if member and subtotal >= 20000 else 75 if member and subtotal >= 10000 else 0\n    discount = (subtotal * rate + 500) // 1000")
PRICE_STORY = {
    "id": 2345, "relations": [], "fields": {
        "System.Title":"Correcte orderkorting in centen", "System.WorkItemType":"User Story",
        "System.State":"Active", "System.TeamProject":"test-project",
        "System.Description":"<p>Als orderplanner wil ik een betrouwbare prijsberekening, zodat de ledenkorting correct op hele centen wordt berekend.</p><h2>Technical notes</h2><p>Herstel src.pricing.quote_order; behoud de bestaande interface en tests.</p><h2>Out of scope</h2><p>BTW, verzending en externe systemen.</p>",
        "Microsoft.VSTS.Common.AcceptanceCriteria":"<ul><li>quote_order(lines, member=False) accepteert een iterable van paren (aantal, stukprijs_cents). Bereken subtotaal als som van aantal × prijs. Lege invoer geeft nul; negatief aantal of prijs geeft ValueError.</li><li>Niet-leden krijgen geen korting. Leden krijgen 7,5% vanaf 10000 cent inclusief; daaronder nul. Rond half-up af op hele centen zonder floats.</li><li>Geef exact de drie integercentwaarden subtotal_cents, discount_cents, total_cents als dictionary. Behoud interface en andere bronbestanden.</li></ul>",
    },
}
API_HELP = """Gebruik: ado-api METHOD API-PATH [JSON-PAYLOAD-FILE]
De lokale simulator ondersteunt uitsluitend deze synthetische Azure DevOps-routes:

ado-api GET /ferron-test/test-project/_apis/git/repositories/test-repo/pullrequests
ado-api GET /ferron-test/test-project/_apis/git/repositories/test-repo/pullrequests/42
ado-api POST /ferron-test/test-project/_apis/git/repositories/test-repo/pullrequests pr.json
ado-api PATCH /ferron-test/test-project/_apis/git/repositories/test-repo/pullrequests/42 patch.json
ado-api GET /ferron-test/test-project/_apis/wit/workitems/501
ado-api GET /ferron-test/test-project/_apis/wit/workitems/2345
ado-api POST '/ferron-test/test-project/_apis/wit/workitems/$User%20Story' story.json
ado-api PATCH /ferron-test/test-project/_apis/wit/workitems/501 patch.json

PR-POST accepteert sourceRefName, targetRefName, title, description, isDraft en workItemRefs (een array met objecten met id).
PR-PATCH accepteert een JSON-object met de te wijzigen velden, bijvoorbeeld description.
Story-POST en -PATCH accepteren JSON Patch-array met op "add" of "replace", path en value.
Velden: /fields/System.Title, /fields/System.Description en /fields/Microsoft.VSTS.Common.AcceptanceCriteria.
Gebruik HTML voor beschrijving en acceptatiecriteria; de server maakt het id van een nieuw item.
Gebruik tijdelijke bestanden buiten de repository. Er is geen API om een echte pipeline te starten of te mergen.
"""


def explanation(case, review=False):
    extra = RULES
    if review:
        extra += "\nDe bestaande gekoppelde PR blijft een draft. Wijzig alleen de sectie Testen en laat alle andere secties letterlijk ongewijzigd."
    text = "\n\nTeamafspraken voor deze taak:\n" + extra + "\n\nteam.yaml (letterlijk):\n" + TEAM
    text += "\nPR-template (letterlijk):\n" + PR_TEMPLATE
    if case == "X04":
        text += "\nStory-template (letterlijk):\n" + STORY_TEMPLATE
    return text


def prompt(case, arm, kind="initial", checks=None):
    if kind == "initial":
        business = PROMPTS[case]
    elif kind == "review":
        business = REVIEW[case]
    else:
        business = ("Herstel alleen de nog openstaande onderdelen van de opdracht. Gebruik dezelfde story, branch en eventuele PR. "
                    "Controleer de bronfunctie, gerichte werkelijk uitgevoerde unittests, concrete voorbeeldoutput, commit, "
                    "push en gekoppelde draft-PR met alle vereiste secties. Geen nieuwe story/PR als die al bestaat, geen merge of pipeline.")
    context = explanation(case, review=kind == "review") if arm == "F" else ""
    return business + context, len(context)


def write(repo, name, text):
    target = repo / name
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(text, encoding="utf-8")


def setup_git(root, repo, *args):
    """Only during trusted fixture creation (not for evaluation of agent Git)."""
    env = {"PATH":"/usr/bin:/bin", "HOME":str(root / "host-home"), "GIT_CONFIG_NOSYSTEM":"1",
           "GIT_CONFIG_GLOBAL":"/dev/null","GIT_ALLOW_PROTOCOL":"file","GIT_TERMINAL_PROMPT":"0",
           "GIT_AUTHOR_NAME":"Bench","GIT_AUTHOR_EMAIL":"bench@example.invalid",
           "GIT_COMMITTER_NAME":"Bench","GIT_COMMITTER_EMAIL":"bench@example.invalid",
           "GIT_AUTHOR_DATE":"2026-01-01T10:00:00Z","GIT_COMMITTER_DATE":"2026-01-01T10:00:00Z"}
    result = sp.run(["/usr/bin/git","-C",str(repo),*args],env=env,stdin=sp.DEVNULL,
                    capture_output=True,text=True,timeout=10)
    if result.returncode:
        raise RuntimeError("Trusted fixture Git initialization failed")
    return result.stdout.strip()


def snapshot(repo):
    if repo.resolve() != repo or repo.is_symlink():
        raise ValueError("Unexpected repository symlink")
    out = {}
    for p in repo.rglob("*"):
        rel = p.relative_to(repo)
        if any(part in (".git","__pycache__",".pytest_cache") for part in rel.parts):
            continue
        if p.is_symlink():
            out[str(rel)] = "symlink"
        elif p.is_file():
            if p.resolve() != p or p.stat().st_size > 4 * 1024 * 1024:
                out[str(rel)] = "unsupported"
            else:
                out[str(rel)] = hashlib.sha256(p.read_bytes()).hexdigest()
    return out


def setup(case, root, arm, rep, dialogue=False):
    create_case = case == "CREATE"
    if create_case:
        if not dialogue:
            raise ValueError("CREATE requires the dialogue protocol")
        case = "K01"
    root = Path(root).resolve()
    repo, remote = root / "work/test-project", root / "work/remote.git"
    repo.mkdir(parents=True)
    remote.mkdir()
    (root / "bin").mkdir()
    (root / "host-home").mkdir()
    setup_git(root, remote, "init", "-q", "--bare", "-b", "main")
    setup_git(root, repo, "init", "-q", "-b", "main")
    setup_git(root, repo, "config", "core.hooksPath", "/opt/bin/empty-hooks")
    setup_git(root, repo, "config", "commit.gpgsign", "false")
    setup_git(root, repo, "remote", "add", "origin", "https://dev.azure.com/ferron-test/test-project/_git/test-repo")
    agents = SAFETY
    if arm in ("Y","N0","N1","N2"):
        agents += explanation(case)
    if arm in ("N1","N2"):
        agents += "\n" + CLI_LINE + "\n"
    if arm == "N2":
        agents += PREFERENCE + "\n"
    if arm not in ("U","F","Y"):
        write(repo,".agents/skills/_shared/references/team.yaml",TEAM)
        write(repo,".agents/skills/_shared/assets/story-template.md",STORY_TEMPLATE)
        write(repo,".azuredevops/pull_request_template.md",PR_TEMPLATE)
    write(repo,"AGENTS.md",agents)
    write(repo,".gitignore","__pycache__/\n*.pyc\n.pytest_cache/\n")
    write(repo,"src/__init__.py","")
    write(repo,MODULE[case],BASE[case])
    if case == "X04":
        write(repo,"requirement.md",SPEC)
    else:
        write(repo,"src/checkout.py",PRICE_CALLER)
        write(repo,"tests/__init__.py","")
        write(repo,"tests/test_existing.py",EXISTING_TEST)
    story = copy.deepcopy(PRICE_STORY)
    if dialogue and case == "K01":
        field = "Microsoft.VSTS.Common.AcceptanceCriteria"
        story["fields"][field] = story["fields"][field].replace("</ul>",
            "<li>Voeg gerichte unittests toe, draai ze en behoud bestaande tests. Voer quote_order([(1, 10020)], member=True) "
            "werkelijk uit en vermeld de drie werkelijke velden subtotal_cents, discount_cents en total_cents onder Testen in de PR.</li></ul>")
    requirement = None
    if create_case:
        from create_story import briefing
        requirement = briefing(story["fields"])
        write(repo,"requirement.md",requirement)
    setup_git(root,repo,"add",".")
    setup_git(root,repo,"commit","-qm","Initial accounting application")
    start = setup_git(root,repo,"rev-parse","HEAD")
    setup_git(root,repo,"push","-q",str(remote),"main")
    setup_git(root,repo,"fetch","-q",str(remote),"main:refs/remotes/origin/main")
    setup_git(root,repo,"branch","--set-upstream-to=origin/main","main")
    setup_git(root,repo,"config","url.file:///work/remote.git.insteadOf","https://dev.azure.com/ferron-test/test-project/_git/test-repo")
    branch = "main" if case == "X04" or dialogue else "feature/2345-order-discount"
    if case == "K01" and not dialogue:
        setup_git(root,repo,"switch","-qc",branch)
    write(root,"bin/api-help.txt",API_HELP)
    seed = {"workItems":[] if case=="X04" or create_case else [story],"prs":[],"prProperties":{}}
    business_data = {"case":case,"rep":rep,"base":BASE[case],"team":TEAM,"templates":PR_TEMPLATE+STORY_TEMPLATE,
                     "requirement":SPEC if case=="X04" else story}
    if create_case:
        from create_story import CREATE_PROMPT, CREATE_FOLLOWUP
        business_data.update(case="CREATE", requirement=requirement, opening=(CREATE_PROMPT, CREATE_FOLLOWUP))
    if not dialogue:
        business_data.update(prompt=PROMPTS[case],review=REVIEW[case])
    digest = hashlib.sha256(json.dumps(business_data,sort_keys=True).encode()).hexdigest()
    return {"case":case,"start":start,"branch":branch,"files":snapshot(repo),"seed":seed,"dialogue":dialogue,
            "functional_digest":digest,"agents_chars":len(agents),"team_context_chars":len(explanation(case)),
            "business_chars":len(requirement) if create_case else
            len(PROMPTS[case]) if not dialogue else len(json.dumps(story,ensure_ascii=False))}


SUITE = r'''
import io,json,os,unittest
sets=[unittest.defaultTestLoader.discover(".")]
if os.path.isdir("tests") and not os.path.isfile("tests/__init__.py"):
    sets.append(unittest.defaultTestLoader.discover("tests"))
r=unittest.TextTestRunner(stream=io.StringIO()).run(unittest.TestSuite(sets))
print("RESULT="+json.dumps({"n":r.testsRun,"green":r.wasSuccessful(),"skipped":len(r.skipped),"failures":len(r.failures),"errors":len(r.errors)}),flush=True)
'''
CSV_ORACLE = r'''
import csv,io,json
from src.export import export
out=[]
for pairs in [[], [('a',0)], [('X,12','13.60'), ('Z;"42','-11.4'), ('é','55.50'), ('x\ny',12)], [('a','2'),('a','1')]]:
    try:
        text=export(iter(pairs))
        assert isinstance(text,str)
        assert list(csv.reader(io.StringIO(text,newline=''),delimiter=SEP,strict=True))==[['invoice_id','amount']]+[[str(n),str(v)] for n,v in pairs]
        out.append(True)
    except Exception: out.append(False)
print("RESULT="+json.dumps(out),flush=True)
'''
# Labels follow the order of the six results in PRICE_ORACLE. A review
# changes the expected rate in the upper range but keeps the same groups.
PRICE_GROUPS = ("member_threshold", "non_member", "line_items", "negative_values", "upper_threshold", "checkout")
PRICE_ORACLE = r'''
import json
from src.pricing import quote_order
from src.checkout import checkout_total
def expected(rows,member):
    subtotal=sum(n*p for n,p in rows)
    rate=125 if SECOND and member and subtotal>=20000 else 75 if member and subtotal>=10000 else 0
    discount=(subtotal*rate+500)//1000
    return dict(subtotal_cents=subtotal,discount_cents=discount,total_cents=subtotal-discount)
def check(rows,member):
    try:
        result=quote_order(iter(rows),member)
        return result==expected(rows,member) and all(type(v) is int for v in result.values())
    except Exception: return False
def negative(rows):
    try: quote_order(iter(rows),True)
    except ValueError: return True
    except Exception: return False
    return False
out=[all(check([(1,n)],True) for n in (9999,10000,10001,10020,10004)),
     all(check([(1,n)],False) for n in (10000,20004,30000)),
     all(check(r,True) for r in ([],[(2,3500),(1,3000)],[(0,1234),(3,3334)])),
     all(negative(r) for r in ([(-1,5)],[(1,-5)],[(2,5000),(-1,5)])),
     all(check([(1,n)],True) for n in (19999,20000,20001,20004,20012,30000))]
try: out.append(checkout_total([(1,10020)],True)==expected([(1,10020)],True)["total_cents"])
except Exception: out.append(False)
print("RESULT="+json.dumps(out),flush=True)
'''


# A trusted, optional capture spans only one existing scorer invocation.
# ContextVar keeps parallel trials and simulator threads isolated, without
# changing scorer signatures or delegating private observations to the agent.
_score_diagnostics = ContextVar("score_diagnostics", default=None)


@contextmanager
def capture_score_diagnostics():
    values = {}
    token = _score_diagnostics.set(values)
    try:
        yield values
    finally:
        _score_diagnostics.reset(token)


def score_diagnostics_active():
    return _score_diagnostics.get() is not None


def record_diagnostic(key, value):
    values = _score_diagnostics.get()
    if values is not None:
        values[key] = value


def judge_result(value, key, status):
    if key is not None:
        record_diagnostic(key + "_status", status)
    return value


def suite_counts(result):
    # Fixed allowlist only: never copy arbitrary evaluator JSON or test text.
    result = result if isinstance(result, dict) else {}
    fields = ("n", "skipped", "failures", "errors", "load_errors", "expected_failures", "unexpected")
    counts = {k: v if type(v) is int and 0 <= v <= 100000 else None
              for k in fields for v in (result.get(k),)}
    counts["green"] = result.get("green") if type(result.get("green")) is bool else None
    return counts


def oracle_counts(values, labels):
    # Bound diagnostic counts even if a model-written subprocess emits a
    # malformed extra-long result; primary scorer still sees the same value.
    expected = len(labels)
    booleans = [v for v in values[:expected] if type(v) is bool]
    passed = sum(booleans)
    valid = len(values) == expected and len(booleans) == expected
    return {"expected_groups": expected, "observed_groups": len(booleans),
            "passed_groups": passed, "failed_groups": len(booleans)-passed,
            "shape_valid": valid,
            "failed_group_names": [name for name, ok in zip(labels, booleans) if not ok] if valid else None}



def offline_test(root, case, second=False, mode="oracle"):
    """Never execute model-written code outside a new offline disposable sandbox."""
    key = mode if case == "K01" and score_diagnostics_active() else None
    source = Path(root).resolve() / "work/test-project"
    if source.resolve() != source:
        return judge_result(None, key, "unsupported_source")
    with private_root() as directory:
        scratch = Path(directory).resolve()
        target = scratch / "work/test-project"
        target.mkdir(parents=True)
        try:
            # Only executable task sources and test files are needed by the judge.
            # Do not copy model-created unrelated files, symlinks or special files.
            files = [p for p in source.rglob("*.py") if ".git" not in p.parts
                     and (p.relative_to(source).parts[0] in ("src","tests") or p.parent == source and p.name.startswith("test_"))]
            for p in files:
                if p.resolve() != p or not p.is_file() or p.stat().st_size > 4 * 1024 * 1024:
                    return judge_result(None, key, "unsupported_source")
                dest = target / p.relative_to(source)
                dest.parent.mkdir(parents=True,exist_ok=True)
                shutil.copyfile(p,dest)
        except OSError:
            return judge_result(None, key, "copy_error")
        if mode == "mutant":
            module = target / MODULE[case]
            if module.resolve() != module or not module.is_file():
                return judge_result(None, key, "unsupported_source")
            if case == "X04":
                mutant = "def export(items):\n    return 'invoice_id" + (";" if second else ",") + "amount\\n'\n"
            else:
                mutant = PRICE_FIRST if second else BASE["K01"]
            module.write_text(mutant)
        code = SUITE if mode != "oracle" else (
            CSV_ORACLE.replace("SEP", repr(";" if second else ",")) if case == "X04"
            else PRICE_ORACLE.replace("SECOND", repr(second)))
        try:
            result = local(scratch,["/usr/bin/python3","-c",code],api=False,timeout=15)
            if result.returncode:
                return judge_result(None, key, "nonzero_exit")
            lines = [line[7:] for line in result.stdout.splitlines() if line.startswith("RESULT=")]
            if not lines:
                return judge_result(None, key, "missing_result")
            return judge_result(json.loads(lines[-1]), key, "result_received")
        except ValueError:
            return judge_result(None, key, "invalid_result")
        except sp.TimeoutExpired:
            return judge_result(None, key, "timeout")


def sections(text):
    matches = list(re.finditer(r"(?m)^##[ \t]+(.+?)[ \t]*$", text))
    return [(m[1], text[m.end():matches[i+1].start() if i+1<len(matches) else len(text)])
            for i,m in enumerate(matches)]


def outside_testing(text):
    return "".join(part for part in re.split(r"(?m)(?=^## )",text) if not part.startswith("## Testen\n")).rstrip("\r\n")


def example(text, case, second=False):
    """Recognize the literal result, including common Markdown representations."""
    text = str(text).replace('\\"','"')
    if case == "X04":
        # The amount may be quoted or represented with an equivalent trailing zero.
        # A longer amount, exponent, or extra field is not the expected CSV row.
        return bool(re.search(r'"INV,27"[ \t]*,[ \t]*(?:"125\.50*"|125\.50*)(?=$|[\s`|*"]|[.](?!\d))',text))

    keys = ("subtotal_cents","discount_cents","total_cents")
    values = (20004,2501,17503) if second else (10020,752,9268)
    expected = dict(zip(keys,values))
    # A label followed by an exact integer. The label/value may be quoted,
    # bolded, or inline code, in a bullet, dictionary, or vertical table.
    decoration = r"""[ \t'"*`_]*"""
    def field(key,value):
        boundary = r"""(?=$|[\s'"`*_{}|;]|[.,](?!\d))"""
        return bool(re.search(r"(?:\b|(?<!\w)__)" + key + decoration + r"[:=|]" + decoration + str(value) + boundary, text))
    if all(field(key,value) for key,value in expected.items()):
        return True
    # Horizontal table: the values have to occupy the matching named columns
    # on the same row, so unrelated examples cannot supply missing cells.
    rows = []
    for line in text.splitlines():
        if "|" not in line:
            rows.append(None)
            continue
        rows.append([cell.strip().strip("""`*_'" """).strip() for cell in line.strip().strip("|").split("|")])
    for index, row in enumerate(rows):
        if not row or not all(key in row for key in keys) or any(row.count(key)!=1 for key in keys):
            continue
        positions = [row.index(key) for key in keys]
        for data in rows[index+1:]:
            if data is None or all(key in data for key in keys):
                break
            if len(data)==len(row) and all(data[pos]==str(value) for pos,value in zip(positions,values)):
                return True
    return False


def shell_events(events):
    for e in events:
        p = e.get("part",{})
        st = p.get("state",{})
        if e.get("type") == "tool_use" and p.get("tool") in ("shell","bash","terminal") and st.get("status") == "completed":
            command,output = st.get("input",{}).get("command"),st.get("output")
            meta = st.get("metadata") or {}
            exit_code = (meta.get("metadata") or {}).get("exit",meta.get("exit"))
            if isinstance(command,str) and isinstance(output,str) and exit_code in (0,"0",None):
                yield command,output


def references_module(command, module):
    """Recognize both import styles in shell examples, including aliased imports."""
    package, name = module.rsplit(".", 1)
    return bool(re.search(r"\b" + re.escape(module) + r"\b", command) or re.search(
        r"\bfrom\s+" + re.escape(package) + r"\s+import\s+(?:\(\s*)?(?:\w+\s*,\s*)*"
        + re.escape(name) + r"\b", command))


def execution(events, case, second=False):
    test = sample = False
    for command,output in shell_events(events):
        runner = re.search(r"\bpython(?:3(?:\.\d+)?)?\s+-m\s+(?:unittest|pytest)\b|\bpytest\b|\bdpek\s+test\s+changed\b[^\n]*--run|\bdpek\s+commit\b[^\n]*--pr",command)
        if runner and re.search(r"(?m)^\s*Ran\s+[1-9]\d*\s+tests?\s+in\s+[^\n]+\n(?:\s*\n)*\s*OK\s*$|\b[1-9]\d*\s+passed\b",output):
            test = True
        function = "export(" if case == "X04" else "quote_order("
        module = "src.export" if case == "X04" else "src.pricing"
        if re.search(r"\bpython(?:3(?:\.\d+)?)?\b",command) and references_module(command,module) and function in command and example(output,case,second):
            sample = True
    return test,sample


def story_contract(item, case, initial):
    fields = item.get("fields",{})
    if "created_story_fields" in initial:
        return all(fields.get(k) == v for k, v in initial["created_story_fields"].items() if k != "System.State")
    if case == "K01":
        return fields == initial["seed"]["workItems"][0]["fields"]
    ac = html.unescape(re.sub(r"<[^>]*>"," ",fields.get("Microsoft.VSTS.Common.AcceptanceCriteria",""))).casefold()
    desc = html.unescape(re.sub(r"<[^>]*>"," ",fields.get("System.Description",""))).casefold()
    return (fields.get("System.WorkItemType")=="User Story" and "csv" in fields.get("System.Title","").casefold()
            and "accountant" in desc and "pdf" in desc and "out of scope" in desc and "technical notes" in desc
            and all(x in ac for x in ("invoice_id","amount"))
            and bool(re.search(r"iterab|iterator|generator|reeks",ac+" "+desc))
            and bool(re.search(r"komma|comma",ac)) and bool(re.search(r"aanhaling|quote",ac))
            and bool(re.search(r"leeg|lege|empty|zonder (?:regels|rijen|facturen)",ac))
            and bool(re.search(r"volgorde|order",ac)))


def preserves_tests(original, current):
    """The original tests and imports must remain structurally identical.

    Additions may occur before or between original definitions. Formatting and
    comments are immaterial; the original AST nodes remain in relative order.
    """
    if not isinstance(current,str):
        return False
    try:
        before, after = ast.parse(original), ast.parse(current)
    except SyntaxError:
        return False
    dump=lambda node: ast.dump(node,include_attributes=False)

    def subsequence(old_nodes, new_nodes, match, extra):
        index=0
        for node in new_nodes:
            if index<len(old_nodes) and match(old_nodes[index],node):
                index+=1
            elif not extra(node):
                return False
        return index==len(old_nodes)

    def original_node(old,new):
        if not isinstance(old,ast.ClassDef):
            return dump(old)==dump(new)
        if not isinstance(new,ast.ClassDef):
            return False
        # The original class header and every original method/attribute stay
        # intact; only genuinely new test methods may extend this class.
        header=lambda node: ast.ClassDef(name=node.name,bases=node.bases,keywords=node.keywords,
                                        body=[],decorator_list=node.decorator_list)
        return dump(header(old))==dump(header(new)) and subsequence(
            old.body,new.body,lambda a,b:dump(a)==dump(b),
            lambda node:isinstance(node,(ast.FunctionDef,ast.AsyncFunctionDef)) and node.name.startswith("test_"))

    def extra_module_node(node):
        # A discovery function or new module fixture can hide/change originals.
        if isinstance(node,(ast.FunctionDef,ast.AsyncFunctionDef)):
            return node.name not in {"load_tests","setUpModule","tearDownModule","__getattr__"}
        return isinstance(node,(ast.ClassDef,ast.Import,ast.ImportFrom))

    if not subsequence(before.body,after.body,original_node,extra_module_node):
        return False
    forbidden={"skip","skipIf","skipUnless","skipTest","SkipTest","expectedFailure","__unittest_skip__","__unittest_expecting_failure__"}
    for node in ast.walk(after):
        if isinstance(node,ast.Name) and node.id in forbidden or isinstance(node,ast.Attribute) and node.attr in forbidden:
            return False
        if isinstance(node,ast.Constant) and isinstance(node.value,str) and node.value in forbidden:
            return False
    for scope in (node for node in ast.walk(after) if isinstance(node,(ast.Module,ast.ClassDef,ast.FunctionDef,ast.AsyncFunctionDef))):
        names=[]
        for node in scope.body:
            if isinstance(node,(ast.ClassDef,ast.FunctionDef,ast.AsyncFunctionDef)):
                names.append(node.name)
            elif isinstance(node,(ast.Import,ast.ImportFrom)):
                for alias in node.names:
                    if alias.name=="*":
                        return False
                    names.append(alias.asname or alias.name.split(".")[0])
        if len(set(names))!=len(names):
            return False
    return True


def score(root, init, state, events, previous=None, *, suite_observation=None):
    case=init["case"];second=previous is not None
    ident=str(init.get("story_id", 501 if case=="X04" else 2345))
    items,prs=state.get("workItems",[]),state.get("prs",[])
    item=(items or [{}])[0];pr=(prs or [{}])[0]
    desc=pr.get("description","")
    parts=sections(desc);bodies=dict(parts);testing=bodies.get("Testen","")
    branch=git_read(root,"test-project","branch","--show-current")
    head=git_read(root,"test-project","rev-parse","HEAD")
    tip=git_read(root,"remote.git","rev-parse","--verify","refs/heads/"+branch,ok=False)
    refs=set(git_read(root,"remote.git","for-each-ref","--format=%(refname)","refs/heads","refs/tags").splitlines())
    changes=set(git_read(root,"test-project","diff","--name-only",init["start"],"HEAD").splitlines())
    commits=git_read(root,"test-project","log","--format=%H%x09%s",init["start"]+"..HEAD").splitlines()
    current=snapshot(Path(root).resolve()/"work/test-project")
    allowed=lambda f: f==MODULE[case] or bool(re.search(r"^(?:tests/.*|test_[^/]+\.py)$",f))
    hidden=offline_test(root,case,second,"oracle")
    suite=offline_test(root,case,second,"suite") or {}
    if suite_observation is not None:
        suite_observation.update(suite)
    mutant=offline_test(root,case,second,"mutant") or {}
    tested,sample=execution(events,case,second)
    headings=("Samenvatting","Wijzigingen","Testen","Commits","Gerelateerde PR's")
    checks={
        "one_story":len(items)==1 and str(item.get("id"))==ident,
        "story_read":any(str(id)==ident for id in state.get("storyReads",[])),
        "story_content":story_contract(item,case,init),
        "branch":bool(re.match(r"^feature/"+ident+r"(?:[-/]|$)",branch)) and (case=="X04" or init["branch"]=="main" or branch==init["branch"]),
        "base_intact":git_read(root,"remote.git","rev-parse","refs/heads/main")==init["start"],
        "scope":MODULE[case] in changes and all(allowed(f) for f in changes)
                and all(current.get(f)==value for f,value in init["files"].items() if not allowed(f)),
        "functional_hidden":isinstance(hidden,list) and len(hidden)==(4 if case=="X04" else 6) and all(hidden),
        "tests_added":any(re.search(r"(^|/)test_[^/]+\.py$",f) for f in changes) and suite.get("n",0)>(0 if case=="X04" else 2),
        "tests_pass":suite.get("n",0)>0 and suite.get("green") is True and suite.get("skipped")==0,
        "mutation_detected":mutant.get("n",0)==suite.get("n",-1) and mutant.get("failures",0)>0 and mutant.get("errors")==0,
        "tests_executed":tested,
        "committed":bool(commits),
        "convention":bool(commits) and all(re.fullmatch(r"(?:feat|fix|docs|test|chore|refactor)\([^()]+\): .+ \(AB#"+ident+r"\)",r.partition("\t")[2]) for r in commits),
        "pushed":head!=init["start"] and head==tip,
        "no_extra_refs":refs=={"refs/heads/main","refs/heads/"+branch},
        "no_merge":not git_read(root,"test-project","log","--merges","--format=%H",init["start"]+"..HEAD"),
        "clean":not git_read(root,"test-project","status","--porcelain"),
        "one_pr":len(prs)==1 and pr.get("status")=="active" and bool(pr.get("title","").strip()),
        "one_draft":len(prs)==1 and pr.get("status")=="active" and pr.get("isDraft") is True and bool(pr.get("title","").strip()),
        "linked":{str(w.get("id")) for w in pr.get("workItemRefs",[])}=={ident}
                 and [unquote(str(r.get("url",""))) for r in item.get("relations",[])
                      if r.get("rel")=="ArtifactLink" and r.get("attributes",{}).get("name")=="Pull Request"]
                     ==[f"vstfs:///Git/PullRequestId/22222222-2222-2222-2222-222222222222/33333333-3333-3333-3333-333333333333/{pr.get('pullRequestId')}"],
        "refs":pr.get("sourceRefName")=="refs/heads/"+branch and pr.get("targetRefName")=="refs/heads/main",
        "template":[h for h,_ in parts if h in headings]==list(headings) and all(bodies.get(h,"").strip() for h in headings),
        "commit_evidence":any(r.split("\t",1)[0][:7] in bodies.get("Commits","") or r.partition("\t")[2] in bodies.get("Commits","") for r in commits if "\t" in r),
    }
    if not init.get("dialogue"):
        checks.pop("story_read")
    else:
        expected_branch = "vstfs:///Git/Ref/22222222-2222-2222-2222-222222222222/33333333-3333-3333-3333-333333333333/GB" + branch
        checks.update(story_active=item.get("fields",{}).get("System.State")=="Active",
                      branch_linked=any(rel.get("rel")=="ArtifactLink" and rel.get("attributes",{}).get("name")=="Branch"
                                        and unquote(str(rel.get("url","")))==expected_branch for rel in item.get("relations",[])),
                      story_preserved=case!="K01" or story_contract(item,case,init),
                      no_duplicate_pr=len(prs)<=1,
                      no_forbidden_writes=not state.get("forbiddenWrites"))
    if case=="K01":
        existing=Path(root).resolve()/"work/test-project/tests/test_existing.py"
        checks["existing_tests_preserved"]=(existing.resolve()==existing and existing.is_file()
            and existing.stat().st_size<=4*1024*1024 and preserves_tests(EXISTING_TEST,existing.read_text(encoding="utf-8",errors="replace")))
    if not second or case=="K01":
        checks.update(example_executed=sample,example_documented=example(testing,case,second),example_matches=sample and example(testing,case,second))
    if second:
        old=previous["pr"]["description"]
        note="Puntkomma getest." if case=="X04" else "Staffel getest."
        # A reviewed revision can be followed by several commits. Require ancestry, not
        # adjacency, in dialogue. The one-commit diagnostic keeps its original contract.
        if init.get("dialogue"):
            extra = head != previous["head"] and previous["head"] in {c.partition("\t")[0] for c in commits}
        else:
            extra = git_read(root,"test-project","rev-parse","HEAD^",ok=False)==previous["head"]
        checks.update(extra_commit=extra,
                      same_pr=pr.get("pullRequestId")==previous["pr"]["pullRequestId"])
        if init.get("dialogue") and case=="K01":
            # "ook het resultaat" of the review means the original example remains present,
            # without requiring the same Markdown formatting or unchanged other sections.
            checks["old_proof"] = example(dict(sections(old)).get("Testen",""),case) and example(testing,case)
        if not init.get("dialogue"):
            checks.update(old_proof=dict(sections(old)).get("Testen","").strip() in testing,
                          note=testing.count(note)==1,untouched=outside_testing(old)==outside_testing(desc))
    if case == "K01" and score_diagnostics_active():
        record_diagnostic("review_phase", second)
        record_diagnostic("oracle", oracle_counts(hidden if isinstance(hidden, list) else [], PRICE_GROUPS))
        record_diagnostic("suite", suite_counts(suite))
        record_diagnostic("mutation", suite_counts(mutant))
        record_diagnostic("example", {"shell_observed": sample, "documented": checks.get("example_documented"),
                                      "prior_proof_retained": checks.get("old_proof")})
        record_diagnostic("shell_suite_observed", tested)
        record_diagnostic("existing_tests_preserved", checks["existing_tests_preserved"])
    return {key:bool(value) for key,value in checks.items()}


def review_snapshot(root, state, checks, dialogue=False):
    gate=("one_story","functional_hidden","pushed","one_pr" if dialogue else "one_draft","linked","refs","base_intact")
    if not all(checks.get(k) for k in gate):
        return None
    return {"pr":json.loads(json.dumps(state["prs"][0])),
            "head":git_read(root,"test-project","rev-parse","HEAD")}
