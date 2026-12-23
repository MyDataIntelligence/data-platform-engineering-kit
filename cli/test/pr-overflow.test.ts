import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { repoClient } from "../src/lib/context.js";
import { changeDescription } from "../src/lib/prWrite.js";
import { editSection, rehydrate, splitOverflow } from "../src/lib/templates.js";
import { ctxFor, makeRepo, sh, tmp, write } from "./helpers.js";
import { overflowOf, prWorld, type PrWorld } from "./prWorld.js";

const TEMPLATE = "## Beschrijving\n<!-- wat en waarom -->\n\n## Wijzigingen\n\n## Tests\n\n## Acties voor gebruikers\n";
const POINTER = '_(Vervolg in de PR-comment "Volledige beschrijving".)_';

function setup(template = TEMPLATE): { dir: string; world: PrWorld } {
  const { dir } = makeRepo();
  write(dir, ".azuredevops/pull_request_template.md", template);
  write(dir, ".agents/skills/_shared/references/team.yaml", "language: nl\npullRequest:\n  language: nl\nrepositories:\n  - name: test-repo\n    defaultTarget: main\n");
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-m", "chore: sjablonen"]);
  sh(dir, ["push", "origin", "main"]);
  sh(dir, ["checkout", "-b", "feature/1234-lang"]);
  write(dir, "a.py", "print(1)\n");
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-m", "feat: lange beschrijving"]);
  const world = prWorld();
  world.workItems.set(1234, { id: 1234, fields: { "System.Title": "Lange PR", "System.WorkItemType": "User Story" }, relations: [] });
  return { dir, world };
}

const file = (text: string): string => {
  const p = join(tmp(), "f.md");
  writeFileSync(p, text, "utf8");
  return p;
};
const para = (n: number): string => Array.from({ length: n }, (_, i) => `Alinea B${i + 1}: de export van de orders gaat voortaan per dag in plaats van per week, zodat de afnemer de cijfers sneller ziet.`).join("\n\n");
const LONG = `## Beschrijving\n${para(40)}\n\n## Wijzigingen\nKort.\n\n## Tests\nNog niet uitgevoerd.\n\n## Acties voor gebruikers\nn.v.t.\n`;
const EXTRA = Array.from({ length: 5 }, (_, i) => `Handmatige controle ${i + 1}: de export van dag ${i + 1} had 100 rijen in gold.orders, gelijk aan de bron.`).join("\n\n");

async function run(dir: string, world: PrWorld, args: string[], env?: NodeJS.ProcessEnv): Promise<{ code: number; out: string; err: string }> {
  const { ctx, lines, errs } = ctxFor(dir, world.fn);
  // `env`: one dpek home for several commands (what errors learn saved is read by pr create)
  if (env) ctx.env = env;
  const code = await main(args, ctx);
  return { code, out: lines.join("\n"), err: errs.join("\n") };
}

/** Which of the 40 paragraphs are in neither the description nor the overflow comment. */
function missing(world: PrWorld, id: number): string[] {
  const all = `${world.prs.get(id).description}\n${overflowOf(world, id).text}`;
  return Array.from({ length: 40 }, (_, i) => `Alinea B${i + 1}:`).filter((p) => !all.includes(p));
}
const pointers = (s: string): number => s.split(POINTER).length - 1;

describe("a description over 4000 characters keeps every line through later writes", () => {
  it("pr update of another section: what the overflow comment held is still in the description or the comment", async () => {
    const { dir, world } = setup();
    expect((await run(dir, world, ["pr", "create", "--body-file", file(LONG)])).code).toBe(0);
    const id = [...world.prs.keys()][0];
    expect(missing(world, id)).toEqual([]);
    expect(overflowOf(world, id).text).toContain("Alinea B40:");

    const r = await run(dir, world, ["pr", "update", "--section", "Tests", "--replace-file", file(EXTRA)]);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    const d: string = world.prs.get(id).description;
    expect(d.length).toBeLessThanOrEqual(4000);
    expect(d).toContain("Handmatige controle 5");
    expect(missing(world, id)).toEqual([]);
    expect(pointers(d)).toBe(1);
    expect(overflowOf(world, id).count).toBe(1);
    // the comment holds the rest once, without the pointer line of the earlier cut
    expect(overflowOf(world, id).text).not.toContain(POINTER);
    expect(overflowOf(world, id).text.split("Alinea B40:").length - 1).toBe(1);
  });

  it("pr tests add on a shortened description: the earlier overflow stays", async () => {
    const { dir, world } = setup();
    expect((await run(dir, world, ["pr", "create", "--body-file", file(LONG)])).code).toBe(0);
    const id = [...world.prs.keys()][0];
    const r = await run(dir, world, ["pr", "tests", "add", "--link", "https://example.com/run/9", "--name", "Export per dag in DEV", "--checked", "rijen van gold.orders voor 10 december", "--expected", "100 rijen", "--actual", "100 rijen, gelijk aan de bron"]);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    const d: string = world.prs.get(id).description;
    expect(d).toContain("https://example.com/run/9");
    expect(missing(world, id)).toEqual([]);
    expect(pointers(d)).toBe(1);
    expect(overflowOf(world, id).count).toBe(1);
  });

  it("pr create again on the branch: the long section is kept whole, not its shortened half", async () => {
    const { dir, world } = setup();
    expect((await run(dir, world, ["pr", "create", "--body-file", file(LONG)])).code).toBe(0);
    const id = [...world.prs.keys()][0];
    const r = await run(dir, world, ["pr", "create", "--summary-text", "De export gaat per dag."]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("kept (already filled in the PR): Beschrijving");
    expect(missing(world, id)).toEqual([]);
    expect(pointers(world.prs.get(id).description)).toBe(1);
    expect(overflowOf(world, id).count).toBe(1);
  });

  it("a section that fits again after an edit ends without the pointer", async () => {
    const { dir, world } = setup();
    expect((await run(dir, world, ["pr", "create", "--body-file", file(LONG)])).code).toBe(0);
    const id = [...world.prs.keys()][0];
    expect((await run(dir, world, ["pr", "update", "--section", "Beschrijving", "--replace-text", "De export gaat per dag."])).code).toBe(0);
    const d: string = world.prs.get(id).description;
    expect(d).toContain("De export gaat per dag.");
    expect(d).not.toContain(POINTER);
    expect(d).not.toContain("Alinea B40:");
  });

  it("pr copy takes the whole description of the old PR, not its shortened half", async () => {
    const { dir, world } = setup();
    expect((await run(dir, world, ["pr", "create", "--body-file", file(LONG)])).code).toBe(0);
    const from = [...world.prs.keys()][0];
    world.prs.set(77, { pullRequestId: 77, status: "active", title: "Nieuw", description: "", sourceRefName: "refs/heads/feature/1234-nieuw", targetRefName: "refs/heads/main" });
    const r = await run(dir, world, ["pr", "copy", "--from", String(from), "--to", "77"]);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(missing(world, 77)).toEqual([]);
    expect(pointers(world.prs.get(77).description)).toBe(1);
    expect(overflowOf(world, 77).count).toBe(1);
  });

  it("the comment that holds the rest cannot be read: nothing is written", async () => {
    const { dir, world } = setup();
    expect((await run(dir, world, ["pr", "create", "--body-file", file(LONG)])).code).toBe(0);
    const id = [...world.prs.keys()][0];
    const before = world.prs.get(id).description;
    world.fail = (c) => (c.method === "GET" && /\/threads\?/.test(c.url) ? { status: 500, message: "TF400898: An Internal Error Occurred." } : undefined);
    const r = await run(dir, world, ["pr", "update", "--section", "Tests", "--replace-file", file(EXTRA)]);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/rest of the description .* could not be read.*nothing written/);
    expect(world.prs.get(id).description).toBe(before);
  });
});

describe("the overflow comment is written before the description", () => {
  const threadsDown = (c: { method: string; url: string }) => (c.method !== "GET" && /\/threads(\/|\?)/.test(c.url) ? { status: 503, message: "TF400733: Service Unavailable" } : undefined);

  it("pr update: the comment call fails, the PR stays as it was; the same command again writes both", async () => {
    const { dir, world } = setup();
    expect((await run(dir, world, ["pr", "create", "--summary-text", "De export gaat per dag."])).code).toBe(0);
    const id = [...world.prs.keys()][0];
    const before = world.prs.get(id).description;
    world.fail = threadsDown;
    const args = ["pr", "update", "--section", "Beschrijving", "--replace-file", file(para(40))];
    const r = await run(dir, world, args);
    expect(r.code).toBe(1);
    expect(r.err).toContain("(503)");
    expect(world.prs.get(id).description).toBe(before);
    expect(world.calls.filter((c) => c.method === "PATCH" && /pullrequests\/\d+\?/.test(c.url) && c.body.description !== undefined)).toEqual([]);

    world.fail = undefined;
    expect((await run(dir, world, args)).code).toBe(0);
    expect(missing(world, id)).toEqual([]);
    expect(overflowOf(world, id).count).toBe(1);
  });

  it("pr create: the comment call fails, the answer still names the new PR and how to repair it; the same command again leaves nothing missing", async () => {
    const { dir, world } = setup();
    world.fail = threadsDown;
    const args = ["pr", "create", "--body-file", file(LONG)];
    const r = await run(dir, world, args);
    const id = [...world.prs.keys()][0];
    expect(r.code).toBe(1);
    expect(r.out).toContain(`PR !${id} created: https://dev.azure.com/ferron-org/test-project/_git/test-repo/pullrequest/${id}`);
    expect(r.err).toMatch(new RegExp(`PR !${id} is created, but the rest of the description .* could not be verified in a PR comment.*\\(503\\).*dpek pr create`));
    expect(missing(world, id).length).toBeGreaterThan(0);

    world.fail = undefined;
    const again = await run(dir, world, args);
    expect(again.code).toBe(0);
    expect(again.out).toContain(`PR !${id} updated`);
    expect(missing(world, id)).toEqual([]);
    expect(overflowOf(world, id).count).toBe(1);
    expect(pointers(world.prs.get(id).description)).toBe(1);
  });

  it("a description that points to a comment that is not there: pr update says which section to write again", async () => {
    const { dir, world } = setup();
    world.fail = threadsDown;
    await run(dir, world, ["pr", "create", "--body-file", file(LONG)]);
    world.fail = undefined;
    const id = [...world.prs.keys()][0];
    const r = await run(dir, world, ["pr", "update", "--section", "Tests", "--replace-text", "Handmatig gecontroleerd in DEV: 100 rijen."]);
    expect(r.code).toBe(0);
    expect(r.out).toContain('"Beschrijving" was shortened earlier and its rest is in no PR comment: write the section again: dpek pr update --section "Beschrijving" --replace-file <file>');
    expect(world.prs.get(id).description).not.toContain(POINTER);
  });

  it("the description cannot be written after the comment was: the comment gets its old text back", async () => {
    const { dir, world } = setup();
    expect((await run(dir, world, ["pr", "create", "--body-file", file(LONG)])).code).toBe(0);
    const id = [...world.prs.keys()][0];
    const [description, comment] = [world.prs.get(id).description, overflowOf(world, id).text];
    world.fail = (c) => (c.method === "PATCH" && /pullrequests\/\d+\?/.test(c.url) ? { status: 409, message: "TF401028: The pull request was changed by someone else." } : undefined);
    const r = await run(dir, world, ["pr", "update", "--section", "Tests", "--replace-file", file(EXTRA)]);
    expect(r.code).toBe(1);
    expect(world.prs.get(id).description).toBe(description);
    expect(overflowOf(world, id).text).toBe(comment);
  });

  it("pr fill on a shortened description: a field that makes it longer keeps every line; a comment call that fails writes nothing", async () => {
    const { dir, world } = setup(`${TEMPLATE}\n## Release\n\n- Release summary: TODO: one sentence for the release notes\n`);
    expect((await run(dir, world, ["pr", "create", "--body-file", file(LONG)])).code).toBe(0);
    const id = [...world.prs.keys()][0];
    expect(missing(world, id)).toEqual([]);
    const summary = `De export van de orders gaat per dag. ${"Elke afnemer ziet om zeven uur de cijfers van gisteren. ".repeat(10).trim()}`;
    const r = await run(dir, world, ["pr", "fill", "--set", `Release summary=${summary}`]);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    const d: string = world.prs.get(id).description;
    expect(d.length).toBeLessThanOrEqual(4000);
    expect(`${d}\n${overflowOf(world, id).text}`).toContain(summary);
    expect(missing(world, id)).toEqual([]);
    expect(pointers(d)).toBe(1);
    expect(overflowOf(world, id).count).toBe(1);

    const from = world.calls.length;
    world.fail = threadsDown;
    // Make the overflow itself different, so this edit really needs a comment write.
    const extra = "Ook op zondag krijgen alle afnemers een actueel overzicht. ".repeat(30).trim();
    const f = await run(dir, world, ["pr", "fill", "--set", `Release summary=${summary} ${extra}`]);
    expect(f.code).toBe(1);
    expect(f.err).toContain("(503)");
    expect(world.prs.get(id).description).toBe(d);
    expect(world.calls.slice(from).filter((c) => c.method === "PATCH" && /pullrequests\/\d+\?/.test(c.url))).toEqual([]);
  });

  it("the comment fails on pr create: a later write that is not the repair stops, so the rerun of pr create still finds what to write again", async () => {
    const { dir, world } = setup();
    const env = ctxFor(dir, world.fn).ctx.env;
    // a fixed error on the branch: pr create would write its section into the shortened description
    const learned = await run(dir, world, ["errors", "learn", "--error", "KeyError: 'orders_20261207' in load_orders", "--source", "pipeline", "--cause", "De laadjob las de tabel te vroeg.", "--fix", "Draai eerst de kopieerjob."], env);
    expect(learned.code).toBe(0);
    expect(learned.out).toContain("dpek pr create puts it in");
    world.fail = threadsDown;
    const args = ["pr", "create", "--body-file", file(LONG)];
    expect((await run(dir, world, args, env)).code).toBe(1);
    world.fail = undefined;
    const id = [...world.prs.keys()][0];
    const cut: string = world.prs.get(id).description;
    expect(cut).toContain(POINTER);
    expect(cut).not.toContain("Draai eerst de kopieerjob.");

    // a link added by pr comment: the thread is posted, the description is left as it is and the answer names the repair
    const c = await run(dir, world, ["pr", "comment", "--title", "Rijen per dag", "--text", "100 rijen.", "--closed", "--link-section", "Tests"], env);
    expect(c.code).toBe(1);
    expect(c.out).toContain(`PR !${id}: closed thread`);
    expect(c.err).toContain(`not linked from the 'Tests' section: PR !${id}: "Beschrijving" was shortened earlier and its rest is in no PR comment: write the section again: dpek pr update --pr ${id} --section "Beschrijving" --replace-file <file>; nothing written; add the line:`);
    expect(world.prs.get(id).description).toBe(cut);

    const again = await run(dir, world, args, env);
    expect(again.code).toBe(0);
    expect(missing(world, id)).toEqual([]);
    expect(`${world.prs.get(id).description}\n${overflowOf(world, id).text}`).toContain("Draai eerst de kopieerjob.");
    expect(overflowOf(world, id).count).toBe(1);
  });

  it("an overflow comment that was deleted is never written to: the rest goes to a new one", async () => {
    const { dir, world } = setup();
    expect((await run(dir, world, ["pr", "create", "--body-file", file(LONG)])).code).toBe(0);
    const id = [...world.prs.keys()][0];
    // the service may still give the text of a deleted comment
    world.threads.get(id)![0].comments[0].isDeleted = true;
    const from = world.calls.length;
    const r = await run(dir, world, ["pr", "update", "--section", "Tests", "--replace-file", file(EXTRA)]);
    expect(r.code).toBe(0);
    expect(r.out).toContain('"Beschrijving" was shortened earlier and its rest is in no PR comment');
    expect(world.calls.slice(from).filter((c) => c.method === "PATCH" && /threads\/1\/comments/.test(c.url))).toEqual([]);
    expect(world.threads.get(id)!.filter((t) => !t.comments[0].isDeleted && /^\*\*Volledige beschrijving\*\*/.test(t.comments[0].content ?? ""))).toHaveLength(1);
  });
});

describe("every command that adds to a description keeps it under 4000 characters", () => {
  // a description just under the cap, as one that was split once stays
  const NEAR = (() => {
    const base = `## Beschrijving\n\n${para(30)}\n\n## Tests\n\nNog niet uitgevoerd.\n`;
    return base.replace("\n\n## Tests", `\n\nOpmerking: ${"x".repeat(3990 - base.length - 13)}\n\n## Tests`);
  })();
  const pr = (world: PrWorld, id: number, description: string) =>
    world.prs.set(id, { pullRequestId: id, status: "active", title: `PR ${id}`, description, sourceRefName: `refs/heads/feature/1234-lang-${id}`, targetRefName: "refs/heads/main", repository: { id: "repo-guid", name: "test-repo", project: { id: "proj-guid", name: "test-project" } } });
  const whole = (world: PrWorld, id: number): string => `${world.prs.get(id).description}\n${overflowOf(world, id).text}`;
  const lost = (world: PrWorld, id: number): string[] => Array.from({ length: 30 }, (_, i) => `Alinea B${i + 1}:`).filter((p) => !whole(world, id).includes(p));
  const prUrl = "https://dev.azure.com/ferron-org/test-project/_git/test-repo/pullrequest/42";

  it("pr comment --link-section: the link goes in and the rest to the one overflow comment; the same command again adds a second link", async () => {
    expect(NEAR.length).toBe(3990);
    const { dir, world } = setup();
    pr(world, 42, NEAR);
    const args = ["pr", "comment", "--pr", "42", "--title", "Rijen per dag", "--text", "100 rijen in gold.orders.", "--closed", "--link-section", "Tests"];
    for (const n of [1, 2]) {
      const r = await run(dir, world, args);
      expect(r.err).toBe("");
      expect(r.code).toBe(0);
      const d: string = world.prs.get(42).description;
      expect(d.length).toBeLessThanOrEqual(4000);
      expect(pointers(d)).toBe(1);
      expect(overflowOf(world, 42).count).toBe(1);
      expect(world.threads.get(42)!.filter((t) => t.comments[0].content.startsWith("**Rijen per dag**"))).toHaveLength(n);
      expect(whole(world, 42).split("Details: [Rijen per dag](").length - 1).toBe(n);
      expect(lost(world, 42)).toEqual([]);
    }
  });

  it("evidence add: the image is linked and the rest goes to the overflow comment", async () => {
    const { dir, world } = setup();
    pr(world, 42, NEAR);
    const png = join(tmp(), "rijen per dag.png");
    writeFileSync(png, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const r = await run(dir, world, ["evidence", "add", "--pr", "42", "--file", png]);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(world.prs.get(42).description.length).toBeLessThanOrEqual(4000);
    expect(whole(world, 42)).toContain("![rijen-per-dag](https://dev.azure.com/ferron-org/_apis/attachments/rijen-per-dag.png)");
    expect(overflowOf(world, 42).count).toBe(1);
    expect(lost(world, 42)).toEqual([]);
  });

  it("crossrepo link-prs: the related pull requests go in and the rest goes to the overflow comment", async () => {
    const { dir, world } = setup();
    pr(world, 42, NEAR);
    pr(world, 43, "## Beschrijving\n\nKort.\n");
    world.workItems.set(1234, { id: 1234, fields: { "System.Title": "Lange PR", "System.WorkItemType": "User Story" }, relations: [42, 43].map((id) => ({ rel: "ArtifactLink", url: `vstfs:///Git/PullRequestId/proj-guid%2Frepo-guid%2F${id}` })) });
    const r = await run(dir, world, ["crossrepo", "link-prs", "--story", "1234"]);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toContain("test-repo !42: related PRs section updated");
    expect(world.prs.get(42).description.length).toBeLessThanOrEqual(4000);
    expect(whole(world, 42)).toContain("[test-repo !43](");
    expect(lost(world, 42)).toEqual([]);
  });

  it("errors learn: the section goes into the whole description of the branch's PR, not into the 400 characters the list gives", async () => {
    const { dir, world } = setup();
    world.prs.set(42, { pullRequestId: 42, status: "active", title: "Lang", description: `## Beschrijving\n\n${para(8)}\n`, sourceRefName: "refs/heads/feature/1234-lang", targetRefName: "refs/heads/main" });
    const r = await run(dir, world, ["errors", "learn", "--error", "KeyError: 'orders_20261207' in load_orders", "--source", "pipeline", "--cause", "De laadjob las de tabel te vroeg.", "--fix", "Draai eerst de kopieerjob."]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("in PR !42");
    const d: string = world.prs.get(42).description;
    expect(d).toContain("Alinea B8:");
    expect(d).toContain("Draai eerst de kopieerjob.");
  });

  it("pr comment and evidence add: a description that cannot be written is said with what was done and the command that adds the link", async () => {
    const { dir, world } = setup();
    pr(world, 42, "## Beschrijving\n\nKort.\n\n## Tests\n\nNog niet uitgevoerd.\n");
    world.fail = (c) => (c.method === "PATCH" && /pullrequests\/42\?/.test(c.url) ? { status: 409, message: "TF401028: The pull request was changed by someone else." } : undefined);
    const c = await run(dir, world, ["pr", "comment", "--pr", "42", "--title", "Rijen per dag", "--text", "100 rijen.", "--link-section", "Tests"]);
    expect(c.code).toBe(1);
    const thread = `${prUrl}?_a=overview&discussionId=1`;
    expect(c.out).toContain(`PR !42: thread 1 posted: ${thread}`);
    expect(c.err).toContain("not linked from the 'Tests' section: Azure DevOps PATCH");
    expect(c.err).toContain(`(409)`);
    expect(c.err).toContain(`dpek pr update --pr 42 --section "Tests" --append-text "Details: [Rijen per dag](${thread})"`);
    expect(world.threads.get(42)).toHaveLength(1);

    const png = join(tmp(), "rijen.png");
    writeFileSync(png, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const e = await run(dir, world, ["evidence", "add", "--pr", "42", "--file", png]);
    expect(e.code).toBe(1);
    expect(e.out).toContain("PR !42: rijen.png uploaded: https://dev.azure.com/ferron-org/_apis/attachments/rijen.png");
    expect(e.err).toContain(`dpek pr update --pr 42 --section "Tests" --append-text "![rijen](https://dev.azure.com/ferron-org/_apis/attachments/rijen.png)"`);
  });

  it("the command named for the link works as given: --as-is for a section the PR does not have, no double quote inside the quoted text, never 'run the command again'", async () => {
    const { dir, world } = setup();
    pr(world, 43, "## Beschrijving\n\nKort.\n");
    world.fail = (c) => (c.method === "PATCH" && /pullrequests\/43\?/.test(c.url) ? { status: 409, message: "TF401028: The pull request was changed by someone else." } : undefined);
    const png = join(tmp(), "rijen.png");
    writeFileSync(png, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const e = await run(dir, world, ["evidence", "add", "--pr", "43", "--file", png, "--caption", 'Rijen "per dag"']);
    expect(e.code).toBe(1);
    expect(e.err).toContain(`dpek pr update --pr 43 --section "Evidence" --as-is --append-text "![Rijen 'per dag'](https://dev.azure.com/ferron-org/_apis/attachments/rijen.png)"`);

    // the overflow comment cannot be read: the thread is posted, and running pr comment again would post it twice
    pr(world, 42, NEAR);
    expect((await run(dir, world, ["pr", "comment", "--pr", "42", "--title", "Rijen per dag", "--text", "100 rijen.", "--closed", "--link-section", "Tests"])).code).toBe(0);
    world.fail = (c) => (c.method === "GET" && /\/42\/threads\?/.test(c.url) ? { status: 500, message: "TF400898: An Internal Error Occurred." } : undefined);
    const c = await run(dir, world, ["pr", "comment", "--pr", "42", "--title", "Rijen per uur", "--text", "24 rijen.", "--closed", "--link-section", "Tests"]);
    expect(c.code).toBe(1);
    expect(c.out).toContain("PR !42: closed thread");
    expect(c.err).toMatch(/could not be read .*\(500\).*: nothing written; add the line: dpek pr update --pr 42 --section "Tests" --append-text "Details: \[Rijen per uur\]/);
    expect(c.err).not.toContain("run the command again");
  });

  it("the shared write of dbt impact --write and pr data-diff --write: a section of facts on a full description is split, the comment first; the same facts again write nothing", async () => {
    const { dir, world } = setup();
    pr(world, 42, NEAR);
    const { client } = repoClient(ctxFor(dir, world.fn).ctx);
    const rows = Array.from({ length: 12 }, (_, i) => `| model_${i} | 100 rijen | 100 rijen |`).join("\n");
    const edit = (d: string) => editSection(d, "Data-diff", { replace: `| Model | Basis | Feature |\n|---|---|---|\n${rows}` });
    const from = world.calls.length;
    expect((await changeDescription(client, 42, NEAR, edit, "nl")).written).toBe(true);
    expect(world.calls.slice(from).filter((c) => c.method !== "GET").map((c) => (/threads/.test(c.url) ? "comment" : "description"))).toEqual(["comment", "description"]);
    expect(world.prs.get(42).description.length).toBeLessThanOrEqual(4000);
    expect(whole(world, 42)).toContain("| model_11 | 100 rijen | 100 rijen |");
    expect(lost(world, 42)).toEqual([]);
    expect(overflowOf(world, 42).count).toBe(1);
    expect((await changeDescription(client, 42, world.prs.get(42).description, edit, "nl")).written).toBe(false);
  });
});

describe("rehydrate puts back what splitOverflow moved", () => {
  const back = (text: string) => {
    const fit = splitOverflow(text, "nl");
    expect(fit.description.length).toBeLessThanOrEqual(4000);
    expect(fit.overflow).toBeTruthy();
    return rehydrate(fit.description, fit.overflow!);
  };

  it("paragraphs: the same text", () => {
    const text = `## Beschrijving\n\n${para(40)}\n\n## Tests\n\nNog niet uitgevoerd.\n`;
    expect(back(text)).toBe(text);
  });

  it("a list cut between two items: one list again", () => {
    const text = `## Beschrijving\n\nKort.\n\n## Tests\n\n${Array.from({ length: 120 }, (_, i) => `- Stap ${i}: de selector kiest model ${i} en de run is groen.`).join("\n")}\n`;
    expect(back(text)).toBe(text);
  });

  it("a table cut between two rows: the comment repeats the header, the table comes back as one", () => {
    const rows = Array.from({ length: 70 }, (_, i) => `| Controle ${i} | gold.orders dag ${i} | 100 rijen | 100 rijen |`).join("\n");
    const text = `## Beschrijving\n\nKort.\n\n## Tests\n\n| Test | Wat gecontroleerd | Verwacht | Werkelijk |\n|---|---|---|---|\n${rows}\n`;
    const fit = splitOverflow(text, "nl");
    expect(fit.overflow!.startsWith("## Tests\n\n| Test | Wat gecontroleerd | Verwacht | Werkelijk |\n|---|---|---|---|\n| Controle ")).toBe(true);
    expect(rehydrate(fit.description, fit.overflow!)).toBe(text);
  });

  it("a table is never cut down to its header: it moves as a whole", () => {
    const rows = Array.from({ length: 2 }, (_, i) => `| Controle ${i} | ${"x".repeat(3900)} |`).join("\n");
    const text = `## Beschrijving\n\nKort.\n\n## Tests\n\nUitleg.\n\n| Test | Uitkomst |\n|---|---|\n${rows}\n`;
    const fit = splitOverflow(text, "nl");
    expect(fit.description).not.toContain("| Test | Uitkomst |");
    expect(fit.description).toContain("Uitleg.");
    expect(rehydrate(fit.description, fit.overflow!)).toBe(text);
  });

  it("a code block cut in the middle: one block again", () => {
    const code = Array.from({ length: 150 }, (_, i) => `select ${i} as stap, count(*) from gold.orders;`).join("\n");
    const text = `## Beschrijving\n\nKort.\n\n## Tests\n\n\`\`\`sql\n${code}\n\`\`\`\n\nKlaar.\n`;
    expect(back(text)).toBe(text);
  });

  it("a paragraph of wrapped lines is not cut in the middle: it moves as a whole", () => {
    const wrapped = (n: number) => Array.from({ length: 8 }, (_, i) => `regel ${i} van alinea ${n}: de export van de orders gaat voortaan per dag in plaats van per week`).join("\n");
    const text = `## Beschrijving\n\n${Array.from({ length: 8 }, (_, n) => wrapped(n)).join("\n\n")}\n\n## Tests\n\nNog niet uitgevoerd.\n`;
    const fit = splitOverflow(text, "nl");
    expect(fit.overflow!.startsWith("## Beschrijving\n\nregel 0 van alinea ")).toBe(true);
    expect(rehydrate(fit.description, fit.overflow!)).toBe(text);
  });

  it("two tables with the same header and a blank line between them stay two tables", () => {
    const table = (n: number) => `| Test | Uitkomst |\n|---|---|\n${Array.from({ length: 25 }, (_, i) => `| Controle ${n}.${i} van de export per dag naar gold.orders | 100 rijen, gelijk aan de bron |`).join("\n")}`;
    for (const pad of [10, 40, 80, 120]) {
      const text = `## Tests\n\n${"x".repeat(pad)}\n\n${table(1)}\n\n${table(2)}\n\n${table(3)}\n`;
      expect(back(text)).toBe(text);
    }
  });

  it("a first paragraph that is too long itself is cut at a word and comes back as one line", () => {
    const text = `## Beschrijving\n\n${"woord ".repeat(900).trim()}.\n\n## Tests\n\nNog niet uitgevoerd.\n`;
    const fit = splitOverflow(text, "nl");
    expect(fit.description).toContain(`woord …\n\n${POINTER}`);
    expect(fit.overflow!.startsWith("## Beschrijving\n\n… woord")).toBe(true);
    expect(rehydrate(fit.description, fit.overflow!)).toBe(text);
  });

  it("any mix of paragraphs, lists, tables and code comes back as it was", () => {
    let seed = 7;
    const r = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const n = (max: number) => 1 + Math.floor(r() * max);
    const blocks = [
      () => Array.from({ length: n(30) }, (_, i) => `Alinea ${i} ${"woord ".repeat(n(25)).trim()}.`).join("\n\n"),
      () => Array.from({ length: n(30) }, (_, i) => `- punt ${i} ${"x".repeat(n(60))}`).join("\n"),
      () => `| Kolom ${n(3)} | Uitkomst |\n|---|---|\n${Array.from({ length: n(30) }, (_, i) => `| rij ${i} | ${"z".repeat(n(80))} |`).join("\n")}`,
      () => `\`\`\`sql\n${Array.from({ length: n(30) }, (_, i) => (r() < 0.1 ? "" : `select ${i} from t${"q".repeat(n(40))};`)).join("\n")}\nselect 1;\n\`\`\``,
      () => `Lange alinea ${"woord ".repeat(100 + n(600)).trim()}.`,
    ];
    let splits = 0;
    for (let i = 0; i < 400; i++) {
      const text = Array.from({ length: n(4) }, (_, s) => `## Sectie ${s}\n\n${Array.from({ length: n(4) }, () => blocks[Math.floor(r() * blocks.length)]()).join("\n\n")}`).join("\n\n") + "\n";
      const fit = splitOverflow(text, i % 2 ? "nl" : "en");
      expect(fit.description.length).toBeLessThanOrEqual(4000);
      // two lists with a blank line between them: a cut there joins them without it (the one thing that is not exact)
      if (!fit.overflow || /^- [^\n]*\n\n- /m.test(text)) continue;
      splits++;
      expect(rehydrate(fit.description, fit.overflow)).toBe(text);
    }
    expect(splits).toBeGreaterThan(200);
  });

  it("a text without sections", () => {
    const text = `${para(40)}\n`;
    expect(back(text)).toBe(text);
  });

  it("headings alone over the cap: the comment holds the whole text and gives it back", () => {
    const text = Array.from({ length: 90 }, (_, i) => `## Onderdeel ${i} van de wijziging aan de export per dag\n\nx${i}`).join("\n\n") + "\n";
    const fit = splitOverflow(text, "nl");
    expect(fit.description.length).toBeLessThanOrEqual(4000);
    expect(rehydrate(fit.description, fit.overflow!)).toBe(text);
  });

  it("a heading that was renamed in the PR after the cut still gets its rest", () => {
    const fit = splitOverflow(`## Beschrijving\n\n${para(40)}\n\n## Tests\n\nNog niet uitgevoerd.\n`, "nl");
    const cut: string[] = [];
    const full = rehydrate(fit.description.replace("## Beschrijving", "## Wat en waarom"), fit.overflow!, cut);
    expect(full).toContain("## Wat en waarom\n\nAlinea B1:");
    expect(full).toContain("Alinea B40:");
    expect(cut).toEqual([]);
  });

  it("text added after the pointer stays after the text that comes back", () => {
    const fit = splitOverflow(`## Beschrijving\n\n${para(40)}\n`, "nl");
    const later = fit.description.trimEnd() + "\n\nLater toegevoegd.\n";
    const full = rehydrate(later, fit.overflow!);
    expect(full.indexOf("Alinea B40:")).toBeLessThan(full.indexOf("Later toegevoegd."));
    expect(full).not.toContain(POINTER);
  });

  it("a comment written by the old double split (it holds a pointer line itself) gives no pointer back", () => {
    const full = rehydrate(`## Beschrijving\n\nA\n\n${POINTER}\n`, `## Beschrijving\n\nB\n\n${POINTER}\n\nC`);
    expect(full).toBe("## Beschrijving\n\nA\n\nB\n\nC\n");
  });

  it("no comment for a pointer: the pointer goes, the section is named", () => {
    const cut: string[] = [];
    expect(rehydrate(`## Beschrijving\n\nA\n\n${POINTER}\n\n## Tests\n\nx\n`, "", cut)).toBe("## Beschrijving\n\nA\n\n## Tests\n\nx\n");
    expect(cut).toEqual(["Beschrijving"]);
  });
});
