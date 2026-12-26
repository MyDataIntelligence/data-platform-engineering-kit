import assert from "node:assert/strict";
import { it } from "vitest";
import { dispatchDiagnosis } from "../scripts/bench-offline/diagnosis.mjs";
import { metrics } from "../scripts/bench-offline/validate.mjs";

const root = "https://dev.azure.com/ferron-test/test-project/_apis/";
const repo = root + "git/repositories/repo-guid/";
const head = "32".padStart(40, "a");
const change = repo + "commits/" + head + "/changes";
const items = Array.from({ length: 10 }, (_, i) => (50 - i).toString(16).padStart(40, "a"));
const query = { queries: [{ items, type: "lastMergeCommit" }, { items, type: "commit" }] };

it("only the scoped, well-formed read-only POST is accepted and excluded from writes", () => {
  const state = {};
  const r = dispatchDiagnosis(state, "POST", repo + "pullrequestquery", query);
  assert.deepEqual(r.body, { results: [{}, {}] });
  assert.deepEqual(state, {});
  const event = { kind: "request", method: "POST", route: r.route, status: r.status, readOnly: r.readOnly, start: 1, end: 2, pid: 1 };
  const measure = (e: typeof event) => metrics([{ events: [e], stdoutBytes: 0, stderrBytes: 0, wallMs: 2 }]);
  assert.equal(measure(event).writes, 0);
  assert.equal(measure(event).apiCalls, 1);
  assert.equal(measure({ ...event, route: "pr-create" }).writes, 1);
  assert.throws(() => dispatchDiagnosis(state, "POST", repo + "pullrequests", query), /unexpected write/);
  assert.throws(() => dispatchDiagnosis(state, "POST", repo + "pullrequestquery", { queries: [] }), /unexpected PR query/);
  const wrong = { queries: [query.queries[0], { type: "commit", items: [...items, "28".padStart(40, "a"), "27".padStart(40, "a")] }] };
  assert.throws(() => dispatchDiagnosis(state, "POST", repo + "pullrequestquery", wrong), /unexpected PR query/);
  assert.throws(() => dispatchDiagnosis(state, "GET", change.replace("test-project", "other-project")), /foreign scope/);
});

it("one denied file list is observed and later retrievable, and the CLI log is literal text", () => {
  const state = { denyFirst: true };
  const first = dispatchDiagnosis(state, "GET", change);
  assert.equal(first.status, 403);
  assert.equal(first.injected, "first-file-list-denied");
  assert.equal(first.save, true);
  assert.deepEqual(dispatchDiagnosis(state, "GET", change).body, { changes: [{ item: { path: "/retention.sql" } }] });
  const log = dispatchDiagnosis(state, "GET", root + "build/builds/50/logs/2");
  assert.equal(log.text, true);
  assert.equal(log.body, "##[error]Unexpected invoice in retention.sql\n");
});
