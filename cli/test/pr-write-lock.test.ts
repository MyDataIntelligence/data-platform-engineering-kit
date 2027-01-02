import { fork } from "node:child_process";
import { once } from "node:events";
import { readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { expect, it, vi } from "vitest";
import { getPr } from "../src/lib/ado.js";
import { cachedFetch, newAdoCacheProcess, setAdoCacheMode } from "../src/lib/adoCache.js";
import { repoClient } from "../src/lib/context.js";
import { updatePr, type UpdateOpts } from "../src/lib/pr.js";
import { prTestsAdd } from "../src/lib/prGold.js";
import { TEAM_FILE } from "../src/lib/team.js";
import { ctxFor, makeRepo, sh, tmp, write } from "./helpers.js";
import { ADO_URL } from "./world.js";

const link = ADO_URL.replace("ferron-org", "FERRON-ORG") + "/pullrequest/42?view=files";
const first = "Invoice 17 was exported once.";
const second = "Invoice 18 retained its currency.";
const body = "## Tests\n\nPrior proof.\n\n## Rollout\n\nNo action.\n";

function gate() {
  let open!: () => void;
  const done = new Promise<void>(resolve => { open = resolve; });
  return { open, done };
}

function world() {
  const config = tmp();
  const sources = [first, second].map((line, i) => {
    write(config, i + ".md", line);
    return join(config, i + ".md");
  });
  const prs = [42, 43].map(pullRequestId => ({
    pullRequestId, status: "active", title: "Test", description: body,
    sourceRefName: "refs/heads/main", targetRefName: "refs/heads/next",
    repository: { name: "test-repo", project: { name: "test-project" } },
  }));
  const calls: string[] = [], extra: string[] = [];
  const pending = gate(), release = gate(), listed = gate();
  let active = [prs[0]], lists = 0;
  const clients = [0, 1].map(index => {
    const { ctx } = ctxFor(makeRepo().dir, async (url, init) => {
      const path = new URL(String(url)).pathname.toLowerCase();
      if (path.endsWith("/pullrequests")) {
        lists++;
        listed.open();
        return Response.json({ value: active });
      }
      const pr = prs.find(p => path.endsWith("/pullrequests/" + p.pullRequestId));
      if (!pr) {
        extra.push(`${index} ${init?.method} ${path.split("/").at(-1)}`);
        return Response.json({ value: [] });
      }
      calls.push(`${index} ${init?.method} ${pr.pullRequestId}`);
      if (init?.method === "PATCH") {
        if (!index) {
          pending.open();
          await release.done;
        }
        Object.assign(pr, JSON.parse(String(init.body)));
      }
      return Response.json(pr);
    });
    ctx.env.DPEK_CONFIG_HOME = config;
    return ctx;
  });
  function options(index: number, kind = "E", pr = "42"): UpdateOpts {
    return kind === "E" ? { pr, evidenceFile: sources[index] }
      : { pr, keepRest: true, section: "Tests", appendFile: sources[index] };
  }
  return { clients, calls, extra, pending, release, prs, config, sources, options, listed, lists: () => lists, change: () => { active = [prs[1]]; } };
}

it.each([true, false])("keeps a test row and another writer's observation without a detail comment (row first %s)", async rowFirst => {
  const w = world();
  const row = (index: number) => prTestsAdd(w.clients[index], {
    pr: "42", link: "https://example.invalid/export", name: "Order export", checked: "Export orders", actual: "Two orders were exported",
  });
  const evidence = (index: number) => updatePr(w.clients[index], w.options(index));
  const a = rowFirst ? row(0) : evidence(0);
  await Promise.race([w.pending.done, a]);
  const b = rowFirst ? evidence(1) : row(1);
  try {
    await Promise.race([b, delay(120)]);
  } finally {
    w.release.open();
  }
  await Promise.all([a, b]);
  expect(w.prs[0].description).toContain(rowFirst ? second : first);
  expect(w.prs[0].description).toContain("Two orders were exported");
  expect(w.prs[0].description).toContain("Prior proof.");
  expect(w.calls.filter(c => c.includes(" PATCH "))).toEqual(["0 PATCH 42", "1 PATCH 42"]);
  expect(w.calls.lastIndexOf("1 GET 42")).toBeGreaterThan(w.calls.indexOf("0 PATCH 42"));
});

it.each(["KK", "EE", "KE"])("reads the previous writer's text inside the lock (%s)", async pair => {
  const w = world();
  const a = updatePr(w.clients[0], w.options(0, pair[0]));
  await w.pending.done;
  const b = updatePr(w.clients[1], w.options(1, pair[1], link));
  await delay(80);
  w.release.open();
  await Promise.all([a, b]);
  expect(w.prs[0].description).toContain(first);
  expect(w.prs[0].description).toContain(second);
  expect(w.lists()).toBe(0);
  // This fixture omits the project id, so a section edit looks it up, then reads the review threads.
  expect(w.extra).toEqual([...pair].flatMap((edit, i) => edit === "E" ? [] : [i + " GET test-repo", i + " GET threads"]));
  expect(w.calls).toEqual([...pair].flatMap((edit, i) =>
    [...Array(edit === "E" ? 1 : 2).fill(i + " GET 42"), i + " PATCH 42"]));
});

it("serializes a second process in a different checkout with the same configuration", async () => {
  const w = world();
  const config = join(w.clients[1].cwd, ".git", "config");
  writeFileSync(config, readFileSync(config, "utf8").replaceAll("ferron-org", "FERRON-ORG"));
  const worker = join(tmp(), "writer.mjs");
  buildSync({ entryPoints: [fileURLToPath(new URL("./pr-write-worker.ts", import.meta.url))],
    outfile: worker, platform: "node", format: "esm", bundle: true, external: ["tedious"],
    banner: { js: 'import {createRequire} from "node:module"; const require = createRequire(import.meta.url);' } });
  const child = fork(worker, [w.clients[0].cwd, w.config, w.sources[0], JSON.stringify(w.prs[0])], { execArgv: [] });
  const exit = once(child, "exit");
  try {
    const [description] = await Promise.race([once(child, "message"), exit.then(() => { throw new Error("writer exited before PATCH"); })]);
    const b = updatePr(w.clients[1], w.options(1, "E", "!042"));
    await delay(80);
    w.prs[0].description = description;
    child.send("accepted");
    await b;
    expect((await exit)[0]).toBe(0);
    expect(w.prs[0].description).toContain(first);
    expect(w.prs[0].description).toContain(second);
  } finally {
    if (child.exitCode === null) child.kill();
  }
});

it("does not block a plain read or a different PR", async () => {
  const w = world();
  const a = updatePr(w.clients[0], w.options(0));
  await w.pending.done;
  try {
    expect((await getPr(repoClient(w.clients[1]).client, 42)).description).toBe(body);
    await updatePr(w.clients[1], w.options(1, "E", "43"));
    expect(w.prs[1].description).toContain(second);
  } finally {
    w.release.open();
    await a;
  }
});

it.each(["branch", "head", "implicit", "team"])("rejects a stale waiting update after a change to %s", async change => {
  const w = world();
  const a = updatePr(w.clients[0], w.options(0));
  await w.pending.done;
  const ctx = w.clients[1];
  const options = change === "team" ? { pr: "42", keepRest: true, section: "Rollout", replaceText: "Check whether the table changed." }
    : { ...w.options(1), pr: change === "implicit" ? undefined : "42" };
  const b = updatePr(ctx, options).then(() => "", e => e.message);
  if (change === "implicit") await w.listed.done;
  await delay(60);
  if (change === "implicit") w.change();
  if (change === "team") write(ctx.cwd, TEAM_FILE, "pullRequest:\n  actionSections: [Rollout]\n");
  if (change === "head") sh(ctx.cwd, ["commit", "--allow-empty", "-m", "New head"]);
  if (change === "branch") sh(ctx.cwd, ["switch", "-c", "another"]);
  w.release.open();
  await a;
  expect(await b).toMatch(/changed|Rollout|ambiguous/i);
  expect(w.calls.filter(c => c.includes("PATCH"))).toEqual(["0 PATCH 42"]);
});

it.each(["case", "repository", "project", "missing", "target"])("rechecks the waiting selection when %s changes", async change => {
  const w = world();
  const id = "abcd1234-abcd-1234-abcd-123456789abc";
  const other = "abcd1234-abcd-1234-abcd-123456789def";
  const ctx = w.clients[1];
  const fetch = ctx.fetch;
  ctx.fetch = async (url, init) => {
    const response = await fetch(url, init);
    if (!new URL(String(url)).pathname.endsWith("/pullrequests")) return response;
    const selected = (await response.json()).value[0];
    const again = w.lists() > 1;
    const same = again ? id.toUpperCase() : id;
    selected.repository.id = again && change === "repository" ? other : same;
    selected.repository.project.id = again && change === "project" ? other : same;
    if (again && change === "missing") delete selected.repository.project.id;
    if (again && change === "target") selected.targetRefName = "refs/heads/NEXT";
    return Response.json({ value: [selected] });
  };
  const a = updatePr(w.clients[0], w.options(0));
  await w.pending.done;
  const b = updatePr(ctx, { ...w.options(1), pr: undefined }).then(() => "", e => e.message);
  await w.listed.done;
  await delay(65);
  w.release.open();
  await a;
  const error = await b;
  expect(w.lists()).toBe(2);
  if (change === "case") {
    expect(error).toBe("");
    expect(w.prs[0].description).toContain(first);
    expect(w.prs[0].description).toContain(second);
  } else {
    expect(error).toMatch(/selection changed/i);
    expect(w.calls.filter(c => c.includes("PATCH"))).toEqual(["0 PATCH 42"]);
  }
});

it("bypasses a cached detail even for a caller without the command router", async () => {
  const w = world();
  setAdoCacheMode("all");
  const ctx = w.clients[1];
  ctx.fetch = cachedFetch(ctx.fetch, ctx.env);
  await getPr(repoClient(ctx).client, 42);
  newAdoCacheProcess();
  w.prs[0].description = body + "\n## Notes\n\nA maintainer added this.\n";
  await updatePr(ctx, w.options(1));
  expect(w.prs[0].description).toContain("A maintainer added this.");
  expect(w.calls).toEqual(["1 GET 42", "1 GET 42", "1 PATCH 42"]);
});

it("rechecks a waiting branch selection and uses the new detail for an implicit append", async () => {
  const w = world();
  const a = updatePr(w.clients[0], w.options(0));
  await w.pending.done;
  const b = updatePr(w.clients[1], { evidenceFile: w.sources[1] });
  await w.listed.done;
  await delay(60);
  w.release.open();
  await Promise.all([a, b]);
  expect(w.lists()).toBe(2);
  expect(w.calls).toEqual(["0 GET 42", "0 PATCH 42", "1 GET 42", "1 PATCH 42"]);
  expect(w.prs[0].description).toContain(first);
  expect(w.prs[0].description).toContain(second);
});

it("times out without taking an active writer's old lock", async () => {
  const w = world();
  const a = updatePr(w.clients[0], w.options(0));
  await w.pending.done;
  const dir = join(w.config, "pr-writes");
  try {
    const path = join(dir, readdirSync(dir)[0]);
    const owner = readFileSync(path, "utf8");
    utimesSync(path, new Date(0), new Date(0));
    vi.useFakeTimers({ toFake: ["setTimeout", "performance"] });
    const blocked = updatePr(w.clients[1], w.options(1)).then(() => "", e => e.message);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await blocked).toMatch(/busy.*nothing written/i);
    expect(readFileSync(path, "utf8")).toBe(owner);
    expect(w.calls).toEqual(["0 GET 42", "0 PATCH 42"]);
  } finally {
    vi.useRealTimers();
    w.release.open();
    await a;
  }
  expect(readdirSync(dir)).toEqual([]);
});

it("does not delete a replaced lock on release", async () => {
  const w = world();
  const a = updatePr(w.clients[0], w.options(0));
  await w.pending.done;
  const dir = join(w.config, "pr-writes");
  const path = join(dir, readdirSync(dir)[0]);
  writeFileSync(path, "different owner");
  w.release.open();
  await a;
  expect(readFileSync(path, "utf8")).toBe("different owner");
});

it("refuses an unavailable lock directory without a PR read or write", async () => {
  const w = world();
  write(w.config, "pr-writes", "unavailable");
  await expect(updatePr(w.clients[1], w.options(1))).rejects.toThrow(/could not be locked.*nothing written/i);
  expect(w.calls).toEqual([]);
});

it("releases the lock after an unconfirmed PATCH without trying the mutation twice", async () => {
  const w = world();
  const ctx = w.clients[0];
  const fetch = ctx.fetch;
  let attempts = 0;
  ctx.fetch = async (url, init) => {
    if (init?.method !== "PATCH") return fetch(url, init);
    attempts++;
    return Response.json({ pullRequestId: 42 });
  };
  await expect(updatePr(ctx, w.options(0))).rejects.toThrow(/could not be verified/);
  expect(attempts).toBe(1);
  expect(readdirSync(join(w.config, "pr-writes"))).toEqual([]);
  await updatePr(w.clients[1], w.options(1));
  expect(w.prs[0].description).toContain(second);
  expect(w.prs[0].description).not.toContain(first);
});
