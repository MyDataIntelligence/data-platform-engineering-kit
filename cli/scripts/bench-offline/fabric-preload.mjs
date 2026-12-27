// Reuse the network and child-process guards. Replace only the Azure fixture's fetch.
import "./preload.mjs";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { fabricResponse } from "./fabric-fixture.mjs";

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  const method = (init.method ?? input?.method ?? "GET").toUpperCase();
  await delay(Number(process.env.DPEK_BENCH_DELAY || 0));
  const filename = process.env.DPEK_BENCH_STATE;
  const state = JSON.parse(readFileSync(filename, "utf8"));
  const body = init.body ? JSON.parse(String(init.body)) : undefined;
  const result = fabricResponse(state, method, url, body);
  writeFileSync(filename, JSON.stringify(state));
  appendFileSync(process.env.DPEK_BENCH_TRACE, JSON.stringify({
    kind: "request", method, route: result.route, status: result.status, readOnly: result.readOnly === true,
  }) + "\n");
  return new Response(JSON.stringify(result.data), {
    status: result.status, headers: { "content-type": "application/json", ...(result.location ? { location: result.location } : {}) },
  });
};
