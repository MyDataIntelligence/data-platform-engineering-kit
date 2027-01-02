import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { snapshot } from "../src/lib/e2e/freshness.js";
import { criterionKey, parseCriteria } from "../src/lib/e2e/criteria.js";
import { criteriaCount } from "../src/lib/e2e/prSection.js";
import { stateFile } from "../src/lib/e2e/state.js";
import { checkActionSections } from "../src/lib/prActions.js";
import { noisyLines } from "../src/lib/prNoise.js";
import { atCommit, recordedTests } from "../src/lib/prTestRows.js";
import { readDescription } from "../src/lib/refineContext.js";
import {
  criteriaCheck,
  integrationCheck,
  oneSentence,
  pipelineCheck,
  pipelineFromPolicies,
  readTldr,
  summaryOf,
  titleSentence,
  tldrOf,
  tldrOn,
  TLDR_MARK,
  TLDR_OWN_MARK,
  withFreshTldr,
  withoutTldr,
  type TldrFacts,
} from "../src/lib/prTldr.js";
import type { PolicyView } from "../src/lib/policy.js";
import { mdToHtml } from "../src/lib/story.js";
import { parseSections, splitOverflow } from "../src/lib/templates.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, sh, tmp, write } from "./helpers.js";
import { prWorld, type PrWorld } from "./prWorld.js";

// The user: "nobody really reads my PRs". Every pull request dpek writes starts with a TL;DR for the reader: one sentence
// with the result, and below it whether it was tested, as far as dpek has a fact for that. Never a unit test, Ruff or lint;
// never green without a fact. Whether it may merge and what the pipeline says are the author's: the answer of the commands
// says them, the block does not.

const RUN = "https://dev.azure.com/ferron-org/test-project/_build/results?buildId=8841";
const SUMMARY = "The Fabric base URL now lives in one place (config/fabric.py); behaviour is the same. Reviewers need nothing else.";
const SAMENVATTING = "De Fabric base-URL staat nu op één plek (config/fabric.py); gedrag is gelijk. Verder niets voor de reviewer.";

const tests = (rows: string[]) => ["## Tests", "", "| Test | What was checked | Expected | Actual | Evidence |", "|---|---|---|---|---|", ...rows].join("\n");
const ROW_PASS = `| Robot ci #8841 | the orders flow in the feature workspace | 1,204 rows | 1,204 rows | [run](${RUN}) · 3m 12s |`;
const ROW_FAIL = `| Robot ci #8850 | the orders flow in the feature workspace | 1,204 rows | 1,198 rows (fail) | [run](${RUN.replace("8841", "8850")}) |`;
const criteria = (outcomes: string[]) => ["## Acceptance criteria", "", "| Criterion | How tested | Outcome | Link |", "|---|---|---|---|", ...outcomes.map((o, i) => `| Criterion ${i + 1} | Fabric-run | ${o} | — |`)].join("\n");
const description = (parts: string[]) => `${["## Summary", "", SUMMARY, "", ...parts].join("\n")}\n`;

const facts = (o: Partial<TldrFacts> = {}): TldrFacts => ({ on: true, lang: "en", title: "1234: Fabric base URL in one place", ...o });
const head = (d: string) => d.split("\n\n")[0];

describe("the block: one sentence for the reader, and below it only whether it was tested", () => {
  it("everything proven: the result and the checks of testing, on top of the template's first section; no verdict, no pipeline", () => {
    const d = withFreshTldr(description([criteria(["Passed", "Passed", "Passed"]), "", tests([ROW_PASS])]), facts({ pipeline: "green" }));
    expect(head(d)).toBe(
      [TLDR_MARK, "> **TL;DR** The Fabric base URL now lives in one place (config/fabric.py); behaviour is the same.", "> ✅ integration test (run 8841) · ✅ 3 of 3 criteria proven"].join("\n"),
    );
    expect(head(d)).not.toMatch(/merge|pipeline/i);
    // above the first section; the author's text below it is exactly as it was
    expect(d.slice(head(d).length + 2)).toBe(description([criteria(["Passed", "Passed", "Passed"]), "", tests([ROW_PASS])]));
    expect(parseSections(d).sections.map((s) => s.heading)).toEqual(["Summary", "Acceptance criteria", "Tests"]);
  });

  it("something is not there yet: each check of testing with its own mark, and still no verdict and no pipeline", () => {
    const d = withFreshTldr(description([criteria(["Passed", "Passed", "Passed"]), "", "## Tests", "", "Not run yet: the Robot integration test orders (pipeline robot) for this branch."]), facts({ pipeline: "running", integrationExpected: true }));
    expect(head(d)).toBe(
      [TLDR_MARK, "> **TL;DR** The Fabric base URL now lives in one place (config/fabric.py); behaviour is the same.", "> ⏳ integration test not run · ✅ 3 of 3 criteria proven"].join("\n"),
    );
  });

  it("Dutch when the team set the PR language: the same block in Dutch, the label stays TL;DR", () => {
    const body = `## Samenvatting\n\n${SAMENVATTING}\n\n## Acceptatiecriteria\n\n| Criterium | Hoe getest | Uitkomst | Link |\n|---|---|---|---|\n| A | Fabric-run | Geslaagd | — |\n| B | Fabric-run | Geslaagd | — |\n| C | Fabric-run | Geslaagd | — |\n\n${tests([ROW_PASS]).replace("## Tests", "## Testen")}\n`;
    expect(head(withFreshTldr(body, facts({ lang: "nl", pipeline: "green" })))).toBe(
      [TLDR_MARK, "> **TL;DR** De Fabric base-URL staat nu op één plek (config/fabric.py); gedrag is gelijk.", "> ✅ integratietest (run 8841) · ✅ 3 van 3 criteria bewezen"].join("\n"),
    );
    expect(head(withFreshTldr(body.replace(ROW_PASS, "").replace("| C | Fabric-run | Geslaagd |", "| C | Fabric-run | Nog niet uitgevoerd |"), facts({ lang: "nl", pipeline: "running", integrationExpected: true })))).toBe(
      [TLDR_MARK, "> **TL;DR** De Fabric base-URL staat nu op één plek (config/fabric.py); gedrag is gelijk.", "> ⏳ integratietest niet gedraaid · ⏳ 2 van 3 criteria bewezen"].join("\n"),
    );
    expect(pipelineCheck("failed", "nl")).toEqual({ kind: "pipeline", state: "failed", text: "pipeline rood" });
    expect(pipelineCheck("failed", "en")!.text).toBe("pipeline failed");
  });

  it("no check known at all: only the sentence, no verdict; a description without a template gets the block on top as well", () => {
    const plain = "Adds the CSV export for the orders.\n\nAB#12\n\n## Commits\n\n- feat: export (abc1234)\n";
    const d = withFreshTldr(plain, facts());
    expect(d).toBe(`${TLDR_MARK}\n> **TL;DR** Adds the CSV export for the orders.\n\n${plain}`);
    expect(d).not.toMatch(/merge/i);
    // nothing but a title: the sentence is built from it
    expect(withFreshTldr("## Summary\n\n-\n\n## Tests\n\nNot run yet.\n", facts({ title: "[Release minor] 1234: feat(fabric): base URL in one place (#12)" })).split("\n")[1]).toBe("> **TL;DR** Base URL in one place.");
  });

  it("a check that does not exist for this pull request is left out: no integration test of the team, no story, no pipeline", () => {
    const t = tldrOf(description(["## Tests", "", "Not run yet."]), facts({ pipeline: undefined, integrationExpected: false }))!;
    expect(t.checks).toEqual([]);
    expect(t.verdict).toBeUndefined();
    // only a pipeline: the commands know that one check and the verdict that follows it; the block is the sentence alone
    const only = tldrOf(description([]), facts({ pipeline: "green" }))!;
    expect(only.checks).toEqual([{ kind: "pipeline", state: "green", text: "pipeline green" }]);
    expect(only.verdict).toBe("ready");
    expect(only.text.split("\n").slice(1)).toEqual([`> **TL;DR** ${SUMMARY.split(". ")[0]}.`]);
  });
});

describe("each check: green, still running or not run, failed, absent", () => {
  it("the integration test comes from the rows pr tests add wrote: green with its run, failed, not run only when the team has one", () => {
    expect(integrationCheck(description([tests([ROW_PASS])]), false)).toEqual({ kind: "integration", state: "green", text: "integration test (run 8841)" });
    expect(integrationCheck(description([tests([ROW_PASS, ROW_FAIL])]), false)).toEqual({ kind: "integration", state: "failed", text: "integration test failed (run 8850)" });
    expect(integrationCheck(description([tests([ROW_PASS, ROW_PASS.replace("Robot ci", "Robot nightly").replace(/8841/g, "8842")])]), false)!.text).toBe("integration test (runs 8841, 8842)");
    expect(integrationCheck(description([tests([ROW_FAIL.replace("(fail)", "(partial)")])]), false)).toEqual({ kind: "integration", state: "failed", text: "integration test partly passed (run 8850)" });
    // a Fabric job has no run number; the older table (Test | Result | Duration) is read as well
    expect(integrationCheck(description(["## Tests", "", "| Test | Result | Duration |", "|---|---|---|", "| [Fabric Notebook orders](https://app.fabric.microsoft.com/groups/ws-1/list) | pass (ws, job 12ab34cd) | 2m 1s |"]), false)!.text).toBe("integration test");
    expect(integrationCheck(description(["## Testen", "", "| Test | Resultaat | Duur |", "|---|---|---|", `| [ci #8841](${RUN}) | mislukt (11/12 tests) | 3m 12s |`]), false, "nl")).toEqual({ kind: "integration", state: "failed", text: "integratietest mislukt (run 8841)" });
    // nothing recorded: "not run" when the team has an integration test for this branch, else no item
    expect(integrationCheck(description(["## Tests", "", "Not run yet."]), true)).toEqual({ kind: "integration", state: "waiting", text: "integration test not run" });
    expect(integrationCheck(description(["## Tests", "", "Not run yet."]), false)).toBeUndefined();
    expect(integrationCheck(description([]), false)).toBeUndefined();
    // words of the author's own sentence are not an outcome
    expect(recordedTests(description([tests([`| orders | failed rows | 0 | Failed rows: 0 | [run](${RUN}) |`])]))[0].result).toBe("pass");
  });

  it("never a unit test, Ruff, lint or a local run: such a row is no integration test, and no word of it reaches the block", () => {
    const unit = [
      `| pytest | pytest of the export module | all pass | 12/12 | [run](${RUN}) |`,
      `| ruff | ruff and mypy clean | clean | clean | [run](${RUN}) |`,
      "| pytest | tests for src/export.py | all tests pass | 12 passed | local, `pytest tests/test_export.py`, 16-12 14:21, commit abc1234, 2s |",
    ];
    const d = description([tests(unit)]);
    expect(recordedTests(d).filter((r) => !r.unit)).toEqual([]);
    expect(integrationCheck(d, false)).toBeUndefined();
    const all = withFreshTldr(description([criteria(["Passed"]), "", tests([...unit, ROW_PASS])]), facts({ pipeline: "green" }));
    expect(head(all)).toContain("✅ integration test (run 8841) · ✅ 1 of 1 criterion proven");
    expect(head(all)).not.toMatch(/unit|pytest|ruff|lint|mypy|format|type.?check/i);
    // every wording of the block, in both languages, passes the noise check of PR text
    for (const lang of ["en", "nl"])
      for (const pipeline of ["green", "running", "notRun", "failed"] as const)
        for (const rows of [[ROW_PASS], [ROW_FAIL], []]) expect(noisyLines(head(withFreshTldr(description([criteria(["Passed", "Failed: 2 rows differ"]), "", tests(rows)]), facts({ lang, pipeline, integrationExpected: true }))))).toEqual([]);
  });

  it("the pipeline is what the build policies of the pull request say; a manual build that never ran is no pipeline that must end", () => {
    const p = (status: string, o: Partial<PolicyView> = {}): PolicyView => ({ evaluationId: "e", name: "Build (ci)", kind: "build", status, blocking: true, blocks: status !== "approved", ...o });
    expect(pipelineFromPolicies([p("approved")])).toBe("green");
    expect(pipelineFromPolicies([p("approved"), p("running")])).toBe("running");
    expect(pipelineFromPolicies([p("queued")])).toBe("running");
    expect(pipelineFromPolicies([p("queued")], { draft: true })).toBe("notRun");
    expect(pipelineFromPolicies([p("approved"), p("rejected")])).toBe("failed");
    expect(pipelineFromPolicies([p("broken")])).toBe("failed");
    // the target branch moved on: the old green run counts for nothing until it is requeued
    expect(pipelineFromPolicies([p("approved", { expired: true })])).toBe("notRun");
    expect(pipelineFromPolicies([p("approved"), p("queued", { manual: true, blocking: false }), p("notApplicable")])).toBe("green");
    expect(pipelineFromPolicies([p("queued", { manual: true, blocking: false })])).toBeUndefined();
    // a required build that starts only on request and never ran: the pull request cannot be completed, so it is not green
    expect(pipelineFromPolicies([p("queued", { manual: true })])).toBe("notRun");
    expect(pipelineFromPolicies([p("approved"), p("queued", { manual: true })])).toBe("notRun");
    expect(pipelineFromPolicies([p("approved", { manual: true })])).toBe("green");
    expect(pipelineFromPolicies([{ ...p("approved"), kind: "reviewers" }])).toBeUndefined();
    // a run the caller saw end counts with its own result while the policy has not caught up
    expect(pipelineFromPolicies([p("running", { buildId: 8841 })], { runs: [{ id: 8841, ok: true }] })).toBe("green");
    expect(pipelineFromPolicies([p("running", { buildId: 8841 })], { runs: [{ id: 8841, ok: false }] })).toBe("failed");
    expect(pipelineFromPolicies([p("running", { buildId: 8842 })], { runs: [{ id: 8841, ok: true }] })).toBe("running");
    expect(pipelineCheck(undefined)).toBeUndefined();
    expect(pipelineCheck("notRun")).toEqual({ kind: "pipeline", state: "waiting", text: "pipeline not run" });
  });

  it("the criteria are counted from the table in the description: proven, open, failed; no table, no item", () => {
    expect(criteriaCount(description([criteria(["Passed", "Not run yet", "Failed: 2 rows differ"])]))).toEqual({ proven: 1, total: 3, failed: 1 });
    expect(criteriaCheck(description([criteria(["Passed", "Passed"])]))).toEqual({ kind: "criteria", state: "green", text: "2 of 2 criteria proven" });
    expect(criteriaCheck(description([criteria(["Passed", "Not run yet"])]))).toEqual({ kind: "criteria", state: "waiting", text: "1 of 2 criteria proven" });
    expect(criteriaCheck(description([criteria(["Passed", "Failed: 2 rows differ"])]))!.state).toBe("failed");
    expect(criteriaCheck(description([]))).toBeUndefined();
    // a criteria section the team wrote by hand is not dpek's table
    expect(criteriaCheck(description(["## Acceptance criteria", "", "- the export has a header"]))).toBeUndefined();
  });
});

describe("the verdict, for the answer of the commands and never in the block, is 'ready' only when every check is green", () => {
  const all = [criteria(["Passed", "Passed"]), "", tests([ROW_PASS])];

  it("one check that is not green: not ready", () => {
    expect(tldrOf(description(all), facts({ pipeline: "green" }))!.verdict).toBe("ready");
    expect(tldrOf(description(all), facts({ pipeline: "running" }))!.verdict).toBe("notReady");
    expect(tldrOf(description(all), facts({ pipeline: "notRun" }))!.verdict).toBe("notReady");
    expect(tldrOf(description(all), facts({ pipeline: "failed" }))!.verdict).toBe("notReady");
    expect(tldrOf(description([criteria(["Passed", "Not run yet"]), "", tests([ROW_PASS])]), facts({ pipeline: "green" }))!.verdict).toBe("notReady");
    expect(tldrOf(description([criteria(["Passed", "Passed"]), "", tests([ROW_FAIL])]), facts({ pipeline: "green" }))!.verdict).toBe("notReady");
  });

  it("a pipeline that could not be read is never green: no 'ready', and what a block of an older dpek said of it counts for the answer only", () => {
    const fresh = tldrOf(description(all), facts({ pipeline: "unknown" }))!;
    expect(fresh.checks.map((c) => c.kind)).toEqual(["integration", "criteria"]);
    expect(fresh.verdict).toBeUndefined();
    expect(fresh.text).not.toMatch(/merge|pipeline/i);
    // a block of an older dpek named the pipeline: its 'running' is no worse than before, so the verdict keeps it
    const older = `${TLDR_MARK}\n> **TL;DR** The Fabric base URL now lives in one place (config/fabric.py); behaviour is the same. Not ready to merge yet.\n> ✅ integration test (run 8841) · ⏳ pipeline running · ✅ 2 of 2 criteria proven\n\n${description(all)}`;
    const after = tldrOf(older, facts({ pipeline: "unknown" }))!;
    expect(after.checks.find((c) => c.kind === "pipeline")).toEqual({ kind: "pipeline", state: "waiting", text: "pipeline running" });
    expect(after.verdict).toBe("notReady");
    expect(after.text).not.toMatch(/merge|pipeline/i);
    // a block of this version names no pipeline: there is nothing to keep, and nothing is called ready
    const now = tldrOf(withFreshTldr(description(all), facts({ pipeline: "running" })), facts({ pipeline: "unknown" }))!;
    expect(now.checks.map((c) => c.kind)).toEqual(["integration", "criteria"]);
    expect(now.verdict).toBeUndefined();
  });
});

describe("the block is dpek's: found and replaced exactly, nothing else touched", () => {
  const body = description([criteria(["Passed", "Not run yet"]), "", "## Tests", "", "Not run yet."]);

  it("rewriting is idempotent: twice gives one block; a new state of the tests replaces the old block in place, the pipeline changes nothing", () => {
    const once = withFreshTldr(body, facts({ pipeline: "running" }));
    expect(withFreshTldr(once, facts({ pipeline: "running" }))).toBe(once);
    expect(head(once)).toContain("⏳ 1 of 2 criteria proven");
    // the pipeline is no part of the block: another state of it writes the same text
    expect(withFreshTldr(once, facts({ pipeline: "green" }))).toBe(once);
    expect(withFreshTldr(once, facts({ pipeline: "failed" }))).toBe(once);
    // the second criterion is proven: the line of checks is replaced in place
    const proven = body.replace("| Not run yet |", "| Passed |");
    expect(proven).not.toBe(body);
    const next = withFreshTldr(once.replace(body, proven), facts({ pipeline: "green" }));
    expect(next.split(TLDR_MARK)).toHaveLength(2);
    expect(next.split("**TL;DR**")).toHaveLength(2);
    expect(head(next)).toContain("✅ 2 of 2 criteria proven");
    expect(next.slice(head(next).length + 2)).toBe(proven);
    expect(readTldr(next).rest).toBe(proven);
  });

  it("the author's text is never touched: quotes, comments, the count line and a block that stays last keep their place", () => {
    const own = `**1/2 acceptance criteria proven**\n\n## Summary\n\n> a quote the author wrote\n\n${SUMMARY}\n\n<!-- a hint of the team template -->\n\n## Notes\n\n> **TL;DR** of the author, inside a section\n\n## Release metadata\n\n<!-- dpek: this block stays last -->\n- Change type: Fixed\n`;
    const d = withFreshTldr(own, facts({ pipeline: "green" }));
    expect(d.startsWith(`${TLDR_MARK}\n> **TL;DR** The Fabric base URL now lives in one place (config/fabric.py); behaviour is the same.\n\n**1/2 acceptance criteria proven**\n\n## Summary\n`)).toBe(true);
    expect(withoutTldr(d)).toBe(own);
    expect(withoutTldr(withFreshTldr(d, facts({ pipeline: "failed" })))).toBe(own);
    // the block counts for the 4000 characters like any text above the sections, and stays on top when a section is cut
    const long = withFreshTldr(`## Summary\n\n${SUMMARY}\n\n## Changes\n\n${Array.from({ length: 90 }, (_, i) => `Paragraph ${i + 1}: the export of the orders now runs per day.`).join("\n\n")}\n`, facts({ pipeline: "green" }));
    const fit = splitOverflow(long, "en");
    expect(fit.description.length).toBeLessThanOrEqual(4000);
    expect(fit.description.startsWith(`${TLDR_MARK}\n> **TL;DR** `)).toBe(true);
    expect(fit.overflow).toBeDefined();
  });

  it("a body file copied from the PR, and a block whose marker someone took out: still one block", () => {
    const once = withFreshTldr(body, facts({ pipeline: "running" }));
    const bare = once.replace(`${TLDR_MARK}\n`, "");
    expect(bare.startsWith("> **TL;DR** ")).toBe(true);
    expect(withoutTldr(bare)).toBe(body);
    expect(withFreshTldr(bare, facts({ pipeline: "running" }))).toBe(once);
  });

  it("a description without the block (an older PR, one made by hand) gets it with the next write", () => {
    const old = "Typed in the web UI, without a template.\n";
    expect(readTldr(old).block).toBeUndefined();
    expect(withFreshTldr(old, facts({ pipeline: "green" }))).toBe(`${TLDR_MARK}\n> **TL;DR** Typed in the web UI, without a template.\n\n${old}`);
  });

  it("the action-section check of a description still sees its sections, with the block on top", () => {
    const d = withFreshTldr("## Summary\n\nx is now y.\n\n## Required user actions\n\nRename `fabric.url` to `fabric.baseUrl` in config/settings.yaml and run the deploy job; check: the job log names the new key.\n", facts({ pipeline: "green" }));
    expect(() => checkActionSections({ description: d, emptyText: "-", verb: "created" })).not.toThrow();
  });
});

describe("the sentence: the first of the summary, cut cleanly, else the title; the author's own stays", () => {
  it("one sentence, with a full stop; names and inline code as written; an abbreviation does not end it", () => {
    expect(oneSentence("De export schrijft o.a. de kopregel weg. En meer.")).toBe("De export schrijft o.a. de kopregel weg.");
    expect(oneSentence("Reads `fabric_api.base_url` from config/fabric.py now; nothing else changes")).toBe("Reads `fabric_api.base_url` from config/fabric.py now; nothing else changes.");
    const long = oneSentence(`The export ${"of the orders of every day of the week ".repeat(8)}is written to \`gold.orders_per_day\` instead of the weekly table`);
    expect(long.length).toBeLessThanOrEqual(200);
    expect(long.endsWith("…")).toBe(true);
    expect(long).not.toMatch(/\s…$/);
    expect((long.match(/`/g) ?? []).length % 2).toBe(0);
  });

  it("the summary is the first section an author writes (or the text above the sections); never Changes, Tests or a block of fields", () => {
    expect(summaryOf(`## Summary\n\n<!-- hint -->\n${SUMMARY}\n`)).toBe(SUMMARY);
    expect(summaryOf("## Samenvatting\n\n- De export gaat per dag.\n- De weektabel blijft.\n")).toBe("De export gaat per dag.");
    expect(summaryOf("## Summary\n\nn.v.t.\n\n## Changes\n\n- Adds x\n")).toBeUndefined();
    expect(summaryOf("## Changes\n\n<!-- dpek: from the commits -->\n- Export per day\n")).toBeUndefined();
    expect(summaryOf("## Release metadata\n\n- Change type: Fixed\n- Release summary: x\n")).toBeUndefined();
    expect(summaryOf("- [ ] Tested on DEV\n- [x] Docs updated\n\nThe export runs per day.\n\nAB#12\n")).toBe("The export runs per day.");
    expect(titleSentence("fix(export): one file per day")).toBe("One file per day.");
    expect(titleSentence("")).toBeUndefined();
  });

  it("an own sentence (--tldr, pr tldr --text) stays through later writes; an empty one gives the summary's back", () => {
    const body = description([]);
    const own = withFreshTldr(body, facts({ sentence: "One place for the Fabric base URL, nothing changes for users", pipeline: "running" }));
    expect(head(own)).toBe(`${TLDR_OWN_MARK}\n> **TL;DR** One place for the Fabric base URL, nothing changes for users.`);
    const later = withFreshTldr(own.replace(SUMMARY, "A summary that was rewritten later."), facts({ pipeline: "green" }));
    expect(head(later)).toBe(`${TLDR_OWN_MARK}\n> **TL;DR** One place for the Fabric base URL, nothing changes for users.`);
    expect(head(withFreshTldr(later, facts({ sentence: "", pipeline: "green" })))).toBe(`${TLDR_MARK}\n> **TL;DR** A summary that was rewritten later.`);
  });
});

describe("pullRequest.tldr: on by default, off for a team or a PC", () => {
  it("false in team.yaml or in the user's settings.json switches it off", () => {
    expect(tldrOn({}, {})).toBe(true);
    expect(tldrOn(undefined)).toBe(true);
    expect(tldrOn({ pullRequest: { tldr: false } }, {})).toBe(false);
    expect(tldrOn({}, { pullRequest: { tldr: false } })).toBe(false);
    expect(tldrOn({}, { "pullRequest.tldr": false })).toBe(false);
    expect(tldrOn({ pullRequest: { tldr: true } }, { pullRequest: { tldr: true } })).toBe(true);
  });

  it("switched off: no block is written, and an older one goes with the next write", () => {
    const body = description([]);
    expect(withFreshTldr(body, { on: false, lang: "en" })).toBe(body);
    expect(withFreshTldr(withFreshTldr(body, facts({ pipeline: "green" })), { on: false, lang: "en" })).toBe(body);
  });
});

// ---- the commands, against a fake Azure DevOps that remembers what is written ------------------------------------------

const TEMPLATE = "## Summary\n<!-- what and why -->\n\n## Tests\n";
const BUILD_POLICY = { isEnabled: true, isBlocking: true, type: { displayName: "Build" }, settings: { displayName: "ci", scope: [{ repositoryId: "repo-guid", refName: "refs/heads/main", matchKind: "Exact" }] } };
const evaluation = (status: string, o: { buildId?: number; expired?: boolean } = {}) => ({ evaluationId: "e-1", status, configuration: { isEnabled: true, isBlocking: true, type: { displayName: "Build" }, settings: { displayName: "ci" } }, context: { buildId: o.buildId ?? 900, isExpired: !!o.expired } });

interface Checks {
  /** the build policies on the target branch (policy/configurations) */
  policies: object[];
  /** the policy evaluations of the pull request, as they stand now */
  evaluations: object[];
  /** finished runs by id (build/builds/<id>) */
  builds: Record<number, object>;
  /** Source ref independent of the PR's last merge. Null simulates a denied read. */
  sourceHead?: string | null;
}

/** The world of prWorld plus what a pipeline needs: build policies, their evaluations and runs. */
function world(o: { team?: string; template?: string | null; branch?: string; language?: string } = {}) {
  const { dir } = makeRepo();
  if (o.template !== null) write(dir, ".azuredevops/pull_request_template.md", o.template ?? TEMPLATE);
  write(dir, ".agents/skills/_shared/references/team.yaml", `language: ${o.language ?? "en"}\nrepositories:\n  - name: test-repo\n    defaultTarget: main\n${o.team ?? ""}`);
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-m", "chore: templates"]);
  sh(dir, ["push", "origin", "main"]);
  sh(dir, ["checkout", "-b", o.branch ?? "feature/1234-fabric-url"]);
  write(dir, "config/fabric.py", "BASE_URL = 'https://api.fabric.microsoft.com/v1'\n");
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-m", "refactor: one place for the Fabric base URL"]);
  const w: PrWorld = prWorld();
  w.workItems.set(1234, { id: 1234, rev: 1, fields: { "System.Title": "Fabric base URL in one place", "System.WorkItemType": "User Story", "System.State": "Active", "Microsoft.VSTS.Common.AcceptanceCriteria": mdToHtml("1. Every caller reads the base URL from config/fabric.py\n\n2. The notebooks run as before") }, relations: [] });
  const checks: Checks = { policies: [], evaluations: [], builds: {} };
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  const fn = (async (input: any, init: any = {}) => {
    const p = decodeURIComponent(new URL(String(input)).pathname);
    const build = /_apis\/build\/builds\/(\d+)$/.exec(p);
    if (checks.sourceHead !== undefined && /\/git\/repositories\/test-repo\/refs$/.test(p)) {
      w.calls.push({ method: "GET", url: String(input), body: undefined, headers: {} });
      if (checks.sourceHead === null) return Response.json({}, { status: 403 });
      const name = "refs/heads/feature/1234-fabric-url";
      return json({ value: [{ name: name + "-archive", objectId: SOURCE_SHA }, { name, objectId: checks.sourceHead }] });
    }
    // a requeue: the build is queued again
    if (/_apis\/policy\/evaluations\/./.test(p) && init.method === "PATCH") return ((checks.evaluations = [evaluation("queued")]), json({}));
    if (/_apis\/policy\/configurations/.test(p)) return (w.calls.push({ method: "GET", url: String(input), body: undefined, headers: {} }), json({ value: checks.policies }));
    if (/_apis\/policy\/evaluations/.test(p)) return (w.calls.push({ method: "GET", url: String(input), body: undefined, headers: {} }), json({ value: checks.evaluations }));
    if (build && checks.builds[Number(build[1])]) return json(checks.builds[Number(build[1])]);
    if (/_apis\/build\/builds$/.test(p)) return (w.calls.push({ method: "GET", url: String(input), body: undefined, headers: {} }), json({ value: [] }));
    if (/_apis\/test\/runs$/.test(p)) return json({ value: [] });
    return w.fn(input, init);
  }) as unknown as typeof fetch;
  const run = async (args: string[], settings?: object) => {
    const { ctx, lines, errs } = ctxFor(dir, fn);
    if (settings) writeFileSync(join(ctx.env.DPEK_CONFIG_HOME!, "settings.json"), JSON.stringify(settings));
    // a clock that only moves when a command sleeps: dpek wait takes no real time
    let at = Date.parse("2026-12-18T10:00:00Z");
    ctx.now = () => at;
    ctx.sleep = async (ms) => void (at += ms);
    const code = await main(args, ctx);
    return { code, out: lines.join("\n"), err: errs.join("\n"), ctx };
  };
  /** the criteria of story 1234 recorded as proven on this PC, as `dpek criteria record` keeps them */
  const prove = (texts: string[]) => {
    const { ctx } = ctxFor(dir, fn);
    const file = stateFile(ctx, 1234, "criteria");
    const current = snapshot(ctx, 1234);
    expect(current).toBeDefined();
    const criteria = parseCriteria(texts.map((t, i) => (i + 1) + ". " + t).join("\n"));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ schema: 1, id: 1234, records: Object.fromEntries(criteria.map(c => [
      criterionKey(c.text),
      { n: c.n, text: c.text, snapshot: current, definition: JSON.stringify([c.how, c.proof]), result: "pass", evidence: RUN, at: "2026-12-18T10:00:00.000Z" },
    ])) }));
  };
  const pr = () => w.prs.get([...w.prs.keys()][0]);
  const id = () => [...w.prs.keys()][0];
  return { dir, w, fn, checks, run, prove, pr, id };
}

const file = (text: string): string => {
  const p = join(tmp(), "f.md");
  writeFileSync(p, text, "utf8");
  return p;
};
const C1 = "Every caller reads the base URL from config/fabric.py";
const C2 = "The notebooks run as before";
const SOURCE_SHA = "1111111111aaaaaaaaaabbbbbbbbbbcccccccccc";
const finished = (o: object = {}) => ({
  id: 8841, buildNumber: "8841", status: "completed", result: "succeeded",
  sourceBranch: "refs/heads/feature/1234-fabric-url", repository: { id: "repo-guid", name: "test-repo" }, sourceVersion: SOURCE_SHA,
  startTime: "2026-12-18T10:00:00Z", finishTime: "2026-12-18T10:03:12Z", definition: { name: "robot" }, _links: { web: { href: RUN } }, ...o,
});
const ADD = ["pr", "tests", "add", "--from-robot", "8841", "--checked", "the orders flow in the feature workspace", "--expected", "1,204 rows", "--actual", "1,204 rows"];

describe("dpek pr create writes the block on top", () => {
  it("a new pull request to a branch with a build policy: the pipeline has yet to end; the answer says not ready, the block does not", async () => {
    const t = world();
    t.checks.policies = [BUILD_POLICY];
    const r = await t.run(["pr", "create", "--summary-text", SUMMARY]);
    expect(r.code, r.err).toBe(0);
    expect(head(t.pr().description)).toBe(
      [TLDR_MARK, "> **TL;DR** The Fabric base URL now lives in one place (config/fabric.py); behaviour is the same.", "> ⏳ 0 of 2 criteria proven"].join("\n"),
    );
    // above the count line of the criteria and the first section of the team template
    expect(t.pr().description.split("\n\n").slice(1, 3)).toEqual(["**0/2 acceptance criteria proven**", "## Summary"]);
    expect(head(t.pr().description)).not.toMatch(/merge|pipeline/i);
    expect(r.out).toContain("tldr: not ready to merge yet (pipeline running, 0 of 2 criteria proven); for you, not in the block on top: that names the tests and criteria only (fresh with every dpek pr update, by hand: dpek pr tldr)");
    // a draft: its build validation waits until it is published; the answer says so, the block stays the same
    const d = world();
    d.checks.policies = [BUILD_POLICY];
    const draft = await d.run(["pr", "create", "--summary-text", SUMMARY, "--draft"]);
    expect(draft.code).toBe(0);
    expect(draft.out).toContain("tldr: not ready to merge yet (pipeline not run, 0 of 2 criteria proven)");
    expect(head(d.pr().description)).toBe(head(t.pr().description));
  });

  it("Dutch when the team set pullRequest.language, with its own sentence when the author gives one", async () => {
    const t = world({ language: "nl", team: "pullRequest:\n  language: nl\n", template: "## Samenvatting\n\n## Testen\n" });
    t.checks.policies = [BUILD_POLICY];
    t.prove([C1, C2]);
    expect((await t.run(["pr", "create", "--summary-text", SAMENVATTING])).code).toBe(0);
    expect(t.pr().description.split("\n\n").slice(0, 3)).toEqual([
      [TLDR_MARK, "> **TL;DR** De Fabric base-URL staat nu op één plek (config/fabric.py); gedrag is gelijk.", "> ✅ 2 van 2 criteria bewezen"].join("\n"),
      "**2/2 acceptatiecriteria bewezen**",
      "## Samenvatting",
    ]);
    const own = world({ team: "pullRequest:\n  language: nl\n" });
    expect((await own.run(["pr", "create", "--summary-text", SAMENVATTING, "--tldr", "Eén plek voor de Fabric base-URL"])).code).toBe(0);
    expect(head(own.pr().description).split("\n").slice(0, 2)).toEqual([TLDR_OWN_MARK, "> **TL;DR** Eén plek voor de Fabric base-URL."]);
    // the author's own sentence is PR text: counts of unit tests and lint are refused there as everywhere
    const noisy = world();
    expect((await noisy.run(["pr", "create", "--summary-text", SUMMARY, "--tldr", "All 212 unit tests passed and ruff is clean"])).code).not.toBe(0);
    expect(noisy.w.prs.size).toBe(0);
  });

  it("without a template and without a story: the block on top of the plain description, no check and no verdict", async () => {
    const t = world({ template: null, branch: "feature/fabric-url" });
    const r = await t.run(["pr", "create", "--summary-text", SUMMARY]);
    expect(r.code, r.err).toBe(0);
    expect(t.pr().description.startsWith(`${TLDR_MARK}\n> **TL;DR** The Fabric base URL now lives in one place (config/fabric.py); behaviour is the same.\n\n${SUMMARY}\n`)).toBe(true);
    // no check to follow: the answer says nothing about it
    expect(r.out).not.toContain("tldr:");
    // no summary at all: the sentence is the title
    const bare = world({ template: null, branch: "feature/fabric-url" });
    expect((await bare.run(["pr", "create", "--title", "One place for the Fabric base URL"])).code).toBe(0);
    expect(bare.pr().description.split("\n").slice(0, 2)).toEqual([TLDR_MARK, "> **TL;DR** One place for the Fabric base URL."]);
  });

  it("a team with a Robot pipeline: 'integration test not run' until a run is recorded", async () => {
    const t = world({ team: "robot:\n  pipeline: robot\n" });
    expect((await t.run(["pr", "create", "--summary-text", SUMMARY])).code).toBe(0);
    expect(head(t.pr().description)).toContain("> ⏳ integration test not run · ⏳ 0 of 2 criteria proven");
    expect(head(t.pr().description)).not.toMatch(/merge/i);
  });

  it("a team that keeps the criteria table out of the description: no criteria check either", async () => {
    const t = world({ team: "pullRequest:\n  criteriaInDescription: false\n" });
    t.checks.policies = [BUILD_POLICY];
    expect((await t.run(["pr", "create", "--summary-text", SUMMARY])).code).toBe(0);
    // the pipeline is its only check: the block is the sentence alone
    expect(head(t.pr().description)).toBe([TLDR_MARK, "> **TL;DR** The Fabric base URL now lives in one place (config/fabric.py); behaviour is the same."].join("\n"));
    expect(t.pr().description).not.toMatch(/Acceptance criteria|proven/);
  });

  it("pullRequest.tldr: false in team.yaml or in settings.json: no block, and nothing is asked for it", async () => {
    for (const c of [{ team: "pullRequest:\n  tldr: false\n" }, { settings: { pullRequest: { tldr: false } } }]) {
      const t = world({ team: c.team });
      t.checks.policies = [BUILD_POLICY];
      const r = await t.run(["pr", "create", "--summary-text", SUMMARY], c.settings);
      expect(r.code, r.err).toBe(0);
      expect(t.pr().description).not.toMatch(/TL;DR|dpek:tldr/);
      expect(t.pr().description.startsWith("**0/2 acceptance criteria proven**\n\n## Summary\n")).toBe(true);
      expect(r.out).not.toContain("tldr:");
      expect(t.w.calls.filter((x) => /policy\/(configurations|evaluations)/.test(x.url))).toEqual([]);
    }
  });
});

describe("commit --pr reads build state for the author's verdict", () => {
  const args = ["commit", "--pr", "--subject", "centralize the base URL", "--summary-text", SUMMARY];
  const reads = (t: ReturnType<typeof world>) => t.w.calls
    .filter(c => c.method === "GET" && /\/(policy\/(configurations|evaluations)|build\/builds)\?/.test(c.url))
    .map(c => new URL(c.url).pathname.split("_apis/")[1]);

  it("writes the same new PR and story evidence in text and JSON modes", async () => {
    const text = world();
    const json = world();
    for (const t of [text, json]) {
      t.checks.policies = [BUILD_POLICY];
      sh(t.dir, ["config", "user.name", "Test"]);
      sh(t.dir, ["config", "user.email", "test@example.invalid"]);
      write(t.dir, "README.md", "Configure the base URL in one place.\n");
    }
    const created = await text.run(args);
    expect(created.code, created.err).toBe(0);
    expect(created.out).toContain("PR !100 created:");
    expect(created.out).not.toContain("tldr:");
    expect(reads(text)).toEqual([]);
    expect(text.pr().workItemRefs).toEqual([{ id: "1234" }]);
    expect(head(text.pr().description)).toContain("0 of 2 criteria proven");
    const result = await json.run([...args, "--json"]);
    expect(result.code, result.err).toBe(0);
    expect(JSON.parse(result.out).summary).toContain("pipeline running");
    expect(reads(json)).toEqual(["policy/configurations"]);
    expect(text.pr().description).toBe(json.pr().description);
  });

  it.each(["--dry-run", "--all-repos"])("preserves the target policy read for %s", async mode => {
    const t = world({ branch: "feature/fabric-url" });
    const { ctx, errs } = ctxFor(t.dir, t.fn);
    // The parent dispatches a normal command with an allRepos context for each checkout.
    if (mode === "--all-repos") ctx.allRepos = {};
    const code = await main(mode === "--dry-run" ? [...args, mode] : args, ctx);
    expect(code, errs.join("\n")).toBe(0);
    expect(reads(t)).toEqual(["policy/configurations"]);
    if (mode === "--dry-run") expect(t.w.calls.every(c => c.method === "GET")).toBe(true);
    else expect(ctx.allRepos?.prId).toBe(100);
  });

  it.each([false, true])("keeps the existing PR and its own sentence without policy or fallback build reads (failed policy: %s)", async failed => {
    const t = world({ branch: "feature/fabric-url" });
    const made = await t.run(["pr", "create", "--summary-text", SUMMARY, "--tldr", "Keep this sentence."]);
    expect(made.code, made.err).toBe(0);
    t.pr().lastMergeSourceCommit = { commitId: sh(t.dir, ["rev-parse", "HEAD"]) };
    if (failed) t.checks.evaluations = [evaluation("rejected")];
    t.w.calls.length = 0;
    const updated = await t.run(args);
    expect(updated.code, updated.err).toBe(0);
    expect(updated.out).toContain("PR !100 updated:");
    expect(reads(t)).toEqual([]);
    expect(t.w.calls.some(c => c.method === "GET" && /pullrequests\/100\?/i.test(c.url))).toBe(true);
    const description = t.pr().description;
    expect(head(description)).toBe(`${TLDR_OWN_MARK}\n> **TL;DR** Keep this sentence.`);
    const result = await t.run([...args, "--json"]);
    expect(result.code, result.err).toBe(0);
    expect(reads(t)).toEqual(failed ? ["policy/evaluations"] : ["policy/evaluations", "build/builds"]);
    if (failed) expect(JSON.parse(result.out).summary).toContain("pipeline failed");
    expect(t.pr().description).toBe(description);
  });

  it("keeps the full verdict when an approved overflow comment fails after creation", async () => {
    const t = world({ branch: "feature/fabric-url" });
    t.checks.policies = [BUILD_POLICY];
    t.w.fail = c => c.method === "POST" && /\/threads\?/.test(c.url) ? { status: 403, message: "comment refused" } : undefined;
    const long = file(`## Summary\n\n${SUMMARY}\n\n${"All callers use the configured address. ".repeat(120)}`);
    const result = await t.run(["commit", "--pr", "--subject", "centralize the base URL", "--body-file", long, "--yes-comment"]);
    expect(result.code).toBe(1);
    expect(result.err).toContain("PR !100 is created, but");
    expect(result.out).toContain("tldr: not ready to merge yet (pipeline running)");
    expect(reads(t)).toEqual(["policy/configurations"]);
    expect(t.w.calls.findIndex(c => /policy\/configurations/.test(c.url))).toBeLessThan(t.w.calls.findIndex(c => c.method === "POST"));
    expect(t.pr().description).toContain("Full description");
  });

  it("still checks for a blocking policy after creation before requesting auto-complete", async () => {
    const t = world({ branch: "feature/fabric-url", team: "pullRequest:\n  afterCreate:\n    autoComplete: true\n" });
    const result = await t.run(args);
    expect(result.code, result.err).toBe(0);
    expect(reads(t)).toEqual(["policy/configurations"]);
    expect(t.w.calls.findIndex(c => /policy\/configurations/.test(c.url))).toBeGreaterThan(t.w.calls.findIndex(c => c.method === "POST"));
    expect(t.w.calls.some(c => c.method === "PATCH" && /pullrequests\/100\?/i.test(c.url))).toBe(false);
  });
});

describe("the block does not go stale: every place that writes the description makes it fresh; the pipeline alone never writes it", () => {
  /** a pull request made while its pipeline ran, with both criteria proven */
  async function made(team = "robot:\n  pipeline: robot\n") {
    const t = world({ team });
    t.checks.policies = [BUILD_POLICY];
    t.prove([C1, C2]);
    expect((await t.run(["pr", "create", "--summary-text", SUMMARY])).code).toBe(0);
    t.checks.evaluations = [evaluation("running")];
    expect(head(t.pr().description)).toContain(`> ${team ? "⏳ integration test not run · " : ""}✅ 2 of 2 criteria proven`);
    return t;
  }

  const patchesOf = (t: Awaited<ReturnType<typeof made>>) => t.w.calls.filter((c) => c.method === "PATCH" && /pullrequests\/\d+\?/i.test(c.url)).length;

  it("after a recorded integration test run (pr tests add) the block names the run; a pipeline that ends (pr checks) writes nothing", async () => {
    const t = await made();
    t.checks.sourceHead = SOURCE_SHA;
    t.checks.builds[8841] = finished();
    const add = await t.run(ADD);
    expect(add.code, add.err).toBe(0);
    expect(head(t.pr().description)).toBe(
      [TLDR_MARK, "> **TL;DR** The Fabric base URL now lives in one place (config/fabric.py); behaviour is the same.", "> ✅ integration test (run 8841) · ✅ 2 of 2 criteria proven"].join("\n"),
    );
    // the pipeline ends: the block does not name it, so the command that reads the outcome writes nothing and says nothing of the block
    const block = head(t.pr().description);
    const patches = patchesOf(t);
    t.checks.evaluations = [evaluation("approved")];
    const checks = await t.run(["pr", "checks", "--pr", String(t.id())]);
    expect(checks.code, checks.err).toBe(0);
    expect(head(t.pr().description)).toBe(block);
    expect(block).not.toMatch(/merge|pipeline/i);
    expect(checks.out).not.toContain("TL;DR");
    expect(patchesOf(t)).toBe(patches);
    expect(t.pr().description.split(TLDR_MARK)).toHaveLength(2);
    const again = await t.run(["pr", "checks", "--pr", String(t.id()), "--json"]);
    expect(again.out).not.toContain("TL;DR");
    expect(patchesOf(t)).toBe(patches);
  });

  it("a block of an older dpek, with its verdict and its pipeline state: the next look takes both out, once", async () => {
    const t = await made("");
    const rest = readTldr(t.pr().description).rest;
    t.pr().description = `${TLDR_MARK}\n${"> **TL;DR** The Fabric base URL now lives in one place (config/fabric.py); behaviour is the same."} Ready to merge.\n> ✅ pipeline green · ✅ 2 of 2 criteria proven\n\n${rest}`;
    t.checks.evaluations = [evaluation("approved")];
    const checks = await t.run(["pr", "checks", "--pr", String(t.id())]);
    expect(checks.code, checks.err).toBe(0);
    expect(head(t.pr().description)).toBe([TLDR_MARK, "> **TL;DR** The Fabric base URL now lives in one place (config/fabric.py); behaviour is the same.", "> ✅ 2 of 2 criteria proven"].join("\n"));
    expect(readTldr(t.pr().description).rest).toBe(rest);
    // the verdict goes to the author, in the answer
    expect(checks.out).toContain(`PR !${t.id()}: TL;DR on top updated; for you, not in the block: ready to merge`);
    const patches = patchesOf(t);
    expect((await t.run(["pr", "checks", "--pr", String(t.id())])).out).not.toContain("TL;DR");
    expect(patchesOf(t)).toBe(patches);
  });

  it("a red integration test run: the block says so; a red pipeline is not written into it", async () => {
    const t = await made();
    t.checks.builds[8841] = finished({ result: "failed" });
    expect((await t.run([...ADD.slice(0, -1), "1,198 rows"])).code).toBe(0);
    expect(head(t.pr().description)).toContain("> ❌ integration test failed (run 8841)");
    t.checks.evaluations = [evaluation("rejected")];
    expect((await t.run(["pr", "checks", "--pr", String(t.id()), "--json"])).code).toBe(0);
    expect(head(t.pr().description)).toContain("> ❌ integration test failed (run 8841) · ✅ 2 of 2 criteria proven");
    expect(head(t.pr().description)).not.toMatch(/merge|pipeline/i);
  });

  it("a pipeline that turns green, runs again (a requeue) and ends green: the block stays as it is, and the author hears it from the answer", async () => {
    const t = await made("");
    const block = head(t.pr().description);
    const patches = patchesOf(t);
    t.checks.evaluations = [evaluation("approved")];
    const byHand = await t.run(["pr", "tldr"]);
    expect(byHand.out).toContain("TL;DR is up to date");
    expect(byHand.out).toContain("  for you, not in the block: ready to merge");
    // the target branch moved on and the build is requeued
    t.checks.evaluations = [evaluation("approved", { expired: true })];
    const requeued = await t.run(["pr", "requeue", "--pr", String(t.id())]);
    expect(requeued.code, requeued.err).toBe(0);
    // the build ended green and nothing runs any more
    t.checks.evaluations = [evaluation("approved")];
    const waited = await t.run(["wait", "--pr", String(t.id())]);
    expect(waited.code, waited.err).toBe(0);
    expect(waited.out).not.toContain("TL;DR");
    expect(head(t.pr().description)).toBe(block);
    expect(block).not.toMatch(/merge|pipeline/i);
    expect(patchesOf(t)).toBe(patches);
  });

  it("dpek pr tldr: by hand, also for a pull request made without dpek; --text gives the sentence", async () => {
    const t = world();
    t.w.prs.set(7, { pullRequestId: 7, title: "One place for the Fabric base URL", status: "active", description: "Typed in the web UI.\n", sourceRefName: "refs/heads/feature/1234-fabric-url", targetRefName: "refs/heads/main", repository: { id: "repo-guid", name: "test-repo", project: { id: "proj-guid" } } });
    // a command that only looks never writes into a pull request that has no block
    t.checks.evaluations = [evaluation("running")];
    expect((await t.run(["pr", "checks", "--pr", "7"])).code).toBe(0);
    expect(t.w.prs.get(7).description).toBe("Typed in the web UI.\n");
    const first = await t.run(["pr", "tldr", "--pr", "7"]);
    expect(first.code, first.err).toBe(0);
    expect(t.w.prs.get(7).description).toBe(`${TLDR_MARK}\n> **TL;DR** Typed in the web UI.\n\nTyped in the web UI.\n`);
    expect(first.out).toContain("PR !7: TL;DR updated: https://dev.azure.com/ferron-org/test-project/_git/test-repo/pullrequest/7");
    expect(first.out).toContain("  **TL;DR** Typed in the web UI.\n  for you, not in the block: not ready to merge yet (pipeline running)");
    expect((await t.run(["pr", "tldr", "--pr", "7"])).out).toContain("PR !7: TL;DR is up to date");
    t.checks.evaluations = [evaluation("approved")];
    const own = await t.run(["pr", "tldr", "--pr", "7", "--text", "The Fabric base URL lives in config/fabric.py", "--json"]);
    expect(JSON.parse(own.out)).toMatchObject({ pr: 7, changed: true, own: true, verdict: "ready", sentence: "The Fabric base URL lives in config/fabric.py.", checks: [{ kind: "pipeline", state: "green", text: "pipeline green" }] });
    expect(t.w.prs.get(7).description).toBe(`${TLDR_OWN_MARK}\n> **TL;DR** The Fabric base URL lives in config/fabric.py.\n\nTyped in the web UI.\n`);
  });

  it("dpek pr update keeps the block on top, the author's text as written, and follows a new summary", async () => {
    const t = await made("");
    const before = t.pr().description as string;
    const upd = await t.run(["pr", "update", "--pr", String(t.id()), "--section", "Summary", "--replace-text", "Every caller reads the Fabric base URL from config/fabric.py. Nothing changes for users."]);
    expect(upd.code, upd.err).toBe(0);
    const after = t.pr().description as string;
    expect(head(after)).toBe([TLDR_MARK, "> **TL;DR** Every caller reads the Fabric base URL from config/fabric.py.", "> ✅ 2 of 2 criteria proven"].join("\n"));
    expect(after.split(TLDR_MARK)).toHaveLength(2);
    // the sections the update did not name are as they were
    const body = (d: string, h: string) => parseSections(d).sections.find((s) => s.heading === h)?.body;
    for (const h of ["Acceptance criteria", "Tests"]) expect(body(after, h)).toBe(body(before, h));
    // a body file copied from the pull request: its block is not taken for the author's text
    const copied = await t.run(["pr", "update", "--pr", String(t.id()), "--body-file", file(after.replace("Nothing changes for users.", "Users notice nothing."))]);
    expect(copied.code, copied.err).toBe(0);
    expect((t.pr().description as string).split("**TL;DR**")).toHaveLength(2);
    expect(body(t.pr().description, "Summary")).toBe("Every caller reads the Fabric base URL from config/fabric.py. Users notice nothing.");
  });

  it("dpek pr copy: the copied description never carries the verdict or the pipeline of the old pull request (a block of an older dpek)", async () => {
    const t = world();
    const of = (id: number, description: string) => ({ pullRequestId: id, title: "Fabric base URL in one place", status: "active", description, sourceRefName: "refs/heads/feature/1234-fabric-url", targetRefName: "refs/heads/main", repository: { id: "repo-guid", name: "test-repo", project: { id: "proj-guid" } } });
    const ready = `${TLDR_MARK}\n${"> **TL;DR** The Fabric base URL now lives in one place (config/fabric.py); behaviour is the same."} Ready to merge.\n> ✅ integration test (run 8841) · ✅ pipeline green\n\n${description([tests([ROW_PASS])])}`;
    expect(readTldr(ready).block?.checks.map((c) => c.kind)).toEqual(["integration", "pipeline"]);
    t.w.prs.set(41, of(41, ready));
    t.w.prs.set(57, of(57, ""));
    // the new pull request's own build still runs
    t.checks.evaluations = [evaluation("running")];
    expect((await t.run(["pr", "copy", "--from", "41", "--to", "57"])).code).toBe(0);
    expect(head(t.w.prs.get(57).description)).toBe([TLDR_MARK, "> **TL;DR** The Fabric base URL now lives in one place (config/fabric.py); behaviour is the same.", "> \u2705 integration test (run 8841)"].join("\n"));
    expect(withoutTldr(t.w.prs.get(57).description)).toBe(withoutTldr(ready));
  });

  it("a team that switches the block off: the next write takes an older block out", async () => {
    const t = await made("");
    write(t.dir, ".agents/skills/_shared/references/team.yaml", "language: en\nrepositories:\n  - name: test-repo\n    defaultTarget: main\npullRequest:\n  tldr: false\n");
    const upd = await t.run(["pr", "update", "--pr", String(t.id()), "--section", "Tests", "--append-text", "Checked by hand in the feature workspace: 1,204 rows."]);
    expect(upd.code, upd.err).toBe(0);
    expect(t.pr().description).not.toMatch(/TL;DR|dpek:tldr/);
    expect(t.pr().description).toContain(SUMMARY);
    // and no command that only looks writes anything
    expect((await t.run(["pr", "tldr", "--pr", String(t.id())])).err).toContain("the TL;DR block is switched off (pullRequest.tldr: false");
  });
});

describe("where dpek learns the outcome of the pipeline later: the block is left alone; only one of an older dpek loses its verdict and pipeline", () => {
  const HEAD = "2".repeat(40);
  /** the block as this version writes it: nothing of the pipeline */
  const FRESH = `${TLDR_MARK}\n> **TL;DR** ${SUMMARY.split(". ")[0]}.\n\n## Summary\n\n${SUMMARY}\n`;
  /** the block as an older dpek wrote it */
  const STALE = `${TLDR_MARK}\n> **TL;DR** ${SUMMARY.split(". ")[0]}. Not ready to merge yet.\n> ⏳ pipeline running\n\n## Summary\n\n${SUMMARY}\n`;

  /** PR 42 of this repository: one run of its newest commit that ended, and a build policy that may not have caught up yet. */
  function pushed(o: { result: string; policy: string; description?: string }) {
    const { dir } = makeRepo();
    write(dir, ".agents/skills/_shared/references/team.yaml", "language: en\nrepositories:\n  - name: test-repo\n    defaultTarget: main\n");
    const pr = { pullRequestId: 42, title: "Fabric base URL in one place", status: "active", description: o.description ?? STALE, sourceRefName: "refs/heads/f", targetRefName: "refs/heads/main", reviewers: [], lastMergeSourceCommit: { commitId: HEAD }, repository: { id: "r1", name: "test-repo", project: { id: "p1" } } };
    const patched: string[] = [];
    const f = fakeFetch([
      { match: /pullrequests\/42\/threads/i, respond: () => ({ body: { value: [] } }) },
      { method: "PATCH", match: /pullrequests\/42\?/i, respond: (c) => (patched.push(c.body.description), (pr.description = c.body.description), { body: pr }) },
      { match: /pullrequests\/42\?/i, respond: () => ({ body: pr }) },
      { match: /\/pullrequests\?/i, respond: () => ({ body: { value: [{ ...pr, description: pr.description.slice(0, 400) }] } }) },
      { match: /\/refs\?/, respond: () => ({ body: { value: [{ name: "refs/heads/f", objectId: HEAD }] } }) },
      { match: /build\/builds\/\d+\/timeline/, respond: () => ({ body: { records: [] } }) },
      { match: /build\/builds\?.*branchName=refs%2Fpull%2F42%2Fmerge/, respond: () => ({ body: { value: [] } }) },
      { match: /build\/builds\?/, respond: () => ({ body: { value: [{ id: 8, buildNumber: "1.8", status: "completed", result: o.result, sourceBranch: "refs/heads/f", reason: "individualCI", definition: { id: 3, name: "ci" }, sourceVersion: HEAD, repository: { name: "test-repo" } }] } }) },
      { match: /policy\/evaluations/, respond: () => ({ body: { value: [{ evaluationId: "e1", status: o.policy, configuration: { isBlocking: true, type: { displayName: "Build" }, settings: { displayName: "ci" } }, context: { buildId: 8 } }] } }) },
      { match: /git\/repositories\/[^/?]+\?/, respond: () => ({ body: { id: "r1", project: { id: "p1" } } }) },
    ]);
    const c = ctxFor(dir, f.fn);
    let t = 0;
    c.ctx.now = () => t;
    c.ctx.sleep = async (ms) => void (t += ms);
    return { ...c, patched, pr, calls: f.calls, policy: (status: string) => void (o.policy = status) };
  }

  it("the live OpenCode overview only reads a PR, even with an outdated summary, and loads the threads once", async () => {
    const s = pushed({ result: "succeeded", policy: "running" });
    s.ctx.env.DPEK_ADO_CACHE = "0";
    const { appendJournal } = await import("../src/lib/journal.js");
    appendJournal(s.ctx.cwd, "pr", ["create"], true, ["PR !42 created: https://dev.azure.com/org/proj/_git/repo/pullrequest/42"], "", Date.now());
    expect(await main(["sidebar", "--live", "--json"], s.ctx)).toBe(0);
    expect(JSON.parse(s.lines.join("\n"))).toMatchObject({
      pr: { id: 42 }, checks: { draft: false, policies: [{ status: "running", buildId: 8 }] }, threads: [],
    });
    expect(s.patched).toEqual([]);
    expect(s.pr.description).toBe(STALE);
    expect(s.calls.every(c => c.method === "GET")).toBe(true);
    expect(s.calls.filter(c => /\/threads\?/.test(c.url))).toHaveLength(1);
    expect(s.calls.filter(c => /policy\/evaluations/.test(c.url))).toHaveLength(1);
  });

  it("a block of this version: dpek wait, pipeline follow and pr checks write nothing and say nothing of it, whatever the pipeline did", async () => {
    for (const o of [{ result: "succeeded", policy: "running" }, { result: "succeeded", policy: "approved" }, { result: "failed", policy: "rejected" }]) {
      const s = pushed({ ...o, description: FRESH });
      expect(await main(["wait", "--pr", "42"], s.ctx)).toBe(0);
      expect(await main(["wait", "--branch", "f"], s.ctx)).toBe(0);
      // a red run ends pipeline follow with exit 1: its own answer, not the block's
      expect(await main(["pipeline", "follow", "--pr", "42"], s.ctx)).toBe(o.result === "failed" ? 1 : 0);
      expect(await main(["pr", "checks", "--pr", "42"], s.ctx)).toBe(0);
      expect(s.patched).toEqual([]);
      expect(s.pr.description).toBe(FRESH);
      expect(s.lines.join("\n")).not.toContain("TL;DR");
    }
  });

  it.each([
    ["wait", "--pr", "42"],
    ["pipeline", "follow", "--pr", "42"],
  ])("reads the PR detail and policies only once for a current PR description (%s)", async (...argv) => {
    const s = pushed({ result: "succeeded", policy: "approved", description: FRESH });
    s.ctx.env.DPEK_ADO_CACHE = "0";
    expect(await main(argv, s.ctx)).toBe(0);
    expect(s.patched).toEqual([]);
    expect(s.pr.description).toBe(FRESH);
    expect(s.lines.join("\n")).not.toContain("TL;DR");
    expect(s.calls.filter(c => /policy\/evaluations/.test(c.url))).toHaveLength(1);
    expect(s.calls.filter(c => /\/pullrequests\/42\?/i.test(c.url))).toHaveLength(1);
  });

  it.each([
    ["wait", "--pr", "42"],
    ["pipeline", "follow", "--pr", "42"],
  ])("reads the PR again before refreshing a stale block and keeps a concurrent edit (%s)", async (...argv) => {
    const s = pushed({ result: "succeeded", policy: "approved" });
    s.ctx.env.DPEK_ADO_CACHE = "0";
    const send = s.ctx.fetch;
    s.ctx.fetch = async (input, init) => {
      if (String(input).includes("/policy/evaluations") && s.pr.description === STALE)
        s.pr.description += "\n## Review\n\nKeep this addition.\n";
      return send(input, init);
    };
    expect(await main(argv, s.ctx)).toBe(0);
    expect(s.patched).toEqual([FRESH + "\n## Review\n\nKeep this addition.\n"]);
    expect(s.calls.filter(c => /\/pullrequests\/42\?/i.test(c.url)).map(c => c.method)).toEqual(["GET", "GET", "PATCH"]);
  });

  it("dpek wait --pr and a block of an older dpek: its verdict and pipeline go with one write, and the answer gives the author the verdict", async () => {
    const s = pushed({ result: "succeeded", policy: "running" });
    expect(await main(["wait", "--pr", "42"], s.ctx)).toBe(0);
    expect(s.patched).toHaveLength(1);
    expect(s.patched[0]).toBe(FRESH);
    expect(s.lines.join("\n")).toContain("PR !42: TL;DR on top updated; for you, not in the block: ready to merge");
    // the same wait again, the policy has caught up: nothing is written or said
    s.policy("approved");
    s.lines.length = 0;
    expect(await main(["wait", "--pr", "42"], s.ctx)).toBe(0);
    expect(s.patched).toHaveLength(1);
    expect(s.lines.join("\n")).not.toContain("TL;DR");
  });

  it("dpek wait --branch (what the push hook runs) and a red run: an older block that said green loses that, once", async () => {
    const s = pushed({ result: "failed", policy: "rejected", description: STALE.replace("Not ready to merge yet.", "Ready to merge.").replace("⏳ pipeline running", "✅ pipeline green") });
    expect(await main(["wait", "--branch", "f"], s.ctx)).toBe(0);
    expect(s.pr.description).toBe(FRESH);
    expect(s.patched).toHaveLength(1);
  });

  it("dpek pipeline follow --pr: the same for an older block when its runs end", async () => {
    const s = pushed({ result: "succeeded", policy: "running" });
    expect(await main(["pipeline", "follow", "--pr", "42"], s.ctx)).toBe(0);
    expect(s.pr.description).toBe(FRESH);
    expect(s.patched).toHaveLength(1);
  });

  it("a pull request without the block: a command that only looks writes nothing and asks nothing more for it", async () => {
    const s = pushed({ result: "succeeded", policy: "approved", description: "## Summary\n\nTyped by hand.\n" });
    s.ctx.env.DPEK_ADO_CACHE = "0";
    expect(await main(["wait", "--pr", "42"], s.ctx)).toBe(0);
    expect(await main(["pipeline", "follow", "--pr", "42"], s.ctx)).toBe(0);
    expect(await main(["pr", "checks", "--pr", "42"], s.ctx)).toBe(0);
    expect(s.patched).toEqual([]);
    expect(s.calls.filter(c => /\/pullrequests\/42\?/i.test(c.url))).toHaveLength(3);
    expect(s.lines.join("\n")).not.toContain("TL;DR");
  });

  it("dpek watch --mine: a block of this version costs no read and no write, whatever the pipeline does; one of an older dpek is made fresh once", async () => {
    const { runMine } = await import("../src/lib/watchMine.js");
    const { dir } = makeRepo();
    write(dir, ".agents/skills/_shared/references/team.yaml", "language: en\nrepositories:\n  - name: test-repo\n    defaultTarget: main\n");
    const pr = { pullRequestId: 42, title: "Fabric base URL in one place", status: "active", description: FRESH, sourceRefName: "refs/heads/f", targetRefName: "refs/heads/main", createdBy: { id: "me" }, reviewers: [], repository: { id: "r1", name: "test-repo", project: { id: "p1" } } };
    const patched: string[] = [];
    let policy = "running";
    const f = fakeFetch([
      { match: /_apis\/connectionData\?/, respond: () => ({ body: { authenticatedUser: { id: "me", customDisplayName: "Me" } } }) },
      { match: /\/_apis\/git\/pullrequests\?/, respond: (c) => ({ body: { value: c.url.includes("creatorId") ? [{ ...pr, description: pr.description.slice(0, 400) }] : [] } }) },
      { match: /pullrequests\/42\/threads/i, respond: () => ({ body: { value: [] } }) },
      { method: "PATCH", match: /repositories\/test-repo\/pullrequests\/42\?/i, respond: (c) => (patched.push(c.body.description), (pr.description = c.body.description), { body: pr }) },
      { match: /repositories\/test-repo\/pullrequests\/42\?/i, respond: () => ({ body: pr }) },
      { match: /policy\/evaluations/, respond: () => ({ body: { value: [{ evaluationId: "e1", status: policy, configuration: { isBlocking: true, type: { displayName: "Build" }, settings: { displayName: "ci" } }, context: { buildId: 8 } }] } }) },
      { method: "POST", match: /\/wit\/wiql\?/, respond: () => ({ body: { workItems: [] } }) },
      { match: /build\/builds\?/, respond: () => ({ body: { value: [] } }) },
    ]);
    const c = ctxFor(dir, f.fn);
    const spec = { id: "mine", mine: true, until: "done" as const, notify: false, timeoutMs: Number.MAX_SAFE_INTEGER, intervalMs: 1000, started: 0 };
    const own = () => f.calls.filter((x) => /repositories\/test-repo\/pullrequests\/42\?/i.test(x.url));
    // the block names no pipeline: nothing is read for it beyond what the watch reads anyway, while it runs and when it ended
    await runMine(c.ctx, spec, { maxPolls: 1 });
    policy = "approved";
    await runMine(c.ctx, spec, { maxPolls: 2 });
    policy = "rejected";
    await runMine(c.ctx, spec, { maxPolls: 2 });
    expect(patched).toEqual([]);
    expect(own()).toEqual([]);
    // a block of an older dpek still says 'pipeline running': the next look takes its pipeline and verdict out, and that is all
    pr.description = STALE;
    await runMine(c.ctx, spec, { maxPolls: 2 });
    expect(patched).toEqual([FRESH]);
    const reads = own().length;
    policy = "approved";
    await runMine(c.ctx, spec, { maxPolls: 2 });
    expect(patched).toHaveLength(1);
    expect(own()).toHaveLength(reads);
  });
});

describe("pullRequest.tldr is a team setting like the others: validate, show and preview know it", () => {
  it("team validate accepts the key and refuses a value that is not true or false; team show explains it", async () => {
    const { validateTeamText } = await import("../src/lib/teamValidate.js");
    const { explainOf, nodeAt, teamSchema } = await import("../src/lib/teamSchema.js");
    expect(validateTeamText("version: 1\npullRequest:\n  tldr: false\n").problems.filter((p) => p.key?.includes("tldr"))).toEqual([]);
    const bad = validateTeamText("version: 1\npullRequest:\n  tldr: sometimes\n").problems.filter((p) => p.key === "pullRequest.tldr");
    expect(bad.map((p) => p.code)).toEqual(["type"]);
    expect(validateTeamText("version: 1\npullRequest:\n  tldrr: false\n").problems.find((p) => p.code === "unknownKey")?.closest).toBe("tldr");
    expect(nodeAt(teamSchema(), ["pullRequest", "tldr"])?.kind).toBe("boolean");
    expect(explainOf(teamSchema(), "pullRequest.tldr")).toContain("no TL;DR block on top of the PR description");
  });

  it("team preview --template pr shows the block the real pull request would get, and names the setting", async () => {
    const { teamPreview } = await import("../src/lib/teamPreview.js");
    const t = world({ team: "pullRequest:\n  title: \"{storyId}: {storyTitle}\"\n" });
    t.checks.policies = [BUILD_POLICY];
    const p = await teamPreview(ctxFor(t.dir, t.fn).ctx, { kind: "pr" });
    // no summary yet (the agent writes it when the pull request is made): the sentence is the title
    expect(head(p.markdown)).toBe([TLDR_MARK, "> **TL;DR** Fabric base URL in one place.", "> \u23f3 0 of 2 criteria proven"].join("\n"));
    expect(p.sources.find((x) => x.what === "TL;DR")).toEqual({ what: "TL;DR", value: "Fabric base URL in one place.", from: "pullRequest.tldr (on by default): the first sentence of the summary, else the title; below it whether it was tested (integration test, criteria), as far as there is a fact", how: "filled" });
    const off = world({ team: "pullRequest:\n  tldr: false\n" });
    const q = await teamPreview(ctxFor(off.dir, off.fn).ctx, { kind: "pr" });
    expect(q.markdown).not.toContain("TL;DR");
    expect(q.sources.find((x) => x.what === "TL;DR")).toBeUndefined();
  });
});

describe("the pipeline of a pull request without a build policy: only runs of the commit it is at", () => {
  const HEAD = "2".repeat(40);
  const OLD = "1".repeat(40);
  const pr = { pullRequestId: 42, title: "t", status: "active", sourceRefName: "refs/heads/f", targetRefName: "refs/heads/main", lastMergeSourceCommit: { commitId: HEAD }, repository: { id: "r1", project: { id: "p1" } } };
  const run = (id: number, sha: string, status: string, result?: string, o: object = {}) => ({ id, status, result, sourceVersion: sha, definition: { id: 3 }, repository: { name: "test-repo" }, ...o });

  /** null: that read fails (no such route) */
  async function state(builds: object[] | null, policies: object[] | null = []) {
    const { AdoClient, parseRemote } = await import("../src/lib/ado.js");
    const { pipelineOf } = await import("../src/lib/prTldr.js");
    const f = fakeFetch([
      ...(policies ? [{ match: /policy\/evaluations/, respond: () => ({ body: { value: policies } }) }] : []),
      ...(builds ? [{ match: /build\/builds\?/, respond: () => ({ body: { value: builds } }) }] : []),
    ]);
    return pipelineOf(new AdoClient(parseRemote("https://ferron@dev.azure.com/ferron-org/test-project/_git/test-repo"), async () => "Basic x", f.fn), pr);
  }

  it("green, running and failed from the newest run per pipeline of that commit; a run of the commit before says nothing", async () => {
    expect(await state([run(8, HEAD, "completed", "succeeded")])).toBe("green");
    expect(await state([run(8, HEAD, "completed", "partiallySucceeded")])).toBe("unknown");
    expect(await state([run(9, HEAD, "inProgress"), run(8, HEAD, "completed", "failed")])).toBe("running");
    expect(await state([run(8, HEAD, "completed", "failed"), run(7, HEAD, "completed", "succeeded", { definition: { id: 4 } })])).toBe("failed");
    // right after a push the newest run is still the one of the commit before: never its green, the pipeline did not run on this commit
    expect(await state([run(7, OLD, "completed", "succeeded")])).toBe("notRun");
    // the runs of a branch name are of every repository of the project that has that branch
    expect(await state([run(8, HEAD, "completed", "succeeded", { repository: { name: "another-repo" } })])).toBeUndefined();
    expect(await state([])).toBeUndefined();
  });

  it("what cannot be read is unknown, never green and never 'no pipeline'", async () => {
    expect(await state(null)).toBe("unknown");
    expect(await state([run(8, HEAD, "completed", "succeeded")], null)).toBe("unknown");
  });
});

describe("a description over 4000 characters: the block stays on top, one block, and no line of the author is lost", () => {
  it("pr create with a long body, then a recorded test run and a finished pipeline", async () => {
    const t = world({ template: "## Summary\n\n## Changes\n\n## Tests\n" });
    t.checks.policies = [BUILD_POLICY];
    const paragraphs = Array.from({ length: 60 }, (_, i) => `Paragraph ${i + 1}: every caller of the Fabric API reads the base URL from config/fabric.py from now on.`);
    const r = await t.run(["pr", "create", "--body-file", file(`## Summary\n${SUMMARY}\n\n## Changes\n${paragraphs.join("\n\n")}\n`)]);
    expect(r.code, r.err).toBe(0);
    const all = () => `${t.pr().description}\n${(t.w.threads.get(t.id()) ?? []).map((x: any) => x.comments[0].content).join("\n")}`;
    const whole = () => {
      expect(t.pr().description.length).toBeLessThanOrEqual(4000);
      expect(t.pr().description.startsWith(`${TLDR_MARK}\n> **TL;DR** The Fabric base URL now lives in one place (config/fabric.py); behaviour is the same.\n`)).toBe(true);
      expect(all().split(TLDR_MARK)).toHaveLength(2);
      expect(paragraphs.filter((p) => !all().includes(p))).toEqual([]);
    };
    whole();
    expect(head(t.pr().description)).toContain("> ⏳ 0 of 2 criteria proven");
    expect(head(t.pr().description)).not.toMatch(/merge|pipeline/i);
    t.checks.sourceHead = SOURCE_SHA;
    t.checks.builds[8841] = finished();
    t.checks.evaluations = [evaluation("approved")];
    expect((await t.run(ADD)).code).toBe(0);
    whole();
    expect(head(t.pr().description)).toContain("> ✅ integration test (run 8841) · ⏳ 0 of 2 criteria proven");
    expect((await t.run(["pr", "checks", "--pr", String(t.id())])).code).toBe(0);
    whole();
  });
});

// ---- found in review: green needs a fact, and the author's text is the author's ---------------------------------------

describe("green needs a row that says it passed, on the commit the pull request is at", () => {
  const old = (cell: string, name = `[Robot export](${RUN})`) => description(["## Tests", "", "| Test | Result | Duration |", "|---|---|---|", `| ${name} | ${cell} | 2m |`]);

  it("a result typed by hand that does not say 'passed' is never green: failed, unknown, or no record at all", () => {
    expect(integrationCheck(old("Failed: 3 of 12"), false)).toEqual({ kind: "integration", state: "failed", text: "integration test failed (run 8841)" });
    expect(integrationCheck(old("❌ rood"), false, "nl")).toEqual({ kind: "integration", state: "failed", text: "integratietest mislukt (run 8841)" });
    // a row that waits for its run is no record: no item, or "not run" when the team has such a test
    for (const cell of ["still running", "Not run yet", "nog niet uitgevoerd", "-", "", "⏳ loopt"]) {
      expect(integrationCheck(old(cell), false), cell).toBeUndefined();
      expect(integrationCheck(old(cell), true)!.text, cell).toBe("integration test not run");
    }
    expect(integrationCheck(old("Not run yet", "[Robot export](https://dev.azure.com/o/p/_git/r?path=/robot/export.robot)"), false)).toBeUndefined();
    // it has its evidence but says nothing dpek knows: shown as waiting, and the pull request is not called ready
    expect(integrationCheck(old("see the log"), false)).toEqual({ kind: "integration", state: "waiting", text: "integration test result unknown" });
    expect(integrationCheck(old("zie het log"), false, "nl")!.text).toBe("integratietest uitslag onbekend");
    const t = tldrOf(old("see the log"), facts({ pipeline: "green" }))!;
    expect(t.verdict).toBe("notReady");
    expect(t.text).toContain("> ⏳ integration test result unknown");
    // the words dpek writes itself, and the plain ones of a team
    for (const cell of ["pass", "pass (12/12 tests)", "geslaagd (ws, job 12ab34cd)", "Passed", "12/12 tests", "✅ OK"]) expect(integrationCheck(old(cell), false)!.state, cell).toBe("green");
    expect(integrationCheck(old("11/12 tests"), false)!.text).toBe("integration test partly passed (run 8841)");
  });

  it("a rerun that passed takes the place of the run that failed: only the newest row of a test counts", () => {
    const fail = `| [Robot ci #5](${RUN.replace("8841", "5")}) | fail (11/12 tests) | 2m |`;
    const pass = `| [Robot ci #9](${RUN.replace("8841", "9")}) | pass (12/12 tests) | 2m |`;
    const d = (rows: string[]) => description(["## Tests", "", "| Test | Result | Duration |", "|---|---|---|", ...rows]);
    expect(integrationCheck(d([fail]), false)!.text).toBe("integration test failed (run 5)");
    expect(integrationCheck(d([fail, pass]), false)).toEqual({ kind: "integration", state: "green", text: "integration test (run 9)" });
    expect(tldrOf(d([fail, pass]), facts({ pipeline: "green" }))!.verdict).toBe("ready");
    // the newest run is the red one: red; another test that failed stays red beside a green one
    expect(integrationCheck(d([pass, fail]), false)!.state).toBe("failed");
    expect(integrationCheck(d([fail.replace("Robot ci", "Robot orders"), pass]), false)!.text).toBe("integration test failed (run 5)");
  });

  it("a run recorded at an older commit is not a test of what is merged now", () => {
    const row = ROW_PASS.replace(`[run](${RUN})`, `[run](${RUN})${atCommit("aaaaaaaaaabbbbbbbbbbccccccccccdddddddddd")}`);
    const d = description([tests([row])]);
    expect(recordedTests(d)[0]).toMatchObject({ result: "pass", run: 8841, commit: "aaaaaaaaaa" });
    expect(integrationCheck(d, false, "en", "aaaaaaaaaabbbbbbbbbbccccccccccdddddddddd")).toEqual({ kind: "integration", state: "green", text: "integration test (run 8841)" });
    expect(integrationCheck(d, false, "en", "ffffffffffbbbbbbbbbbccccccccccdddddddddd")).toEqual({ kind: "integration", state: "waiting", text: "integration test not run on the newest commit" });
    expect(integrationCheck(d, false, "nl", "ffffffffff")!.text).toBe("integratietest niet gedraaid op de nieuwste commit");
    const t = tldrOf(d, facts({ pipeline: "green", head: "ffffffffffbbbbbbbbbbccccccccccdddddddddd" }))!;
    expect(t.verdict).toBe("notReady");
    expect(t.text).toContain("> ⏳ integration test not run on the newest commit");
    expect(t.text).not.toMatch(/merge|pipeline/i);
    // a row without a commit (typed by hand, or older than this rule) and a pull request whose commit is not known: as recorded
    expect(integrationCheck(description([tests([ROW_PASS])]), false, "en", "ffffffffff")!.state).toBe("green");
    expect(integrationCheck(d, false)!.state).toBe("green");
    // every new wording passes the noise check of PR text
    for (const lang of ["en", "nl"]) expect(noisyLines(tldrOf(d, facts({ lang, pipeline: "green", head: "ffffffffff" }))!.text)).toEqual([]);
  });

  it("keeps a handwritten failure linked from a notes column alongside a linked test name", () => {
    const body = description(["## Tests", "", "| Test | Result | Notes |", "|---|---|---|",
      "| Orders | failed | [log](https://example.invalid/log) |",
      `| [Export](${RUN}) | pass | - |`]);
    expect(recordedTests(body)).toEqual([
      { name: "Orders", result: "fail", link: "https://example.invalid/log", unit: false },
      { name: "Export", result: "pass", link: RUN, run: 8841, unit: false },
    ]);
    expect(integrationCheck(body, false)?.state).toBe("failed");
  });

  it("takes the run, link and commit from one source with emphasis and surrounding links", () => {
    const prior = `[report](${RUN.replace("8841", "8800")})`;
    const row = (links: string) => description([tests([ROW_PASS.replace(`[run](${RUN})`, links)])]);
    for (const sha of [null, "b".repeat(40), SOURCE_SHA]) {
      const body = row(`${prior},**[run](${RUN})**${atCommit(sha)} · [log](${RUN}&view=logs)`);
      expect(recordedTests(body)).toMatchObject([{ link: RUN, run: 8841, commit: sha?.slice(0, 10) ?? null }]);
      const check = integrationCheck(body, false, "en", SOURCE_SHA);
      expect(check?.state).toBe(sha === SOURCE_SHA ? "green" : "waiting");
      expect(check?.text).toBe(sha === SOURCE_SHA ? "integration test (run 8841)" :
        sha ? "integration test not run on the newest commit" : "integration test commit unknown");
    }
    const ambiguous = row(`${prior}${atCommit(SOURCE_SHA)} · [run](${RUN})${atCommit(null)}`);
    expect(integrationCheck(ambiguous, false, "en", SOURCE_SHA)?.state).toBe("waiting");
    expect(recordedTests(ambiguous)[0]).not.toHaveProperty("run");
    const report = row(`[report](https://example.invalid/report)${atCommit(null)} · [log](${RUN})`);
    expect(recordedTests(report)[0]).not.toHaveProperty("run");
    const nested = RUN.replace("?", "?returnUrl=https://example.invalid/?buildId=20&");
    expect(recordedTests(row(`[run](${nested})${atCommit(SOURCE_SHA)}`))[0].run).toBe(8841);
    const promoted = row(prior).replace("Robot ci #8841", `[Robot ci #8841](${RUN})${atCommit(null)}`);
    expect(recordedTests(promoted)).toMatchObject([{ link: RUN, run: 8841, commit: null }]);
    expect(integrationCheck(promoted, false, "en", SOURCE_SHA)?.state).toBe("waiting");
  });

  it.each([
    [SOURCE_SHA, "✅ integration test (run 8841)"],
    ["b".repeat(40), "⏳ integration test not run on the newest commit"],
    [null, "⏳ integration test not verified against the newest commit"],
  ] as const)("checks the replacement test row against the live branch (%s)", async (live, expected) => {
    const t = world();
    expect((await t.run(["pr", "create", "--summary-text", SUMMARY])).code).toBe(0);
    t.pr().lastMergeSourceCommit = { commitId: SOURCE_SHA };
    t.checks.sourceHead = live;
    const mark = (row: string) => row.replace(/\[run\]\([^)]+\)/, link => link + atCommit(SOURCE_SHA));
    t.pr().description = description([tests([mark(ROW_FAIL)])]);
    const replacement = tests([mark(ROW_PASS)]).replace(/^## Tests\s+/, "");
    const start = t.w.calls.length;
    const r = await t.run(["pr", "update", "--pr", String(t.id()), "--section", "Tests", "--replace-file", file(replacement)]);
    expect(r.code, r.err).toBe(0);
    expect(head(t.pr().description)).toContain(expected);
    expect(t.w.calls.slice(start).filter(c => /\/refs\?/.test(c.url))).toHaveLength(1);
    expect(t.pr().description).toContain(mark(ROW_PASS));
  });

  it("the live source can be newer than the last PR merge and a denied ref read does not discard the tested commit", async () => {
    const t = world();
    expect((await t.run(["pr", "create", "--summary-text", SUMMARY])).code).toBe(0);
    t.pr().lastMergeSourceCommit = { commitId: SOURCE_SHA };
    t.checks.builds[8841] = finished();
    t.checks.evaluations = [evaluation("approved")];
    t.checks.sourceHead = "b".repeat(40);
    const start = t.w.calls.length;
    const add = await t.run([...ADD, "--json"]);
    expect(add.code, add.err).toBe(0);
    expect(JSON.parse(add.out).evidence.commit).toBe(SOURCE_SHA);
    expect(head(t.pr().description)).toContain("⏳ integration test not run on the newest commit");
    const reads = t.w.calls.slice(start).filter(c => /\/refs\?/.test(c.url));
    expect(reads.map(c => new URL(c.url).searchParams.get("filter"))).toEqual(["heads/feature/1234-fabric-url"]);
    const rest = withoutTldr(t.pr().description);
    const checks = ["pr", "checks", "--pr", String(t.id())];
    t.checks.sourceHead = null;
    expect((await t.run(checks)).code).toBe(0);
    expect(head(t.pr().description)).toContain("⏳ integration test not verified against the newest commit");
    expect(withoutTldr(t.pr().description)).toBe(rest);
    t.checks.sourceHead = SOURCE_SHA;
    expect((await t.run(checks)).code).toBe(0);
    expect(head(t.pr().description)).toContain("✅ integration test (run 8841)");
    expect(withoutTldr(t.pr().description)).toBe(rest);
  });

  it("dpek pr tests add ties the row to the commit; after a push the block says the test did not run on the newest commit", async () => {
    const t = world({ team: "robot:\n  pipeline: robot\n" });
    t.checks.policies = [BUILD_POLICY];
    t.prove([C1, C2]);
    expect((await t.run(["pr", "create", "--summary-text", SUMMARY])).code).toBe(0);
    t.pr().lastMergeSourceCommit = { commitId: SOURCE_SHA };
    t.checks.sourceHead = SOURCE_SHA;
    t.checks.evaluations = [evaluation("approved")];
    t.checks.builds[8841] = finished();
    const add = await t.run(ADD);
    expect(add.code, add.err).toBe(0);
    expect(t.pr().description).toContain(`[Run 8841](${RUN})<!-- dpek:at 1111111111 -->`);
    expect(head(t.pr().description)).toContain("> ✅ integration test (run 8841) · ✅ 2 of 2 criteria proven");
    // a push: the pipeline ran again and is green, the Robot run is of the commit before: this the block does follow
    t.pr().lastMergeSourceCommit = { commitId: "2222222222aaaaaaaaaabbbbbbbbbbcccccccccc" };
    t.checks.sourceHead = t.pr().lastMergeSourceCommit.commitId;
    const before = t.w.calls.length;
    expect((await t.run(["pr", "checks", "--pr", String(t.id())])).code).toBe(0);
    expect(head(t.pr().description)).toContain("> ⏳ integration test not run on the newest commit · ✅ 2 of 2 criteria proven");
    // Recording the same run again after a push must keep the original commit, even if the PR is now green.
    const stale = t.pr().description;
    const again = await t.run([...ADD, "--json"]);
    expect(again.code, again.err).toBe(0);
    expect(JSON.parse(again.out)).toMatchObject({ replaced: true, evidence: { commit: SOURCE_SHA } });
    expect(t.pr().description).toBe(stale);
    expect(t.w.calls.slice(before).filter(c => /\/refs\?/.test(c.url))).toEqual([]);
    // Only a run reporting the current source version can refresh this row to green.
    t.checks.builds[8841] = finished({ sourceVersion: t.pr().lastMergeSourceCommit.commitId });
    expect((await t.run(ADD)).code).toBe(0);
    expect(t.pr().description.split("dpek:at")).toHaveLength(2);
    expect(head(t.pr().description)).toContain("> ✅ integration test (run 8841)");
    expect(head(t.pr().description)).not.toMatch(/merge|pipeline/i);
  });

  it("keeps the run and its outcome without crediting a different or unverifiable source to the PR", async () => {
    const t = world();
    expect((await t.run(["pr", "create", "--summary-text", SUMMARY])).code).toBe(0);
    t.pr().lastMergeSourceCommit = { commitId: SOURCE_SHA };
    t.checks.sourceHead = SOURCE_SHA;
    t.checks.builds[8841] = finished();
    expect((await t.run(ADD)).code).toBe(0);
    expect(head(t.pr().description)).toContain("✅ integration test (run 8841)");
    let unknown: string | undefined;
    for (const other of [
      { sourceBranch: "refs/heads/other" }, { sourceBranch: undefined },
      { repository: { id: "different-id", name: "test-repo" } }, { repository: undefined },
      { sourceVersion: undefined }, { sourceVersion: SOURCE_SHA.slice(0, 7) }, { sourceVersion: "0".repeat(40) },
    ]) {
      t.checks.builds[8841] = finished(other);
      const start = t.w.calls.length;
      const result = await t.run([...ADD, "--json"]);
      expect(result.code, result.err).toBe(0);
      const { replaced, evidence } = JSON.parse(result.out);
      expect(replaced).toBe(true);
      expect(evidence).toMatchObject({ result: "pass", link: RUN, actual: "1,204 rows" });
      expect(evidence).not.toHaveProperty("commit");
      expect(recordedTests(t.pr().description)).toMatchObject([{ commit: null, result: "pass", run: 8841 }]);
      expect(t.pr().description.match(/<!-- dpek:at .*? -->/g)).toEqual([atCommit(null)]);
      expect(head(t.pr().description)).toContain("⏳ integration test commit unknown");
      // Only the first change removes the verified commit. Each later mismatch leaves that exact row in place.
      const writes = t.w.calls.slice(start).filter(c => c.method !== "GET").map(c => c.method);
      if (unknown === undefined) {
        expect(writes).toEqual(["PATCH"]);
        unknown = t.pr().description;
      } else {
        expect(t.pr().description).toBe(unknown);
        expect(writes).toEqual([]);
      }
      expect(t.w.calls.slice(start).filter(c => /\/refs\?/.test(c.url))).toEqual([]);
    }
    t.checks.builds[8841] = finished({ repository: { id: "repo-guid" } });
    expect((await t.run(ADD)).code).toBe(0);
    expect(t.pr().description.match(/<!-- dpek:at .*? -->/g)).toEqual([atCommit(SOURCE_SHA)]);
    expect(head(t.pr().description)).toContain("✅ integration test (run 8841)");
  });
});

describe("a pipeline that could not be read is never green, also when a block of an older dpek said green before", () => {
  it("an old green goes and nothing is called ready; an old 'failed' still counts for the verdict; neither is written", () => {
    const all = [criteria(["Passed", "Passed"]), "", tests([ROW_PASS])];
    /** the block as an older dpek wrote it, with its verdict and the pipeline */
    const older = (verdict: string, pipeline: string) => `${TLDR_MARK}\n> **TL;DR** The Fabric base URL now lives in one place (config/fabric.py); behaviour is the same. ${verdict}\n> ✅ integration test (run 8841) · ${pipeline} · ✅ 2 of 2 criteria proven\n\n${description(all)}`;
    const after = tldrOf(older("Ready to merge.", "✅ pipeline green"), facts({ pipeline: "unknown" }))!;
    expect(after.checks.map((c) => c.kind)).toEqual(["integration", "criteria"]);
    expect(after.verdict).toBeUndefined();
    expect(after.text).not.toMatch(/merge|pipeline/i);
    // with a check that is open the verdict is the honest one
    expect(tldrOf(withFreshTldr(description([criteria(["Passed", "Not run yet"])]), facts({ pipeline: "green" })), facts({ pipeline: "unknown" }))!.verdict).toBe("notReady");
    const failed = tldrOf(older("Not ready to merge yet.", "❌ pipeline failed"), facts({ pipeline: "unknown" }))!;
    expect(failed.checks.find((c) => c.kind === "pipeline")).toEqual({ kind: "pipeline", state: "failed", text: "pipeline failed" });
    expect(failed.verdict).toBe("notReady");
    expect(failed.text).not.toMatch(/merge|pipeline/i);
  });

  it("dpek pr update while the build policies cannot be read: the 'Ready to merge' of an older block is not written again", async () => {
    const t = world();
    t.checks.policies = [BUILD_POLICY];
    t.prove([C1, C2]);
    expect((await t.run(["pr", "create", "--summary-text", SUMMARY])).code).toBe(0);
    // the block as an older dpek left it when the pipeline was green
    t.pr().description = (t.pr().description as string).replace("behaviour is the same.\n> ✅ 2 of 2", "behaviour is the same. Ready to merge.\n> ✅ pipeline green · ✅ 2 of 2");
    expect(head(t.pr().description)).toContain("Ready to merge.\n> ✅ pipeline green · ✅ 2 of 2 criteria proven");
    const broken = (async (input: any, init: any = {}) => (/_apis\/policy\/evaluations/.test(String(input)) ? new Response("{}", { status: 500 }) : t.fn(input, init))) as unknown as typeof fetch;
    const { ctx, errs } = ctxFor(t.dir, broken);
    ctx.sleep = async () => undefined;
    expect(await main(["pr", "update", "--pr", String(t.id()), "--section", "Tests", "--append-text", "Checked by hand in the feature workspace: 1,204 rows."], ctx), errs.join("\n")).toBe(0);
    expect(head(t.pr().description)).toBe([TLDR_MARK, "> **TL;DR** The Fabric base URL now lives in one place (config/fabric.py); behaviour is the same.", "> ✅ 2 of 2 criteria proven"].join("\n"));
  });
});

describe("a required build that starts only on request", () => {
  const MANUAL = { ...BUILD_POLICY, settings: { ...BUILD_POLICY.settings, manualQueueOnly: true } };

  it("a new pull request: the answer says 'pipeline not run' while it is required and nothing when it is optional; the block names neither", async () => {
    const t = world({ branch: "feature/fabric-url" });
    t.checks.policies = [MANUAL];
    const made = await t.run(["pr", "create", "--summary-text", SUMMARY]);
    expect(made.code, made.err).toBe(0);
    expect(made.out).toContain("tldr: not ready to merge yet (pipeline not run)");
    expect(head(t.pr().description)).toBe([TLDR_MARK, "> **TL;DR** The Fabric base URL now lives in one place (config/fabric.py); behaviour is the same."].join("\n"));
    const o = world({ branch: "feature/fabric-url" });
    o.checks.policies = [{ ...MANUAL, isBlocking: false }];
    const optional = await o.run(["pr", "create", "--summary-text", SUMMARY]);
    expect(optional.code, optional.err).toBe(0);
    expect(optional.out).not.toContain("tldr:");
    expect(head(o.pr().description)).toBe([TLDR_MARK, "> **TL;DR** The Fabric base URL now lives in one place (config/fabric.py); behaviour is the same."].join("\n"));
  });
});

describe("the sentence is what the author wrote", () => {
  it("a dot of an abbreviation, or before a small letter or a number, does not end it", () => {
    for (const text of [
      "De export is uitgezet i.v.m. de migratie naar Fabric.",
      "Dit raakt max. 5 tabellen en verandert verder niets.",
      "Verhoogt de timeout naar ca. 30 seconden voor alle jobs.",
      "Renames col a to b, see par. 3 of the design; nothing else changes.",
      "De export is uitgezet i.v.m. Fabric, n.a.v. de migratie.",
    ])
      expect(oneSentence(`${text} En een tweede zin.`), text).toBe(text);
    // a real end of a sentence still ends it
    expect(oneSentence("The export runs daily now. Nothing else changes.")).toBe("The export runs daily now.");
    expect(oneSentence("Reads the URL from config/fabric.py. `BASE_URL` is gone.")).toBe("Reads the URL from config/fabric.py.");
  });

  it("a cut of a very long sentence never leaves bold or a link open in the block", () => {
    const filler = "of the orders of every day of the week ".repeat(6);
    const bold = oneSentence(`The export **${filler}end** and more`);
    expect(bold.length).toBeLessThanOrEqual(200);
    expect(bold).toBe("The export…");
    const link = oneSentence(`The export ${filler.slice(0, 150)} is described in [the design of the export of the orders](https://dev.azure.com/o/p/_wiki/wikis/design/12/export-of-the-orders) and more`);
    expect(link.endsWith("…")).toBe(true);
    expect(link).not.toMatch(/\[[^\]]*$|\]\([^)]*$/);
    // markup that is closed before the cut stays
    expect(oneSentence(`The **export** and [the design](https://x.test/d) ${filler}${filler}`)).toMatch(/^The \*\*export\*\* and \[the design\]\(https:\/\/x\.test\/d\) /);
  });

  it("the team template's own text above the sections is not the summary (a template without ## sections)", async () => {
    const TPL = "Describe what changed and why.\n\n- [ ] I tested this\n";
    expect(summaryOf(`${TPL}\n${SUMMARY}\n`, undefined, TPL)).toBe(SUMMARY);
    expect(summaryOf(TPL, undefined, TPL)).toBeUndefined();
    const t = world({ template: TPL, branch: "feature/fabric-url" });
    const r = await t.run(["pr", "create", "--summary-text", SUMMARY]);
    expect(r.code, r.err).toBe(0);
    expect(t.pr().description.split("\n").slice(0, 2)).toEqual([TLDR_MARK, "> **TL;DR** The Fabric base URL now lives in one place (config/fabric.py); behaviour is the same."]);
    expect(t.pr().description).toContain("Describe what changed and why.");
    // a later look (dpek pr tldr) finds the template in the clone and says the same
    expect((await t.run(["pr", "tldr"])).out).toContain("TL;DR is up to date");
    // no summary: the title, never the template's instruction
    const bare = world({ template: TPL, branch: "feature/fabric-url" });
    expect((await bare.run(["pr", "create", "--title", "One place for the Fabric base URL"])).code).toBe(0);
    expect(bare.pr().description.split("\n").slice(0, 2)).toEqual([TLDR_MARK, "> **TL;DR** One place for the Fabric base URL."]);
  });

  it("the line dpek port adds below the author's text is never the sentence", () => {
    expect(summaryOf("## Summary\n\nNot ported (outside the path mapping): jobs/x.yaml, jobs/y.yaml\n\n## Tests\n\nNot run yet.\n")).toBeUndefined();
    expect(summaryOf(`## Summary\n\n${SUMMARY}\n\nNot ported (outside the path mapping): jobs/x.yaml\n`)).toBe(SUMMARY);
    expect(withFreshTldr("## Summary\n\nNot ported (outside the path mapping): jobs/x.yaml\n", facts({ title: "Port PR 12 from platform: fix(export): one file per day" })).split("\n")[1]).toBe("> **TL;DR** Port PR 12 from platform: fix(export): one file per day.");
  });
});

describe("the author's own sentence stays through every write", () => {
  it("a second dpek pr create on the same branch keeps it; pr create --tldr \"\" gives the summary's back", async () => {
    const t = world();
    expect((await t.run(["pr", "create", "--summary-text", SUMMARY, "--tldr", "My own sentence about the result"])).code).toBe(0);
    expect(head(t.pr().description).split("\n").slice(0, 2)).toEqual([TLDR_OWN_MARK, "> **TL;DR** My own sentence about the result."]);
    for (const more of [[], ["--overwrite-sections", "--summary-text", SUMMARY]]) {
      const again = await t.run(["pr", "create", ...more]);
      expect(again.code, again.err).toBe(0);
      expect(head(t.pr().description).split("\n").slice(0, 2)).toEqual([TLDR_OWN_MARK, "> **TL;DR** My own sentence about the result."]);
      expect(t.pr().description.split("**TL;DR**")).toHaveLength(2);
    }
  });

  it("a description built anew without its block (pr update --body-file, --as-is): the block the pull request had is passed on", () => {
    const body = description([]);
    const own = readTldr(withFreshTldr(body, facts({ sentence: "One place for the Fabric base URL", pipeline: "failed" }))).block!;
    expect(own.own).toBe(true);
    const anew = "Notes typed in a file, without headings.\n";
    expect(head(withFreshTldr(anew, facts({ pipeline: "green", old: own })))).toBe(`${TLDR_OWN_MARK}\n> **TL;DR** One place for the Fabric base URL.`);
    // and what it said of a pipeline that cannot be read now
    expect(head(withFreshTldr(anew, facts({ pipeline: "unknown", old: own })))).toBe(`${TLDR_OWN_MARK}\n> **TL;DR** One place for the Fabric base URL.`);
  });

  it("dpek pr update --body-file --as-is replaces the whole description and keeps the own sentence", async () => {
    const t = world({ template: null, branch: "feature/fabric-url" });
    expect((await t.run(["pr", "create", "--summary-text", SUMMARY, "--tldr", "One place for the Fabric base URL"])).code).toBe(0);
    const upd = await t.run(["pr", "update", "--pr", String(t.id()), "--body-file", file("Notes typed in a file, without headings.\n"), "--as-is"]);
    expect(upd.code, upd.err).toBe(0);
    expect(t.pr().description.split("\n").slice(0, 2)).toEqual([TLDR_OWN_MARK, "> **TL;DR** One place for the Fabric base URL."]);
    expect(t.pr().description).toContain("Notes typed in a file, without headings.");
  });
});

describe("only dpek's own block is dpek's", () => {
  const body = description(["## Tests", "", "Not run yet."]);

  it("a quote the author puts right under the block stays, through every rewrite", () => {
    const once = withFreshTldr(description([tests([ROW_PASS])]), facts({ pipeline: "green" }));
    const noted = once.replace("✅ integration test (run 8841)\n", "✅ integration test (run 8841)\n> Reviewer note: do not merge before Friday.\n");
    expect(noted).not.toBe(once);
    // the test turns red: the line of checks is replaced, the author's quote below it stays
    const next = withFreshTldr(noted.replace(ROW_PASS, ROW_FAIL), facts({ pipeline: "green" }));
    expect(next).toContain("> ❌ integration test failed (run 8850)\n\n> Reviewer note: do not merge before Friday.\n\n## Summary");
    expect(next.split("**TL;DR**")).toHaveLength(2);
    // and a pipeline that changes state changes nothing
    expect(withFreshTldr(next, facts({ pipeline: "failed" }))).toBe(next);
  });

  it("a TL;DR quote the author wrote by hand is their text: kept with the block on, and with the block off", async () => {
    const hand = `> **TL;DR** Do not merge before Friday, see below.\n> Needs release 2.1 first.\n\n${body}`;
    expect(readTldr(hand).block).toBeUndefined();
    expect(withoutTldr(hand)).toBe(hand);
    expect(withFreshTldr(hand, { on: false, lang: "en" })).toBe(hand);
    const on = withFreshTldr(hand, facts({ pipeline: "green" }));
    expect(on.startsWith(`${TLDR_MARK}\n> **TL;DR** The Fabric base URL now lives in one place (config/fabric.py); behaviour is the same.\n\n> **TL;DR** Do not merge before Friday, see below.\n> Needs release 2.1 first.\n\n## Summary`)).toBe(true);
    expect(withFreshTldr(on, facts({ pipeline: "green" }))).toBe(on);
    // the team switched the block off because it writes its own: dpek pr update leaves that quote where it is
    const t = world({ team: "pullRequest:\n  tldr: false\n" });
    const mine = "> **TL;DR** I wrote this by hand.\n> And this second line.\n\n## Summary\n\nText.\n\n## Tests\n\n-\n";
    t.w.prs.set(7, { pullRequestId: 7, title: "One place for the Fabric base URL", status: "active", description: mine, sourceRefName: "refs/heads/feature/1234-fabric-url", targetRefName: "refs/heads/main", repository: { id: "repo-guid", name: "test-repo", project: { id: "proj-guid" } } });
    const upd = await t.run(["pr", "update", "--pr", "7", "--section", "Summary", "--append-text", "More text about the result."]);
    expect(upd.code, upd.err).toBe(0);
    expect(t.w.prs.get(7).description.startsWith("> **TL;DR** I wrote this by hand.\n> And this second line.\n\n## Summary\n\nText.\n\nMore text about the result.")).toBe(true);
  });

  it("the block shown as an example in a code fence is text of the author", () => {
    const shown = `## Summary\n\nHow the block looks:\n\n\`\`\`\n${TLDR_MARK}\n> **TL;DR** example.\n\`\`\`\n\nEnd.\n`;
    expect(readTldr(shown).block).toBeUndefined();
    const d = withFreshTldr(shown, facts({ pipeline: "running" }));
    expect(withoutTldr(d)).toBe(shown);
    expect(withFreshTldr(d, facts({ pipeline: "running" }))).toBe(d);
    expect(head(d)).toBe(`${TLDR_MARK}\n> **TL;DR** How the block looks.`);
  });

  it("the story context reads the summary of a pull request, not its block", () => {
    const merged = withFreshTldr(description([criteria(["Passed", "Passed"])]), facts({ pipeline: "running" }));
    const summary = readDescription(merged).summary;
    expect(summary).not.toMatch(/TL;DR|merge|pipeline|⏳/);
    expect(summary).toContain("The Fabric base URL now lives in one place");
  });
});

it("keeps functional PR evidence together from creation through subsequent table updates", async () => {
  const t = world();
  const header = "| Functional test | Observed result | Evidence |\n|---|---|---|\n";
  const first = "| GET /orders/42 | ✅ 200 with order 42 | [Response](https://example.invalid/a) |";
  const second = "| GET /orders/0 | ✅ 404 with no order data | [Response](https://example.invalid/b) |";
  const created = await t.run(["pr", "create", "--body-file", file(`## Summary\n${SUMMARY}\n\n## Tests\n${header}${first}\n`)]);
  expect(created.code, created.err).toBe(0);
  const original = t.pr().description;
  expect(original).toContain(first);
  const args = ["pr", "update", "--pr", String(t.id()), "--evidence-file", file(header + second)];
  for (let i = 0; i < 2; i++) {
    const updated = await t.run(args);
    expect(updated.code, updated.err).toBe(0);
    // This command is limited to the evidence section. Keep the existing block byte for byte and say so.
    const added = second.replace(") |", ")<!-- dpek:at unknown --> |");
    expect(t.pr().description).toBe(original.replace(first, first + "\n" + added));
    expect(updated.out).toContain(`dpek pr tldr --pr ${t.id()}`);
  }
  const refreshed = await t.run(["pr", "tldr", "--pr", String(t.id())]);
  expect(refreshed.code, refreshed.err).toBe(0);
  expect(head(t.pr().description)).toContain("⏳ integration test commit unknown");
});
