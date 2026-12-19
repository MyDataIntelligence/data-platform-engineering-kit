import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { DPEK_FORMATTER, ensureFormatter, removeFormatter } from "../src/lib/opencodePermission.js";
import { readOpencodeStats, statsLines } from "../src/lib/opencodeStats.js";
import { expectedPromptCommand } from "../src/tools/lintSkills.js";
import { ctxFor, fakeFetch, makeRepo, sh, tmp } from "./helpers.js";

const NL = String.fromCharCode(10);

describe("slash commands of the team prompts: the prompt is in the message before the model starts", () => {
  it("the !-line renders the prompt softly; a client that does not run it is told to run the command itself", () => {
    const text = expectedPromptCommand("opencode", { name: "story-run", title: "Run End to End", what: "story" });
    expect(text).toContain("!`dpek prompt render story-run --soft --id $ARGUMENTS`");
    expect(text).toContain("run `dpek prompt render story-run --id $ARGUMENTS` yourself");
  });

  it("prompt render --soft: an error is one line and exit 0, so the slash command goes on", async () => {
    const { dir } = makeRepo();
    const c = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["prompt", "render", "story-run", "--soft", "--id"], c.ctx)).toBe(0);
    expect(c.lines.join(NL)).toMatch(/^dpek: /);
  });
});

describe("dpek repos references: the team's other clones as opencode references", () => {
  it("lists the clones next to this one, writes them to opencode.json next to the user's own, and names what is not cloned", async () => {
    const parent = tmp();
    const { dir } = makeRepo();
    const here = join(parent, "test-repo");
    sh(parent, ["clone", "-q", dir, here]);
    const other = join(parent, "platform-terraform");
    mkdirSync(other);
    sh(other, ["init", "-q"]);
    sh(other, ["remote", "add", "origin", "https://dev.azure.com/ferron-test/test-project/_git/platform-terraform"]);
    write(here, ".agents/skills/_shared/references/team.yaml", "repositories:\n  - name: test-repo\n  - name: platform-terraform\n    aliases: [terraform]\n  - name: shared-docs\n");
    writeFileSync(join(here, "opencode.json"), JSON.stringify({ references: { mine: { path: "../mine", description: "mine" } } }));
    const c = ctxFor(here, fakeFetch([]).fn);
    expect(await main(["repos", "references"], c.ctx)).toBe(0);
    expect(c.lines.join(NL)).toContain("platform-terraform");
    expect(c.lines.join(NL)).toMatch(/not cloned here \(no reference\): .*shared-docs/);
    c.lines.length = 0;
    expect(await main(["repos", "references", "--write"], c.ctx)).toBe(0);
    const cfg = JSON.parse(readFileSync(join(here, "opencode.json"), "utf8"));
    expect(cfg.references.mine).toEqual({ path: "../mine", description: "mine" });
    expect(cfg.references["platform-terraform"]).toMatchObject({ path: "../platform-terraform" });
    expect(cfg.references["platform-terraform"].description).toContain("also called terraform");
  });
});

function write(dir: string, rel: string, text: string) {
  mkdirSync(join(dir, rel, ".."), { recursive: true });
  writeFileSync(join(dir, rel), text);
}

describe("opencode formatter: Ruff and Terraform, nothing that rewrites YAML or JSON", () => {
  it("is set when the config has no formatter, leaves the user's own, and goes on uninstall or when switched off", () => {
    const home = tmp();
    const env = { HOME: home, XDG_CONFIG_HOME: join(home, ".config"), DPEK_CONFIG_HOME: join(home, "dpek") } as NodeJS.ProcessEnv;
    const file = join(home, ".config", "opencode", "opencode.json");
    expect(ensureFormatter(env).action).toBe("created");
    expect(JSON.parse(readFileSync(file, "utf8")).formatter).toEqual(DPEK_FORMATTER);
    expect(ensureFormatter(env).action).toBe("unchanged");
    expect(removeFormatter(env).action).toBe("removed");
    expect(JSON.parse(readFileSync(file, "utf8")).formatter).toBeUndefined();
    writeFileSync(file, JSON.stringify({ formatter: true }));
    expect(ensureFormatter(env)).toMatchObject({ action: "skipped", reason: "your own formatter setting stays" });
    expect(removeFormatter(env).action).toBe("unchanged");
    writeFileSync(file, JSON.stringify({ formatter: DPEK_FORMATTER }));
    mkdirSync(join(home, "dpek"), { recursive: true });
    writeFileSync(join(home, "dpek", "settings.json"), JSON.stringify({ opencodeFormatter: false }));
    expect(ensureFormatter(env).action).toBe("removed");
  });
});

describe("dpek insights: what opencode counted itself", () => {
  it("one line on use and cost, the tools that failed most and the models; nothing without opencode", () => {
    const stats = { sessions: 12, subagents: 3, steps: 340, tokens: { input: 2_400_000, output: 98_000, cache: { read: 1_100_000 } }, cost: 4.9, tools: { usage: [{ name: "bash", calls: 200, failed: 9 }, { name: "edit", calls: 80, failed: 2 }, { name: "read", calls: 300, failed: 0 }] }, models: [{ model: { id: "gpt-6.3-astra", variant: "high" }, steps: 300, cost: 4.5 }, { model: { id: "big-pickle", variant: "default" }, steps: 40 }] };
    expect(statsLines(stats, true)).toEqual([
      "opencode: 12 sessies (+3 subagents), 340 stappen, tokens 2.4M in / 98K out (1.1M uit de cache), kosten $4.90",
      "tools die het vaakst faalden: bash 9/200, edit 2/80",
      "modellen: gpt-6.3-astra#high (300 stappen, $4.50), big-pickle (40 stappen)",
    ]);
    expect(readOpencodeStats({}, 7, () => ({ status: 1, stdout: "" }))).toBeUndefined();
    expect(readOpencodeStats({}, 7, () => ({ status: 0, stdout: JSON.stringify({ sessions: 0 }) }))).toBeUndefined();
    expect(readOpencodeStats({}, 7, () => ({ status: 0, stdout: JSON.stringify(stats) }))?.sessions).toBe(12);
  });
});
