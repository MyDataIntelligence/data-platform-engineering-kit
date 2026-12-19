import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { answerDue, checkFacts, checkStats, dueNow, practice, readChecks, readQueue, saveCheck, validateCheck, type CheckResult } from "../src/lib/learnCheck.js";
import { lineageMermaid, notebookLineage } from "../src/lib/learnMore.js";
import type { ChangeFacts } from "../src/lib/learn.js";
import { validateExplanation } from "../src/lib/learnSchema.js";
import { ctxFor, fakeFetch, tmp } from "./helpers.js";

const DAY = 86_400_000;
const T0 = Date.parse("2026-12-18T09:00:00Z");

function facts(files: { path: string; added: string[]; additions?: number }[]): ChangeFacts {
  return {
    kind: "change-facts",
    schemaVersion: 1,
    source: { branch: "feature/123-x", base: "main", head: "HEAD", range: "main..HEAD" },
    story: { id: 123 },
    commits: [{ sha: "abc", subject: "Klantsegment per regio" }],
    stats: { files: files.length, additions: files.reduce((n, f) => n + (f.additions ?? f.added.length), 0), deletions: 0 },
    files: files.map((f) => ({ path: f.path, status: "modified", additions: f.additions ?? f.added.length, deletions: 0, language: "python", hunks: [{ oldStart: 1, oldLines: 0, newStart: 10, newLines: f.added.length, header: "", added: f.added, removed: [] }] })),
    symbols: [],
    impact: { callers: [], tests: [], dbt: [] },
    notes: [],
  };
}

const check = (o: Partial<CheckResult> = {}): CheckResult => ({
  kind: "check",
  title: "#123 Klantsegment per regio",
  prediction: "dedup op order_id in silver",
  predictionHit: true,
  questions: [
    { question: "Wat doet dit in één zin?", kind: "open", expected: "dedup op order_id", given: "ontdubbelen", correct: true, verified: true },
    { question: "3 rijen in, order 17 dubbel: hoeveel rijen in silver?", kind: "compute", expected: "2", given: "3", correct: false, verified: true, concept: "Delta merge" },
    { question: "Wie merkt het als dit fout is?", kind: "open", expected: "rapport Omzet", given: "?", correct: false, verified: false },
  ],
  ...o,
});

describe("the check before you approve: predict, look, explain back", () => {
  it("what a notebook reads and writes, from PySpark and %%sql, as a picture", () => {
    const l = notebookLineage(`df = spark.read.table("lh_bronze.orders_raw")
%%sql
SELECT * FROM lh_silver.regio r JOIN lh_silver.klant k ON r.id = k.id
DeltaTable.forName(spark, "lh_silver.orders").alias("t").merge(df.alias("s"), "t.order_id = s.order_id")
df.write.mode("overwrite").saveAsTable("lh_gold.segment")
MERGE INTO lh_gold.totaal USING x ON 1=1`);
    expect(l.writes).toEqual(["lh_gold.segment", "lh_silver.orders", "lh_gold.totaal"]);
    expect(l.reads).toEqual(["lh_bronze.orders_raw", "lh_silver.regio", "lh_silver.klant", "x"]);
    const m = lineageMermaid("nb_klant", l);
    expect(m).toContain('nb_nb_klant[["nb_klant"]]');
    expect(m).toContain('lh_bronze_orders_raw[("lh_bronze.orders_raw")] --> nb_nb_klant');
    expect(m).toContain('nb_nb_klant --> lh_gold_segment[("lh_gold.segment")]');
  });

  it("how deep: docs or a small change may be skipped; merge logic, infrastructure or rights get the full check", () => {
    expect(checkFacts(facts([{ path: "README.md", added: ["x"] }])).depth).toBe("skip");
    expect(checkFacts(facts([{ path: "src/util.py", added: ["a = 1"] }])).depth).toBe("skip");
    expect(checkFacts(facts([{ path: "src/util.py", added: ["a = 1"], additions: 40 }])).depth).toBe("quick");
    const full = checkFacts(facts([{ path: "nb.Notebook/notebook-content.py", added: ['DeltaTable.forName(spark, "t").merge(df, "k")', "whenMatchedUpdateAll()"] }]), (p) => (p.endsWith("notebook-content.py") ? { notebook: "nb", reads: ["a"], writes: ["t"], mermaid: "flowchart LR" } : undefined));
    expect(full).toMatchObject({ depth: "full", title: "#123 Klantsegment per regio", risky: [{ path: "nb.Notebook/notebook-content.py", why: "merge- of dedup-logica", line: 10 }], lineage: [{ notebook: "nb", writes: ["t"] }] });
    expect(full.files).toEqual([{ path: "nb.Notebook/notebook-content.py", status: "modified", size: 2 }]);
  });

  it("a check is graded against facts: an unverified answer is never right and never goes into the queue", () => {
    expect(validateCheck(check())).toEqual([]);
    expect(validateCheck(check({ prediction: "" }))).toContain("prediction is missing (the user's own sentence before looking)");
    expect(validateCheck({ ...check(), questions: [{ ...check().questions[0], verified: false }] }).join()).toContain("cannot be correct");
    expect(validateCheck({ kind: "check", title: "x", skipped: true })).toEqual([]);
  });

  it("what you missed comes back after 2 days, 1 week and 3 weeks; wrong starts over; then it is learned", () => {
    const env = { DPEK_LEARN_HOME: tmp("learn-") };
    const r = saveCheck(env, check(), T0);
    expect(r).toMatchObject({ added: 1, score: "1 van 2 raak" });
    expect(dueNow(env, T0)).toEqual([]);
    const [q] = dueNow(env, T0 + 2 * DAY);
    expect(q).toMatchObject({ question: "3 rijen in, order 17 dubbel: hoeveel rijen in silver?", expected: "2", concept: "Delta merge", step: 0 });
    expect(answerDue(env, q.id, true, T0 + 2 * DAY)).toEqual({ learned: false, next: "2026-12-27" });
    expect(answerDue(env, q.id, false, T0 + 9 * DAY)).toEqual({ learned: false, next: "2026-12-29" });
    answerDue(env, q.id, true, T0 + 11 * DAY);
    answerDue(env, q.id, true, T0 + 18 * DAY);
    expect(answerDue(env, q.id, true, T0 + 39 * DAY)).toEqual({ learned: true });
    expect(readQueue(env)).toEqual([]);
    expect(() => answerDue(env, "nope", true, T0)).toThrow(/dpek learn due/);
  });

  it("whether it works: per week predictions that hit and first answers right; skipped checks counted apart", () => {
    const env = { DPEK_LEARN_HOME: tmp("learn-") };
    saveCheck(env, check(), T0);
    saveCheck(env, check({ title: "kleine fix", skipped: true, prediction: "", questions: [] }), T0 + 1000);
    saveCheck(env, check({ title: "oud", predictionHit: false }), T0 - 20 * DAY);
    expect(checkStats(readChecks(env))).toEqual([
      { week: "2026-12-14", checks: 2, skipped: 1, predictionHit: 100, firstRight: 50 },
      { week: "2026-11-23", checks: 1, skipped: 0, predictionHit: 0, firstRight: 50 },
    ]);
    const p = practice(env, T0 + 2 * DAY);
    expect(p.due).toHaveLength(2);
    expect(p.cold?.title).toBe("oud");
    expect(p.byHand).toContain("Delta merge");
  });

  it("the commands: check save, due, answer, check stats, week --practice", async () => {
    const dir = tmp();
    const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
    ctx.env.DPEK_LEARN_HOME = tmp("learn-");
    ctx.now = () => T0;
    const file = join(dir, "check.json");
    writeFileSync(file, JSON.stringify(check()));
    expect(await main(["learn", "check", "save", "--file", file], ctx)).toBe(0);
    expect(lines.join("\n")).toContain("1 van 2 raak; 1 vraag/vragen in je herhaalrij");
    lines.length = 0;
    ctx.now = () => T0 + 3 * DAY;
    expect(await main(["learn", "due", "--json"], ctx)).toBe(0);
    const [q] = JSON.parse(lines.join("\n"));
    lines.length = 0;
    expect(await main(["learn", "answer", "--id", q.id, "--right"], ctx)).toBe(0);
    expect(lines.join("\n")).toContain("weer op 2026-12-28");
    expect(await main(["learn", "answer", "--id", q.id], ctx)).toBe(1);
    lines.length = 0;
    expect(await main(["learn", "check", "stats"], ctx)).toBe(0);
    expect(lines.join("\n")).toMatch(/2026-12-14\s+1\s+0\s+100%\s+50%/);
    lines.length = 0;
    expect(await main(["learn", "week", "--practice"], ctx)).toBe(0);
    expect(lines.join("\n")).toContain("Tien minuten deze week:");
  });

  it("a lesson may carry a picture with a gap and rows to compute through; both are checked", () => {
    const base = { kind: "change-explanation", oneSentence: "x", before: "a", after: "b", diagram: { before: "flowchart LR\n a-->b", after: "flowchart LR\n a-->c" }, designChoices: [{ choice: "c", alternatives: [{ option: "o", whyNot: "w" }] }], tellAColleague: ["one", "two"], hunkReasons: [{ path: "a.py", line: 1, reason: "r" }] };
    expect(validateExplanation({ ...base, gaps: [{ mermaid: "flowchart LR\n a-->b[??]", question: "q", answer: "dedup" }], compute: [{ columns: ["id"], rows: [[1], [1]], question: "hoeveel?", answer: "1" }] }).errors).toEqual([]);
    expect(validateExplanation({ ...base, gaps: [{ mermaid: "flowchart LR\n a-->b", question: "q", answer: "x" }] }).errors).toEqual(["gaps[0].mermaid must show the gap as ??"]);
    expect(validateExplanation({ ...base, compute: [{ columns: ["id", "n"], rows: [[1]], question: "q", answer: "1" }] }).errors[0]).toContain("one value per column");
  });
});
