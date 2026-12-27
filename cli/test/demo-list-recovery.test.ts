import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { demoFile, demoFolder } from "../src/lib/demo.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, tmp, write } from "./helpers.js";
import { routeJson } from "./route-output.js";

function world() {
  const f = fakeFetch([]);
  const t = ctxFor(tmp(), f.fn);
  const seed = (slug: string, value: string) => write(t.ctx.env.DPEK_CONFIG_HOME!, join("demos", slug, "demo.json"), value);
  const valid = (slug: string, id: number) => seed(slug, JSON.stringify({
    slug, title: `Demo ${id}`, lang: "en", allowWords: [], numbers: [],
    stories: [{ id, title: "Verify orders", facts: { state: "Closed", done: true } }],
  }));
  return { ...t, calls: f.calls, seed, valid };
}

describe("demo list with unreadable local demos", () => {
  it("still prints valid rows in JSON and reports every broken demo separately from stdout", async () => {
    const t = world();
    t.valid("a-saved", 71);
    t.seed("b-interrupted", '{"partial":"unpublished demo text');
    t.seed("c-wrong-shape", '{"slug":"other-demo","title":"Wrong folder","stories":[{"id":2,"facts":{}}]}');
    t.valid("d-saved", 72);
    const row = (slug: string, id: number) => ({ id: slug, title: `Demo ${id}`, stories: [id], folder: demoFolder(t.ctx.env, slug) });
    expect(await routeJson(t, ["demo", "list", "--json"], 1)).toEqual([row("a-saved", 71), row("d-saved", 72)]);
    expect(t.errs.join("\n")).toMatch(/b-interrupted.*c-wrong-shape/s);
    expect(t.errs.join("\n")).not.toContain("unpublished demo text");
    expect(readFileSync(demoFile(t.ctx.env, "b-interrupted"), "utf8")).toContain("unpublished demo text");
    expect(t.calls).toEqual([]);

    // A user can repair the files and retry the same command against the same profile.
    t.valid("b-interrupted", 73);
    t.valid("c-wrong-shape", 74);
    expect(await routeJson(t, ["demo", "list", "--json"])).toEqual([
      row("a-saved", 71), row("b-interrupted", 73), row("c-wrong-shape", 74), row("d-saved", 72),
    ]);
  });

  it("distinguishes no readable demos from an empty profile in text", async () => {
    const t = world();
    expect(await main(["demo", "list"], t.ctx)).toBe(0);
    expect(t.lines.at(-1)).toContain("no demos on this PC yet");
    t.seed("broken", "{");
    expect(await main(["demo", "list"], t.ctx)).toBe(1);
    expect(t.lines.at(-1)).toContain("no readable demos on this PC");
    expect(t.errs.join("\n")).toContain("broken");
  });
});
