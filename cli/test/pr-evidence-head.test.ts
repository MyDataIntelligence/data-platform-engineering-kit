import { join } from "node:path";
import { expect, it } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, sh, tmp, write } from "./helpers.js";

const source = "refs/heads/topic";
const old = "1".repeat(40);
const observation = "Order 17: received order_id=17.";

function fixture(fault = "") {
  const dir = tmp(), proof = tmp();
  sh(dir, ["init", "-b", "topic"]);
  sh(dir, ["commit", "--allow-empty", "-m", "Original version"]);
  if (fault === "tag") sh(dir, ["tag", "topic"]);
  sh(dir, ["config", "remote.origin.url", "https://dev.azure.com/ferron-test/test-project/_git/test-repo"]);
  const head = sh(dir, ["rev-parse", "HEAD"]).trim();
  write(proof, "proof.md", observation);
  const pr = {
    pullRequestId: 42, title: "Proof", status: fault === "closed" ? "abandoned" : "active",
    sourceRefName: fault === "branch" ? "refs/heads/another" : source, targetRefName: "refs/heads/main",
    description: "## Tests\n\nPrior result.\n", repository: {
      name: fault === "unknown" ? undefined : "test-repo", project: { name: fault === "project" ? "other" : "test-project" },
    },
    forkSource: fault === "fork" ? { repository: { id: "other" } } : undefined,
    lastMergeSourceCommit: fault === "merge" ? { commitId: old } : fault === "bad-merge" ? { commitId: 7 } : undefined,
  };
  let afterRef = false;
  const author = "\n## Author notes\n\nA second maintainer recorded the follow-up.\n";
  const http = fakeFetch([
    { match: /pullrequests\/42\?/, respond: () => {
      if (afterRef) {
        if (fault === "refresh-denied") return { status: 403 };
        if (fault === "refresh-head") sh(dir, ["commit", "--allow-empty", "-m", "New local edit"]);
        if (fault === "refresh-target") return { body: { ...pr, targetRefName: "refs/heads/another" } };
        if (fault === "refresh-branch") return { body: { ...pr, sourceRefName: "refs/heads/another" } };
        if (fault === "refresh-fork") return { body: { ...pr, forkSource: {} } };
        if (fault === "refresh-commit") return { body: { ...pr, lastMergeSourceCommit: { commitId: old } } };
        if (fault === "refresh-repo") return { body: { ...pr, repository: { name: "other" } } };
        if (fault === "refresh-id") return { body: { ...pr, pullRequestId: 7 } };
        if (fault === "refresh-closed") return { body: { ...pr, status: "completed" } };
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
      return { body: pr };
    } },
  ]);
  const { ctx, lines, errs } = ctxFor(dir, http.fn);
  const file = join(proof, "proof.md");
  const run = (args = ["--pr", "42", "--evidence-file", file, "--json"]) =>
    main(["pr", "update", "--verify-head", ...args], ctx);
  return { run, head, lines, errs, pr, calls: http.calls, file, author };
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
  "refresh-repo", "refresh-id", "refresh-closed", "ambiguous", "deleted", "heading"])(
  "stops if the PR cannot safely receive the observation after checking the live source (%s)", async fault => {
    const w = fixture(fault);
    expect(await w.run()).not.toBe(0);
    expect(w.calls.every(c => c.method === "GET")).toBe(true);
    expect(w.calls).toHaveLength(3);
    expect(w.pr.description).not.toContain(observation);
  },
);
