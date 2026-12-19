// Terraform in a repository, read from its files only: no login, no terraform, no network. `dpek tf where` and the guards
// (an agent never completes a PR or starts an apply pipeline of a Terraform repository) ask this module.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { parse as parseYaml } from "yaml";

/** Folders that hold infrastructure code: a *.tf file in one of these (or at the top) makes a Terraform repository. */
const INFRA_DIR = /^(infra|infrastructure|terraform|tf|iac|deploy|deployment|platform|environments?|envs?|modules?|stacks?)$/i;
const SKIP_DIR = new Set([".git", ".terraform", "node_modules", ".venv", "venv", "__pycache__", "dist", "build", ".dpek", "target"]);
/** How deep the walk looks for *.tf and pipeline files: deep enough for infra/envs/dev/main.tf, small enough to stay fast. */
const MAX_DEPTH = 5;
const MAX_FILES = 4000;

const slash = (p: string) => p.replace(/\\/g, "/");

function readText(file: string): string {
  try {
    return readFileSync(file, "utf8").replace(/^﻿/, "").replace(/\r\n/g, "\n");
  } catch {
    return "";
  }
}

/** Every file under `root` up to MAX_DEPTH folders deep (relative, forward slashes), without .git, .terraform and the like. */
export function repoFiles(root: string, depth = MAX_DEPTH): string[] {
  const out: string[] = [];
  const walk = (dir: string, level: number) => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const n of names.sort((a, b) => a.localeCompare(b))) {
      if (out.length >= MAX_FILES) return;
      if (SKIP_DIR.has(n)) continue;
      const p = join(dir, n);
      let st;
      try {
        st = statSync(p);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (level < depth && !(n.startsWith(".") && n !== ".azure-pipelines" && n !== ".pipelines")) walk(p, level + 1);
      } else out.push(slash(relative(root, p)));
    }
  };
  walk(root, 0);
  return out;
}

const isTf = (f: string) => /\.tf(\.json)?$/i.test(f);
const isYaml = (f: string) => /\.ya?ml$/i.test(f);

/** The commands a Terraform step can run: from a TerraformTask's `command` input or a script line. */
export type TfCommand = "init" | "plan" | "apply" | "destroy" | "validate" | "fmt" | "import" | "state" | "show" | "output" | "other";

export interface TfStep {
  file: string;
  /** the stage (or job) the step runs in: its displayName or name */
  stage: string;
  command: TfCommand;
  /** a script line with -auto-approve, or an apply step (TerraformTask applies without asking) */
  autoApprove: boolean;
  /** the stage or job is a deployment job with `environment:` (a place for an approval) */
  environment?: string;
  /** the service connection the step signs in with (a name, never a secret) */
  serviceConnection?: string;
}

const SCRIPT_KEYS = ["script", "bash", "pwsh", "powershell", "inlineScript"];
/** The inputs of TerraformTask (and its forks) that name a service connection. */
const CONNECTION_KEYS = /^(environmentServiceNameAzureRM|environmentServiceName|backendServiceArm|backendAzureRmServiceConnection|azureSubscription|serviceConnection|connectedServiceNameARM|connectedServiceName|ensureBackend)$/;
const TF_BIN = /(?:^|[\s;&|(/\\'"])(?:terraform|tofu|terragrunt)(?:\.exe)?(?:\s+-chdir=\S+)?\s+(?:run-all\s+)?([a-z-]+)/gi;

function commandOf(word: string): TfCommand {
  const w = word.toLowerCase();
  if (["init", "plan", "apply", "destroy", "validate", "fmt", "import", "state", "show", "output"].includes(w)) return w as TfCommand;
  return "other";
}

/** The Terraform commands a script line runs (terraform, tofu or terragrunt). */
export function scriptCommands(text: string): { command: TfCommand; autoApprove: boolean }[] {
  const out: { command: TfCommand; autoApprove: boolean }[] = [];
  for (const line of text.split("\n")) {
    for (const m of line.matchAll(TF_BIN)) {
      let command = commandOf(m[1]);
      if (command === "apply" && /\s-destroy\b/.test(line)) command = "destroy";
      if (command === "plan" && /\s-destroy\b/.test(line)) command = "plan";
      out.push({ command, autoApprove: /-auto-approve\b/.test(line) });
    }
  }
  return out;
}

/** A TerraformTask step: `task: TerraformTaskV4@4` (or TerraformCLI, TerraformInstaller is no command). */
function taskCommand(step: Record<string, unknown>): TfCommand | undefined {
  const task = typeof step.task === "string" ? step.task : "";
  if (!/terraform|tofu|terragrunt/i.test(task) || /installer/i.test(task)) return undefined;
  const inputs = (step.inputs ?? {}) as Record<string, unknown>;
  const cmd = String(inputs.command ?? inputs.Command ?? "").trim();
  if (cmd === "custom") {
    const custom = String(inputs.customCommand ?? inputs.commandOptions ?? "");
    return commandOf(custom.split(/\s+/)[0] ?? "");
  }
  if (/destroy/i.test(String(inputs.commandOptions ?? "")) && cmd === "apply") return "destroy";
  return cmd ? commandOf(cmd) : "other";
}

function connectionOf(step: Record<string, unknown>): string | undefined {
  const inputs = { ...(step.inputs ?? {}) } as Record<string, unknown>;
  for (const [k, v] of Object.entries(inputs)) if (CONNECTION_KEYS.test(k) && typeof v === "string" && v.trim() && k !== "ensureBackend") return v.trim();
  return undefined;
}

/** The Terraform steps of one pipeline YAML text, with the stage each runs in. An unreadable YAML falls back to its script lines. */
export function terraformSteps(file: string, text: string): TfStep[] {
  const out: TfStep[] = [];
  let doc: unknown;
  try {
    doc = parseYaml(text, { strict: false, uniqueKeys: false });
  } catch {
    doc = undefined;
  }
  if (!doc || typeof doc !== "object") {
    for (const c of scriptCommands(text)) out.push({ file, stage: "", ...c });
    return out;
  }
  const walk = (node: unknown, stage: string, env: string | undefined) => {
    if (Array.isArray(node)) {
      for (const n of node) walk(n, stage, env);
      return;
    }
    if (!node || typeof node !== "object") return;
    const o = node as Record<string, unknown>;
    let here = stage;
    let hereEnv = env;
    if (typeof o.stage === "string") here = String(o.displayName ?? o.stage);
    else if ((typeof o.job === "string" || typeof o.deployment === "string") && !stage) here = String(o.displayName ?? o.job ?? o.deployment);
    if (o.environment !== undefined && (typeof o.deployment === "string" || typeof o.stage === "string" || typeof o.job === "string")) {
      const e = o.environment;
      hereEnv = typeof e === "string" ? e : typeof (e as { name?: unknown })?.name === "string" ? String((e as { name: string }).name) : "ja";
    }
    const cmd = taskCommand(o);
    if (cmd) out.push({ file, stage: here, command: cmd, autoApprove: cmd === "apply" || cmd === "destroy", environment: hereEnv, serviceConnection: connectionOf(o) });
    for (const k of SCRIPT_KEYS) {
      if (typeof o[k] === "string") for (const c of scriptCommands(o[k] as string)) out.push({ file, stage: here, environment: hereEnv, ...c });
    }
    if (o.task && typeof o.inputs === "object" && o.inputs) {
      const inputs = o.inputs as Record<string, unknown>;
      for (const k of ["script", "inlineScript", "Inline"]) if (typeof inputs[k] === "string" && !cmd) for (const c of scriptCommands(inputs[k] as string)) out.push({ file, stage: here, environment: hereEnv, serviceConnection: connectionOf(o), ...c });
    }
    for (const [k, v] of Object.entries(o)) if (k !== "inputs" && typeof v === "object") walk(v, here, hereEnv);
  };
  walk(doc, "", undefined);
  return out;
}

/** A YAML file that is a pipeline (steps, jobs or stages at its top, or a template with them). */
const looksLikePipeline = (text: string) => /^(\s*-\s*)?(steps|jobs|stages|trigger|pr|extends|pool|resources)\s*:/m.test(text);

export interface TfPipeline {
  file: string;
  steps: TfStep[];
  /** the stages with an apply or destroy step */
  applies: string[];
  destroys: string[];
}

/** The pipeline YAML files of the repository that run Terraform, each with its Terraform steps. */
export function terraformPipelines(root: string, files = repoFiles(root)): TfPipeline[] {
  const out: TfPipeline[] = [];
  for (const f of files.filter(isYaml)) {
    const text = readText(join(root, f));
    if (!/terraform|tofu|terragrunt/i.test(text) || !looksLikePipeline(text)) continue;
    const steps = terraformSteps(f, text);
    if (!steps.length) continue;
    out.push(pipelineOf(f, steps));
  }
  return out;
}

export function pipelineOf(file: string, steps: TfStep[]): TfPipeline {
  const stagesWith = (c: TfCommand) => [...new Set(steps.filter((s) => s.command === c).map((s) => s.stage || "(geen stage)"))];
  return { file, steps, applies: stagesWith("apply"), destroys: stagesWith("destroy") };
}

/**
 * A Terraform repository: a *.tf file at the top or in an infra folder (infra/, terraform/, envs/, ...), or a pipeline
 * with a Terraform step. Read from the files; false outside a folder that can be read.
 */
export function isTerraformRepo(root: string | undefined): boolean {
  if (!root || !existsSync(root)) return false;
  const files = repoFiles(root);
  if (files.some((f) => isTf(f) && (!f.includes("/") || f.split("/").slice(0, -1).some((d) => INFRA_DIR.test(d))))) return true;
  return terraformPipelines(root, files).length > 0;
}

// ---- where: the facts of `dpek tf where` -------------------------------------------------------------------------

export interface Backend {
  /** the file it comes from (a backend block, a *.tfbackend, a pipeline step) */
  file: string;
  env?: string;
  storageAccount?: string;
  container?: string;
  key?: string;
  resourceGroup?: string;
  subscription?: string;
  /** "Entra-login" (use_azuread_auth), "account key" (access_key or ARM_ACCESS_KEY), else undefined */
  login?: string;
  type: string;
}

export interface WhereFacts {
  repo: string;
  folders: string[];
  requiredVersion: string[];
  providers: { name: string; version: string; source: string }[];
  backends: Backend[];
  environments: string[];
  subscriptions: { id: string; file: string }[];
  pipelines: TfPipeline[];
}

/** `key = "value"` pairs of an HCL text, top level and inside blocks alike (enough for backends and providers). */
function hclPairs(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of text.matchAll(/^\s*([A-Za-z_][\w-]*)\s*=\s*("([^"\n]*)"|true|false)/gm)) out[m[1]] = m[3] ?? m[2];
  return out;
}

/** The body of each `<kind> "<label>" {` block, braces counted (no HCL parser: a block body as text). */
export function hclBlocks(text: string, kind: string): { label: string; body: string }[] {
  const out: { label: string; body: string }[] = [];
  const re = new RegExp(`(^|\\n)\\s*${kind}\\s+"([^"]+)"\\s*(?:"[^"]*"\\s*)?\\{`, "g");
  for (const m of text.matchAll(re)) {
    let depth = 1;
    let i = (m.index ?? 0) + m[0].length;
    const start = i;
    for (; i < text.length && depth > 0; i++) {
      if (text[i] === "{") depth++;
      else if (text[i] === "}") depth--;
    }
    out.push({ label: m[2], body: text.slice(start, i - 1) });
  }
  return out;
}

const ENV_WORD = /(?:^|[^a-z0-9])(dev|develop|development|tst|test|acc|acceptance|acceptatie|uat|stg|staging|prd|prod|production|productie|sandbox|sbx)(?:[^a-z0-9]|$)/i;

/** The environment a file name or a stage says (dev, acc, prd, ...), as written; undefined when it says none. */
export function envOf(name: string): string | undefined {
  const m = ENV_WORD.exec(name.replace(/\.(tfbackend|tfvars|hcl|ya?ml|tf)$/i, ""));
  return m ? m[1].toLowerCase() : undefined;
}

function backendFrom(file: string, pairs: Record<string, string>, type: string, env?: string): Backend {
  const login = pairs.use_azuread_auth === "true" ? "Entra-login" : pairs.access_key !== undefined || pairs.sas_token !== undefined ? "account key" : pairs.use_msi === "true" || pairs.use_oidc === "true" ? "identiteit (OIDC/MSI)" : undefined;
  return {
    file,
    env,
    type,
    storageAccount: pairs.storage_account_name,
    container: pairs.container_name,
    key: pairs.key,
    resourceGroup: pairs.resource_group_name,
    subscription: pairs.subscription_id,
    login,
  };
}

/** The backends of a pipeline's TerraformTask init steps (backendAzureRm* inputs) and `-backend-config=` flags. */
function pipelineBackends(file: string, text: string): Backend[] {
  const out: Backend[] = [];
  let doc: unknown;
  try {
    doc = parseYaml(text, { strict: false, uniqueKeys: false });
  } catch {
    return out;
  }
  const walk = (node: unknown, stage: string) => {
    if (Array.isArray(node)) return void node.forEach((n) => walk(n, stage));
    if (!node || typeof node !== "object") return;
    const o = node as Record<string, unknown>;
    const here = typeof o.stage === "string" ? String(o.displayName ?? o.stage) : stage;
    const inputs = o.inputs as Record<string, unknown> | undefined;
    if (typeof o.task === "string" && /terraform/i.test(o.task) && inputs && (inputs.backendAzureRmStorageAccountName || inputs.backendAzureRmContainerName)) {
      const s = (k: string) => (typeof inputs[k] === "string" ? (inputs[k] as string) : undefined);
      out.push({ file, env: envOf(here) ?? envOf(s("backendAzureRmKey") ?? ""), type: "azurerm", storageAccount: s("backendAzureRmStorageAccountName"), container: s("backendAzureRmContainerName"), key: s("backendAzureRmKey"), resourceGroup: s("backendAzureRmResourceGroupName"), login: s("backendAzureRmUseEntraIdForAuthentication") === "true" ? "Entra-login" : undefined });
    }
    for (const [k, v] of Object.entries(o)) if (typeof v === "object") walk(v, here);
  };
  walk(doc, "");
  return out;
}

/** Where the Terraform of this repository is, read from its files: folders, versions, providers, state, environments, pipelines. */
export function whereFacts(root: string, repoName?: string): WhereFacts {
  const files = repoFiles(root);
  const tfFiles = files.filter(isTf);
  const folders = [...new Set(tfFiles.map((f) => (f.includes("/") ? f.slice(0, f.lastIndexOf("/")) : ".")))].sort((a, b) => a.localeCompare(b));
  const requiredVersion = new Set<string>();
  const backends: Backend[] = [];
  const subscriptions: { id: string; file: string }[] = [];
  const envs = new Set<string>();
  for (const f of tfFiles) {
    const text = readText(join(root, f));
    for (const m of text.matchAll(/required_version\s*=\s*"([^"]+)"/g)) requiredVersion.add(m[1]);
    for (const b of hclBlocks(text, "backend")) backends.push(backendFrom(f, hclPairs(b.body), b.label, envOf(f)));
    for (const p of hclBlocks(text, "provider")) {
      const id = hclPairs(p.body).subscription_id;
      if (id && /^[0-9a-f-]{36}$/i.test(id)) subscriptions.push({ id, file: f });
    }
    const e = f.split("/").slice(0, -1).map(envOf).find(Boolean);
    if (e) envs.add(e);
  }
  for (const f of files.filter((x) => /\.tfbackend$/i.test(x) || /(^|\/)backend[^/]*\.(hcl|conf)$/i.test(x))) {
    const env = envOf(basename(f)) ?? f.split("/").slice(0, -1).map(envOf).find(Boolean);
    backends.push(backendFrom(f, hclPairs(readText(join(root, f))), "azurerm", env));
    if (env) envs.add(env);
  }
  // tfvars files that git tracks name the environments too (their values are not read here)
  for (const f of files.filter((x) => /\.tfvars$/i.test(x))) {
    const e = envOf(basename(f));
    if (e) envs.add(e);
    const id = hclPairs(readText(join(root, f))).subscription_id;
    if (id && /^[0-9a-f-]{36}$/i.test(id)) subscriptions.push({ id, file: f });
  }
  const pipelines = terraformPipelines(root, files);
  for (const p of pipelines) {
    backends.push(...pipelineBackends(p.file, readText(join(root, p.file))));
    for (const s of p.steps) {
      const e = envOf(s.stage);
      if (e) envs.add(e);
    }
  }
  for (const b of backends) if (b.subscription && /^[0-9a-f-]{36}$/i.test(b.subscription)) subscriptions.push({ id: b.subscription, file: b.file });
  return {
    repo: repoName ?? basename(root),
    folders,
    requiredVersion: [...requiredVersion],
    providers: lockProviders(root, files),
    backends,
    environments: [...envs].sort(envOrder),
    subscriptions: subscriptions.filter((s, i, a) => a.findIndex((x) => x.id === s.id) === i),
    pipelines,
  };
}

const ORDER = ["sandbox", "sbx", "dev", "develop", "development", "tst", "test", "stg", "staging", "acc", "acceptance", "acceptatie", "uat", "prd", "prod", "production", "productie"];
const envOrder = (a: string, b: string) => ORDER.indexOf(a) - ORDER.indexOf(b);

/** The providers of every `.terraform.lock.hcl`: name, the exact version it holds, and its source. */
export function lockProviders(root: string, files = repoFiles(root)): { name: string; version: string; source: string }[] {
  const out: { name: string; version: string; source: string }[] = [];
  for (const f of files.filter((x) => basename(x) === ".terraform.lock.hcl")) {
    for (const b of hclBlocks(readText(join(root, f)), "provider")) {
      const version = hclPairs(b.body).version ?? "?";
      const name = b.label.split("/").pop() ?? b.label;
      if (!out.some((x) => x.source === b.label && x.version === version)) out.push({ name, version, source: b.label });
    }
  }
  return out;
}

/** "azurerm 4.1.0" -> "azurerm 4.x": the major version, as a reader cares about it. */
const major = (v: string) => (/^\d+/.test(v) ? `${/^\d+/.exec(v)![0]}.x` : v);

/** The answer of `dpek tf where` without a name, in Dutch, short. */
export function formatWhere(w: WhereFacts): string {
  const l: string[] = [];
  if (!w.folders.length && !w.pipelines.length) return `Repo ${w.repo}: geen Terraform gevonden (geen *.tf-bestanden en geen pipeline met een Terraform-stap). Alleen bestanden gelezen, geen login.`;
  l.push(`Repo ${w.repo} · map ${w.folders.length ? w.folders.slice(0, 4).join(", ") + (w.folders.length > 4 ? ` en ${w.folders.length - 4} meer` : "") : "(geen *.tf)"} · Terraform ${w.requiredVersion.length ? w.requiredVersion.join(", ") : "versie niet vastgelegd (required_version ontbreekt)"}`);
  l.push(`Providers: ${w.providers.length ? w.providers.map((p) => `${p.name} ${major(p.version)}`).join(", ") + " (uit de lock file)" : "geen lock file gevonden (.terraform.lock.hcl)"}`);
  const shown = w.backends.filter((b) => b.storageAccount || b.container || b.key);
  if (!shown.length) l.push(`State: ${w.backends.length ? `backend "${w.backends[0].type}" zonder vaste waarden in de bestanden (komen uit de pipeline of -backend-config)` : "geen backend gevonden (lokale state?)"}`);
  for (const b of shown.slice(0, 6)) l.push(`State${b.env ? ` ${b.env}` : ""}: ${[b.storageAccount ?? "?", b.container ?? "?", b.key ?? "?"].join(" / ")}${b.login ? ` (${b.login})` : ""}  [${b.file}]`);
  if (w.subscriptions.length) l.push(`Subscription in de bestanden: ${w.subscriptions.map((s) => `${s.id} (${s.file})`).join(", ")}`);
  l.push(`Omgevingen: ${w.environments.length ? w.environments.join(", ") : "geen gevonden in de bestandsnamen"}`);
  if (!w.pipelines.length) l.push("Toegepast door: geen pipeline-YAML met een Terraform-stap in deze repo (staat de pipeline in een andere repo?)");
  for (const p of w.pipelines.slice(0, 4)) {
    const apply = p.applies.length ? `apply in stage ${p.applies.join(", ")}` : "geen apply-stap";
    const destroy = p.destroys.length ? `; DESTROY in stage ${p.destroys.join(", ")}` : "";
    const env = p.steps.some((s) => (s.command === "apply" || s.command === "destroy") && s.environment) ? "" : p.applies.length ? " (geen environment: gevonden, dus geen goedkeuring in de YAML)" : "";
    l.push(`Pipeline ${p.file}: ${apply}${destroy}${env}`);
  }
  l.push("Alleen bestanden gelezen: geen login, geen terraform. Goedkeuringen op de omgeving zelf: niet opgezocht.");
  return l.join("\n");
}

// ---- where <name>: across this repository and the local clones ------------------------------------------------------

export interface NameHit {
  repo: string;
  file: string;
  line: number;
  /** the Terraform address or block the line belongs to, when it is one */
  what: string;
}

/** The files a name is searched in: Terraform, variables files git tracks, backends, pipeline YAML. */
const SEARCHED = /\.(tf|tf\.json|tfvars|tfbackend|hcl|ya?ml)$/i;

/** Where `name` occurs in the Terraform and pipeline files of one clone: file, line and the block it is in. Values are not shown. */
export function findName(repo: string, root: string, name: string, max = 40): NameHit[] {
  const out: NameHit[] = [];
  const needle = name.toLowerCase();
  for (const f of repoFiles(root).filter((x) => SEARCHED.test(x) && !/\.tfstate/i.test(x) && basename(x) !== ".terraform.lock.hcl")) {
    const lines = readText(join(root, f)).split("\n");
    let block = "";
    for (let i = 0; i < lines.length && out.length < max; i++) {
      const b = /^\s*(resource|data|module)\s+"([^"]+)"(?:\s+"([^"]+)")?/.exec(lines[i]);
      if (b) block = b[1] === "module" ? `module.${b[2]}` : `${b[1] === "data" ? "data." : ""}${b[2]}.${b[3] ?? ""}`;
      else if (/^\S/.test(lines[i]) && !/^\s*[}#]/.test(lines[i]) && !isYaml(f)) block = "";
      if (lines[i].toLowerCase().includes(needle)) out.push({ repo, file: f, line: i + 1, what: isYaml(f) ? "pipeline" : block || "-" });
    }
  }
  return out;
}

export function formatNameHits(name: string, hits: NameHit[], searched: number, pipelines: Map<string, TfPipeline[]>): string {
  const repos = [...new Set(hits.map((h) => h.repo))];
  if (!hits.length) return `'${name}' niet gevonden in ${searched} repo('s) op deze pc (Terraform- en pipeline-bestanden; alleen bestanden gelezen, geen login).`;
  const l = [`'${name}' gevonden in ${repos.length} repo('s) (alleen bestanden gelezen, geen login)`];
  for (const h of hits.slice(0, 20)) l.push(` ${h.repo}  ${h.file}:${h.line}  ${h.what}`);
  if (hits.length > 20) l.push(` ... en ${hits.length - 20} meer`);
  for (const r of repos) {
    const p = pipelines.get(r) ?? [];
    const apply = p.filter((x) => x.applies.length);
    if (apply.length) l.push(`Toegepast in ${r} door: ${apply.map((x) => `${x.file} (stage ${x.applies.join(", ")})`).join("; ")}, goedkeuring: niet opgezocht`);
  }
  return l.join("\n");
}

// ---- review: pipeline YAML of an infra repository is always high risk ------------------------------------------------

/** What a change to a pipeline YAML of an infra repository does to the guards around apply: each a line for the review. */
export function pipelineRisk(before: string, after: string): string[] {
  const out: string[] = [];
  const count = (t: string, re: RegExp) => (t.match(re) ?? []).length;
  if (count(after, /^\s*environment\s*:/gm) < count(before, /^\s*environment\s*:/gm)) out.push("environment: weggehaald (daar hangt de goedkeuring aan)");
  if (count(after, /-auto-approve\b/g) > count(before, /-auto-approve\b/g)) out.push("-auto-approve toegevoegd (apply zonder te vragen)");
  const conns = (t: string) => new Set([...t.matchAll(/^\s*(environmentServiceNameAzureRM|environmentServiceName|backendServiceArm|azureSubscription|serviceConnection|connectedServiceNameARM|connectedServiceName)\s*:\s*['"]?([^'"\n#]+)/gm)].map((m) => m[2].trim()));
  const was = conns(before);
  const now = [...conns(after)].filter((c) => !was.has(c));
  if (now.length) out.push(`andere service connection: ${now.join(", ")}`);
  const destroys = (t: string) => count(t, /\bcommand\s*:\s*['"]?destroy\b|\b(?:terraform|tofu|terragrunt)(?:\.exe)?\s+(?:-chdir=\S+\s+)?destroy\b|\s-destroy\b/g);
  if (destroys(after) > destroys(before)) out.push("destroy-stap toegevoegd");
  const applies = (t: string) => count(t, /\bcommand\s*:\s*['"]?apply\b|\b(?:terraform|tofu|terragrunt)(?:\.exe)?\s+(?:-chdir=\S+\s+)?apply\b/g);
  if (applies(after) > applies(before)) out.push("apply-stap toegevoegd");
  if (/^\s*(condition|dependsOn)\s*:/m.test(after) && after.match(/^\s*(condition|dependsOn)\s*:.*$/gm)?.join("\n") !== before.match(/^\s*(condition|dependsOn)\s*:.*$/gm)?.join("\n")) out.push("condition of dependsOn gewijzigd (wanneer de apply draait)");
  return out;
}

/** A YAML file of a change that is a pipeline of an infra repository: Terraform in it, or the repository is a Terraform repository. */
export function isInfraPipelineYaml(path: string, before: string, after: string, infraRepo: boolean): boolean {
  if (!isYaml(path)) return false;
  const text = `${before}\n${after}`;
  if (!looksLikePipeline(text)) return false;
  return infraRepo || /terraform|tofu|terragrunt/i.test(text);
}
