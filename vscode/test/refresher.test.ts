import { describe, expect, it } from "vitest";
import { CliError } from "../src/cli";
import { buildModel } from "../src/model";
import { journalChangesBar, Refresher, type Result } from "../src/refresher";

const model = buildModel({ status: { branch: "x" } });

function make(load: () => Promise<typeof model>, gap = 60_000) {
  const results: Result[] = [];
  let t = 1_000_000;
  const r = new Refresher(load, (x) => results.push(x), { minGapMs: () => gap, now: () => t });
  return { r, results, advance: (ms: number) => (t += ms) };
}

describe("Refresher", () => {
  it("makes at most two reads for a burst of triggers", async () => {
    let n = 0;
    const { r } = make(async () => {
      n++;
      await new Promise((x) => setTimeout(x, 20));
      return model;
    });
    await Promise.all([r.request("manual"), r.request("manual"), r.request("manual")]);
    await new Promise((x) => setTimeout(x, 80));
    expect(n).toBeLessThanOrEqual(2);
  });

  it("does not poll while the window is not focused, but a manual refresh works", async () => {
    let n = 0;
    const { r, advance } = make(async () => (n++, model));
    r.focused = false;
    advance(10 * 60_000);
    await r.request("timer");
    expect(n).toBe(0);
    await r.request("manual");
    expect(n).toBe(1);
  });

  it("skips automatic triggers while the last read is fresh", async () => {
    let n = 0;
    const { r, advance } = make(async () => (n++, model));
    await r.request("start");
    await r.request("timer");
    expect(n).toBe(1);
    advance(31_000);
    await r.request("timer");
    expect(n).toBe(2);
  });

  it("publishes a typed error and keeps the last good model", async () => {
    let fail = false;
    const { r, results, advance } = make(async () => {
      if (fail) throw new CliError("missing", "dpek was not found. Install it with: npm i -g data-platform-engineering-kit");
      return model;
    });
    await r.request("manual");
    fail = true;
    advance(1);
    await r.request("manual");
    const last = results[1];
    expect(last.ok).toBe(false);
    if (!last.ok) {
      expect(last.error.kind).toBe("missing");
      expect(last.last).toBe(model);
    }
  });

  it("backs off automatic triggers by 10x a slow read's duration", async () => {
    let n = 0;
    const { r, advance } = make(async () => {
      n++;
      advance(20_000); // the read takes 20 s
      return model;
    });
    await r.request("manual");
    advance(100_000);
    await r.request("timer"); // 100 s after the read: still backed off
    expect(n).toBe(1);
    advance(101_000);
    await r.request("timer"); // 201 s after the read: runs
    expect(n).toBe(2);
  });

  it("a focus, a start or a due re-read during a read joins it: no second read right after", async () => {
    let n = 0;
    const { r } = make(async () => {
      n++;
      await new Promise((x) => setTimeout(x, 20));
      return model;
    });
    const first = r.request("focus");
    await Promise.all([r.request("focus"), r.request("timer"), r.request("start")]);
    await first;
    await new Promise((x) => setTimeout(x, 60));
    expect(n).toBe(1);
  });

  it("does not delay a manual refresh after a slow read", async () => {
    let n = 0;
    const { r, advance } = make(async () => {
      n++;
      advance(20_000);
      return model;
    });
    await r.request("manual");
    await r.request("manual");
    expect(n).toBe(2);
  });

  it("does not delay timer refreshes after a fast read", async () => {
    let n = 0;
    const { r, advance } = make(
      async () => {
        n++;
        advance(1_000);
        return model;
      },
      60_000,
    );
    await r.request("manual");
    advance(30_000); // 31 s after the read finished
    await r.request("timer");
    expect(n).toBe(2);
  });

  it("caps the back-off at 10 minutes", async () => {
    let n = 0;
    const { r, advance } = make(async () => {
      n++;
      advance(120_000); // the read takes 120 s; 10x would be 1200 s
      return model;
    });
    await r.request("manual");
    advance(599_000);
    await r.request("timer"); // 599 s after the read: still backed off
    expect(n).toBe(1);
    advance(2_000);
    await r.request("timer"); // 601 s after the read: runs
    expect(n).toBe(2);
  });
});

describe("Refresher without a timer (the old status bar)", () => {
  it("a branch change reads at once, a focus only after 5 minutes, nothing without focus until the focus is back", async () => {
    let n = 0;
    const { r, advance } = make(async () => (n++, model));
    await r.request("start");
    await r.request("git");
    expect(n).toBe(2);
    advance(60_000);
    await r.request("focus");
    expect(n).toBe(2);
    advance(5 * 60_000);
    await r.request("focus");
    expect(n).toBe(3);
    r.focused = false;
    await r.request("git");
    expect(n).toBe(3);
    r.focused = true;
    await r.request("focus");
    expect(n).toBe(4);
  });

  it("a failed read is not tried again by itself for 5 minutes, but a branch change tries", async () => {
    let n = 0;
    const { r, advance } = make(async () => {
      n++;
      throw new CliError("failed", "offline");
    });
    await r.request("start");
    advance(60_000);
    await r.request("focus");
    expect(n).toBe(1);
    await r.request("git");
    expect(n).toBe(2);
    advance(6 * 60_000);
    await r.request("focus");
    expect(n).toBe(3);
  });
});

describe("a command dpek wrote in the repository (its journal) and a running pipeline", () => {
  it("a change reads once the interval after the last read is over, and not at all when a read started after it", async () => {
    let n = 0;
    const { r, advance } = make(async () => (n++, model));
    await r.request("start");
    advance(10_000);
    expect(r.change(1_010_000)).toBe(50_000);
    expect(n).toBe(1);
    advance(50_000);
    expect(r.change(1_010_000)).toBe(0);
    await new Promise((x) => setTimeout(x, 0));
    expect(n).toBe(2);
    expect(r.change(1_010_000)).toBe(0);
    expect(n).toBe(2);
  });

  it("a change waits longer after a slow read", async () => {
    const { r, advance } = make(async () => (advance(20_000), model));
    await r.request("manual");
    expect(r.change(1_020_000)).toBe(200_000);
  });

  it("a change during a read that started before it reads once more, after the interval that follows that read", async () => {
    let n = 0;
    let t = 1_000_000;
    const r = new Refresher(async () => (n++, await new Promise((x) => setTimeout(x, 20)), model), () => undefined, { minGapMs: () => 60_000, now: () => t });
    const first = r.request("manual");
    t += 5_000;
    const at = t;
    // asked again later, never a read right after this one
    expect(r.change(at)).toBe(60_000);
    await first;
    await new Promise((x) => setTimeout(x, 60));
    expect(n).toBe(1);
    t += 45_000;
    // the read ended at 5 s: 60 s after it
    expect(r.change(at)).toBe(15_000);
    t += 15_000;
    expect(r.change(at)).toBe(0);
    await new Promise((x) => setTimeout(x, 60));
    expect(n).toBe(2);
  });

  it("publishes after the read's time is kept: what the answer arms waits for this read's back-off", async () => {
    let t = 1_000_000;
    const waits: number[] = [];
    const r: Refresher = new Refresher(async () => ((t += 20_000), model), () => waits.push(r.waitMs("timer")), { minGapMs: () => 60_000, now: () => t });
    await r.request("manual");
    expect(waits).toEqual([200_000]);
  });

  it("tells the journal lines that change what the bar shows from its own reads", () => {
    const line = (command: string, branch = "feature/5-a") => `- 2026-12-01T09:00:00Z | ${branch} | ${command} | ok | done | next: dpek status`;
    for (const c of ["dpek pr create --draft", "dpek pipeline run", "dpek commit --push", "dpek comments reply --replies-file r.json", "dpek story finish --id 5", "dpek story branches link --id 5", "dpek fabric run --item Load"]) {
      expect(journalChangesBar([line(c)], "feature/5-a"), c).toBe(true);
    }
    for (const c of ["dpek fabric failures --json", "dpek fabric logs --workspace W --since 24h --top 8 --json", "dpek fabric items --json", "dpek story branches --json", "dpek story branches --id 5 --json", "dpek robot result --json", "dpek note add x", "dpek worktree branches --json"]) {
      expect(journalChangesBar([line(c)], "feature/5-a"), c).toBe(false);
    }
    // another worktree of the clone shares the journal: its branch is not this bar's
    expect(journalChangesBar([line("dpek pr create", "feature/6-b")], "feature/5-a")).toBe(false);
    expect(journalChangesBar([line("dpek pr create", "feature/6-b")], undefined)).toBe(true);
    expect(journalChangesBar(["", "- half a li"], "feature/5-a")).toBe(false);
  });

  it("without focus a change or a due re-read of a running pipeline reads when the focus is back, however young the last read", async () => {
    for (const reason of ["journal", "timer"] as const) {
      let n = 0;
      const { r, advance } = make(async () => (n++, model));
      await r.request("start");
      r.focused = false;
      advance(61_000);
      await r.request(reason);
      expect(n).toBe(1);
      r.focused = true;
      await r.request("focus");
      expect(n).toBe(2);
    }
  });
});

describe("another repository of the window is shown (reason folder)", () => {
  it("reads at once with focus, also right after a failed read of the repository shown before", async () => {
    let n = 0;
    let fail = true;
    const { r } = make(async () => {
      n++;
      if (fail) throw new CliError("failed", "no remote");
      return model;
    });
    await r.request("start");
    fail = false;
    await r.request("focus");
    expect(n).toBe(1);
    await r.request("folder");
    expect(n).toBe(2);
  });

  it("without focus it starts nothing; the focus coming back reads", async () => {
    let n = 0;
    const { r } = make(async () => (n++, model));
    await r.request("start");
    r.focused = false;
    await r.request("folder");
    expect(n).toBe(1);
    expect(r.dirty).toBe(true);
    r.focused = true;
    await r.request("focus");
    expect(n).toBe(2);
  });
});
