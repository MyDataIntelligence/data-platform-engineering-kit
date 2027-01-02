import { describe, expect, it } from "vitest";
import type { PullRequest } from "../src/lib/ado.js";
import { repoClient } from "../src/lib/context.js";
import { changeWithTldr, descriptionFacts, tldrFacts, tldrOf, ownVerdict, withFreshTldr, TLDR_MARK } from "../src/lib/prTldr.js";
import type { TeamConfig } from "../src/lib/team.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, sh, tmp, write } from "./helpers.js";

const project = "22222222-2222-2222-2222-222222222222";
const sha = "a".repeat(40);
const body = "## Summary\n\nStock selection.\n\n## Tests\n\nNot run yet.\n";
const pr = { pullRequestId: 42, title: "Stock selection", status: "active", description: body,
  sourceRefName: "refs/heads/feature/1234-stock", targetRefName: "refs/heads/main",
  lastMergeSourceCommit: { commitId: sha }, repository: { project: { id: project } } } as PullRequest;
const policy = { evaluationId: "test", status: "rejected", configuration: { id: 1, isBlocking: true,
  type: { displayName: "Build" }, settings: { displayName: "CI" } } };
const edit = (text: string) => text.replace("Not run yet.", "Observed stock total: 42.");
const team = { language: "en" } as TeamConfig;

function world(mode: "empty" | "rejected" | "unavailable", off = false, description = body) {
  const dir = tmp();
  sh(dir, ["init", "-b", "main"]);
  sh(dir, ["config", "remote.origin.url", "https://dev.azure.com/ferron-org/test-project/_git/test-repo"]);
  write(dir, ".agents/skills/_shared/references/team.yaml", `language: en\nrepositories:\n  - name: test-repo\n    defaultTarget: main\n${off ? "pullRequest:\n  tldr: false\n" : ""}`);
  const http = fakeFetch([
    { match: /pullrequests\/42\?/i, respond: () => ({ body: { ...pr, description } }) },
    { match: /\/refs\?/, respond: () => ({ body: { value: [{ name: pr.sourceRefName, objectId: "b".repeat(40) }] } }) },
    { method: "PATCH", match: /pullrequests\/42\?/i, respond: c => ({ body: { pullRequestId: 42, ...c.body } }) },
    { match: /policy\/evaluations/, respond: () => mode === "unavailable" ? { status: 403, body: { message: "no access" } }
      : { body: { value: mode === "rejected" ? [policy] : [] } } },
    { match: /build\/builds\?/, respond: () => ({ body: { value: [{ sourceVersion: sha, status: "completed", result: "succeeded", definition: { id: 1 }, repository: { name: "test-repo" } }] } }) },
    { match: /pullrequests\/42\/threads/i, respond: () => ({ body: { value: [] } }) },
  ]);
  const ctx = ctxFor(dir, http.fn);
  return { ...ctx, http };
}

describe("description-only TL;DR reads", () => {
  it.each(["empty", "rejected", "unavailable"] as const)("writes identical text with no build or policy reads (%s policy)", async (mode) => {
    const { ctx, http } = world(mode);
    const client = repoClient(ctx).client;
    const full = await tldrFacts(ctx.env, client, team, pr);
    const expected = withFreshTldr(edit(body), full);
    expect(http.calls.some(c => /policy\/evaluations/.test(c.url))).toBe(true);
    if (mode === "empty") expect(http.calls.some(c => /build\/builds/.test(c.url))).toBe(true);
    if (mode === "rejected") expect(ownVerdict(tldrOf(body, full))).toContain("pipeline failed");
    http.calls.length = 0;
    const text = await descriptionFacts(ctx.env, client, team, pr);
    expect(withFreshTldr(edit(body), text)).toBe(expected);
    expect(http.calls).toEqual([]);
    const result = await changeWithTldr(ctx.env, client, team, pr, edit);
    expect(result.written).toBe(true);
    expect(http.calls.map(c => c.method)).toEqual(["PATCH"]);
    expect(http.calls[0].body).toEqual({ description: expected });
  });

  it("checks a passing row introduced by an edit and skips the source read on a no-op", async () => {
    const row = `| Inventory | pass | [Report](https://example.invalid/stock)<!-- dpek:at ${sha.slice(0, 10)} --> |`;
    const rows = "| Test | Result | Evidence |\n|---|---|---|\n";
    const original = body.replace("Not run yet.", rows + row.replace("pass", "fail"));
    const { ctx, http } = world("empty", false, original);
    const client = repoClient(ctx).client;
    const updated = await changeWithTldr(ctx.env, client, team, { ...pr, description: original }, text => text.replace("| fail |", "| pass |"));
    expect(updated.written).toBe(true);
    expect(http.calls.map(c => c.method)).toEqual(["GET", "PATCH"]);
    expect(http.calls[0].url).toContain("/refs?");
    const saved = http.calls[1].body.description;
    expect(saved).toContain("⏳ integration test not run on the newest commit");
    expect(saved).toContain(row);
    http.calls.length = 0;
    expect(await changeWithTldr(ctx.env, client, team, { ...pr, description: saved }, text => text)).toEqual({ written: false });
    expect(http.calls).toEqual([]);
  });

  it("does not read or write for an unchanged edit and preserves the disabled setting", async () => {
    const { ctx, http } = world("empty");
    const client = repoClient(ctx).client;
    expect(await changeWithTldr(ctx.env, client, team, pr, text => text)).toEqual({ written: false });
    expect(http.calls).toEqual([]);
    const disabled = { ...team, pullRequest: { tldr: false } };
    expect((await descriptionFacts(ctx.env, client, disabled, pr)).on).toBe(false);
    expect(http.calls).toEqual([]);
    await changeWithTldr(ctx.env, client, disabled, pr, edit);
    expect(http.calls.map(c => c.method)).toEqual(["PATCH"]);
    expect(http.calls[0].body.description).not.toContain(TLDR_MARK);
  });

  it.each(["stale PR", "different project", "confirmed PR"])(
    "verifies a mixed PATCH after an unconfirmed response and a live read of the %s", async result => {
      const { ctx, http, errs } = world("empty", true);
      const detail = /\/pullrequests\/42\?/i;
      let sent: Record<string, unknown> | undefined;
      ctx.fetch = async (url, init) => {
        const response = await http.fn(url, init);
        if (!detail.test(String(url))) return response;
        if (init?.method === "PATCH") {
          sent = JSON.parse(String(init.body));
          if (result === "different project") return Response.json({ pullRequestId: 42 });
          return Response.json({ ...pr, ...sent, repository: { name: "other-repo" } });
        }
        if (!sent || result === "stale PR") return response;
        const repository = result === "confirmed PR" ? pr.repository : { project: { id: "33333333-3333-3333-3333-333333333333" } };
        return Response.json({ ...pr, ...sent, repository });
      };
      const code = await main(["pr", "update", "--pr", "42", "--section", "Tests", "--replace-text", "Observed stock total: 42.",
        "--title", "Revised stock count", "--draft", "true", "--target", "release"], ctx);
      expect(sent).toMatchObject({ title: "Revised stock count", isDraft: true, targetRefName: "refs/heads/release",
        description: expect.stringContaining("Observed stock total: 42.") });
      expect(http.calls.filter(c => detail.test(c.url)).map(c => c.method)).toEqual(["GET", "GET", "PATCH", "GET"]);
      expect(code, errs.join("\n")).toBe(result === "confirmed PR" ? 0 : 1);
      if (code) expect(errs.join("\n")).toContain("could not be verified");
    },
  );

  it.each([false, true])("only reads policies when the draft change also updates the description (stale=%s)", async stale => {
    const current = withFreshTldr(body, { on: true, lang: "en", title: pr.title, head: sha });
    expect(current).toContain(TLDR_MARK);
    const prior = stale ? current.replace("Stock selection.", "Old summary.") : current;
    const { ctx, http, lines, errs } = world("rejected", false, prior);
    const code = await main(["pr", "update", "--pr", "42", "--draft", "true"], ctx);
    expect(code, errs.join("\n")).toBe(0);
    const policies = http.calls.filter(c => /policy\/evaluations/.test(c.url));
    const writes = http.calls.filter(c => c.method !== "GET");
    expect(writes.map(c => c.method)).toEqual(["PATCH"]);
    expect(writes[0].body).toEqual({ isDraft: true, ...(stale ? { description: current } : {}) });
    expect(http.calls.filter(c => /pullrequests\/42\/threads/i.test(c.url))).toHaveLength(1);
    expect(policies).toHaveLength(stale ? 1 : 0);
    if (stale) expect(http.calls.indexOf(policies[0])).toBeLessThan(http.calls.indexOf(writes[0]));
    expect(lines.join("\n").includes("Build (CI) failed on the old description")).toBe(stale);
  });

  it.each([
    ["empty", false], ["rejected", false], ["unavailable", false], ["rejected", true],
  ] as const)("pr update preserves old failed-check warning without fetching build history (%s, disabled=%s)", async (mode, off) => {
    const { ctx, http, lines, errs } = world(mode, off);
    const code = await main(["pr", "update", "--pr", "42", "--section", "Tests", "--replace-text", "Observed stock total: 42.", "--title", "Stock selection"], ctx);
    expect(code, errs.join("\n")).toBe(0);
    const policies = http.calls.filter(c => /policy\/evaluations/.test(c.url));
    expect(policies).toHaveLength(1);
    expect(http.calls.filter(c => /build\/builds/.test(c.url))).toHaveLength(0);
    const patches = http.calls.filter(c => c.method === "PATCH" && /pullrequests\/42\?/.test(c.url));
    expect(patches).toHaveLength(1);
    expect(http.calls.indexOf(policies[0])).toBeLessThan(http.calls.indexOf(patches[0]));
    expect(patches[0].body.description).toContain("Observed stock total: 42.");
    if (off) expect(patches[0].body.description).not.toContain(TLDR_MARK);
    else expect(patches[0].body.description).toContain(TLDR_MARK);
    if (mode === "rejected") expect(lines.join("\n")).toContain("Build (CI) failed on the old description");
    else expect(lines.join("\n")).not.toContain("failed on the old description");
  });
});
