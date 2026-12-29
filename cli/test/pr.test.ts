import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main, commands } from "../src/router.js";
import { TLDR_MARK } from "../src/lib/prTldr.js";
import { ctxFor, fakeFetch, makeRepo, sh, tmp, write, type Route } from "./helpers.js";

const TEMPLATE = `## Beschrijving

## Story

## Tests

## Commits

## Gerelateerde PR's

## Screenshots (optioneel)
`;

function setup() {
  const { dir, bare } = makeRepo();
  write(dir, ".azuredevops/pull_request_template.md", TEMPLATE);
  write(dir, ".agents/skills/_shared/references/team.yaml", "language: nl\npullRequest:\n  language: nl\nrepositories:\n  - name: test-repo\n    defaultTarget: main\n");
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-m", "chore: sjablonen"]);
  sh(dir, ["push", "origin", "main"]);
  sh(dir, ["checkout", "-b", "feature/1234-zoekfunctie"]);
  write(dir, "zoek.py", "print('zoë')\n");
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-m", "feat: zoekfunctie met ë"]);
  return { dir, bare };
}

const PR_BASE = "/ferron-org/test-project/_apis/git/repositories/test-repo/pullrequests";

function adoRoutes(extra: Route[] = [], opts: { existing?: any } = {}): Route[] {
  return [
    ...extra,
    { match: /_apis\/wit\/workitems\/1234\?.*fields=/, respond: () => ({ body: { fields: { "System.Title": "Zoekfunctie bouwen" } } }) },
    {
      match: /_apis\/wit\/workitems\/1234\?.*expand=relations|%24expand=relations/,
      respond: () => ({
        // $expand=relations returns all fields too (Azure DevOps): pr create reads the work item once
        body: {
          fields: { "System.Title": "Zoekfunctie bouwen" },
          relations: [
            { rel: "ArtifactLink", url: "vstfs:///Git/PullRequestId/proj%2Frepo%2F55" },
            { rel: "Hyperlink", url: "https://example.com" },
          ],
        },
      }),
    },
    { match: new RegExp(PR_BASE + "\\?.*searchCriteria"), respond: () => ({ body: { value: opts.existing ? [opts.existing] : [] } }) },
    { match: new RegExp(PR_BASE + "/42\\?"), respond: () => ({ body: opts.existing }) },
  ];
}

describe("dpek pr create", () => {
  it.each([false, true])("reports an unreadable story link on the created PR (json: %s)", async (json) => {
    const { dir } = setup();
    const head = sh(dir, ["rev-parse", "HEAD"]);
    const { fn, calls } = fakeFetch(adoRoutes([
      { method: "POST", match: new RegExp(PR_BASE + "\\?"), respond: (c) => ({ body: {
        ...c.body, pullRequestId: 42, status: "active", lastMergeSourceCommit: { commitId: head },
        repository: { id: "repo", name: "test-repo", project: { id: "proj", name: "test-project" } },
      } }) },
      { match: /pullrequests\/42\/workitems\?/i, respond: () => ({ status: 403, text: "private-marker" }) },
    ]));
    const { ctx, lines, errs } = ctxFor(dir, fn);
    expect(await main(["pr", "create", "--title", "Zoekfunctie", ...(json ? ["--json"] : [])], ctx)).toBe(0);
    const note = "story AB#1234 link to PR !42 unconfirmed";
    if (json) expect(JSON.parse(lines[0])).toMatchObject({ id: 42, action: "created", afterCreate: [expect.stringContaining(note)] });
    else expect(lines[0]).toContain("after create: " + note);
    expect(lines[0]).toContain("dpek pr workitems list --pr 42 --fresh");
    expect(lines.join("\n")).not.toContain("private-marker");
    expect(errs).toEqual([]);
    expect(calls.filter((c) => c.method !== "GET").map((c) => c.method)).toEqual(["POST"]);
  });

  it("creates a PR from the template, work item, commits and body file (UTF-8)", async () => {
    const { dir, bare } = setup();
    const bodyFile = join(tmp(), "body.md");
    writeFileSync(bodyFile, "## Beschrijving\nZoeken met diakrieten: ë, é, ü, ñ.\n\n## Tests\nHandmatig: ✓\n", "utf8");
    const { fn, calls } = fakeFetch(
      adoRoutes([{ method: "POST", match: new RegExp(PR_BASE + "\\?"), respond: () => ({ body: { pullRequestId: 42 } }) }]),
    );
    const { ctx, lines, errs } = ctxFor(dir, fn);
    const code = await main(["pr", "create", "--body-file", bodyFile], ctx);
    expect(errs).toEqual([]);
    expect(code).toBe(0);

    // pushed to the local bare remote
    expect(sh(bare, ["rev-parse", "feature/1234-zoekfunctie"])).toBe(sh(dir, ["rev-parse", "HEAD"]));

    const post = calls.find((c) => c.method === "POST")!;
    expect(post.headers.Authorization).toMatch(/^Basic /);
    expect(post.body.sourceRefName).toBe("refs/heads/feature/1234-zoekfunctie");
    expect(post.body.targetRefName).toBe("refs/heads/main");
    expect(post.body.title).toBe("1234 Zoekfunctie bouwen");
    expect(post.body.isDraft).toBe(false);
    expect(post.body.workItemRefs).toEqual([{ id: "1234" }]);
    expect(post.body.description).toBe(
      [
        // the TL;DR on top (lib/prTldr.ts): the first sentence of the summary; no check is known here, so no verdict
        TLDR_MARK,
        "> **TL;DR** Zoeken met diakrieten: ë, é, ü, ñ.",
        "",
        "## Beschrijving",
        "",
        "Zoeken met diakrieten: ë, é, ü, ñ.",
        "",
        "## Tests",
        "",
        "Handmatig: ✓",
        "",
        "## Commits",
        "",
        `- feat: zoekfunctie met ë (${sh(dir, ["rev-parse", "--short", "HEAD"])})`,
        "",
        "## Gerelateerde PR's",
        "",
        "- !55",
        "",
        "## Screenshots (optioneel)",
        "",
        "n.v.t.",
        "",
      ].join("\n"),
    );
    // one line for the pull request, then the guidelines summary for the chat; nothing of it in the description
    expect(lines[1]).toMatch(/^guidelines for this pull request: /);
    expect(calls.filter((c) => c.body?.description).some((c) => c.body.description.includes("guidelines for this pull request"))).toBe(false);
    expect(lines[0]).toContain("https://dev.azure.com/ferron-org/test-project/_git/test-repo/pullrequest/42");
    expect(lines[0]).toContain("n.v.t.: Screenshots (optioneel)");
  });

  it("strips a BOM from the body file and honours --draft, --title, --work-item", async () => {
    const { dir } = setup();
    sh(dir, ["branch", "-m", "feature/zonder-id"]);
    const bodyFile = join(tmp(), "body.md");
    writeFileSync(bodyFile, "﻿## Beschrijving\nGoed\n", "utf8");
    const { fn, calls } = fakeFetch(
      adoRoutes([{ method: "POST", match: new RegExp(PR_BASE + "\\?"), respond: () => ({ body: { pullRequestId: 7 } }) }]),
    );
    const { ctx } = ctxFor(dir, fn);
    expect(await main(["pr", "create", "--body-file", bodyFile, "--draft", "--title", "Eigen titel", "--work-item", "1234"], ctx)).toBe(0);
    const post = calls.find((c) => c.method === "POST")!;
    expect(post.body.title).toBe("Eigen titel");
    expect(post.body.isDraft).toBe(true);
    expect(post.body.description.startsWith(`${TLDR_MARK}\n> **TL;DR** Goed.\n\n## Beschrijving\n\nGoed\n`)).toBe(true);
  });

  it("updates the existing PR instead of creating a second one", async () => {
    const { dir } = setup();
    const { fn, calls } = fakeFetch(
      adoRoutes(
        [{ method: "PATCH", match: new RegExp(PR_BASE + "/42\\?"), respond: c => ({ body: { pullRequestId: 42, ...c.body } }) }],
        { existing: { pullRequestId: 42, status: "active", sourceRefName: "refs/heads/feature/1234-zoekfunctie", targetRefName: "refs/heads/main" } },
      ),
    );
    const { ctx, lines } = ctxFor(dir, fn);
    expect(await main(["pr", "create"], ctx)).toBe(0);
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    // the story is the PR's linked work item, not a section of the description
    expect(calls.find((c) => c.method === "PATCH")!.body.description).not.toContain("## Story");
    expect(lines[0]).toContain("PR !42 updated");
  });

  it("--dry-run prints the description and changes nothing", async () => {
    const { dir, bare } = setup();
    const { fn, calls } = fakeFetch(adoRoutes());
    const { ctx, lines } = ctxFor(dir, fn);
    expect(await main(["pr", "create", "--dry-run", "--json"], ctx)).toBe(0);
    const j = JSON.parse(lines[0]);
    expect(j.dryRun).toBe(true);
    expect(j.title).toBe("1234 Zoekfunctie bouwen");
    expect(j.template).toBe(".azuredevops/pull_request_template.md");
    expect(calls.some((c) => c.method !== "GET")).toBe(false);
    expect(sh(bare, ["branch", "--list"])).not.toContain("feature/1234");
  });

  it("a team template without ## sections is used as it is, and the author's text follows it (never an empty description)", async () => {
    for (const template of ["- [ ] Getest op DEV\n- [ ] Documentatie bijgewerkt\n", "# Beschrijving\n\n# Tests\n", "### Beschrijving\n\n### Tests\n", "**Beschrijving**\n\n**Tests**\n"]) {
      const { dir } = setup();
      // the template of the target branch counts: on main, then merged into the feature branch
      sh(dir, ["checkout", "main"]);
      write(dir, ".azuredevops/pull_request_template.md", template);
      sh(dir, ["commit", "-am", "chore: sjabloon zonder secties"]);
      sh(dir, ["push", "origin", "main"]);
      sh(dir, ["checkout", "feature/1234-zoekfunctie"]);
      sh(dir, ["rebase", "main"]);
      const { ctx, lines, errs } = ctxFor(dir, fakeFetch(adoRoutes()).fn);
      expect(await main(["pr", "create", "--summary-text", "De export gaat per dag.", "--dry-run"], ctx), template).toBe(0);
      expect(errs).toEqual([]);
      const out = lines.join("\n");
      expect(out, template).toContain(`${template.trim()}\n\nDe export gaat per dag.`);
      expect(out, template).toContain("feat: zoekfunctie met ë");
      expect(out, template).toContain('it has no "## " sections: used as it is, your text follows it');
      // a body file with sections of its own goes in whole as well
      const body = join(tmp(), "body.md");
      writeFileSync(body, "## Beschrijving\nZoeken op naam.\n\n## Tests\nHandmatig in DEV.\n", "utf8");
      const b = ctxFor(dir, fakeFetch(adoRoutes()).fn);
      expect(await main(["pr", "create", "--body-file", body, "--dry-run"], b.ctx), template).toBe(0);
      expect(b.errs).toEqual([]);
      expect(b.lines.join("\n"), template).toContain("## Beschrijving\nZoeken op naam.\n\n## Tests\nHandmatig in DEV.");
    }
  });

  it("a body file that starts with a paragraph above its first heading: the paragraph lands in the first section, which is not 'required and empty'", async () => {
    const { dir } = setup();
    const body = join(tmp(), "body.md");
    writeFileSync(body, "Deze PR voegt zoeken op naam toe.\n\n## Tests\nHandmatig in DEV: 3 treffers.\n", "utf8");
    const { ctx, lines, errs } = ctxFor(dir, fakeFetch(adoRoutes()).fn);
    expect(await main(["pr", "create", "--body-file", body, "--dry-run"], ctx)).toBe(0);
    expect(errs).toEqual([]);
    expect(lines.join("\n")).toContain("## Beschrijving\n\nDeze PR voegt zoeken op naam toe.\n");
    expect(lines.join("\n")).not.toContain("required and empty: Beschrijving");
  });

  it("a branch note with --summary-text and no context heading in the template: the note joins the summary, Tests keeps its not-run line", async () => {
    const { dir } = setup();
    const n = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["note", "add", "Lokaal de venv opnieuw gemaakt voor de zoekindex."], n.ctx)).toBe(0);
    const { ctx, lines, errs } = ctxFor(dir, fakeFetch(adoRoutes()).fn);
    expect(await main(["pr", "create", "--summary-text", "Zoeken op naam.", "--dry-run"], ctx)).toBe(0);
    expect(errs).toEqual([]);
    const out = lines.join("\n");
    expect(out).toContain("## Beschrijving\n\nZoeken op naam.\n\nLokaal de venv opnieuw gemaakt voor de zoekindex.\n");
    expect(out).toMatch(/## Tests\n\nNog niet uitgevoerd/);
    expect(out).not.toMatch(/## Tests\n\nLokaal/);
  });

  it("a body file that starts with a title line: the title is not put in a section", async () => {
    const { dir } = setup();
    const body = join(tmp(), "body.md");
    writeFileSync(body, "# 1234 Zoekfunctie bouwen\n\n## Beschrijving\nZoeken op naam.\n", "utf8");
    const { ctx, lines, errs } = ctxFor(dir, fakeFetch(adoRoutes()).fn);
    expect(await main(["pr", "create", "--body-file", body, "--dry-run"], ctx)).toBe(0);
    expect(errs).toEqual([]);
    expect(lines.join("\n")).not.toContain("# 1234 Zoekfunctie bouwen");
    expect(lines.join("\n")).toMatch(/## Tests\n\nNog niet uitgevoerd/);
  });

  it("uses the team.yaml emptySection text", async () => {
    const { dir } = setup();
    write(dir, ".agents/skills/_shared/references/team.yaml", "repositories:\n  - name: test-repo\n    defaultTarget: main\npullRequest:\n  emptySection: Niet van toepassing\n");
    const { fn } = fakeFetch(adoRoutes());
    const { ctx, lines } = ctxFor(dir, fn);
    await main(["pr", "create", "--dry-run"], ctx);
    expect(lines[0]).toContain("Niet van toepassing");
  });

  it("fails with one clear line when not signed in", async () => {
    const { dir } = setup();
    const { fn } = fakeFetch([{ match: /./, respond: () => ({ status: 401, body: {} }) }]);
    const { ctx, errs } = ctxFor(dir, fn);
    expect(await main(["pr", "create"], ctx)).toBe(1);
    // the test context signs in with a PAT from the environment: the line says the PAT is refused, not "run az login" (the PAT goes first)
    expect(errs).toEqual(["dpek: not signed in to Azure DevOps: the PAT in DPEK_ADO_PAT is refused (ended, revoked or made for another organisation): set a new one, or remove the variable to use 'az login'"]);
  });
});

describe("dpek pr update", () => {
  const existing = {
    pullRequestId: 42,
    title: "t",
    status: "active",
    description: "## Beschrijving\n\nEerste.\n\n## Tests\n\nn.v.t.\n",
    sourceRefName: "refs/heads/feature/1234-zoekfunctie",
    targetRefName: "refs/heads/main",
  };

  it("appends to one section without a checkout and keeps the rest", async () => {
    const dir = tmp();
    sh(dir, ["init", "-b", "main"]);
    sh(dir, ["config", "remote.origin.url", "https://dev.azure.com/ferron-org/test-project/_git/test-repo"]);
    const f = join(dir, "extra.md");
    mkdirSync(dir, { recursive: true });
    writeFileSync(f, "Extra uitleg met é.", "utf8");
    const { fn, calls } = fakeFetch([
      { match: new RegExp(PR_BASE + "/42\\?"), respond: () => ({ body: existing }) },
      { method: "PATCH", match: new RegExp(PR_BASE + "/42\\?"), respond: c => ({ body: { pullRequestId: 42, ...c.body } }) },
    ]);
    const { ctx, lines } = ctxFor(dir, fn);
    expect(await main(["pr", "update", "--pr", "https://dev.azure.com/ferron-org/test-project/_git/test-repo/pullrequest/42", "--section", "Beschrijving", "--append-file", f, "--draft", "true"], ctx)).toBe(0);
    const patch = calls.find((c) => c.method === "PATCH")!;
    expect(patch.body.description).toBe(`${TLDR_MARK}\n> **TL;DR** Eerste.\n\n## Beschrijving\n\nEerste.\n\nExtra uitleg met é.\n\n## Tests\n\nn.v.t.\n`);
    expect(patch.body.isDraft).toBe(true);
    expect(lines[0]).toContain("PR !42 updated");
  });

  it("shortens a description over 4000 characters and puts the rest in one PR comment, replaced on the next update", async () => {
    const { dir } = setup();
    const long = Array.from({ length: 120 }, (_, i) => `- Stap ${i}: de selector kiest model ${i} en de run is groen.`).join("\n");
    let thread: any;
    const pr = { ...existing };
    const { fn, calls } = fakeFetch([
      { match: /pullrequests\/42\/threads/, respond: () => ({ body: { value: thread ? [thread] : [] } }) },
      { method: "POST", match: /pullrequests\/42\/threads/, respond: (c) => ((thread = { id: 7, comments: [{ id: 1, content: c.body.comments[0].content }] }), { body: { id: 7 } }) },
      { method: "PATCH", match: /pullrequests\/42\/threads\/7\/comments\/1/, respond: c => {
        thread.comments[0].content = c.body.content;
        return { body: {} };
      } },
      { match: /pullrequests\/42/, respond: () => ({ body: pr }) },
      { method: "PATCH", match: /pullrequests\/42\?/, respond: c => {
        Object.assign(pr, c.body);
        return { body: {} };
      } },
    ]);
    const { ctx, lines, errs } = ctxFor(dir, fn);
    expect(await main(["pr", "update", "--pr", "42", "--section", "Tests", "--replace-text", long], ctx)).toBe(0);
    expect(errs).toEqual([]);
    const desc: string = calls.find((c) => c.method === "PATCH" && /pullrequests\/42\?/.test(c.url))!.body.description;
    expect(desc.length).toBeLessThanOrEqual(4000);
    expect(desc).toContain("Eerste.");
    expect(desc).toContain('_(Vervolg in de PR-comment "Volledige beschrijving".)_');
    const posted: string = calls.find((c) => c.method === "POST")!.body.comments[0].content;
    expect(posted.startsWith("**Volledige beschrijving**\n\n## Tests\n\n")).toBe(true);
    // nothing lost: what stayed plus what moved is the whole section
    for (const l of long.split("\n")) expect(desc.includes(l) || posted.includes(l)).toBe(true);
    expect(lines[0]).toMatch(/the rest is in a PR comment: .*discussionId=7/);

    expect(await main(["pr", "update", "--pr", "42", "--section", "Tests", "--replace-text", long + "\n- Nog een stap."], ctx)).toBe(0);
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
    expect(calls.find((c) => /threads\/7\/comments\/1/.test(c.url))!.body.content).toContain("- Nog een stap.");
  });

  it.each(["normal", "lost", "not applied"] as const)("reads back a title-only PATCH only on an uncertain response (%s)", async mode => {
    const { dir } = setup();
    const pr = { ...existing };
    const f = fakeFetch([
      { match: /pullrequests\/42\?/, respond: () => ({ body: pr }) },
      { method: "PATCH", match: /pullrequests\/42\?/, respond: c => {
        if (mode !== "not applied") Object.assign(pr, c.body);
        return mode === "normal" ? { body: pr } : { status: 504, body: { message: "Synthetic response loss" } };
      } },
    ]);
    const { ctx, errs } = ctxFor(dir, f.fn);
    expect(await main(["pr", "update", "--pr", "42", "--title", "Explicit title"], ctx)).toBe(mode === "not applied" ? 1 : 0);
    expect(f.calls.filter(c => c.method === "GET" && /pullrequests\/42\?/.test(c.url))).toHaveLength(mode === "normal" ? 1 : 2);
    expect(f.calls.filter(c => c.method === "PATCH").map(c => c.body)).toEqual([{ title: "Explicit title" }]);
    if (mode === "not applied") expect(errs.join("\n")).toContain("Inspect the PR before retrying");
  });

  describe("field-only PATCH", () => {
    const before = { ...existing, isDraft: true, repository: { id: "repo", project: { id: "project" } } };
    const fields = { title: "Revised title", isDraft: false, targetRefName: "refs/heads/release" };
    const after = { ...before, ...fields };
    const flags = ["--title", fields.title, "--draft", "false", "--target", "release"];
    type Reply = ReturnType<Route["respond"]>;

    async function run(receipt: Reply, readBack: Reply, args = flags) {
      const dir = tmp();
      sh(dir, ["init", "-b", "main"]);
      sh(dir, ["config", "remote.origin.url", "https://dev.azure.com/ferron-test/test-project/_git/test-repo"]);
      const match = /pullrequests\/42\?/;
      let reads = 0;
      const { fn, calls } = fakeFetch([
        { match, respond: () => reads++ ? readBack : { body: before } },
        { match, method: "PATCH", respond: () => receipt },
      ]);
      const { ctx, errs } = ctxFor(dir, fn);
      const code = await main(["pr", "update", "--pr", "42", "--json", ...args], ctx);
      const writes = calls.filter(c => c.method !== "GET").map(c => [c.method, c.body]);
      return { code, reads, writes, error: errs.join("\n") };
    }

    it("does not claim a new title when only the number was returned and the title stayed unchanged", async () => {
      const result = await run({ body: { pullRequestId: 42 } }, { body: before }, ["--title", fields.title]);
      expect(result).toMatchObject({ code: 1, reads: 2, writes: [["PATCH", { title: fields.title }]] });
      expect(result.error).toContain("Inspect the PR before retrying");
    });

    it.each([
      { reason: "all fields confirmed", receipt: { body: { pullRequestId: 42, ...fields } }, reads: 1 },
      { reason: "matching IDs with different casing", receipt: { body: { ...after, repository: { id: "REPO", project: { id: "PROJECT" } } } }, reads: 1 },
      { reason: "empty answer", receipt: { text: "" }, reads: 2 },
      { reason: "missing draft state", receipt: { body: { ...after, isDraft: undefined } }, reads: 2 },
      { reason: "old target", receipt: { body: { ...after, targetRefName: before.targetRefName } }, reads: 2 },
      { reason: "different PR", receipt: { body: { ...after, pullRequestId: 43 } }, reads: 2 },
      { reason: "different repository", receipt: { body: { ...after, repository: { name: "other" } } }, reads: 2 },
      { reason: "different project ID", receipt: { body: { ...after, repository: { project: { id: "other" } } } }, reads: 2 },
    ])("accepts verified changes with $reads detail read(s) for $reason", async ({ receipt, reads }) => {
      expect(await run(receipt, { body: after })).toMatchObject({ code: 0, reads, writes: [["PATCH", fields]] });
    });

    it.each([
      { reason: "wrong PR", readBack: { body: { ...after, pullRequestId: 43 } } },
      { reason: "wrong project", readBack: { body: { ...after, repository: { project: { name: "other" } } } } },
      { reason: "wrong repository ID", readBack: { body: { ...after, repository: { id: "other" } } } },
      { reason: "still draft", readBack: { body: { ...after, isDraft: true } } },
      { reason: "read refused", readBack: { status: 403 } },
    ])("rejects an unconfirmed update after one live check for $reason", async ({ readBack }) => {
      const result = await run({ body: {} }, readBack);
      expect(result).toMatchObject({ code: 1, reads: 2, writes: [["PATCH", fields]] });
      expect(result.error).toContain("could not be verified");
    });

    it("keeps an explicit refusal even when a read would show the requested fields", async () => {
      const result = await run({ status: 403 }, { body: after });
      expect(result).toMatchObject({ code: 1, reads: 1, writes: [["PATCH", fields]] });
      expect(result.error).toContain("403");
    });

    it("does not send or verify the simulated PATCH in dry-run", async () => {
      const result = await run({}, { body: before }, [...flags, "--dry-run"]);
      expect(result).toMatchObject({ code: 0, reads: 1, writes: [] });
      expect(result.error).toContain("1 planned write(s), nothing was changed");
    });
  });

  it("rejects an update without changes", async () => {
    const dir = tmp();
    sh(dir, ["init", "-b", "main"]);
    sh(dir, ["config", "remote.origin.url", "https://dev.azure.com/ferron-org/test-project/_git/test-repo"]);
    const { fn } = fakeFetch([{ match: /pullrequests\/42/, respond: () => ({ body: existing }) }]);
    const { ctx, errs } = ctxFor(dir, fn);
    expect(await main(["pr", "update", "--pr", "42"], ctx)).toBe(1);
    expect(errs[0]).toMatch(/nothing to update/);
  });
});

describe("router", () => {
  it("is extensible and reports unknown commands", async () => {
    const { ctx, errs, lines } = ctxFor(tmp(), fakeFetch([]).fn);
    expect(await main(["bogus"], ctx)).toBe(2);
    expect(errs[0]).toContain("unknown command 'bogus'");
    expect(await main(["hello"], ctx, { ...commands, hello: async (_a, c) => c.out("hi") })).toBe(0);
    expect(lines).toEqual(["hi"]);
  });
});

describe("dpek pr, one-call agent flows", () => {
  it("create takes the summary inline: it lands in the first template section, no body file needed", async () => {
    const { dir } = setup();
    const { fn, calls } = fakeFetch(
      adoRoutes([{ method: "POST", match: new RegExp(PR_BASE + "\?"), respond: () => ({ body: { pullRequestId: 42 } }) }]),
    );
    const { ctx, errs } = ctxFor(dir, fn);
    expect(await main(["pr", "create", "--summary-text", "Zoeken met ë, é en ü."], ctx)).toBe(0);
    expect(errs).toEqual([]);
    const post = calls.find((c) => c.method === "POST")!;
    expect(post.body.description).toMatch(/## Beschrijving\n+Zoeken met ë, é en ü\./);
    expect(post.body.description).not.toContain("AB#1234");
    expect(post.body.workItemRefs).toEqual([{ id: "1234" }]);
  });

  it("update takes the PR url positionally and appends short inline text to one section", async () => {
    const dir = tmp();
    sh(dir, ["init", "-b", "main"]);
    sh(dir, ["config", "remote.origin.url", "https://dev.azure.com/ferron-org/test-project/_git/test-repo"]);
    const existing = { pullRequestId: 42, title: "t", status: "active", description: "## Samenvatting\n\nEerste.\n\n## Testen\n\nUnit-test gedraaid.\n", sourceRefName: "refs/heads/x", targetRefName: "refs/heads/main" };
    const { fn, calls } = fakeFetch([
      { match: new RegExp(PR_BASE + "/42\?"), respond: () => ({ body: existing }) },
      { method: "PATCH", match: new RegExp(PR_BASE + "/42\?"), respond: c => ({ body: { pullRequestId: 42, ...c.body } }) },
    ]);
    const { ctx, lines } = ctxFor(dir, fn);
    const url = "https://dev.azure.com/ferron-org/test-project/_git/test-repo/pullrequest/42";
    expect(await main(["pr", "update", url, "--section", "Testen", "--append-text", "Handmatig getest met ë."], ctx)).toBe(0);
    const patch = calls.find((c) => c.method === "PATCH")!;
    expect(patch.body.description).toBe(`${TLDR_MARK}\n> **TL;DR** Eerste.\n\n## Samenvatting\n\nEerste.\n\n## Testen\n\nUnit-test gedraaid.\n\nHandmatig getest met ë.\n`);
    expect(lines[0]).toContain("PR !42 updated");
  });

  it("update replaces a section from inline text, and refuses inline text without --section", async () => {
    const dir = tmp();
    sh(dir, ["init", "-b", "main"]);
    sh(dir, ["config", "remote.origin.url", "https://dev.azure.com/ferron-org/test-project/_git/test-repo"]);
    const existing = { pullRequestId: 42, title: "t", status: "active", description: "## A\n\none\n\n## B\n\ntwo\n", sourceRefName: "refs/heads/x", targetRefName: "refs/heads/main" };
    const { fn, calls } = fakeFetch([
      { match: new RegExp(PR_BASE + "/42\?"), respond: () => ({ body: existing }) },
      { method: "PATCH", match: new RegExp(PR_BASE + "/42\?"), respond: c => ({ body: { pullRequestId: 42, ...c.body } }) },
    ]);
    const { ctx, errs } = ctxFor(dir, fn);
    expect(await main(["pr", "update", "--pr", "42", "--section", "B", "--replace-text", "nieuw"], ctx)).toBe(0);
    expect(calls.find((c) => c.method === "PATCH")!.body.description).toBe(`${TLDR_MARK}\n> **TL;DR** one.\n\n## A\n\none\n\n## B\n\nnieuw\n`);
    expect(await main(["pr", "update", "--pr", "42", "--append-text", "x"], ctx)).toBe(1);
    expect(errs.join("\n")).toMatch(/need --section/);
  });

  it("answers --help with the one-line commands instead of an option error", async () => {
    const { ctx, lines } = ctxFor(tmp(), fakeFetch([]).fn);
    expect(await main(["pr", "update", "--help"], ctx)).toBe(0);
    expect(lines.join("\n")).toContain("--append-text");
    expect(await main(["pr"], ctx)).toBe(0);
  });
});
