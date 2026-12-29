import { chmodSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AdoClient, AdoWriteUncertain, parseRemote } from "../src/lib/ado.js";
import { DpekError } from "../src/lib/errors.js";
import { recoverCreatedPr } from "../src/lib/prRecover.js";
import { main, commands } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, sh, tmp, write, type Route } from "./helpers.js";

const PATH = "git/repositories/test-repo/pullrequests";
const REMOTE = parseRemote("https://dev.azure.com/ferron-org/test-project/_git/test-repo");
const REPO = { id: "repo-guid", name: "test-repo", project: { id: "project-guid", name: "test-project" } };
const TEAM = "language: en\nrepositories:\n  - name: test-repo\n    defaultTarget: main\npullRequest:\n  tldr: false\n";

type Fault = "ok" | "504" | "408" | "500" | "network" | "cut-body" | "truncated" | "empty" | "empty-body" | "null" | "html" | "refused";
function world(fault: Fault, opts: { story?: boolean; mutate?: (pr: any) => void; detail?: (pr: any) => any; refs?: (sha: string, branch: string) => any; links?: any[]; team?: string; extra?: Route[]; body?: string; rejectPush?: boolean } = {}) {
  const { dir, bare } = makeRepo();
  write(dir, ".azuredevops/pull_request_template.md", "## Summary\n\n## Tests\n");
  write(dir, ".agents/skills/_shared/references/team.yaml", opts.team ?? TEAM);
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-m", "chore: configure"]);
  sh(dir, ["push", "origin", "main"]);
  const branch = opts.story ? "feature/1234-export" : "feature/export";
  sh(dir, ["checkout", "-b", branch]);
  write(dir, "src/export.py", "print('invoice export')\n");
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-m", "fix: export invoice"]);
  const head = sh(dir, ["rev-parse", "HEAD"]);
  if (opts.rejectPush) {
    write(bare, "hooks/pre-receive", "#!/bin/sh\nexit 1\n");
    chmodSync(join(bare, "hooks/pre-receive"), 0o755);
  }
  const input = tmp();
  write(input, "body.md", opts.body ?? "## Tests\n\nThe invoice identifier is quoted.\n");
  const prs: any[] = [];
  const f = fakeFetch([
    ...(opts.extra ?? []),
    { match: /pullrequests\?/, respond: () => ({ body: { value: prs } }) },
    { method: "POST", match: /pullrequests\?/, respond: (c) => {
      if (fault === "refused") return { status: 400, body: { message: "Invalid title" } };
      const pr = { ...c.body, pullRequestId: 42, status: "active", repository: REPO, lastMergeSourceCommit: { commitId: head } };
      opts.mutate?.(pr);
      prs.push(pr);
      if (fault === "network") throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
      if (fault === "504" || fault === "408" || fault === "500") return { status: Number(fault), body: { message: "Gateway response was not received" } };
      if (fault === "truncated") return { text: '{"pullRequestId":' };
      if (fault === "empty") return { body: {} };
      if (fault === "empty-body") return { text: "" };
      if (fault === "null") return { text: "null" };
      if (fault === "html") return { text: "<html><title>Proxy failure</title></html>", headers: { "content-type": "text/html" } };
      return { body: pr };
    } },
    { match: /pullrequests\/42\?/i, respond: () => ({ body: opts.detail ? opts.detail(prs[0]) : prs[0] }) },
    { match: /pullrequests\/42\/workitems\?/i, respond: () => ({ body: { value: opts.links ?? prs[0]?.workItemRefs ?? [] } }) },
    { match: /repositories\/test-repo\?/i, respond: () => ({ body: REPO }) },
    { match: /repositories\/test-repo\/refs\?/i, respond: () => ({ body: opts.refs ? opts.refs(head, branch) : { value: [{ name: "refs/heads/" + branch, objectId: head }] } }) },
    { match: /wit\/workitems\/1234\?/i, respond: () => ({ body: { id: 1234, fields: { "System.Title": "Invoice export", "System.State": "Active", "System.WorkItemType": "User Story", "Microsoft.VSTS.Common.AcceptanceCriteria": "" }, relations: [] } }) },
    { method: "PATCH", match: /pullrequests\/42\/properties\?/i, respond: () => ({ body: {} }) },
  ]);
  const fetchFn: typeof fetch = async (input, init) => {
    const res = await f.fn(input, init);
    if (fault === "cut-body" && init?.method === "POST" && /pullrequests\?/.test(String(input))) {
      res.text = async () => { throw new DOMException("body interrupted", "AbortError"); };
    }
    return res;
  };
  const ctx = ctxFor(dir, fetchFn);
  const run = (extra: string[] = []) => main(["pr", "create", "--draft", "--summary-text", "Export invoice identifiers.", "--body-file", join(input, "body.md"), "--json", ...extra], ctx.ctx, commands);
  const writeCalls = () => f.calls.filter(c => c.method !== "GET");
  const createCalls = () => f.calls.filter(c => c.method === "POST" && /pullrequests\?/.test(c.url));
  return { ...ctx, run, f, prs, head, branch, bare, dir, writeCalls, createCalls };
}

describe("Azure DevOps distinguishes an unconfirmed mutation from an ordinary refusal", () => {
  const call = (status: number, response?: string, headers?: Record<string, string>) => {
    const f = fakeFetch([{ method: "POST", match: /./, respond: () => ({ status, ...(response === undefined ? { body: { message: "refused" } } : { text: response }), headers }) }]);
    return { client: new AdoClient(REMOTE, async () => "Basic synthetic", f.fn), calls: f.calls };
  };

  it.each([408, 500, 502, 503, 504])("an HTTP %i write is uncertain, and is never resent", async status => {
    const { client, calls } = call(status);
    await expect(client.post(PATH, {})).rejects.toMatchObject({ name: "AdoWriteUncertain", status, method: "POST", path: PATH });
    expect(calls).toHaveLength(1);
  });

  it.each([400, 401, 403, 404, 409, 422, 203])("HTTP %i is a normal rejection, not an uncertain write", async status => {
    const { client, calls } = call(status);
    const e = await client.post(PATH, {}).catch(e => e);
    expect(e).toBeInstanceOf(DpekError);
    expect(e).not.toBeInstanceOf(AdoWriteUncertain);
    expect(calls).toHaveLength(1);
  });

  it("a body read interrupted after an explicit 400 does not become an uncertain write", async () => {
    const fetchFn: typeof fetch = async () => {
      const response = new Response("bad request", { status: 400 });
      response.text = async () => { throw new DOMException("body interrupted", "AbortError"); };
      return response;
    };
    const c = new AdoClient(REMOTE, async () => "Basic synthetic", fetchFn);
    expect(await c.post(PATH, {}).catch(e => e)).not.toBeInstanceOf(AdoWriteUncertain);
  });

  it("auth acquisition and explicit HTML sign-in keep their ordinary errors", async () => {
    const f = fakeFetch([]);
    const c = new AdoClient(REMOTE, async () => { throw new DpekError("sign in first"); }, f.fn);
    const e = await c.post(PATH, {}).catch(e => e);
    expect(e).not.toBeInstanceOf(AdoWriteUncertain);
    expect(f.calls).toHaveLength(0);
    const html = call(200, "<html><title>Sign in</title></html>", { "content-type": "text/html" });
    expect(await html.client.post(PATH, {}).catch(e => e)).not.toBeInstanceOf(AdoWriteUncertain);
  });

  it("a read-only POST or a caller-side serialization failure is never an uncertain mutation", async () => {
    const { client, calls } = call(504);
    expect(await client.post("wit/wiql", { query: "x" }).catch(e => e)).not.toBeInstanceOf(AdoWriteUncertain);
    const cyclic: any = {};
    cyclic.self = cyclic;
    expect(await client.post(PATH, cyclic).catch(e => e)).not.toBeInstanceOf(AdoWriteUncertain);
    expect(calls).toHaveLength(1);
  });
});

describe("pr create: recovery after an uncertain new PR response", () => {
  it.each(["504", "408", "500", "network", "cut-body", "truncated", "empty", "empty-body", "null", "html"] as const)("verifies a persisted PR after %s without a second write", async fault => {
    const w = world(fault, { story: true });
    expect(await w.run()).toBe(0);
    expect(JSON.parse(w.lines[0])).toMatchObject({ id: 42, action: "recovered", url: expect.stringContaining("/pullrequest/42") });
    expect(w.prs).toHaveLength(1);
    expect(w.prs[0].description).toContain("The invoice identifier is quoted.");
    expect(w.prs[0].isDraft).toBe(true);
    expect(w.writeCalls().map(c => c.method)).toEqual(["POST"]);
    expect(w.f.calls.filter(c => /\/refs\?/.test(c.url))).toHaveLength(1);
    expect(w.f.calls.filter(c => /pullrequests\/42\/workitems/i.test(c.url))).toHaveLength(1);
    expect(w.f.calls.some(c => /searchCriteria.targetRefName=refs%2Fheads%2Fmain/.test(c.url))).toBe(true);
    expect(sh(w.bare, ["rev-parse", w.branch])).toBe(w.head);
  });

  it("ordinary successful create and dry run have no recovery requests", async () => {
    const normal = world("ok");
    expect(await normal.run()).toBe(0);
    expect(JSON.parse(normal.lines[0]).action).toBe("created");
    expect(normal.writeCalls().map(c => c.method)).toEqual(["POST", "PATCH"]);
    expect(normal.f.calls.some(c => /\/refs\?|pullrequests\/42\?/i.test(c.url))).toBe(false);
    const dry = world("504");
    expect(await dry.run(["--dry-run"])).toBe(0);
    expect(dry.writeCalls()).toHaveLength(0);
    expect(dry.f.calls.some(c => /\/refs\?|pullrequests\/42\?/i.test(c.url))).toBe(false);
  });

  it("does not recover a definitive rejected POST", async () => {
    const w = world("refused");
    expect(await w.run()).toBe(1);
    expect(w.errs.join("\n")).toContain("Invalid title");
    expect(w.createCalls()).toHaveLength(1);
    expect(w.f.calls.filter(c => /pullrequests\?/.test(c.url) && c.method === "GET")).toHaveLength(1);
  });

  it.each([
    ["title", (p: any) => { p.title = "someone else's"; }],
    ["description", (p: any) => { p.description += "altered"; }],
    ["draft state", (p: any) => { p.isDraft = false; }],
    ["branch", (p: any) => { p.sourceRefName = "refs/heads/other"; }],
    ["target", (p: any) => { p.targetRefName = "refs/heads/other"; }],
    ["status", (p: any) => { p.status = "completed"; }],
    ["malformed PR source commit", (p: any) => { p.lastMergeSourceCommit = { commitId: 12345 }; }],
    ["malformed project id", (p: any) => { p.repository = { ...REPO, project: { id: 8 } }; }],
    ["PR source commit", (p: any) => { p.lastMergeSourceCommit = { commitId: "a".repeat(40) }; }],
    ["repository", (p: any) => { p.repository = { ...REPO, id: "different" }; }],
    ["project", (p: any) => { p.repository = { ...REPO, project: { id: "different", name: REPO.project.name } }; }],
    ["fork", (p: any) => { p.forkSource = { repository: { id: "different" } }; }],
  ] as const)("refuses a mismatch in %s, without any further mutation", async (_, mutate) => {
    const w = world("504", { mutate });
    expect(await w.run()).toBe(1);
    expect(w.writeCalls().map(c => c.method)).toEqual(["POST"]);
    expect(w.errs.join("\n")).toContain("No further create request was sent after the uncertain response");
  });

  it("does not recommend a new link after an incomplete read during PR recovery", async () => {
    const w = world("504", { story: true, extra: [
      { match: /pullrequests\/42\/workitems\?/i, respond: () => ({ body: { count: 1, value: [] } }) },
    ] });
    expect(await w.run()).toBe(1);
    expect(w.errs.join("\n")).toContain("required story links could not be read");
    expect(w.errs.join("\n")).not.toContain("required story link is missing");
    expect(w.f.calls.filter((c) => c.method === "POST")).toHaveLength(1);
    expect(w.f.calls.some((c) => c.method === "PATCH")).toBe(false);
  });

  it("refuses a missing required story link, a different remote head and an unreadable remote ref", async () => {
    const badLink = world("504", { story: true, links: [] });
    expect(await badLink.run()).toBe(1);
    expect(badLink.errs.join("\n")).toContain("required story link is missing");
    const moved = world("504", { refs: (_, branch) => ({ value: [{ name: "refs/heads/" + branch, objectId: "f".repeat(40) }] }) });
    expect(await moved.run()).toBe(1);
    expect(moved.errs.join("\n")).toContain("pushed source ref does not equal");
    const unreadable = world("504", { extra: [{ match: /\/refs\?/, respond: () => ({ status: 403 }) }] });
    expect(await unreadable.run()).toBe(1);
    expect(unreadable.errs.join("\n")).toContain("source ref could not be read");
    for (const w of [badLink,moved,unreadable]) expect(w.writeCalls().map(c => c.method)).toEqual(["POST"]);
  });

  it("rejects malformed source and link ids with recovery advice", async () => {
    const badLink = world("504", { story: true, links: [{ id: [1234] }] });
    const badHead = world("504", { refs: (_, branch) => ({ value: [{ name: "refs/heads/" + branch, objectId: 42 }] }) });
    for (const w of [badLink, badHead]) {
      expect(await w.run()).toBe(1);
      expect(w.writeCalls().map(c => c.method)).toEqual(["POST"]);
      expect(w.errs.join("\n")).toContain("No further create request was sent after the uncertain response");
    }
  });

  it("a new PR without computed merge source still needs and can prove the exact remote ref", async () => {
    const w = world("504", { mutate: p => { delete p.lastMergeSourceCommit; } });
    expect(await w.run()).toBe(0);
    expect(w.writeCalls().map(c => c.method)).toEqual(["POST"]);
    expect(w.f.calls.some(c => /\/refs\?/.test(c.url))).toBe(true);
  });

  it("no match, multiple matches or incomplete pagination never become success", async () => {
    const none = world("504", { mutate: p => { p.status = "abandoned"; } });
    expect(await none.run()).toBe(1);
    expect(none.errs.join("\n")).toContain("no matching active pull request");
    expect(none.errs.join("\n")).toContain('dpek pr list --status active --repo "test-repo" --branch "refs/heads/feature/export" --fresh --json');
    expect(none.errs.join("\n")).toContain("refs/heads/main");
    expect(none.errs.join("\n")).toContain("An empty list does not prove");
    let reads = 0;
    const multi = world("504", { extra: [{ match: /pullrequests\?/, respond: () => {
      reads++;
      if (reads === 1) return { body: { value: [] } };
      return { body: { value: [{ pullRequestId: reads + 39, status: "active", sourceRefName: "refs/heads/feature/export", targetRefName: "refs/heads/main" }] }, headers: { "x-ms-continuationtoken": "next" } };
    } }] });
    expect(await multi.run()).toBe(1);
    expect(multi.errs.join("\n")).toContain("more than one active pull request");
    const incomplete = world("504", { extra: [{ match: /pullrequests\?/, respond: c => new URL(c.url).searchParams.has("searchCriteria.targetRefName") ? { body: { value: [] }, headers: { "x-ms-continuationtoken": "repeat" } } : { body: { value: [] } } }] });
    expect(await incomplete.run()).toBe(1);
    expect(incomplete.errs.join("\n")).toContain("active pull requests could not be verified");
    for (const w of [none,multi,incomplete]) expect(w.writeCalls().map(c => c.method)).toEqual(["POST"]);
  });

  it.each(["feature/$(substitution)", "feature/`substitution`", 'feature/quote"here', "feature/line\nbreak", "feature/%var%"])("keeps an unusual source out of copyable recovery commands", async branch => {
    const f = fakeFetch([{ method: "GET", match: /pullrequests\?/, respond: () => ({ body: { value: [] } }) }]);
    const client = new AdoClient(REMOTE, async () => "Basic synthetic", f.fn);
    const expected = { sourceRefName: "refs/heads/" + branch, targetRefName: "refs/heads/main", title: "Test", description: "", isDraft: false };
    const problem = await recoverCreatedPr(client, new AdoWriteUncertain("uncertain", "POST", PATH), expected, undefined).catch(e => e);
    expect(problem).toBeInstanceOf(DpekError);
    expect(problem.message).toContain("Azure DevOps");
    expect(problem.message).not.toContain("dpek pr list");
    expect(problem.message).not.toContain(branch);
    expect(f.calls.map(c => c.method)).toEqual(["GET"]);
  });

  it("reports known post-create work separately from verified creation", async () => {
    const action = world("504", { story: true, team: TEAM + "  afterCreate:\n    storyState: Active\n    autoComplete: true\n" });
    expect(await action.run()).toBe(1);
    expect(action.errs.join("\n")).toContain("Still open");
    expect(action.errs.join("\n")).toContain("configured story state for AB#1234");
    expect(action.errs.join("\n")).toContain("dpek workitem get --id 1234 --fresh --json");
    expect(action.errs.join("\n")).toContain("dpek pr show --pr 42 --json --fresh");
    expect(action.errs.join("\n")).toContain("auto-completion");
    const overflow = world("504", { body: "## Tests\n\n" + "A functional invoice check.\n".repeat(200) });
    expect(await overflow.run()).toBe(1);
    expect(overflow.errs.join("\n")).toContain("remainder of the description");
    for (const w of [action,overflow]) expect(w.writeCalls().map(c => c.method)).toEqual(["POST"]);
  });

  it("a failed local push never reaches PR creation or triggers recovery reads", async () => {
    const w = world("504", { rejectPush: true });
    expect(await w.run()).toBe(1);
    expect(w.errs.join("\n")).not.toContain("PR create response was uncertain");
    expect(w.writeCalls()).toHaveLength(0);
    expect(w.f.calls.some(c => /\/refs\?|pullrequests\/42\?/i.test(c.url))).toBe(false);
  });
});
