// dpek's own routes to an apply, closed for an agent. In a Terraform repository merging is applying (the pipeline applies
// what was merged), so an agent never completes or auto-completes a pull request there; a pipeline with an apply or destroy
// step starts for an agent only with --allow-apply (the agent asks the user first, every time; opencode asks for that flag
// itself); and an agent never passes parameters to a Terraform pipeline. A person at a terminal is never stopped here.
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { AdoClient } from "./ado.js";
import type { Ctx } from "./context.js";
import { DpekError } from "./errors.js";
import { remoteUrl } from "./git.js";
import { adoKey, localRepos } from "./repoPicker.js";
import { isTerraformRepo, pipelineOf, scriptCommands, terraformSteps, type TfPipeline } from "./tfRepo.js";
import { trace } from "./trace.js";

/** The flag an agent adds after the user said yes to this one start of an apply pipeline. */
export const ALLOW_APPLY = "--allow-apply";

/** The refusal of an agent's PR completion in a Terraform repository: the command for the user to run themselves. */
export function refuseAgentComplete(root: string | undefined, pr: number, auto: boolean): void {
  if (!trace.agent || !isTerraformRepo(root)) return;
  throw new DpekError(
    `PR !${pr} niet ${auto ? "op auto-complete gezet" : "afgerond"}: dit is een Terraform-repository en mergen is toepassen (de pipeline past toe wat gemerged is). Alleen een mens rondt hier een PR af, ook niet met auto-complete. Laat de gebruiker het zelf doen in Azure DevOps of in de eigen terminal: dpek pr complete --pr ${pr}${auto ? " --auto" : ""}`,
  );
}

const readText = (f: string): string | undefined => {
  try {
    return readFileSync(f, "utf8").replace(/^﻿/, "").replace(/\r\n/g, "\n");
  } catch {
    return undefined;
  }
};

/** A pipeline YAML read as far as this clone allows: its Terraform steps, plus what could not be followed. */
export interface TfPipelineRead extends TfPipeline {
  /** what was not read: a template in another repository (`x.yml@repo`), a missing local template, a script file, deeper templates */
  unresolved: string[];
}

const TEMPLATE = /^\s*-?\s*(?:extends\s*:\s*)?template\s*:\s*['"]?([^'"\s#]+)['"]?\s*(?:#.*)?$/gm;
/** A step that runs a script file (AzureCLI scriptPath, PowerShell filePath, `bash scripts/x.sh`): its text is read too. */
const SCRIPT_FILE = /^\s*-?\s*(?:scriptPath|filePath)\s*:\s*['"]?([^'"\s#]+)['"]?/gm;
const SCRIPT_RUN = /(?:^|\s)(?:bash|sh|pwsh|powershell(?:\.exe)?|\.)\s+(?:-File\s+)?['"]?((?:\.{1,2}\/|\$\(System\.DefaultWorkingDirectory\)\/)?[\w./-]+\.(?:sh|ps1))['"]?/g;
const TEMPLATE_DEPTH = 4;

/**
 * The Terraform steps of a pipeline YAML in this clone and of the templates it names, followed up to four levels. A template
 * in another repository (`@repo`), a template that is not in this clone, and a deeper level are named in `unresolved`;
 * a script file the YAML runs is read and its terraform lines count as steps (an unreadable one is unresolved).
 */
export function pipelineAt(root: string, yamlPath: string): TfPipelineRead | undefined {
  const rel = yamlPath.replace(/^[\\/]+/, "");
  const file = resolve(root, rel);
  const text = readText(file);
  if (text === undefined) return undefined;
  const steps = terraformSteps(rel, text);
  const unresolved: string[] = [];
  const seen = new Set<string>([file]);
  const follow = (from: string, body: string, depth: number) => {
    for (const m of body.matchAll(SCRIPT_FILE)) script(from, m[1]);
    for (const m of body.matchAll(SCRIPT_RUN)) script(from, m[1]);
    for (const m of body.matchAll(TEMPLATE)) {
      const name = m[1];
      if (name.includes("@") && !/@self$/i.test(name)) {
        unresolved.push(`template ${name} (in een andere repository)`);
        continue;
      }
      const local = name.replace(/@self$/i, "");
      const t = local.startsWith("/") ? join(root, local) : resolve(dirname(from), local);
      if (seen.has(t)) continue;
      seen.add(t);
      const tt = existsSync(t) ? readText(t) : undefined;
      if (tt === undefined) {
        unresolved.push(`template ${name} (niet in deze clone)`);
        continue;
      }
      if (depth >= TEMPLATE_DEPTH) {
        unresolved.push(`template ${name} (dieper dan ${TEMPLATE_DEPTH} niveaus)`);
        continue;
      }
      steps.push(...terraformSteps(local, tt));
      follow(t, tt, depth + 1);
    }
  };
  const script = (from: string, name: string) => {
    if (/\$\(|\$\{/.test(name.replace(/^\$\(System\.DefaultWorkingDirectory\)\//, ""))) {
      unresolved.push(`scriptbestand ${name} (pad met een variabele)`);
      return;
    }
    const clean = name.replace(/^\$\(System\.DefaultWorkingDirectory\)\//, "");
    const cands = [resolve(root, clean), resolve(dirname(from), clean)];
    const f = cands.find((c) => existsSync(c));
    if (!f) {
      unresolved.push(`scriptbestand ${name} (niet in deze clone)`);
      return;
    }
    if (seen.has(f)) return;
    seen.add(f);
    const st = readText(f) ?? "";
    for (const c of scriptCommands(st)) steps.push({ file: clean, stage: "(scriptbestand)", ...c });
  };
  follow(file, text, 1);
  return { ...pipelineOf(rel, steps), unresolved };
}

export interface TfPipelineFacts {
  /** the pipeline runs Terraform: its YAML says so, it belongs to a Terraform repository, or what it is cannot be read here */
  terraform: boolean;
  /** an apply or destroy step: "ja"; "kan" when it cannot be ruled out (not read, another repository, a remote template) */
  apply: "ja" | "kan" | "nee";
  /** where: the YAML file and the stages, or why it could not be read, for the refusal line */
  where: string;
}

interface DefRepo {
  id?: string;
  name?: string;
  url?: string;
  type?: string;
}

export interface PipelineDefinition {
  id: number;
  name?: string;
  repository?: DefRepo;
  process?: { yamlFilename?: string };
}

const lower = (s: string | undefined) => (s ?? "").toLowerCase();

/** The `org/project/repo` key of a clone's origin, or undefined. */
function keyOf(dir: string): string | undefined {
  try {
    return adoKey(remoteUrl(dir));
  } catch {
    return undefined;
  }
}

/**
 * The local clone of the repository a pipeline definition builds: this clone when its origin is that repository, else a
 * clone dpek knows (localRepos). Undefined when there is none: then nothing here says what the pipeline does.
 */
function cloneOf(ctx: Ctx | undefined, root: string | undefined, repo: DefRepo | undefined): string | undefined {
  if (!repo || (!repo.url && !repo.name)) return root; // an old or classic definition without its repository: this clone
  const want = adoKey(repo.url);
  const same = (key: string | undefined, name: string) => (want && key ? key === want : lower(name) === lower(repo.name));
  if (root && same(keyOf(root), basename(keyOf(root) ?? "") || basename(root))) return root;
  if (!ctx) return undefined;
  try {
    return localRepos(ctx).repos.find((r) => same(r.key, r.key?.split("/")[2] ?? r.name))?.path;
  } catch {
    return undefined;
  }
}

/**
 * What the pipeline definition `id` does with Terraform, from its YAML in the local clone of the repository it builds; one read
 * of the definition. Nothing known (no definition, no clone of its repository, no YAML) is never "not Terraform": then it can apply.
 */
export async function tfPipelineFacts(client: AdoClient, root: string | undefined, id: number | undefined, ctx?: Ctx, checked?: PipelineDefinition): Promise<TfPipelineFacts> {
  const unknown = (why: string): TfPipelineFacts => ({ terraform: true, apply: "kan", where: why });
  if (!id) return unknown("de pipeline-definitie is niet bekend");
  let def: PipelineDefinition;
  try {
    // A rerun just read the full definition to check that this is still the right repository.
    def = checked?.id === id ? checked : await client.get<PipelineDefinition>(`build/definitions/${id}`);
  } catch {
    return unknown(`definitie ${id} niet te lezen`);
  }
  const yaml = def.process?.yamlFilename;
  const clone = cloneOf(ctx, root, def.repository);
  if (!clone) return unknown(`de pipeline hoort bij repository ${def.repository?.name ?? "?"}; daarvan is geen clone op deze pc, dus niet te lezen wat hij doet`);
  const tfRepo = isTerraformRepo(clone);
  const p = yaml ? pipelineAt(clone, yaml) : undefined;
  if (!p) return tfRepo ? unknown(`${yaml ?? "de YAML"} (niet te lezen in deze clone; dit is een Terraform-repository)`) : { terraform: false, apply: "nee", where: "" };
  const applies = p.applies.length + p.destroys.length > 0;
  const stages = `${p.file}${applies ? ` (stage ${[...p.applies, ...p.destroys.map((s) => `${s}: destroy`)].join(", ")})` : ""}`;
  if (applies) return { terraform: true, apply: "ja", where: stages };
  // in a Terraform repository every pipeline counts as Terraform; what it does is only "nee" when the whole YAML was read
  if (p.steps.length || tfRepo) return p.unresolved.length ? { terraform: true, apply: "kan", where: `${p.file}; niet gelezen: ${p.unresolved.join(", ")}` } : { terraform: true, apply: "nee", where: stages };
  return { terraform: false, apply: "nee", where: "" };
}

/**
 * Before an agent starts, reruns or retries a pipeline: a Terraform pipeline gets no parameters from an agent, and one with an
 * apply or destroy step starts only with --allow-apply (after the user's yes for this one start). Nothing for a person.
 */
export async function guardTfPipeline(ctx: Ctx | undefined, client: AdoClient, root: string | undefined, def: { id?: number; name?: string }, o: { what: string; params?: boolean; allowApply?: boolean; checked?: PipelineDefinition }): Promise<void> {
  if (!trace.agent) return;
  const f = await tfPipelineFacts(client, root, def.id, ctx, o.checked);
  if (!f.terraform) return;
  const name = def.name ?? `pipeline ${def.id}`;
  if (o.params) throw new DpekError(`${name} niet ${o.what}: een agent geeft nooit parameters, variabelen of over te slane stages mee aan een Terraform-pipeline (zoals action: destroy). Laat de gebruiker hem zelf starten als dat nodig is.`);
  if (f.apply !== "nee" && !o.allowApply)
    throw new DpekError(
      `${name} niet ${o.what}: deze pipeline ${f.apply === "ja" ? "heeft" : "kan"} een apply- of destroy-stap ${f.apply === "ja" ? "" : "hebben "}(${f.where}). Een agent start hem alleen na een expliciete ja van de gebruiker, elke keer opnieuw: vraag het, en voeg na die ja ${ALLOW_APPLY} toe aan precies dit commando.`,
    );
}
