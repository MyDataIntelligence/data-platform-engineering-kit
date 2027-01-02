import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, sh, tmp, write } from "./helpers.js";
import { makeNamedRepo } from "./parity-helpers.js";
import { overflowOf, prWorld, type PrWorld } from "./prWorld.js";

const BRANCH = "feature/daily-export";
const SUMMARY = "The daily export lists all approved orders.";
const PARAGRAPHS = Array.from({ length: 55 }, (_, i) =>
  `Warehouse ${i + 1} received one daily report listing approved orders and their delivery dates.`);
const body = (n: number) => `## Summary\n\n${SUMMARY}\n\nThe sample includes the text --yes-comment in a field.\n\n${PARAGRAPHS.slice(0, n).join("\n\n")}\n\n## Tests\n\nNot run yet.\n`;
const LONG = body(PARAGRAPHS.length);
const NEAR_COUNT = 43;
const NEAR = body(NEAR_COUNT); // 3997 characters before the requested edit or the TL;DR
const SHORT = `## Summary\n\n${SUMMARY}\n\n## Tests\n\nNot run yet.\n`;
const TEST = ["pr", "tests", "add", "--pr", "42", "--name", "Daily export", "--link", "https://example.com/run/9",
  "--checked", "Orders approved on Monday", "--expected", "Two rows", "--actual", "Two rows with the original dates"];

function file(text: string): string {
  const folder = tmp();
  write(folder, "body.md", text);
  return join(folder, "body.md");
}

function setup(marker: NodeJS.ProcessEnv = { OPENCODE: "1" }, repo = makeRepo()) {
  const { dir, bare } = repo;
  const w = prWorld();
  const { ctx, lines, errs } = ctxFor(dir, w.fn);
  Object.assign(ctx.env, marker);
  write(dir, ".agents/skills/_shared/references/team.yaml", "language: en\nrepositories:\n  - name: test-repo\n    defaultTarget: main\n");
  write(dir, ".azuredevops/pull_request_template.md", "## Summary\n\n## Tests\n");
  const feature = (committed = true) => {
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "templates"]);
    sh(dir, ["push", "origin", "main"]);
    sh(dir, ["checkout", "-b", BRANCH]);
    write(dir, "README.md", "Orders per day.\n");
    if (committed) sh(dir, ["commit", "-am", "feat: export orders"]);
  };
  const existing = (description = SHORT, id = 42) => w.prs.set(id, {
    pullRequestId: id, title: "Orders", status: "active", isDraft: false, description,
    sourceRefName: `refs/heads/${BRANCH}`, targetRefName: "refs/heads/main",
  });
  const run = async (...args: string[]) => {
    lines.length = errs.length = 0;
    const start = w.calls.length;
    const code = await main(args, ctx);
    const writes = w.calls.slice(start).filter(c => c.method !== "GET").map(c => `${c.method} ${new URL(c.url).pathname}`);
    return { code, out: lines.join("\n"), err: errs.join("\n"), writes };
  };
  const ok = async (...args: string[]) => {
    const r = await run(...args);
    expect(r.code, r.err).toBe(0);
    return r;
  };
  const refused = async (...args: string[]) => {
    const r = await run(...args);
    expect(r.writes).toEqual([]);
    expect(r.code, r.err).toBe(3);
    expect(r.err).toMatch(/PR comment/i);
    expect(r.err).toMatch(/user/i);
    expect(r.err).toContain("--yes-comment");
    return r;
  };
  return { w, dir, bare, feature, existing, run, ok, refused };
}

function expectComplete(w: PrWorld, id: number, n = PARAGRAPHS.length) {
  const description: string = w.prs.get(id).description;
  const { text, count } = overflowOf(w, id);
  expect(description.length).toBeLessThanOrEqual(4000);
  expect(description).toContain('Continued in the PR comment "Full description"');
  expect(count).toBe(1);
  expect(text).toContain(PARAGRAPHS[n - 1]);
  expect(`${description}\n${text}`.match(/^Warehouse \d+ .*$/gm)).toEqual(PARAGRAPHS.slice(0, n));
}

function expectOnlyThreadPost(writes: string[]) {
  expect(writes).toEqual([expect.stringMatching(/^POST .*\/pullrequests\/42\/threads$/i)]);
}

describe("an agent creating or editing a PR with a long description", () => {
  it("creates an ordinary draft without a separate discussion", async () => {
    const t = setup();
    t.feature();
    const { out } = await t.ok("pr", "create", "--draft", "--body-file", file(SHORT), "--json");
    const { id } = JSON.parse(out);
    expect(t.w.prs.get(id)).toMatchObject({ isDraft: true, description: expect.stringContaining(SUMMARY) });
    expect(t.w.prs.get(id).description).not.toContain("Full description");
    expect(t.w.threads.get(id) ?? []).toEqual([]);
  });

  it.each(["--draft", "--anyway"])("stops before creating a PR or posting its remainder even with %s", async choice => {
    const t = setup({ CODEX_SESSION_ID: "test", DPEK_AUTOPILOT: "1" });
    t.feature();
    const result = await t.refused("pr", "create", choice, "--body-file", file(LONG));
    expect(result.err).toMatch(/shorten/i);
    expect(result.err).toContain("4000");
    expect(t.w.prs.size).toBe(0);
    expect(t.w.threads.size).toBe(0);
  });

  it("keeps the team's proof requirement independent of comment approval", async () => {
    const t = setup();
    write(t.dir, ".agents/skills/_shared/references/team.yaml", "language: en\npullRequest:\n  draftUntilCriteriaProven: true\n");
    t.feature();
    t.w.workItems.set(17, { id: 17, fields: {
      "System.WorkItemType": "User Story", "System.Title": "Daily orders",
      "Microsoft.VSTS.Common.AcceptanceCriteria": "<p>Export order 42.</p>",
    } });
    const remote = sh(t.bare, ["show-ref"]);
    const r = await t.run("pr", "create", "--target", "main", "--work-item", "17", "--body-file", file(LONG), "--yes-comment");
    expect(r.code, r.err).toBe(5);
    expect(r.err).toMatch(/--draft.*--anyway/);
    expect(r.writes).toEqual([]);
    expect(sh(t.bare, ["show-ref"])).toBe(remote);
  });

  it("previews the extra comment without publishing anything", async () => {
    const t = setup();
    t.feature();
    const remote = sh(t.bare, ["show-ref"]);
    const r = await t.ok("pr", "create", "--dry-run", "--body-file", file(LONG));
    expect(r.out).toMatch(/4000.*would.*PR comment/i);
    expect(r.writes).toEqual([]);
    expect(sh(t.bare, ["show-ref"])).toBe(remote);
  });

  it("leaves a developer's VS Code terminal able to publish the complete text", async () => {
    const t = setup({ TERM_PROGRAM: "vscode" });
    t.feature();
    const { out } = await t.ok("pr", "create", "--body-file", file(LONG), "--json");
    expectComplete(t.w, JSON.parse(out).id);
  });

  it("keeps the approved text and thread intact until an edit gets its own approval", async () => {
    const t = setup();
    t.feature();
    const { out } = await t.ok("pr", "create", "--body-file", file(LONG), "--yes-comment", "--json");
    const { id } = JSON.parse(out);
    expectComplete(t.w, id);
    const before = structuredClone(t.w.prs.get(id));
    const threads = structuredClone(t.w.threads.get(id));
    expect(threads).toMatchObject([{ status: "closed" }]);
    const more = "All orders for Tuesday were delivered on the same day. ".repeat(8).trim();
    const args = ["pr", "update", "--pr", String(id), "--section", "Tests", "--replace-file", file(more), "--draft", "true"];
    await t.refused(...args);
    expect(t.w.prs.get(id)).toEqual(before);
    expect(t.w.threads.get(id)).toEqual(threads);
    const update = await t.ok(...args, "--yes-comment");
    expect(update.writes.some(w => w.startsWith("POST "))).toBe(false);
    expect(t.w.prs.get(id)).toMatchObject({ isDraft: true, description: expect.stringContaining(more) });
    expectComplete(t.w, id);
  });

  it("keeps an existing PR and its review intact when pr create would now need a comment", async () => {
    const t = setup();
    t.feature();
    t.existing();
    const review = [{ id: 1, status: "active", comments: [{ id: 1, content: "Check Monday's orders." }] }];
    t.w.threads.set(42, structuredClone(review));
    await t.refused("pr", "create", "--overwrite-sections", "--draft", "--title", "New title", "--body-file", file(LONG));
    expect(t.w.prs.get(42)).toMatchObject({ title: "Orders", description: SHORT, isDraft: false });
    expect(t.w.threads.get(42)).toEqual(review);
  });

  it("requires new permission to repair a failed post and resumes on the original PR", async () => {
    const t = setup();
    t.feature();
    const args = ["pr", "create", "--body-file", file(LONG)];
    t.w.fail = c => c.method === "POST" && c.url.includes("/threads?") ? { status: 503, message: "Unavailable" } : undefined;
    const failed = await t.run(...args, "--yes-comment");
    expect(failed.code).not.toBe(0);
    expect(failed.err).toContain("503");
    const [id] = t.w.prs.keys();
    const before = t.w.prs.get(id).description;
    t.w.fail = undefined;
    await t.refused(...args);
    expect(t.w.prs.get(id).description).toBe(before);
    await t.ok(...args, "--yes-comment");
    expect(t.w.prs.size).toBe(1);
    expectComplete(t.w, id);
  });

  it.each([
    ["update", ["pr", "update", "--pr", "42", "--section", "Tests", "--replace-text", "Two orders were received in each warehouse."]],
    ["fill", ["pr", "fill", "--pr", "42", "--set", "Release summary=Each warehouse now gets a report every morning."]],
    ["tldr", ["pr", "tldr", "--pr", "42"]],
    ["tests add without a details file", TEST],
  ] as const)("checks the final description when %s takes it over the limit", async (name, args) => {
    const t = setup({ CLAUDECODE: "1" });
    if (name === "fill") {
      write(t.dir, ".azuredevops/pull_request_template.md", "## Summary\n\n## Tests\n\n## Release\n\n- Release summary: <one sentence>\n");
      t.feature();
    }
    expect(NEAR.length).toBeLessThanOrEqual(4000);
    t.existing(NEAR);
    const r = await t.refused(...args);
    expect(r.err).toContain("4000");
    expect(t.w.prs.get(42).description).toBe(NEAR);
    await t.ok(...args, "--yes-comment");
    expectComplete(t.w, 42, NEAR_COUNT);
  });

  it("does not turn a missing text argument into consent when repairing an empty shell value", async () => {
    const t = setup();
    t.existing(NEAR);
    for (const args of [["update", "--section", "Tests", "--replace-text"], ["tldr", "--text"]]) {
      const r = await t.run("pr", ...args, "--yes-comment", "--pr", "42");
      expect(r.writes).toEqual([]);
      expect(r.code).not.toBe(0);
    }
    expect(t.w.prs.get(42).description).toBe(NEAR);
  });

  it("keeps scoped edits inside the description even with approval", async () => {
    const t = setup();
    t.existing(NEAR);
    const proof = file("Order 42 was approved. The daily report lists it once.");
    for (const args of [["--evidence-file", proof], ["--keep-rest", "--section", "Tests", "--append-file", proof]]) {
      const r = await t.run("pr", "update", "--pr", "42", ...args, "--yes-comment");
      expect(r.writes).toEqual([]);
      expect(r.code).not.toBe(0);
      expect(r.err).toContain(args[0]);
    }
    expect(t.w.prs.get(42).description).toBe(NEAR);
  });

  it("checks the live PR revision before posting even an approved overflow", async () => {
    const t = setup();
    t.existing(NEAR);
    t.w.prs.get(42).lastMergeSourceCommit = { commitId: "a".repeat(40) };
    t.w.fail = c => {
      if (c.method === "GET" && c.url.includes("/threads?"))
        t.w.prs.get(42).lastMergeSourceCommit = { commitId: "b".repeat(40) };
      return undefined;
    };
    const r = await t.run("pr", "update", "--pr", "42", "--section", "Tests", "--replace-file", file("Two orders received on Tuesday."), "--yes-comment");
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/revision.*changed/i);
    expect(r.writes).toEqual([]);
    expect(t.w.prs.get(42).description).toBe(NEAR);
  });
});

describe("a separate PR comment", () => {
  const details = "Monday's report contained two approved orders.";
  const comment = () => ["pr", "comment", "--pr", "42", "--title", "Order counts", "--closed", "--body-file", file(details)];

  it("still allows a requested reply in an existing review thread", async () => {
    const t = setup();
    t.existing();
    t.w.threads.set(42, [{ id: 7, status: "active", comments: [{ id: 1, content: "Check Monday's orders." }] }]);
    const input = tmp();
    write(input, "replies.yaml", `- threadId: 7\n  text: "${details}"\n`);
    const r = await t.ok("comments", "reply", "--pr", "42", "--replies-file", join(input, "replies.yaml"));
    expect(r.writes).toEqual([expect.stringMatching(/^POST .*\/threads\/7\/comments$/i)]);
    expect(t.w.threads.get(42)).toMatchObject([{ id: 7, comments: [{ id: 1 }, { content: details }] }]);
  });

  it("only takes a parsed boolean option as approval, for one command", async () => {
    const t = setup({ DPEK_AGENT: "editor" });
    t.existing();
    const args = ["pr", "comment", "--pr", "42", "--body-file", file("A field contains --yes-comment.")];
    await t.refused(...args, "--title=--yes-comment");
    await t.refused(...args, "--title", "Example", "--", "--yes-comment");
    const invalid = await t.run(...args, "--title", "Example", "--yes-comment=false");
    expect(invalid.code).not.toBe(0);
    expect(invalid.writes).toEqual([]);
    await t.ok(...args, "--title", "Example", "--yes-comment");
    await t.refused(...args, "--title", "Another example");
    expect(t.w.threads.get(42)).toMatchObject([{ status: "active", comments: [{ content: "**Example**\n\nA field contains --yes-comment." }] }]);
  });

  it("previews a linked comment, then writes the comment and its link only with consent", async () => {
    const t = setup({ GITHUB_COPILOT_CLI: "1" });
    t.existing();
    const args = [...comment(), "--link-section", "Tests"];
    const dry = await t.ok(...args, "--dry-run");
    expect(dry.out).toMatch(/dry-run:.*threads/i);
    expect(dry.writes).toEqual([]);
    await t.refused(...args);
    expect(t.w.prs.get(42).description).toBe(SHORT);
    await t.ok(...args, "--yes-comment");
    expect(t.w.threads.get(42)).toMatchObject([{ status: "closed", comments: [{ content: `**Order counts**\n\n${details}` }] }]);
    expect(t.w.prs.get(42).description).toContain("discussionId=1");
  });

  it("keeps a comment dry run read-only in a repository named queries", async () => {
    const t = setup({ OPENCODE: "1" }, makeNamedRepo(tmp(), "queries"));
    t.existing();
    const r = await t.ok(...comment(), "--dry-run", "--yes-comment");
    expect(r.writes).toEqual([]);
    expect(r.out).toMatch(/would POST .*\/queries\/pullrequests\/42\/threads/i);
    expect(t.w.threads.size).toBe(0);
  });

  it.each([
    ["comment", 200], ["comment", 504], ["tests add", 200], ["tests add", 504],
  ] as const)("leaves %s unlinked after an unconfirmed POST (HTTP %i)", async (route, status) => {
    const t = setup();
    t.existing();
    t.w.fail = c => {
      if (c.method !== "POST" || !c.url.includes("/threads?")) return;
      t.w.threads.set(42, [{ id: 1, status: "closed", comments: [{ id: 1, content: c.body.comments[0].content }] }]);
      return { status, message: "No thread id" };
    };
    const args = route === "comment" ? [...comment(), "--link-section", "Tests"] : [...TEST, "--details-file", file(details)];
    const r = await t.run(...args, "--yes-comment");
    expect(r.code).not.toBe(0);
    expectOnlyThreadPost(r.writes);
    expect(t.w.prs.get(42).description).toBe(SHORT);
    expect(t.w.threads.get(42)).toMatchObject([{ comments: [{ content: expect.stringContaining(details) }] }]);
    expect(r.err).toMatch(/check|inspect/i);
    expect(`${r.out}\n${r.err}`).not.toContain("discussionId=undefined");
  });

  it("adds a test row on its own and asks separately for the detail thread", async () => {
    const t = setup();
    t.existing();
    await t.ok(...TEST);
    const row = t.w.prs.get(42).description;
    expect(row).toContain("Two rows with the original dates");
    expect(t.w.threads.get(42) ?? []).toEqual([]);
    const args = [...TEST, "--details-file", file(details)];
    await t.refused(...args);
    expect(t.w.prs.get(42).description).toBe(row);
    await t.ok(...args, "--yes-comment");
    expect(t.w.threads.get(42)).toMatchObject([{ status: "closed", comments: [{ content: `**Test: Daily export**\n\n${details}` }] }]);
    const updated = t.w.prs.get(42).description;
    expect(updated).toContain("discussionId=1");
    expect(updated.match(/Two rows with the original dates/g)).toHaveLength(1);
  });

  it("does not accept missing evidence just because the comment was requested", async () => {
    const t = setup();
    t.existing();
    const r = await t.run(...TEST.slice(0, -2), "--details-file", file(details), "--yes-comment");
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("--actual");
    expect(r.writes).toEqual([]);
  });

  it.each(["read denied", "PATCH denied", "PATCH lost", "PATCH saved but unconfirmed"])("keeps the approved detail linked after a failure (%s)", async fault => {
    const t = setup();
    t.existing();
    const args = [...TEST, "--details-file", file(details)];
    const saved = fault === "PATCH saved but unconfirmed";
    let attempted = false;
    t.w.fail = c => {
      if (!t.w.threads.get(42)?.length || !/pullrequests\/42\?/i.test(c.url)) return;
      if (c.method === "GET" && (fault === "read denied" || (saved && attempted))) return { status: 403, message: "Denied" };
      if (c.method !== "PATCH") return;
      attempted = true;
      if (fault === "PATCH denied") return { status: 403, message: "Denied" };
      if (saved) Object.assign(t.w.prs.get(42), c.body);
      return { status: 504, message: "No confirmation" };
    };
    const r = await t.run(...args, "--yes-comment");
    expect(r.code).not.toBe(0);
    expect(r.writes.map(w => w.split(" ")[0])).toEqual(fault === "read denied" ? ["POST"] : ["POST", "PATCH"]);
    expect(r.err).toContain(fault.endsWith("denied") ? "403" : "test row may already be saved");
    const link = /https?:\/\/\S+discussionId=1/.exec(r.err)?.[0];
    expect(link).toBeDefined();
    expect(r.err).toContain("Inspect the comment and test row.");
    expect(r.err).toContain(`--pr "${link!.split("?")[0]}"`);
    expect(r.err).toMatch(/same input including --details-file.*comment is unchanged.*row is missing.*approval still applies/);
    if (saved) expect(t.w.prs.get(42).description).toContain(`[details](${link})`);
    else expect(t.w.prs.get(42).description).toBe(SHORT);

    t.w.fail = undefined;
    await t.refused(...args);
    const retry = await t.ok(...args, "--yes-comment");
    expect(retry.writes).toEqual(saved ? [] : [expect.stringMatching(/^PATCH .*\/pullrequests\/42$/i)]);
    expect(t.w.calls.filter(c => c.method === "POST")).toHaveLength(1);
    expect(t.w.threads.get(42)).toMatchObject([{ id: 1, status: "closed", comments: [{ content: expect.stringContaining(details) }] }]);
    const row = t.w.prs.get(42).description;
    expect(row).toContain(`[details](${link})`);
    expect(row.match(/Two rows with the original dates/g)).toHaveLength(1);
  });

  it("resumes a compact test on the original PR after switching branches", async () => {
    const t = setup();
    sh(t.dir, ["checkout", "-b", BRANCH]);
    t.existing();
    const args = ["pr", "tests", "add", "--link", "https://example.com/run/9", "--name", "Daily export",
      "--as-is", "--details-file", file(details), "--yes-comment"];
    t.w.fail = c => c.method === "PATCH" ? { status: 403, message: "Denied" } : undefined;
    const failed = await t.run(...args);
    expect(failed.code).toBe(1);
    expect(t.w.threads.get(42)).toHaveLength(1);
    expect(t.w.prs.get(42).description).toBe(SHORT);
    const target = /--pr "([^"]+)"/.exec(failed.err)?.[1];
    expect(target).toBe("https://dev.azure.com/ferron-org/test-project/_git/test-repo/pullrequest/42");

    t.w.fail = undefined;
    sh(t.dir, ["checkout", "-b", "other"]);
    t.existing(SHORT, 43);
    t.w.prs.get(43).sourceRefName = "refs/heads/other";
    const retry = [...args, "--pr", target!];
    expect((await t.ok(...retry)).writes).toEqual([expect.stringMatching(/^PATCH .*\/pullrequests\/42$/i)]);
    expect((await t.ok(...retry)).writes).toEqual([]);
    expect(t.w.calls.filter(c => c.method === "POST")).toHaveLength(1);
    expect(t.w.prs.get(43).description).toBe(SHORT);
    expect(t.w.threads.get(43)).toBeUndefined();
    const row = t.w.prs.get(42).description;
    expect(row).toContain("[Daily export](https://example.com/run/9)<!-- dpek:at unknown -->");
    expect(row).toContain(`[details](${target}?_a=overview&discussionId=1)`);
    expect(row.match(/discussionId=1/g)).toHaveLength(1);
  });

  it.each(["comment", "tests add"])("approval of a %s detail does not authorize a second comment for overflow", async route => {
    const t = setup();
    t.existing(NEAR);
    const args = route === "comment" ? [...comment(), "--link-section", "Tests"] : [...TEST, "--details-file", file(details)];
    const r = await t.run(...args, "--yes-comment");
    expect(r.code).not.toBe(0);
    expectOnlyThreadPost(r.writes);
    expect(t.w.prs.get(42).description).toBe(NEAR);
    expect(t.w.threads.get(42)).toMatchObject([{ status: "closed", comments: [{ content: expect.stringContaining(details) }] }]);
    const link = /https?:\/\/\S+discussionId=1/.exec(`${r.out}\n${r.err}`)?.[0];
    expect(link).toBeDefined();
    expect(r.err).toContain("--yes-comment");
    if (route === "tests add") {
      expect(r.err).toContain("Shorten the test row");
      expect(r.err).not.toContain("Retry with the same input");
    }
    const resume = route === "comment"
      ? ["pr", "update", "--pr", "42", "--section", "Tests", "--append-file", file(`Details: [Order counts](${link})`)]
      : TEST;
    await t.ok(...resume, "--yes-comment");
    expect(t.w.prs.get(42).description).toContain(route === "comment" ? "discussionId=1" : "Two rows with the original dates");
    expect(t.w.threads.get(42)).toHaveLength(2);
    expect(t.w.threads.get(42)![0].comments[0].content).toContain(details);
    expectComplete(t.w, 42, NEAR_COUNT);
  });
});

describe("batch PR comments", () => {
  const command = () => `pr comment --title "Daily export" --body-file "${file("Two approved orders.")}"`;

  it.each([["--yes-comment", "{target}"], ["yes-comment", "--{target}"], ["--dry-run", "{target}"]])("a target %s cannot supply an option", async (target, option) => {
    const t = setup();
    t.existing();
    const r = await t.run("batch", "--select", `ids:${target}`, "--run", `${command()} --pr 42 ${option}`);
    expect(r.writes).toEqual([]);
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/target cannot supply/i);
  });

  it.each(["outer", "inner"])("keeps an %s dry run read-only across targets", async scope => {
    const t = setup();
    t.existing();
    t.existing(SHORT, 43);
    const run = `${command()} --pr {target} --yes-comment`;
    const args = scope === "inner" ? [run + " --dry-run"] : [run, "--dry-run"];
    const r = await t.ok("batch", "--select", "ids:42,43", "--parallel", "2", "--run", ...args);
    expect(r.writes).toEqual([]);
    expect(r.out).toContain("dry-run");
    expect(r.out).toMatch(/2 target|2\/2 ok/);
    expect(t.w.threads.size).toBe(0);
  });

  it("uses the requested targets once each without authorizing the next batch", async () => {
    const t = setup();
    t.existing();
    t.existing(SHORT, 43);
    const args = ["batch", "--select", "ids:42,43", "--parallel", "2", "--run"];
    const post = `${command()} --pr {target}`;
    const approved = await t.ok(...args, post + " --yes-comment");
    expect(approved.writes).toHaveLength(2);
    const other = await t.run(...args, post);
    expect(other.code).not.toBe(0);
    expect(other.writes).toEqual([]);
    for (const id of [42, 43]) expect(t.w.threads.get(id)).toHaveLength(1);
  });

  it("stops a nested batch even if a global option precedes its name", async () => {
    const t = setup();
    t.existing();
    const nested = `--json batch --select ids:{target} --run '${command()} --pr {target} --yes-comment'`;
    const r = await t.run("batch", "--select", "ids:42", `--run=${nested}`);
    expect(r.code).not.toBe(0);
    expect(r.writes).toEqual([]);
    expect(r.out, r.err).toContain("not batch");
  });

  it("does not reuse approval stored with a failed command", async () => {
    const t = setup();
    t.existing();
    t.w.fail = c => c.method === "POST" && c.url.includes("/threads?") ? { status: 403, message: "Denied" } : undefined;
    const first = await t.run("batch", "--select", "ids:42", "--run", `${command()} --pr {target} --yes-comment`, "--json");
    expect(first.code).not.toBe(0);
    expectOnlyThreadPost(first.writes);
    t.w.fail = undefined;
    const retry = await t.run("batch", "--retry-failed", JSON.parse(first.out).id);
    expect(retry.writes).toEqual([]);
    expect(retry.code).not.toBe(0);
    expect(`${retry.out}\n${retry.err}`).toMatch(/user|--yes-comment/);
    expect(t.w.threads.size).toBe(0);
  });
});

describe("PR creation through other commands", () => {
  it("guards browse pr when the story criteria alone need an extra comment", async () => {
    const w = prWorld();
    const head = "a".repeat(40);
    const git = fakeFetch([
      { match: /\/refs\?/, respond: () => ({ body: { value: [{ name: `refs/heads/${BRANCH}`, objectId: head }] } }) },
      { match: /\/commits\/[a-f0-9]+\?/, respond: () => ({ body: { commitId: head, comment: SUMMARY } }) },
    ]);
    w.workItems.set(17, { id: 17, fields: {
      "System.WorkItemType": "User Story", "System.Title": "Daily orders",
      "Microsoft.VSTS.Common.AcceptanceCriteria": PARAGRAPHS.map((text, i) => `<p>${i + 1}. ${text}</p>`).join(""),
    } });
    const { ctx, lines, errs } = ctxFor(tmp(), (input, init) =>
      /\/(refs\?|commits\/)/.test(String(input)) ? git.fn(input, init) : w.fn(input, init));
    Object.assign(ctx.env, { DPEK_ADO_ORG: "ferron-test", DPEK_COMMON_ROOTS: "none", OPENCODE: "1" });
    const args = ["browse", "pr", "--project", "test-project", "--repo", "test-repo", "--branch", BRANCH, "--story", "17", "--draft"];
    expect(await main(args, ctx), errs.join("\n")).toBe(3);
    expect(JSON.parse(lines[0]).error.message).toContain("--yes-comment");
    expect(w.calls.filter(c => c.method !== "GET")).toEqual([]);
    expect(await main([...args, "--yes-comment"], ctx), errs.join("\n")).toBe(0);
    const { id } = JSON.parse(lines.at(-1)!).pr;
    expect(w.prs.get(id).description).toContain("Full description");
    expect(overflowOf(w, id)).toMatchObject({ count: 1, text: expect.stringContaining(PARAGRAPHS.at(-1)!) });
  });

  it("checks consent before copying a split description to another PR", async () => {
    const t = setup();
    t.existing();
    t.existing(SHORT, 43);
    await t.ok("pr", "update", "--pr", "42", "--body-file", file(LONG), "--yes-comment");
    const args = ["pr", "copy", "--from", "42", "--to", "43"];
    await t.refused(...args);
    expect(t.w.prs.get(43).description).toBe(SHORT);
    await t.ok(...args, "--yes-comment");
    expectComplete(t.w, 42);
    expectComplete(t.w, 43);
  });

  it("reports the push made by commit --pr and resumes with the same commit", async () => {
    const t = setup();
    t.feature(false);
    const args = ["commit", "--pr", "--subject", "export orders", "--body-file", file(LONG), "--draft", "--json"];
    const r = await t.run(...args);
    expect(r.writes).toEqual([]);
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/pushed.*--yes-comment/i);
    const head = sh(t.dir, ["rev-parse", "HEAD"]);
    expect(sh(t.bare, ["rev-parse", BRANCH])).toBe(head);
    const done = await t.ok(...args, "--yes-comment");
    expect(sh(t.dir, ["rev-parse", "HEAD"])).toBe(head);
    expectComplete(t.w, JSON.parse(done.out).id);
  });

  it("guards the PR made from a cherry-picked branch after the push", async () => {
    const t = setup();
    t.feature();
    const args = ["cherry-pick", "--from", sh(t.dir, ["rev-parse", "HEAD"]), "--to", "main", "--pr", "--body-file", file(LONG)];
    const r = await t.run(...args);
    expect(r.writes).toEqual([]);
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/pushed.*--yes-comment/i);
    await t.ok(...args, "--yes-comment");
    expect(t.w.prs.size).toBe(1);
    expectComplete(t.w, [...t.w.prs.keys()][0]);
  });

  it("checks a per-repository description on pr create --all-repos", async () => {
    const t = setup();
    t.feature();
    const parent = dirname(t.dir);
    const other = makeNamedRepo(parent, "repo-b");
    sh(other.dir, ["checkout", "-b", BRANCH]);
    const repos = [{ name: "test-repo", source: t.dir, path: t.dir }, { name: "repo-b", source: other.dir, path: other.dir }];
    write(parent, ".dpek-set.json", JSON.stringify({ story: 0, branch: BRANCH, repos }));
    const bodies = tmp();
    write(bodies, "test-repo.md", LONG);
    const args = ["pr", "create", "--all-repos", "--body-dir", bodies, "--target", "main", "--draft", "--json"];
    const r = await t.run(...args);
    expect(r.writes).toEqual([]);
    expect(r.code).not.toBe(0);
    expect(JSON.parse(r.out).repos).toMatchObject([
      { repo: "test-repo", failed: true, error: expect.stringContaining("--yes-comment") },
      { repo: "repo-b", failed: false, result: expect.stringContaining("no commits ahead") },
    ]);
    await t.ok(...args, "--yes-comment");
    expect(t.w.prs.size).toBe(1);
    expectComplete(t.w, [...t.w.prs.keys()][0]);
  });
});
