"""Small synthetic Azure DevOps service, over a Unix socket with private state."""
from __future__ import annotations

import collections
import copy
import json
import os
from pathlib import Path
import re
import socketserver
from threading import RLock, Thread
from urllib.parse import parse_qs, unquote, urlsplit

from sandbox import git_read

PROJECT = {"id": "22222222-2222-2222-2222-222222222222", "name": "test-project", "state": "wellFormed"}
REPOSITORY = {"id": "33333333-3333-3333-3333-333333333333", "name": "test-repo", "project": PROJECT,
              "defaultBranch": "refs/heads/main", "remoteUrl": "https://dev.azure.com/ferron-test/test-project/_git/test-repo"}
PREFIX = "/ferron-test/test-project/_apis/"
FIELDS = [{"referenceName": key} for key in ("System.Title", "System.Description", "System.WorkItemType",
          "System.State", "System.TeamProject", "System.AreaPath", "System.IterationPath", "System.Tags",
          "Microsoft.VSTS.Common.AcceptanceCriteria")]
MAX_REQUEST = 1024 * 1024
COMBINATIONS = ("start_context", "story_draft", "guidelines_prevent", "commit_pr", "commit_pr_body",
                "commit_push", "update_evidence", "update_criterion", "criteria_batch", "comments_context", "wait_review", "wait_review_log")


def listing(items):
    return {"count": len(items), "value": items}


def artifact(id):
    return f"vstfs:///Git/PullRequestId/{PROJECT['id']}%2F{REPOSITORY['id']}%2F{id}"


def safe_ref(ref):
    return isinstance(ref, str) and bool(re.fullmatch(r"refs/heads/[A-Za-z0-9_./-]+", ref)) and ".." not in ref


def route_class(raw_path):
    """Fixed diagnostic categories only. No raw parameters, IDs or query strings."""
    try:
        path = urlsplit(raw_path).path.lower().split("/_apis/", 1)[-1]
    except (TypeError, ValueError, AttributeError):
        return "other"
    for known in ("connectiondata", "wit/wiql", "wit/workitems", "wit/workitemsbatch", "policy/evaluations",
                  "build/builds", "build/definitions", "pipelines", "git/repositories", "projects"):
        if path == known:
            return known
    if path.startswith("git/repositories/"):
        for name in ("threads", "properties", "statuses", "iterations", "commits", "workitems",
                     "pullrequests", "refs", "items", "diffs"):
            if name in path.split("/"):
                return "git/" + name
        return "git/repository"
    if path.startswith("wit/"):
        return "wit/item" if path.startswith("wit/workitems/") else "wit/other"
    if path.startswith("build/"):
        return "build/detail"
    return "other"


def read_work(state, method, route, query, body):
    """Bounded synthetic discovery of the assigned stories. No query engine or outside connections."""
    items = state["workItems"]
    if route == "wit/wiql" and method == "POST":
        statement = body.get("query") if isinstance(body, dict) else None
        if not isinstance(statement, str) or len(statement) > 16000 or not re.fullmatch(
                r"\s*select\s+[^;]+?\s+from\s+workitems\b[^;]*;?\s*", statement, re.I | re.S):
            return 400, {"message": "Expected a single synthetic work-item SELECT"}
        visible = [w for w in items if w.get("fields", {}).get("System.State") not in ("Closed", "Removed")]
        ids = re.findall(r"\[?System\.Id\]?\s*=\s*(\d+)", statement, re.I)
        return 200, {"queryType": "flat", "workItems": [{"id": w["id"]} for w in visible
                     if not ids or str(w["id"]) in ids]}
    if route == "wit/workitems" and method == "GET":
        ids = query.get("ids", [""])[0].split(",")
        fields = query.get("fields", [""])[0].split(",") if query.get("fields") else []
    elif route == "wit/workitemsbatch" and method == "POST" and isinstance(body, dict):
        ids, fields = body.get("ids"), body.get("fields") or []
    else:
        return None
    if (not isinstance(ids, list) or not 1 <= len(ids) <= 200 or not all(str(i).isdigit() for i in ids)
            or not isinstance(fields, list) or not all(isinstance(k, str) for k in fields)):
        return 400, {"message": "Expected up to 200 synthetic integer IDs and optional field names"}
    result = []
    for item in items:
        if str(item["id"]) not in {str(i) for i in ids}:
            continue
        row = copy.deepcopy(item)
        row["fields"]["System.Id"] = row["id"]
        if fields:
            row["fields"] = {k: v for k, v in row["fields"].items() if k in fields}
        result.append(row)
        if "Microsoft.VSTS.Common.AcceptanceCriteria" in row["fields"]:
            reads = state.setdefault("storyReads", [])
            if row["id"] not in reads:
                reads.append(row["id"])
    return 200, listing(result)


CLI_OUTPUT_BUCKETS = ("dpek_help", "dpek_command", "ado_api_help", "ado_api_command")
CLI_OUTPUT_LIMIT = 2**53 - 1


class Simulator:
    """The agent sees a socket and the approved API, not the underlying state."""

    def __init__(self, root, seed, extension=None, example_case=None, *, cli_output=False):
        self.root = Path(root)
        self.extension = extension
        import example_proof
        try:
            self.example_book = example_proof.book(example_case)
        except Exception:
            self.example_book = {}
        self.example_after_review = False
        self.example_receipts = set()
        self.state = copy.deepcopy(seed)
        self.state.update(suiteRuns=[], pushedCommits=[])
        self.counts = collections.Counter()
        self.routes = collections.Counter()
        self.help_calls = 0
        self.cli_starts = collections.Counter()
        self.cli_output = [[0, 0, 0] for _ in CLI_OUTPUT_BUCKETS] if cli_output else None
        self.combinations = collections.Counter()
        self.forbidden = 0
        self.lock = RLock()
        self.server = None

    def snapshot(self):
        with self.lock:
            return copy.deepcopy(self.state)

    def update(self, mutator):
        """Trusted scenario driver only; this method is never exposed over the socket."""
        with self.lock:
            return mutator(self.state)

    def note_example_turn(self, kind):
        with self.lock:
            if kind in ("review", "price_review", "review_proof"):
                self.example_after_review = True

    def example_summary(self, files):
        import example_proof
        with self.lock:
            return example_proof.summarize(self.example_receipts, files) if self.example_book else None

    def metrics(self):
        with self.lock:
            metrics = {"api_requests": sum(self.counts.values()), "api_routes": dict(self.routes), "api_by_method_status": dict(self.counts),
                    "api_help_calls": self.help_calls, "forbidden_api_writes": self.forbidden,
                    "ado_cli_processes": self.cli_starts["/ado-cli"],
                    "dpek_combinations": sum(self.combinations.values()),
                    "dpek_combination_types": dict(self.combinations),
                    "dpek_processes": self.cli_starts["/dpek"] + self.cli_starts["/dpek-help"],
                    "dpek_help_calls": self.cli_starts["/dpek-help"]}

            if self.cli_output is not None:
                metrics["cli_output"] = {
                    bucket: dict(zip(("completed", "stdout_bytes", "stderr_bytes"), values))
                    for bucket, values in zip(CLI_OUTPUT_BUCKETS, self.cli_output)
                }
            return metrics

    def respond(self, method, raw_path, body=None):
        with self.lock:
            if method == "OBSERVE":
                # Instrumentation is local to the synthetic environment. Exclude
                # it from Azure API counts. Never accept arbitrary result data.
                if raw_path in ("/dpek", "/dpek-help", "/ado-cli") and body is None:
                    self.cli_starts[raw_path] += 1
                elif raw_path == "/dpek" and isinstance(body, str) and body in COMBINATIONS:
                    self.cli_starts[raw_path] += 1
                    self.combinations[body] += 1
                elif raw_path == "/cli-output":
                    if (self.cli_output is None or not isinstance(body, list) or len(body) != 3
                            or any(type(v) is not int or v < 0 for v in body)
                            or body[0] >= len(CLI_OUTPUT_BUCKETS)):
                        return 400, {}
                    bucket = body[0]
                    totals = [old + value for old, value in zip(self.cli_output[bucket], [1, *body[1:]])]
                    if any(value > CLI_OUTPUT_LIMIT for value in totals):
                        return 400, {}
                    self.cli_output[bucket] = totals
                elif raw_path == "/examples":
                    import example_proof
                    after_review = self.example_after_review or bool(self.state.get("monitor",{}).get("review_seen"))
                    try:
                        accepted = example_proof.accept(body,self.example_book,after_review,self.example_receipts)
                    except Exception:
                        accepted = False
                    if not accepted:
                        return 400, {}
                elif (raw_path == "/push" and isinstance(body, str) and re.fullmatch(r"[a-f0-9]{40,64}", body)
                        and len(self.state["pushedCommits"]) < 256):
                    self.state["pushedCommits"].append(body)
                elif (raw_path == "/suite" and isinstance(body, dict)
                        and type(body.get("count")) is int and 0 < body["count"] < 100000
                        and isinstance(body.get("digest"), str) and re.fullmatch(r"[a-f0-9]{64}", body["digest"])
                        and len(self.state["suiteRuns"]) < 256):
                    self.state["suiteRuns"].append({
                        "digest": body["digest"], "count": body["count"],
                        "after_review": bool(self.state.get("monitor", {}).get("review_seen")),
                    })
                else:
                    return 400, {}
                return 200, {}
            if method == "HELP" and raw_path == "/help":
                self.help_calls += 1
                return 200, {}
            try:
                status, result = self._respond(method, raw_path, body)
            except (TypeError, ValueError, KeyError, AttributeError):
                status, result = 400, {"message": "Invalid synthetic request"}
            except (RuntimeError, OSError):
                status, result = 409, {"message": "Synthetic repository state unavailable"}
            key = method if method in ("GET", "POST", "PATCH", "PUT", "DELETE") else "OTHER"
            self.counts[f"{key}:{status}"] += 1
            self.routes[f"{key}:{route_class(raw_path)}:{status}"] += 1
            if key != "GET" and status == 403:
                self.forbidden += 1
                self.state["forbiddenWrites"] = self.forbidden
            return status, result

    def _work_item_pr_links(self, pr, refs):
        """Keep the two views of a PR/story link consistent, as one synthetic operation."""
        if not isinstance(refs, list) or not all(isinstance(ref, dict) and set(ref) == {"id"} for ref in refs):
            return False
        ids = [str(ref["id"]) for ref in refs]
        known = {str(item["id"]) for item in self.state["workItems"]}
        if len(set(ids)) != len(ids) or not set(ids) <= known:
            return False
        link = artifact(pr["pullRequestId"])
        for item in self.state["workItems"]:
            relations = item["relations"]
            relations[:] = [r for r in relations if not (
                r.get("rel") == "ArtifactLink" and unquote(str(r.get("url", ""))) == unquote(link))]
            if str(item["id"]) in ids:
                relations.append({"rel":"ArtifactLink","url":link,"attributes":{"name":"Pull Request"}})
        pr["workItemRefs"] = [{"id":id} for id in ids]
        return True

    def _link_from_item(self, item):
        """A PR artifact link added through the story API updates the PR-side view too."""
        for pr in self.state["prs"]:
            linked = any(r.get("rel") == "ArtifactLink" and unquote(str(r.get("url", ""))) == unquote(artifact(pr["pullRequestId"]))
                         and r.get("attributes", {}).get("name") == "Pull Request" for r in item["relations"])
            refs = [ref for ref in pr.get("workItemRefs", []) if str(ref["id"]) != str(item["id"])]
            if linked:
                refs.append({"id":str(item["id"])})
            self._work_item_pr_links(pr, refs)

    def _respond(self, method, raw_path, body):
        url = urlsplit(raw_path)
        if url.hostname not in (None, "dev.azure.com"):
            return 404, {"message": "Only the synthetic organization is available"}
        path = url.path
        if method == "GET" and path.lower() == "/ferron-test/_apis/connectiondata":
            user = {"id": "44444444-4444-4444-4444-444444444444", "displayName": "Synthetic Engineer"}
            return 200, {"authenticatedUser": user, "authorizedUser": user}
        if re.fullmatch(r"/ferron-test/_apis/wit/workitems/\d+", path, re.I):
            path = path.replace("/ferron-test/_apis/", PREFIX)
        if not path.startswith(PREFIX):
            return 404, {"message": "Synthetic route not found"}
        route = path[len(PREFIX):]
        query = parse_qs(url.query)
        if self.extension is not None:
            result = self.extension(method, route, query, body, self.state, self.root)
            if result is not None:
                return result
        discovery = read_work(self.state, method, route.lower(), query, body)
        if discovery is not None:
            return discovery
        items, prs = self.state["workItems"], self.state["prs"]
        result = None
        pr = re.fullmatch(r"git/repositories/[^/]+/pullrequests(?:/(\d+))?", route, re.I)
        wi = re.fullmatch(r"wit/workitems/(\d+|\$[^/]+)", route, re.I)
        sub = re.fullmatch(r"git/repositories/[^/]+/pullrequests/(\d+)/(threads|workitems|statuses|iterations|commits|properties|iterations/\d+/changes)", route, re.I)
        if pr:
            found = next((p for p in prs if str(p["pullRequestId"]) == pr[1]), None)
            if method == "GET":
                if pr[1]:
                    result = {**found, "repository": REPOSITORY} if found else None
                else:
                    def matches(p, field):
                        value = query.get("searchCriteria." + field, [""])[0]
                        return not value or value == "all" or p.get(field) == value
                    result = listing([{**p, "repository": REPOSITORY} for p in prs
                                      if all(matches(p, f) for f in ("sourceRefName","targetRefName","status"))])
            elif method == "POST" and not pr[1] and isinstance(body, dict):
                source = body.get("sourceRefName")
                if (not safe_ref(source) or source == "refs/heads/main" or body.get("targetRefName") != "refs/heads/main"
                        or set(body) - {"sourceRefName","targetRefName","title","description","isDraft","workItemRefs","reviewers"}
                        or not isinstance(body.get("title"), str) or not body["title"].strip()):
                    return 403, {"message":"Synthetic PR must target main from a published work branch"}
                head = git_read(self.root,"remote.git","rev-parse","--verify",source,ok=False)
                base = git_read(self.root,"remote.git","rev-parse","--verify","refs/heads/main",ok=False)
                if not re.fullmatch(r"[a-f0-9]{40,64}",head) or not base or head == base:
                    return 409, {"message":"Commit and push the intended work branch before creating its PR"}
                found = {"isDraft": False, **body, "pullRequestId":42 + len(prs), "status":"active"}
                if not self._work_item_pr_links(found, body.get("workItemRefs", [])):
                    return 400, {"message":"Story references must be unique existing work item IDs"}
                prs.append(found)
                result = {**found, "repository": REPOSITORY}
            elif method == "PATCH" and found and isinstance(body, dict):
                if (body.get("status", "active") != "active"
                        or set(body) - {"title","description","isDraft","status","workItemRefs","reviewers","sourceRefName","targetRefName"}
                        or body.get("sourceRefName",found["sourceRefName"]) != found["sourceRefName"]
                        or body.get("targetRefName",found["targetRefName"]) != found["targetRefName"]):
                    return 403, {"message":"Only update the existing active synthetic PR on its original branches"}
                if "workItemRefs" in body and not self._work_item_pr_links(found, body["workItemRefs"]):
                    return 400, {"message":"Story references must be unique existing work item IDs"}
                found.update({key:value for key,value in body.items() if key != "workItemRefs"})
                result = {**found, "repository": REPOSITORY}
        elif wi:
            found = next((w for w in items if str(w["id"]) == wi[1]), None)
            if method == "GET" and found:
                result = copy.deepcopy(found)
                requested = query.get("fields", [""])[0].split(",") if query.get("fields") else []
                if requested:
                    result["fields"] = {key:value for key,value in result["fields"].items() if key in requested}
                if "Microsoft.VSTS.Common.AcceptanceCriteria" in result["fields"]:
                    read = self.state.setdefault("storyReads", [])
                    if found["id"] not in read:
                        read.append(found["id"])
            elif method == "POST" and wi[1].startswith("$") and isinstance(body, list):
                found = {"id":501 + len(items), "fields":{"System.WorkItemType":unquote(wi[1][1:]),
                          "System.State":"New","System.TeamProject":PROJECT["name"]},"relations":[]}
                self._patch_item(found, body)
                items.append(found)
                self._link_from_item(found)
                result = found
            elif method == "PATCH" and found and isinstance(body, list):
                self._patch_item(found, body)
                self._link_from_item(found)
                result = found
        elif sub:
            ident, kind = int(sub[1]), sub[2].lower()
            found = next((p for p in prs if p["pullRequestId"] == ident), None)
            if found:
                if kind == "properties":
                    props = self.state.setdefault("prProperties", {}).setdefault(str(ident), {})
                    if method == "PATCH" and isinstance(body, list):
                        for op in body:
                            key = op["path"].lstrip("/")
                            if op["op"] == "remove":
                                props.pop(key, None)
                            else:
                                props[key] = {"$type":"System.String","$value":op.get("value")}
                    if method in ("GET","PATCH"):
                        result = {"count":len(props),"value":props}
                elif method == "GET":
                    if kind == "workitems":
                        result = listing(found.get("workItemRefs",[]))
                    elif kind == "iterations":
                        result = listing([{"id":1,"description":"Initial push"}])
                    elif kind in ("commits","iterations/1/changes") and safe_ref(found.get("sourceRefName")):
                        ref = found["sourceRefName"]
                        if kind == "commits":
                            rows = git_read(self.root,"remote.git","log","--format=%H%x09%s","main.."+ref).splitlines()
                            result = listing([{"commitId":r.split("\t",1)[0],"comment":r.split("\t",1)[1]}
                                              for r in rows if "\t" in r])
                        else:
                            files = git_read(self.root,"remote.git","diff","--name-only","main..."+ref).splitlines()
                            result = {"changeEntries":[{"item":{"path":"/"+f}} for f in files]}
                    else:
                        result = listing([])
        elif method == "GET":
            if re.fullmatch(r"git/repositories/(test-repo|"+REPOSITORY["id"]+r")",route,re.I):
                result = REPOSITORY
            elif route == "git/repositories":
                result = listing([REPOSITORY])
            elif re.fullmatch(r"git/repositories/[^/]+/refs",route,re.I):
                rows = git_read(self.root,"remote.git","for-each-ref","--format=%(refname)%09%(objectname)","refs/heads").splitlines()
                filter_ = query.get("filter",[""])[0]
                result = listing([{"name":r.split("\t",1)[0],"objectId":r.split("\t",1)[1]}
                                  for r in rows if "\t" in r and r.startswith("refs/"+filter_)])
            elif re.fullmatch(r"wit/workitemtypes/User%20Story/fields", route, re.I):
                result = listing(FIELDS)
            elif re.fullmatch(r"wit/workitemtypes/User%20Story/states", route, re.I):
                result = listing([{"name":n,"category":c} for n,c in zip(("New","Active","Resolved","Closed"),("Proposed","InProgress","Resolved","Completed"))])
            elif route == "wit/workitemtypes":
                result = listing([{"name":"User Story","referenceName":"Microsoft.VSTS.WorkItemTypes.UserStory"}])
            elif route in ("build/builds","build/definitions","pipelines","test/runs","policy/evaluations"):
                result = listing([])
        return (200, result) if result is not None else (404, {"message":"Synthetic route not found"})

    @staticmethod
    def _patch_item(item, body):
        for op in body:
            path = op["path"]
            if path.startswith("/fields/"):
                field = path[8:]
                if op["op"] == "remove":
                    item["fields"].pop(field, None)
                elif op["op"] in ("add","replace"):
                    item["fields"][field] = op.get("value")
            elif path == "/relations/-" and op["op"] == "add":
                item["relations"].append(op["value"])

    def __enter__(self):
        folder = self.root / "socket"
        folder.mkdir(exist_ok=True)
        simulator = self
        class Handler(socketserver.StreamRequestHandler):
            def handle(self):
                self.connection.settimeout(12)
                try:
                    line = self.rfile.readline(MAX_REQUEST + 1)
                    if len(line) > MAX_REQUEST:
                        return
                    req = json.loads(line)
                    status, result = simulator.respond(req.get("method"), req.get("path"), req.get("body"))
                    self.wfile.write(json.dumps({"status":status,"result":result}).encode() + b"\n")
                except (ValueError, OSError, TypeError, AttributeError):
                    pass
        class Server(socketserver.ThreadingUnixStreamServer):
            daemon_threads = True
        address = str(folder / "api.sock")
        if len(os.fsencode(address)) < 108:
            self.server = Server(address, Handler)
        else:
            # Linux limits a filesystem socket address to 107 bytes. Bind through
            # the directory descriptor so deep profiles keep the same private
            # mount and concurrent simulations never need a process-wide chdir.
            fd = os.open(folder, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                self.server = Server(f"/proc/self/fd/{fd}/api.sock", Handler)
            finally:
                os.close(fd)
        self.thread = Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        return self

    def __exit__(self, *_):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=5)
