import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { git } from "./git.js";

/**
 * fabric-cicd (Microsoft's Python package that deploys Fabric items from a repository) first, custom code second: what the
 * package already does for a deploy need (find and replace, ids of other items, connections, which items, folders, orphans),
 * since which version, and what this repository already uses (its version, parameter.yml, config.yml, feature flags) plus
 * the lines of its deploy scripts that do by hand what fabric-cicd does. Checked against the docs of v1.5.0 (2026-12-02).
 */

export const DOCS = "https://microsoft.github.io/fabric-cicd/latest";
export const CHECKED = { version: "1.5.0", on: "2026-12-06" };

export interface Capability {
  /** short name of the feature */
  name: string;
  /** what a team would otherwise write itself */
  need: string;
  /** how fabric-cicd does it: the parameter, function or flag, verbatim */
  how: string;
  /** words a request uses (lower case, Dutch and English) */
  words: string[];
  /** the first version that has it, when the changelog says so */
  since?: string;
  /** docs page under DOCS */
  doc: string;
}

const PARAM = "how_to/parameterization/";
const FLAGS = "how_to/optional_feature/";
const CONFIG = "how_to/config_deployment/";
const TYPES = "reference/item_types/";
const CODE = "reference/code_reference/";

export const CAPABILITIES: Capability[] = [
  { name: "notebook default lakehouse", need: "point a notebook's default (attached) lakehouse to the lakehouse in the target workspace", how: "two find_replace entries, item_type Notebook, file_path \"**/notebook-content.py\": find_value <the lakehouse id in the file> -> replace_value {<ENV>: \"$items.Lakehouse.<LakehouseName>.$id\"}, and find_value <the workspace id in the file> -> replace_value {<ENV>: \"$workspace.$id\"} (use _ALL_ for every environment). $items is the target workspace; $workspace.<Name>... only for another workspace", words: ["default lakehouse", "default_lakehouse", "attached", "gekoppelde lakehouse", "notebook", "lakehouse id", "lakehouse"], doc: PARAM },
  { name: "find_replace", need: "replace a text (an id, a name, a url, a connection string) per environment in item files", how: "parameter.yml find_replace: find_value (literal, or regex with is_regex: \"true\" and capture group 1), replace_value per environment (or _ALL_), ignore_case; filters item_type, item_name, file_path (globs such as \"**/notebook-content.py\")", words: ["find", "replace", "vervang", "vervangen", "zoek", "id", "guid", "per omgeving", "environment", "dev", "tst", "acc", "prd", "string", "url", "connection string", "regex", "notebook", "lakehouse id", "workspace id"], doc: PARAM },
  { name: "key_value_replace", need: "change one value in a JSON or YAML item file (a pipeline activity, a schedule) per environment", how: "parameter.yml key_value_replace: find_key as JSONPath (e.g. $.properties.activities[?(@.name==\"Run Notebook\")].typeProperties.notebookId), replace_value per environment; filters item_type, item_name, file_path; any JSON/YAML content (.schedules too), never .platform", words: ["json", "jsonpath", "yaml", "key", "value", "pipeline", "activity", "activiteit", "schedule", "schema", "property", "eigenschap", "notebookid"], doc: PARAM },
  { name: "dynamic ids ($items, $workspace)", need: "the id of a lakehouse, notebook, warehouse or the workspace in the target environment, or of another workspace", how: "replace_value variables (an item in the target workspace: $items.Lakehouse.lh_sales.$id, never $workspace.Lakehouse...): $workspace.$id, $workspace.$name, $workspace.$name_encoded, $workspace.<Name>.$id, $items.<ItemType>.<ItemName>.$id / $sqlendpoint / $sqlendpointid / $sqlendpointfqdn / $queryserviceuri, $workspace.<Name>.$items.<ItemType>.<ItemName>.$<attr> (find_value: only $workspace)", words: ["id", "ids", "guid", "lakehouse", "warehouse", "sql endpoint", "sqlendpoint", "endpoint", "eventhouse", "query uri", "workspace id", "andere workspace", "other workspace", "cross-workspace", "opzoeken", "look up", "dynamic", "dynamisch"], doc: PARAM },
  { name: "$sqlendpointfqdn", need: "the SQL endpoint host name of a SQL database", how: "$items.SQLDatabase.<Name>.$sqlendpointfqdn", words: ["fqdn", "host", "sql database", "server name"], since: "1.5.0", doc: PARAM },
  { name: "$workspace.$name_encoded", need: "the workspace name in a url", how: "$workspace.$name_encoded (URL-encoded name)", words: ["url", "encoded", "workspace name", "naam"], since: "1.1.0", doc: PARAM },
  { name: "$ENV variables", need: "a value from a pipeline or OS variable (a secret-free setting from the release)", how: "$ENV:<NAME> in replace_value, with feature flag enable_environment_variable_replacement", words: ["env", "variable", "variabele", "pipeline variable", "variable group", "omgevingsvariabele", "environment variable"], doc: PARAM },
  { name: "parameter templates", need: "split a big parameter.yml per team or item", how: "parameter.yml extend: [\"./templates/<file>.yml\"] (same sections)", words: ["template", "split", "opsplitsen", "groot", "extend", "include"], doc: PARAM },
  { name: "spark_pool", need: "a custom Spark pool of an Environment per environment", how: "parameter.yml spark_pool: instance_pool_id, replace_value per environment {type: Capacity|Workspace, name}, item_name", words: ["spark", "pool", "environment", "capacity", "compute"], doc: PARAM },
  { name: "semantic_model_binding", need: "bind a semantic model to its connection per environment after deploy", how: "parameter.yml semantic_model_binding: default.connection_id per environment, models[].semantic_model_name + connection_id (a list is allowed); fail the deploy on a failed binding: enable_strict_semantic_model_binding (1.5.0)", words: ["semantic model", "semantisch model", "dataset", "connection", "verbinding", "binding", "bind", "gateway", "power bi"], doc: PARAM },
  { name: "item filters", need: "deploy only some item types or items, or leave items out", how: "FabricWorkspace(item_type_in_scope=[...]); publish_all_items(item_name_exclude_regex=..., items_to_include=[\"name.Type\"], folder_path_exclude_regex=..., folder_path_to_include=[\"/folder\"]); items_to_include and the folder filters need enable_experimental_features plus enable_items_to_include / enable_exclude_folder / enable_include_folder", words: ["only", "alleen", "exclude", "uitsluiten", "skip", "overslaan", "filter", "include", "selectie", "selective", "folder", "map", "item type", "subset", "niet deployen"], doc: CODE },
  { name: "changed items only", need: "deploy only what changed in git", how: "get_changed_items(repository_directory, git_compare_ref=\"HEAD~1\") passed to items_to_include (flags enable_experimental_features, enable_items_to_include)", words: ["changed", "gewijzigd", "diff", "incremental", "incrementeel", "alleen wijzigingen", "git"], doc: CODE },
  { name: "orphan cleanup", need: "delete items in the workspace that are no longer in the repository", how: "unpublish_all_orphan_items(ws, item_name_exclude_regex=...); Lakehouse, Warehouse, SQLDatabase, Eventhouse, KQLDatabase, CosmosDBDatabase and GraphModel only with enable_<type>_unpublish; past the recycle bin: enable_hard_delete", words: ["delete", "verwijder", "orphan", "opruimen", "cleanup", "clean up", "unpublish", "weg", "removed"], doc: CODE },
  { name: "config deployment", need: "one deploy script with settings per environment", how: "deploy_with_config(\"config.yml\", token_credential=..., environment=...): core (workspace/workspace_id, repository_directory, item_types_in_scope, parameter), publish, unpublish, features, constants; values per environment; config_override; or `fab deploy --config`", words: ["config", "configuratie", "deploy script", "settings", "instellingen", "yaml", "fab deploy", "fabric cli"], doc: CONFIG },
  { name: "workspace folders", need: "keep the workspace folder structure", how: "folders are published by default (disable_workspace_folder_publish switches it off)", words: ["folder", "map", "mappen", "structure", "structuur"], doc: FLAGS },
  { name: "lakehouse shortcuts and definition", need: "deploy lakehouse shortcuts, the full lakehouse or warehouse definition", how: "enable_shortcut_publish (+ shortcut_exclude_regex, continue_on_shortcut_failure); enable_lakehouse_definition_publish; enable_warehouse_definition_publish (1.5.0, SQL project)", words: ["shortcut", "shortcuts", "lakehouse", "warehouse", "definition", "definitie", "sql project", "schema"], doc: FLAGS },
  { name: "semantic model data purge", need: "a semantic model update that needs its data dropped", how: "enable_purge_data (refresh afterwards)", words: ["purge", "refresh", "data", "semantic model"], since: "1.5.0", doc: FLAGS },
  { name: "logging and results", need: "logs, a log file or the API responses of a deploy", how: "change_log_level(\"DEBUG\"); FABRIC_CICD_FILE_LOGGING_ENABLED; configure_external_file_logging(logger); enable_response_collection (ws.responses, DeploymentResult.responses)", words: ["log", "logging", "debug", "response", "result", "resultaat", "output"], doc: CODE },
  { name: "retries and waits", need: "retry Fabric API calls and wait for long operations", how: "built in; FABRIC_CICD_RETRY_API_MAX_DURATION_SECONDS (default 300)", words: ["retry", "opnieuw", "timeout", "wait", "wachten", "429", "throttle"], since: "1.3.0", doc: FLAGS },
  { name: "dependency order", need: "publish items in the right order (lakehouse before notebook, model before report)", how: "built in: publish_all_items orders by dependency", words: ["order", "volgorde", "dependency", "afhankelijkheid", "first", "eerst"], doc: CODE },
  { name: "references inside the workspace", need: "point a pipeline activity, report or notebook to the item in the target workspace", how: "same-workspace references by logical id are re-pointed by fabric-cicd; others (attached lakehouse of a notebook, Refresh Dataflow/Semantic Model activities, byConnection reports) with find_replace/key_value_replace and $items", words: ["reference", "verwijzing", "attached", "default lakehouse", "rebind", "repoint", "koppel", "report"], doc: TYPES },
  { name: "authentication", need: "sign in for the deploy", how: "token_credential is required (1.0.0): AzureCliCredential, AzurePowerShellCredential, ClientSecretCredential (service principal), ManagedIdentityCredential", words: ["auth", "login", "credential", "service principal", "spn", "managed identity", "token"], since: "1.0.0", doc: "how_to/getting_started/" },
  { name: "private link and headers", need: "a private-link workspace or extra HTTP headers", how: "configure_fabric_fqdn(workspace_id); constants EXTRA_HEADERS (1.5.0)", words: ["private link", "fqdn", "header", "headers", "proxy"], doc: CODE },
  { name: "variable library", need: "values per environment inside Fabric items", how: "VariableLibrary items: the active value set follows the environment argument", words: ["variable library", "variabelenbibliotheek", "value set", "waardeset"], doc: TYPES },
];

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}$_.\- ]+/gu, " ");

/** The capabilities for a need, best first: words of the request that a capability names. */
export function matchNeed(need: string, caps: Capability[] = CAPABILITIES): Capability[] {
  const text = ` ${norm(need)} `;
  const scored = caps.map((c, i) => {
    let score = 0;
    for (const w of c.words) if (text.includes(` ${w} `) || (w.length > 4 && text.includes(w))) score += w.includes(" ") ? 3 : 2;
    if (text.includes(c.name.toLowerCase())) score += 5;
    return { c, i, score };
  });
  return scored.filter((x) => x.score > 0).sort((a, b) => b.score - a.score || a.i - b.i).map((x) => x.c);
}

/** "1.4.0" < "1.5.0" */
export function versionBefore(a: string, b: string): boolean {
  const pa = a.split(".").map((x) => parseInt(x, 10) || 0);
  const pb = b.split(".").map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) < (pb[i] ?? 0);
  return false;
}

export interface RepoCicd {
  /** the pinned version and the file that pins it ("1.4.0", "requirements.txt"); a range or no pin: spec only */
  pin?: { version?: string; spec: string; file: string };
  parameterFiles: { file: string; sections: string[] }[];
  configFiles: string[];
  flags: string[];
  /** files that import fabric_cicd */
  scripts: string[];
  /** lines of those scripts (and of the deploy pipelines) that do by hand what fabric-cicd does */
  custom: CustomLine[];
}

const PIN_FILES = /(^|\/)(requirements[^/]*\.txt|pyproject\.toml|setup\.cfg|setup\.py|environment\.ya?ml|Pipfile)$/i;
const PIPE_FILES = /\.(ya?ml)$/i;
const PIN_RE = /fabric[-_]cicd\s*(?:\[[^\]]*\])?\s*(==|>=|~=|<=|>|<|!=)?\s*["']?([0-9][0-9a-z.*]*)?/i;

/** The text of a tracked file, undefined when it cannot be read or is big. */
function read(root: string, file: string): string | undefined {
  try {
    const t = readFileSync(join(root, file), "utf8");
    return t.length > 2_000_000 ? undefined : t;
  } catch {
    return undefined;
  }
}

/** Lines of a deploy script that rewrite item files by hand, and what fabric-cicd has for it. */
export function customLines(text: string): { line: number; text: string; instead: string }[] {
  const out: { line: number; text: string; instead: string }[] = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((l, i) => {
    const t = l.trim();
    if (!t || t.startsWith("#")) return;
    let instead: string | undefined;
    if (/\bre\.sub\(|\.replace\(|\bsed\s+-i\b|-replace\b|\.Replace\(/.test(t)) instead = "parameter.yml find_replace (with $items/$workspace for ids)";
    else if (/json\.(load|dump)s?\(|ConvertFrom-Json|ConvertTo-Json|jsonpath/i.test(t)) instead = "parameter.yml key_value_replace (JSONPath)";
    else if (/\/v1\/workspaces\/[^"']*\/items(\?|["'/]|$)|requests\.(get|post)\([^)]*items/i.test(t)) instead = "$items.<ItemType>.<ItemName>.$id in replace_value";
    else if (/\b(delete|DELETE)\b.*\/items\//.test(t)) instead = "unpublish_all_orphan_items";
    if (instead) out.push({ line: i + 1, text: t.length > 120 ? t.slice(0, 117) + "..." : t, instead });
  });
  return out;
}

export interface CustomLine {
  file: string;
  line: number;
  text: string;
  instead: string;
}

/** Deploy code (a file that uses fabric-cicd) in a change: its added lines that do by hand what fabric-cicd does. */
export function addedCustomLines(path: string, before: string, after: string): CustomLine[] {
  const file = path.replace(/^\//, "");
  const isCode = /\.(py|ipynb|ps1)$/i.test(file) || (/\.ya?ml$/i.test(file) && /pipeline|deploy|release|azure|cicd|cd/i.test(file));
  if (!isCode || !/\bfabric_cicd\b|fabric-cicd/.test(after)) return [];
  const old = new Set(before.split(/\r?\n/).map((l) => l.trim()));
  const lines = after.split(/\r?\n/);
  return customLines(after)
    .filter((c) => !old.has((lines[c.line - 1] ?? "").trim()))
    .map((c) => ({ file, ...c }));
}

/** What this repository does with fabric-cicd now. */
export function scanRepo(root: string): RepoCicd {
  const files = git(root, ["ls-files", "-co", "--exclude-standard"], { allowFail: true }).split(/\r?\n/).filter(Boolean);
  const r: RepoCicd = { parameterFiles: [], configFiles: [], flags: [], scripts: [], custom: [] };
  const flags = new Set<string>();
  for (const f of files) {
    const base = f.split("/").pop() ?? f;
    if (PIN_FILES.test(f) && !r.pin) {
      const t = read(root, f);
      const m = t ? PIN_RE.exec(t) : null;
      if (m) r.pin = { ...(m[1] === "==" && m[2] ? { version: m[2] } : {}), spec: `fabric-cicd${m[1] ?? ""}${m[2] ?? ""}`, file: f };
    }
    if (/^parameter\.ya?ml$/i.test(base)) {
      const t = read(root, f);
      let sections: string[] = [];
      try {
        const y = parseYaml(t ?? "") as Record<string, unknown> | null;
        sections = y && typeof y === "object" ? Object.keys(y) : [];
      } catch {
        sections = ["(not valid YAML)"];
      }
      r.parameterFiles.push({ file: f, sections });
    }
    if (/\.ya?ml$/i.test(base)) {
      const t = read(root, f);
      if (t && /^core:\s*$/m.test(t) && /repository_directory/.test(t)) {
        r.configFiles.push(f);
        try {
          const y = parseYaml(t) as { features?: unknown };
          const fs = y?.features;
          const list = Array.isArray(fs) ? fs : fs && typeof fs === "object" ? Object.values(fs).flat() : [];
          for (const x of list) if (typeof x === "string") flags.add(x);
        } catch {
          /* a config file that does not parse: its flags are not listed */
        }
      }
    }
    if (/\.(py|ipynb|ps1)$/i.test(base) || (PIPE_FILES.test(base) && /pipeline|deploy|release|azure|cicd|cd/i.test(f))) {
      const t = read(root, f);
      if (!t) continue;
      const uses = /\bfabric_cicd\b|fabric-cicd/.test(t);
      if (!uses) continue;
      if (/\.(py|ipynb)$/i.test(base) && /\bfabric_cicd\b/.test(t)) r.scripts.push(f);
      for (const m of t.matchAll(/append_feature_flag\(\s*["']([a-z_]+)["']/g)) flags.add(m[1]);
      for (const m of t.matchAll(/FeatureFlag\.([A-Z_]+)/g)) flags.add(m[1].toLowerCase());
      for (const c of customLines(t)) r.custom.push({ file: f, ...c });
    }
  }
  r.flags = [...flags].sort();
  return r;
}

/** The answer of `dpek fabric cicd [--need "..."]`. */
export function cicdReport(repo: RepoCicd | undefined, need?: string): string {
  const L: string[] = [];
  const v = repo?.pin?.version;
  if (need) {
    const hits = matchNeed(need).slice(0, 4);
    if (!hits.length) L.push(`fabric-cicd: nothing in the map for "${need}"; check ${DOCS}/ (parameterization, optional features, item types) before custom code`);
    else {
      L.push(`fabric-cicd for "${need}" (use this before custom code):`);
      for (const c of hits) {
        const old = c.since && v && versionBefore(v, c.since) ? `; needs ${c.since}, the repo pins ${v}: raise the pin` : c.since ? `; since ${c.since}` : "";
        L.push(`- ${c.name}: ${c.how}${old} (${DOCS}/${c.doc})`);
      }
    }
  } else {
    L.push(`fabric-cicd does (checked against ${CHECKED.version}, ${CHECKED.on}); details: dpek fabric cicd --need "<what>":`);
    for (const c of CAPABILITIES) L.push(`- ${c.name}: ${c.need}`);
  }
  if (repo) {
    L.push("");
    L.push(`this repository: ${repo.pin ? `${repo.pin.spec} (${repo.pin.file})` : "fabric-cicd not pinned in a requirements file"}${repo.scripts.length ? `; deploy scripts: ${repo.scripts.join(", ")}` : ""}`);
    L.push(repo.parameterFiles.length ? `parameter.yml: ${repo.parameterFiles.map((p) => `${p.file} (${p.sections.join(", ") || "empty"})`).join("; ")}` : "parameter.yml: none yet (fabric-cicd reads it next to the item folders)");
    if (repo.configFiles.length) L.push(`config.yml (deploy_with_config): ${repo.configFiles.join(", ")}`);
    if (v && versionBefore(v, CHECKED.version)) L.push(`the docs (latest) describe ${CHECKED.version}; the repo pins ${v}: a feature from a later version needs a higher pin (changelog: ${DOCS}/changelog/)`);
    if (repo.flags.length) L.push(`feature flags: ${repo.flags.join(", ")}`);
    if (repo.custom.length) {
      L.push(`done by hand in the deploy code (fabric-cicd has it; move it unless the docs say it cannot):`);
      for (const c of repo.custom.slice(0, 8)) L.push(`- ${c.file}:${c.line} ${c.text} -> ${c.instead}`);
      if (repo.custom.length > 8) L.push(`- and ${repo.custom.length - 8} more`);
    }
  }
  L.push("");
  L.push("Rule: fabric-cicd first; custom code only for what it cannot do, with the reason (doc link and version) in the PR.");
  return L.join("\n");
}
