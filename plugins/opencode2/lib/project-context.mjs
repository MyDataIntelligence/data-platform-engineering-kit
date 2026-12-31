// OpenCode 2.6.1 supplies instruction sources in system metadata and late changes as system updates.
// Only change the outgoing copy. Never edit the repository, user messages or stored conversation.
import { existsSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { createHash } from "node:crypto";
import { configHome, read } from "./observations.mjs";

export function projectRoot(directory) {
  let path = resolve(directory);
  while (true) {
    if (existsSync(join(path, ".git"))) return path;
    if (dirname(path) === path) return;
    path = dirname(path);
  }
}

function inside(root, file) {
  if (!file || !isAbsolute(file)) return false;
  const rel = relative(root, file);
  return !!rel && !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep);
}

const digest = text => createHash("sha256").update(text.trim()).digest("hex");

export function filterProject(input, root, catalog, settings) {
  const sources = new Map();
  const skills = new Map();
  const byID = new Map(catalog.map(s => [s.id, s]));
  const byName = new Map(catalog.map(s => [s.name, s]));
  const note = (s, loaded = false) => {
    if (!s) return false;
    const local = inside(root, s.path);
    const blocked = local && settings.skills === false;
    const old = skills.get(s.id);
    skills.set(s.id, { id: s.id, name: s.name, project: local, file: local ? relative(root, s.path) : undefined, loaded: !blocked && (loaded || !!old?.loaded), blocked });
    return blocked;
  };
  const instructions = text => text.replace(/^Instructions from: ([^\r\n]+)\r?\n([\s\S]*?)(?=^Instructions from: |(?![\s\S]))/gm, (all, file, body) => {
    if (!isAbsolute(file) || basename(file).toLowerCase() !== "agents.md") return all;
    const project = inside(root, file);
    const blocked = project && settings.agents === false;
    sources.set(file, { file: project ? relative(root, file) : file, hash: digest(body), project, blocked });
    return blocked ? "" : all;
  });
  const advertised = text => text.replace(/<skill>[\s\S]*?<\/skill>/g, block => {
    const id = /<id>([^<]+)<\/id>/.exec(block)?.[1];
    return note(byID.get(id)) ? "" : block;
  });
  for (const part of input.system ?? []) {
    const list = part.metadata?.experimental?.instructions;
    if (!Array.isArray(list) || typeof part.text !== "string") continue;
    for (const src of list) {
      if (!src.text || !part.text.includes(src.text)) continue;
      const next = src.key === "core/instructions" ? instructions(src.text) : src.key === "core/skill-guidance" ? advertised(src.text) : src.text;
      if (next !== src.text) part.text = part.text.replace(src.text, () => next);
    }
  }
  for (const msg of input.messages ?? []) {
    if (!Array.isArray(msg.content)) continue;
    for (const p of msg.content) {
      if (msg.role === "system" && p.type === "text" && typeof p.text === "string") {
        let text = p.text;
        if (text.includes("New skills are available")) text = advertised(text);
        if (text.includes("Instructions from: ")) text = instructions(text);
        if (text !== p.text) p.text = text.trim() || "Project context disabled.";
      }
      if (msg.role === "tool" && p.name === "skill" && p.result?.type === "text") {
        const name = /^<skill_content name="([^"]+)">/.exec(p.result.value)?.[1];
        if (note(byName.get(name) ?? byID.get(name), true)) p.result = { type: "text", value: "Project skill disabled." };
      }
    }
  }
  return { agents: [...sources.values()], skills: [...skills.values()] };
}

export async function registerProjectContext(ctx, directory, folderKey, write) {
  const root = projectRoot(directory);
  if (!root || !ctx.session?.hook || !ctx.skill?.list) return;
  const prefix = join(configHome(), "sessions", "context-" + folderKey(root));
  const options = () => read(prefix + ".json") ?? {};
  // Keep only identifiers and locations in memory. Refresh on OpenCode skill changes.
  let saved;
  const catalog = async () => {
    if (!saved) saved = (await ctx.skill.list()).data.map(({ id, name, path }) => ({ id, name, path }));
    return saved;
  };
  const apply = async (input, main) => {
    const settings = options();
    if (!main && settings.agents !== false && settings.skills !== false) return;
    let list;
    try {
      list = await catalog();
    } catch {
      if (settings.skills === false) throw new Error("DPEK kan de projectskills niet controleren.");
      list = [];
    }
    const report = filterProject(input, root, list, settings);
    if (main && /^[\w.-]{1,80}$/.test(input.sessionID)) {
      write(prefix + "-" + input.sessionID + ".json", { at: new Date().toISOString(), ...report });
    }
  };
  await ctx.session.hook("context", input => apply(input, true));
  for (const name of ["generate", "compaction", "title"]) await ctx.session.hook(name, input => apply(input, false));
  if (ctx.tool?.hook) await ctx.tool.hook("execute.before", async event => {
    if (event.tool !== "skill" || options().skills !== false) return;
    const skill = (await catalog()).find(s => s.id === event.input?.id);
    if (skill && inside(root, skill.path)) throw new Error("DPEK: projectskills staan uit voor deze repository.");
  });
  return () => { saved = undefined; };
}
