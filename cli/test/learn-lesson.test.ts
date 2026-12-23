import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyStory, lessonFrom, validateLesson, type LessonFile } from "../src/lib/learnLesson.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, sh, tmp, write } from "./helpers.js";

/** main plus a branch that replaces one rule by another, changes its caller, adds a test and leaves a second caller alone. */
function world() {
  const { dir } = makeRepo();
  write(dir, "app/rules.py", "def is_docs(path):\n    return path.endswith('.md')\n");
  write(dir, "app/impact.py", "from app.rules import is_docs\n\ndef impact(paths):\n    return [p for p in paths if not is_docs(p)]\n");
  write(dir, "tools/report.py", "from app.rules import is_documentation\n\ndef report(p):\n    return is_documentation(p)\n");
  write(dir, "app/old.py", "def gone():\n    return 1\n");
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-m", "base"]);
  sh(dir, ["push", "origin", "main"]);
  sh(dir, ["switch", "-c", "feature/7-docs-rule"]);
  write(dir, "app/rules.py", "def is_documentation(path):\n    if path.endswith('.txt'):\n        return 'readme' in path\n    return path.endswith('.md')\n");
  write(dir, "app/impact.py", "from app.rules import is_documentation\n\ndef impact(paths):\n    return [p for p in paths if not is_documentation(p)]\n");
  write(dir, "tests/test_rules.py", "from app.rules import is_documentation\n\ndef test_txt():\n    assert not is_documentation('constraints.txt')\n");
  sh(dir, ["rm", "-q", "app/old.py"]);
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-m", "a rule that reads the name"]);
  return dir;
}

function go(dir: string, args: string[], env: Record<string, string> = {}) {
  const { ctx, lines, errs } = ctxFor(dir, fakeFetch([]).fn);
  Object.assign(ctx.env, { DPEK_LEARN_HOME: tmp("dpek-learn-") }, env);
  return main(args, ctx).then((code) => ({ code, out: lines.join("\n"), errs: errs.join("\n"), ctx }));
}

async function lessonOf(dir: string, extra: string[] = []): Promise<LessonFile> {
  const out = join(tmp(), "lesson.json");
  const r = await go(dir, ["learn", "lesson", "--out", out, ...extra]);
  expect(r.errs).toBe("");
  expect(r.code).toBe(0);
  return JSON.parse(readFileSync(out, "utf8"));
}

const WALK = {
  node: "s:app/rules.py#is_documentation",
  title: "One file through the rule",
  checks: [{ id: "md", question: "Does it end in .md?" }, { id: "txt", question: "Does it end in .txt?" }, { id: "name", question: "Is it a readme?" }],
  results: [{ label: "Documentation" }, { label: "Not documentation" }],
  versions: [{ label: "Before", checks: ["md"] }, { label: "After", checks: ["txt", "name", "md"] }],
  cases: [{ label: "constraints.txt", runs: [{ steps: [["md", false]], result: 1 }, { steps: [["txt", true], ["name", false]], result: 1 }] }],
};

describe("dpek learn lesson", () => {
  it("builds the blocks on levels from the facts: folders, files with their status and lines, changed names", async () => {
    const l = await lessonOf(world());
    expect(l).toMatchObject({ kind: "lesson", version: 1, narration: "facts", levels: ["Folders", "Files", "Functions"] });
    const by = Object.fromEntries(l.nodes.map((n) => [n.id, n]));
    expect(by["d:app"]).toMatchObject({ parent: "", label: "app/", status: "unchanged" });
    expect(by["f:app/rules.py"]).toMatchObject({ parent: "d:app", label: "rules.py", status: "changed" });
    expect(by["f:app/rules.py"].before).toContain("def is_docs(path)");
    expect(by["f:app/rules.py"].after).toContain("def is_documentation(path)");
    expect(by["f:app/old.py"]).toMatchObject({ status: "removed" });
    expect(by["f:tests/test_rules.py"]).toMatchObject({ parent: "d:tests", status: "added", kind: "test" });
    // a name that only the new lines know is new, one that only the old lines define is gone, the rest is changed
    expect(by["s:app/rules.py#is_documentation"]).toMatchObject({ parent: "f:app/rules.py", label: "is_documentation()", status: "added" });
    expect(by["s:app/rules.py#is_docs"]).toMatchObject({ parent: "f:app/rules.py", status: "removed", after: "" });
    expect(by["s:app/rules.py#is_docs"].before).toContain("def is_docs(path)");
    expect(by["s:app/impact.py#impact"]).toMatchObject({ status: "changed" });
    // every parent is a block and no id is used twice: iDiagram would drop the block or refuse the file otherwise
    expect(new Set(l.nodes.map((n) => n.id)).size).toBe(l.nodes.length);
    expect(l.nodes.every((n) => !n.parent || by[n.parent])).toBe(true);
  });

  it("adds who names a changed name as unchanged context, with a link from what is needed to what uses it", async () => {
    const l = await lessonOf(world());
    const report = l.nodes.find((n) => n.id === "f:tools/report.py");
    expect(report).toMatchObject({ status: "unchanged", parent: "d:tools" });
    expect(report?.detail).toContain("is_documentation");
    expect(l.edges).toContainEqual({ from: "d:app", to: "d:tools", label: "used by" });
    expect(l.edges).toContainEqual({ from: "f:app/rules.py", to: "f:app/impact.py", label: "used by" });
    expect(l.edges.every((e) => l.nodes.some((n) => n.id === e.from) && l.nodes.some((n) => n.id === e.to))).toBe(true);
  });

  it("makes a tour from the facts alone: the whole, the busiest folder with before and now, the lines, who uses it", async () => {
    const l = await lessonOf(world());
    expect(l.tour[0]).toMatchObject({ say: "This change touches 4 file(s) in 2 folder(s)." });
    expect(l.tour[0].show).toEqual(expect.arrayContaining(["d:app", "d:tests"]));
    const app = l.tour.find((s) => s.at === "d:app");
    expect(app?.look).toContain("0 new, 1 removed");
    expect(l.tour.some((s) => s.code && s.show?.[0] === "f:app/rules.py")).toBe(true);
    expect(l.tour.at(-1)?.look).toContain("text search");
    // every step points at blocks that exist
    const ids = new Set(l.nodes.map((n) => n.id));
    expect(l.tour.every((s) => (!s.at || ids.has(s.at)) && (s.show ?? []).every((id) => ids.has(id)))).toBe(true);
  });

  it("puts what a step shows first among its siblings: a level shows nine blocks at a time", async () => {
    const dir = world();
    for (let i = 0; i < 12; i++) write(dir, `app/extra_${i}.py`, `x = ${i}\n`);
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "twelve more"]);
    const l = await lessonOf(dir);
    const inApp = l.nodes.filter((n) => n.parent === "d:app").map((n) => n.id);
    const step = l.tour.find((s) => s.at === "d:app");
    expect(inApp.length).toBeGreaterThan(9);
    expect(inApp.slice(0, step?.show?.length)).toEqual(step?.show);
  });

  it("writes Dutch sentences when the team language is Dutch", async () => {
    const dir = world();
    write(dir, ".agents/skills/_shared/references/team.yaml", "language: nl\n");
    const l = await lessonOf(dir);
    expect(l.levels).toEqual(["Mappen", "Bestanden", "Functies"]);
    expect(l.tour[0].say).toMatch(/^Deze wijziging raakt \d+ bestand/);
  });

  it("puts the written story on top: its tour, its walk-throughs and its sentences per block", async () => {
    const dir = world();
    const story = join(tmp(), "story.json");
    const text = {
      title: "A rule that reads the name",
      blocks: { "s:app/rules.py#is_documentation": { detail: "Is this path explanation only?", decision: "A .txt can steer a build." } },
      walks: [WALK],
      tour: [
        { say: "Left is how it was, right is how it is now.", at: "d:app", show: ["f:app/rules.py"] },
        { say: "The old rule looked at the extension only.", show: ["f:app/rules.py"], code: true },
        { say: "Someone changes constraints.txt.", look: "What does the new rule say?", walk: { case: 0, reveal: "ask" }, after: "It is not a readme." },
      ],
    };
    (await import("node:fs")).writeFileSync(story, JSON.stringify(text));
    const l = await lessonOf(dir, ["--file", story]);
    expect(l).toMatchObject({ narration: "story", title: "A rule that reads the name" });
    expect(validateLesson(l)).toEqual({ ok: true, errors: [] });
    expect(sh(dir, ["status", "--porcelain"]).trim()).toBe("");
    expect(l.tour).toHaveLength(3);
    expect(l.walks[0].cases[0].runs[1].result).toBe(1);
    expect(l.nodes.find((n) => n.id === "s:app/rules.py#is_documentation")).toMatchObject({ detail: "Is this path explanation only?", decision: "A .txt can steer a build." });
  });

  it("refuses a story that does not fit and writes nothing: iDiagram would drop the broken part without a word", async () => {
    const dir = world();
    const base = lessonFrom((JSON.parse((await go(dir, ["learn", "change", "--json", "--full"])).out)), "en");
    const bad = applyStory(base, {
      blocks: { "f:nope.py": { detail: "x" } },
      walks: [{ ...WALK, node: "s:nope", cases: [{ label: "a", runs: [{ steps: [["md", true]], result: 5 }] }, { label: "b", runs: [{ steps: [["name", true]], result: 0 }, { steps: [], result: 0 }] }] }],
      tour: [{ look: "no sentence" }, { say: "x", at: "f:tools/report.py" }, { say: "x", show: ["d:zzz"] }, { say: "x", code: true }, { say: "x", show: ["d:app"], code: true }, { say: "x", walk: { case: 9 } }, { say: "x", walk: { walk: 3, case: 0 } }],
    });
    expect(bad.errors).toEqual(expect.arrayContaining([
      'blocks: no block "f:nope.py"',
      'walks[0].node: no block "s:nope"',
      "walks[0].cases[0].runs: one per version (2), found 1",
      "walks[0].cases[0].runs[0].result: the index of a result (0 to 1)",
      'walks[0].cases[1].runs[0].steps: version 0 does not ask "name"',
      "tour[0].say is missing: the sentence that tells what you look at",
      'tour[1].at: block "f:tools/report.py" has nothing inside to show',
      'tour[2].show: no block "d:zzz"',
      "tour[3]: code needs the block first in show",
      'tour[4]: block "d:app" has no before or after lines to compare',
      "tour[5].walk.case: the index of a case of that walk",
      "tour[6].walk: no walk 3",
    ]));
    expect(bad.lesson).toBe(base);
    const story = join(tmp(), "story.json");
    const out = join(tmp(), "lesson.json");
    (await import("node:fs")).writeFileSync(story, JSON.stringify({ tour: [{ say: "x", show: ["d:zzz"] }] }));
    const r = await go(dir, ["learn", "lesson", "--file", story, "--out", out]);
    expect(r.code).not.toBe(0);
    expect(r.errs).toContain('tour[0].show: no block "d:zzz"');
    expect(existsSync(out)).toBe(false);
  });

  it("without --out the file goes outside the working tree, and the answer says how to open it and that nothing is uploaded", async () => {
    const dir = world();
    const r = await go(dir, ["learn", "lesson", "--json"], { DPEK_IDIAGRAM_URL: "https://diagram.example/api/v1" });
    const s = JSON.parse(r.out);
    expect(s).toMatchObject({ narration: "facts", walks: 0, open: "https://diagram.example/#learn" });
    expect(existsSync(s.file)).toBe(true);
    expect(sh(dir, ["status", "--porcelain"]).trim()).toBe("");
    expect(s.blocks).toContainEqual({ id: "f:app/rules.py", parent: "d:app", status: "changed", code: true });
    const t = await go(dir, ["learn", "lesson"]);
    expect(t.out).toContain("it is not uploaded");
    expect(t.out).toContain("write a story overlay outside the repository");
    expect(t.out).toContain("--out <requested-lesson.json>");
  });

  it("refuses an empty range", async () => {
    const { dir } = makeRepo();
    write(dir, "a.py", "x = 1\n");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "base"]);
    sh(dir, ["push", "origin", "main"]);
    sh(dir, ["switch", "-c", "feature/empty"]);
    const r = await go(dir, ["learn", "lesson"]);
    expect(r.code).not.toBe(0);
    expect(r.errs).toContain("nothing changed in this range");
  });
});

describe("dpek learn lesson validate", () => {
  const lesson = (): LessonFile => ({
    kind: "lesson", version: 1, id: "local-test", title: "A rule", description: "A change", narration: "facts", levels: ["Files", "Functions"],
    nodes: [
      { id: "file", parent: "", label: "file.py", kind: "file", group: "", status: "changed", detail: "", before: "1", after: "2" },
      { id: "function", parent: "file", label: "run()", kind: "function", group: "", status: "changed", detail: "", before: "1", after: "2" },
    ],
    edges: [{ from: "file", to: "function", label: "contains" }], commits: [],
    tour: [{ say: "See the rule", at: "file", show: ["function"], code: true }], walks: [],
  });

  it("checks a saved complete lesson without a repository or generating anything", async () => {
    const dir = tmp();
    const source = JSON.stringify(lesson());
    write(dir, "lesson.json", source);
    const file = join(dir, "lesson.json");
    const ok = await go(dir, ["learn", "lesson", "validate", "--file", file, "--json"]);
    expect(ok.code).toBe(0);
    expect(JSON.parse(ok.out)).toEqual({ ok: true, errors: [] });
    expect((await go(dir, ["learn", "lesson", "validate", "--file", file])).out).toContain("source facts were not verified");
    const help = await go(dir, ["learn", "lesson", "validate", "--help"]);
    expect(help.out).toContain("dpek learn lesson validate --file lesson.json");
    expect(readdirSync(dir)).toEqual(["lesson.json"]);
    expect(readFileSync(file, "utf8")).toBe(source);
  });

  it("rejects malformed or hanging graph references without modifying the input or output", async () => {
    const dir = tmp();
    const file = join(dir, "lesson.json");
    const output = join(dir, "untouched.json");
    write(dir, "untouched.json", "keep me");
    const invalid = lesson();
    invalid.edges[0].from = "missing";
    const source = JSON.stringify(invalid);
    write(dir, "lesson.json", source);
    const r = await go(dir, ["learn", "lesson", "validate", "--file", file, "--json"]);
    expect(r.code).not.toBe(0);
    expect(JSON.parse(r.out)).toMatchObject({ ok: false, errors: [expect.stringContaining("edges[0]")] });
    for (const args of [["--file", file, "--out", output], ["--file", file, "extra"], ["--file", file, "--pr", "7"], []]) {
      const misuse = await go(dir, ["learn", "lesson", "validate", ...args]);
      expect(misuse.code).not.toBe(0);
      expect(misuse.errs).toContain("usage: dpek learn lesson validate");
    }
    expect((await go(dir, ["learn", "lesson", "validat", "--out", output])).code).not.toBe(0);
    expect(readFileSync(file, "utf8")).toBe(source);
    expect(readFileSync(output, "utf8")).toBe("keep me");
    expect(readdirSync(dir).sort()).toEqual(["lesson.json", "untouched.json"]);
  });

  it("checks duplicate ids, missing ids, broken parents, cycles, and narrative references", () => {
    const id = lesson(); id.nodes[1].id = "file";
    expect(validateLesson(id).errors.join("\n")).toContain("duplicate");
    id.nodes[1].id = "";
    expect(validateLesson(id).errors.join("\n")).toContain("nonempty id");
    const parent = lesson(); parent.nodes[1].parent = "missing";
    expect(validateLesson(parent).errors.join("\n")).toContain("no parent");
    parent.nodes[1].parent = "file"; parent.nodes[0].parent = "function";
    expect(validateLesson(parent).errors.join("\n")).toContain("parent cycle");
    const tour = lesson(); tour.tour[0].show = ["missing"];
    expect(validateLesson(tour).errors.join("\n")).toContain('tour[0].show: no block "missing"');
    tour.tour[0].show = ["function"]; tour.tour[0].at = "missing";
    expect(validateLesson(tour).errors.join("\n")).toContain('tour[0].at: no block "missing"');
    expect(validateLesson({ ...lesson(), tour: [{ say: "x", show: "function" }] }).ok).toBe(false);
    expect(validateLesson({ ...lesson(), nodes: [null] }).ok).toBe(false);
    expect(validateLesson({ ...lesson(), tour: [{ say: "x", walk: { case: 0 } }] }).ok).toBe(false);
    expect(validateLesson({ ...lesson(), edges: null }).ok).toBe(false);
    expect(validateLesson({ tour: [] }).ok).toBe(false);
  });

  it("refuses using a full lesson as a story overlay before consulting the repository", async () => {
    const dir = tmp();
    const source = JSON.stringify(lesson());
    write(dir, "lesson.json", source);
    const file = join(dir, "lesson.json");
    const r = await go(dir, ["learn", "lesson", "--file", file, "--out", file]);
    expect(r.code).not.toBe(0);
    expect(r.errs).toContain("dpek learn lesson validate --file");
    expect(readFileSync(file, "utf8")).toBe(source);
  });
});

describe("dpek learn lesson results", () => {
  it("keeps the predictions as a check and puts what was missed into the review queue", async () => {
    const dir = world();
    const file = join(tmp(), "results.json");
    const results = { kind: "lesson-results", version: 1, lesson: "pr-3", results: [
      { kind: "walk", walk: "One file through the rule", case: "README.md", version: "After", predicted: "Documentation", actual: "Documentation", ok: true, at: 1 },
      { kind: "walk", walk: "One file through the rule", case: "constraints.txt", version: "After", predicted: "Documentation", actual: "Not documentation", ok: false, at: 2 },
      { kind: "practice", block: "x", concept: "y", ok: false, at: 3 },
    ] };
    (await import("node:fs")).writeFileSync(file, JSON.stringify(results));
    const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
    Object.assign(ctx.env, { DPEK_LEARN_HOME: tmp("dpek-learn-") });
    expect(await main(["learn", "lesson", "results", "--file", file, "--json"], ctx)).toBe(0);
    expect(JSON.parse(lines.join("\n"))).toMatchObject({ predictions: 2, added: 1, score: "1 van 2 raak" });
    lines.length = 0;
    // due after two days, with the outcome the lesson showed as the expected answer
    ctx.now = () => Date.now() + 3 * 86_400_000;
    expect(await main(["learn", "due", "--json"], ctx)).toBe(0);
    expect(JSON.parse(lines.join("\n"))).toMatchObject([{ question: "One file through the rule: constraints.txt (After)", expected: "Not documentation" }]);
  });

  it("refuses a file that is not a results file, or one without a prediction", async () => {
    const dir = world();
    const file = join(tmp(), "results.json");
    const fs = await import("node:fs");
    fs.writeFileSync(file, JSON.stringify({ kind: "lesson", nodes: [] }));
    expect((await go(dir, ["learn", "lesson", "results", "--file", file])).errs).toContain("not a results file");
    fs.writeFileSync(file, JSON.stringify({ kind: "lesson-results", version: 1, lesson: "x", results: [{ kind: "practice", ok: true }] }));
    expect((await go(dir, ["learn", "lesson", "results", "--file", file])).errs).toContain("no predictions in this file");
    expect((await go(dir, ["learn", "lesson", "results"])).errs).toContain("needs --file");
  });
});
