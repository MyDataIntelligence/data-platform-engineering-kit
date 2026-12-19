import { describe, expect, it } from "vitest";
import { actionsFor, primaryActionId } from "../src/actions";
import { renderBody } from "../src/html";
import { buildModel, countVotes, itemsForHead, statusItems, toFabric, unwrap, votesFromPolicies } from "../src/model";
import { popupFor } from "../src/popups";
import { reposetStatus } from "../src/repoSetModel";
import { fx } from "./helpers";

describe("model", () => {
  it("counts Azure DevOps votes", () => {
    expect(countVotes([{ name: "a", vote: 10 }, { name: "b", vote: 5 }, { name: "c", vote: -5 }, { name: "d", vote: 0 }]).summary).toBe("2 approved, 1 waiting");
    expect(countVotes(undefined).summary).toBe("no votes");
    expect(countVotes([{ name: "a", vote: -10 }]).rejected).toBe(1);
  });

  it("falls back to the reviewers policy for the votes", () => {
    expect(votesFromPolicies(fx("pr-checks").policies)?.summary).toBe("needs approval");
    expect(votesFromPolicies([{ name: "r", kind: "reviewers", status: "approved" }])?.summary).toBe("approved");
    expect(votesFromPolicies([])).toBeUndefined();
  });

  it("unwraps the identity envelope", () => {
    expect(unwrap<{ a: number }>({ identity: {}, result: { a: 1 } }).a).toBe(1);
    expect(unwrap<{ a: number }>({ a: 2 }).a).toBe(2);
  });

  it("builds the fabric section from failures and logs", () => {
    const f = toFabric(fx("fabric-failures"), fx("fabric-logs"))!;
    expect(f.workspace).toBe("FEAT 1234 add export");
    expect(f.failed).toHaveLength(1);
    expect(f.active).toBe(1);
    expect(f.runs.map((r) => r.status)).toEqual(["Failed", "InProgress", "Completed"]);
    expect(f.cause).toContain("orders_raw");
    expect(toFabric(undefined, undefined)).toBeNull();
  });

  it("shows story, PR with votes, pipeline, threads, fabric and events", () => {
    const m = buildModel({ status: fx("status"), checks: fx("pr-checks"), fabric: toFabric(fx("fabric-failures"), fx("fabric-logs")), events: [{ id: "1", message: "new comment on PR !45", at: 1 }] });
    const items = statusItems(m);
    expect(items.map((i) => i.id)).toEqual(["story", "pr", "pipeline", "threads", "fabric", "events"]);
    expect(items[0].text).toContain("#1234 Add the order export");
    expect(items[1].text).toContain("!45");
    expect(items[1].text).toContain("1✓ 1⏳");
    expect(items[2]).toMatchObject({ tone: "bad", text: expect.stringContaining("red") });
    expect(items[3].text).toContain("2");
    expect(items[4].text).toContain("1 failed, 1 running");
  });

  it("falls back to the reviewers policy when the CLI lists no reviewers", () => {
    const { reviewers: _r, ...pr } = fx("status").pr;
    const m = buildModel({ status: { ...fx("status"), pr }, checks: fx("pr-checks") });
    expect(m.pr?.votes.summary).toBe("needs approval");
  });

  it("keeps a quiet repository down to one item", () => {
    const items = statusItems(buildModel({ status: fx("status-quiet") }));
    expect(items).toHaveLength(1);
    expect(items[0].text).toContain("main");
  });

  it("a set whose repositories come as { name, path, branch } shows their names, never [object Object]", () => {
    const m = buildModel({ status: { branch: "feature/202-x", set: { story: 202, branch: "feature/202-x", repos: [{ name: "ra", path: "p", branch: "feature/202-x" }, { name: "rb", path: "q", branch: "feature/202-y" }] } } as never });
    expect(m.set?.repos).toEqual(["ra", "rb"]);
    expect(m.set?.branches).toEqual({ rb: "feature/202-y" });
    expect(reposetStatus(m.set).tooltip).not.toContain("[object Object]");
    expect(popupFor("set", m).items.map((i) => i.label)).toEqual(expect.arrayContaining(["ra", "rb"]));
  });

  it("survives a status with missing fields", () => {
    const m = buildModel({ status: {} });
    expect(statusItems(m)[0].text).toContain("no branch");
  });
});

describe("not signed in", () => {
  it("shows one status bar item that says how to sign in", () => {
    const items = statusItems(buildModel({ status: { branch: "feature/7-x", signedIn: false, story: { id: 7, title: "(unknown)", state: "?" } } }));
    expect(items.find((i) => i.id === "signin")).toMatchObject({ text: "$(account) not signed in", tone: "warn" });
    expect(statusItems(buildModel({ status: { branch: "x" } })).some((i) => i.id === "signin")).toBe(false);
  });
});

describe("Azure DevOps could not be reached (status.reachable false)", () => {
  const status = {
    branch: "feature/7-x",
    signedIn: true,
    reachable: false,
    story: { id: 7, title: "(unknown)", state: "?" },
    pr: null,
    next: "Azure DevOps could not be reached: check the network or VPN, then run dpek status again (the local state above is right)",
    warnings: ["pull request: cannot reach dev.azure.com"],
  };

  it("says the pull request is unknown, never that there is none", () => {
    const m = buildModel({ status });
    const pr = statusItems(m).find((i) => i.id === "pr");
    expect(pr).toMatchObject({ text: "$(git-pull-request) PR unknown", tone: "warn" });
    expect(pr?.tooltip).toMatch(/could not be reached/);
    expect(popupFor("pr", m).items[0].label).toBe("Unknown: Azure DevOps could not be reached");
    expect(renderBody(m)).toContain("PR unknown");
  });

  it("does not offer Create PR for a pull request it could not read, nor any other step that needs Azure DevOps: the main button reads again", () => {
    const m = buildModel({ status });
    expect(primaryActionId(m)).toBeUndefined();
    expect(actionsFor(m).map((a) => a.id)).not.toContain("pr");
    const main = /<span class="bar-chip style-hand"[^>]*>.*?<\/span><\/span>/.exec(renderBody(m))?.[0] ?? "";
    expect(main).toContain('data-act="chip" data-id="refresh"');
    expect(main).toContain(">Refresh<");
    expect(main).toMatch(/Check the network or VPN, then refresh/);
    // what is local stays: uncommitted work is still Commit
    const dirty = buildModel({ status: { ...status, dirty: true } });
    expect(primaryActionId(dirty)).toBe("commit");
    expect(renderBody(dirty)).toContain('data-act="chat" data-id="commit"');
  });

  it("an answer that was read (or an older CLI, which leaves the field out) still means no pull request", () => {
    const m = buildModel({ status: { ...status, reachable: undefined } });
    expect(statusItems(m).some((i) => i.id === "pr")).toBe(false);
    expect(primaryActionId(m)).toBe("pr");
    expect(popupFor("pr", m).items[0].label).toBe("No pull request for this branch");
    expect(renderBody(m)).not.toContain("PR unknown");
  });
});

describe("itemsForHead: the items of the last read while another branch is checked out", () => {
  const items = [
    { id: "story", text: "$(git-branch) feature/bench-1", tooltip: "t", tone: "muted", command: "dpek.showBar" },
    { id: "pr", text: "PR 12", tooltip: "t", tone: "ok", command: "c" },
    { id: "fabric", text: "$(database) no failures", tooltip: "Fabric workspace team dev bench-1", tone: "ok", command: "c" },
    { id: "events", text: "1 event", tooltip: "t", tone: "muted", command: "c" },
  ] as const;
  it("drops the pull request and the Fabric workspace of the old branch after a checkout (live 28-11: bench-1 on bench-1-nows)", () => {
    const shown = itemsForHead([...items], "feature/bench-1", "feature/bench-1-nows");
    expect(shown.map((i) => i.id)).toEqual(["story", "events"]);
    expect(shown[0].text).toBe("$(git-branch) feature/bench-1-nows");
    expect(shown.some((i) => /bench-1"|team dev bench-1$/.test(i.tooltip))).toBe(false);
  });
  it("changes nothing while the branch is the one that was read, or HEAD is not known", () => {
    expect(itemsForHead([...items], "feature/bench-1", "feature/bench-1")).toEqual(items);
    expect(itemsForHead([...items], "feature/bench-1", undefined)).toEqual(items);
  });
});
