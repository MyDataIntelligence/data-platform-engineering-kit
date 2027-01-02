import { expect, it } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, type Route } from "./helpers.js";

const get = (match: RegExp, body: unknown): Route => ({ match, respond: () => ({ body }) });
const hidden = ["synthetic-value-A", "synthetic-value-B", "synthetic-typed-value", "synthetic-nested-value", "synthetic-credentials"];
const runs = [12, 13].map((id, i) => get(new RegExp(`/build/builds/${id}\\?`), {
  id, status: "completed", definition: { id: 3, name: "test-ci" },
  parameters: JSON.stringify({ env: i === 0 ? "dev" : "test", apiToken: hidden[i], stable: "same" }),
  templateParameters: {
    fromDefinition: hidden[2],
    tags: JSON.stringify({ password: hidden[3], label: i === 0 ? "receipt" : "totals" }),
    nested: { password: hidden[3], schema: i === 0 ? "input" : "output", profiles: [{ connectionString: hidden[4], region: "west" }] },
    sameObject: i === 0 ? { color: "red", limit: 3 } : { limit: 3, color: "red" },
  },
}));
const definition = get(/build\/definitions\/3\?/, { id: 3, variables: {
  fromDefinition: { isSecret: true, value: hidden[2] }, displayName: { value: "Receipt report" },
} });
const timelines = get(/build\/builds\/1[23]\/timeline\?/, { records: [] });

async function run(routes: Route[], ...args: string[]) {
  const { dir } = makeRepo();
  const f = fakeFetch(routes);
  const c = ctxFor(dir, f.fn);
  c.ctx.env.HOME = c.ctx.env.USERPROFILE = c.ctx.env.DPEK_HOME;
  const code = await main(["pipeline", ...args], c.ctx);
  expect(f.calls.every(c => c.method === "GET")).toBe(true);
  return { code, text: c.lines.join("\n"), error: c.errs.join("\n"), calls: f.calls };
}

it.each([false, true])("vars hides queue values and nested credentials in output for agents (json %s)", async json => {
  const result = await run([...runs, definition], "vars", "--run", "12", ...(json ? ["--json"] : []));
  expect(result.code, result.error).toBe(0);
  for (const value of hidden) expect(result.text).not.toContain(value);
  expect(result.calls).toHaveLength(2);
  if (json) {
    expect(JSON.parse(result.text)).toMatchObject({
      queueTimeParameters: { env: "dev", apiToken: "***", fromDefinition: "***",
        tags: '{"password":"***","label":"receipt"}',
        nested: { password: "***", schema: "input", profiles: [{ connectionString: "***", region: "west" }] } },
      variables: expect.arrayContaining([expect.objectContaining({ name: "displayName", value: "Receipt report" })]),
    });
  } else {
    expect(result.text).toContain("queue-time env = dev");
    expect(result.text).toContain('"schema":"input"');
  }
});

it.each([false, true])("compare preserves ordinary changes and never shows old or new credentials (json %s)", async json => {
  const result = await run([...runs, timelines, definition], "compare", "--run", "12", "--with", "13", ...(json ? ["--json"] : []));
  expect(result.code, result.error).toBe(0);
  for (const value of hidden) expect(result.text).not.toContain(value);
  expect(result.calls).toHaveLength(json ? 4 : 5);
  if (json) expect(JSON.parse(result.text).parameterChanges).toEqual(["env", "apiToken", "tags", "nested"]);
  else {
    expect(result.text).toContain("env: dev -> test");
    expect(result.text).toContain("apiToken: *** -> ***");
    expect(result.text).toContain('"schema":"output"');
    expect(result.text).not.toContain("sameObject:");
  }
});

it.each([[["vars"]], [["compare", "--with", "13"]]])("%s keeps service status but redacts credential-looking text in errors", async (args) => {
  const token = "synthetic-service-secret";
  const result = await run([{
    match: /build\/builds\/12\?/,
    respond: () => ({ status: 403, body: { message: `Synthetic refusal: password=${token}` } }),
  }], ...args, "--run", "12", "--json");
  expect(result).toMatchObject({ code: 1, text: "", error: expect.stringContaining("(403)") });
  expect(result.error).not.toContain(token);
});
