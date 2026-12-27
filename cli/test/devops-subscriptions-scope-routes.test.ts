import { expect, it } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo } from "./helpers.js";

it.each([undefined, "  ", 17])("requires an authenticated identity for default subscriptions while preserving --all (%s)", async id => {
  const { dir } = makeRepo();
  const f = fakeFetch([
    { match: /connectionData\?/i, respond: () => ({ body: { authenticatedUser: { id } } }) },
    { match: /notification\/subscriptions\?/, respond: () => ({ body: { value: [{ id: "shared-subscription" }] } }) },
  ]);
  const { ctx, errs, lines } = ctxFor(dir, f.fn);
  ctx.env.HOME = ctx.env.USERPROFILE = ctx.env.DPEK_HOME;
  const argv = ["devops", "subscriptions", "--json"];
  expect(await main(argv, ctx)).toBe(1);
  expect(errs.join("\n")).toContain("could not identify the signed-in user");
  expect(lines).toEqual([]);
  expect(f.calls).toHaveLength(1);
  expect(await main([...argv, "--all"], ctx)).toBe(0);
  expect(lines).toEqual(['[{"id":"shared-subscription"}]']);
  expect(f.calls).toHaveLength(2);
  expect(new URL(f.calls[1].url).searchParams.has("targetId")).toBe(false);
});
