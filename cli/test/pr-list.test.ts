import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { listEvents } from "../src/lib/open.js";
import { ctxFor, fakeFetch, makeRepo, sh, tmp, write, type Route } from "./helpers.js";

const REPO_A = { id: "repo-a", name: "test-repo", project: { id: "proj-1" } };
const REPO_B = { id: "repo-b", name: "other-repo", project: { id: "proj-1" } };
const prs = [
  {
    pullRequestId: 7,
    title: "7 CSV export",
    status: "active",
    isDraft: false,
    createdBy: { displayName: "Anna", id: "anna" },
    creationDate: "2026-11-18T10:00:00Z",
    sourceRefName: "refs/heads/feature/7-csv",
    targetRefName: "refs/heads/main",
    repository: REPO_A,
    reviewers: [
      { displayName: "Bob", id: "bob", vote: 10, isRequired: true },
      { displayName: "Carl", id: "carl", vote: 0 },
      { displayName: "Dora", id: "dora", vote: -10 },
    ],
  },
  {
    pullRequestId: 9,
    title: "9 Other",
    status: "active",
    createdBy: { displayName: "Eva", id: "eva" },
    creationDate: "2026-11-17T10:00:00Z",
    sourceRefName: "refs/heads/feature/9-x",
    targetRefName: "refs/heads/main",
    repository: REPO_B,
    reviewers: [],
  },
];

function world(extra: Route[] = []) {
  const urls: string[] = [];
  const routes: Route[] = [
    ...extra,
    { match: /^https:\/\/dev\.azure\.com\/[^/]+\/_apis\/connectionData\?/, respond: () => ({ body: { authenticatedUser: { id: "me-guid", customDisplayName: "Me" } } }) },
    { match: /\/_apis\/git\/pullrequests\?/, respond: (c) => (urls.push(c.url), { body: { value: prs } }) },
  ];
  return { routes, urls };
}

async function run(dir: string, routes: Route[], argv: string[]) {
  const { ctx, lines, errs } = ctxFor(dir, fakeFetch(routes).fn);
  const code = await main(argv, ctx);
  return { code, out: lines.join("\n"), errs };
}

function repoWithTeam(team = "") {
  const { dir } = makeRepo();
  if (team) write(dir, ".agents/skills/_shared/references/team.yaml", team);
  return dir;
}

describe("dpek pr list", () => {
  it("lists active PRs of the project with reviewers and votes, JSON shape included", async () => {
    const w = world();
    const r = await run(repoWithTeam(), w.routes, ["pr", "list", "--json"]);
    expect(r.code).toBe(0);
    const j = JSON.parse(r.out);
    expect(j.map((p: any) => p.id)).toEqual([7, 9]); // newest first
    expect(j[0]).toEqual({
      id: 7,
      title: "7 CSV export",
      repo: "test-repo",
      source: "feature/7-csv",
      target: "main",
      status: "active",
      draft: false,
      author: "Anna",
      reviewers: [
        { name: "Bob", vote: 10, voteName: "approved", required: true },
        { name: "Carl", vote: 0, voteName: "no vote", required: false },
        { name: "Dora", vote: -10, voteName: "rejected", required: false },
      ],
      url: "https://dev.azure.com/ferron-org/test-project/_git/test-repo/pullrequest/7",
      created: "2026-11-18T10:00:00Z",
    });
    expect(w.urls[0]).toContain("searchCriteria.status=active");
  });

  it("compact text with votes; --status, --branch, --mine and --reviewer become search criteria", async () => {
    const w = world();
    const dir = repoWithTeam();
    const r = await run(dir, w.routes, ["pr", "list", "--status", "all", "--branch", "feature/7-csv", "--mine", "--reviewer"]);
    expect(r.out).toContain("!7 [active] 7 CSV export (test-repo: feature/7-csv -> main) by Anna  votes: Bob: approved, Dora: rejected");
    expect(r.out).toContain("!9 [active] 9 Other (other-repo:");
    const u = w.urls[0];
    expect(u).toContain("searchCriteria.status=all");
    expect(u).toContain("searchCriteria.sourceRefName=refs%2Fheads%2Ffeature%2F7-csv");
    expect(u).toContain("searchCriteria.creatorId=me-guid");
    expect(u).toContain("searchCriteria.reviewerId=me-guid");
  });

  it("only the repositories of team.yaml, or the one named with --repo", async () => {
    const dir = repoWithTeam("repositories:\n  - name: test-repo\n    defaultTarget: main\n");
    const a = await run(dir, world().routes, ["pr", "list", "--json"]);
    expect(JSON.parse(a.out).map((p: any) => p.repo)).toEqual(["test-repo"]);
    const b = await run(dir, world().routes, ["pr", "list", "--json", "--repo", "other-repo"]);
    expect(JSON.parse(b.out).map((p: any) => p.repo)).toEqual(["other-repo"]);
  });

  it("scopes a current-repository branch lookup before a project page can hide the intended PR", async () => {
    const calls: string[] = [];
    const w = world([{ match: /\/git\/repositories\/test-repo\/pullrequests\?/, respond: c => {
      calls.push(c.url);
      return { body: { value: [
        prs[0],
        { ...prs[1], sourceRefName: prs[0].sourceRefName },
        { ...prs[0], pullRequestId: 99, sourceRefName: "refs/heads/another" },
      ] } };
    } }]);
    const dir = repoWithTeam("repositories:\n  - name: other-repo\n");
    const r = await run(dir, w.routes, ["pr", "list", "--status", "active", "--repo", "test-repo", "--branch", prs[0].sourceRefName, "--fresh", "--json"]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).map((p: any) => p.id)).toEqual([7]);
    expect(w.urls).toEqual([]);
    expect(calls).toHaveLength(1);
    const query = new URL(calls[0]).searchParams;
    expect(query.get("searchCriteria.sourceRefName")).toBe(prs[0].sourceRefName);
    expect(query.get("searchCriteria.status")).toBe("active");
  });

  it("an unknown status is refused; no result prints a line", async () => {
    const dir = repoWithTeam();
    expect((await run(dir, world().routes, ["pr", "list", "--status", "weird"])).code).toBe(1);
    const empty = await run(dir, [{ match: /\/_apis\/git\/pullrequests\?/, respond: () => ({ body: { value: [] } }) }], ["pr", "list"]);
    expect(empty.out).toBe("no active pull requests found");
  });
});

describe("dpek pr show", () => {
  const show = (): Route[] => [
    { match: /\/git\/repositories\/test-repo\/pullrequests\/7\?/, respond: () => ({ body: { ...prs[0], description: "## Summary\n\nWhy this.\n\n## Changes\n- a" } }) },
    {
      match: /\/git\/repositories\/test-repo\/pullrequests\/7\/threads/,
      respond: () => ({
        body: {
          value: [
            { id: 1, status: "active", comments: [{ id: 1, author: { displayName: "Bob" }, content: "q" }] },
            { id: 2, status: "fixed", comments: [{ id: 1, author: { displayName: "Bob" }, content: "ok" }] },
          ],
        },
      }),
    },
    { match: /\/git\/repositories\/test-repo\?/, respond: () => ({ body: { id: "repo-a", project: { id: "proj-1" } } }) },
    {
      match: /\/policy\/evaluations\?/,
      respond: () => ({
        body: {
          value: [
            { evaluationId: "e1", status: "approved", configuration: { isEnabled: true, isBlocking: true, type: { displayName: "Build" }, settings: { displayName: "ci" } } },
            { evaluationId: "e2", status: "rejected", configuration: { isEnabled: true, isBlocking: true, type: { displayName: "Minimum number of reviewers" } } },
          ],
        },
      }),
    },
  ];

  it.each(["show", "checks"])("%s reads policies and review threads side by side after identifying the project of the PR", async (sub) => {
    const f = fakeFetch(show());
    const started = new Set<string>();
    let open = () => {};
    const gate = new Promise<void>((ok) => { open = ok; });
    let overlap = false;
    const fetcher: typeof fetch = async (input, init) => {
      const read = /\/policy\/evaluations\?/.test(String(input)) ? "policy" : /\/threads\?/.test(String(input)) ? "threads" : "";
      if (read) {
        started.add(read);
        if (started.size === 2) open();
        else {
          let timer: ReturnType<typeof setTimeout> | undefined;
          await Promise.race([gate, new Promise<void>((resolve) => { timer = setTimeout(resolve, 2000); })]);
          clearTimeout(timer);
          overlap = started.size === 2;
        }
      }
      return f.fn(input, init);
    };
    const { ctx, lines, errs } = ctxFor(repoWithTeam(), fetcher);
    expect(await main(["pr", sub, "--pr", "7", "--json"], ctx), errs).toBe(0);
    expect(overlap).toBe(true);
    expect(f.calls.filter((c) => /\/git\/repositories\/test-repo\?/.test(c.url))).toHaveLength(0);
    const policies = f.calls.filter((c) => /\/policy\/evaluations\?/.test(c.url));
    expect(policies).toHaveLength(1);
    expect(new URL(policies[0].url).searchParams.get("artifactId")).toBe("vstfs:///CodeReview/CodeReviewId/proj-1/7");
    expect(lines.join(" ")).toContain("rejected");
  });

  it.each(["show", "checks"])("%s still looks up a missing project, and keeps its policy failure semantics", async (sub) => {
    const f = fakeFetch([
      { match: /\/pullrequests\/7\?/, respond: () => ({ body: { ...prs[0], repository: { name: "test-repo" } } }) },
      { match: /\/policy\/evaluations\?/, respond: () => ({ status: 403, body: { message: "policy unavailable" } }) },
      ...show(),
    ]);
    const { ctx, lines } = ctxFor(repoWithTeam(), f.fn);
    expect(await main(["pr", sub, "--pr", "7", "--json"], ctx)).toBe(sub === "checks" ? 1 : 0);
    expect(f.calls.filter((c) => /\/git\/repositories\/test-repo\?/.test(c.url))).toHaveLength(1);
    expect(f.calls.filter((c) => /\/policy\/evaluations\?/.test(c.url))).toHaveLength(1);
    if (sub === "show") expect(JSON.parse(lines[0])).toMatchObject({ policies: { total: 0 }, threads: { open: 1 } });
  });

  it("accepts --id for this read, and rejects conflicting selectors", async () => {
    const r = await run(repoWithTeam(), show(), ["pr", "show", "--id", "7", "--json"]);
    expect(r.code, r.out).toBe(0);
    const conflict = await run(repoWithTeam(), show(), ["pr", "show", "--id", "8", "--pr", "7"]);
    expect(conflict.code).not.toBe(0);
  });

  it("--json: title, description head, branches, reviewers with votes, policies, threads, url", async () => {
    const r = await run(repoWithTeam(), show(), ["pr", "show", "--pr", "7", "--json"]);
    expect(r.code).toBe(0);
    const j = JSON.parse(r.out);
    expect(j).toMatchObject({ id: 7, title: "7 CSV export", repo: "test-repo", source: "feature/7-csv", target: "main", status: "active", author: "Anna" });
    expect(j.description).toContain("Why this.");
    expect(j.reviewers[0]).toEqual({ name: "Bob", vote: 10, voteName: "approved", required: true });
    expect(j.policies).toEqual({ total: 2, approved: 1, blocking: ["Minimum number of reviewers: rejected"] });
    expect(j.threads).toEqual({ total: 2, open: 1 });
    expect(j.url).toBe("https://dev.azure.com/ferron-org/test-project/_git/test-repo/pullrequest/7");
  });

  it("text view; without --pr on a branch without a PR a clear error", async () => {
    const dir = repoWithTeam();
    const r = await run(dir, show(), ["pr", "show", "--pr", "7"]);
    expect(r.out).toContain("!7 7 CSV export (active) by Anna");
    expect(r.out).toContain("Reviewers: Bob (required): approved, Carl: no vote, Dora: rejected");
    expect(r.out).toContain("Policies: 1/2 ok; blocking: Minimum number of reviewers: rejected");
    expect(r.out).toContain("Threads: 2 (1 open)");
    const e = await run(dir, [{ match: /\/pullrequests\?/, respond: () => ({ body: { value: [] } }) }], ["pr", "show"]);
    expect(e.code).toBe(1);
    expect(e.errs.join("\n")).toContain("no open pull request for branch 'main': pass --pr <number or link>");
  });
});

describe("dpek status --json carries the reviewers", () => {
  it("pr.reviewers is [{name, vote, voteName, required}]", async () => {
    const { dir } = makeRepo();
    sh(dir, ["checkout", "-b", "feature/7-csv"]);
    const pr = { ...prs[0], sourceRefName: "refs/heads/feature/7-csv" };
    const routes: Route[] = [
      { match: /_apis\/wit\/workitems\/7\?/, respond: () => ({ body: { id: 7, fields: { "System.Title": "CSV", "System.State": "Active", "System.WorkItemType": "User Story" } } }) },
      { match: /pullrequests\?.*searchCriteria/, respond: () => ({ body: { value: [pr] } }) },
      { match: /pullrequests\/7\/threads/, respond: () => ({ body: { value: [] } }) },
      { match: /pullrequests\/7\?/, respond: () => ({ body: pr }) },
      { match: /build\/builds\?/, respond: () => ({ body: { value: [] } }) },
    ];
    const { ctx, lines } = ctxFor(dir, fakeFetch(routes).fn);
    await main(["status", "--json"], ctx);
    const j = JSON.parse(lines.join("\n"));
    expect(j.pr.reviewers).toEqual([
      { name: "Bob", vote: 10, voteName: "approved", required: true },
      { name: "Carl", vote: 0, voteName: "no vote", required: false },
      { name: "Dora", vote: -10, voteName: "rejected", required: false },
    ]);
  });
});

describe("dpek watch events", () => {
  function store(env: NodeJS.ProcessEnv, rows: { id: string; at: number; message: string }[]) {
    const d = join(env.DPEK_HOME!, "events");
    mkdirSync(d, { recursive: true });
    for (const r of rows) writeFileSync(join(d, `${r.id}.json`), JSON.stringify({ ...r, repo: "/r", client: "opencode" }));
    writeFileSync(join(d, "broken.json"), "{ half");
  }
  const NOW = Date.parse("2026-11-18T12:00:00Z");

  it("newest first, --limit, --since, --json with the dpek:// url; a half written file is skipped", async () => {
    const { dir } = makeRepo();
    const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
    ctx.now = () => NOW;
    store(ctx.env, [
      { id: "mine-a", at: NOW - 30 * 60_000, message: "Anna commented on PR !7" },
      { id: "mine-b", at: NOW - 10 * 60_000, message: "Build failed on your PR !8" },
      { id: "old-c", at: NOW - 5 * 3_600_000, message: "PR !3 is now completed" },
    ]);
    await main(["watch", "events", "--json"], ctx);
    const all = JSON.parse(lines.at(-1)!);
    expect(all.map((e: any) => e.id)).toEqual(["mine-b", "mine-a", "old-c"]);
    expect(all[0]).toEqual({ id: "mine-b", at: "2026-11-18T11:50:00.000Z", epoch: NOW - 600_000, message: "Build failed on your PR !8", repo: "/r", client: "opencode", url: "dpek://open?event=mine-b" });
    await main(["watch", "events", "--json", "--limit", "1"], ctx);
    expect(JSON.parse(lines.at(-1)!).map((e: any) => e.id)).toEqual(["mine-b"]);
    await main(["watch", "events", "--json", "--since", "1h"], ctx);
    expect(JSON.parse(lines.at(-1)!).map((e: any) => e.id)).toEqual(["mine-b", "mine-a"]);
    await main(["watch", "events"], ctx);
    expect(lines.at(-1)).toContain("2026-11-18 11:30  Anna commented on PR !7  (mine-a)");
  });

  it("no events, a bare --since number and a bad --limit", async () => {
    const { dir } = makeRepo();
    const a = ctxFor(dir, fakeFetch([]).fn);
    await main(["watch", "events"], a.ctx);
    expect(a.lines.at(-1)).toBe("no watch events recorded");
    expect(await main(["watch", "events", "--since", "2"], a.ctx)).toBe(1);
    expect(a.errs.join("\n")).toContain("--since '2' needs a unit");
    expect(await main(["watch", "events", "--limit", "0"], a.ctx)).toBe(1);
    expect(listEvents({ DPEK_HOME: tmp("empty-") })).toEqual([]);
  });
});

describe("dpek pr list --builds", () => {
  it.each([true, false])("repository project in list: %s. At most one fallback lookup, with a policy read per active PR", async (known) => {
    const payload = prs.map((p) => ({ ...p, repository: { ...p.repository, project: known ? p.repository.project : undefined } }));
    payload.push({ ...payload[0], pullRequestId: 10, status: "completed" });
    const f = fakeFetch([
      { match: /\/_apis\/git\/pullrequests\?/, respond: () => ({ body: { value: payload } }) },
      ...evals({ "7": "rejected", "9": "approved" }),
    ]);
    const { ctx, lines, errs } = ctxFor(repoWithTeam(), f.fn);
    expect(await main(["pr", "list", "--builds", "--status", "all", "--json"], ctx), errs).toBe(0);
    expect(f.calls.filter((c) => /\/git\/repositories\/test-repo\?/.test(c.url))).toHaveLength(known ? 0 : 1);
    const artifacts = f.calls.filter((c) => /\/policy\/evaluations\?/.test(c.url)).map((c) => new URL(c.url).searchParams.get("artifactId"));
    expect(artifacts.sort()).toEqual(["vstfs:///CodeReview/CodeReviewId/proj-1/7", "vstfs:///CodeReview/CodeReviewId/proj-1/9"]);
    expect(JSON.parse(lines[0])).toEqual(expect.arrayContaining([expect.objectContaining({ id: 7, build: "failed" }), expect.objectContaining({ id: 9, build: "succeeded" })]));
  });
  const evals = (byPr: Record<string, string>) => [
    { match: /\/git\/repositories\/[^/?]+\?/, respond: () => ({ body: { id: "repo-a", project: { id: "proj-1" } } }) },
    {
      match: /\/policy\/evaluations\?/,
      respond: (c: { url: string }) => ({ body: { value: [{ evaluationId: "e", status: byPr[/CodeReviewId%2Fproj-1%2F(\d+)/.exec(c.url)?.[1] ?? /CodeReviewId\/proj-1\/(\d+)/.exec(c.url)?.[1] ?? ""] ?? "approved", configuration: { isEnabled: true, isBlocking: true, type: { displayName: "Build" } } }, { evaluationId: "r", status: "rejected", configuration: { isEnabled: true, isBlocking: true, type: { displayName: "Minimum number of reviewers" } } }] } }),
    },
  ];

  it("adds build: failed, running or succeeded to each active pull request, one policy read per active pull request; without the flag no policy read", async () => {
    const w = world(evals({ "7": "rejected", "9": "running" }) as Route[]);
    const j = JSON.parse((await run(repoWithTeam(), w.routes, ["pr", "list", "--builds", "--json"])).out);
    expect(j.map((p: { id: number; build?: string }) => [p.id, p.build])).toEqual([[7, "failed"], [9, "running"]]);
    const ok = world(evals({ "7": "approved", "9": "approved" }) as Route[]);
    expect(JSON.parse((await run(repoWithTeam(), ok.routes, ["pr", "list", "--builds", "--json"])).out).map((p: { build?: string }) => p.build)).toEqual(["succeeded", "succeeded"]);
    // the plain call reads no policies: no build key and no evaluations route needed
    const plain = JSON.parse((await run(repoWithTeam(), world().routes, ["pr", "list", "--json"])).out);
    expect(plain.every((p: { build?: string }) => p.build === undefined)).toBe(true);
  });
});

it("keeps votes and repository when showing a personal list of pull requests", async () => {
  const { ctx, lines } = ctxFor(repoWithTeam(), fakeFetch(world().routes).fn);
  expect(await main(["prefs", "add", "Graag een genummerde lijst voor pr."], ctx)).toBe(0);
  lines.length = 0;
  expect(await main(["pr", "list"], ctx)).toBe(0);
  expect(lines.join("\n")).toMatch(/1\. PR: !7 .*7 CSV export .*test-repo.*Bob.*Dora/);
  expect(lines.join("\n")).toContain("2. PR: !9");
  expect(await main(["prefs", "add", "Reply in Dutch."], ctx)).toBe(0);
  lines.length = 0;
  expect(await main(["pr", "list"], ctx)).toBe(0);
  expect(lines.join("\n")).toContain("Titel: 7 CSV export");
  expect(lines.join("\n")).toContain("Stemmen:");
});

describe("post-merge checks from the complete PR text", () => {
  const cmd = ["pr", "show", "--pr", "7", "--after-merge"];
  const withText = (description: string, status = "completed") => world([{
    match: /\/pullrequests\/7\?/i, respond: () => ({body: { ...prs[0], description, status }}),
  }]);
  it("shows unfinished and marked checks after the preview cutoff, with no writes and no unrelated reads", async () => {
    const d = ["## Change", "Not relevant\n".repeat(16), "## Na de merge", "- [ ] Check the workspace", "- [x] Run test",
      "<!-- ignored -->", "```sh", "- [ ] fake", "```", "## Risks", "- [ ] Out of scope", "## After deployment", "1. Check reader access"].join("\n");
    const f = fakeFetch(withText(d).routes);
    const w = ctxFor(repoWithTeam(), f.fn);
    expect(await main([...cmd, "--json"], w.ctx), w.errs.join()).toBe(0);
    const j = JSON.parse(w.lines[0]);
    expect(j).toMatchObject({ id: 7, target: "main", phase: "review", open: 2, checked: 1 });
    expect(j.checks.map((c: { text: string }) => c.text)).toEqual(["Check the workspace","Run test","Check reader access"]);
    expect(w.lines[0]).not.toMatch(/ignored|Out of scope|fake|Not relevant/);
    expect(f.calls.map(c => c.method)).toEqual(["GET"]);
  });

  it("keeps a wrapped checkbox together and ignores examples and quoted replies", async () => {
    const d = ["## After merge", "- [X] Run the smoke test", "  against the new workspace",
      "> - [ ] quoted", "~~~", "- [ ] example", "~~~", "- [ ] Check the reader role"].join("\n");
    const r = await run(repoWithTeam(), withText(d).routes, [...cmd,"--json"]);
    expect(JSON.parse(r.out)).toMatchObject({ open: 1, checked: 1, checks: [
      { checked: true, text: "Run the smoke test against the new workspace" },
      { checked: false, text: "Check the reader role" },
    ] });
  });

  it("reports a plan before merge and makes no live deployment claim from checked boxes", async () => {
    for (const [status, phase] of [["active", "planned"], ["completed", "review"], ["abandoned", "abandoned"]]) {
      const r = await run(repoWithTeam(), withText("## After merge\n- [x] Read workspace",status).routes, [...cmd,"--json"]);
      expect(JSON.parse(r.out)).toMatchObject({ phase, open: 0, checked: 1 });
      expect(r.out).toMatch(/not verified/i);
    }
  });

  it("recognises the team's headings, hides credentials, and distinguishes no list from none left", async () => {
    const dir = repoWithTeam("pullRequest:\n  actionSections: [Handover]\n");
    const r = await run(dir,withText("## Handover\n- Test password=private-value\n## After merge\nn.v.t.").routes,cmd);
    expect(r.out).toContain("Test password=<redacted>");
    expect(r.out).not.toContain("private-value");
    const missing = await run(dir,withText("## Change\nNo checklist").routes,[...cmd,"--json"]);
    expect(JSON.parse(missing.out)).toMatchObject({ open: null, checked: null, checks: [] });
  });
});
