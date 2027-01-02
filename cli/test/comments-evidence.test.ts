import { linkSync, readdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { run as runComments } from "../src/commands/comments.js";
import { freshRefSha } from "../src/lib/git.js";
import { readJournal } from "../src/lib/journal.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, sh, tmp, write } from "./helpers.js";

const observation = "Exporting order 17 returned two rows.";
const answer = "Both exported rows now contain the order ID.";

async function world(fault = "") {
  const { dir } = makeRepo();
  const home = tmp(), proof = join(home, "proof.md");
  write(home, "proof.md", observation);
  const head = freshRefSha(dir, "HEAD")!;
  const other = (head[0] === "a" ? "b" : "a").repeat(40);
  const pr = {
    pullRequestId: 42, status: "active", sourceRefName: "refs/heads/main", targetRefName: "refs/heads/release",
    repository: { id: "repo", name: "test-repo", project: { id: "project", name: "test-project" } },
    lastMergeSourceCommit: { commitId: head }, description: "## Tests\n\nPrior observation.\n",
  };
  const me = { id: "operator" };
  const reviewer = { id: 1, content: "Check both rows.", author: { id: "reviewer" } };
  const thread = { id: 7, comments: [reviewer], status: "active" };
  let denyStatus = fault === "status denied";
  const changed = () => { thread.comments[0] = { ...reviewer, content: "Check the header too." }; };
  const http = fakeFetch([
    { match: /pullrequests\/42\?/, respond: () => ({ body: pr }) },
    { match: /\/refs\?/, respond: () => ({ body: { value: [{ name: pr.sourceRefName, objectId: fault === "source" ? other : head }] } }) },
    { match: /pullrequests\/42\/threads\?/, respond: () => ({ body: { value: [thread] } }) },
    { match: /_apis\/connectionData\?/, respond: () => ({ body: { authenticatedUser: me } }) },
    { method: "PATCH", match: /pullrequests\/42\?/, respond: c => {
      pr.description = c.body.description;
      if (fault === "feedback") changed();
      if (fault === "invalid comments") thread.comments[0].id = 0;
      if (fault === "lost evidence") throw new TypeError("fetch failed");
      if (fault === "contradiction") pr.lastMergeSourceCommit.commitId = other;
      if (fault === "short changed") pr.targetRefName = "refs/heads/another";
      if (fault.startsWith("short")) return { body: { pullRequestId: 42, description: pr.description } };
      return { body: pr };
    } },
    { method: "POST", match: /threads\/7\/comments\?/, respond: c => {
      const reply = { id: 2, parentCommentId: 1, content: c.body.content, author: me };
      thread.comments.push(reply);
      if (fault === "after reply") changed();
      if (fault === "lost reply") throw new TypeError("fetch failed");
      return { body: reply };
    } },
    { method: "PATCH", match: /threads\/7\?/, respond: c => {
      if (denyStatus) {
        denyStatus = false;
        return { status: 403, body: { message: "Status change denied" } };
      }
      thread.status = c.body.status;
      return { body: thread };
    } },
  ]);
  const { ctx, lines, errs } = ctxFor(dir, http.fn);
  const read = async () => {
    expect(await main(["comments", "get", "--pr", "42", "--json"], ctx)).toBe(0);
    return JSON.parse(lines.pop()!).threads[0].replyRef as string;
  };
  const ref = await read();
  http.calls.length = 0;
  const args = ["--pr", "42", "--evidence-file", proof, "--verify-head"];
  const reply = (target = ref) => ["--reply", `${target}:fixed:${answer}`];
  const run = (options = [...args, ...reply()]) => main(["comments", "reply", ...options], ctx);
  const writes = () => http.calls.filter(c => c.method !== "GET").map(c => `${c.method} ${new URL(c.url).pathname.split("/").at(-1)}`);
  return { ctx, run, args, reply, read, ref, proof, head, other, thread, lines, errs, pr, calls: http.calls, writes, changed, home };
}

it.each(["normal", "short", "lost evidence"])("checks the review before and after the proof and before closing (%s)", async mode => {
  const w = await world(mode);
  const yaml = join(w.home, "replies.yaml");
  write(w.home, "replies.yaml", `- threadId: "${w.ref}"\n  text: "${answer}"\n  status: fixed\n`);
  expect(await w.run(["--pr", "42", "--evidence-file", w.proof, "--tested-commit", w.head, "--replies-file", yaml, "--json"]), w.errs.join("\n")).toBe(0);
  expect(JSON.parse(w.lines[0])).toMatchObject({ pr: 42, replied: [7], evidence: { id: 42, verifiedHead: w.head, changed: ["section Tests"] } });
  expect(w.pr.description).toContain(observation);
  expect(w.thread.status).toBe("fixed");
  expect(w.writes()).toEqual(["PATCH 42", "POST comments", "PATCH 7"]);
  const paths = w.calls.map(c => new URL(c.url).pathname.split("/").at(-1));
  expect(paths.slice(0, 2).sort()).toEqual(["42", "threads"]);
  expect(paths.slice(2)).toEqual(["refs", "42", "42", ...(mode === "normal" ? [] : ["42"]), "threads", "comments", "threads", "7"]);
  expect(readJournal(w.ctx.cwd).slice(-2).map(row => row.status)).toEqual(["ok", "ok"]);
});

it("refuses ambiguous or unreviewed inputs and other revisions before any request", async () => {
  const w = await world();
  for (const options of [
    [...w.args.slice(2), ...w.reply()], [...w.args, "--pr", "7", ...w.reply()], [...w.args, "--evidence-file=other.md", ...w.reply()],
    [...w.args.slice(0, -1), ...w.reply()], [...w.args, ...w.reply("7")], [...w.args, ...w.reply(), ...w.reply()],
    [...w.args, "--tested-commit", w.other, ...w.reply()], [...w.args, "--reply", "broken"], [...w.args, "--return-threads", ...w.reply()],
  ]) expect(await w.run(options)).toBe(1);
  w.ctx.batch = "retry";
  expect(await w.run()).toBe(1);
  delete w.ctx.batch;
  w.ctx.cwd = tmp();
  expect(await w.run()).toBe(1);
  expect(w.calls).toHaveLength(0);
});

it("rejects conflicting or invalid YAML resolve instructions before publishing evidence or replies", async () => {
  const w = await world();
  for (const [resolve, status] of [["false", "fixed"], ['"false"', "closed"], ["false", "wontFix"], ["true", "active"], ['"true"', "closed"], ["[]", "fixed"]]) {
    write(w.home, "replies.yaml", `- threadId: "${w.ref}"\n  text: "${answer}"\n  resolve: ${resolve}\n  status: ${status}\n`);
    expect(await w.run([...w.args, "--replies-file", join(w.home, "replies.yaml")])).toBe(1);
    expect(w.errs.at(-1)).toMatch(/resolve (disagree|must be true or false)/);
  }
  expect(w.calls).toEqual([]);
});

it("refuses the same reply and evidence file, including hard links and linked directories, before any request", async () => {
  const w = await world();
  const yaml = join(w.home, "replies.yaml"), alias = join(w.home, "alias.md"), linked = join(tmp(), "linked");
  write(w.home, "replies.yaml", `- threadId: "${w.ref}"\n  text: "${answer}"\n`);
  linkSync(yaml, alias);
  symlinkSync(w.home, linked, process.platform === "win32" ? "junction" : "dir");
  for (const proof of [yaml, alias, join(linked, "replies.yaml")]) {
    expect(await w.run(["--pr", "42", "--evidence-file", proof, "--verify-head", "--replies-file", yaml])).toBe(1);
    expect(w.errs.at(-1)).toContain("--replies-file and --evidence-file must be separate");
  }
  expect(w.calls).toEqual([]);
});

it.each(["new", "present", "standalone retry", "standalone first"])("keeps a simultaneous retry outside the write lock until the status is saved (%s)", async mode => {
  const w = await world();
  if (mode === "present") w.pr.description += `\n${observation}\n`;
  const standalone = ["--pr", "42", ...w.reply()];
  const combined = mode.startsWith("standalone")
    ? ["--pr", "42", "--evidence-file", w.proof, "--tested-commit", w.head, ...w.reply()]
    : [...w.args, ...w.reply()];
  const fetch = w.ctx.fetch;
  const locks = join(w.ctx.env.DPEK_CONFIG_HOME!, "pr-writes");
  const held: number[] = [];
  let retry: Promise<string> | undefined, overlapping = 0;
  w.ctx.fetch = async (url, init) => {
    if (init?.method === "POST") {
      // Start a second writer before the server sees the first answer. Its first read must wait.
      held.push(readdirSync(locks).length);
      const before = w.calls.length;
      retry = runComments(["reply", ...(mode === "standalone retry" ? standalone : combined)], { ...w.ctx, fetch }).then(() => "posted", e => e.message);
      await new Promise<void>(resolve => setImmediate(resolve));
      overlapping = w.calls.length - before;
    }
    if (init?.method === "PATCH" && /threads\/7\?/.test(String(url))) held.push(readdirSync(locks).length);
    return fetch(url, init);
  };
  const code = await w.run(mode === "standalone first" ? standalone : combined);
  expect(await retry).toMatch(/thread 7 changed/);
  expect(code, w.errs.join("\n")).toBe(0);
  expect(held).toEqual([1, 1]);
  expect(overlapping).toBe(0);
  expect(w.writes()).toEqual([...(mode === "present" || mode === "standalone first" ? [] : ["PATCH 42"]), "POST comments", "PATCH 7"]);
  expect(w.thread.status).toBe("fixed");
  expect(readdirSync(locks)).toEqual([]);
});

it.each([false, true])("rechecks the implicit PR after a reviewed reply waits for evidence (another PR opens: %s)", async another => {
  const w = await world();
  const fetch = w.ctx.fetch;
  const other = { ...w.pr, pullRequestId: 43, targetRefName: "refs/heads/another" };
  let lists = 0, retry: Promise<string> | undefined;
  let listed!: () => void;
  const firstList = new Promise<void>(resolve => { listed = resolve; });
  w.ctx.fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith("/pullrequests")) {
      lists++;
      listed();
      return Response.json({ value: another && lists > 1 ? [w.pr, other] : [w.pr] });
    }
    if (init?.method === "PATCH" && path.endsWith("/pullrequests/42")) {
      retry = runComments(["reply", ...w.reply()], w.ctx).then(() => "", e => e.message);
      await Promise.race([firstList, retry]);
      await new Promise<void>(resolve => setImmediate(resolve));
    }
    return fetch(url, init);
  };
  // The first user requests the already active status. Only the waiting writer could close this thread.
  expect(await w.run([...w.args, "--reply", `${w.ref}:active:`]), w.errs.join("\n")).toBe(0);
  const error = await retry;
  expect(lists).toBe(2);
  if (another) expect(error).toMatch(/more than one active pull request.*--pr/);
  else expect(error).toBe("");
  expect(w.writes()).toEqual(another ? ["PATCH 42"] : ["PATCH 42", "POST comments", "PATCH 7"]);
  expect(w.thread.status).toBe(another ? "active" : "fixed");
  expect(w.pr.description).toContain(observation);
});

it("keeps a standalone reviewed reply to the existing PR, discussion and write requests", async () => {
  const w = await world();
  expect(await w.run(["--pr", "42", ...w.reply()]), w.errs.join("\n")).toBe(0);
  expect(w.calls.map(c => new URL(c.url).pathname.split("/").at(-1))).toEqual(["42", "threads", "comments", "threads", "7"]);
  expect(w.writes()).toEqual(["POST comments", "PATCH 7"]);
  expect(w.pr.description).not.toContain(observation);
});

it.each([
  { change: "head", read: 2 }, { change: "branch", read: 2 }, { change: "head", read: 3 },
])("stops a combined reply if the local $change changes during discussion read $read", async ({ change, read }) => {
  const w = await world();
  const fetch = w.ctx.fetch;
  let discussions = 0;
  w.ctx.fetch = async (url, init) => {
    const response = await fetch(url, init);
    if (/\/threads\?/.test(String(url)) && ++discussions === read)
      sh(w.ctx.cwd, change === "head" ? ["commit", "--allow-empty", "-m", "New head"] : ["switch", "-c", "another"]);
    return response;
  };
  expect(await w.run(["--pr", "42", "--evidence-file", w.proof, "--tested-commit", w.head, ...w.reply()])).toBe(1);
  expect(w.writes()).toEqual(["PATCH 42", ...(read === 3 ? ["POST comments"] : [])]);
  expect(w.errs.join(" ")).toMatch(/evidence confirmed.*local branch or HEAD changed/);
  expect(w.thread.status).toBe("active");
  expect(w.pr.description).toContain(observation);
  expect(readdirSync(join(w.ctx.env.DPEK_CONFIG_HOME!, "pr-writes"))).toEqual([]);
});

it.each(["source", "stale"])("rejects changed input before publishing either step (%s)", async fault => {
  const w = await world(fault);
  if (fault === "stale") w.changed();
  expect(await w.run()).toBe(1);
  expect(w.writes()).toEqual([]);
  expect(w.errs.join(" ")).toContain("No replies sent");
});

it.each(["contradiction", "feedback", "short changed", "after reply"])("stops at the first changed observation (%s)", async fault => {
  const w = await world(fault);
  expect(await w.run()).toBe(1);
  expect(w.writes()).toEqual(["PATCH 42", ...(fault === "after reply" ? ["POST comments"] : [])]);
  expect(w.errs.join(" ")).toContain(fault === "contradiction" ? "evidence may already be saved" : "evidence confirmed");
  expect(w.thread.status).toBe("active");
});

it("distinguishes confirmed evidence from untouched replies after an incomplete thread read", async () => {
  const w = await world("invalid comments");
  expect(await w.run()).toBe(1);
  expect(w.writes()).toEqual(["PATCH 42"]);
  expect(w.pr.description).toContain(observation);
  expect(w.errs.join(" ")).toMatch(/evidence confirmed.*incomplete or ambiguous comments.*No replies or statuses changed/);
  expect(w.errs.join(" ")).not.toMatch(/nothing (posted or changed|written)/i);
  expect(readdirSync(join(w.ctx.env.DPEK_CONFIG_HOME!, "pr-writes"))).toEqual([]);
});

it("resumes a lost reply only with a fresh review and without a second evidence or comment write", async () => {
  const w = await world("lost reply");
  expect(await w.run()).toBe(1);
  expect(w.errs.join(" ")).toContain("evidence confirmed");
  const entries = readJournal(w.ctx.cwd);
  expect(entries.map(entry => entry.status)).toEqual(["ok", "failed"]);
  expect(entries[1].next).toContain("inspect");
  expect(JSON.stringify(entries)).not.toContain(answer);
  expect(await w.run()).toBe(1);
  const ref = await w.read();
  expect(await w.run([...w.args, ...w.reply(ref)]), w.errs.join(" ")).toBe(0);
  expect(w.lines.at(-1)).toMatch(/evidence already present[\s\S]*status set: 7=fixed/);
  expect(w.writes()).toEqual(["PATCH 42", "POST comments", "PATCH 7"]);
  expect(w.pr.description.split(observation)).toHaveLength(2);
});

it.each([false, true])("reports only a status change when resuming after a denied status update (json=%s)", async json => {
  const w = await world("status denied");
  expect(await w.run()).toBe(1);
  expect(w.errs.join(" ")).toMatch(/evidence confirmed.*7 \(reply only\).*7=fixed \(status\)/);
  const fresh = await w.read();
  expect(await w.run([...w.args, "--reply", `${fresh}:fixed:`, ...(json ? ["--json"] : [])])).toBe(0);
  expect(w.writes()).toEqual(["PATCH 42", "POST comments", "PATCH 7", "PATCH 7"]);
  expect(w.thread.status).toBe("fixed");
  const line = w.lines.at(-1)!;
  const journal = readJournal(w.ctx.cwd).at(-1)!.result;
  if (json) {
    expect(JSON.parse(line)).toMatchObject({ replied: [7], statusOnly: ["7=fixed"], evidence: { changed: [] } });
    expect(journal).toContain('"statusOnly":["7=fixed"]');
  } else {
    expect(line).toMatch(/!42: nothing posted; status set: 7=fixed$/);
    expect(journal).toBe("!42: nothing posted; status set: 7=fixed");
  }
});

it("previews both steps without publication or journal entries", async () => {
  const w = await world();
  expect(await w.run([...w.args, ...w.reply(), "--dry-run", "--json"])).toBe(0);
  expect(JSON.parse(w.lines[0])).toMatchObject({ dryRun: true, evidence: { verifiedHead: w.head }, replied: [7] });
  expect(w.writes()).toEqual([]);
  expect(readJournal(w.ctx.cwd)).toEqual([]);
});
