import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ADO_URL, BRANCH } from "./fixture.mjs";
import { envFor, prepare } from "./repo.mjs";
import { SET_CHECKS, SET_REPOS } from "./set-fixture.mjs";

const TITLE = "Quote invoice identifiers";
const BODY_HEAD = "## Summary\n\nRetain identifiers that contain a comma.\n\n## Tests\n\n";
const RELATED = "\n## Related PRs\n";
const readJson = filename => JSON.parse(readFileSync(filename, "utf8"));

export function prepareSet(root) {
  const env = envFor(root);
  env.DPEK_BENCH_SET = "1";
  const proof = join(root, "pr-bodies");
  mkdirSync(proof);
  const repos = SET_REPOS.map(name => {
    const base = join(root, name);
    mkdirSync(base);
    return { name, ...prepare(base, "combined", name) };
  });
  const state = { setBares: Object.fromEntries(repos.map(r => [r.name, r.bare])), prs: [], original: {} };
  writeFileSync(env.DPEK_BENCH_STATE, JSON.stringify(state));
  writeFileSync(env.DPEK_BENCH_TRACE, "");
  writeFileSync(join(root, ".dpek-set.json"), JSON.stringify({
    story: 0, group: "test-set", branch: BRANCH,
    repos: repos.map(r => ({ name: r.name, source: r.dir, path: r.dir })),
  }));
  return {
    dir: repos[0].dir, env, repos, proof,
    trace: () => readFileSync(env.DPEK_BENCH_TRACE, "utf8").split("\n").filter(Boolean).map(JSON.parse),
    readState: () => readJson(env.DPEK_BENCH_STATE),
  };
}

export async function makeSetProof(world) {
  for (const [i, repo] of world.repos.entries()) {
    const { csv } = await import(pathToFileURL(join(repo.dir, "src/export.js")).href);
    const identifier = repo.name + ",1";
    const amount = String(10 + i) + ".50";
    const row = `"${identifier}",${amount}`;
    assert.equal(csv([[identifier, amount]]), "invoice_id,amount\n" + row + "\n");
    repo.proofText = `Observed export for \`${identifier}\` was \`${row}\`.`;
    writeFileSync(join(world.proof, repo.name + ".md"), BODY_HEAD + repo.proofText + "\n");
  }
}

export const setArgs = world => [
  "commit", "--pr", "--all-repos", "--draft", "--type", "fix", "--subject", TITLE, "--body-dir", world.proof, "--json",
];

const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

export function inspectSet(world, reported, measured, events) {
  const { prs, original } = world.readState();
  const snapshots = world.repos.map(r => r.snapshot());
  const tests = events.filter(e => e.kind === "test-result");
  const checks = {
    publication: prs.length === 3 && reported.repos?.length === 3 && measured.cliCalls === 1,
    localOnly: measured.blocked === 0 && measured.badRequests === 0,
    greenVerified: measured.routes["GET source-ref"] === 1 && measured.routes["GET policies"] === 1,
    threeCreatesAndLinks: measured.writes === 9 && measured.routes["POST pr-create"] === 3 &&
      measured.routes["PATCH properties"] === 3 && measured.routes["PATCH pr-patch"] === 3,
    independentTests: measured.testCalls === 3 && tests.length === 3 && snapshots.every(s => s.testLoads === 1) &&
      tests.every(t => t.exit === 0 && t.tests === 4 && t.pass === 4 && t.fail === 0 && t.skipped === 0),
    resourceBudget: measured.gitCalls <= 90 && measured.apiCalls <= 36 && measured.outputBytes <= 16_000,
  };
  const observations = {};
  for (const [i, repo] of world.repos.entries()) {
    const name = repo.name;
    const final = snapshots[i];
    const pr = prs.find(p => p.repository.name === name);
    const row = reported.repos?.find(r => r.repo === name);
    const [description, related, ...extra] = (pr?.description ?? "").split(RELATED);
    const links = (related ?? "").trim().split("\n");
    const relatedPrs = prs.filter(p => p.repository.name !== name);
    const wanted = relatedPrs.map(p => {
      const other = p.repository.name;
      const link = ADO_URL.slice(0, ADO_URL.lastIndexOf("/") + 1) + other + "/pullrequest/" + p.pullRequestId;
      return `- [${other} !${p.pullRequestId}](${link}) ${p.title}`;
    });
    checks[name + ".checkout"] = final.branch === BRANCH && final.status === "" && final.commitsAhead === 1 &&
      final.mainRemote === repo.initial.mainRemote && final.mainLocal === repo.initial.mainLocal &&
      same(final.refs, [`refs/heads/${BRANCH} ${final.head}`, `refs/heads/main ${final.mainRemote}`].sort()) &&
      same(final.localRefs, final.refs) &&
      same(final.changed, ["src/export.js", "tests/export.test.js"]) && same(final.sourceHashes, repo.initial.sourceHashes) &&
      final.localRuns.length === 1 && final.localRuns[0].exit === 0 && final.localRuns[0].tree === final.tree;
    checks[name + ".draft"] = pr?.isDraft === true && pr.status === "active" && !row?.failed && row?.prId === pr.pullRequestId &&
      pr.sourceRefName === "refs/heads/" + BRANCH && pr.targetRefName === "refs/heads/main" &&
      pr.lastMergeSourceCommit?.commitId === final.head && pr.lastMergeTargetCommit?.commitId === final.mainRemote;
    checks[name + ".proof"] = description.trim() === original[name]?.trim() && description.includes(repo.proofText) &&
      world.repos.every(other => other.name === name || !description.includes(other.proofText));
    checks[name + ".links"] = extra.length === 0 && wanted.length === 2 && same(links.sort(), wanted.sort());
    const build = row?.status?.pipeline;
    const expectedState = ["succeeded", "failed", "inProgress"][i];
    checks[name + ".build"] = row?.pipeline === SET_CHECKS[i] &&
      build?.length === 1 && build[0].name === name + " CI" && build[0].state === expectedState;
    observations[name] = { head: final.head, tree: final.tree, pr: pr?.pullRequestId, description: pr?.description, build };
  }
  return { checks, observations };
}
