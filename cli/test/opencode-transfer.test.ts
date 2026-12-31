import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { it, expect } from "vitest";
import { receipt, report, resumeSource, stopSource } from "../../plugins/opencode2-sidebar/transfer.ts";
import { sessionWatch } from "../src/lib/sessionWatch.js";
import { ctxFor, fakeFetch, tmp } from "./helpers.js";

function fixture(stuck = false) {
  const running = new Set(["ses_old", "ses_child", "ses_nested", "ses_other"]);
  const jobs = new Map([["j1", "ses_nested"], ["j2", "ses_other"]]);
  const pending = new Map([["auto", "synthetic"]]);
  const client = {
    session: {
      list: async ({ parentID }: { parentID: string }) => ({
        data: [{ id: "ses_child", parentID: "ses_old" }, { id: "ses_nested", parentID: "ses_child" }, { id: "ses_other" }].filter(s => !s.parentID || parentID === s.parentID), cursor: {},
      }),
      active: async () => Object.fromEntries([...running].map(id => [id, { type: "running" }])),
      interrupt: async ({ sessionID }: { sessionID: string }) => running.delete(sessionID),
      get: async () => ({ cost: 2.82 }),
      inbox: {
        list: async () => [...pending].map(([id, type]) => ({ id, type, payload: { metadata: { source: "goal" } } })),
        cancel: async ({ inboxID }: { inboxID: string }) => pending.delete(inboxID),
      },
    },
    experimental: { job: {
      list: async () => [...jobs].map(([id, sessionID]) => ({ id, sessionID, kind: "shell", status: "running" })),
      cancel: async ({ id }: { id: string }) => !stuck && jobs.delete(id),
    } },
  };
  return { running, jobs, pending, stop: (home: string, transfer = true) => stopSource(client as unknown as Parameters<typeof stopSource>[0], home, "ses_old", transfer ? "ses_new" : undefined) };
}

it("stops a nested chat, background shell and sleeping watcher, preserving other tabs and a durable link", async () => {
  const f = fixture();
  const home = tmp();
  const { ctx } = ctxFor(tmp(), fakeFetch([]).fn);
  ctx.env.DPEK_CONFIG_HOME = home;
  const watch = sessionWatch({ ...ctx, sleep: undefined }, "ses_old", async child => { await child.sleep!(60000); throw Error("not interrupted"); });
  const result = await f.stop(home);
  await watch;
  expect(f.running).toEqual(new Set(["ses_other"]));
  expect([...f.jobs.keys()]).toEqual(["j2"]);
  expect(f.pending.size).toBe(0);
  expect(result).toMatchObject({ agents: 2, jobs: 1, watches: 1 });
  expect(report(result)).toContain("opencode --session ses_new");
  expect(report(result)).toContain("≈ 282 AI-credits");
  expect(await receipt(home, "ses_old")).toEqual(result);
  expect(await receipt(home, "ses_other")).toBeUndefined();
  expect(existsSync(join(home, "sessions", "handed-off-ses_other.json"))).toBe(false);
  await sessionWatch(ctx, "ses_child", async () => { throw Error("should not restart"); });
});

it("keeps queued user input and never claims a successful stop", async () => {
  const f = fixture(), home = tmp();
  f.pending.set("original", "user");
  await expect(f.stop(home)).rejects.toThrow("wachtrij");
  expect(f.pending.has("original")).toBe(true);
  expect(await receipt(home, "ses_old")).toBeUndefined();
});

it("labels account credits separately from the chat estimate and preserves a CLI handoff", async () => {
  const home = tmp(), dir = join(home, "sessions");
  mkdirSync(dir);
  const marker = join(dir, "handed-off-ses_old.json");
  writeFileSync(marker, JSON.stringify({ handoff: "saved" }));
  writeFileSync(join(dir, "budget-ses_old.json"), JSON.stringify({ sessionID: "ses_old", state: { measuredBy: "endpoint", chatUsedUsd: 3 } }));
  const r = await fixture().stop(home);
  expect(r.usage).toContain("300 AI-credits (account");
  expect(r.usage).toContain("$2,82");
  expect(JSON.parse(readFileSync(marker, "utf8")).handoff).toBe("saved");
});

it("does not start a successor or report success for a stuck job", async () => {
  const home = tmp();
  await expect(fixture(true).stop(home)).rejects.toThrow("actieve taken");
  expect(await receipt(home, "ses_old")).toBeUndefined();
});

it("stops without transferring, blocks subsequent model requests until resume, and keeps sibling tabs usable", async () => {
  const { budgetGuard } = await import("../../plugins/opencode2/dpek-session-size.js");
  const home = tmp(), f = fixture();
  f.pending.set("original", "user");
  const result = await f.stop(home, false);
  expect(f.pending.size).toBe(0);
  expect(report(result)).not.toContain("--session");
  const gate = budgetGuard(tmp(), { get: async () => ({}) }, { DPEK_CONFIG_HOME: home });
  await expect(gate({ sessionID: "ses_old" })).rejects.toThrow("Hervat");
  await gate({ sessionID: "ses_other" });
  await resumeSource(home, "ses_old");
  await gate({ sessionID: "ses_old" });
  expect(await receipt(home, "ses_old")).toBeUndefined();
});
