import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canReuseGitObjects, freshRefSha, git } from "./git.js";
import { packRoot } from "./pack.js";
import { spawnSync } from "./proc.js";
import { DpekError } from "./errors.js";
import { findTemplate, headingsMatch, parseSections, TEMPLATE_DIRS, type ResolvedTemplate, type TemplateSource } from "./templates.js";
import type { TeamConfig } from "./team.js";

/**
 * The pull request template of a target branch, one rule for pr create, pr update, a PR made without a clone, the preview and
 * the Team settings page:
 *  1. a branch template (`pull_request_template/branches/<target>.md`) that has its own sections wins, as in Azure DevOps;
 *  2. a branch template that only adds a block (none of the sections of the default template) is put AFTER the default
 *     template: the repository's default (team.yaml `pullRequest.template`, else `pull_request_template.md`), else dpek's own;
 *  3. no branch template: the repository's default;
 *  4. nothing in the repository and no team: dpek's own default template (the team pack's), named as such.
 */

export interface PrTemplate extends ResolvedTemplate {
  /** where each part came from, in the order of the text */
  parts: { path: string; from: ResolvedTemplate["from"] | "dpek" }[];
  /** "branches/staging.md + pull_request_template.md", "pull_request_template.md", "dpek default" */
  source: string;
  /** the headings of the branch template's block: they stay the last part of the description (templates.ts LAST_MARK) */
  blockHeadings?: string[];
  warning?: string;
}

export const DPEK_DEFAULT = "dpek default";

interface TemplateTree {
  files: string[];
  has: Set<string>;
  contents: Map<string, string>;
}

/** A caller may share this only for the life of one command. Entries are immutable object ids, never branch names. */
export type RefTemplateMemo = Map<string, TemplateTree>;

/**
 * Resolve the target again for every new source, then list/read its immutable tree. Before and after a commit or push, the
 * caller may share successful object reads; if the branch moved, its new object is read. Working-tree fallbacks are always live.
 */
export function refTemplateSource(root: string, memo?: RefTemplateMemo): TemplateSource {
  const objects = memo && canReuseGitObjects(root) ? memo : new Map<string, TemplateTree>();
  const refs = new Map<string, { sha: string; tree: TemplateTree } | null>();
  const of = (branch: string) => {
    if (!refs.has(branch)) {
      let found: { sha: string; tree: TemplateTree } | null = null;
      for (const ref of [`origin/${branch}`, branch]) {
        // Ordinary PR commands keep the existing command-local ref memo; a cross-phase caller must resolve it anew.
        const sha = memo ? freshRefSha(root, ref) : git(root, ["rev-parse", "--verify", "--quiet", ref], { allowFail: true }).trim();
        if (!sha) continue;
        const key = `${root}\0${sha}`;
        let tree = objects.get(key);
        if (!tree) {
          const r = spawnSync("git", ["ls-tree", "-r", "--name-only", sha], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
          if (r.status !== 0) continue;
          const files = r.stdout.split("\n").filter(Boolean);
          tree = { files, has: new Set(files), contents: new Map() };
          objects.set(key, tree);
        }
        found = { sha, tree };
        break;
      }
      refs.set(branch, found);
    }
    return refs.get(branch) ?? null;
  };
  return {
    localRoot: root,
    listRef: (b) => of(b)?.tree.files,
    readRef: (b, p) => {
      const r = of(b);
      if (!r?.tree.has.has(p)) return undefined;
      const cached = r.tree.contents.get(p);
      if (cached !== undefined) return cached;
      const s = spawnSync("git", ["show", `${r.sha}:${p}`], { cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
      if (s.status !== 0) return undefined;
      const text = s.stdout.replace(/^\uFEFF/, "");
      r.tree.contents.set(p, text);
      return text;
    },
  };
}

/** dpek's own default PR template: the team pack's, in the team's language (nl, else en). */
export function dpekDefaultTemplate(language: unknown): string | undefined {
  try {
    const dir = join(packRoot(), "team-pack", ".azuredevops");
    const en = String(language ?? "").toLowerCase() !== "nl";
    const file = join(dir, en && existsSync(join(dir, "pull_request_template.en.md")) ? "pull_request_template.en.md" : "pull_request_template.md");
    return readFileSync(file, "utf8").replace(/^﻿/, "").replace(/\r\n/g, "\n");
  } catch {
    return undefined;
  }
}

/** "branches/staging.md", "pull_request_template.md"; a path of the team's own choice stays whole */
const short = (p: string) => p.replace(/^((\.azuredevops|\.vsts|docs)\/)?(pull_request_template\/)?(?=pull_request_template\.md$|branches\/)/, "");
const headingsOf = (text: string) => parseSections(text).sections.map((s) => s.heading);
const hasTeam = (team: TeamConfig) => Object.keys(team ?? {}).length > 0;

export function resolvePrTemplate(target: string, src: TemplateSource, team: TeamConfig, o: { dpekDefault?: () => string | undefined } = {}): PrTemplate | undefined {
  const branchCands = TEMPLATE_DIRS.map((d) => (d ? `${d}/` : "") + `pull_request_template/branches/${target}.md`);
  const configured = typeof team?.pullRequest?.template === "string" && team.pullRequest.template.trim() ? [team.pullRequest.template.trim().replace(/^\/+/, "")] : [];
  const defaultCands = [...configured, ...TEMPLATE_DIRS.map((d) => (d ? `${d}/` : "") + "pull_request_template.md")];
  const branch = findTemplate(branchCands, target, src);
  const repoDefault = findTemplate(defaultCands, target, src);
  const warning = configured.length && repoDefault?.path.toLowerCase() !== configured[0].toLowerCase()
    ? "Configured default PR template was not selected. Check pullRequest.template and the target branch."
    : undefined;
  if (warning) {
    // ls-tree -r lists files, so an explicitly configured directory can look like a missing file.
    const prefix = configured[0].replace(/\/+$/, "").toLowerCase() + "/";
    if (src.listRef?.(target)?.some(p => p.toLowerCase().startsWith(prefix)))
      throw new DpekError("Could not read the configured PR template. Set pullRequest.template to a file, not a directory.");
  }
  const dpek = () => {
    const text = (o.dpekDefault ?? (() => dpekDefaultTemplate(team?.language)))();
    return text ? { path: DPEK_DEFAULT, content: text, from: "dpek" as const } : undefined;
  };
  const one = (t: { path: string; content: string; from: PrTemplate["parts"][number]["from"] }): PrTemplate => ({
    path: t.path,
    content: t.content,
    from: t.from === "dpek" ? "local" : t.from,
    parts: [{ path: t.path, from: t.from }],
    source: t.from === "dpek" ? DPEK_DEFAULT : short(t.path),
    ...(warning ? { warning } : {}),
  });
  if (branch) {
    const base = repoDefault ? { ...repoDefault } : dpek();
    const own = headingsOf(branch.content);
    const baseHeads = base ? headingsOf(base.content) : [];
    // the branch template has none of the default's sections: it only adds a block, so the default comes first
    if (base && !own.some((h) => baseHeads.some((b) => headingsMatch(b, h)))) {
      return {
        path: branch.path,
        content: `${base.content.trimEnd()}\n\n${branch.content.trim()}\n`,
        from: branch.from,
        parts: [
          { path: base.path, from: base.from },
          { path: branch.path, from: branch.from },
        ],
        source: `${short(branch.path)} + ${base.from === "dpek" ? DPEK_DEFAULT : short(base.path)}`,
        blockHeadings: own,
        ...(warning ? { warning } : {}),
      };
    }
    return one(branch);
  }
  if (repoDefault) return one(repoDefault);
  if (!hasTeam(team)) {
    const d = dpek();
    if (d) return one(d);
  }
  return undefined;
}
