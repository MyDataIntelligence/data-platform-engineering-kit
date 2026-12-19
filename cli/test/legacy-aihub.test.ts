import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { MANIFEST } from "../src/lib/install.js";
import { AIHUB_AUMID_KEY, AIHUB_MANIFEST, AIHUB_PROTOCOL_KEY, AIHUB_RUN_KEY, AIHUB_RUN_NAME, aihubFootprint, aihubSecretsNote, aihubSettingsLine, scanAihub, withoutAihubConfig, withoutAihubGokje, withoutAihubHooks } from "../src/lib/legacyAihub.js";
import { legacyFootprint } from "../src/lib/legacy.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, sh, tmp } from "./helpers.js";

// The hard switch from aihub 2.x to Data Platform Engineering Kit: what aihub installed is found by its install record (a checksum per file), its
// exact registry names and its exact hook commands, and `dpek legacy remove` takes it away. Nothing is taken over.

const put = (p: string, c: string) => {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, c, "utf8");
};
const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

/** What `aihub skills install` left in one folder: the files and its record of them. */
function aihubInstalled(dir: string, files: Record<string, string>, version = "2.0.69") {
  for (const [rel, text] of Object.entries(files)) put(join(dir, rel), text);
  put(join(dir, AIHUB_MANIFEST), JSON.stringify({ version, files: Object.fromEntries(Object.entries(files).map(([rel, text]) => [rel, sha(text)])) }, null, 2) + "\n");
}

function tree(dir: string, rel = ""): string[] {
  if (!existsSync(join(dir, rel))) return [];
  return readdirSync(join(dir, rel)).flatMap((n) => (statSync(join(dir, rel, n)).isDirectory() ? tree(dir, join(rel, n)) : [join(rel, n).replace(/\\/g, "/")])).sort();
}

interface World {
  h: string;
  env: NodeJS.ProcessEnv;
  oc: string;
  reg: Set<string>;
  calls: string[][];
  spawn: (cmd: string, args: string[]) => { status: number; stdout: string; stderr: string };
}

/** A fake machine: every folder is under one temp home; reg.exe and npm are fakes that record what they were asked. */
function world(platform = "win32"): World {
  const h = tmp("dpek-from-aihub-");
  const oc = join(h, ".config", "opencode");
  const w: World = {
    h,
    oc,
    env: {
      HOME: h,
      USERPROFILE: h,
      LOCALAPPDATA: join(h, "AppData", "Local"),
      APPDATA: join(h, "AppData", "Roaming"),
      XDG_CONFIG_HOME: join(h, ".config"),
      CODEX_HOME: join(h, ".codex"),
      COPILOT_HOME: join(h, ".copilot"),
      CLAUDE_CONFIG_DIR: join(h, ".claude"),
      OPENCODE_CONFIG_DIR: oc,
      DPEK_OPENCODE_VERSION: "1.19.5",
      DPEK_HOME: join(h, ".dpek"),
      DPEK_LEGACY_PLATFORM: platform,
      DPEK_LEGACY_CODE_ARGS: JSON.stringify(["--user-data-dir", join(h, "vscode-data"), "--extensions-dir", join(h, "vscode-ext")]),
      PATH: "",
    },
    reg: new Set(),
    calls: [],
    spawn: () => ({ status: 1, stdout: "", stderr: "" }),
  };
  w.spawn = (cmd, args) => {
    w.calls.push([cmd, ...args]);
    if (cmd === "reg" && args[0] === "query") {
      const key = args[1] === AIHUB_RUN_KEY ? `${AIHUB_RUN_KEY}\\${AIHUB_RUN_NAME}` : args[1];
      return w.reg.has(key) ? { status: 0, stdout: `\r\n${args[1].replace("HKCU", "HKEY_CURRENT_USER")}\r\n    ${args[1] === AIHUB_RUN_KEY ? AIHUB_RUN_NAME : "(Default)"}    REG_SZ    x\r\n`, stderr: "" } : { status: 1, stdout: "", stderr: "ERROR: The system was unable to find the specified registry key or value." };
    }
    if (cmd === "reg" && args[0] === "delete") {
      const key = args.includes("/v") ? `${args[1]}\\${args[args.indexOf("/v") + 1]}` : args[1];
      return w.reg.delete(key) ? { status: 0, stdout: "", stderr: "" } : { status: 1, stdout: "", stderr: "not found" };
    }
    if (cmd === "code") return { status: 0, stdout: "", stderr: "" };
    if (cmd === "npm" && args.join(" ") === "uninstall -g @ferronhooi/aihub") {
      rmSync(join(h, "npm"), { recursive: true, force: true });
      return { status: 0, stdout: "removed 1 package", stderr: "" };
    }
    return { status: 1, stdout: "", stderr: "unexpected" };
  };
  return w;
}

/** A whole aihub 2.0.69: opencode, Codex, Claude Code and Copilot, hooks, the Windows entries and the npm package. */
function aihub(w: World) {
  const SKILL = "---\nname: pr\ndescription: pull requests\n---\n<!-- aihub 2.0.69 -->\nRun `aihub pr create`.\n";
  aihubInstalled(join(w.oc, "skills"), { "pr/SKILL.md": SKILL, "pr/assets/template.md": "<!-- aihub 2.0.69 -->\nx\n", "story/SKILL.md": SKILL.replace("pr", "story") });
  aihubInstalled(join(w.oc, "command"), { "pr.md": "---\ndescription: pr\n---\n<!-- aihub 2.0.69 -->\nLoad the `pr` skill.\n" });
  aihubInstalled(join(w.oc, "agent"), { "aihub.md": "---\ndescription: aihub\n---\n<!-- aihub 2.0.69 -->\nthe agent\n", "aihub-runner.md": "<!-- aihub 2.0.69 -->\nrunner\n" });
  aihubInstalled(join(w.oc, "plugin"), { "aihub-run-state.js": "// aihub 2.0.69\nexport default {};\n" });
  aihubInstalled(join(w.oc, "plugins", "aihub"), { "tui.tsx": "// aihub 2.0.69\nexport default {};\n" });
  aihubInstalled(join(w.h, ".codex", "skills"), { "pr/SKILL.md": SKILL });
  aihubInstalled(join(w.h, ".codex", "agents"), { "aihub.toml": '# aihub 2.0.69\nname = "aihub"\n' });
  aihubInstalled(join(w.h, ".claude", "skills"), { "pr/SKILL.md": SKILL });
  aihubInstalled(join(w.h, ".copilot", "agents"), { "aihub.agent.md": "---\nname: aihub\n---\n<!-- aihub 2.0.69 -->\n" });
  // the user's own files next to them, and one aihub file the user edited
  put(join(w.oc, "skills", "mine", "SKILL.md"), "---\nname: mine\n---\nmy own skill\n");
  put(join(w.oc, "agent", "review.md"), "my own agent\n");
  put(join(w.h, ".codex", "skills", "pr", "SKILL.md"), SKILL + "\nMy own rule.\n");
  // opencode's config: aihub as the start of a new chat, its proposals rule, and the user's own keys
  put(join(w.oc, "opencode.json"), JSON.stringify({ $schema: "https://opencode.ai/config.json", model: "p/m", default_agent: "aihub", permission: { external_directory: { [`${w.oc.replace(/\\/g, "/")}/skills/**`]: "allow", [`${w.h.replace(/\\/g, "/")}/.config/aihub/stories/proposals/**`]: "allow" }, bash: "ask" } }, null, 2) + "\n");
  // hooks: Copilot's own file, and aihub's groups between the user's in Claude Code's settings
  put(join(w.h, ".copilot", "hooks", "aihub.json"), JSON.stringify({ version: 1, hooks: { agentStop: [{ type: "command", bash: "aihub hook stop --client copilot", powershell: "aihub hook stop --client copilot", timeoutSec: 120 }] } }));
  put(join(w.h, ".claude", "settings.json"), JSON.stringify({ model: "x", hooks: { Stop: [{ hooks: [{ type: "command", command: "aihub hook stop --client claude", timeout: 120 }] }, { hooks: [{ type: "command", command: "my-own-stop" }] }], SessionStart: [{ matcher: "startup", hooks: [{ type: "command", command: "aihub hook start --client claude" }] }] } }, null, 2));
  // Windows: the logon watcher, the link handler, the identity of the notifications
  for (const k of [`${AIHUB_RUN_KEY}\\${AIHUB_RUN_NAME}`, AIHUB_PROTOCOL_KEY, AIHUB_AUMID_KEY]) w.reg.add(k);
  // the global npm package next to its shim, and aihub's settings
  const bin = join(w.h, "npm");
  put(join(bin, "aihub.cmd"), "@echo off");
  put(join(bin, "node_modules", "@ferronhooi", "aihub", "package.json"), JSON.stringify({ name: "@ferronhooi/aihub", version: "2.0.69" }));
  w.env.PATH = bin;
  put(join(w.h, ".config", "aihub", "settings.json"), '{"iHaveAdhd": false}\n');
  put(join(w.h, ".aihub", "auth.json"), "{}");
}

async function legacy(w: World, args: string[], cwd = tmp()) {
  const { ctx, lines, errs } = ctxFor(cwd, fakeFetch([]).fn);
  ctx.env = w.env;
  ctx.spawn = (cmd, a) => w.spawn(cmd, a);
  const code = await main(["legacy", "remove", ...args], ctx);
  return { code, out: lines.join("\n"), errs };
}

describe("coming from aihub 2.x: dpek legacy remove", () => {
  it("a machine without aihub reports nothing", async () => {
    const w = world();
    expect(aihubFootprint(w.env, tmp(), { spawn: w.spawn }).found).toEqual([]);
    expect(aihubSettingsLine(w.env)).toBeUndefined();
    const res = await legacy(w, []);
    expect(res.out).toContain("dpek legacy remove: nothing of aihub 2.x was found.");
    expect(res.out).not.toContain("aihub's settings");
  });

  it("lists what aihub installed and changes nothing without --yes", async () => {
    const w = world();
    aihub(w);
    const before = tree(w.h);
    for (const args of [[], ["--dry-run"], ["--dry-run", "--yes"]]) {
      const res = await legacy(w, args);
      expect(res.code).toBe(0);
      expect(res.out).toMatch(/dpek legacy remove: \d+ thing\(s\) of aihub 2\.x \(Data Platform Engineering Kit's name until 2\.0\.69\) would be removed\./);
      expect(res.out).toContain("remove [opencode] delete 3 aihub 2.0.69 files (skills: pr, story)");
      expect(res.out).toContain("remove [opencode] delete 2 aihub 2.0.69 files (agents: aihub, aihub-runner)");
      expect(res.out).toContain("remove [opencode] delete 1 aihub 2.0.69 file (sidebar plugin: tui)");
      expect(res.out).toContain('remove [opencode] remove "default_agent": "aihub" and the external_directory rule');
      expect(res.out).toContain("remove [copilot] delete aihub's hooks file");
      expect(res.out).toContain("remove [claude] remove 2 aihub hook entries (your own hooks stay)");
      expect(res.out).toContain(`remove [windows] delete the logon watcher of aihub (Run entry ${AIHUB_RUN_NAME})`);
      expect(res.out).toContain("remove [windows] delete the aihub:// link handler");
      expect(res.out).toContain("remove [windows] delete the notification identity of aihub (AppUserModelId)");
      expect(res.out).toContain("remove [npm] uninstall the global npm package @ferronhooi/aihub@2.0.69 (npm uninstall -g @ferronhooi/aihub)");
      expect(res.out).toContain(`${join(w.h, ".codex", "skills", "pr", "SKILL.md")}: an aihub file you changed, so it is yours`);
      // one line says where the old settings are: none are taken over, none are removed
      expect(res.out).toContain(`note: aihub's settings and state are not taken over and not removed; they are still in ${join(w.h, ".config", "aihub")} and ${join(w.h, ".aihub")}`);
      expect(res.out).toMatch(/Nothing was changed|dry-run: nothing was changed/);
    }
    expect(tree(w.h)).toEqual(before);
    expect(w.calls.filter((c) => c[0] === "reg").every((c) => c[1] === "query")).toBe(true);
    expect(w.calls.some((c) => c[0] === "npm")).toBe(false);
  });

  it("removes aihub's own unchanged files, config lines, hooks, registry entries and npm package; yours stay", async () => {
    const w = world();
    aihub(w);
    const res = await legacy(w, ["--yes"]);
    expect(res.errs).toEqual([]);
    expect(res.code).toBe(0);
    // opencode: every aihub file and its record are gone, the folders that emptied too; the user's own files stay
    expect(tree(w.oc)).toEqual(["agent/review.md", "opencode.json", "skills/mine/SKILL.md"]);
    expect(JSON.parse(readFileSync(join(w.oc, "opencode.json"), "utf8"))).toEqual({ $schema: "https://opencode.ai/config.json", model: "p/m", permission: { external_directory: { [`${w.oc.replace(/\\/g, "/")}/skills/**`]: "allow" }, bash: "ask" } });
    // the skill the user edited stays, with a record of that one file only
    expect(readFileSync(join(w.h, ".codex", "skills", "pr", "SKILL.md"), "utf8")).toContain("My own rule.");
    expect(Object.keys(JSON.parse(readFileSync(join(w.h, ".codex", "skills", AIHUB_MANIFEST), "utf8")).files)).toEqual(["pr/SKILL.md"]);
    expect(existsSync(join(w.h, ".codex", "agents"))).toBe(false);
    expect(existsSync(join(w.h, ".claude", "skills"))).toBe(false);
    expect(existsSync(join(w.h, ".copilot", "agents"))).toBe(false);
    // hooks: aihub's are gone, the user's own stays
    expect(existsSync(join(w.h, ".copilot", "hooks", "aihub.json"))).toBe(false);
    expect(JSON.parse(readFileSync(join(w.h, ".claude", "settings.json"), "utf8"))).toEqual({ model: "x", hooks: { Stop: [{ hooks: [{ type: "command", command: "my-own-stop" }] }] } });
    // the registry entries and the npm package
    expect([...w.reg]).toEqual([]);
    expect(w.calls.filter((c) => c[0] === "npm")).toEqual([["npm", "uninstall", "-g", "@ferronhooi/aihub"]]);
    // the settings are neither taken over nor removed
    expect(readFileSync(join(w.h, ".config", "aihub", "settings.json"), "utf8")).toBe('{"iHaveAdhd": false}\n');
    expect(existsSync(join(w.h, ".aihub", "auth.json"))).toBe(true);
    expect(existsSync(join(w.h, ".config", "dpek"))).toBe(false);
    expect(res.out).toContain("Now run: dpek skills install");
    // a second run finds nothing more to remove (the edited file is named, and left)
    const again = await legacy(w, ["--yes"]);
    expect(again.out).toContain("dpek legacy remove: nothing of aihub 2.x was found.");
    expect(again.out).toContain("an aihub file you changed, so it is yours");
  });

  it("a file Data Platform Engineering Kit installed since is Data Platform Engineering Kit's: only aihub's record of it goes", async () => {
    const w = world("linux");
    const dir = join(w.oc, "vendor", "i-have-adhd");
    aihubInstalled(dir, { "plugin.mjs": "export default {};\n", "old-only.md": "left the pack\n" });
    put(join(dir, MANIFEST), JSON.stringify({ version: "1.0.0", files: { "plugin.mjs": sha("export default {};\n") } }));
    expect((await legacy(w, ["--yes"])).code).toBe(0);
    expect(tree(dir)).toEqual([MANIFEST, "plugin.mjs"]);
  });

  it("dpek skills install over aihub: warns once, installs next to it, and after the removal a second install takes the places", async () => {
    const w = world("linux");
    aihub(w);
    const run = async (argv: string[]) => {
      const c = ctxFor(tmp(), fakeFetch([]).fn);
      c.ctx.env = w.env;
      c.ctx.spawn = (cmd, a) => w.spawn(cmd, a);
      const code = await main(argv, c.ctx);
      return { code, out: c.lines.join("\n") };
    };
    const first = await run(["skills", "install", "--global", "--client", "opencode"]);
    expect(first.code).toBe(0);
    expect(first.out.match(/warning: aihub \(Data Platform Engineering Kit's name until 2\.0\.69\) is still installed/g)).toHaveLength(1);
    expect(first.out).toContain("dpek legacy remove --yes, then dpek skills install again.");
    expect(first.out).toContain(`they are still in ${join(w.h, ".config", "aihub")} and ${join(w.h, ".aihub")}`);
    // aihub's skill is in Data Platform Engineering Kit's way: never overwritten, it is not a dpek file
    expect(readFileSync(join(w.oc, "skills", "pr", "SKILL.md"), "utf8")).toContain("<!-- aihub 2.0.69 -->");
    // the old agent was the start of a new chat: that line is the user's own for Data Platform Engineering Kit, and stays until the removal
    expect(JSON.parse(readFileSync(join(w.oc, "opencode.json"), "utf8")).default_agent).toBe("aihub");

    expect((await run(["legacy", "remove", "--yes"])).code).toBe(0);
    expect(existsSync(join(w.oc, "agent", "aihub.md"))).toBe(false);
    expect(existsSync(join(w.oc, "agent", "dpek.md"))).toBe(true); // Data Platform Engineering Kit's own agent, installed before the removal, stays
    const second = await run(["skills", "install", "--global", "--client", "opencode"]);
    expect(second.code).toBe(0);
    expect(second.out).not.toContain("warning: aihub");
    expect(readFileSync(join(w.oc, "skills", "pr", "SKILL.md"), "utf8")).toMatch(/<!-- dpek \d+\.\d+\.\d+/);
    expect(JSON.parse(readFileSync(join(w.oc, "opencode.json"), "utf8")).default_agent).toBe("dpek");
    expect(tree(w.oc).filter((f) => /aihub/i.test(f))).toEqual([]);
  });

  it("dpek doctor says FIX legacy-aihub with what it found and where the old settings are, OK without", async () => {
    const clean = world("linux");
    const a = ctxFor(tmp(), fakeFetch([]).fn);
    a.ctx.env = clean.env;
    await main(["doctor"], a.ctx);
    expect(a.lines.join("\n")).toContain("OK   legacy-aihub: no aihub install found");

    const w = world("linux");
    aihub(w);
    const b = ctxFor(tmp(), fakeFetch([]).fn);
    b.ctx.env = w.env;
    await main(["doctor"], b.ctx);
    const line = b.lines.find((l) => l.includes("legacy-aihub:")) ?? "";
    expect(line).toContain("FIX  legacy-aihub: aihub (Data Platform Engineering Kit's name until 2.0.69) is still installed (");
    expect(line).toContain("skill, agent, command and plugin files (opencode, codex, claude, copilot)");
    expect(line).toContain("the aihub default agent in opencode's config");
    expect(line).toContain("its hooks (copilot, claude)");
    expect(line).toContain("aihub's settings and state are not taken over and not removed");
    expect(line).toContain("-> dpek legacy remove --dry-run");
  });

  it("the footprint names the Windows entries, the npm package and the 3.x extension; a test world never asks the real registry", () => {
    const w = world();
    aihub(w);
    put(join(w.h, ".vscode", "extensions", "ferronhooi.ai-context-hub-3.15.0", "package.json"), "{}");
    put(join(w.h, ".vscode", "extensions", "ferronhooi.ai-context-hub-2.9.0", "package.json"), "{}");
    const f = aihubFootprint(w.env, tmp(), { spawn: w.spawn }).found;
    expect(f).toEqual(expect.arrayContaining(["its logon watcher", "the aihub:// link handler", "its notification identity", "the npm package @ferronhooi/aihub", "the aihub VS Code extension"]));
    // without a runner for reg.exe, an environment with another home than the user's own is not this user's machine
    const quiet = aihubFootprint(w.env, tmp()).found;
    expect(quiet.some((x) => /logon watcher|link handler|npm package/.test(x))).toBe(false);
    expect(quiet.some((x) => /skill, agent, command and plugin files/.test(x))).toBe(true);
  });

  it("aihub and the old AI Context Hub never claim each other's files", () => {
    const w = world("linux");
    aihub(w);
    // aihub's Copilot hooks file has the old Hub's file name: it is aihub's, not the old Hub's
    const old = legacyFootprint(w.env, tmp());
    expect(old.found).toEqual([]);
    // the old Hub's hooks file (hub-hook commands) is not aihub's
    const hub = world("linux");
    put(join(hub.h, ".copilot", "hooks", "aihub.json"), JSON.stringify({ version: 1, hooks: { sessionStart: [{ type: "command", bash: "'/h/hooks/hub-hook' copilot sessionStart" }] } }));
    expect(scanAihub({ env: hub.env, cwd: tmp(), repos: [], spawn: hub.spawn }).items).toEqual([]);
    expect(legacyFootprint(hub.env, tmp()).hooks).toBe(1);
  });

  it("edits only plain JSON, and only aihub's own lines", () => {
    expect(withoutAihubConfig('{\n  // mine\n  "default_agent": "aihub"\n}\n')).toBeNull();
    expect(withoutAihubConfig('{"default_agent": "build"}')!.changes).toEqual([]);
    expect(withoutAihubConfig('{"default_agent": "aihub"}')!.text).toBe("{}\n");
    expect(withoutAihubHooks("{ // x\n}")).toBeNull();
    const mixed = { hooks: { Stop: [{ hooks: [{ type: "command", command: "aihub hook stop --client codex" }, { type: "command", command: "mine" }] }] } };
    expect(withoutAihubHooks(JSON.stringify(mixed))!.removed).toBe(0); // a group with a command of the user's own is the user's
    expect(withoutAihubHooks(JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "dpek hook stop --client codex" }] }] } }))!.removed).toBe(0);
  });

  it("after the removal of the logon watcher it says Data Platform Engineering Kit has none yet, with the command", async () => {
    const w = world();
    aihub(w);
    const res = await legacy(w, ["--yes"]);
    expect(res.out).toContain("The logon watcher of aihub is gone, and Data Platform Engineering Kit has none yet on this PC. Start Data Platform Engineering Kit's with: dpek watch --mine --notify --at-logon");
    const linux = world("linux");
    aihub(linux);
    expect((await legacy(linux, ["--yes"])).out).not.toContain("logon watcher of aihub is gone");
  });

  it("the aihub 3.x extension and its aihub.* settings keys are counted and shown as aihub's, not the old Hub's", async () => {
    const w = world("linux");
    const inner = w.spawn;
    const uninstalled: string[] = [];
    w.spawn = (cmd, args) => {
      if (cmd === "code" && args.includes("--list-extensions")) return { status: 0, stdout: "FerronHooi.ai-context-hub@3.15.0\n", stderr: "" };
      if (cmd === "code" && args.includes("--uninstall-extension")) {
        uninstalled.push(args[args.length - 1]);
        return { status: 0, stdout: "", stderr: "" };
      }
      return inner(cmd, args);
    };
    put(join(w.h, "vscode-data", "User", "settings.json"), '{\n  "editor.tabSize": 2,\n  "aihub.bar.enabled": true\n}\n');
    const dry = await legacy(w, []);
    expect(dry.out).toContain("dpek legacy remove: nothing of the old AI Context Hub was found.");
    expect(dry.out).toContain("dpek legacy remove: 2 thing(s) of aihub 2.x (Data Platform Engineering Kit's name until 2.0.69) would be removed.");
    expect(dry.out).not.toContain("nothing of aihub 2.x was found");
    expect(dry.out).toContain("uninstall FerronHooi.ai-context-hub@3.15.0 (the aihub extension (3.x); Data Platform Engineering Kit's own is FerronHooi.data-platform-engineering-kit)");
    // --keep-settings keeps the keys, and they are not counted
    expect((await legacy(w, ["--keep-settings"])).out).toContain("dpek legacy remove: 1 thing(s) of aihub 2.x");
    const res = await legacy(w, ["--yes"]);
    expect(res.code).toBe(0);
    expect(res.out).toContain("removed 2 of 2.");
    expect(uninstalled).toEqual(["FerronHooi.ai-context-hub"]);
    expect(readFileSync(join(w.h, "vscode-data", "User", "settings.json"), "utf8")).not.toContain("aihub");
  });

  it("a repository: aihub's project install and project hooks go; files git tracks are the team's until --tracked", async () => {
    const w = world("linux");
    const repo = tmp("dpek-aihub-repo-");
    sh(repo, ["init", "-b", "main"]);
    sh(repo, ["config", "user.email", "t@example.com"]);
    sh(repo, ["config", "user.name", "T"]);
    const SKILL = "---\nname: pr\n---\n<!-- aihub 2.0.69 -->\nRun `aihub pr create`.\n";
    // not committed: a personal project install for opencode and Claude Code, and project hooks
    aihubInstalled(join(repo, ".opencode", "skills"), { "pr/SKILL.md": SKILL });
    aihubInstalled(join(repo, ".opencode", "agent"), { "aihub.md": "<!-- aihub 2.0.69 -->\nagent\n" });
    put(join(repo, ".opencode", "skills", "ours", "SKILL.md"), "the team's own\n");
    put(join(repo, ".github", "hooks", "aihub.json"), JSON.stringify({ version: 1, hooks: { agentStop: [{ type: "command", bash: "aihub hook stop --client copilot" }] } }));
    put(join(repo, ".claude", "settings.json"), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "aihub hook stop --client claude" }] }, { hooks: [{ type: "command", command: "ours" }] }] } }));
    // committed with --into-repo: the team's copy for Copilot
    aihubInstalled(join(repo, ".github", "skills"), { "pr/SKILL.md": SKILL, "story/SKILL.md": SKILL });
    sh(repo, ["add", "-f", ".github/skills"]);
    sh(repo, ["commit", "-m", "team skills"]);

    expect(aihubFootprint(w.env, repo).found).toContain("its skills, agents or hooks in this repository");
    const dry = await legacy(w, [], repo);
    expect(dry.out).toContain("Per-repo leftovers");
    expect(dry.out).toContain("remove [opencode] delete 1 aihub 2.0.69 file (skills) of this repository");
    expect(dry.out).toContain("remove [copilot] delete aihub's hooks file");
    expect(dry.out).toContain(`${join(repo, ".github", "skills")}: 2 aihub files (skills) that git tracks, so the team's; dpek legacy remove --tracked removes them (you commit that), then: dpek skills install --into-repo`);
    expect(sh(repo, ["status", "--porcelain", "--untracked-files=no"])).toBe("");

    const res = await legacy(w, ["--yes"], repo);
    expect(res.code).toBe(0);
    expect(res.out).toContain("In the repository: dpek skills install --into-repo puts Data Platform Engineering Kit's own there, dpek hooks install --project its hooks.");
    expect(tree(join(repo, ".opencode"))).toEqual(["skills/ours/SKILL.md"]);
    expect(existsSync(join(repo, ".github", "hooks", "aihub.json"))).toBe(false);
    expect(JSON.parse(readFileSync(join(repo, ".claude", "settings.json"), "utf8"))).toEqual({ hooks: { Stop: [{ hooks: [{ type: "command", command: "ours" }] }] } });
    // the team's committed copy is untouched
    expect(sh(repo, ["status", "--porcelain", "--untracked-files=no"])).toBe("");
    expect(existsSync(join(repo, ".github", "skills", "pr", "SKILL.md"))).toBe(true);

    // --tracked: those go too, as a deletion the user commits; another repository is reached with --repos
    const tracked = await legacy(w, ["--yes", "--tracked", "--repos", repo]);
    expect(tracked.code).toBe(0);
    expect(existsSync(join(repo, ".github", "skills"))).toBe(false);
    expect(sh(repo, ["status", "--porcelain", "--untracked-files=no"]).split("\n").every((l) => /^ ?D /.test(l))).toBe(true);
    expect(aihubFootprint(w.env, repo).found).toEqual([]);
  });

  it("the rule of aihub's game goes: its files, the import line, Codex's block and opencode's instructions entry; personal rules stay", async () => {
    const w = world("linux");
    const rule = join(w.oc, "aihub-gokje.md").replace(/\\/g, "/");
    put(join(w.h, ".claude", "aihub-gokje.md"), "Run `aihub gokje vraag`.\n");
    put(join(w.h, ".claude", "CLAUDE.md"), `# Mine\n\n- my rule\n\n@${join(w.h, ".claude", "aihub-gokje.md").replace(/\\/g, "/")}\n`);
    put(join(w.h, ".codex", "AGENTS.md"), "# Mine\n\n<!-- aihub gokje begin -->\nRun `aihub gokje vraag`.\n<!-- aihub gokje einde -->\n\n<!-- aihub personal rules: written by `aihub prefs`; change them with aihub prefs edit/remove -->\n## The user's own rules (every repository)\n\n- short answers\n<!-- end aihub personal rules -->\n");
    put(join(w.oc, "aihub-gokje.md"), "Run `aihub gokje vraag`.\n");
    put(join(w.oc, "opencode.json"), JSON.stringify({ instructions: [rule, "mine.md"] }));
    expect(aihubFootprint(w.env, tmp()).found).toEqual(["its lines in opencode's config", "the rule of its game (gokje)"]);
    const res = await legacy(w, ["--yes"]);
    expect(res.code).toBe(0);
    expect(existsSync(join(w.h, ".claude", "aihub-gokje.md"))).toBe(false);
    expect(existsSync(join(w.oc, "aihub-gokje.md"))).toBe(false);
    expect(readFileSync(join(w.h, ".claude", "CLAUDE.md"), "utf8")).toBe("# Mine\n\n- my rule\n");
    const codex = readFileSync(join(w.h, ".codex", "AGENTS.md"), "utf8");
    expect(codex).not.toContain("gokje");
    expect(codex).toContain("- short answers");
    expect(JSON.parse(readFileSync(join(w.oc, "opencode.json"), "utf8"))).toEqual({ instructions: ["mine.md"] });
    expect(res.out).toContain(`${join(w.h, ".codex", "AGENTS.md")}: holds your personal rules, written by aihub prefs; they are yours and stay`);
    expect(withoutAihubGokje("# Mine\n\n@~/.claude/dpek-gokje.md\n").removed).toBe(0);
  });

  it("the settings line names service-principal secrets that are in the keychain, with the command to delete one", () => {
    const w = world("linux");
    expect(aihubSecretsNote(w.env)).toBe("");
    put(join(w.h, ".aihub", "fabric-sp.json"), JSON.stringify({ default: "dev", principals: { dev: { tenant: "t", clientId: "c" } } }));
    expect(aihubSettingsLine(w.env)).toContain("; the secrets of its service principal (dev) are still in the keychain under service aihub-fabric-sp: delete one with secret-tool clear service aihub-fabric-sp account <name>");
    expect(aihubSecretsNote(w.env, "darwin")).toContain("security delete-generic-password -s aihub-fabric-sp -a <name>");
    // Windows: they are files in aihub's home (sp-secrets), which the line names already
    expect(aihubSecretsNote(w.env, "win32")).toBe("");
  });
});
