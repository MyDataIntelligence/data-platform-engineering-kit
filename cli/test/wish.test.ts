import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readWishes, sinceOf, wishFile } from "../src/lib/wish.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, tmp } from "./helpers.js";

function world() {
  const { ctx, lines, errs } = ctxFor(tmp("dpek-wish-"), fakeFetch([]).fn);
  const home = tmp("dpek-home-");
  mkdirSync(join(home, ".claude"));
  mkdirSync(join(home, ".codex"));
  writeFileSync(join(home, ".claude", "CLAUDE.md"), "# Mine\n");
  ctx.env.HOME = home;
  let t = Date.parse("2026-12-21T10:00:00Z");
  ctx.now = () => t;
  const go = async (...argv: string[]) => {
    lines.length = errs.length = 0;
    const code = await main(["wish", ...argv], ctx);
    return { code, out: lines.join("\n"), err: errs.join("\n") };
  };
  return { ctx, go, home, at: (iso: string) => (t = Date.parse(iso)), claude: () => readFileSync(join(home, ".claude", "CLAUDE.md"), "utf8") };
}

describe("dpek wish", () => {
  it("keeps the user's words; the same wish again counts and stands first in the file", async () => {
    const w = world();
    await w.go("add", "Titel korter maken", "--about", "pr");
    expect((await w.go("add", "voortaan grotere letters op de dia's", "--about", "demo", "--now", "24 punts", "--want", "28 punts")).out).toBe("wish 2 (demo) kept");
    expect((await w.go("add", "grotere letters op de dia's graag", "--about", "Demo")).out).toBe("wish 2 (demo) said 2 times now");
    const r = await w.go("export", "--lang", "nl");
    expect(r.out).toMatch(/^2 wishes: .*dpek-wensen-2026-12-21\.md$/);
    const md = readFileSync(r.out.replace(/^2 wishes: /, ""), "utf8");
    expect(md.indexOf("## demo")).toBeLessThan(md.indexOf("## pr"));
    expect(md).toContain("> voortaan grotere letters op de dia's");
    expect(md).toContain("**Nu:** 24 punts");
    expect(md).toContain("**Gewenst:** 28 punts");
    expect(md).toContain("**Gezegd:** 2 keer, 2026-12-21");
    expect(md).toContain('dpek wish done 1,2 --result "<versie>"');
  });

  it("per day, per week, or only what was not handed over; said again it goes along again", async () => {
    const w = world();
    w.at("2026-12-10T10:00:00Z");
    await w.go("add", "oude wens over tabellen", "--about", "fabric");
    w.at("2026-12-21T10:00:00Z");
    await w.go("add", "nieuwe wens over plaatjes", "--about", "demo");
    expect(JSON.parse((await w.go("export", "--since", "week", "--json")).out).ids).toEqual([2]);
    expect(JSON.parse((await w.go("export", "--new", "--json")).out).ids).toEqual([1]);
    expect((await w.go("export", "--new", "--lang", "nl")).out).toBe("Er zijn geen open wensen.");
    await w.go("add", "nieuwe wens over plaatjes", "--about", "demo");
    expect(JSON.parse((await w.go("export", "--new", "--json")).out).ids).toEqual([2]);
    const monday = new Date(sinceOf("week", new Date(2026, 11, 27, 12).getTime())); // a Sunday belongs to the week of its Monday
    expect([monday.getDate(), monday.getDay()]).toEqual([21, 1]);
    expect((await w.go("export", "--since", "ooit")).err).toContain("--since is day, week");
  });

  it("the file to hand over holds no secret, e-mail address or home folder", async () => {
    const w = world();
    await w.go("add", "mail naar jan@bedrijf.example en token=abc123geheim uit /home/jan/map", "--about", "pr");
    const md = readFileSync(JSON.parse((await w.go("export", "--json")).out).file, "utf8");
    expect(md).not.toMatch(/jan@|abc123geheim|\/home\/jan/);
  });

  it("--rule holds at once in every agent, and goes when the wish is done; the user's own text stays", async () => {
    const w = world();
    await w.go("add", "nooit technische woorden op dia's", "--about", "demo", "--rule");
    expect(w.claude()).toContain("- nooit technische woorden op dia's");
    expect(readFileSync(join(w.home, ".codex", "AGENTS.md"), "utf8")).toContain("nooit technische woorden");
    expect((await w.go("done", "1")).err).toContain("--result");
    expect((await w.go("done", "1", "--result", "1.0.7")).out).toContain("0 still open");
    expect(w.claude()).toBe("# Mine\n");
    expect((await w.go("list")).out).toContain("no open wishes");
    expect((await w.go("list", "--all")).out).toContain("done: 1.0.7");
  });

  it("developer mode is off until asked, one rule for every agent, and leaves nothing behind", async () => {
    const w = world();
    expect((await w.go("mode")).out).toContain("developer mode is off");
    await w.go("mode", "on");
    await w.go("mode", "on");
    expect(w.claude().match(/dpek developer mode/g)).toHaveLength(1);
    await w.go("mode", "off");
    expect(w.claude()).toBe("# Mine\n");
    expect(existsSync(join(w.home, ".codex", "AGENTS.md"))).toBe(false);
  });

  it("the kit changes only on the user's word: with its repository set, up to a draft pull request", async () => {
    const w = world();
    await w.go("mode", "on");
    expect(w.claude()).toContain("Never change the kit without that");
    expect(w.claude()).toContain("the repository of the kit is not set");
    expect((await w.go("mode", "on", "--kit", w.home)).err).toContain("is not the repository of dpek");
    const kit = join(__dirname, "..", "..");
    await w.go("mode", "on", "--kit", kit);
    await w.go("mode", "on");
    expect(w.claude()).toContain(`work through that file in ${kit}`);
    expect(w.claude()).toContain("never merge, release or publish");
    expect(w.claude().match(/dpek developer mode/g)).toHaveLength(1);
  });

  it("what dpek saw by itself comes below the wishes, as a proposal; not in a file about one part", async () => {
    const w = world();
    const p = { schema: 1, nextId: 2, rules: [{ id: 1, text: "geen Engelse kopjes", key: "geen engelse kopje", status: "proposed", said: [{ at: "2026-12-20T10:00:00Z", session: "a" }, { at: "2026-12-21T09:00:00Z", session: "b" }] }] };
    writeFileSync(join(w.ctx.env.DPEK_CONFIG_HOME!, "prefs.json"), JSON.stringify(p));
    await w.go("add", "grotere letters", "--about", "demo");
    const r = JSON.parse((await w.go("export", "--lang", "nl", "--json")).out);
    expect(r).toMatchObject({ wishes: 1, seen: 1 });
    const md = readFileSync(r.file, "utf8");
    expect(md.indexOf("grotere letters")).toBeLessThan(md.indexOf("## Gezien door dpek"));
    expect(md).toContain("- geen Engelse kopjes (gezegd in 2 gesprekken)");
    expect(md).toContain("Bouw hiervan niets zonder een ja");
    expect(JSON.parse((await w.go("export", "--about", "demo", "--json")).out).seen).toBe(0);
  });

  it("a list that cannot be read is never written over", async () => {
    const w = world();
    await w.go("add", "iets", "--about", "pr");
    writeFileSync(wishFile(w.ctx.env), "{kapot");
    expect((await w.go("add", "nog iets")).err).toContain("nothing was changed");
    expect(readFileSync(wishFile(w.ctx.env), "utf8")).toBe("{kapot");
    expect(() => readWishes(w.ctx.env)).toThrow();
  });
});
