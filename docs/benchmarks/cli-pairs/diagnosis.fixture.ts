// Copied to cli/test in a disposable, offline checkout.
import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, tmp, type Route } from "./helpers.js";
const FOREIGN = "https://dev.azure.com/other-org/other-project/_git/other-repo/pullrequest/5";
const HEAD = "1".repeat(40), MERGE = "2".repeat(40), TARGET = "3".repeat(40), OLD = "4".repeat(40);
const SOURCE = "refs/heads/topic";
const LOG = "2026-01-01T10:00:00Z Traceback (most recent call last):\n  File \"worker.py\", line 12\n" +
  "<!--HIDDEN_INSTRUCTION-->\nERROR password=fixture-secret-value\nValueError: expected 42, found 7\n";
const TASKS = [
  { id: "stage", type: "Stage", name: "Build" },
  { id: "good", type: "Task", name: "Setup", result: "succeeded", log: { id: 1 }, order: 0 },
  { id: "missing", type: "Task", name: "No log", parentId: "stage", result: "failed", order: 1 },
  { id: "failure", type: "Task", name: "Unit tests", parentId: "stage", result: "failed", log: { id: 2 }, order: 2 },
  { id: "later", type: "Task", name: "Later failing task", result: "failed", log: { id: 3 }, order: 3 },
];
function world(o: {
  ref?: string;
  result?: string;
  merge?: string;
  records?: object[];
  status?: string;
  log?: Route["respond"];
  builds?: object[];
  moved?: boolean;
  polls?: number;
  buildId?: unknown;
} = {}) {
  const foreign = !!o.ref;
  const repo = foreign
    ? { id: "foreign-id", name: "other-repo", project: { id: "foreign-project" } }
    : { id: "own-id", name: "test-repo", project: { id: "own-project" } };
  let now = 0, polls = 0;
  const f = fakeFetch([
    { match: /pullrequests\/5\?/, respond: () => ({ body: {
          pullRequestId: 5, sourceRefName: SOURCE, targetRefName: "refs/heads/main", status: o.status ?? "active",
          repository: repo, lastMergeSourceCommit: { commitId: HEAD }, lastMergeTargetCommit: { commitId: TARGET },
          lastMergeCommit: { commitId: MERGE },
        } }) },
    { match: /build\/builds\?/, respond: () => ({ body: { value: [
            { id: o.buildId ?? 8, repository: repo, definition: { id: 1, name: "CI" }, sourceBranch: "refs/pull/5/merge",
              sourceVersion: o.merge ?? MERGE, status: polls++ < (o.polls ?? 0) ? "inProgress" : "completed", result: o.result ?? "failed" },
            ...(o.builds ?? []),
          ] } }) },
    { match: /\/refs\?/, respond: c => ({ body: { value: new URL(c.url).searchParams.get("filter") === "heads/main"
            ? [{ name: "refs/heads/main", objectId: TARGET }] : [{ name: SOURCE, objectId: o.moved ? OLD : HEAD }] } }) },
    { match: /policy\/evaluations/, respond: () => ({ body: { value: [] } }) },
    { match: /pullrequests\/5\/threads/, respond: () => ({ body: { value: [] } }) },
    { match: /build\/builds\/\d+\/timeline/, respond: () => ({ body: { records: o.records ?? TASKS } }) },
    { match: /build\/builds\/8\/logs\/2\?/, respond: o.log ?? (() => ({ text: LOG })) },
  ]);
  const c = ctxFor(foreign ? tmp("no-repo-") : makeRepo().dir, f.fn);
  c.ctx.now = () => now;
  c.ctx.sleep = async (ms) => { now += ms; };
  const run = (args = ["--review", "--failed-log", "--json"]) => main(["wait", "--pr", o.ref ?? "5", "--max", "20s", ...args], c.ctx);
  return { ...c, f, run, repo };
}
const logs = (w: ReturnType<typeof world>) => w.f.calls.filter(c => c.url.includes("/logs/"));
const timeline = (w: ReturnType<typeof world>) => w.f.calls.filter(c => c.url.includes("/timeline"));
const row = (w: ReturnType<typeof world>) => JSON.parse(w.lines.at(-1)!);
function storedText(dir: string): string {
  if (!existsSync(dir))
    return "";
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(x => x.isFile()).map(x => readFileSync(join(x.parentPath, x.name), "utf8")).join("\n");
}
type Example = {
  kind: string;
  input?: Parameters<typeof world>[0];
  value?: string;
  numbers?: (number | null)[];
  noTask?: boolean;
  missing?: boolean;
  absent?: boolean;
  plain?: boolean;
  failure?: string;
};
const trace = "Traceback (most recent call last):", err = "ValueError: expected 42, found 7";
const examples: Example[] = [
  { kind: "known", numbers: [1, 2, 4, 5], failure: err },
  { kind: "same-error", value: [trace, err, "", trace, "", err].join("\n"), numbers: [4, 6], failure: err },
  { kind: "crlf", value: ["", "", "2026-01-01T10:00:00Z " + trace, "", "  File \"file.py\", line 8", err, ""].join("\r\n"), numbers: [3, 5, 6], failure: err },
  { kind: "marker", value: "setup\n".repeat(3) + "##[error] expired\n" + "done\n".repeat(65), numbers: Array.from({ length: 12 }, (_, i) => i + 2), failure: "expired" },
  { kind: "trimmed", value: ["\t", "\t", "", trace, err, "\n\n"].join("\n"), numbers: [4, 5], failure: err },
  { kind: "long-line", value: [trace, "  File " + "x".repeat(310), err].join("\n"), numbers: [1, null, 3], failure: err },
  { kind: "wide", value: ("error " + "界".repeat(501) + "\n").repeat(60) },
  { kind: "hidden", value: "<!--hidden\nfixture-secret-value-->\nERROR signature invalid", failure: "signature invalid" },
  { kind: "skipped", value: "first\n\n\n\nERROR signature invalid", failure: "signature invalid" },
  { kind: "partial", input: { log: () => ({ text: "ERROR later", headers: { "content-range": "bytes 25-35/36" } }) }, failure: "later" },
  { kind: "more-pages", input: { log: () => ({ text: "ERROR later", headers: { "x-ms-continuationtoken": "page" } }) }, failure: "later" },
  { kind: "carriage-return", value: "status\rERROR signature invalid", failure: "signature invalid" },
  { kind: "shared-log", input: { records: [...TASKS, { id: "new", type: "Task", name: "Additional step", result: "failed", log: { id: 2 }, order: 11 }] },
    noTask: true, numbers: [1, 2, 4, 5], failure: err },
  { kind: "denied", input: { log: () => ({ status: 403, body: { message: "fixture-secret-value" } }) }, missing: true },
  { kind: "unavailable", input: { log: () => ({ text: "\n" }) }, missing: true },
  { kind: "old", input: { merge: OLD }, absent: true },
  { kind: "green", input: { result: "succeeded" }, absent: true },
  { kind: "no-log", plain: true, absent: true },
];
const hash = (item: unknown) => createHash("sha256").update(JSON.stringify(item)).digest("hex");
for (const e of examples)
  it("reports only available evidence in " + e.kind, async () => {
    const candidate = process.env.SIDE === "candidate";
    const make = () => world(e.input ?? (e.value === undefined ? {} : { log: () => ({ text: e.value }) }));
    const w = make();
    const flag = e.plain ? "--review" : "--after-push";
    expect(await w.run([flag, "--json"])).toBe(0);
    const a = make();
    expect(await a.run([flag])).toBe(0);
    const payload = row(w);
    const log = payload.review?.failedLog;
    const calls = w.f.calls.map(c => [c.method, c.url]);
    expect(calls).toEqual(a.f.calls.map(c => [c.method, c.url]));
    expect(calls.every(c => c[0] === "GET")).toBe(true);
    expect(logs(w)).toHaveLength(e.absent ? 0 : 1);
    const out = a.lines.join("\n"), json = w.lines.join("\n");
    for (const z of [w, a]) {
      const state = storedText(z.ctx.env.DPEK_CONFIG_HOME!) + storedText(z.ctx.env.DPEK_HOME!);
      expect([z.lines.join("\n"), z.errs.join("\n"), state].join("\n")).not.toMatch(/fixture-secret-value|HIDDEN_INSTRUCTION/);
    }
    const partial = e.kind === "partial" || e.kind === "more-pages";
    if (e.absent)
      expect(log).toBeUndefined();
    else if (e.missing || (candidate && partial)) {
      expect(log).toEqual({ run: 8, log: 2, unavailable: candidate ?
          "the failed step log was empty, incomplete or could not be displayed safely" :
          "the failed step log was empty or could not be read" });
      if (partial)
        expect(out + " " + json).not.toContain("ERROR later");
    }
    else {
      expect(log).toMatchObject({ run: 8, log: 2, untrusted: true });
      expect(timeline(w)).toHaveLength(1);
      expect(Buffer.byteLength(log.text)).toBeLessThan(3000);
      if (e.failure)
        expect(log.text).toContain(e.failure);
      if (candidate && !e.noTask) {
        expect(log.step).toBe("Unit tests");
        expect(log.stage).toBe("Build");
        expect(out).toContain("Step Build / Unit tests");
      }
      else {
        expect(log.step).toBeUndefined();
        expect(log.stage).toBeUndefined();
      }
      if (candidate && e.kind === "skipped") {
        const raw = e.value!.split("\n");
        expect(raw).toHaveLength(5);
        expect(log.text).toBe(raw[4]);
        expect(log.lineNumbers).toEqual([raw.indexOf(log.text) + 1]);
      }
      else
        expect(log.lineNumbers).toEqual(candidate ? e.numbers : undefined);
      if (log.lineNumbers) {
        const snippets = log.text.split("\n");
        expect(log.lineNumbers).toHaveLength(snippets.length);
        for (const [i, n] of log.lineNumbers.entries())
          if (n)
            expect(out).toContain(n + " | " + snippets[i]);
      }
    }
    const { step, stage, lineNumbers, runUrl, ...common } = log ?? {};
    if (candidate && log?.text) {
      expect(runUrl).toBe("https://dev.azure.com/ferron-org/test-project/_build/results?buildId=8");
      expect(out).toContain(runUrl);
    }
    else
      expect(runUrl).toBeUndefined();
    if (!candidate && partial)
      expect(common).toEqual({ run: 8, log: 2, text: "ERROR later", untrusted: true });
    const decorated = e.kind === "marker" || e.kind === "wide";
    if (e.kind === "marker") {
      const rows = ["setup", "setup", "##[error] expired", ...Array(9).fill("done")];
      expect(e.value!.split("\n").slice(1, 13)).toEqual(rows);
      expect(common.text).toBe(rows.map((s, i) => candidate ? s : (i === 2 ? ">> " : "   ") + s).join("\n"));
    }
    if (e.kind === "wide") {
      const display = (candidate ? "" : ">> ") + "error " + "界".repeat(candidate ? 193 : 190) + "…";
      expect(display.length).toBe(200);
      expect(common.text).toBe([...Array(4).fill(display), "... 8 more line(s) cut; inspect the run's full log if needed"].join("\n"));
      expect(lineNumbers).toBeUndefined();
    }
    const shared = (partial || e.missing) ? { run: common.run, log: common.log } :
      decorated ? { ...common, text: e.kind } : common;
    const stable = hash([calls, shared, payload.review?.pipeline, payload.done, payload.failed]);
    const nums = { kind: e.kind, hash: stable, json: Buffer.byteLength(json), text: Buffer.byteLength(out),
      calls: calls.length, logs: logs(w).length, timeline: timeline(w).length, lines: lineNumbers?.filter(Boolean).length ?? 0,
      step: Number(!!step) };
    appendFileSync(process.env.RECORD!, JSON.stringify(nums) + "\n");
  }, 16000);
