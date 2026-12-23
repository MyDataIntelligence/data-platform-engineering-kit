import { LONG_OUTPUT, saveOutput } from "../lib/dpekDir.js";
import { parse } from "../lib/args.js";
import type { Ctx } from "../lib/context.js";
import { DpekError } from "../lib/errors.js";
import { changeFacts, formatChange, formatRepo, repoFacts, type ChangeFacts } from "../lib/learn.js";
import { validateExplanation } from "../lib/learnSchema.js";
import { pushBoard, pushToIDiagram, storyFor } from "../lib/idiagram.js";
import { diagramFor, glossary, itemFacts, onboarding, teamFlow, week } from "../lib/learnMore.js";
import { profile, setAfterPr, setLevel } from "../lib/learnProfile.js";
import { learnConcepts, learnForget, learnHome, learnList, learnMark, learnQuiz, learnSave, readJsonFile, learnScore, learnShow } from "../lib/learnStore.js";

const NL = String.fromCharCode(10);
const o_kind = (k: string | undefined) => k;

export const LEARN_USAGE = [
  "dpek learn change [--pr N|url] [--branch B] [--range base..head] [--json [--full]]   facts of a change: files, changed names, who uses them, tests, dbt lineage; long: the hunks in the file named by fullFacts, --full prints them",
  "dpek learn repo [--json]                                                    facts of the repository: folders, languages, entry points, tests, pipelines, dbt graph",
  "dpek learn visual [--scope solution|item|repo|chain] [--file path] [--repo name ...] [--stdin] [--json]   local diagram and before/after facts, including uncommitted changes. Repeat --repo for a worktree set. --stdin reads {scope,file,repos} as JSON",
  "dpek learn validate --file explanation.json [--facts facts.json] [--json]   check a written explanation against the schema (docs/learn-schema.md)",
  "dpek learn save --file explanation.json [--facts facts.json] [--json]       validate and keep it in your personal store (~/.config/dpek/learn); nothing goes into the repository",
  "dpek learn list [--all] [--json] | show --id ID [--json] | forget --id ID    your saved lessons (this repository, or --all)",
  "dpek learn concepts [--all] [--mark NAME|--unmark NAME] [--json]            the concepts of your lessons and which you marked as learned",
  "dpek learn quiz [--id ID] [--score ID --correct N --of M] [--json]          the questions of a lesson (or of the newest ones); --score keeps a result",
  "dpek learn diagram [--kind architecture|lineage|repo|flow] [--pr|--branch|--range] [--idiagram [--board spec.json [--story story.json]]] [--json]   a Mermaid picture built from facts (callers, dbt lineage, folders, the team flow); --idiagram also pushes it to iDiagram and returns the board and Play story links",
  "dpek learn level [set junior|medior|senior] | after-pr [on|off]            your level (the skill's style) and whether pr create / story finish offer a lesson (off by default; team.yaml learn.afterPr sets the default)",
  "dpek learn flow | glossary | week [--days N] | onboarding [--json]          how the team works, the repository's own terms, what you did this week, a welcome bundle",
  "dpek learn item <file|pipeline.yml|dbt model.sql|Fabric item folder> [--json]    facts of one thing: definitions, imports, stages, lineage, who uses it",
  "dpek learn check [--pr N|url] [--branch B] [--range a..b] [--json]          the check before you approve: the title and files to predict on, the risky pieces and how deep to go (skip, quick, full)",
  "dpek learn check save --file check.json [--json] | check stats [--json]     keep a graded check (what you missed goes into the review queue) | per week: predictions that hit, first answers right",
  "dpek learn lesson [--pr N|url] [--branch B] [--range a..b] [--file <story-overlay.json>] [--out lesson.json] [--json]   a lesson file for iDiagram Learn: the change as blocks on levels, before and now side by side and a guided tour; --file adds a story overlay (tour and walk-throughs), checked against the generated blocks",
  "dpek learn lesson validate --file lesson.json [--json]                      read-only structure and reference check of the saved lesson; no repository facts verified",
  "dpek learn lesson results --file results.json [--json]                       keep the predictions of a lesson (iDiagram Learn, Copy results) as a check; what you missed goes into the review queue",
  "dpek learn due [--json] | answer --id Q --right|--wrong                      the review questions due today (after 2 days, 1 week, 3 weeks) | your answer: right moves it on, wrong starts it over",
  "dpek learn gokje next [--asked] [--json]                                   the gokje: may there be one now, or one from earlier to paste (references/gokje.md of the explain skill)",
  "dpek learn gokje add [--file gokje.json] [--json]                          checks the quoted line, shuffles the options, keeps the key, prints the block to paste",
  "dpek learn gokje answer --id ID a|b|c|k [--json]                           grades the letter, prints the line from disk; comes back after 2 days, 1 week, 3 weeks",
  "dpek learn gokje bad [--id ID] | aan|uit | stijl tekst|klik | stats [--json]   drop a bad one, switch on or off, plain text or the question tool, per week",
  "dpek learn week --practice [--json]                                         the ten minutes of the week: review questions due, one change to explain cold, one thing to do by hand",
  "    The CLI gives facts and keeps your lessons (git and files, under a second); the learn skill writes the lesson.",
].join(NL);

/** dpek learn change|repo|validate|save|list|show|forget|concepts|quiz */
export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const [sub, ...rest0] = argv;
  if (sub === "visual") {
    const { runVisual } = await import("../lib/learnVisual.js");
    return runVisual(rest0, ctx);
  }
  const rest = rest0;
  const parsed = parse(rest, {
    kind: { type: "string" },
    board: { type: "string" },
    story: { type: "string" },
    days: { type: "string" },
    idiagram: { type: "boolean" },
    pr: { type: "string" },
    branch: { type: "string" },
    range: { type: "string" },
    file: { type: "string" },
    out: { type: "string" },
    facts: { type: "string" },
    id: { type: "string" },
    all: { type: "boolean" },
    mark: { type: "string" },
    unmark: { type: "string" },
    score: { type: "string" },
    correct: { type: "string" },
    of: { type: "string" },
    json: { type: "boolean" },
    full: { type: "boolean" },
    practice: { type: "boolean" },
    asked: { type: "boolean" },
    wrong: { type: "boolean" },
    right: { type: "boolean" },
  }, true);
  const pos = parsed.positionals;
  const v = parsed.values;
  const out = (data: unknown, text: string) => ctx.out(v.json ? JSON.stringify(data) : text);
  if (sub === "diagram" && v.board) {
    const read = (f: string) => readJsonFile<any>(f);
    const board = read(v.board);
    const r = await pushBoard(ctx, { board, story: v.story ? read(v.story) : undefined });
    const title = String((board as { title?: string }).title ?? "board");
    return out({ kind: "board", title, mermaid: r.mermaid, empty: false, basedOn: "the board spec you gave", idiagram: r }, [`${title}  (board)`, r.mermaid ? `${"```"}mermaid${NL}${r.mermaid}${NL}${"```"}` : "", r.status === "created" ? `iDiagram: ${r.url}${r.playUrl ? `${NL}Play story: ${r.playUrl}` : ""}${r.storyWarnings.length ? `${NL}story warnings: ${r.storyWarnings.join("; ")}` : ""}` : `iDiagram: ${r.status}: ${r.reason}`].filter(Boolean).join(NL));
  }
  if (sub === "diagram") {
    const d = await diagramFor(ctx, { kind: o_kind(v.kind), range: { pr: v.pr, branch: v.branch, range: v.range } });
    const extra = v.idiagram && !d.empty ? await pushToIDiagram(ctx, { id: `${d.kind}-${Date.now().toString(36)}`, mermaid: d.mermaid, story: storyFor(d.mermaid, d.title) }) : undefined;
    return out({ ...d, ...(extra ? { idiagram: extra } : {}) }, [`${d.title}  (${d.kind}; ${d.basedOn})`, d.empty ? "nothing to draw from the facts: no callers, tests or edges found" : "", "```mermaid", d.mermaid, "```", extra ? (extra.status === "created" ? `iDiagram: ${extra.url}${extra.playUrl ? `${NL}Play story: ${extra.playUrl}` : ""}` : `iDiagram: ${extra.status}: ${extra.reason}`) : ""].filter((x) => x !== "").join(NL));
  }
  if (sub === "level") {
    const set = pos[0] === "set" ? setLevel(ctx, pos[1] ?? "") : undefined;
    const p = set ?? profile(ctx);
    return out(p, `level: ${p.level} (${p.style})${NL}after a PR: ${p.afterPr ? "on" : "off"} (${p.afterPrSource})`);
  }
  if (sub === "after-pr") {
    if (pos[0] !== "on" && pos[0] !== "off") {
      const p = profile(ctx);
      return out(p, `after a PR: ${p.afterPr ? "on" : "off"} (${p.afterPrSource}); dpek learn after-pr on|off changes it`);
    }
    const p = setAfterPr(ctx, pos[0] === "on");
    return out(p, `after a PR: ${p.afterPr ? "on: pr create and story finish end with an offer for a lesson" : "off"}`);
  }
  if (sub === "flow") {
    const f = teamFlow(ctx);
    return out(f, [`how the team works (${f.source})`, ...f.steps.map((s, i) => `${i + 1}. ${s.name}: ${s.detail}`), "```mermaid", f.mermaid, "```"].join(NL));
  }
  if (sub === "glossary") {
    const g = glossary(ctx);
    return out(g, g.terms.length ? g.terms.map((t) => `${t.term}: ${t.meaning} (${t.where})`).join(NL) : "no terms found in the repository files");
  }
  if (sub === "check") {
    const lc = await import("../lib/learnCheck.js");
    const now = (ctx.now ?? Date.now)();
    if (pos[0] === "save") {
      if (!v.file) throw new DpekError("dpek learn check save needs --file <check.json> (kind check, title, prediction, predictionHit, questions)");
      const r = lc.saveCheck(ctx.env, readJsonFile<import("../lib/learnCheck.js").CheckResult>(v.file), now);
      return out(r, `check ${r.id} kept: ${r.score}${r.added ? `; ${r.added} vraag/vragen in je herhaalrij (over 2 dagen: dpek learn due)` : ""}`);
    }
    if (pos[0] === "stats") {
      const rows = lc.checkStats(lc.readChecks(ctx.env));
      const gk = (await import("../lib/learnGokje.js")).gokjeStats(ctx.env)[0];
      const gkLine = gk ? `${NL}gokjes week ${gk.week}: ${gk.shown} getoond, ${gk.answered} beantwoord${gk.comebacks ? `; terug: ${gk.comebackHits} van ${gk.comebacks} raak (blind = 1 op 3)` : ""}` : "";
      if (v.json) return ctx.out(JSON.stringify(rows));
      return ctx.out((rows.length ? ["week        checks  overgeslagen  voorspelling raak  eerste antwoord goed", ...rows.map((r) => `${r.week}  ${String(r.checks).padStart(6)}  ${String(r.skipped).padStart(12)}  ${(r.predictionHit === null ? "–" : `${r.predictionHit}%`).padStart(17)}  ${(r.firstRight === null ? "–" : `${r.firstRight}%`).padStart(20)}`)].join(NL) : "nog geen checks (de check: /check, of Check in het dpek-paneel)") + gkLine);
    }
    const { notebookLineage, lineageMermaid } = await import("../lib/learnMore.js");
    const { repoRoot } = await import("../lib/git.js");
    const { existsSync, readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const root = repoRoot(ctx.cwd);
    // a changed Fabric notebook: what it reads and writes now, from its code in this checkout
    const lineageOf = (path: string) => {
      const m = /([^/]+)\.Notebook\/notebook-content\.(py|sql|scala|r)$/i.exec(path);
      if (!m || !existsSync(join(root, path))) return undefined;
      const l = notebookLineage(readFileSync(join(root, path), "utf8"));
      return { notebook: m[1], ...l, mermaid: lineageMermaid(m[1], l) };
    };
    const facts = await changeFacts(ctx, { pr: v.pr, branch: v.branch, range: v.range });
    // a Terraform change: the plan is the source, in the fixed order; an identity change gets the fixed questions
    const terraform = (await import("../lib/tfPlan.js")).terraformLesson(facts.files.map((x) => x.path), facts.files.flatMap((x) => x.hunks.flatMap((h) => h.added)).join("\n"), facts.source.pr);
    const f = { ...lc.checkFacts(facts, lineageOf), ...(terraform ? { terraform } : {}) };
    return out(f, [`check: ${f.title} (${f.depth === "skip" ? "mag overslaan: klein of alleen docs" : f.depth === "full" ? "volle check, tot 10 minuten" : "3 vragen, tot 5 minuten"})`, `voorspel eerst, met alleen deze bestanden: ${f.files.map((x) => x.path).join(", ")}`, ...f.risky.map((r) => `  risico: ${r.path}${r.line ? `:${r.line}` : ""} ${r.why}`), ...f.lineage.map((l) => `  notebook ${l.notebook}: leest ${l.reads.join(", ") || "–"}; schrijft ${l.writes.join(", ") || "–"}`), ...(terraform ? [`  terraform: eerst het plan (${terraform.plan}); volgorde: ${terraform.order.join(" ")}`, ...(terraform.identity ? [`  identiteit: vaste vragen: ${terraform.checkQuestions.join(" ")}`] : [])] : [])].join(NL));
  }
  if (sub === "gokje") {
    const g = await import("../lib/learnGokje.js");
    const now = (ctx.now ?? Date.now)();
    const act = pos[0] ?? "next";
    if (act === "next") {
      const r = g.nextGokje(ctx, now);
      return out(r, !r.allowed ? `geen gokje nu: ${r.reason}.${v.asked ? " Zeg dat in 1 regel." : " Zeg er niets over."}` : r.comeback ? `plak dit als laatste regels, zoals het is (stijl ${r.style}; id ${r.comeback.id}):${NL}${r.comeback.text}` : `gokje mag (stijl ${r.style}): schrijf het naar ${r.draft} (buiten de repository) en zet het neer met dpek learn gokje add`);
    }
    if (act === "add") {
      const file = v.file ?? g.draftFile(ctx.env);
      const { existsSync, rmSync } = await import("node:fs");
      if (!existsSync(file)) throw new DpekError(`dpek learn gokje add: write the gokje to ${file} first (question, picture, right, wrong[2], file, quote, why, angles[3])`);
      const input = readJsonFile<import("../lib/learnGokje.js").GokjeInput>(file);
      const r = g.addGokje(ctx, input, now);
      if (!v.file) rmSync(file, { force: true });
      return out(r, `plak dit als laatste regels, zoals het is (stijl ${r.style}; id ${r.id}):${NL}${r.text}`);
    }
    if (act === "answer") {
      const r = g.answerGokje(ctx, pos[1] ?? "", now, v.id);
      return out(r, r.text);
    }
    if (act === "bad") {
      const id = g.badGokje(ctx, now, v.id);
      return out({ id, dropped: true }, `${id}: weggegooid, komt niet terug`);
    }
    if (act === "aan" || act === "on" || act === "uit" || act === "off") {
      const on = act === "aan" || act === "on";
      const cur = g.readSettings(ctx.env);
      g.writeSettings(ctx.env, { on, style: cur.style, ...(on ? { onSince: new Date(now).toISOString() } : { offBy: "user" as const }) });
      const { homedir } = await import("node:os");
      const home = ctx.env.HOME || ctx.env.USERPROFILE || homedir();
      let done: string[];
      if (on) {
        const { packRoot } = await import("../lib/pack.js");
        const { readFileSync } = await import("node:fs");
        const { join } = await import("node:path");
        done = g.installRule(ctx.env, readFileSync(join(packRoot(), "skills", "explain", "references", "gokje.md"), "utf8"), home);
      } else done = g.removeRule(ctx.env, home);
      return out({ on, changed: done }, [`gokjes ${on ? "aan" : "uit"}`, ...done.map((d) => `  ${d}`)].filter(Boolean).join(NL));
    }
    if (act === "stijl" || act === "style") {
      const style = pos[1] === "klik" || pos[1] === "click" ? "klik" : pos[1] === "tekst" || pos[1] === "text" ? "tekst" : undefined;
      if (!style) throw new DpekError("dpek learn gokje stijl tekst|klik");
      const s = g.writeSettings(ctx.env, { ...g.readSettings(ctx.env), style });
      return out(s, `gokje-stijl: ${style}${style === "klik" ? " (de vraag-tool waar het programma die heeft; de beurt blijft open tot je kiest)" : ""}`);
    }
    if (act === "stats") {
      const rows = g.gokjeStats(ctx.env);
      return out(rows, rows.length ? ["week        getoond  beantwoord  terug: raak (blind = 1 op 3)", ...rows.map((r) => `${r.week}  ${String(r.shown).padStart(7)}  ${String(r.answered).padStart(10)}  ${r.comebacks ? `${r.comebackHits} van ${r.comebacks}` : "–"}`)].join(NL) : "nog geen gokjes");
    }
    throw new DpekError("dpek learn gokje next|add --file F|answer a|b|c|k [--id ID]|bad [--id ID]|aan|uit|stijl tekst|klik|stats");
  }
  if (sub === "due") {
    const { dueNow } = await import("../lib/learnCheck.js");
    const items = dueNow(ctx.env, (ctx.now ?? Date.now)());
    return out(items, items.length ? items.map((q) => `${q.id}  ${q.question}${q.concept ? `  (${q.concept})` : ""}`).join(NL) : "niets te herhalen vandaag");
  }
  if (sub === "answer") {
    const { answerDue } = await import("../lib/learnCheck.js");
    if (!v.id) throw new DpekError("dpek learn answer needs --id <question id> and --right or --wrong");
    if (!v.right === !v.wrong) throw new DpekError("say --right or --wrong");
    const right = !!v.right;
    const r = answerDue(ctx.env, v.id, right, (ctx.now ?? Date.now)());
    return out(r, r.learned ? `${v.id}: geleerd, uit de herhaalrij` : `${v.id}: weer op ${r.next}`);
  }
  if (sub === "week" && v.practice) {
    const { practice } = await import("../lib/learnCheck.js");
    const p = practice(ctx.env, (ctx.now ?? Date.now)());
    return out(p, [
      "Tien minuten deze week:",
      p.due.length ? `1. Herhaal (${p.due.length}): ${p.due.map((q) => `${q.id}: ${q.question}`).join(" | ")}` : "1. Herhaal: niets te herhalen",
      p.cold ? `2. Leg zonder hulp uit wat "${p.cold.title}" (${p.cold.savedAt}) deed en waarom` : "2. Leg zonder hulp een wijziging van een paar weken terug uit",
      `3. ${p.byHand}`,
    ].join(NL));
  }
  if (sub === "week") {
    const w = week(ctx, v.days ? Number(v.days) : 7);
    return out(w, `${w.commits.length} commit(s) in the last ${w.since} by ${w.author || "everyone"}${NL}${w.commits.slice(0, 20).map((c) => `  ${c.sha} ${c.date} ${c.subject}`).join(NL)}${w.files.length ? `${NL}most touched: ${w.files.slice(0, 6).map((f) => `${f.path} (${f.changes})`).join(", ")}` : ""}`);
  }
  if (sub === "onboarding") {
    const b = onboarding(ctx);
    return out(b, `onboarding facts for ${b.repo.name}: ${b.repo.folders.length} folder(s), ${b.glossary.length} term(s), ${b.diagrams.length} picture(s), team flow from ${b.flow.source}; use --json`);
  }
  if (sub === "item") {
    if (!pos[0]) throw new DpekError("dpek learn item needs a path: a file, a pipeline yaml, a dbt model or a Fabric item folder");
    const it = itemFacts(ctx, pos[0]);
    return out(it, `${it.type} ${it.path} (${it.language}, ${it.lines} lines)${NL}${JSON.stringify(it.details)}${it.usedBy.length ? `${NL}used by: ${it.usedBy.slice(0, 5).map((u) => `${u.file}:${u.line}`).join(", ")}` : ""}${it.mermaid ? `${NL}\`\`\`mermaid${NL}${it.mermaid}${NL}\`\`\`` : ""}`);
  }
  if (sub === "lesson") {
    const ll = await import("../lib/learnLesson.js");
    if (pos[0] === "validate") {
      if (pos.length !== 1 || !v.file || Object.keys(v).some((key) => key !== "file" && key !== "json")) throw new DpekError("usage: dpek learn lesson validate --file <lesson.json> [--json]");
      const r = ll.validateLesson(readJsonFile(v.file));
      out(r, r.ok ? "OK: lesson structure and references checked; source facts were not verified" : `INVALID${NL}${r.errors.map((x) => `  ${x}`).join(NL)}`);
      if (!r.ok) throw new DpekError("the lesson structure is not valid; fix the lines above and validate again");
      return;
    }
    if (pos[0] === "results") {
      if (!v.file) throw new DpekError("dpek learn lesson results needs --file <results.json> (iDiagram Learn, Copy results, saved as a file)");
      const r = ll.saveLessonResults(ctx.env, readJsonFile(v.file), (ctx.now ?? Date.now)());
      return out(r, `${r.predictions} voorspelling(en) bewaard als check ${r.id}: ${r.score}${r.added ? `; ${r.added} in je herhaalrij (over 2 dagen: dpek learn due)` : ""}`);
    }
    if (pos.length) throw new DpekError("usage: dpek learn lesson [--file <story-overlay.json>] [--out <lesson.json>]");
    const story = v.file ? readJsonFile<{ kind?: string } | null>(v.file) : undefined;
    if (story?.kind === "lesson") throw new DpekError("--file expects a story overlay. To check a complete lesson, use dpek learn lesson validate --file <lesson.json>");
    const { outputLanguage } = await import("../lib/language.js");
    const { appOf } = await import("../lib/idiagram.js");
    const { writeFileSync } = await import("node:fs");
    const facts = await changeFacts(ctx, { pr: v.pr, branch: v.branch, range: v.range });
    if (!facts.files.length) throw new DpekError("nothing changed in this range: there is no lesson to make");
    let lesson = ll.lessonFrom(facts, outputLanguage(ctx.cwd));
    if (v.file) {
      const r = ll.applyStory(lesson, story);
      if (r.errors.length) throw new DpekError(`the story does not fit the lesson; nothing was written:${NL}${r.errors.map((x) => `  ${x}`).join(NL)}${NL}use the ids in the generated lesson and keep the same range and output path`);
      lesson = r.lesson;
    }
    const text = JSON.stringify(lesson, null, 1);
    let file = v.out ?? "";
    if (file) writeFileSync(file, text, "utf8");
    else file = saveOutput(ctx.cwd, `lesson-${lesson.id}.json`, text);
    if (!file) throw new DpekError("the lesson could not be written; give a place with --out <lesson.json>");
    const summary = { file, id: lesson.id, title: lesson.title, narration: lesson.narration, levels: lesson.levels, blocks: lesson.nodes.map((n) => ({ id: n.id, parent: n.parent, status: n.status, code: !!(n.before || n.after) })), steps: lesson.tour.length, walks: lesson.walks.length, open: `${appOf(ctx.env)}/#learn` };
    return out(summary, [
      `lesson ${lesson.id}: ${lesson.nodes.length} block(s) on ${lesson.levels.length} level(s), a tour of ${lesson.tour.length} step(s), ${lesson.walks.length} walk-through(s)`,
      `  ${file}`,
      `open it: ${summary.open}, then Open… and Open JSON. The file is read in your browser; it is not uploaded. It holds source lines: keep it to yourself.`,
      lesson.narration === "facts" ? "the tour says only what the facts say; if needed, write a story overlay outside the repository (references/tour.md of the explain skill) and run again with --file <temporary-story.json> --out <requested-lesson.json>" : "",
    ].filter(Boolean).join(NL));
  }
  if (sub === "change") {
    const facts = await changeFacts(ctx, { pr: v.pr, branch: v.branch, range: v.range });
    // a Terraform change: explained from the plan (dpek tf plan --pr), in the fixed order
    const terraform = (await import("../lib/tfPlan.js")).terraformLesson(facts.files.map((x) => x.path), facts.files.flatMap((x) => x.hunks.flatMap((h) => h.added)).join("\n"), facts.source.pr);
    const f = terraform ? { ...facts, terraform } : facts;
    // long facts: the diff hunks go to a file (fullFacts), the answer keeps the rest; --full prints everything (learn save needs it)
    const all = JSON.stringify(f);
    if (v.json && !v.full && all.length > LONG_OUTPUT) return ctx.out(JSON.stringify({ ...f, files: f.files.map(({ hunks: _h, ...x }) => x), fullFacts: saveOutput(ctx.cwd, "learn-change.json", all) }));
    if (v.json) return out(f, "");
    const { prLanguage } = await import("../lib/language.js");
    const { loadTeam } = await import("../lib/team.js");
    const { repoRoot } = await import("../lib/git.js");
    const language = prLanguage(loadTeam(repoRoot(ctx.cwd)));
    return out(f, [`PR language: ${language}`, formatChange(facts), ...(terraform ? [`terraform: leg uit vanuit het plan (${terraform.plan}), in deze volgorde: ${terraform.order.join(" ")}`] : [])].join(NL));
  }
  if (sub === "repo") {
    const f = repoFacts(ctx);
    return out(f, formatRepo(f));
  }
  if (sub === "validate") {
    if (!v.file) throw new DpekError("dpek learn validate needs --file <explanation.json>");
    const json = readJsonFile(v.file);
    const facts = v.facts ? readJsonFile<ChangeFacts>(v.facts) : undefined;
    const r = validateExplanation(json, facts);
    ctx.out(v.json ? JSON.stringify(r) : r.ok ? `OK${r.warnings.map((w) => `${NL}  warning: ${w}`).join("")}` : `INVALID${NL}${r.errors.map((x) => `  ${x}`).join(NL)}${r.warnings.map((w) => `${NL}  warning: ${w}`).join("")}`);
    if (!r.ok) throw new DpekError("the explanation is not valid; fix the lines above and validate again");
    return;
  }
  if (sub === "save") {
    if (!v.file) throw new DpekError("dpek learn save needs --file <explanation.json>");
    const l = learnSave(ctx, { file: v.file, facts: v.facts });
    return out(l.meta, `saved lesson ${l.meta.id} in ${learnHome(ctx.env)}${NL}open it in VS Code: DPEK: Learn, or dpek learn show --id ${l.meta.id}`);
  }
  if (sub === "list") {
    const list = learnList(ctx, { all: v.all });
    return out(list, list.length ? list.map((m) => `${m.id}  ${m.savedAt.slice(0, 10)}  ${m.title}`).join(NL) : "no saved lessons yet (the /leer skill saves one with dpek learn save)");
  }
  if (sub === "show") {
    if (!v.id) throw new DpekError("dpek learn show needs --id <lesson id> (see dpek learn list)");
    const l = learnShow(ctx, v.id);
    const e = l.explanation;
    return out(l, [l.meta.title, `before: ${String(e.before)}`, `after: ${String(e.after)}`, `${l.meta.concepts} concept(s), ${l.meta.quiz} quiz question(s); use --json for the whole lesson`].join(NL));
  }
  if (sub === "forget") {
    if (!v.id) throw new DpekError("dpek learn forget needs --id <lesson id>");
    learnForget(ctx, v.id);
    return ctx.out(`forgot ${v.id}`);
  }
  if (sub === "concepts") {
    if (v.mark || v.unmark) {
      learnMark(ctx, (v.mark ?? v.unmark) as string, !!v.mark);
      return ctx.out(v.mark ? `marked "${v.mark}" as learned` : `"${v.unmark}" is open again`);
    }
    const rows = learnConcepts(ctx, { all: v.all });
    return out(rows, rows.length ? rows.map((r) => `${r.learned ? "[x]" : "[ ]"} ${r.name}: ${r.eli5}`).join(NL) : "no concepts yet: they come with your saved lessons");
  }
  if (sub === "quiz") {
    if (v.score) {
      const n = Number(v.correct);
      const of = Number(v.of);
      if (!Number.isInteger(n) || !Number.isInteger(of) || of < 1 || n < 0 || n > of) throw new DpekError("--score <lesson id> needs --correct N --of M (whole numbers, N <= M)");
      learnScore(ctx, v.score, n, of);
      return ctx.out(`kept ${n}/${of} for ${v.score}`);
    }
    const items = learnQuiz(ctx, { id: v.id });
    return out(items, items.length ? items.map((q, i) => `${i + 1}. ${q.item.question}${NL}${q.item.options.map((o, k) => `   ${String.fromCharCode(97 + k)}) ${o}`).join(NL)}`).join(NL) : "no quiz questions yet");
  }
  throw new DpekError(`usage:${NL}${LEARN_USAGE}`);
}
