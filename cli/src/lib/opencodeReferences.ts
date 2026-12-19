// `dpek repos references [--write]`: the other repositories of the team (team.yaml repositories) that have a local clone, as
// opencode `references` in this repository's opencode.json. opencode then tells the agent they exist, with a description,
// and lets it read them by name: no "where is the Terraform repository" and no clone of its own. Only clones that are there
// (team.yaml `path`, else a sibling folder); the paths are relative, so a colleague with the same folders shares the file.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import type { Ctx } from "./context.js";
import { localClone, siblingClones } from "./crossImpact.js";
import { repoNameAt, type RepoEntry } from "./crossRepo.js";
import { DpekError } from "./errors.js";
import { repoRoot } from "./git.js";
import { loadTeam } from "./team.js";

export interface Reference {
  name: string;
  path: string;
  description: string;
}

const slash = (p: string) => p.replace(/\\/g, "/");
/** A reference name opencode accepts: letters, digits, dash and underscore. */
const key = (name: string) => name.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "repo";

/** The team's other repositories that are cloned here, as references (in team.yaml order). */
export function teamReferences(root: string): { refs: Reference[]; missing: string[] } {
  const team = loadTeam(root);
  const here = (repoNameAt(root) ?? "").toLowerCase();
  const siblings = siblingClones(root);
  const refs: Reference[] = [];
  const missing: string[] = [];
  for (const r of (team.repositories ?? []) as (RepoEntry & { description?: string })[]) {
    if (!r.name || r.name.toLowerCase() === here) continue;
    const clone = localClone(root, r, r.name, siblings);
    if (!clone) {
      missing.push(r.name);
      continue;
    }
    const rel = slash(relative(root, clone));
    const said = [r.description, r.aliases?.length ? `also called ${r.aliases.join(", ")}` : ""].filter(Boolean).join("; ");
    refs.push({ name: key(r.name), path: rel.startsWith(".") ? rel : `./${rel}`, description: `Team repository ${r.name}${said ? ` (${said})` : ""}: read it here instead of cloning it` });
  }
  return { refs, missing };
}

/** opencode.json of this repository with the team's references in; the user's own references stay. */
export function writeReferences(root: string, refs: Reference[]): { file: string; added: number } {
  const file = join(root, "opencode.json");
  if (existsSync(join(root, "opencode.jsonc"))) throw new DpekError(`${join(root, "opencode.jsonc")} is the project's config: add the references there yourself (dpek repos references shows them)`);
  let cfg: Record<string, any> = { $schema: "https://opencode.ai/config.json" };
  if (existsSync(file)) {
    try {
      cfg = JSON.parse(readFileSync(file, "utf8").replace(/^﻿/, "")) as Record<string, any>;
    } catch {
      throw new DpekError(`${file} is no plain JSON (comments?): not changed; add the references yourself (dpek repos references shows them)`);
    }
  }
  const own = (cfg.references ?? {}) as Record<string, unknown>;
  const ours = Object.fromEntries(refs.map((r) => [r.name, { path: r.path, description: r.description }]));
  cfg.references = { ...own, ...ours };
  writeFileSync(file, `${JSON.stringify(cfg, null, 2)}\n`, "utf8");
  return { file, added: refs.length };
}

export function referencesCommand(ctx: Ctx, o: { write?: boolean; json?: boolean }): string {
  const root = repoRoot(ctx.cwd);
  const { refs, missing } = teamReferences(root);
  const note = missing.length ? `\nnot cloned here (no reference): ${missing.join(", ")}; clone next to this one, or set repositories[].path in team.yaml` : "";
  if (!refs.length) return o.json ? JSON.stringify({ references: [], missing }) : `no other team repository is cloned here${note}`;
  if (!o.write) return o.json ? JSON.stringify({ references: refs, missing }) : `${refs.map((r) => `${r.name.padEnd(28)} ${r.path}`).join("\n")}\nwrite them to opencode.json: dpek repos references --write${note}`;
  const w = writeReferences(root, refs);
  return o.json ? JSON.stringify({ file: w.file, references: refs, missing }) : `${w.added} reference(s) in ${w.file}: ${refs.map((r) => r.name).join(", ")}; commit it so the team shares it (relative paths: the same folders next to each other)${note}`;
}
