import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { cachedFetch, newAdoCacheProcess, setAdoCacheMode } from "../src/lib/adoCache.js";
import { repoClient } from "../src/lib/context.js";
import { addTestRow, duration, evidenceFromBuild, threadUrl, type Evidence } from "../src/lib/prGold.js";
import { atCommit, recordedTests } from "../src/lib/prTestRows.js";
import { integrationCheck } from "../src/lib/prTldr.js";
import { ctxFor, fakeFetch, makeRepo, sh, tmp, write, type Route } from "./helpers.js";

const PR_BASE = "/ferron-org/test-project/_apis/git/repositories/test-repo/pullrequests/7";
const PR_URL = "https://dev.azure.com/ferron-org/test-project/_git/test-repo/pullrequest/7";

const EV: Evidence = { name: "ci #20261118.4", result: "pass", link: "https://dev.azure.com/ferron-org/test-project/_build/results?buildId=55", durationMs: 192_000, detail: "12/12 tests" };

function world(description: string, team = "language: en\n", extra: Route[] = [], head?: string) {
  const { dir } = makeRepo();
  write(dir, ".agents/skills/_shared/references/team.yaml", team);
  const patches: any[] = [];
  const posts: any[] = [];
  const routes: Route[] = [
    ...extra,
    { method: "PATCH", match: new RegExp(PR_BASE + "\\?"), respond: (c) => (patches.push(c.body), { body: { pullRequestId: 7, ...c.body } }) },
    { method: "POST", match: new RegExp(PR_BASE + "/threads\\?"), respond: (c) => (posts.push(c.body), { body: { id: 31 } }) },
    { match: new RegExp(PR_BASE + "\\?"), respond: () => ({ body: { pullRequestId: 7, status: "active", description, sourceRefName: "refs/heads/f", targetRefName: "refs/heads/main", lastMergeSourceCommit: head && { commitId: head } } }) },
  ];
  const http = fakeFetch(routes);
  const { ctx, lines, errs } = ctxFor(dir, http.fn);
  return { ctx, lines, errs, patches, posts, dir, calls: http.calls };
}

describe("duration", () => {
  it("compact", () => {
    expect(duration(5000)).toBe("5s");
    expect(duration(192_000)).toBe("3m 12s");
    expect(duration(3_900_000)).toBe("1h 5m");
    expect(duration(undefined)).toBe("-");
  });
});

describe("dpek pr comment", () => {
  it("posts a CLOSED thread with the title in bold and links it from the section", async () => {
    const w = world("## Summary\n\nWhy.\n\n## Resultaat\n\nGelukt.\n");
    expect(await main(["pr", "comment", "--pr", "7", "--title", "Looptijd per stap", "--text", "Stap A 3s, stap B 9s", "--closed", "--link-section", "Resultaat"], w.ctx)).toBe(0);
    expect(w.posts[0]).toEqual({ comments: [{ parentCommentId: 0, content: "**Looptijd per stap**\n\nStap A 3s, stap B 9s", commentType: 1 }], status: "closed" });
    const d = w.patches[0].description as string;
    expect(d).toContain(`## Resultaat\n\nGelukt.\n\nDetails: [Looptijd per stap](${PR_URL}?_a=overview&discussionId=31)`);
    expect(d).toContain("## Summary\n\nWhy.");
    expect(w.lines.join("\n")).toContain(`PR !7: closed thread 31 posted: ${threadUrl(PR_URL, 31)}`);
    expect(w.lines.join("\n")).toContain("linked from the 'Resultaat' section");
  });

  it("without --closed the thread stays active; without --link-section the description is untouched; --body-file works", async () => {
    const w = world("## Summary\n\nWhy.\n");
    const f = join(tmp("gold-"), "d.md");
    writeFileSync(f, "Lange uitleg met ë.\n", "utf8");
    expect(await main(["pr", "comment", "--pr", "7", "--title", "Detail", "--body-file", f, "--json"], w.ctx)).toBe(0);
    expect(w.posts[0].status).toBe("active");
    expect(w.posts[0].comments[0].content).toBe("**Detail**\n\nLange uitleg met ë.");
    expect(w.patches).toEqual([]);
    expect(JSON.parse(w.lines.join("\n"))).toMatchObject({ pr: 7, threadId: 31, status: "active", url: threadUrl(PR_URL, 31) });
  });

  it("needs a title and a text", async () => {
    const w = world("x");
    expect(await main(["pr", "comment", "--pr", "7", "--text", "x"], w.ctx)).toBe(1);
    expect(w.errs.join("\n")).toContain("--title");
    expect(await main(["pr", "comment", "--pr", "7", "--title", "t"], w.ctx)).toBe(1);
    expect(w.errs.join("\n")).toContain("--text");
  });
});

describe("addTestRow", () => {
  it("keeps criterion evidence even when it links to the same build", () => {
    const evidence = `| Change | Expected | Observation |\n|---|---|---|\n| Export | one row | [sample](${EV.link}) |`;
    const original = "## Verification\n\n" + evidence;
    const added = addTestRow(original, EV, "en").description;
    expect(added).toContain(evidence);
    expect(addTestRow(added, EV, "en").description).toBe(added);
  });

  it("replaces the template's placeholder row and keeps the rest of the table and the section", () => {
    const d = "## Summary\n\nWhy.\n\n## Tests\n\n| Test | Result |\n|---|---|\n| <test that was really run> | <pass or fail> |\n\nNot run: integration tests.\n";
    const r = addTestRow(d, EV, "en");
    expect(r.heading).toBe("Tests");
    expect(r.description).toContain(`| Test | Result |\n|---|---|\n| [ci #20261118.4](${EV.link}) | pass (12/12 tests) |`);
    expect(r.description).not.toContain("<test that was really run>");
    expect(r.description).toContain("Not run: integration tests.");
  });

  it("adds below real rows, fills link and duration columns, refreshes the same run instead of duplicating it", () => {
    const d = "## Functionele tests\n\n| Test | Resultaat | Link | Duur |\n|---|---|---|---|\n| handmatig | geslaagd | - | - |\n";
    const a = addTestRow(d, EV, "nl");
    expect(a.heading).toBe("Functionele tests");
    expect(a.description).toContain("| handmatig | geslaagd | - | - |");
    expect(a.description).toContain(`| ci #20261118.4 | geslaagd (12/12 tests) | [run](${EV.link}) | 3m 12s |`);
    const b = addTestRow(a.description, { ...EV, result: "fail", detail: undefined }, "nl");
    expect(b.replaced).toBe(true);
    expect(b.description.match(/ci #20261118\.4/g)).toHaveLength(1);
    expect(b.description).toContain("| ci #20261118.4 | mislukt | ");
  });

  it("no table yet: creates one and drops the honest 'not run yet' line; no tests section: adds one", () => {
    const a = addTestRow("## Summary\n\nWhy.\n\n## Tests\n\nNot run yet.\n", EV, "en");
    expect(a.description).toContain(`## Tests\n\n| Test | Result | Duration |\n|---|---|---|\n| [ci #20261118.4](${EV.link}) | pass (12/12 tests) | 3m 12s |`);
    expect(a.description).not.toContain("Not run yet.");
    const nl = addTestRow("## Samenvatting\n\nWaarom.\n\n## Tests\n\nNog niet uitgevoerd.\n", { ...EV, result: "partial" }, "nl");
    expect(nl.description).toContain("| Test | Resultaat | Duur |");
    expect(nl.description).toContain("deels geslaagd (12/12 tests)");
    expect(nl.description).not.toContain("Nog niet uitgevoerd");
    const none = addTestRow("## Summary\n\nWhy.\n", EV, "en");
    expect(none.description).toMatch(/## Tests\n\n\| Test \| Result \| Duration \|/);
  });

  it("a pipe in a name does not break the table", () => {
    const r = addTestRow("## Tests\n\nNot run yet.\n", { ...EV, name: "a|b" }, "en");
    expect(r.description).toContain("[a\\|b](");
  });

  it("refreshes a compact result with balanced URL parentheses without changing the displayed name", () => {
    const ev = { ...EV, link: "https://example.invalid/reports/Orders_(daily)", commit: null };
    const first = addTestRow("## Tests\n\nNot run yet.\n", ev, "en");
    const again = addTestRow(first.description, ev, "en");
    expect(again.replaced).toBe(true);
    expect(again.description).toBe(first.description);
    expect(recordedTests(again.description)).toEqual([{ name: ev.name, result: "pass", link: ev.link, unit: false, commit: null }]);
  });

  it.each([
    ["en", "Not run yet.", "pass"],
    ["nl", "| Test | Resultaat |\n|---|---|", "partial"],
    ["en", "| Link | Result |\n|---|---|", "pass"],
    ["en", "| Test | Result | Evidence |\n|---|---|---|", "fail"],
  ] as const)("keeps the compact source, verdict and a single detail link on refresh (%s, %s)", (lang, body, result) => {
    const details = threadUrl(PR_URL, 31);
    const commit = "b".repeat(40);
    const test = { ...EV, result, commit };
    const first = addTestRow("## Tests\n\n" + body, test, lang);
    const linked = addTestRow(first.description, { ...test, details }, lang);
    expect(linked.replaced).toBe(true);
    expect(linked.description).toContain(`](${EV.link})${atCommit(commit)}`);
    expect(linked.description.split(`[details](${details})`)).toHaveLength(2);
    expect(recordedTests(linked.description)).toEqual([
      { name: EV.name, result, run: 55, link: EV.link, commit: commit.slice(0, 10), unit: false },
    ]);
    for (const ev of [{ ...test, details }, test]) {
      const again = addTestRow(linked.description, ev, lang);
      expect(again.replaced).toBe(true);
      expect(again.description).toBe(linked.description);
    }
  });

  it("refreshes the marked URL in place while preserving a report before it and the author note after it", () => {
    const note = "[report](https://example.invalid/reports/Orders_(daily))";
    const prior = `${note} · **[run](${EV.link})**${atCommit(null)} · reviewer note`;
    const text = `## Tests\n\n| Test | Result | Evidence |\n|---|---|---|\n| ${EV.name} | pass | ${prior} |`;
    const sha = "a".repeat(40);
    const updated = addTestRow(text, { ...EV, commit: sha }, "en");
    expect(updated.replaced).toBe(true);
    expect(updated.description).toContain(prior.replace(atCommit(null), atCommit(sha)));
    expect(recordedTests(updated.description)).toMatchObject([{ run: 55, link: EV.link, commit: sha.slice(0, 10) }]);
  });

  it.each([["red", "failed"], ["⚠️ incomplete", "failed"], ["see the log", "waiting"]])(
    "keeps the meaning of the handwritten result '%s' when adding observation columns", (status, state) => {
      const old = `## Tests\n\n| Test | Result | Evidence |\n|---|---|---|\n| Manual | ${status} | [report](https://example.invalid/a) |`;
      const ev = { ...EV, checked: "Export", actual: "2 rows", commit: "a".repeat(40) };
      const updated = addTestRow(old, ev, "en");
      expect(updated.description).toContain(status);
      expect(recordedTests(updated.description)[0]).toEqual(recordedTests(old)[0]);
      expect(integrationCheck(updated.description, false, "en", ev.commit)?.state).toBe(state);
      expect(addTestRow(updated.description, ev, "en").description).toBe(updated.description);
    },
  );

  it.each([true, false])("preserves the marked source in the test name when adding its secondary link (compact %s)", compact => {
    const name = `[Export](https://example.invalid/a)${atCommit(null)}`;
    const old = `## Tests\n\n| Test | Result | Evidence |\n|---|---|---|\n| ${name} | pass | [report](${EV.link}) |`;
    const ev = { ...EV, name: "Export", commit: "a".repeat(40), ...(compact ? {} : { checked: "Export", actual: "2 rows" }) };
    const updated = addTestRow(old, ev, "en");
    expect(updated.replaced).toBe(false);
    expect(updated.description).toContain(name);
    expect(updated.description).toContain(`[report](${EV.link})`);
    expect(recordedTests(updated.description)).toMatchObject([
      { link: "https://example.invalid/a", commit: null }, { link: EV.link, commit: "a".repeat(10) },
    ]);
    expect(addTestRow(updated.description, ev, "en").description).toBe(updated.description);
  });

  it("refreshes a functional test whose title also contains a link, leaving the title intact", () => {
    const checked = "Open [report](https://example.invalid/a)";
    const ev = { ...EV, checked, actual: "2 rows", autoName: true, commit: "a".repeat(40) };
    const first = addTestRow("## Tests\n\nNot run yet.", ev, "en");
    const again = addTestRow(first.description, ev, "en");
    expect(again.replaced).toBe(true);
    expect(again.description).toBe(first.description);
    expect(again.description).toContain(checked);
    expect(recordedTests(again.description)).toMatchObject([{ link: EV.link, commit: "a".repeat(10) }]);
  });
});

describe("dpek pr tests add", () => {
  const build = (over: object = {}) => ({
    id: 55,
    buildNumber: "20261118.4",
    status: "completed",
    result: "succeeded",
    startTime: "2026-11-18T10:00:00Z",
    finishTime: "2026-11-18T10:03:12Z",
    definition: { name: "ci" },
    _links: { web: { href: "https://dev.azure.com/ferron-org/test-project/_build/results?buildId=55" } },
    ...over,
  });
  const buildRoutes = (b: object, runs: object[] = [{ totalTests: 12, passedTests: 12 }]): Route[] => [
    { match: /_apis\/build\/builds\/55\?/, respond: () => ({ body: b }) },
    { match: /_apis\/test\/runs\?/, respond: () => ({ body: { value: runs } }) },
  ];
  const D = "## Summary\n\nWhy.\n\n## Tests\n\nNot run yet.\n";

  it.each([
    "from-run", "from-robot", "from-fabric-job", "link", "details-file", "name", "result", "checked", "expected", "actual", "criterion",
  ])("rejects a second --%s before reading the PR or publishing any test", async key => {
    const w = world(D, "language: en\n", buildRoutes(build()));
    const args = ["pr", "tests", "add", "--pr", "7", "--as-is", "--yes-comment"];
    if (!["from-run", "from-robot", "from-fabric-job", "link"].includes(key)) args.push("--from-run", "55");
    const values: Record<string, [string, string]> = {
      "from-run": ["56", "55"], "from-robot": ["56", "55"], "from-fabric-job": ["a/b/c", "d/e/f"],
      link: ["https://example.org/1", "https://example.org/2"], result: ["fail", "pass"],
    };
    if (key === "link") args.push("--name", "Order counts");
    const [a, b] = values[key] ?? ["First", "Second"];
    expect(await main([...args, `--${key}`, a, `--${key}=${b}`], w.ctx)).toBe(1);
    expect(w.errs.join("\n")).toContain(`--${key} just once`);
    expect(w.calls).toEqual([]);
  });

  it.each([
    ["--pr=7", "--pr", "8"], ["--pr="], ["--from-run="], ["--from-robot= "], ["--from-fabric-job="],
    ["--link="], ["--details-file="], ["7"], ["--", "--pr", "8"],
  ])("stops a missing value or ambiguous target before selecting a PR (%s)", async (...extra) => {
    const w = world(D, "language: en\n", buildRoutes(build()));
    const args = ["pr", "tests", "add", "--as-is"];
    if (!extra[0].startsWith("--pr")) args.push("--pr", "7");
    if (!extra[0].startsWith("--from-run")) args.push("--from-run", "55");
    expect(await main([...args, ...extra], w.ctx)).toBe(1);
    expect(w.errs.join("\n")).toMatch(/empty --|pass --pr just once|unexpected argument/i);
    expect(w.calls).toEqual([]);
  });

  function implicitTest() {
    const active = { pullRequestId: 7, status: "active", sourceRefName: "refs/heads/f", targetRefName: "refs/heads/main" };
    const w = world(D, "language: en\n", [
      { match: /pullrequests\?.*searchCriteria/, respond: () => ({ body: { value: [active] } }) },
      ...buildRoutes(build()),
    ]);
    sh(w.dir, ["switch", "-c", "f"]);
    return { ...w, args: ["pr", "tests", "add", "--from-run", "55", "--checked", "Export", "--actual", "2 rows"] };
  }

  it("still accepts a test for the one active PR on this branch", async () => {
    const w = implicitTest();
    expect(await main(w.args, w.ctx), w.errs.join("\n")).toBe(0);
    expect(w.patches).toHaveLength(1);
    expect(w.patches[0].description).toContain("2 rows");
  });

  it.each([
    ["--branch", "another"], ["--repo", "other"], ["--repo=other"], ["--status", "completed"],
    ["--to", "9"], ["--from=8"], ["--mine"], ["--write"], ["--closed"], ["--title", "details"],
  ])("rejects an unrelated option before selecting or changing a PR (%s)", async (...other) => {
    const w = implicitTest();
    expect(await main([...w.args, ...other], w.ctx)).toBe(1);
    expect(w.errs.join("\n")).toContain(other[0].split("=")[0]);
    expect(w.calls).toEqual([]);
  });

  it("allows evidence text to mention an option without treating it as another source", async () => {
    const w = world(D, "language: en\n", buildRoutes(build()));
    const code = await main(["pr", "tests", "add", "--pr=7", "--from-run=55",
      "--checked", "Export with --from-run in a label", "--actual=Two rows labeled --checked"], w.ctx);
    expect(code).toBe(0);
    expect(w.patches).toHaveLength(1);
    expect(w.patches[0].description).toContain("Two rows labeled --checked");
  });

  function withDetails(change: (read: number) => object = () => ({}), pages?: Route["respond"], extra: Route[] = []) {
    let reads = 0;
    const threads: object[] = [];
    const pr = {
      pullRequestId: 7, status: "active", description: D, sourceRefName: "refs/heads/f", targetRefName: "refs/heads/main",
      repository: { id: "repo-a", name: "test-repo", project: { id: "project-a", name: "test-project" } },
      lastMergeSourceCommit: { commitId: "a".repeat(40) },
    };
    const w = world(D, "language: en\n", [
      ...extra,
      ...buildRoutes(build()),
      { match: /pullrequests\/7\?/, respond: () => ({ body: { ...pr, ...change(++reads) } }) },
      { match: /pullrequests\/7\/threads\?/, respond: pages ?? (() => ({ body: { value: threads } })) },
    ]);
    const file = join(w.dir, "proof.md");
    writeFileSync(file, "Order 42.");
    const row = ["pr", "tests", "add", "--pr", "7", "--from-run", "55", "--checked", "Export orders", "--actual", "2 rows"];
    const run = (details = true) => main(details ? [...row, "--details-file", file, "--yes-comment"] : row, w.ctx);
    return { ...w, threads, run };
  }

  const goodCount = { totalTests: 12, passedTests: 12 };
  it.each([
    { why: "another page", headers: { "x-ms-continuationtoken": "more" } },
    { why: "range header", headers: { "content-range": "items 0-0/2" } },
    { why: "partial response", status: 206 },
    { why: "missing run", data: { count: 2, value: [goodCount] } },
    { why: "page token in data", data: { continuationToken: "more", value: [goodCount] } },
    { why: "missing counts", data: { value: [goodCount, {}] } },
    { why: "unknown passes", data: { value: [goodCount, { totalTests: 3 }] } },
    { why: "too many passes", data: { value: [{ totalTests: 2, passedTests: 3 }] } },
    { why: "negative passes", data: { value: [{ totalTests: 1, passedTests: -1 }] } },
    { why: "string counts", data: { value: [{ totalTests: "2", passedTests: 2 }] } },
    { why: "unfinished tests", data: { value: [{ ...goodCount, state: "InProgress" }] } },
    { why: "count overflow", data: { value: [goodCount, { totalTests: Number.MAX_SAFE_INTEGER, passedTests: 0 }] } },
  ] satisfies { why: string; headers?: Record<string, string>; status?: number; data?: unknown }[])(
    "keeps the build without claiming complete test counts for $why", async sample => {
      const result: { headers?: Record<string, string>; status?: number; data?: unknown } = sample;
      const routes = buildRoutes(build());
      routes[1].respond = () => ({ status: result.status, headers: result.headers, body: result.data ?? { value: [goodCount] } });
      const w = world(D, "language: en\n", routes);
      const ev = await evidenceFromBuild(repoClient(w.ctx).client, 55, "");
      expect(ev).toMatchObject({ link: EV.link, result: "pass" });
      expect(ev.detail).toBeUndefined();
      expect(w.calls).toHaveLength(2);
    });

  it("counts completed test runs once, including runs with zero passes", async () => {
    const w = world(D, "language: en\n", buildRoutes(build(), [goodCount, { totalTests: 1, passedTests: 0, state: "Completed" }]));
    expect((await evidenceFromBuild(repoClient(w.ctx).client, 55, "")).detail).toBe("12/13 tests");
    expect(w.calls).toHaveLength(2);
  });

  it("retains a build refusal and its status even with a continuation header", async () => {
    const routes = buildRoutes(build());
    routes[0].respond = () => ({ status: 403, headers: { "x-ms-continuationtoken": "more" }, text: "build denied" });
    const w = world(D, "language: en\n", routes);
    await expect(evidenceFromBuild(repoClient(w.ctx).client, 55, "")).rejects.toMatchObject({
      status: 403, message: expect.stringContaining("build denied"),
    });
    expect(w.calls).toHaveLength(1);
  });

  it.each(["1", "2"])("rejects a partial build before collecting counts at DPEK_PARALLEL=%s", async parallel => {
    const routes = buildRoutes(build());
    routes[0].respond = () => ({ body: build(), status: 206 });
    const w = world(D, "language: en\n", routes);
    w.ctx.env.DPEK_PARALLEL = parallel;
    const code = await main(["pr", "tests", "add", "--pr", "7", "--from-run", "55", "--checked", "Export orders", "--actual", "2 rows"], w.ctx);
    expect(code).toBe(1);
    expect(w.errs.join("\n")).toContain("complete response");
    expect(w.calls).toHaveLength(2);
    expect(w.patches).toEqual([]);
  });

  it("leaves an identical row untouched without skipping a changed row", async () => {
    const w = withDetails(() => w.patches.length ? { description: w.patches.at(-1).description } : {});
    const args = ["pr", "tests", "add", "--pr", "7", "--from-run", "55", "--checked", "Export", "--actual"];
    for (const seen of ["2 rows", "2 rows", "3 rows"]) expect(await main([...args, seen], w.ctx), w.errs.join("\n")).toBe(0);
    expect(w.patches).toHaveLength(2);
    expect(w.patches[0].description).toContain("2 rows");
    expect(w.patches[1].description).toContain("3 rows");
  });

  function observe(w: ReturnType<typeof world>, parallel: string, delayed: string) {
    const fetch = w.ctx.fetch;
    const events: string[] = [];
    let active = 0, peak = 0;
    w.ctx.env.DPEK_PARALLEL = parallel;
    w.ctx.env.DPEK_ADO_CACHE = "0";
    w.ctx.fetch = async (input, init) => {
      const step = `${init?.method ?? "GET"} ${new URL(String(input)).pathname.split("/").at(-1)}`;
      events.push("+" + step);
      peak = Math.max(peak, ++active);
      try {
        if (step === delayed) await new Promise<void>(resolve => setImmediate(resolve));
        return await fetch(input, init);
      } finally {
        events.push("-" + step);
        active--;
      }
    };
    return { events, peak: () => peak, pending: () => active };
  }

  it.each([
    ["1", "7", "--from-run", "GET 7"], ["2", "!7", "--from-run", "GET 7"], ["15", PR_URL, "--from-robot", "GET 55"],
  ])("overlaps only the initial reads at DPEK_PARALLEL=%s", async (parallel, pr, source, delayed) => {
    const w = withDetails();
    const seen = observe(w, parallel, delayed);
    const args = ["pr", "tests", "add", "--pr", pr, source, "55", "--checked", "Export orders", "--actual", "2 rows"];
    expect(await main(args, w.ctx), w.errs.join("\n")).toBe(0);
    expect(seen.peak()).toBe(parallel === "1" ? 1 : 2);
    expect(seen.pending()).toBe(0);
    if (parallel === "1") expect(seen.events.slice(0, 4)).toEqual(["+GET 7", "-GET 7", "+GET 55", "-GET 55"]);
    else {
      expect(seen.events.slice(0, 2).sort()).toEqual(["+GET 55", "+GET 7"]);
      expect(seen.events.slice(2, 4).sort()).toEqual(["-GET 55", "-GET 7"]);
    }
    expect(seen.events.slice(4)).toEqual(["+GET runs", "-GET runs", "+GET 7", "-GET 7", "+PATCH 7", "-PATCH 7"]);
    expect(w.patches[0].description).toContain(EV.link);
  });

  it.each([
    ["1", "--from-run", "still inProgress"], ["2", "--from-run", "build denied"],
    ["1", "--from-robot", "build denied"], ["2", "--from-robot", "still inProgress"],
  ])("ignores cached success and counts at DPEK_PARALLEL=%s for %s (%s)", async (parallel, source, error) => {
    const counts = [{ totalTests: 12, passedTests: 12 }];
    const routes = buildRoutes(build(), counts);
    const finished = routes[0].respond;
    const w = world(D, "language: en\n", routes, "a".repeat(40));
    w.ctx.env.DPEK_PARALLEL = parallel;
    if (source === "--from-robot") w.ctx.batch = "run"; // build after PR selection, even at parallelism 2
    setAdoCacheMode("all");
    w.ctx.fetch = cachedFetch(w.ctx.fetch, w.ctx.env, () => 1);
    const read = () => evidenceFromBuild(repoClient(w.ctx).client, 55, "");
    expect(await read()).toMatchObject({ result: "pass", detail: "12/12 tests" });
    newAdoCacheProcess();
    w.calls.length = 0;
    routes[0].respond = () => error === "build denied"
      ? { status: 403, body: { message: error } }
      : { body: build({ status: "inProgress", result: undefined }) };
    counts[0] = { totalTests: 15, passedTests: 15 };
    // An ordinary read still sees the previous process's answers for both URLs.
    expect(await read()).toMatchObject({ result: "pass", detail: "12/12 tests" });
    expect(w.calls).toEqual([]);

    const args = ["pr", "tests", "add", "--pr", "7", "--as-is", source, "55"];
    expect(await main(args, w.ctx)).toBe(1);
    expect(w.errs.join("\n")).toContain(error);
    expect(w.calls.map(c => c.method)).toEqual(["GET", "GET"]);
    expect(w.calls.filter(c => routes[0].match.test(c.url))).toHaveLength(1);

    newAdoCacheProcess();
    w.calls.length = 0;
    routes[0].respond = finished;
    expect(await main(args, w.ctx), w.errs.join("\n")).toBe(0);
    expect(w.calls.map(c => c.method)).toEqual(["GET", "GET", "GET", "GET", "PATCH"]);
    for (const route of routes) expect(w.calls.filter(c => route.match.test(c.url))).toHaveLength(1);
    expect(w.patches[0].description).toContain("pass (15/15 tests)");
  });

  it.each(["GET 55", "GET 7"])("drains both denied reads and reports the PR failure first when delaying %s", async delayed => {
    const w = withDetails(undefined, undefined, [
      { match: /pullrequests\/7\?/, respond: () => ({ status: 403, body: { message: "PR denied" } }) },
      { match: /builds\/55\?/, respond: () => ({ status: 403, body: { message: "build denied" } }) },
    ]);
    const seen = observe(w, "2", delayed);
    expect(await w.run()).toBe(1);
    expect(seen.pending()).toBe(0);
    expect(seen.peak()).toBe(2);
    expect(w.calls.map(c => c.method)).toEqual(["GET", "GET"]);
    expect(w.errs.join("\n")).toContain("PR denied");
    expect(w.errs.join("\n")).not.toContain("build denied");
  });

  it("keeps a closed PR error ahead of a build error and starts no dependent calls", async () => {
    const w = withDetails(() => ({ status: "completed" }), undefined, [
      { match: /builds\/55\?/, respond: () => ({ status: 403, body: { message: "build denied" } }) },
    ]);
    const seen = observe(w, "2", "GET 7");
    expect(await w.run()).toBe(1);
    expect(seen.pending()).toBe(0);
    expect(w.errs.join("\n")).toContain("cannot verify the same active PR");
    expect(w.calls.map(c => c.method)).toEqual(["GET", "GET"]);
  });

  it("reports a denied build after confirming the PR and leaves no pending reads or writes", async () => {
    const w = withDetails(undefined, undefined, [
      { match: /builds\/55\?/, respond: () => ({ status: 403, body: { message: "build denied" } }) },
    ]);
    const seen = observe(w, "2", "GET 7");
    expect(await w.run()).toBe(1);
    expect(seen.pending()).toBe(0);
    expect(w.errs.join("\n")).toContain("build denied");
    expect(w.calls.map(c => c.method)).toEqual(["GET", "GET"]);
  });

  it.each(["batch", "allRepos"])("does not start a build read for a refused PR inside %s", async mode => {
    const w = withDetails(() => ({ pullRequestId: 8 }));
    if (mode === "batch") w.ctx.batch = "run";
    else w.ctx.allRepos = {};
    expect(await w.run(false)).toBe(1);
    expect(w.calls.map(c => new URL(c.url).pathname)).toEqual([PR_BASE]);
  });

  it("rejects foreign PRs locally and never prefetches invalid run numbers or an implicit selection", async () => {
    const w = world(D, "language: en\n", [{ match: /pullrequests\?/, respond: () => ({ body: { value: [] } }) }]);
    const args = ["pr", "tests", "add", "--as-is", "--from-run"];
    for (const pr of ["0", "7,8", PR_URL.replace("ferron-org", "other-org"), PR_URL.replace("test-repo", "other-repo")])
      expect(await main([...args, "55", "--pr", pr], w.ctx)).toBe(1);
    expect(w.calls).toEqual([]);
    for (const run of ["0", "-1", "9007199254740992", EV.link])
      expect(await main([...args, run, "--pr", "7"], w.ctx)).not.toBe(0);
    expect(await main([...args, "55"], w.ctx)).toBe(1);
    expect(w.calls.every(c => c.method === "GET" && c.url.includes("/pullrequests"))).toBe(true);
  });

  it("refuses a closed PR before retrieving evidence in serial mode and keeps the ordinary row at two PR reads", async () => {
    const closed = withDetails(() => ({ status: "completed" }));
    closed.ctx.env.DPEK_PARALLEL = "1";
    expect(await closed.run()).toBe(1);
    expect(closed.calls.map(c => c.method)).toEqual(["GET"]);
    const ordinary = withDetails();
    expect(await ordinary.run(false)).toBe(0);
    expect(ordinary.calls.map(c => c.method)).toEqual(["GET", "GET", "GET", "GET", "PATCH"]);
    expect(ordinary.calls.some(c => c.url.includes("/threads"))).toBe(false);
  });

  it.each([
    { status: "active" }, { comments: [{ content: "Someone else's observation" }] }, { comments: [] },
    { isDeleted: true }, { threadContext: { filePath: "/other.py" } },
  ])("leaves a contradictory detail receipt unlinked after one POST (%j)", async change => {
    const w = withDetails(undefined, undefined, [{
      method: "POST", match: /pullrequests\/7\/threads\?/, respond: c => ({ body: { id: 31, ...c.body, ...change } }),
    }]);
    expect(await w.run()).toBe(1);
    expect(w.calls.filter(c => c.method !== "GET").map(c => c.method)).toEqual(["POST"]);
    expect(w.errs.join("\n")).toMatch(/comment may already be posted.*Inspect the PR.*No link was written/);
    expect(w.errs.join("\n")).toContain(`--pr "${PR_URL}"`);
    expect(w.lines).toEqual([]);
  });

  it.each([
    { status: "completed" }, { pullRequestId: 8 }, { sourceRefName: "refs/heads/another" }, { targetRefName: "refs/heads/another" },
    { forkSource: {} }, { repository: { id: "repo-b", name: "test-repo" } }, { repository: { id: "repo-a", project: { id: "project-b" } } },
    { lastMergeSourceCommit: { commitId: "b".repeat(40) } },
    null,
  ])("checks the PR after a single test row write, including a lost response (%j)", async change => {
    const source = "refs/heads/f", head = "a".repeat(40);
    for (const lost of [false, true]) {
      let description = "";
      const w = withDetails(n => n === 3 ? { description, ...change } : {}, undefined, [
        ...buildRoutes(build({ sourceBranch: source, sourceVersion: head, repository: { id: "repo-a", name: "test-repo" } })),
        { match: /\/refs\?/, respond: () => ({ body: { value: [{ name: source, objectId: head }] } }) },
        { method: "PATCH", match: /pullrequests\/7\?/, respond: c => {
          description = c.body.description;
          if (lost) throw new TypeError("fetch failed");
          return { body: { pullRequestId: 7, description, ...change } };
        } },
      ]);
      expect(await w.run(false), w.errs.join("\n")).toBe(change ? 1 : 0);
      expect(description).toContain("✅ integration test (run 55)");
      expect(w.calls.map(c => c.method)).toEqual(["GET", "GET", "GET", "GET", "GET", "PATCH", ...(lost ? ["GET"] : [])]);
      if (change) {
        expect(w.lines).toEqual([]);
        expect(w.errs.join("\n")).toContain("test row may already be saved");
        expect(w.errs.join("\n")).not.toMatch(/nothing written|test row not written/i);
      }
    }
  });

  it.each([
    { status: "abandoned" }, { pullRequestId: 9 }, { targetRefName: "refs/heads/other" }, { sourceRefName: "refs/heads/other" },
    { repository: { id: "repo-b", name: "test-repo", project: { id: "project-a" } } },
    { repository: { id: "repo-a", project: { id: "project-b" } } }, { lastMergeSourceCommit: { commitId: "b".repeat(40) } },
  ])("stops a redirected detail before the POST or before linking it (%j)", async change => {
    for (const at of [2, 3]) {
      const w = withDetails(n => n === at ? change : {});
      expect(await w.run()).toBe(1);
      expect(w.calls.filter(c => c.method !== "GET").map(c => c.method)).toEqual(at === 2 ? [] : ["POST"]);
      expect(w.errs.join("\n")).toContain("Test row not written");
      if (at === 3) expect(w.errs.join("\n")).toContain(threadUrl(PR_URL, 31));
    }
  });

  it("reuses the one confirmed detail after an interrupted update and preserves edits from the latest read", async () => {
    const w = withDetails(n => n === 3 ? { status: "completed" } : n >= 5 ? { description: D + "\n## Notes\n\nKeep this." } : {});
    expect(await w.run()).toBe(1);
    expect(w.posts).toHaveLength(1);
    w.threads.push({ id: 31, ...w.posts[0] });
    expect(await w.run()).toBe(0);
    expect(w.posts).toHaveLength(1);
    expect(w.patches).toHaveLength(1);
    expect(w.patches[0].description).toContain(threadUrl(PR_URL, 31));
    expect(w.patches[0].description).toContain("Keep this.");
    expect(w.calls.filter(c => /pullrequests\/7\?/.test(c.url) && c.method === "GET")).toHaveLength(5);
  });

  it("uses the description returned after posting and skips both writes when the same evidence is already linked", async () => {
    let description = D + "\n## Notes\n\nAdded during the POST.";
    const w = withDetails(n => n >= 3 ? { description } : {});
    expect(await w.run()).toBe(0);
    expect(w.calls.map(c => c.method)).toEqual(["GET", "GET", "GET", "GET", "GET", "POST", "GET", "PATCH"]);
    expect(w.patches[0].description).toContain("Added during the POST.");
    description = w.patches[0].description;
    w.threads.push({ id: 31, ...w.posts[0] });
    expect(await w.run()).toBe(0);
    expect(w.posts).toHaveLength(1);
    expect(w.patches).toHaveLength(1);
  });

  it("checks all pages for a prior detail and refuses an ambiguous match", async () => {
    const prior = { id: 21, status: "closed", comments: [{ content: `**Test: ${EV.name}**\n\nOrder 42.` }] };
    const w = withDetails(undefined, c => new URL(c.url).searchParams.get("continuationToken") === "next"
      ? { body: { value: [prior] } }
      : { body: { value: [] }, headers: { "x-ms-continuationtoken": "next" } });
    expect(await w.run()).toBe(0);
    expect(w.posts).toEqual([]);
    expect(w.patches[0].description).toContain(threadUrl(PR_URL, 21));
    const ambiguous = withDetails();
    ambiguous.threads.push(prior, { ...prior, id: 22 });
    expect(await ambiguous.run()).toBe(1);
    expect(ambiguous.calls.every(c => c.method === "GET")).toBe(true);
  });

  it("does not turn approval of the detail into an automatic overflow publication", async () => {
    const w = withDetails(() => ({ description: D + "\n## Notes\n\n" + "x".repeat(3900) }));
    expect(await w.run()).not.toBe(0);
    expect(w.errs.join("\n")).toContain("--yes-comment");
    expect(w.calls.filter(c => c.method !== "GET").map(c => c.method)).toEqual(["POST"]);
  });

  it.each([
    { id: 56 }, { id: undefined },
    ...[EV.link.replace("55", "56"), EV.link + "&BUILDID=56", EV.link.replace("test-project", "other-project"),
      EV.link.replace("ferron-org", "other-org"), EV.link.replace("dev.azure.com", "example.invalid")].map(href => ({ _links: { web: { href } } })),
  ])("rejects a contradictory build identity before reading test counts or writing evidence (%j)", async over => {
    const w = world(D, "language: en\n", buildRoutes(build(over)));
    const details = join(w.dir, "proof.md");
    writeFileSync(details, "Order 42.");
    expect(await main(["pr", "tests", "add", "--pr", "7", "--as-is", "--from-run", "55", "--details-file", details, "--yes-comment"], w.ctx)).toBe(1);
    expect(w.calls.some(c => /\/build\/builds\/55\?/.test(c.url))).toBe(true);
    expect(w.calls.some(c => /\/test\/runs\?/.test(c.url))).toBe(false);
    expect(w.calls.every(c => c.method === "GET")).toBe(true);
  });

  it("accepts the project UUID from the addressed PR and refuses a different build project UUID", async () => {
    const project = { id: "22222222-2222-2222-2222-222222222222", name: "test-project" };
    const pr: Route = { match: new RegExp(PR_BASE + "\\?"), respond: () => ({ body: {
      pullRequestId: 7, status: "active", description: D, sourceRefName: "refs/heads/f", targetRefName: "refs/heads/main",
      repository: { name: "test-repo", project },
    } }) };
    const href = EV.link.replace("test-project", project.id);
    for (const id of [project.id, "33333333-3333-3333-3333-333333333333"]) {
      const w = world(D, "language: en\n", [pr, ...buildRoutes(build({ project: { id }, _links: { web: { href } } }))]);
      const code = await main(["pr", "tests", "add", "--pr", "7", "--as-is", "--from-robot", "55"], w.ctx);
      if (id === project.id) {
        expect(code, w.errs.join("\n")).toBe(0);
        expect(recordedTests(w.patches[0].description)).toMatchObject([{ link: href, run: 55 }]);
      } else {
        expect(code).toBe(1);
        expect(w.patches).toEqual([]);
      }
    }
  });

  it("--from-run: the real result, link, duration and test counts become one row", async () => {
    const w = world(D, "language: en\n", buildRoutes(build()));
    expect(await main(["pr", "tests", "add", "--pr", "7", "--as-is", "--from-run", "55"], w.ctx)).toBe(0);
    expect(w.patches[0].description).toContain(`| [ci #20261118.4](${EV.link})<!-- dpek:at unknown --> | pass (12/12 tests) | 3m 12s |`);
    expect(w.patches[0].description).toContain("⏳ integration test commit unknown");
    expect(w.lines.join("\n")).toContain("test row added in 'Tests': ci #20261118.4: pass (12/12 tests), 3m 12s");
  });

  it("a unit-test or lint row is refused with what to do (only functional tests in the PR); --unit when the user asks", async () => {
    for (const checked of ["pytest of the export module", "ruff and mypy clean", "unit tests orders"]) {
      const w = world(D, "language: en\n", buildRoutes(build()));
      expect(await main(["pr", "tests", "add", "--pr", "7", "--from-run", "55", "--checked", checked, "--actual", "all green"], w.ctx)).toBe(1);
      expect(w.errs.join("\n")).toContain("is a unit-test or lint run: the PR's test table holds only functional tests");
      expect(w.patches).toEqual([]);
    }
    const u = world(D, "language: en\n", buildRoutes(build()));
    expect(await main(["pr", "tests", "add", "--pr", "7", "--from-run", "55", "--checked", "pytest of the export module", "--actual", "12/12", "--unit"], u.ctx)).toBe(0);
    // a functional test with the same run passes
    const fn = world(D, "language: en\n", buildRoutes(build()));
    expect(await main(["pr", "tests", "add", "--pr", "7", "--from-run", "55", "--checked", "orders export for 2 days in the feature workspace", "--actual", "2 files, 1,204 rows"], fn.ctx)).toBe(0);
  });

  it("reports what the scenario proved even when a different pipeline step failed", async () => {
    const w = world(D, "language: en\n", buildRoutes(build({ result: "failed" }), []));
    const args = ["pr", "tests", "add", "--pr", "7", "--from-run", "55", "--checked", "Run sync twice with unchanged input", "--actual", "0 new commits", "--result", "pass"];
    expect(await main(args, w.ctx)).toBe(0);
    const description = w.patches[0].description;
    expect(description).toContain("| Functional test | Observed result | Evidence |");
    expect(description).toContain("| Run sync twice with unchanged input | ✅ 0 new commits · Full run (fail) |");
    expect(description).toContain(`[Run 55](${EV.link})`);
    expect(description).toContain(`[Logs](${EV.link}&view=logs)`);
    expect(description).not.toContain("3m 12s");
  });

  it("a failed run is recorded as fail; a still running run is refused; --name renames; --from-robot labels it", async () => {
    const f = world(D, "language: en\n", buildRoutes(build({ result: "failed" }), []));
    await main(["pr", "tests", "add", "--pr", "7", "--as-is", "--from-run", "55", "--name", "orders suite"], f.ctx);
    expect(f.patches[0].description).toContain("| [orders suite](");
    expect(f.patches[0].description).toContain("| fail | ");
    const r = world(D, "language: en\n", buildRoutes(build({ status: "inProgress", result: undefined })));
    expect(await main(["pr", "tests", "add", "--pr", "7", "--as-is", "--from-run", "55"], r.ctx)).toBe(1);
    expect(r.errs.join("\n")).toContain("still inProgress");
    expect(r.patches).toEqual([]);
    const robot = world(D, "language: nl\npullRequest:\n  language: nl\n", buildRoutes(build()));
    await main(["pr", "tests", "add", "--pr", "7", "--as-is", "--from-robot", "55"], robot.ctx);
    expect(robot.patches[0].description).toContain("[Robot ci #20261118.4](");
    expect(robot.patches[0].description).toContain("geslaagd");
  });

  it("--from-fabric-job: workspace/item/job from the Fabric API (Completed -> pass, Failed -> fail with the error code)", async () => {
    const fabric = (status: string, extra: object = {}): Route[] => [
      { match: /api\.fabric\.microsoft\.com\/v1\/workspaces$/, respond: () => ({ body: { value: [{ id: "ws-1", displayName: "dpek-test-dev-x" }] } }) },
      { match: /api\.fabric\.microsoft\.com\/v1\/workspaces\/ws-1\/items$/, respond: () => ({ body: { value: [{ id: "it-1", displayName: "nb_ok", type: "Notebook" }] } }) },
      { match: /jobs\/instances\/job-123456789$/, respond: () => ({ body: { id: "job-123456789", status, startTimeUtc: "2026-11-18T10:00:00", endTimeUtc: "2026-11-18T10:00:12", ...extra } }) },
    ];
    const ok = world(D, "language: en\n", fabric("Completed"), "a".repeat(40));
    ok.ctx.env.DPEK_FABRIC_TOKEN = "t";
    expect(await main(["pr", "tests", "add", "--pr", "7", "--as-is", "--from-fabric-job", "dpek-test-dev-x/nb_ok/job-123456789"], ok.ctx)).toBe(0);
    expect(ok.patches[0].description).toContain("Fabric Notebook nb_ok");
    expect(ok.patches[0].description).toContain("pass (dpek-test-dev-x, job job-1234) | 12s |");
    expect(ok.patches[0].description).toContain("⏳ integration test commit unknown");
    expect(recordedTests(ok.patches[0].description)).toMatchObject([{ commit: null, result: "pass" }]);
    const bad = world(D, "language: en\n", fabric("Failed", { failureReason: { errorCode: "SparkJobFailed" } }));
    bad.ctx.env.DPEK_FABRIC_TOKEN = "t";
    await main(["pr", "tests", "add", "--pr", "7", "--as-is", "--from-fabric-job", "dpek-test-dev-x/nb_ok/job-123456789"], bad.ctx);
    expect(bad.patches[0].description).toContain("fail (dpek-test-dev-x, job job-1234, SparkJobFailed)");
    const running = world(D, "language: en\n", fabric("InProgress"));
    running.ctx.env.DPEK_FABRIC_TOKEN = "t";
    expect(await main(["pr", "tests", "add", "--pr", "7", "--as-is", "--from-fabric-job", "dpek-test-dev-x/nb_ok/job-123456789"], running.ctx)).toBe(1);
    expect(running.errs.join("\n")).toContain("still InProgress");
  });

  it("keeps a manual observation and link without borrowing the PR commit, even if the observation quotes a marker", async () => {
    const head = "b".repeat(40);
    const link = "https://example.invalid/reports/orders";
    const w = world(D, "pullRequest:\n  language: nl\n", [], head);
    const args = ["pr", "tests", "add", "--pr", "7", "--link", link, "--name", "Orderrapport", "--checked", "Open rapport", "--actual", `2 rijen ${atCommit(head)}`, "--json"];
    expect(await main(args, w.ctx)).toBe(0);
    expect(JSON.parse(w.lines.join("\n")).evidence).not.toHaveProperty("commit");
    expect(w.patches[0].description).toContain("✅ 2 rijen");
    expect(w.patches[0].description).toContain("⏳ integratietest op onbekende commit");
    expect(recordedTests(w.patches[0].description)).toMatchObject([{ result: "pass", link, commit: null }]);
    expect(w.posts).toEqual([]);
  });

  it("records a partial run without a verified commit and keeps the warning", async () => {
    const w = world(D, "language: en\n", buildRoutes(build({ result: "partiallySucceeded" })), "a".repeat(40));
    expect(await main(["pr", "tests", "add", "--pr", "7", "--from-run", "55", "--checked", "Export orders", "--actual", "2 of 3 rows exported"], w.ctx)).toBe(0);
    expect(w.patches[0].description).toContain("⚠️ 2 of 3 rows exported");
    expect(w.patches[0].description).toContain("❌ integration test partly passed (run 55)");
    expect(recordedTests(w.patches[0].description)).toMatchObject([{ result: "partial", run: 55, commit: null }]);
  });

  it("does not accept commit markers supplied through the label or URL of a manual source", async () => {
    const w = world(D);
    for (const [name, link] of [[`Report ${atCommit("a".repeat(40))}`, EV.link], ["Report", `${EV.link})${atCommit("a".repeat(40))}`]]) {
      expect(await main(["pr", "tests", "add", "--pr", "7", "--link", link, "--name", name, "--as-is"], w.ctx)).toBe(1);
    }
    expect(w.patches).toEqual([]);
    expect(w.posts).toEqual([]);
  });

  it("exactly one source is required", async () => {
    const w = world(D);
    expect(await main(["pr", "tests", "add", "--pr", "7"], w.ctx)).toBe(1);
    expect(w.errs.join("\n")).toContain("exactly one of");
    expect(await main(["pr", "tests", "add", "--pr", "7", "--from-run", "1", "--from-robot", "2"], w.ctx)).toBe(1);
    expect(await main(["pr", "tests", "nope"], w.ctx)).toBe(1);
  });
});

describe("dpek pr copy", () => {
  it("puts the description and every thread of the old PR on the new one as they are (replies as replies, no extra text); again adds nothing twice", async () => {
    const { dir } = makeRepo();
    write(dir, ".agents/skills/_shared/references/team.yaml", "language: nl\npullRequest:\n  language: nl\n");
    const base = (id: number) => `/ferron-org/test-project/_apis/git/repositories/test-repo/pullrequests/${id}`;
    const patches: any[] = [];
    const posted: any[] = [];
    const replies: { thread: string; body: any }[] = [];
    const routes: Route[] = [
      { method: "PATCH", match: new RegExp(base(57) + "\\?"), respond: (c) => (patches.push(c.body), { body: { pullRequestId: 57, ...c.body } }) },
      { method: "POST", match: new RegExp(base(57) + "/threads/(\\d+)/comments\\?"), respond: (c) => (replies.push({ thread: /threads\/(\d+)\/comments/.exec(c.url)![1], body: c.body }), { body: { id: 2 } }) },
      { method: "POST", match: new RegExp(base(57) + "/threads\\?"), respond: (c) => (posted.push(c.body), { body: { id: 90 + posted.length } }) },
      { match: new RegExp(base(57) + "/threads\\?"), respond: () => ({ body: { value: posted.map((p, i) => ({ id: 91 + i, comments: p.comments })) } }) },
      {
        match: new RegExp(base(41) + "/threads\\?"),
        respond: () => ({
          body: {
            value: [
              { id: 3, status: "fixed", threadContext: { filePath: "/jobs/orders.yml", rightFileStart: { line: 12 } }, comments: [{ id: 1, content: "Waarom deze default?", author: { displayName: "Reviewer A" } }, { id: 2, content: "Aangepast naar dev.", author: { displayName: "Dev B" } }] },
              { id: 4, status: "active", comments: [{ id: 1, content: "Voeg de looptijd toe.", author: { displayName: "Reviewer A" } }] },
              { id: 5, status: "closed", comments: [{ id: 1, content: "Policy", commentType: "system", author: { displayName: "x" } }] },
            ],
          },
        }),
      },
      { match: new RegExp(base(41) + "\\?"), respond: () => ({ body: { pullRequestId: 41, status: "abandoned", description: "## Samenvatting\n\nExport.\n", sourceRefName: "refs/heads/feature/1-a", targetRefName: "refs/heads/main" } }) },
      { match: new RegExp(base(57) + "\\?"), respond: () => ({ body: { pullRequestId: 57, status: "active", description: "", sourceRefName: "refs/heads/feature/1-b", targetRefName: "refs/heads/main" } }) },
    ];
    const { ctx, lines } = ctxFor(dir, fakeFetch(routes).fn);
    expect(await main(["pr", "copy", "--from", "41", "--to", "57"], ctx)).toBe(0);
    expect(patches[0]).toEqual({ description: "## Samenvatting\n\nExport.\n" });
    expect(posted).toHaveLength(2);
    expect(posted[0]).toEqual({ comments: [{ parentCommentId: 0, content: "Waarom deze default?", commentType: 1 }], status: "fixed" });
    expect(replies).toEqual([{ thread: "91", body: { parentCommentId: 1, content: "Aangepast naar dev.", commentType: 1 } }]);
    expect(posted[1]).toEqual({ comments: [{ parentCommentId: 0, content: "Voeg de looptijd toe.", commentType: 1 }], status: "active" });
    expect(JSON.stringify([posted, replies])).not.toMatch(/Overgenomen|Copied from|PR !41/);
    expect(lines.join("\n")).toContain("PR !57 has the description of PR !41 and 2 comment thread(s)");
    lines.length = 0;
    expect(await main(["pr", "copy", "--from", "41", "--to", "57"], ctx)).toBe(0);
    expect(posted).toHaveLength(2);
    expect(replies).toHaveLength(1);
    expect(lines.join("\n")).toContain("0 comment thread(s) (2 were there already)");
  });

  it("a shortened description keeps its rest: the text of dpek's own overflow comment is put back in the description of the new PR", async () => {
    const { dir } = makeRepo();
    write(dir, ".agents/skills/_shared/references/team.yaml", "language: nl\npullRequest:\n  language: nl\n");
    const base = (id: number) => `/ferron-org/test-project/_apis/git/repositories/test-repo/pullrequests/${id}`;
    const posted: any[] = [];
    const patches: any[] = [];
    const routes: Route[] = [
      { method: "PATCH", match: new RegExp(base(57) + "\\?"), respond: (c) => (patches.push(c.body), { body: { pullRequestId: 57, ...c.body } }) },
      { method: "POST", match: new RegExp(base(57) + "/threads\\?"), respond: (c) => (posted.push(c.body), { body: { id: 90 + posted.length } }) },
      { match: new RegExp(base(57) + "/threads\\?"), respond: () => ({ body: { value: posted.map((p, i) => ({ id: 91 + i, comments: p.comments })) } }) },
      { match: new RegExp(base(41) + "/threads\\?"), respond: () => ({ body: { value: [{ id: 3, status: "closed", comments: [{ id: 1, content: "**Volledige beschrijving**\n\n## Wijzigingen\n\n- de rest", author: { displayName: "x" } }] }] } }) },
      { match: new RegExp(base(41) + "\\?"), respond: () => ({ body: { pullRequestId: 41, status: "abandoned", description: '## Wijzigingen\n\n- eerste deel\n\n_(Vervolg in de PR-comment "Volledige beschrijving".)_\n', sourceRefName: "refs/heads/feature/1-a", targetRefName: "refs/heads/main" } }) },
      { match: new RegExp(base(57) + "\\?"), respond: () => ({ body: { pullRequestId: 57, status: "active", description: "", sourceRefName: "refs/heads/feature/1-b", targetRefName: "refs/heads/main" } }) },
    ];
    const { ctx } = ctxFor(dir, fakeFetch(routes).fn);
    expect(await main(["pr", "copy", "--from", "41", "--to", "57"], ctx)).toBe(0);
    // one list again, no pointer: the text fits; the comment itself does not go along
    expect(patches[0]).toEqual({ description: "## Wijzigingen\n\n- eerste deel\n- de rest\n" });
    expect(posted).toEqual([]);
    expect(await main(["pr", "copy", "--from", "41", "--to", "57"], ctx)).toBe(0);
    expect(posted).toEqual([]);
  });
});
