import { expect, it } from "vitest";
import { cachedFetch, newAdoCacheProcess } from "../src/lib/adoCache.js";
import { repoClient } from "../src/lib/context.js";
import { ADO_PARALLEL } from "../src/lib/pool.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, type Route } from "./helpers.js";

const metadata = (id: number, variables: Record<string, unknown>, returnedId = id): Route => ({
  match: new RegExp(`/build/definitions/${id}\\?`), respond: () => ({ body: { id: returnedId, variables } }),
});
function fixture(o: { same?: boolean; match?: boolean } = {}, extras: Route[] = []) {
  const values = [o.same ? "dev" : "test", "dev"];
  const neutral = ["synthetic-local-value", o.same ? "synthetic-local-value" : "synthetic-other-value"];
  const nested = ["synthetic-child-left", o.same ? "synthetic-child-left" : "synthetic-child-right"];
  const build = (id: number, i: number): Route => ({
    match: new RegExp(`/build/builds/${id}\\?`), respond: () => ({ body: {
      id, status: "completed", definition: { id: i === 0 || o.match ? 3 : 4 }, parameters: JSON.stringify({ env: values[i], RefCode: neutral[i] }),
      templateParameters: { scoped: { ReGiOn: nested[i], label: "ordinary" } },
    } }),
  });
  const f = fakeFetch([
    build(12, 0), build(13, 1),
    { match: /build\/builds\/1[23]\/timeline\?/, respond: () => ({ body: { records: [] } }) },
    ...extras,
  ]);
  const { dir } = makeRepo();
  const c = ctxFor(dir, f.fn);
  c.ctx.env.HOME = c.ctx.env.USERPROFILE = c.ctx.env.DPEK_HOME;
  const args = ["pipeline", "compare", "--run", "12", "--with", "13"];
  const run = async (...flags: string[]) => {
    const code = await main([...args, ...flags], c.ctx);
    return { code, text: c.lines.join("\n"), error: c.errs.join("\n") };
  };
  return { f, c, run, privateValues: [...neutral, ...nested] };
}

it.each([false, true])("compare masks neutral secret keys at any depth from either definition (one definition %s)", async match => {
  const vars = match ? { rEfCoDe: { isSecret: true }, region: { isSecret: true } } : { rEfCoDe: { isSecret: true } };
  const w = fixture({ match }, [metadata(3, vars), metadata(4, { region: { isSecret: true } })]);
  const result = await w.run();
  expect(result.code, result.error).toBe(0);
  for (const value of w.privateValues) expect(result.text).not.toContain(value);
  expect(result.text).toContain("RefCode: *** -> ***");
  expect(result.text).toContain('"ReGiOn":"***"');
  expect(result.text).toContain('"label":"ordinary"');
  expect(result.text).toContain("env: test -> dev");
  expect(w.f.calls.filter(c => c.url.includes("/definitions/"))).toHaveLength(match ? 1 : 2);
});

it.each(["denied", "missing", "foreign"])("compare shows names only when the second definition's secret metadata is %s", async mode => {
  const unknown: Route = mode === "denied"
    ? { match: /definitions\/4\?/, respond: () => ({ status: 403, body: { message: "Synthetic refusal" } }) }
    : mode === "foreign" ? metadata(4, {}, 5) : { match: /definitions\/4\?/, respond: () => ({ body: { id: 4 } }) };
  const w = fixture({}, [metadata(3, {}), unknown]);
  const result = await w.run();
  expect(result.code, result.error).toBe(0);
  for (const value of w.privateValues) expect(result.text).not.toContain(value);
  expect(result.text).toContain("parameters that differ: env, RefCode, scoped");
  expect(result.text).toContain("values hidden");
  expect(result.text).not.toContain("test -> dev");
  expect(w.f.calls.filter(c => c.url.includes("/definitions/"))).toHaveLength(2);
});

it("ignores an earlier public definition and keeps the sensitive check out of the disk cache", async () => {
  let secret = false;
  const w = fixture({ match: true }, [{
    match: /definitions\/3\?/, respond: () => ({ body: { id: 3, variables: {
      RefCode: { isSecret: secret }, region: { isSecret: secret },
    } } }),
  }]);
  const { ctx } = w.c;
  ctx.fetch = cachedFetch(w.f.fn, ctx.env);
  const client = repoClient(ctx).client;
  const cached = await client.get("build/definitions/3");
  newAdoCacheProcess();
  secret = true;
  const result = await w.run();
  expect(result.code, result.error).toBe(0);
  expect(result.text).toContain("RefCode: *** -> ***");
  for (const value of w.privateValues) expect(result.text).not.toContain(value);
  newAdoCacheProcess();
  expect(await client.get("build/definitions/3")).toEqual(cached);
  expect(w.f.calls.filter(c => c.url.includes("/definitions/"))).toHaveLength(2);
});

it.each([false, true])("compare does not read definitions when values are unchanged or only names are emitted (json %s)", async json => {
  const w = fixture({ same: !json });
  const result = await w.run(...(json ? ["--json"] : []));
  expect(result.code, result.error).toBe(0);
  if (json) expect(JSON.parse(result.text).parameterChanges).toEqual(["env", "RefCode", "scoped"]);
  else expect(result.text).toContain("parameters that differ: none");
  expect(w.f.calls).toHaveLength(4);
  expect(w.f.calls.every(c => !c.url.includes("/definitions/"))).toBe(true);
});

it("compare pairs independent build and timeline reads within the configured maximum", async () => {
  const w = fixture({ same: true });
  const original = w.c.ctx.fetch!;
  const max = Math.min(ADO_PARALLEL, 2);
  const counts = { builds: { active: 0, peak: 0 }, timelines: { active: 0, peak: 0 } };
  let release: (() => void) | undefined;
  w.c.ctx.fetch = async (...args) => {
    const path = new URL(String(args[0])).pathname;
    const phase = counts[path.endsWith("/timeline") ? "timelines" : "builds"];
    phase.peak = Math.max(phase.peak, ++phase.active);
    try {
      if (max > 1) {
        if (release) {
          release();
          release = undefined;
        } else {
          await new Promise<void>(resolve => {
            release = resolve;
            // Keep the baseline test finite when it starts the reads serially.
            setImmediate(resolve);
          });
          release = undefined;
        }
      }
      return await original(...args);
    } finally { phase.active--; }
  };
  expect((await w.run("--json")).code).toBe(0);
  expect(counts).toEqual({ builds: { active: 0, peak: max }, timelines: { active: 0, peak: max } });
  expect(w.f.calls).toHaveLength(4);
});

it("waits for the other in-flight build before reporting an error and does not start timelines", async () => {
  const w = fixture();
  const original = w.c.ctx.fetch!;
  let otherFinished = false;
  w.c.ctx.fetch = async (...args) => {
    const path = new URL(String(args[0])).pathname;
    if (path.endsWith("/builds/12")) return Response.json({ message: "Synthetic refusal" }, { status: 403 });
    await new Promise<void>(resolve => setImmediate(resolve));
    const reply = await original(...args);
    otherFinished = true;
    return reply;
  };
  const result = await w.run("--json");
  expect(result).toMatchObject({ code: 1, text: "", error: expect.stringContaining("(403)") });
  expect(otherFinished).toBe(ADO_PARALLEL > 1);
  expect(w.f.calls.map(c => new URL(c.url).pathname.split("/").at(-1))).toEqual(ADO_PARALLEL > 1 ? ["13"] : []);
});
