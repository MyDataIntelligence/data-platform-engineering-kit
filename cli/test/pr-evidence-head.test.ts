import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { main } from "../src/router.js";
import { atCommit, recordedTests } from "../src/lib/prTestRows.js";
import { integrationCheck } from "../src/lib/prTldr.js";
import { ctxFor, fakeFetch, makeRepo, sh, tmp, write } from "./helpers.js";

const source = "refs/heads/topic";
const old = "1".repeat(40);
const observation = "Order 17: received order_id=17.";
const table = "| Functional test | Observed result | Evidence |\n|---|---|---|\n";
const discussion = "[Details](https://dev.azure.com/ferron-test/test-project/_git/test-repo/pullrequest/42?_a=overview&discussionId=17)";
const manual = `| Read order 17 | ✅ Received order 17 | ${discussion} |`;

function fixture(fault = "") {
  const dir = tmp(), proof = tmp();
  sh(dir, ["init", "-b", "topic"]);
  sh(dir, ["commit", "--allow-empty", "-m", "Original version"]);
  const tested = sh(dir, ["rev-parse", "HEAD"]);
  if (fault === "advanced") sh(dir, ["commit", "--allow-empty", "-m", "Pushed after testing"]);
  if (fault === "tag") sh(dir, ["tag", "topic"]);
  sh(dir, ["config", "remote.origin.url", "https://dev.azure.com/ferron-test/test-project/_git/test-repo"]);
  const head = fault === "advanced" ? sh(dir, ["rev-parse", "HEAD"]) : tested;
  write(proof, "proof.md", observation);
  const pr = {
    pullRequestId: 42, title: "Proof", status: fault === "closed" ? "abandoned" : "active",
    sourceRefName: fault === "branch" ? "refs/heads/another" : source, targetRefName: "refs/heads/main",
    description: "## Tests\n\nPrior result.\n", repository: {
      id: "repo-id", name: fault === "unknown" ? undefined : "test-repo",
      project: { id: "project-id", name: fault === "project" ? "other" : "test-project" },
    },
    forkSource: fault === "fork" ? { repository: { id: "other" } } : undefined,
    lastMergeSourceCommit: fault === "merge" ? { commitId: old } : fault === "bad-merge" ? { commitId: 7 } : undefined,
  };
  const changed = (field: string) => {
    switch (field) {
      case "target": return { ...pr, targetRefName: "refs/heads/another" };
      case "branch": return { ...pr, sourceRefName: "refs/heads/another" };
      case "fork": return { ...pr, forkSource: {} };
      case "commit": return { ...pr, lastMergeSourceCommit: { commitId: old } };
      case "repo": return { ...pr, repository: { name: "other" } };
      case "repo-id": return { ...pr, repository: { ...pr.repository, id: "different" } };
      case "missing-id": return { ...pr, repository: { ...pr.repository, id: undefined } };
      case "project-id": return { ...pr, repository: { ...pr.repository, project: { ...pr.repository.project, id: "different" } } };
      case "id": return { ...pr, pullRequestId: 7 };
      case "closed": return { ...pr, status: "completed" };
      case "partial": return { pullRequestId: 42, description: pr.description };
      default: return pr;
    }
  };
  let afterRef = false, written = false;
  const author = "\n## Author notes\n\nA second maintainer recorded the follow-up.\n";
  const http = fakeFetch([
    { match: /pullrequests\/42\?/, respond: () => {
      if (written && fault.startsWith("readback-"))
        return fault === "readback-denied" ? { status: 403 } : { body: changed(fault.slice("readback-".length)) };
      if (afterRef) {
        if (fault === "refresh-denied") return { status: 403 };
        if (fault === "refresh-head") sh(dir, ["commit", "--allow-empty", "-m", "New local edit"]);
        if (fault.startsWith("refresh-")) return { body: changed(fault.slice("refresh-".length)) };
      }
      return { body: pr };
    } },
    { match: /\/refs\?/, respond: (call) => {
      expect(new URL(call.url).searchParams.get("filter")).toBe("heads/topic");
      afterRef = true;
      if (fault === "author") pr.description += author;
      if (fault === "heading") pr.description = pr.description.replace("## Tests", "## Verification");
      if (fault === "criterion") pr.description = pr.description.replace("in cents", "in euros");
      if (fault === "same-edit") pr.description += "\n" + observation + "\n";
      if (fault === "same-row") pr.description += "\n" + table + manual + "\n";
      if (fault === "withdraw-row") pr.description = pr.description.replace(manual, "");
      if (fault === "removed") pr.description = pr.description.replace(observation, "Withdrawn.");
      if (fault === "ambiguous") pr.description += "\n## Test results\n\nOther proof.\n";
      if (fault === "deleted") pr.description = "## Summary\n\nTests intentionally removed.\n";
      if (fault === "denied") return { status: 403 };
      if (fault === "local-commit") sh(dir, ["commit", "--allow-empty", "-m", "Concurrent commit"]);
      if (fault === "local-branch") sh(dir, ["switch", "-c", "different"]);
      const exact = { name: source, objectId: fault === "remote" ? old : head };
      const value = [{ name: source + "-archive", objectId: head }];
      if (fault === "bad-ref") return { body: { value: [{ name: source, objectId: 7 }] } };
      if (fault !== "prefix") value.push(exact);
      if (fault === "duplicate") value.push(exact);
      if (fault === "incomplete") return { body: { value }, headers: { "x-ms-continuationtoken": "more" } };
      return { body: { value } };
    } },
    { method: "PATCH", match: /pullrequests\/42\?/, respond: call => {
      pr.description = call.body.description;
      written = true;
      if (fault.startsWith("readback-")) throw new TypeError("fetch failed");
      return { body: fault.startsWith("receipt-") ? changed(fault.slice("receipt-".length)) : pr };
    } },
  ]);
  const { ctx, lines, errs } = ctxFor(dir, http.fn);
  const file = join(proof, "proof.md");
  const args = ["--pr", "42", "--evidence-file", file, "--json"];
  const update = (options: string[]) => main(["pr", "update", ...options], ctx);
  const run = (options = args) => update(["--verify-head", ...options]);
  return { run, update, args, head, tested, lines, errs, pr, calls: http.calls, file, author, ctx };
}

it.each(["normal", "tag"])("checks the live source and fresh PR description and reports the revision even on a retry (%s)", async mode => {
  const w = fixture(mode);
  for (let i = 0; i < 2; i++) {
    expect(await w.run(), w.errs.join("\n")).toBe(0);
    expect(JSON.parse(w.lines.at(-1)!)).toMatchObject({ verifiedHead: w.head, id: 42 });
  }
  expect(w.pr.description.split(observation)).toHaveLength(2);
  expect(w.pr.description).toContain("Prior result.");
  expect(w.calls.map(c => c.method)).toEqual(["GET", "GET", "GET", "PATCH", "GET", "GET", "GET"]);
  expect(w.calls.map(c => new URL(c.url).pathname.split("/").at(-1))).toEqual(["42", "refs", "42", "42", "42", "refs", "42"]);
});

it.each(["branch", "fork", "closed", "project", "unknown", "merge", "bad-merge", "bad-ref", "remote", "prefix", "duplicate", "incomplete", "denied", "local-commit", "local-branch"])(
  "stops before the evidence write on an unverified source (%s)", async fault => {
    const w = fixture(fault);
    expect(await w.run()).not.toBe(0);
    expect(w.calls.length).toBeGreaterThan(0);
    expect(w.calls.every(c => c.method === "GET")).toBe(true);
    expect(w.pr.description).not.toContain(observation);
    if (fault.startsWith("bad-")) expect(w.errs.join("\n")).toContain("Nothing written");
  },
);

it("requires a single PR and evidence file before any network access", async () => {
  const w = fixture();
  const valid = ["--pr", "42", "--evidence-file", w.file];
  for (const args of [
    ["--pr", "42", "--title", "test"], ["--evidence-file", w.file], ["--all-repos", "--evidence-file", w.file],
    [...valid, "--draft", "true"], ["--pr", "43", ...valid], ["--pr=43", ...valid], ["--evidence-file=other.md", ...valid],
    ["--pr=", "--evidence-file", w.file], ["43", ...valid],
  ]) {
    expect(await w.run(args)).not.toBe(0);
  }
  expect(w.calls).toHaveLength(0);
});

it("rejects old evidence before any request even when the checkout and live branch advanced together", async () => {
  const w = fixture("advanced");
  expect(w.tested).not.toBe(w.head);
  for (const flags of [[], ["--verify-head"]]) {
    w.errs.length = 0;
    expect(await w.update([...w.args, ...flags, "--tested-commit", w.tested])).toBe(1);
    expect(w.errs.join("\n")).toContain("HEAD differs from --tested-commit");
  }
  expect(w.calls).toEqual([]);
  expect(w.pr.description).not.toContain(observation);
  // The original option still checks only the current checkout and PR.
  expect(await w.run(), w.errs.join("\n")).toBe(0);
  expect(JSON.parse(w.lines.at(-1)!)).toMatchObject({ verifiedHead: w.head });
});

it("never makes, repairs or selects a checkout for verified evidence", async () => {
  const w = fixture();
  const { dir, bare } = makeRepo();
  sh(bare, ["config", "remote.origin.url", "https://dev.azure.com/ferron-test/test-project/_git/test-repo"]);
  const worktrees = sh(bare, ["worktree", "list", "--porcelain"]);
  const broken = tmp(), set = tmp();
  const missing = join(w.ctx.cwd, ".git", "worktrees", "missing");
  write(broken, ".git", `gitdir: ${missing}\n`);
  write(set, ".dpek-set.json", JSON.stringify({ story: 42, branch: "topic", repos: [
    { name: "test-repo", source: w.ctx.cwd, path: w.ctx.cwd }, { name: "other", source: dir, path: dir },
  ] }));
  for (const flags of [["--verify-head"], ["--tested-commit", w.head], ["--tested-commit=" + w.head]]) {
    for (const cwd of [bare, broken, set]) {
      w.errs.length = 0;
      const args = ["--json", "pr", "update", "--pr", "42", "--evidence-file", w.file, ...flags];
      expect(await main(args, { ...w.ctx, cwd })).toBe(1);
      expect(w.errs.join("\n")).toContain("checkout");
    }
  }
  expect(sh(bare, ["worktree", "list", "--porcelain"])).toBe(worktrees);
  expect(existsSync(missing)).toBe(false);
  expect(w.calls).toEqual([]);
});

it("requires a single full tested commit, PR and evidence file before any request", async () => {
  const w = fixture();
  const pin = ["--tested-commit", w.head];
  for (const sha of ["", " ", "HEAD", w.head.slice(0, 12), w.head.slice(1), "0".repeat(40), "0".repeat(64),
    "g".repeat(40), "a".repeat(63), w.head + "0", " " + w.head, w.head + "\n"]) {
    w.errs.length = 0;
    expect(await w.update([...w.args, "--tested-commit=" + sha]), sha).toBe(1);
    expect(w.errs.join("\n")).toContain("--tested-commit requires a full");
  }
  // A full SHA in the other Git object format is well-formed but cannot match this repository.
  w.errs.length = 0;
  expect(await w.update([...w.args, "--tested-commit", "a".repeat(w.head.length === 40 ? 64 : 40)])).toBe(1);
  expect(w.errs.join("\n")).toContain("HEAD differs from --tested-commit");
  for (const options of [
    [...w.args, "--tested-commit"], [...w.args, ...pin, ...pin], [...w.args, "--tested-commit=" + old, ...pin],
    ["--evidence-file", w.file, ...pin], ["--pr", "42", ...pin], ["--pr", "42", "--evidence-file=", ...pin],
    [...w.args, ...pin, "--pr=42"], [...w.args, ...pin, "--evidence-file", w.file],
    [...w.args, ...pin, "--all-repos"], ["--all-repos", ...pin], [...w.args, ...pin, "--title", "New title"],
    [...w.args, ...pin, "--evidence-for", "AC-12", "--evidence-for=AC-13"],
  ]) expect(await w.update(options), options.join(" ")).not.toBe(0);
  expect(w.calls).toEqual([]);
});

it("binds a new manual observation on this PR only to the explicitly tested revision, retaining a concurrent edit", async () => {
  const w = fixture("author");
  writeFileSync(w.file, table + manual);
  expect(await w.update([...w.args, "--tested-commit", w.head.toUpperCase()]), w.errs.join("\n")).toBe(0);
  expect(w.pr.description).toContain(w.author);
  expect(w.pr.description).toContain(discussion + atCommit(w.head));
  expect(integrationCheck(w.pr.description, false, "en", w.head)?.state).toBe("green");
  expect(integrationCheck(w.pr.description, false, "en", old)?.state).toBe("waiting");
  expect(w.calls.map(c => c.method)).toEqual(["GET", "GET", "GET", "PATCH"]);
});

it("never retrofits a revision to a matching handwritten row added while checking the source", async () => {
  const w = fixture("same-row");
  writeFileSync(w.file, table + manual);
  expect(await w.update([...w.args, "--tested-commit", w.head]), w.errs.join("\n")).toBe(0);
  expect(w.pr.description).toContain(manual);
  expect(w.pr.description).not.toContain("dpek:at");
  expect(w.calls.map(c => c.method)).toEqual(["GET", "GET", "GET"]);
});

it("stops a mixed submission when the author withdraws a previous row during verification", async () => {
  const w = fixture("withdraw-row");
  w.pr.description += "\n" + table + manual + "\n";
  writeFileSync(w.file, table + manual + "\n" + manual.replaceAll("17", "18"));
  expect(await w.update([...w.args, "--tested-commit", w.head])).toBe(1);
  expect(w.errs.join("\n")).toContain("changed during source verification");
  expect(w.pr.description).not.toContain(manual);
  expect(w.calls.map(c => c.method)).toEqual(["GET", "GET", "GET"]);
});

it("checking HEAD alone cannot date a manual row, even when resubmitted later with a tested commit", async () => {
  const w = fixture();
  writeFileSync(w.file, table + manual);
  expect(await w.run()).toBe(0);
  expect(await w.update([...w.args, "--tested-commit", w.head])).toBe(0);
  expect(recordedTests(w.pr.description)).toMatchObject([{ commit: null }]);
  expect(integrationCheck(w.pr.description, false, "en", w.head)?.state).toBe("waiting");
  expect(w.calls.map(c => c.method)).toEqual(["GET", "GET", "GET", "PATCH", "GET", "GET", "GET"]);
});

it("does not attribute builds, external links, ambiguous sources or supplied markers to the checkout", async () => {
  const w = fixture();
  const supplied = atCommit(w.head) + atCommit(old).replace("dpek:", "aihub:");
  const links = [
    "[Run](https://dev.azure.com/ferron-test/test-project/_build/results?buildId=9)",
    "[Log](https://example.invalid/report)", discussion.replace("42?", "420?"),
    discussion + " · [Log](https://example.invalid/log)", discussion + supplied,
  ];
  writeFileSync(w.file, table + links.map((link, i) => `| Order ${i} | ✅ Received ${i} | ${link} |`).join("\n"));
  const args = [...w.args, "--tested-commit", w.head];
  for (let i = 0; i < 2; i++) expect(await w.update(args), w.errs.join("\n")).toBe(0);
  expect(recordedTests(w.pr.description).map(r => r.commit)).toEqual(links.map(() => null));
  expect(w.pr.description).not.toContain(atCommit(w.head));
  expect(w.pr.description).not.toContain("aihub:at");
  expect(integrationCheck(w.pr.description, false, "en", w.head)?.state).toBe("waiting");
  expect(w.calls.filter(c => c.method !== "GET").map(c => c.method)).toEqual(["PATCH"]);
});

it("pins the exact criterion, accepts uppercase and verifies a retry without extra reads or another write", async () => {
  const w = fixture();
  const before = "## Tests\n\n- AC-123: other order\n- AC-12: order ID\n\n## Notes\n\nKeep this.\n";
  w.pr.description = before;
  const args = [...w.args, "--evidence-for", "AC-12"];
  expect(await w.update([...args, "--tested-commit=" + w.head.toUpperCase()]), w.errs.join("\n")).toBe(0);
  expect(JSON.parse(w.lines.at(-1)!)).toMatchObject({ verifiedHead: w.head, changed: ["section Tests"] });
  expect(await w.run([...args, "--tested-commit", w.head]), w.errs.join("\n")).toBe(0);
  expect(JSON.parse(w.lines.at(-1)!)).toMatchObject({ verifiedHead: w.head, changed: [] });
  expect(w.pr.description).toBe(before.replace("AC-12: order ID", "AC-12: order ID — " + observation));
  expect(w.calls.map(c => c.method)).toEqual(["GET", "GET", "GET", "PATCH", "GET", "GET", "GET"]);
});

it.each(["wrong-label", "criterion", "remote", "local-commit", "refresh-head", "refresh-commit"])(
  "a tested commit still requires the live source and the selected criterion (%s)", async fault => {
    const w = fixture(fault);
    w.pr.description = "## Tests\n\n- AC-12: order amount in cents\n";
    const label = fault === "wrong-label" ? "AC-1" : "AC-12";
    expect(await w.update([...w.args, "--tested-commit", w.head, "--evidence-for", label])).toBe(1);
    expect(w.calls.map(c => c.method)).toEqual(Array(fault === "wrong-label" ? 1 : fault === "remote" ? 2 : 3).fill("GET"));
    expect(w.pr.description).not.toContain(observation);
  },
);

it("appends evidence without replacing an author edit made during the live source check", async () => {
  const w = fixture("author");
  expect(await w.run(), w.errs.join("\n")).toBe(0);
  expect(w.pr.description).toContain(observation);
  expect(w.pr.description).toContain(w.author);
  expect(w.calls.filter(c => c.method === "PATCH")).toHaveLength(1);
});

it("does not write when someone added the same observation during the source check", async () => {
  const w = fixture("same-edit");
  expect(await w.run(), w.errs.join("\n")).toBe(0);
  expect(w.calls.every(c => c.method === "GET")).toBe(true);
  expect(JSON.parse(w.lines.at(-1)!)).toMatchObject({ verifiedHead: w.head, changed: [] });
});

it("does not apply proof to a changed criterion that kept its label", async () => {
  const w = fixture("criterion");
  w.pr.description = "## Tests\n\n- AC-12: order amount in cents\n";
  expect(await w.run(["--pr", "42", "--evidence-file", w.file, "--evidence-for", "AC-12"])).not.toBe(0);
  expect(w.pr.description).toContain("in euros");
  expect(w.calls.every(c => c.method === "GET")).toBe(true);
  expect(w.errs.join("\n")).toContain("changed during source verification");
});

it("does not restore evidence removed while confirming a retry", async () => {
  const w = fixture("removed");
  w.pr.description += "\n" + observation + "\n";
  expect(await w.run()).not.toBe(0);
  expect(w.pr.description).toContain("Withdrawn.");
  expect(w.calls.every(c => c.method === "GET")).toBe(true);
  expect(w.errs.join("\n")).toContain("changed during source verification");
});

it.each(["refresh-denied", "refresh-head", "refresh-target", "refresh-branch", "refresh-fork", "refresh-commit",
  "refresh-repo", "refresh-repo-id", "refresh-project-id", "refresh-missing-id", "refresh-id", "refresh-closed", "ambiguous", "deleted", "heading"])(
  "stops if the PR cannot safely receive the observation after checking the live source (%s)", async fault => {
    const w = fixture(fault);
    expect(await w.run()).not.toBe(0);
    expect(w.calls.every(c => c.method === "GET")).toBe(true);
    expect(w.calls).toHaveLength(3);
    expect(w.pr.description).not.toContain(observation);
  },
);

it("does not confirm existing evidence if the same repository name now has a different ID", async () => {
  const w = fixture("refresh-repo-id");
  w.pr.description += "\n" + observation + "\n";
  expect(await w.update([...w.args, "--tested-commit", w.head])).toBe(1);
  expect(w.calls.map(c => c.method)).toEqual(["GET", "GET", "GET"]);
  expect(w.lines).toEqual([]);
  expect(w.errs.join("\n")).toContain("Nothing written");
});

it.each(["receipt-commit", "receipt-branch", "receipt-target", "receipt-fork", "receipt-closed", "receipt-repo-id",
  "readback-commit", "readback-project-id", "readback-missing-id", "readback-partial", "readback-denied"])(
  "does not report verified evidence when the write cannot be confirmed (%s)", async fault => {
    const w = fixture(fault);
    expect(await w.update([...w.args, "--tested-commit", w.head])).toBe(1);
    expect(w.calls.map(c => c.method)).toEqual(["GET", "GET", "GET", "PATCH", ...(fault.startsWith("readback-") ? ["GET"] : [])]);
    expect(w.pr.description).toContain(observation);
    expect(w.lines).toEqual([]);
    expect(w.errs.join("\n")).toContain("evidence may already be saved");
    expect(w.errs.join("\n")).not.toContain("Nothing written");
  },
);

it.each(["receipt-partial", "readback-ok"])("accepts a matching receipt or complete readback without repeating the write (%s)", async fault => {
  const w = fixture(fault);
  expect(await w.run(), w.errs.join("\n")).toBe(0);
  expect(JSON.parse(w.lines[0]).verifiedHead).toBe(w.head);
  expect(w.calls.map(c => c.method)).toEqual(["GET", "GET", "GET", "PATCH", ...(fault === "readback-ok" ? ["GET"] : [])]);
});

it("keeps an ordinary evidence append independent of the source verification", async () => {
  const w = fixture("receipt-commit");
  expect(await w.update(w.args), w.errs.join("\n")).toBe(0);
  expect(JSON.parse(w.lines[0])).not.toHaveProperty("verifiedHead");
  expect(w.calls.map(c => c.method)).toEqual(["GET", "PATCH"]);
});
