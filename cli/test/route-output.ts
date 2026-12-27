import { expect } from "vitest";
import type { Ctx } from "../src/lib/context.js";
import { main } from "../src/router.js";

export async function routeJson<T>(fixture: { ctx: Ctx; lines: string[]; errs: string[] }, argv: string[], code = 0): Promise<T> {
  const { ctx, lines, errs } = fixture;
  const from = lines.length;
  const beforeErrors = errs.length;
  const result = await main(argv, ctx);
  expect(result, errs.slice(beforeErrors).join("\n")).toBe(code);
  const output = lines.slice(from);
  expect(output).toHaveLength(1);
  return JSON.parse(output[0]) as T;
}
