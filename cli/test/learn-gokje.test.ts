import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { addGokje, answerGokje, badGokje, findQuote, gokjeStats, installRule, nextGokje, readLog, readSettings, removeRule, validateGokje, writeSettings, type GokjeInput } from "../src/lib/learnGokje.js";
import { readChecks, saveCheck } from "../src/lib/learnCheck.js";
import { ctxFor, fakeFetch, tmp } from "./helpers.js";

const DAY = 86_400_000;
const T0 = Date.parse("2026-12-18T09:00:00Z");
/** a fixed "shuffle": every swap picks 0, which puts the right answer (index 0) on the last letter, c */
const toC = () => 0;

function world() {
  const dir = tmp();
  writeFileSync(join(dir, "nb_orders.py"), ["import x", "", "df = df.withColumn('rn', row_number().over(w.orderBy(col('updated_at').desc())))", "df = df.filter('rn = 1')", ""].join("\n"));
  const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
  ctx.env.DPEK_LEARN_HOME = tmp("learn-");
  ctx.now = () => T0;
  return { dir, ctx, lines };
}

const gokje = (o: Partial<GokjeInput> = {}): GokjeInput => ({
  question: "Welke rij blijft er over?",
  picture: "order 17 2x -> nb_orders -> silver: [ ?? ]",
  right: "de nieuwste",
  wrong: ["de eerste die binnenkwam", "de rij met het hoogste bedrag"],
  file: "nb_orders.py",
  quote: "orderBy(col('updated_at').desc())",
  why: "de bron stuurt een order soms dubbel",
  angles: [
    { question: "Twee rijen met dezelfde updated_at. Wat gebeurt er?", right: "er blijft er één over, welke is toeval", wrong: ["allebei blijven", "de run faalt"] },
    { question: "De filter op rn = 1 is weg. Wat merk je als eerste?", right: "silver telt orders dubbel", wrong: ["de run faalt", "niets, gold ontdubbelt zelf"] },
    { question: "Wat stond hier eerst?", answer: "dropDuplicates op order_id: welke rij bleef was toeval" },
  ],
  ...o,
});

describe("gokje: one guess under finished work", () => {
  it("validates what the agent wrote", () => {
    expect(validateGokje(gokje())).toEqual([]);
    expect(validateGokje(gokje({ wrong: ["a"] })).join()).toContain("exactly two wrong");
    expect(validateGokje(gokje({ wrong: ["de nieuwste", "x"] })).join()).toContain("three different");
    expect(validateGokje(gokje({ picture: "x".repeat(70) + "[ ?? ]" })).join()).toContain("58");
    expect(validateGokje(gokje({ angles: [] })).join()).toContain("exactly three");
    expect(validateGokje(gokje({ quote: "kort" })).join()).toContain("at least 8");
  });

  it("finds a quote with other whitespace", () => {
    expect(findQuote("a\n  x  =   1 + 2\n", "x = 1 + 2")).toBe(2);
    expect(findQuote("a\n", "niet hier")).toBe(0);
  });

  it("no line on disk: no gokje", () => {
    const { ctx } = world();
    expect(() => addGokje(ctx, gokje({ quote: "dropDuplicates(['order_id'])" }), T0)).toThrow(/not in nb_orders.py: no gokje/);
    expect(readLog(ctx.env)).toEqual([]);
  });

  it("the CLI shuffles and keeps the key; the answer prints the line from disk", () => {
    const { ctx } = world();
    const r = addGokje(ctx, gokje(), T0, toC);
    expect(r.id).toBe("2026-12-18-1");
    expect(r.line).toBe(3);
    expect(r.options[2]).toBe("de nieuwste");
    expect(r.text).toContain("Gokje (1 letter, of typ gewoon door)");
    expect(r.text).toContain("  c  de nieuwste");
    const miss = answerGokje(ctx, "a", T0 + 60_000);
    expect(miss.hit).toBe(false);
    expect(miss.text).toContain("Mis, het is c.");
    expect(miss.text).toContain("Er staat: nb_orders.py:3");
    expect(miss.text).toContain("Volgens de agent: de bron stuurt een order soms dubbel");
    expect(miss.next).toBe("2026-12-20");
    expect(() => answerGokje(ctx, "b", T0 + 120_000)).toThrow(/no open gokje/);
  });

  it("comes back from another angle: miss after 2 days, hit after a week, the last without options", () => {
    const { ctx } = world();
    addGokje(ctx, gokje(), T0, toC);
    answerGokje(ctx, "c", T0); // hit: a week
    expect(nextGokje(ctx, T0 + 6 * DAY, toC).comeback).toBeUndefined();
    const c1 = nextGokje(ctx, T0 + 7 * DAY, toC);
    expect(c1.comeback?.round).toBe(1);
    expect(c1.comeback?.text).toContain("Weet je deze nog?");
    expect(c1.comeback?.text).toContain("Twee rijen met dezelfde updated_at");
    expect(answerGokje(ctx, "a", T0 + 7 * DAY).hit).toBe(false); // the right one is on c
    const c2 = nextGokje(ctx, T0 + 9 * DAY, toC);
    expect(c2.comeback?.round).toBe(2);
    const a2 = answerGokje(ctx, "c", T0 + 9 * DAY);
    expect(a2.hit).toBe(true);
    expect(a2.next).toBe("2027-01-17");
    const c3 = nextGokje(ctx, T0 + 30 * DAY, toC);
    expect(c3.comeback?.text).toContain("k = kijken");
    expect(() => answerGokje(ctx, "a", T0 + 30 * DAY)).not.toThrow();
    // the last round is never graded
    expect(readLog(ctx.env).filter((e) => e.t === "answer").pop()).toMatchObject({ round: 3, hit: null });
    expect(nextGokje(ctx, T0 + 90 * DAY, toC).comeback).toBeUndefined();
  });

  it("a comeback whose line left the code falls away silently", () => {
    const { ctx, dir } = world();
    addGokje(ctx, gokje(), T0, toC);
    answerGokje(ctx, "b", T0);
    writeFileSync(join(dir, "nb_orders.py"), "df = df.dropDuplicates(['order_id'])\n");
    const r = nextGokje(ctx, T0 + 3 * DAY, toC);
    expect(r).toMatchObject({ allowed: true });
    expect(r.comeback).toBeUndefined();
    expect(readLog(ctx.env).some((e) => e.t === "gone")).toBe(true);
  });

  it("at most 3 a day, quiet after two ignored, off and on, and off by itself when hardly played", () => {
    const { ctx } = world();
    for (let i = 0; i < 3; i++) {
      addGokje(ctx, gokje(), T0 + i * 1000, toC);
      answerGokje(ctx, "c", T0 + i * 1000);
    }
    expect(nextGokje(ctx, T0 + 5000)).toMatchObject({ allowed: false, reason: "vandaag al 3: morgen weer" });
    expect(() => addGokje(ctx, gokje(), T0 + 6000)).toThrow(/no gokje now/);
    const t1 = T0 + DAY;
    addGokje(ctx, gokje(), t1, toC);
    addGokje(ctx, gokje(), t1 + 1000, toC);
    expect(nextGokje(ctx, t1 + 2000).reason).toBe("de laatste twee bleven liggen: morgen weer");
    expect(nextGokje(ctx, t1 + DAY).allowed).toBe(true);
    writeSettings(ctx.env, { on: false, style: "tekst", offBy: "user" });
    expect(nextGokje(ctx, t1 + DAY).reason).toContain("uit");
    writeSettings(ctx.env, { on: true, style: "klik" });
    expect(nextGokje(ctx, t1 + DAY)).toMatchObject({ allowed: true, style: "klik" });
    // two weeks on: 6 shown in the last 14 days, 0 answered
    const t2 = T0 + 15 * DAY;
    for (let i = 0; i < 5; i++) addGokje(ctx, gokje(), t2 - (5 - i) * DAY, toC);
    expect(() => addGokje(ctx, gokje(), t2, toC)).toThrow(/minder dan 1 op 3/);
    expect(nextGokje(ctx, t2 + 1000).reason).toContain("minder dan 1 op 3");
    expect(readSettings(ctx.env)).toMatchObject({ on: false, offBy: "auto" });
  });

  it("unique ids on one day, slechte vraag, stats", () => {
    const { ctx } = world();
    const a = addGokje(ctx, gokje(), T0, toC);
    answerGokje(ctx, "c", T0);
    const b = addGokje(ctx, gokje(), T0 + 1000, toC);
    expect([a.id, b.id]).toEqual(["2026-12-18-1", "2026-12-18-2"]);
    expect(badGokje(ctx, T0 + 2000)).toBe(b.id);
    expect(() => answerGokje(ctx, "a", T0 + 3000)).toThrow(/no open gokje/);
    expect(gokjeStats(ctx.env)[0]).toMatchObject({ week: "2026-12-14", shown: 2, answered: 1 });
  });

  it("the commands: next, add, answer, bad, stijl, stats", async () => {
    const { ctx, lines, dir } = world();
    const f = join(dir, "g.json");
    writeFileSync(f, JSON.stringify(gokje()));
    expect(await main(["learn", "gokje", "next"], ctx)).toBe(0);
    expect(lines.join("\n")).toContain("gokje mag (stijl tekst)");
    lines.length = 0;
    expect(await main(["learn", "gokje", "add", "--file", f], ctx)).toBe(0);
    expect(lines.join("\n")).toContain("Welke rij blijft er over?");
    lines.length = 0;
    expect(await main(["learn", "gokje", "answer", "b."], ctx)).toBe(0);
    expect(lines.join("\n")).toMatch(/^(Raak\.|Mis, het is [ac]\.)/);
    lines.length = 0;
    expect(await main(["learn", "gokje", "answer", "x"], ctx)).toBe(1);
    expect(await main(["learn", "gokje", "stijl", "klik"], ctx)).toBe(0);
    expect(readSettings(ctx.env).style).toBe("klik");
    lines.length = 0;
    expect(await main(["learn", "gokje", "stats"], ctx)).toBe(0);
    expect(lines.join("\n")).toMatch(/2026-12-14\s+1\s+1/);
    lines.length = 0;
    expect(await main(["learn", "check", "stats"], ctx)).toBe(0);
    expect(lines.join("\n")).toContain("gokjes week 2026-12-14: 1 getoond, 1 beantwoord");
  });

  it("aan puts the rule where Claude Code, Codex and opencode read it; uit takes only that out", async () => {
    const { ctx, lines } = world();
    const home = tmp("home-");
    ctx.env.HOME = home;
    delete ctx.env.XDG_CONFIG_HOME;
    mkdirSync(join(home, ".claude"));
    writeFileSync(join(home, ".claude", "CLAUDE.md"), "## Mijn regels\n- kort\n");
    mkdirSync(join(home, ".codex"));
    writeFileSync(join(home, ".codex", "AGENTS.md"), "# eigen\n");
    mkdirSync(join(home, ".config", "opencode"), { recursive: true });
    writeFileSync(join(home, ".config", "opencode", "opencode.json"), JSON.stringify({ model: "x", instructions: ["eigen.md"] }));
    expect(await main(["learn", "gokje", "aan"], ctx)).toBe(0);
    expect(lines.join("\n")).toContain("gokjes aan");
    expect(readFileSync(join(home, ".claude", "CLAUDE.md"), "utf8")).toBe("## Mijn regels\n- kort\n\n@~/.claude/dpek-gokje.md\n");
    expect(readFileSync(join(home, ".claude", "dpek-gokje.md"), "utf8")).toContain("# Gokje");
    expect(readFileSync(join(home, ".codex", "AGENTS.md"), "utf8")).toMatch(/^# eigen\n\n<!-- dpek gokje begin -->\n# Gokje[\s\S]*<!-- dpek gokje einde -->\n$/);
    const oc = JSON.parse(readFileSync(join(home, ".config", "opencode", "opencode.json"), "utf8"));
    expect(oc.model).toBe("x");
    expect(oc.instructions).toEqual(["eigen.md", join(home, ".config", "opencode", "dpek-gokje.md").replace(/\\/g, "/")]);
    // twice: nothing doubles
    expect(await main(["learn", "gokje", "aan"], ctx)).toBe(0);
    expect(readFileSync(join(home, ".claude", "CLAUDE.md"), "utf8").match(/dpek-gokje/g)).toHaveLength(1);
    expect(readFileSync(join(home, ".codex", "AGENTS.md"), "utf8").match(/gokje begin/g)).toHaveLength(1);
    expect(await main(["learn", "gokje", "uit"], ctx)).toBe(0);
    expect(readFileSync(join(home, ".claude", "CLAUDE.md"), "utf8")).toBe("## Mijn regels\n- kort\n");
    expect(readFileSync(join(home, ".codex", "AGENTS.md"), "utf8")).toBe("# eigen\n");
    expect(JSON.parse(readFileSync(join(home, ".config", "opencode", "opencode.json"), "utf8")).instructions).toEqual(["eigen.md"]);
    expect(readSettings(ctx.env)).toMatchObject({ on: false, offBy: "user" });
  });

  it("an opencode config with comments is left alone", () => {
    const home = tmp("home-");
    mkdirSync(join(home, ".config", "opencode"), { recursive: true });
    const f = join(home, ".config", "opencode", "opencode.jsonc");
    writeFileSync(f, '{\n  // mijn model\n  "model": "x"\n}\n');
    const done = installRule({ HOME: home }, "# Gokje\n", home);
    expect(done.join()).toContain("heeft commentaar");
    expect(readFileSync(f, "utf8")).toContain("// mijn model");
    expect(removeRule({ HOME: home }, home)).toEqual([]);
    expect(existsSync(join(home, ".claude"))).toBe(false);
  });
});

describe("gokje: what the review found", () => {
  it("aan after the auto-off really switches it on", async () => {
    const { ctx } = world();
    for (const d of [16, 13, 11, 9, 7, 5, 3]) addGokje(ctx, gokje(), T0 - d * DAY, toC);
    expect(nextGokje(ctx, T0).reason).toContain("minder dan 1 op 3");
    ctx.env.HOME = tmp("home-");
    expect(await main(["learn", "gokje", "aan"], ctx)).toBe(0);
    expect(nextGokje(ctx, T0 + 60_000)).toMatchObject({ allowed: true });
  });

  it("an ignored first round is let go; an ignored comeback comes again the next day", () => {
    const { ctx } = world();
    addGokje(ctx, gokje(), T0, toC);
    answerGokje(ctx, "a", T0);
    addGokje(ctx, gokje(), T0 + 1000, toC); // ignored
    const c = nextGokje(ctx, T0 + 2 * DAY, toC);
    expect(c.comeback?.id).toBe("2026-12-18-1");
    // left lying: tomorrow again
    expect(nextGokje(ctx, T0 + 3 * DAY, toC).comeback?.id).toBe("2026-12-18-1");
    expect(answerGokje(ctx, "c", T0 + 3 * DAY).id).toBe("2026-12-18-1");
  });

  it("without --id the answer goes to an open gokje of this repository only", () => {
    const a = world();
    const b = world();
    b.ctx.env.DPEK_LEARN_HOME = a.ctx.env.DPEK_LEARN_HOME;
    const x = addGokje(a.ctx, gokje(), T0, toC);
    addGokje(b.ctx, gokje(), T0 + 1000, toC);
    expect(answerGokje(a.ctx, "c", T0 + 2000).id).toBe(x.id);
  });

  it("add without --file reads the draft outside the repository and removes it", async () => {
    const { ctx, lines, dir } = world();
    expect(await main(["learn", "gokje", "next", "--json"], ctx)).toBe(0);
    const { draft } = JSON.parse(lines.join(""));
    expect(draft.startsWith(dir)).toBe(false);
    writeFileSync(draft, JSON.stringify(gokje()));
    lines.length = 0;
    expect(await main(["learn", "gokje", "add"], ctx)).toBe(0);
    expect(lines.join("\n")).toContain("id 2026-12-18-1");
    expect(existsSync(draft)).toBe(false);
    lines.length = 0;
    writeSettings(ctx.env, { on: false, style: "tekst", offBy: "user" });
    expect(await main(["learn", "gokje", "next", "--asked"], ctx)).toBe(0);
    expect(lines.join("\n")).toContain("Zeg dat in 1 regel.");
  });
});

describe("the check queue: a lock and unique ids", () => {
  it("the same title on the same day is kept twice", () => {
    const env = { DPEK_LEARN_HOME: tmp("learn-") };
    const c = { kind: "check" as const, title: "Zelfde", prediction: "p", predictionHit: true, questions: [{ question: "q", kind: "open" as const, expected: "e", given: "g", correct: false, verified: true }] };
    const a = saveCheck(env, c, T0);
    const b = saveCheck(env, c, T0);
    expect(a.id).not.toBe(b.id);
    expect(readChecks(env)).toHaveLength(2);
  });
});
