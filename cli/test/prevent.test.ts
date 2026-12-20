import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { run } from "../src/commands/prevent.js";
import { repoIdentity } from "../src/lib/learnStore.js";
import { prevention } from "../src/lib/prevent.js";
import { rememberStories } from "../src/lib/storyCache.js";
import { learn, recordErrors } from "../src/lib/workErrors.js";
import { ctxFor, makeRepo, sh, write } from "./helpers.js";

function fixture() {
  const { dir } = makeRepo();
  const state = ctxFor(dir, async () => { throw new Error("offline"); });
  state.ctx.env.DPEK_LEARN_HOME = join(state.ctx.env.DPEK_HOME!, "learn");
  return state;
}

describe("prevent", () => {
  it("uses explicit story evidence before editing, with proposals only", async () => {
    const {ctx, lines} = fixture();
    const [seen] = recordErrors(ctx.env, [{source:"dbt", message:"Duplicate business keys in dim_orders", branch:"feature/4711-orders"}], Date.now());
    learn(ctx.env, {id:seen.id, cause:"two updates at once", fix:"Deduplicate on version."}, Date.now());
    const before = sh(ctx.cwd, ["status", "--porcelain"]);
    await run(["--story","4711","--json"],ctx);
    expect(JSON.parse(lines[0])).toMatchObject({story:4711,suggestions:[{id:seen.id, source:"errors", reason:expect.stringContaining("story #4711"), prevention:expect.stringContaining("Deduplicate"), regression:expect.stringContaining("two updates")}]});
    expect(sh(ctx.cwd, ["status", "--porcelain"])).toBe(before);
  });
  it("matches an untracked file by stem, excludes unrelated, local setup and unknown fixes", () => {
    const {ctx} = fixture();
    write(ctx.cwd,"models/dim_orders.sql","select 1");
    const e = learn(ctx.env,{error:"Invalid key for dim_orders",cause:"keys repeat",fix:"Check uniqueness"},Date.now());
    learn(ctx.env,{error:"Missing file for dim_orders",area:"environment",cause:"local",fix:"Install locally"},Date.now());
    learn(ctx.env,{error:"Invalid key for dim_orders_old",cause:"old key",fix:"Replace it"},Date.now());
    recordErrors(ctx.env,[{source:"dbt",message:"Timeout from dim_orders"}],Date.now());
    const r = prevention(ctx);
    expect(r.paths).toContain("models/dim_orders.sql");
    expect(r.suggestions.map(s=>s.id)).toEqual([e.id]);
  });
  it("uses two cached title terms across stories", () => {
    const {ctx} = fixture();
    rememberStories(ctx.env,[{id:123,title:"Correct customer watermark"}]);
    learn(ctx.env,{error:"Invalid customer watermark",cause:"late events",fix:"Use overlap"},Date.now());
    expect(prevention(ctx,{story:123,paths:[]}).suggestions[0].reason).toContain("customer, watermark");
    expect(prevention(ctx,{story:123,title:"customer",paths:[]}).suggestions).toEqual([]);
  });
  it("uses Learn file facts and the recorded behavior without sharing other lessons", () => {
    const {ctx} = fixture();
    for (const key of [repoIdentity(ctx).key,"foreign"]) {
      write(ctx.env.DPEK_LEARN_HOME!, "lessons/"+key+".json", JSON.stringify({
        meta:{id:key,repoKey:key,source:{},title:"Changed parsing",savedAt:"2026-01-01"},
        facts:{files:[{path:"src/main.py"}]}, explanation:{risks:["Out of order input"],after:"Keep event order"}
      }));
    }
    const r = prevention(ctx,{paths:["src/main.py"]});
    expect(r.suggestions).toMatchObject([{source:"learn",reason:expect.stringContaining("same file"),prevention:expect.stringContaining("Out of order"),regression:expect.stringContaining("Keep event order")}]);
  });
  it("includes committed changes, then ignores that branch when another story is selected", () => {
    const { ctx } = fixture();
    sh(ctx.cwd, ["checkout", "-b", "feature/4711-orders"]);
    write(ctx.cwd, "models/dim_orders.sql", "select 1");
    sh(ctx.cwd, ["add", "."]);
    sh(ctx.cwd, ["commit", "-m", "Add orders"]);
    learn(ctx.env, {error:"Duplicate dim_orders keys", cause:"two updates", fix:"Deduplicate"}, Date.now());
    const here = prevention(ctx);
    expect(here.story).toBe(4711);
    expect(here.suggestions).toHaveLength(1);
    const elsewhere = prevention(ctx, {story: 99});
    expect(elsewhere.suggestions).toEqual([]);
    expect(elsewhere.warnings.join(" ")).toContain("another story");
  });
  it("handles absent history and rejects invalid IDs", async () => {
    const {ctx,lines} = fixture();
    await expect(run(["--story","0"],ctx)).rejects.toThrow("--story");
    await run([],ctx);
    expect(lines.join(" ")).toContain("No matching");
  });
});
