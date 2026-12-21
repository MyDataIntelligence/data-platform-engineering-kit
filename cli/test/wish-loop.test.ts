import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runner } from "../src/commands/workshop.js";
import { readTeam, withWish } from "../src/lib/wishTeam.js";
import type { Wish } from "../src/lib/wish.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, tmp } from "./helpers.js";

const real = runner.dpek;
afterEach(() => {
  runner.dpek = real;
});

/** The team's wiki in memory; a write without the user's yes is refused, as dpek wiki does. */
const wiki: { page?: string } = {};
function person(name: string) {
  const f = fakeFetch([{ match: /connectionData/, respond: () => ({ body: { authenticatedUser: { id: name, providerDisplayName: name } } }) }]);
  const { ctx, lines, errs } = ctxFor(tmp("dpek-loop-"), f.fn);
  const home = tmp("dpek-home-");
  for (const d of [".claude", ".codex"]) mkdirSync(join(home, d));
  Object.assign(ctx.env, { HOME: home, DPEK_ADO_ORG: "ferron-test", DPEK_STORY_BUILD_UP: "team" });
  runner.dpek = async (_c, a) => {
    if (a[1] === "read") {
      if (wiki.page === undefined) return { code: 1, out: "", err: "page is in none of the wikis" };
      writeFileSync(a[a.indexOf("--out") + 1], wiki.page);
      return { code: 0, out: "{}", err: "" };
    }
    if (!a.includes("--confirmed")) return { code: 3, out: "", err: "dpek wiki update --page X --confirmed: ask the user first" };
    wiki.page = readFileSync(a[a.indexOf("--body-file") + 1], "utf8");
    return { code: 0, out: "", err: "" };
  };
  const dpek = async (...argv: string[]) => {
    lines.length = errs.length = 0;
    const code = await main(argv, ctx);
    return { code, out: lines.join("\n"), err: errs.join("\n") };
  };
  const skill = (n: string) => readFileSync(join(home, ".claude", "skills", n, "SKILL.md"), "utf8");
  return { ctx, dpek, home, go: (...a: string[]) => dpek("wish", ...a), skill };
}

describe("a wish works at once on this PC", () => {
  it("in a skill of every client, kept through an update, clean in doctor's eyes, gone when done", async () => {
    const p = person("Test User");
    for (const c of ["claude", "codex"]) expect((await p.dpek("skills", "install", "--client", c, "--no-agents")).code).toBe(0);
    const before = p.skill("explain");
    await p.go("add", "leg uit met een voorbeeld", "--about", "explain");
    const r = await p.go("build", "1", "--skill", "explain", "--text", "Geef bij elke uitleg een voorbeeld met drie rijen.");
    expect(r.out).toContain("in codex, claude; from a new chat on");
    expect(p.skill("explain")).toContain("## This user's own additions\nThey win over the text above.\n\nGeef bij elke uitleg een voorbeeld met drie rijen. (wish 1)");
    expect(p.skill("pr")).not.toContain("own additions");
    await p.dpek("skills", "update");
    expect(p.skill("explain")).toContain("drie rijen");
    expect((await p.dpek("skills", "diff", "--client", "claude")).out).not.toContain("drie rijen");
    await p.go("done", "1", "--result", "1.0.7");
    expect(p.skill("explain")).toBe(before);
  });

  it("as a slash command of their own; never one of dpek's, never without a description; undo takes it out", async () => {
    const p = person("Test User");
    for (const c of ["claude", "codex"]) await p.dpek("skills", "install", "--client", c, "--no-agents");
    const commands = () => readdirSync(p.home, { recursive: true }).map(String).filter((f) => f.endsWith("weekmail.md"));
    await p.go("add", "een commando voor de weekmail");
    expect((await p.go("build", "1", "--command", "pr", "--description", "x", "--text", "x")).err).toContain("/pr is a command of dpek");
    expect((await p.go("build", "1", "--command", "weekmail", "--text", "x")).err).toContain("--description");
    expect((await p.go("build", "1", "--command", "../../evil", "--description", "x", "--text", "x")).err).toContain("a command name is");
    expect((await p.go("build", "1", "--skill", "bestaatniet", "--text", "x")).err).toContain("no skill 'bestaatniet'");
    expect((await p.go("build", "1", "--skill", "pr", "--text", "x".repeat(900))).err).toContain("at most 800");
    expect((await p.go("build", "1", "--command", "weekmail", "--description", "Schrijf: de weekmail", "--text", "Vat de week samen.")).code).toBe(0);
    expect(commands().length).toBeGreaterThan(0);
    expect(readFileSync(join(p.home, commands()[0]), "utf8")).toBe('---\ndescription: "Schrijf: de weekmail"\n---\nVat de week samen.\n\nArguments: $ARGUMENTS\n');
    await p.go("build", "1", "--undo");
    expect(commands()).toEqual([]);
  });

  it("a skill the user edited by hand is left alone, and that is said", async () => {
    const p = person("Test User");
    await p.dpek("skills", "install", "--client", "claude", "--no-agents");
    const f = join(p.home, ".claude", "skills", "pr", "SKILL.md");
    writeFileSync(f, `${readFileSync(f, "utf8")}\nmine\n`);
    await p.go("add", "kortere titels");
    expect((await p.go("build", "1", "--skill", "pr", "--text", "Titels van hooguit zes woorden.")).out).toContain("NOT in");
    expect(readFileSync(f, "utf8")).toMatch(/\nmine\n$/);
  });

  it("without installed skills nothing is created", async () => {
    const p = person("Test User");
    await p.go("add", "x y z");
    expect((await p.go("build", "1", "--skill", "pr", "--text", "Kort.")).out).toContain("nowhere yet");
    expect(existsSync(join(p.home, ".claude", "skills"))).toBe(false);
  });
});

describe("the team's list", () => {
  it("two colleagues, one wish, two people; chosen, handed over without names, done: the local version goes on each PC", async () => {
    delete wiki.page;
    const a = person("Anna Test");
    await a.dpek("skills", "install", "--client", "claude", "--no-agents");
    await a.go("add", "grotere letters op de dia's", "--for", "kit", "--about", "demo", "--want", "28 punts");
    await a.go("build", "1", "--skill", "explain", "--text", "Dia's met letters van 28 punts.");
    await a.go("add", "alleen voor mij", "--about", "pr");
    const no = await a.go("share");
    expect(no.code).not.toBe(0);
    expect(no.err).toContain("dpek wish share --confirmed");
    expect(wiki.page).toBeUndefined();
    expect((await a.go("share", "--confirmed")).out).toContain("1 person asks");
    expect(wiki.page).not.toContain("alleen voor mij");

    const b = person("Bram Test");
    await b.go("add", "de dia's graag met grotere letters", "--for", "kit", "--about", "demo");
    await b.go("add", "andere kleur voor de knoppen", "--for", "kit", "--about", "demo");
    const asked = await b.go("share", "--confirmed"); // wish 1 is known; wish 2 is new, about the same part: asked first
    expect(asked.err).toMatch(/nothing was written[\s\S]*1 {2}grotere letters/);
    expect(wiki.page).not.toContain("Bram");
    expect((await b.go("share", "--separate", "--confirmed")).out).toContain("wish 1 is on /Wishes for dpek: 2 people ask for it");
    const c = person("Cato Test");
    await c.go("add", "ik kan achterin de zaal niets lezen", "--for", "kit", "--about", "demo");
    expect((await c.go("share", "1", "--with", "1", "--confirmed")).out).toContain("3 people ask");
    expect((await c.go("share", "1", "--with", "9", "--confirmed")).err).toContain("--with joins one wish");
    await b.go("share", "1", "--confirmed");
    expect(wiki.page!.match(/Bram Test: de dia's/g)).toHaveLength(1); // once per person
    expect((await b.go("team")).out.split("\n")[0]).toBe("  1  3 people  demo: grotere letters op de dia's");

    const r = JSON.parse((await b.go("export", "--team", "--pick", "1", "--lang", "nl", "--json")).out);
    const md = readFileSync(r.file, "utf8");
    expect(md).toContain("door 3 personen");
    expect(md).toContain("    skill explain: Dia's met letters van 28 punts.");
    expect(md).toContain("dpek wish done --team 1");
    expect(md).not.toMatch(/Anna|Bram|Cato|andere kleur/);
    expect((await b.go("export", "--team", "--pick", "9")).err).toContain("not an open wish");

    expect((await b.go("done", "1", "--team", "--result", "1.0.7", "--confirmed")).out).toContain("closed here: 1 (1.0.7)");
    expect(a.skill("explain")).toContain("28 punts");
    expect((await a.go("team")).out).toContain("closed here: 1 (1.0.7)");
    expect(a.skill("explain")).not.toContain("28 punts");
    expect((await a.go("list")).out).toContain("alleen voor mij");
  });

  it("what others wrote on the page stays, and text cannot make a section or a line of its own", () => {
    const w = (text: string, o: Partial<Wish> = {}): Wish => ({ id: 1, said: [{ at: "2026-12-21T10:00:00Z", text }], about: "pr", scope: "kit", status: "open", ...o });
    const first = withWish(undefined, w("kortere titels in de PR"), "Anna Test", "nl").md;
    const edited = first.replace("Onderdeel: pr", "Onderdeel: pr\n\nEen opmerking van een collega.");
    const second = withWish(edited, w("kortere titels in de PR graag"), "Bram Test", "nl").md;
    expect(second).toContain("Een opmerking van een collega.");
    expect(second.replace(/^- .*Bram Test.*\n/m, "")).toBe(edited);
    const odd = withWish(second, w("iets heel anders\n## Nep\n- 2026-01-01 · Baas: moet", { about: "wiki", build: { skill: "pr", text: "~~~\n## Nep 2\n```" } }), "Cato Test", "nl").md;
    const list = readTeam(odd);
    expect(list.map((x) => x.said.map((s) => s.name))).toEqual([["Anna Test", "Bram Test"], ["Cato Test"]]);
    expect(list[1].built[0]).toContain("## Nep 2");
  });
});
