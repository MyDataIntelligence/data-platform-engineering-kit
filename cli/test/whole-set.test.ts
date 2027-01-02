import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { commands, main } from "../src/router.js";
import { findSet } from "../src/lib/setInfo.js";
import { appendJournal, isJournaled, nextHint, readJournal } from "../src/lib/journal.js";
import { observeSpawns } from "../src/lib/proc.js";
import { ctxFor, fakeFetch, makeRepo, sh, write, type Route } from "./helpers.js";
import { makeNamedRepo, newParent, storyRoutes } from "./parity-helpers.js";

const TEAM = "language: en\nbranches:\n  protected: [main]\nrepositories:\n  - name: repo-a\n  - name: repo-b\n";

/** Two repositories checked out as a worktree set for story 5 (what `dpek worktree create` leaves behind). */
function makeSet(nested = false) {
  const parent = newParent();
  const a = makeNamedRepo(parent, "repo-a");
  const b = makeNamedRepo(parent, "repo-b");
  for (const r of [a, b]) {
    sh(r.dir, ["config", "user.name", "Test"]);
    sh(r.dir, ["config", "user.email", "test@example.invalid"]);
    write(r.dir, ".agents/skills/_shared/references/team.yaml", TEAM);
    sh(r.dir, ["add", "."]);
    sh(r.dir, ["commit", "-m", "team"]);
    sh(r.dir, ["push", "origin", "main"]);
  }
  const folder = join(parent, "worktrees", "story-5");
  const meta = { story: 5, branch: "feature/5-set-demo", repos: [] as { name: string; source: string; path: string }[] };
  for (const [name, r] of [["repo-a", a], ["repo-b", b]] as const) {
    const path = nested && name === "repo-b" ? join(folder, "linked checkouts", name) : join(folder, name);
    sh(r.dir, ["worktree", "add", "-b", "feature/5-set-demo", path]);
    meta.repos.push({ name, source: r.dir, path });
  }
  write(folder, ".dpek-set.json", JSON.stringify(meta));
  return { parent, folder, a: meta.repos[0].path, b: meta.repos[1].path, aMain: a.dir, bMain: b.dir };
}

async function run(cwd: string, argv: string[], routes: Route[] = []) {
  const { fn } = fakeFetch(routes);
  const { ctx, lines, errs } = ctxFor(cwd, fn);
  ctx.now = () => Date.parse("2026-11-18T12:00:00Z");
  const code = await main(argv, ctx, commands);
  return { code, out: lines.join("\n"), errs: errs.join("\n") };
}

describe("one selected PR or run is not a set", () => {
  it.each([
    ["pipeline", "follow", "--pr", "42"],
    ["pipeline", "follow", "--pr=https://dev.azure.com/ferron-test/test-project/_git/repo-a/pullrequest/42"],
    ["pipeline", "follow", "--run=5"],
    ["pipeline", "follow", "--run", "https://dev.azure.com/ferron-test/test-project/_build/results?buildId=5"],
    ["status", "--pr", "42"],
    ["status", "--run=7"],
  ])("rejects %s %s %s before touching any repository", async (...argv) => {
    const s = makeSet();
    const http = fakeFetch([]);
    const { ctx, errs } = ctxFor(s.a, http.fn);
    expect(await main([...argv, "--all-repos", "--json"], ctx, commands)).toBe(1);
    expect(errs.join("\n")).toMatch(/--pr|--run/);
    expect(http.calls).toEqual([]);
    expect([readJournal(s.a), readJournal(s.b)]).toEqual([[], []]);
  });
});

describe("pr update in a worktree set", () => {
  function updates() {
    const s = makeSet();
    const evidence = "Observed sample A returns one row.";
    const file = join(s.parent, "evidence.md");
    write(s.parent, "evidence.md", evidence + "\n");
    const http = fakeFetch([
      ...[["repo-a", 41], ["repo-b", 42]].flatMap(([name, id]): Route[] => {
        const base = `repositories/${name}/pullrequests`;
        const details = new RegExp(`/${base}/${id}\\?`, "i");
        let pr = { pullRequestId: id, title: `Original ${name}`, status: "active", isDraft: true,
          sourceRefName: "refs/heads/feature/5-set-demo", targetRefName: "refs/heads/main",
          description: `## Tests\n\n- AC-12: Original ${name} result.\n\n## Notes\n\nOriginal ${name} note.\n` };
        return [
          { match: new RegExp(`/${base}\\?`, "i"), respond: () => ({ body: { value: [pr] } }) },
          { match: details, respond: () => ({ body: pr }) },
          { match: details, method: "PATCH", respond: c => ({ body: pr = { ...pr, ...c.body } }) },
          { match: new RegExp(`/${base}/${id}/threads`, "i"), respond: () => ({ body: { value: [] } }) },
        ];
      }),
      { match: /build\/builds|policy\/evaluations/, respond: () => ({ body: { value: [] } }) },
      ...storyRoutes(5, { title: "Keep routes visible", state: "Active" }),
    ]);
    const { ctx, errs } = ctxFor(s.a, http.fn);
    return {
      s, file, evidence, errs, calls: http.calls,
      run: (...args: string[]) => main(["pr", "update", ...args], ctx, commands),
      patches: () => http.calls.filter(c => c.method === "PATCH"),
    };
  }

  it.each([
    ["numeric flag", ["--pr", "41", "--title", "Updated title"]],
    ["numeric equals", ["--pr=41", "--title", "Updated title"]],
    ["numeric positional", ["!41", "--draft", "false"]],
    ["full URL", ["--pr", "https://dev.azure.com/ferron-org/test-project/_git/repo-a/pullrequest/41?commentId=9", "--title", "Updated title"]],
  ] as const)("refuses a %s before running any set member", async (_label, args) => {
    const t = updates();
    expect(await t.run("--all-repos", ...args, "--json")).toBe(1);
    expect(t.errs.join("\n")).toMatch(/--all-repos.*(?:--pr|one pull request)/);
    expect(t.calls).toEqual([]);
    expect([readJournal(t.s.a), readJournal(t.s.b)]).toEqual([[], []]);
  });

  it.each([false, true])("refuses scoped evidence before running any set member (label: %s)", async labelled => {
    const t = updates();
    const args = labelled ? [`--evidence-file=${t.file}`, "--evidence-for", "AC-12"] : ["--evidence-file", t.file];
    expect(await t.run("--all-repos", ...args, "--json")).toBe(1);
    expect(t.errs.join("\n")).toMatch(/--all-repos.*--evidence-file/);
    expect(t.calls).toEqual([]);
  });

  it("keeps explicitly shared section and metadata updates", async () => {
    const t = updates();
    const note = 'For details, use dpek pr show --pr 41.';
    expect(await t.run("--all-repos", "--section", "Notes", "--keep-rest", "--append-text", note, "--json"), t.errs.join("\n")).toBe(0);
    expect(t.patches()).toHaveLength(2);
    for (const patch of t.patches()) expect(patch.body.description).toContain(note);
    expect(await t.run("--all-repos", "--draft", "false", "--json"), t.errs.join("\n")).toBe(0);
    expect(t.patches().slice(2).map(p => p.body)).toEqual([{ isDraft: false }, { isDraft: false }]);
  });

  it("still applies explicit evidence to one PR", async () => {
    const t = updates();
    expect(await t.run("--pr", "41", "--evidence-file", t.file, "--evidence-for", "AC-12", "--json"), t.errs.join("\n")).toBe(0);
    const [patch] = t.patches();
    expect(t.patches()).toHaveLength(1);
    expect(new URL(patch.url).pathname).toContain("/repo-a/pullrequests/41");
    expect(patch.body.description).toContain(t.evidence);
  });
});

describe("worktree set: --all-repos", () => {
  it.each([
    ["commit", "verified"], ["commit", "mismatch"], ["pr", "verified"], ["pr", "mismatch"],
    ["commit", "ok"], ["commit", "json"],
  ] as const)("%s with two repositories: %s applies the cross-link decision to the entire set", async (command, result) => {
    const s = makeSet();
    const routes: Route[] = [];
    for (const [dir, name, id] of [[s.a, "repo-a", 41], [s.b, "repo-b", 42]] as const) {
      write(dir, "invoice.txt", "The identifier is quoted.\n");
      if (command === "pr") {
        sh(dir, ["add", "invoice.txt"]);
        sh(dir, ["commit", "-m", "fix: quote the identifier"]);
      }
      const repository = { name, id: name + "-id", project: { id: "project-id", name: "test-project" } };
      const api = (path: string) => new RegExp(`repositories/${name}${path}\\?`, "i");
      let pr: any;
      routes.push(
        { match: api(""), respond: () => ({ body: repository }) },
        { match: api("/pullrequests"), respond: () => ({ body: { value: pr ? [pr] : [] } }) },
        { match: api("/pullrequests"), method: "POST", respond: (c) => {
          pr = { ...c.body, repository, status: "active", pullRequestId: id };
          if (id === 41 && result === "mismatch") pr.title = "An unrelated change";
          return id === 41 && ["verified", "mismatch"].includes(result) ? { status: 504, body: {} } : { body: pr };
        } },
        { match: api("/pullrequests/" + id), respond: () => ({ body: pr }) },
        { match: api("/pullrequests/" + id + "/workitems"), respond: () => ({ body: { value: [{ id: "5" }] } }) },
        { match: api("/refs"), respond: () => ({ body: { value: [{ name: pr.sourceRefName, objectId: sh(dir, ["rev-parse", "HEAD"]) }] } }) },
        { match: api("/pullrequests/" + id + "/properties"), method: "PATCH", respond: () => ({ body: {} }) },
        { match: api("/pullrequests/" + id), method: "PATCH", respond: (c) => ({ body: { ...pr, ...c.body } }) },
      );
    }
    const f = fakeFetch([...routes, ...storyRoutes(5, { title: "Invoice identifiers", state: "Active" })]);
    const { ctx, lines, errs } = ctxFor(s.a, f.fn);
    const args = command === "commit" ? ["commit", "--pr", "--subject", "quote identifiers"] : ["pr", "create"];
    const code = await main([...args, "--all-repos", "--target", "main", "--draft", ...(result === "json" ? ["--json"] : [])], ctx, commands);
    const out = [...lines, ...errs].join("\n");
    expect(code, out).toBe(result === "mismatch" ? 1 : 0);
    if (result === "json") {
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines[0])).toMatchObject({ command: "commit", story: 5, repos: [
        { repo: "repo-a", failed: false, prId: 41 }, { repo: "repo-b", failed: false, prId: 42 },
      ], notes: [expect.stringContaining("linked to each other")] });
    }

    expect(f.calls.filter((c) => c.method === "POST" && /pullrequests\?/i.test(c.url)), out).toHaveLength(2);
    const links = f.calls.filter((c) => c.method === "PATCH" && /pullrequests\/\d+\?/i.test(c.url));
    if (result === "ok" || result === "json") {
      expect(links, out).toHaveLength(2);
      for (const c of links) expect(c.body.description).toContain(c.url.includes("repo-a") ? "repo-b !42" : "repo-a !41");
    } else {
      expect(out).toContain("PRs not cross-linked: a PR create response was uncertain");
      expect(links).toHaveLength(0);
      expect(f.calls.some((c) => c.method === "PATCH" && c.url.includes("repo-a"))).toBe(false);
    }
  });

  it("delivery names both repos and which branch has local work; missing worktrees are reported", async () => {
    const s = makeSet(true);
    write(s.b, "local.txt", "pending");
    const result = await run(s.a, ["status", "--delivery", "--all-repos", "--json"]);
    expect(result.code, result.errs).toBe(0);
    expect(JSON.parse(result.out)).toMatchObject({ command: "status", mode: "delivery", story: 5, repos: [
      { repo: "repo-a", remote: "unknown", changed: 0 },
      { repo: "repo-b", remote: "unknown", changed: 1 },
    ] });
    const meta = JSON.parse(readFileSync(join(s.folder, ".dpek-set.json"), "utf8"));
    meta.repos.push({ name: "lost", source: join(s.folder, "source"), path: join(s.folder, "lost") });
    write(s.folder, ".dpek-set.json", JSON.stringify(meta));
    const partial = await run(s.a, ["status", "--delivery", "--all-repos", "--json"]);
    expect(partial.code).not.toBe(0);
    expect(JSON.parse(partial.out).notes.join()).toContain("Missing 1");
  });

  it("reads story details for JSON and individual status but not for the text table", async () => {
    const s = makeSet();
    const check = async (...args: string[]) => {
      const http = fakeFetch([
        ...storyRoutes(5, { title: "Export orders", state: "Doing" }),
        { match: /pullrequests\?/, respond: () => ({ body: { value: [] } }) },
        { match: /build\/builds\?/, respond: () => ({ body: { value: [] } }) },
      ]);
      const { ctx, lines, errs } = ctxFor(s.a, http.fn);
      ctx.env.DPEK_ADO_CACHE = "0";
      const code = await main(["status", ...args], ctx, commands);
      expect(code, errs.join("\n")).toBe(0);
      expect(http.calls.every(c => c.method === "GET")).toBe(true);
      const urls = http.calls.map(c => c.url);
      const storyReads = urls.filter(url => url.includes("/wit/workitems/5?")).length;
      return { text: lines.join("\n"), storyReads, other: urls.filter(url => !url.includes("/wit/workitems/")).sort() };
    };
    const text = await check("--all-repos");
    expect(text.storyReads).toBe(0);
    expect(text.text).toContain("implement the story");
    expect(text.text).not.toContain("Export orders");
    expect(text.other.filter(url => url.includes("searchCriteria.status=all"))).toHaveLength(2);
    const json = await check("--all-repos", "--json");
    expect(json.storyReads).toBe(2);
    expect(json.other).toEqual(text.other);
    for (const row of JSON.parse(json.text).repos) {
      expect(row.status.story).toEqual({ id: 5, title: "Export orders", state: "Doing" });
      expect(row.status.next).toContain("implement the story");
    }
    const single = await check();
    expect(single.storyReads).toBe(1);
    expect(single.text).toContain("Export orders");
  });

  it("keeps a denied PR list unknown after a successful JSON read and does not suggest creating a PR", async () => {
    const s = makeSet();
    let denied = false;
    const http = fakeFetch([
      ...storyRoutes(5, { title: "Export orders", state: "Doing" }),
      { match: /pullrequests\?/, respond: () => denied ? { status: 403, body: { message: "no read access" } } : { body: { value: [] } } },
      { match: /build\/builds\?/, respond: () => ({ body: { value: [] } }) },
    ]);
    const { ctx, lines, errs } = ctxFor(s.a, http.fn);
    ctx.env.DPEK_ADO_CACHE = "0";
    const read = async (...flags: string[]) => {
      lines.length = errs.length = 0;
      const code = await main(["status", ...flags], ctx, commands);
      expect(code, errs.join("\n")).toBe(0);
      return lines.join("\n");
    };
    expect(JSON.parse(await read("--all-repos", "--json")).repos[0].status.next).toContain("dpek pr create");
    denied = true;
    const start = http.calls.length;
    const text = await read("--all-repos");
    expect(text).not.toMatch(/dpek pr create|Export orders/);
    for (const repo of ["repo-a", "repo-b"])
      expect(text.split("\n").find(line => line.startsWith(repo + " "))).toContain("PR list could not be read");
    expect(http.calls.slice(start).filter(c => c.url.includes("/pullrequests?"))).toHaveLength(2);
    expect(http.calls.slice(start).some(c => c.url.includes("/wit/workitems/"))).toBe(false);
    const single = await read();
    expect(single).toContain("PR: unknown");
    expect(single).not.toMatch(/PR: none|dpek pr create/);
    const json = JSON.parse(await read("--all-repos", "--json"));
    for (const row of json.repos) {
      expect(row.pr).toBe("?");
      expect(row.status.next).toContain("PR list could not be read");
      expect(row.status.story.title).toBe("Export orders");
    }
    expect(http.calls.every(c => c.method === "GET")).toBe(true);
  });

  it("returns one JSON document for set status and preserves the text table by default", async () => {
    const s = makeSet();
    const json = await run(s.a, ["status", "--all-repos", "--json"]);
    expect(json.code).toBe(0);
    expect(JSON.parse(json.out)).toMatchObject({ command: "status", story: 5, repos: [
      { repo: "repo-a", failed: false, status: { branch: "feature/5-set-demo", dirty: false } },
      { repo: "repo-b", failed: false, status: { branch: "feature/5-set-demo", dirty: false } },
    ], notes: [] });
    const text = await run(s.a, ["status", "--all-repos"]);
    expect(text.code).toBe(0);
    expect(text.out).toMatch(/^status --all-repos \(set story-5\):/);
    expect(text.out).toContain("next step");
  });

  it("keeps per-repo errors in JSON and returns a nonzero exit", async () => {
    const s = makeSet();
    write(s.a, "invoice.txt", "new row\n");
    const result = await run(s.a, ["commit", "--pr", "--all-repos", "--json"]);
    expect(result.code).toBe(1);
    expect(JSON.parse(result.out)).toMatchObject({ command: "commit", repos: [
      { repo: "repo-a", failed: true, error: expect.stringContaining("--subject") },
      { repo: "repo-b", failed: false, result: "skipped: nothing to commit" },
    ], notes: [expect.stringContaining("a repository failed")] });
  });

  it("keeps local status for a non-Azure repository without claiming a remote result", async () => {
    const s = makeSet();
    sh(s.b, ["remote", "set-url", "origin", "file:///local/other.git"]);
    write(s.b, "note.txt", "a change");
    const result = await run(s.a, ["status", "--all-repos", "--json"]);
    expect(result.code, result.errs).toBe(0);
    const rows = JSON.parse(result.out).repos;
    expect(rows[0].status.branch).toBe("feature/5-set-demo");
    expect(rows[1]).toMatchObject({
      failed: false, local: { branch: "feature/5-set-demo", changed: 1, dirty: true },
      pr: "?", pipeline: "?", result: expect.stringContaining("local Git only"),
    });
    expect(rows[1]).not.toHaveProperty("status");
    expect(result.out + result.errs).not.toContain("file:///local/other.git");
  });

  it("reports a missing local status as a failure even when the other repository is readable", async () => {
    const s = makeSet();
    sh(s.b, ["checkout", "--detach"]);
    const result = await run(s.a, ["status", "--all-repos", "--json"]);
    expect(result.code).toBe(1);
    expect(JSON.parse(result.out).repos).toMatchObject([
      { failed: false, status: { branch: "feature/5-set-demo" } },
      { failed: true, error: expect.stringMatching(/detached HEAD/) },
    ]);
  });

  it("reuses the matching origin tracking counts for a whole set of clean repositories", async () => {
    const s = makeSet();
    for (const dir of [s.a, s.b]) sh(dir, ["push", "-u", "origin", "feature/5-set-demo"]);
    const comparisons: string[] = [];
    observeSpawns((cmd, args) => {
      if (/(^|[\\/])git(\.exe)?$/i.test(cmd) && args.includes("rev-list") && args.includes("--left-right")) comparisons.push(args.join(" "));
    });
    try {
      const result = await run(s.a, ["commit", "--push", "--all-repos", "--json"]);
      expect(result.code, result.errs).toBe(0);
      expect(JSON.parse(result.out).repos.map((r: { pushSkipped: { state: string } }) => r.pushSkipped.state)).toEqual(["same", "same"]);
    } finally {
      observeSpawns(undefined);
    }
    expect(comparisons).toEqual([]);
  });

  it("reports skipped pushes for clean commits, including without their own upstream", async () => {
    const s = makeSet();
    const branch = "feature/5-set-demo";
    sh(s.a, ["push", "-u", "origin", branch]);
    const before = sh(s.a, ["rev-parse", `origin/${branch}`]);
    for (const dir of [s.a, s.b]) {
      write(dir, "invoice.txt", "already committed\n");
      sh(dir, ["add", "invoice.txt"]);
      sh(dir, ["commit", "-m", "keep local evidence"]);
    }
    const json = await run(s.a, ["commit", "--push", "--all-repos", "--json"]);
    expect(json.code).toBe(0);
    expect(JSON.parse(json.out)).toMatchObject({ repos: [
      { repo: "repo-a", pushed: "not attempted", failed: false, pushSkipped: { state: "ahead", ahead: 1, retry: "dpek commit --push" } },
      { repo: "repo-b", pushed: "not attempted", failed: false, pushSkipped: { state: "noTrackingRef", localOnly: 1, retry: "dpek commit --push" } },
    ], notes: [expect.stringContaining("repo-a"), expect.stringContaining("repo-b")] });
    expect(sh(s.a, ["rev-parse", `origin/${branch}`])).toBe(before);
    expect(sh(s.b, ["branch", "-r", "--list", `origin/${branch}`])).toBe("");
    const text = await run(s.a, ["commit", "--push", "--all-repos"]);
    expect(text.out).toContain("push not attempted");
    expect(text.out).toContain("in this repository only: dpek commit --push");
  });

  it("uses the push destination over a different upstream and does not advise publishing diverged branches", async () => {
    const s = makeSet();
    const branch = "feature/5-set-demo";
    sh(s.a, ["push", "-u", "origin", branch]);
    write(s.a, "local.txt", "ahead\n");
    sh(s.a, ["add", "local.txt"]);
    sh(s.a, ["commit", "-m", "local only"]);
    sh(s.a, ["branch", "--set-upstream-to=origin/main"]);
    write(s.b, "other.txt", "local only\n");
    sh(s.b, ["add", "other.txt"]);
    sh(s.b, ["commit", "-m", "local only"]);
    write(s.bMain, "remote.txt", "remote only\n");
    sh(s.bMain, ["add", "remote.txt"]);
    sh(s.bMain, ["commit", "-m", "remote only"]);
    sh(s.bMain, ["update-ref", `refs/remotes/origin/${branch}`, "HEAD"]);
    const result = await run(s.a, ["commit", "--push", "--all-repos", "--json"]);
    expect(result.code).toBe(0);
    const value = JSON.parse(result.out);
    expect(value.repos[0].pushSkipped).toMatchObject({ state: "ahead", ahead: 1, behind: 0 });
    expect(value.repos[1].pushSkipped).toMatchObject({ state: "diverged", ahead: 1, behind: 1 });
    expect(value.repos[1].pushSkipped).not.toHaveProperty("retry");
    expect(value.notes[1]).toContain("inspect and reconcile");
  });

  it("keeps partial failure nonzero and does not suggest a push without origin", async () => {
    const s = makeSet();
    write(s.a, "invoice.txt", "not committed\n");
    sh(s.b, ["remote", "remove", "origin"]);
    const result = await run(s.a, ["commit", "--push", "--all-repos", "--json"]);
    expect(result.code).toBe(1);
    const value = JSON.parse(result.out);
    expect(value.repos[0]).toMatchObject({ repo: "repo-a", failed: true, error: expect.stringContaining("--subject") });
    expect(value.repos[1]).toMatchObject({ repo: "repo-b", failed: false, pushed: "not attempted", pushSkipped: { state: "noOrigin" } });
    expect(value.repos[1].pushSkipped).not.toHaveProperty("retry");
  });

  it("does not suggest a direct push for an ahead protected branch", async () => {
    const s = makeSet();
    const branch = "feature/5-set-demo";
    sh(s.a, ["push", "-u", "origin", branch]);
    write(s.a, ".agents/skills/_shared/references/team.yaml", TEAM.replace("protected: [main]", `protected: [main, ${branch}]`));
    sh(s.a, ["add", "."]);
    sh(s.a, ["commit", "-m", "protect branch"]);
    const result = await run(s.a, ["commit", "--push", "--all-repos", "--json"]);
    expect(result.code).toBe(0);
    const row = JSON.parse(result.out).repos[0];
    expect(row.pushSkipped).toMatchObject({ state: "ahead", ahead: 1 });
    expect(row.pushSkipped).not.toHaveProperty("retry");
  });

  it("on a rejected push, retries only the affected checkout with the same hooks and local commit", async () => {
    const s = makeSet();
    const bare = join(s.parent, "_remotes", "repo-a.git");
    write(bare, "hooks/pre-receive", "#!/bin/sh\nexit 1\n");
    chmodSync(join(bare, "hooks/pre-receive"), 0o755);
    write(s.a, "invoice.txt", "quotes\n");
    const args = ["commit", "--push", "--type", "fix", "--subject", "quote the identifier"];
    const first = await run(s.a, [...args, "--all-repos"]);
    expect(first.code).toBe(1);
    expect(first.out + first.errs).toContain("in this repository only, without --all-repos");
    const sha = sh(s.a, ["rev-parse", "HEAD"]);
    write(bare, "hooks/pre-receive", "#!/bin/sh\nexit 0\n");
    const again = await run(s.a, args);
    expect(again.code, again.errs).toBe(0);
    expect(sh(bare, ["rev-parse", "feature/5-set-demo"])).toBe(sha);
    expect(sh(s.b, ["rev-parse", "HEAD"])).toBe(sh(s.bMain, ["rev-parse", "main"]));
  });

  it("findSet recognises the set folder and every repository inside it", () => {
    const s = makeSet();
    expect(findSet(s.a)?.story).toBe(5);
    expect(findSet(s.folder)?.repos.map((r) => r.name)).toEqual(["repo-a", "repo-b"]);
    expect(findSet(s.aMain)).toBeUndefined();
  });

  it("commit --all-repos commits the repository with changes, skips the unchanged one and prints one table", async () => {
    const s = makeSet();
    write(s.a, "src/new.py", "x = 1\n");
    write(s.a, "src/__pycache__/new.cpython-312.pyc", "bin\n");
    const r = await run(s.a, ["commit", "--all-repos", "--type", "feat", "--subject", "add the thing"]);
    expect(r.errs).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/commit --all-repos \(set story-5\): repo-a committed .*; repo-b skipped: nothing to commit/);
    expect(r.out).toMatch(/repo-a\s+no\s+/);
    expect(r.out).toMatch(/repo-b\s+no\s+.*skipped: nothing to commit/);
    expect(sh(s.a, ["log", "-1", "--format=%s"])).toContain("add the thing");
    expect(sh(s.a, ["show", "--name-only", "--format=", "HEAD"])).not.toContain("pycache");
    expect(sh(s.b, ["log", "-1", "--format=%s"])).toBe("team");
    // each repository keeps its own journal line, with its branch
    expect(readJournal(s.b)[0]).toMatchObject({ branch: "feature/5-set-demo", status: "ok" });
    expect(readJournal(s.b)[0].result).toContain("skipped");
    expect(readJournal(s.a)[0].result).toContain("committed");
  });

  it("a plain commit in a set reminds that the other repositories have changes; worktree list works from inside the set", async () => {
    const s = makeSet();
    write(s.a, "a.txt", "1\n");
    write(s.b, "b.txt", "2\n");
    const r = await run(s.a, ["commit", "--type", "feat", "--subject", "only a"]);
    expect(r.out).toContain("note: set story-5: repo-b also has uncommitted changes; dpek commit --all-repos");
    const l = await run(s.a, ["worktree", "list"]);
    expect(l.out).toContain("story 5");
    expect(l.out).toContain("repo-b");
  });

  it.each([false, true])("shows the actual set path only for a nonstandard checkout (nested: %s)", async nested => {
    const s = makeSet(nested);
    write(s.b, "b.txt", "2\n");
    const listing = await run(s.a, ["worktree", "list"]);
    const all = await run(s.a, ["worktree", "list", "--all", "--refresh"]);
    const overview = all.out.split("\nrepositories (")[0];
    expect(all.code).toBe(0);
    expect(overview).toContain("story 5");
    expect(overview.includes(s.b)).toBe(nested);
    expect(overview).not.toContain(s.bMain);
    const status = await run(s.a, ["status", "--all-repos"]);
    for (const result of [listing, status]) {
      expect(result.code).toBe(0);
      expect(result.out).not.toContain(s.a);
      expect(result.out.includes(s.b)).toBe(nested);
      expect(result.out).not.toContain(s.bMain);
    }
    expect(listing.out).toContain("repo-b: dirty");
    const sets = JSON.parse((await run(s.a, ["worktree", "list", "--json"])).out);
    expect(sets[0].repos[1].path).toBe(s.b);
    const json = JSON.parse((await run(s.a, ["status", "--all-repos", "--json"])).out);
    expect(json.notes).toEqual([]);
  });

  it("continues after an error in one repository and fails at the end naming it", async () => {
    const s = makeSet();
    write(s.a, "a.txt", "1\n");
    write(s.b, "b.txt", "2\n");
    // a failing pre-commit hook in repo-b only (the hooks folder is shared by the worktrees of that repository)
    const hooks = resolve(s.b, sh(s.b, ["rev-parse", "--git-path", "hooks"]));
    mkdirSync(hooks, { recursive: true });
    writeFileSync(join(hooks, "pre-commit"), "#!/bin/sh\necho nope >&2\nexit 1\n");
    chmodSync(join(hooks, "pre-commit"), 0o755);
    const r = await run(s.a, ["commit", "--all-repos", "--type", "feat", "--subject", "both"]);
    expect(r.code).toBe(1);
    expect(r.errs).toContain("failed in repo-b");
    expect(sh(s.a, ["log", "-1", "--format=%s"])).toContain("both");
    expect(r.out).toMatch(/repo-b .*failed:/);
  });

  it("a hook failure is shown in full under the table (the check, its lines, the choices), not cut off", async () => {
    const s = makeSet();
    write(s.a, "a.txt", "1\n");
    write(s.b, "b.txt", "2\n");
    const hooks = resolve(s.b, sh(s.b, ["rev-parse", "--git-path", "hooks"]));
    mkdirSync(hooks, { recursive: true });
    writeFileSync(join(hooks, "pre-commit"), "#!/bin/sh\necho 'src/b.py:1:1: E501 line too long, and a long explanation that a table cell of one hundred and ten characters would cut off' >&2\nexit 1\n");
    chmodSync(join(hooks, "pre-commit"), 0o755);
    const r = await run(s.a, ["commit", "--all-repos", "--type", "feat", "--subject", "both"]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("would cut off");
    expect(r.out).toContain("skip all hooks this once:");
  });

  it("--all-repos in a set with one repository prints what the command says itself, in full", async () => {
    const s = makeSet();
    const one = JSON.parse(readFileSync(join(s.folder, ".dpek-set.json"), "utf8"));
    one.repos = one.repos.slice(0, 1);
    writeFileSync(join(s.folder, ".dpek-set.json"), JSON.stringify(one));
    write(s.a, "a.txt", "1\n");
    const r = await run(s.a, ["commit", "--all-repos", "--type", "feat", "--subject", "only a"]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^committed \w+ on feature\/5-set-demo/m);
    expect(r.out).not.toContain("--all-repos (set story-5)");
  });

  it("--all-repos outside a set and without sibling checkouts on the same branch explains itself", async () => {
    const s = makeSet();
    sh(s.bMain, ["checkout", "-b", "other"]);
    const r = await run(s.aMain, ["commit", "--all-repos", "--type", "feat", "--subject", "x"]);
    expect(r.code).toBe(1);
    expect(r.errs).toContain("worktree set");
  });

  it("status shows the Set line", async () => {
    const s = makeSet();
    const r = await run(s.a, ["status"]);
    expect(r.out).toContain("Set: story-5 with repo-a, repo-b");
    // the real folders, so the agent never types a path of its own (kern6: an invented path left the set and stopped the run)
    expect(r.out).toContain(`Repository folders (use these paths as they are, never type or change one): repo-a = ${s.a}; repo-b = ${s.b}`);
  });

  it("status in the set folder itself (no repository) names the repositories and their folders", async () => {
    const s = makeSet();
    const r = await run(s.folder, ["status"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("story-5, 2 repository(ies) on feature/5-set-demo");
    expect(r.out).toContain(`repo-a = ${s.a}; repo-b = ${s.b}`);
    const j = JSON.parse((await run(s.folder, ["status", "--json"])).out);
    expect(j.set.repos.map((x: { path: string }) => x.path)).toEqual([s.a, s.b]);
  });

  it("commit --all-repos: at most 2 git status per repository, and each journal line is the commit line a single commit journals", async () => {
    const s = makeSet();
    const subject = `add the thing ${"really ".repeat(12)}END`;
    write(s.a, "a.txt", "1\n");
    write(s.b, "b.txt", "2\n");
    const statuses: string[] = [];
    observeSpawns((cmd, args) => {
      if (/(^|[\\/])git(\.exe)?$/i.test(cmd) && args.includes("status")) statuses.push(args.join(" "));
    });
    try {
      expect((await run(s.a, ["commit", "--all-repos", "--type", "feat", "--subject", subject])).code).toBe(0);
    } finally {
      observeSpawns(undefined);
    }
    expect(statuses.length).toBeLessThanOrEqual(4);
    // the whole commit line, as the router journals a single commit (not the table's cut of 110 characters)
    for (const dir of [s.a, s.b]) expect(readJournal(dir)[0].result).toMatch(/^committed [0-9a-f]+ on feature\/5-set-demo: .*END/);
  });
});

describe("journal and resume", () => {
  it("records actions, not reads; a failure is recorded with its message", async () => {
    const s = makeSet();
    write(s.a, "x.txt", "1\n");
    await run(s.a, ["commit", "--type", "feat", "--subject", "first"]);
    await run(s.a, ["status"]);
    await run(s.a, ["note", "list"]);
    const bad = await run(s.a, ["commit", "--type", "feat", "--subject", "nothing"]);
    expect(bad.code).toBe(1);
    const j = readJournal(s.a);
    expect(j.map((e) => e.command)).toEqual(['dpek commit --type feat --subject first', 'dpek commit --type feat --subject nothing']);
    expect(j[0]).toMatchObject({ status: "ok", at: "2026-11-18T12:00:00Z" });
    expect(j[0].next).toContain("dpek pr create");
    expect(j[1].status).toBe("failed");
    // the file lives in the git common dir, so both worktrees of a repository share it and it is never committed
    const f = join(sh(s.a, ["rev-parse", "--git-common-dir"]), "dpek", "journal.md");
    expect(existsSync(f.startsWith("/") || /^[A-Za-z]:/.test(f) ? f : join(s.a, f))).toBe(true);
    expect(sh(s.a, ["status", "--porcelain"])).toBe("");
  });

  it("note add goes into the journal with its text", async () => {
    const s = makeSet();
    await run(s.a, ["note", "add", "decided to keep the old API"]);
    expect(readJournal(s.a)[0].command).toContain("decided to keep the old API");
  });

  it.each([false, true])("resumes each branch from the set folder without HTTP and without mixing journals (json: %s)", async json => {
    const s = makeSet(true);
    await run(s.a, ["note", "add", "check the route"]);
    await run(s.b, ["note", "add", "check the invoice"]);
    await run(s.aMain, ["note", "add", "unrelated main change"]);
    write(s.b, "new.txt", "help\n");
    const before = [readJournal(s.a), readJournal(s.b)];
    const { fn, calls } = fakeFetch([]);
    const { ctx, lines, errs } = ctxFor(s.folder, fn);
    expect(await main(["status", "--all-repos", "--resume", ...(json ? ["--json"] : [])], ctx, commands), errs.join("\n")).toBe(0);
    expect(calls).toHaveLength(0);
    expect([readJournal(s.a), readJournal(s.b)]).toEqual(before);
    expect(lines.join("\n")).not.toContain("unrelated main change");
    if (json) {
      expect(lines).toHaveLength(1);
      const doc = JSON.parse(lines[0]);
      expect(doc).toMatchObject({
        command: "status", mode: "resume", story: 5, notes: [],
        repos: [
          { repo: "repo-a", failed: false, resume: { dirty: false, note: "check the route" } },
          { repo: "repo-b", failed: false, resume: { dirty: true, note: "check the invoice" } },
        ],
      });
      for (const [i, dir] of [s.a, s.b].entries()) {
        const single = await run(dir, ["status", "--resume", "--json"]);
        expect(doc.repos[i].resume).toMatchObject(JSON.parse(single.out));
        expect(doc.repos[i]).not.toHaveProperty("status");
      }
    } else {
      const out = lines.join("\n");
      expect(out).toMatch(/repo-a[\s\S]*check the route[\s\S]*repo-b[\s\S]*check the invoice/);
      expect(out).toContain("linked checkouts");
      expect(out).not.toContain("Set: story-5");
    }
  });

  it("mentions a missing checkout without suppressing available local results", async () => {
    const s = makeSet();
    const meta = JSON.parse(readFileSync(join(s.folder, ".dpek-set.json"), "utf8"));
    meta.repos.push({ name: "lost", source: join(s.folder, "source"), path: join(s.folder, "lost") });
    write(s.folder, ".dpek-set.json", JSON.stringify(meta));
    const { fn, calls } = fakeFetch([]);
    const { ctx, lines } = ctxFor(s.a, fn);
    expect(await main(["status", "--all-repos", "--resume", "--json"], ctx, commands)).toBe(1);
    expect(calls).toHaveLength(0);
    const doc = JSON.parse(lines[0]);
    expect(doc.repos).toHaveLength(2);
    expect(doc.notes[0]).toContain("Missing 1 checkout");
  });

  it("keeps local results if a sibling cannot resume, and never falls back to remote status", async () => {
    const s = makeSet();
    sh(s.b, ["checkout", "--detach"]);
    const { fn, calls } = fakeFetch([]);
    const { ctx, lines } = ctxFor(s.a, fn);
    expect(await main(["status", "--resume", "--all-repos", "--json"], ctx, commands)).toBe(1);
    expect(calls).toHaveLength(0);
    const doc = JSON.parse(lines[0]);
    expect(doc.repos[0].resume.branch).toBe("feature/5-set-demo");
    expect(doc.repos[1].failed).toBe(true);
    expect(doc.repos[1].error).toMatch(/detached HEAD/);
    expect(doc.repos[1]).not.toHaveProperty("resume");
  });

  it("status --resume prints last time, plan done/left and next step without any network call", async () => {
    const s = makeSet();
    write(s.a, "x.txt", "1\n");
    await run(s.a, ["commit", "--type", "feat", "--subject", "first change"]);
    await run(s.a, ["note", "add", "waiting for the API owner"]);
    write(s.a, "y.txt", "2\n");
    const { fn, calls } = fakeFetch([]);
    const { ctx, lines } = ctxFor(s.a, fn);
    ctx.now = () => Date.parse("2026-11-18T12:30:00Z");
    expect(await main(["status", "--resume"], ctx, commands)).toBe(0);
    expect(calls).toHaveLength(0);
    const out = lines.join("\n");
    expect(out).toMatch(/Last time: dpek commit .* \(30 min ago\)/);
    expect(out).toContain("Plan done: committed; left: ");
    expect(out).toContain("Next step: there are uncommitted changes");
    expect(out).toContain("Note: waiting for the API owner");
    expect(out).toContain("Set: story-5");
  });

  it("status --resume never shows journal lines of another branch in the same clone", async () => {
    const s = makeSet();
    // the main checkout of repo-a works on another branch and writes to the shared journal
    sh(s.aMain, ["switch", "-c", "feature/9-andere-story"]);
    write(s.aMain, "z.txt", "1\n");
    await run(s.aMain, ["commit", "--type", "feat", "--subject", "other story work"]);
    expect(readJournal(s.a).some((e) => e.branch === "feature/9-andere-story")).toBe(true);
    const r = await run(s.a, ["status", "--resume"]);
    expect(r.out).not.toContain("other story work");
    expect(r.out).toContain("Last time: nothing recorded yet");
  });

  it("dpek status shows the last step of this branch and the latest note, so resume is one call", async () => {
    const s = makeSet();
    write(s.a, "x.txt", "1\n");
    await run(s.a, ["commit", "--type", "feat", "--subject", "first change"]);
    await run(s.a, ["note", "add", "waiting for the API owner"]);
    const { fn } = fakeFetch([]);
    const { ctx, lines } = ctxFor(s.a, fn);
    ctx.now = () => Date.parse("2026-11-18T12:30:00Z");
    expect(await main(["status"], ctx, commands)).toBe(0);
    const out = lines.join("\n");
    expect(out).toMatch(/Last time: dpek commit --type feat --subject first change -> .* \(30 min ago\)/);
    expect(out).toContain("Note: waiting for the API owner");
    lines.length = 0;
    await main(["status", "--json"], ctx, commands);
    const j = JSON.parse(lines[0]);
    expect(j.last).toMatchObject({ command: "dpek commit --type feat --subject first change", status: "ok", ago: "30 min ago" });
    expect(j.note).toBe("waiting for the API owner");
  });

  it("the Dutch team gets the Dutch labels", async () => {
    const s = makeSet();
    write(s.a, ".agents/skills/_shared/references/team.yaml", TEAM.replace("language: en", "language: nl"));
    const r = await run(s.a, ["status", "--resume"]);
    expect(r.out).toContain("Vorige keer: nog niets vastgelegd");
    expect(r.out).toContain("Plan gedaan: -; rest:");
    expect(r.out).toContain("Volgende stap:");
  });

  it("nextHint and isJournaled", () => {
    expect(nextHint("pipeline", ["follow"], true, "PR !1: all 1 pipeline run(s) finished green")).toContain("comments get");
    expect(nextHint("pipeline", ["follow"], true, "failed: build")).toContain("skill pipeline");
    expect(isJournaled("status", [])).toBe(false);
    for (const [cmd, ...args] of [
      ["chat", "requests"], ["chat", "send", "--text", "private"], ["goal", "suggest", "--text", "private"],
      ["criteria", "plan"], ["impact", "--scope"], ["workshop", "check", "--series", "data"], ["wiki", "read"], ["wiki", "pages"],
    ]) expect(isJournaled(cmd, args)).toBe(false);
    expect(isJournaled("wiki", ["update", "--publish"])).toBe(true);
    expect(isJournaled("criteria", ["record"])).toBe(true);
    expect(isJournaled("commit", ["--type", "x"])).toBe(true);
    expect(isJournaled("pr", ["changes"])).toBe(false);
    expect(isJournaled("story", ["recall", "--id", "5"])).toBe(false);
    expect(isJournaled("pr", ["create", "--dry-run"])).toBe(false);
  });

  it("the journal keeps the line that says what was done, not the first line printed (Ruff, hooks, notes)", () => {
    const { dir } = makeRepo();
    const at = Date.parse("2026-11-18T12:00:00Z");
    const last = () => readJournal(dir).pop()!;
    // a commit in a repository with Ruff and hooks: the commit line, and the next step of a pushed commit
    appendJournal(dir, "commit", ["--type", "feat", "--subject", "x", "--push"], true, ["ruff on 2 changed Python file(s) (check and format): 0 reformatted, clean", "git hooks running: pre-commit (this repository's own hooks; if they run the full test suite it can take minutes)", "committed e1c1104 on feature/1-x and pushed: feat: x (AB#1)\nwiki: a page names this file"], "", at);
    expect(last().result).toBe("committed e1c1104 on feature/1-x and pushed: feat: x (AB#1)");
    expect(last().next).toContain("dpek pr create");
    expect(last().next).not.toContain("dpek commit --push");
    // not pushed, also when a note names the word
    appendJournal(dir, "commit", ["--type", "feat", "--subject", "x"], true, ["note: the pre-push hook (run-tests) runs tests itself; nothing was pushed yet", "committed 8a2a246 on feature/1-x: feat: x (AB#1)"], "", at);
    expect(last().result).toBe("committed 8a2a246 on feature/1-x: feat: x (AB#1)");
    expect(last().next).toContain("dpek commit --push");
    // --json: the object says "pushed":false, which is not a push
    appendJournal(dir, "commit", ["--type", "feat", "--subject", "x", "--json"], true, [JSON.stringify({ sha: "8a2a246", message: "feat: x (AB#1)", branch: "feature/1-x", pushed: false, files: 1 })], "", at);
    expect(last().result).toBe("committed 8a2a246 on feature/1-x: feat: x (AB#1)");
    expect(last().next).toContain("dpek commit --push");
    appendJournal(dir, "commit", ["--type", "feat", "--subject", "x", "--push", "--json"], true, [JSON.stringify({ sha: "8a2a246", message: "feat: x (AB#1)", branch: "feature/1-x", pushed: true, files: 1 })], "", at);
    expect(last().result).toBe("committed 8a2a246 on feature/1-x and pushed: feat: x (AB#1)");
    expect(last().next).toContain("dpek pr create (or dpek pr update");
    // dpek commit --pr: the pull request is what was done, and its pipeline is next
    appendJournal(dir, "commit", ["--pr", "--subject", "x"], true, ["tests before the commit: 3 passed", "committed 8a2a246 on feature/1-x and pushed", "PR !7 created: https://dev.azure.com/ferron-test/test-project/_git/test-repo/pullrequest/7 | tested: 3 passed"], "", at);
    expect(last().result).toMatch(/^PR !7 created: /);
    expect(last().next).toBe("dpek pipeline follow");
    // a test run: its verdict, not the plan line before it or the Ruff report after it
    appendJournal(dir, "test", ["changed", "--run"], true, ["changed vs main (merge base 2b56430): 2 file(s)\ncommand: python -m pytest tests/test_a.py", "running: python -m pytest tests/test_a.py\nchanged tests passed (pytest: 3 passed in 1.2s); this is for you, not for the PR (its test table holds only functional tests)\nnote: 1 test change(s) that switch tests off: tests/test_a.py: skip", "ruff on 2 uncommitted Python file(s): check clean, format clean"], "", at);
    expect(last().result).toMatch(/^changed tests passed \(pytest: 3 passed in 1\.2s\)/);
    // any other command: the first line that is not a note or an autopilot choice
    appendJournal(dir, "pr", ["create"], true, ["note: this branch was cut from staging", "chose: --draft (a draft pull request)", "PR !9 created (draft): 9 Orders export"], "", at);
    expect(last().result).toBe("PR !9 created (draft): 9 Orders export");
    // only notes: still a result
    appendJournal(dir, "note", ["add", "x"], true, ["note: kept"], "", at);
    expect(last().result).toBe("note: kept");
    // pipeline follow hands its lines over reversed: the verdict is the first of them
    appendJournal(dir, "pipeline", ["follow"], true, ["PR !7: all 1 pipeline run(s) finished green", "[12:00:00] ci #1 (run 12): succeeded"], "", at);
    expect(last().result).toBe("PR !7: all 1 pipeline run(s) finished green");
    expect(last().next).toContain("comments get");
  });

  it("status --resume says FAILED in an English team and MISLUKT in a Dutch one", async () => {
    const s = makeSet();
    await run(s.a, ["commit", "--type", "feat", "--subject", "nothing"]);
    expect((await run(s.a, ["status", "--resume"])).out).toMatch(/Last time: dpek commit --type feat --subject nothing -> FAILED: nothing to commit/);
    write(s.a, ".agents/skills/_shared/references/team.yaml", TEAM.replace("language: en", "language: nl"));
    expect((await run(s.a, ["status", "--resume"])).out).toMatch(/Vorige keer: dpek commit --type feat --subject nothing -> MISLUKT: nothing to commit/);
  });

  it("story recall joins ADO and the journal; story search finds a title and journal lines", async () => {
    const s = makeSet();
    write(s.a, "x.txt", "1\n");
    await run(s.a, ["commit", "--type", "feat", "--subject", "recall me"]);
    const routes: Route[] = [
      ...storyRoutes(5, { title: "Orders exporteren", state: "Doing" }),
      { method: "POST", match: /wit\/wiql/, respond: () => ({ body: { workItems: [{ id: 5 }] } }) },
      { match: /wit\/workitems\?ids=5/, respond: () => ({ body: { value: [{ id: 5, fields: { "System.Id": 5, "System.Title": "Orders exporteren", "System.State": "Doing" } }] } }) },
    ];
    const r = await run(s.a, ["story", "recall", "--id", "5"], routes);
    expect(r.out).toContain("Story 5 [Doing] Orders exporteren");
    expect(r.out).toContain("Journal (latest 10):");
    expect(r.out).toContain("commit --type feat --subject recall me");
    const q = await run(s.a, ["story", "search", "orders"], routes);
    expect(q.out).toContain("5 [Doing] Orders exporteren");
  });
});
