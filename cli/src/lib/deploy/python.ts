import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { delimiter, dirname, join, relative, resolve } from "node:path";
import { runCommand } from "../preflight/exec.js";
import { masker, readLine, type StepLog } from "../preflight/vso.js";
import { artifactDir, bind, checkSize, outputs } from "./bindings.js";
import { clean, fail, inside, uuid, type Step } from "./model.js";
import type { Action } from "./operations.js";
import type { Job, Vars } from "./pipeline.js";
import { systemEnv } from "./runtime.js";
import type { Workspace } from "./workspace.js";
import { verifySnapshotWheel } from "./wheel.js";

/** Defence in depth for reviewed scripts, not a sandbox. Only the shared checkout and
 * the declared helper path are import roots. No inherited job token or Azure client credentials. */
const launch = String.raw`
import http.client, os, re, runpy, sys, urllib.parse
_, shared, level, op, workspace, script, *args = sys.argv
sys.argv = [script, *args]
onelake_hosts = {"onelake.dfs.fabric.microsoft.com", "onelake.blob.fabric.microsoft.com"}
table_host = "onelake.table.fabric.microsoft.com"
if op == "create_ddl_pipeline_artifacts.py" and level == "read":
    onelake_hosts.add(table_host)
def is_workspace_host(host):
    return host == "api.fabric.microsoft.com" or (op == "publish_all_items.py" and (
        host == "api.powerbi.com" or re.fullmatch(r"wabi-[a-z0-9-]+-redirect\.analysis\.windows\.net", host)))
def deny_request(reason):
    print("DPEK: PermissionError: " + reason, file=sys.stderr, flush=True)
    raise PermissionError(reason)
def audit(event, args):
    if event in ("socket.connect", "socket.getaddrinfo", "http.client.connect") and level == "local":
        raise PermissionError("Network disabled for local deployment checks")
    if event == "socket.getaddrinfo":
        host = str(args[0]).lower()
        if host not in onelake_hosts and not is_workspace_host(host):
            deny_request("Unrecognised deployment endpoint")
sys.addaudithook(audit)
original = http.client.HTTPConnection.putrequest
def send(self, method, url, *args, **kwargs):
    host = self.host.lower()
    if self.port != 443 or (host not in onelake_hosts and not is_workspace_host(host)):
        deny_request("Unrecognised deployment endpoint")
    path = urllib.parse.unquote(urllib.parse.urlsplit(url).path)
    if ".." in path.split("/") or "\\" in path:
        deny_request("Invalid request path")
    if host == table_host and (method != "GET" or not workspace or not path.startswith("/delta/" + workspace + "/")):
        deny_request("OneLake table metadata reads require the verified feature workspace")
    if method.upper() not in ("GET", "HEAD", "OPTIONS"):
        prefix = ("/" if host in onelake_hosts else "/v1/workspaces/") + workspace + "/"
        if level != "apply" or not workspace or not path.startswith(prefix) or path[len(prefix):].lower().startswith(("git/", "roleassignments", "assign", "unassign")):
            deny_request("Write outside the verified feature workspace")
    return original(self, method, url, *args, **kwargs)
http.client.HTTPConnection.putrequest = send
sys.path.insert(0, shared)
if os.environ.get("PYTHONPATH"):
    sys.path.insert(1, os.environ["PYTHONPATH"])
if op == "create":
    import azure.eventhub, azure.identity
    def forbidden(*args, **kwargs):
        raise PermissionError("Event delivery is disabled on feature branches")
    azure.eventhub.EventHubProducerClient = forbidden
    azure.identity.ClientSecretCredential = forbidden
if op == "create_update_ddl.py":
    from scripts.functions import livy_batch
    original_get = livy_batch.get_livy_batch
    def checked_get(endpoint, token, batch_id, *args, **kwargs):
        result = original_get(endpoint, token, batch_id, *args, **kwargs)
        if str(result.batch_id) != str(batch_id):
            raise RuntimeError("The Livy response belongs to a different batch. Check the submitted job before retrying.")
        return result
    livy_batch.get_livy_batch = checked_get
if op == "publish_all_items.py":
    # fabric-cicd reads its workspace API root at import time and defaults to Power BI.
    os.environ["DEFAULT_API_ROOT_URL"] = "https://api.fabric.microsoft.com"
    # fabric-cicd retries transport failures without reporting their cause. Never print request data.
    import importlib.util
    if importlib.util.find_spec("requests"):
        import requests
        original_send = requests.Session.send
        def send_with_diagnostics(*args, **kwargs):
            try:
                return original_send(*args, **kwargs)
            except (requests.exceptions.ConnectionError, requests.exceptions.Timeout) as error:
                chain = []
                cause = error
                while cause is not None and len(chain) < 10:
                    chain.append(type(cause).__name__)
                    cause = cause.__cause__ or cause.__context__
                print("DPEK: HTTP failure: " + " -> ".join(chain), file=sys.stderr, flush=True)
                raise
        requests.Session.send = send_with_diagnostics
if op == "publish_all_items.py" and os.environ.get("DPEK_LOCAL_SKIP_LAKEHOUSES"):
    import fabric_cicd, re
    skipped = [name.strip().lower() for name in os.environ["DPEK_LOCAL_SKIP_LAKEHOUSES"].split(",") if name.strip()]
    original_publish = fabric_cicd.publish_all_items
    def publish_excluding_lakehouses(workspace, *args, **kwargs):
        scoped = workspace.repository_items
        for name in skipped:
            matches = [(kind.lower(), item.lower().removesuffix(".lakehouse")) for kind, entries in scoped.items() for item in entries
                       if item.lower().removesuffix(".lakehouse") == name]
            if matches != [("lakehouse", name)]:
                raise PermissionError("Skipped Lakehouse item is ambiguous or missing from the pinned repository")
        patterns = [kwargs.get("item_name_exclude_regex"), *("(?i:^" + re.escape(name) + r"(?:\.Lakehouse)?$)" for name in skipped)]
        patterns = [pattern for pattern in patterns if pattern]
        kwargs["item_name_exclude_regex"] = "(?:" + ")|(?:".join(patterns) + ")"
        print("DPEK: preserving skipped Lakehouse item(s): " + ", ".join(skipped))
        return original_publish(workspace, *args, **kwargs)
    fabric_cicd.publish_all_items = publish_excluding_lakehouses
runpy.run_path(script, run_name="__main__")
`;

export function verifyArtifacts(job: Job, vars: Vars) {
  const dir = artifactDir(job);
  if (!existsSync(dir)) fail("The DDL artifact directory is missing");
  const targets = new Set<string>();
  for (const name of readdirSync(dir)) {
    const file = inside(dir, name);
    if (!/^ddl_.+\.json$/.test(name) || !statSync(file).isFile()) fail("Unexpected DDL artifact");
    let payload;
    try { payload = JSON.parse(readFileSync(file, "utf8")); } catch { fail(`Malformed DDL payload ${name}`); }
    const ids = Object.entries(vars).filter(([k]) => /^(?:LAKEHOUSE_(?:SOURCE|RAW|TRANSFORM|OUTPUT)|LH_ORCHESTRATION)_ID$/.test(k)).map(([, v]) => v);
    if (!uuid.test(payload.lakehouseId) || !ids.includes(payload.lakehouseId) || targets.has(payload.lakehouseId) || !Array.isArray(payload.ddlOperations)) fail(`Unverified DDL target ${name}`);
    for (const op of payload.ddlOperations) {
      if (!["create", "alter", "delete"].includes(op.operationType) || !Array.isArray(op.statements) || !op.statements.length ||
        op.statements.some((s: unknown) => typeof s !== "string" || !s.trim())) fail("Unsupported DDL operation");
    }
    targets.add(payload.lakehouseId);
  }
  return targets.size;
}

export class Batches {
  private submitted = new Set<string>();
  private finished = new Set<string>();
  private mismatch = false;
  track(line: string) {
    const m = /(Submitted DDL batch|DDL batch completed): lakehouse=(\S+) batch_id=(\S+) state=(\S+)/i.exec(line);
    if (!m) return;
    const key = m[2] + "/" + m[3];
    if (/^Submitted/i.test(m[1])) {
      if (this.submitted.has(key)) this.mismatch = true;
      this.submitted.add(key);
    } else {
      if (!this.submitted.has(key) || this.finished.has(key) || m[4].toLowerCase() !== "success") this.mismatch = true;
      this.finished.add(key);
    }
  }
  verify(count: number) {
    if (this.mismatch || count !== this.submitted.size || this.submitted.size !== this.finished.size)
      fail("Cannot verify all Livy batch IDs and results. Check the submitted batches before retrying.");
  }
}

function diagnostic(job: Job, step: Step, message: string) {
  const match = /(?:^|[\s"'])([^"'\n]+?\.(?:ya?ml|pyi?))(?:[:(]|[,\s]+(?:line|regel)\s+)(\d+)\b/i.exec(message.replace(/^\s*-->\s+/, ""));
  if (!match) return;
  try {
    const path = inside(job.consumer.dir, match[1].trim());
    const line = Number(match[2]);
    if (line > 0 && existsSync(path) && line <= readFileSync(path, "utf8").split("\n").length)
      step.diagnostic = { path, line, message: clean(message) };
  } catch { /* No exact mapping to this snapshot. */ }
}

export interface Events {
  signal: AbortSignal;
  log: (msg: string) => void;
  save: () => void;
}
export async function checkedPython(job: Job, step: Step, events: Events, file: string, args: string[], cwd: string,
  env: Record<string, string>, secrets = new Set<string>(), batches?: Batches) {
  const mask = masker(() => secrets);
  const log: StepLog = { variables: [], issues: [] };
  let first = "", last = "", overflow = false;
  const result = await runCommand({ file, args, display: step.name }, {
    cwd, env, signal: events.signal,
    onLine(line) {
      if (log.variables.length + log.issues.length > 2000) { overflow = true; return; }
      const prev = log.variables.length;
      readLine(line, log, secrets);
      if (prev !== log.variables.length) {
        const output = log.variables.at(-1)!;
        if (output.secret) secrets.add(output.value);
        return;
      }
      if (/GUID_MAP\S*\s*=|##vso\[task\.setsecret|BEGIN .*PRIVATE KEY/i.test(line)) return;
      batches?.track(line);
      const msg = clean(mask(line));
      if (!msg) return;
      if (!step.diagnostic) diagnostic(job, step, msg);
      if ((!first || /^(?:configuration error|errors?[:!])/i.test(first)) &&
          (/\b(?:error|failed|exception)\b/i.test(msg) || /^(?:\w+(?:Error|Exception):|[A-Z]{1,5}\d{2,4}\s)/.test(msg))) first = msg;
      last = msg;
      events.log(msg);
    },
  });
  if (overflow) fail("Too many task messages. Output validation stopped.");
  const issue = log.issues.find(i => i.type === "error");
  if (issue && !step.diagnostic) diagnostic(job, step, clean(mask(issue.text)));
  if (result.code !== 0 || result.error || issue || (log.result && !/^succeeded$/i.test(log.result)))
    fail(`${step.name} (exit ${result.code}): ${clean(mask(result.error || issue?.text || first || last || log.result || "no diagnostic output"))}`);
  return log;
}

export async function executePython(env: NodeJS.ProcessEnv, python: string, job: Job, action: Action, events: Events, workspace?: Workspace) {
  const { step, op, script } = action;
  if (!script) fail("Missing reviewed script");
  if (op === "configure_fabric_environment_libraries.py" || op === "publish_environment_package_to_onelake.py") {
    verifySnapshotWheel(job);
    if (op === "publish_environment_package_to_onelake.py") {
      if (!workspace) fail("No verified source workspace for package upload");
      await workspace.verifyIds(job.vars);
    }
  }
  const actual = { ...job.vars, ...(workspace?.getConnectionBindings() ?? {}) };
  const b = bind(job, action, actual);
  const local = systemEnv(env, inside(job.dir, "tmp"));
  local.PATH = dirname(python) + delimiter + local.PATH;
  for (const [k, v] of Object.entries(job.vars)) {
    if (/^(?:Build\.|System\.(?:Debug|Stage)|Agent\.|Pipeline\.|PUSH_(?:OLD|NEW)_OBJECT_ID|ADO_REPO_NAME)/i.test(k)) local[k.toUpperCase().replace(/\./g, "_")] = v;
  }
  const secrets = new Set<string>();
  for (const audience of b.audiences) {
    const token = await workspace?.token(audience);
    if (!token) fail(`Missing personal ${audience} identity`);
    secrets.add(token);
    b.env[audience === "fabric" ? "ACCESS_TOKEN" : "ONELAKE_STORAGE_TOKEN"] = token;
  }
  const childEnv = { ...local, ...b.env };
  checkSize(childEnv);
  const batches = new Batches();
  const expected = op === "create_update_ddl.py" ? verifyArtifacts(job, job.vars) : 0;
  const log = await checkedPython(job, step, events, python, ["-I", "-B", "-u", "-X", "utf8", "-c", launch, job.central.dir, step.level, op, workspace?.id ?? "", script, ...b.args],
    b.cwd, childEnv, secrets, op === "create_update_ddl.py" ? batches : undefined);
  if (op === "create_update_ddl.py") batches.verify(expected);
  outputs(job, action, log.variables, job.vars, b.env);
  if (op === "get_fabric_ids.py") await workspace!.verifyIds(job.vars);
}
