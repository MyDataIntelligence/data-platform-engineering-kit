import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { defaultExec, type Exec } from "../src/lib/auth.js";
import type { Ctx } from "../src/lib/context.js";
import { buildRepo } from "./world.js";

export { ADO_URL, buildRepo, sh } from "./world.js";

// vitest only in a test run: a vite-node script imports these helpers as well, and vitest cannot be loaded there
const vitest = process.env.VITEST ? await import("vitest") : undefined;

const here = dirname(fileURLToPath(import.meta.url));

export interface Call {
  method: string;
  url: string;
  body?: any;
  headers: Record<string, string>;
}
export interface Route {
  method?: string;
  match: RegExp;
  respond: (call: Call) => { status?: number; body?: unknown; text?: string; bytes?: Uint8Array; headers?: Record<string, string> };
}

export function fakeFetch(routes: Route[]) {
  const calls: Call[] = [];
  const fn = (async (input: any, init: any = {}) => {
    const call: Call = {
      method: init.method ?? "GET",
      url: String(input),
      body: init.body
        ? (() => {
            try {
              return JSON.parse(init.body);
            } catch {
              return init.body; // form-encoded bodies (OAuth)
            }
          })()
        : undefined,
      headers: init.headers ?? {},
    };
    calls.push(call);
    const r = routes.find((x) => (x.method ?? "GET") === call.method && x.match.test(call.url));
    if (!r) {
      return new Response(JSON.stringify({ message: `no route ${call.method} ${call.url}` }), {
        status: 404,
        headers: { "content-type": "application/json" },
      });
    }
    const out = r.respond(call);
    if (out.bytes) return new Response(out.bytes as unknown as BodyInit, { status: out.status ?? 200, headers: { "content-type": "application/zip", ...(out.headers ?? {}) } });
    const headers = { "content-type": out.text !== undefined ? "text/plain" : "application/json", ...(out.headers ?? {}) };
    return new Response(out.text !== undefined ? out.text : JSON.stringify(out.body ?? {}), { status: out.status ?? 200, headers });
  }) as unknown as typeof fetch;
  return { fn, calls };
}

export const fixture = (name: string): any => JSON.parse(readFileSync(join(here, "fixtures", name), "utf8"));
export const fixtureText = (name: string): string => readFileSync(join(here, "fixtures", name), "utf8");

export const tmp = (prefix = "dpek-"): string => mkdtempSync(join(tmpdir(), prefix));

export function write(root: string, rel: string, content: string) {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content, "utf8");
}

declare module "vitest" {
  export interface ProvidedContext {
    dpekWorld: string;
  }
}

let world: string | undefined;
/** The folder makeRepo() copies: the world of this run (test/global-setup.ts), else one built for this test file. */
function worldBase(): string {
  if (world) return world;
  const given = vitest?.inject("dpekWorld");
  if (given && existsSync(given)) return (world = given);
  world = tmp("dpek-world-");
  buildRepo(world);
  return world;
}

/** A clone whose origin is an Azure DevOps URL that is rewritten to a local bare repository: a copy of one world, no git process. */
export function makeRepo(): { dir: string; bare: string } {
  const from = worldBase();
  const base = tmp();
  cpSync(from, base, { recursive: true });
  const bare = join(base, "remote.git");
  const dir = join(base, "work");
  // the copy's origin is its own bare repository, not the one of the world it was copied from
  const config = join(dir, ".git", "config");
  const slashes = (p: string) => p.replace(/\\/g, "/");
  writeFileSync(config, readFileSync(config, "utf8").split(slashes(join(from, "remote.git"))).join(slashes(bare)));
  return { dir, bare };
}

/**
 * The exec of a test world: az, the git credential manager and gh are never started, so no test uses the developer's own
 * sign-in (and none waits for az, seconds per call on Windows). A test of a sign-in passes its own ctx.exec.
 */
const noSignIn: Exec = (cmd, args, input) => {
  const signIn = cmd === "az" || (cmd === "git" && args[0] === "credential") || (cmd === "gh" && args[0] === "auth");
  if (signIn) throw new Error(`${cmd} ${args[0]} is not started in a test: pass your own ctx.exec`);
  return defaultExec(cmd, args, input);
};

export function ctxFor(dir: string, fetchFn: typeof fetch) {
  const lines: string[] = [];
  const errs: string[] = [];
  const home = mkdtempSync(join(tmpdir(), "dpek-home-"));
  const ctx: Ctx = {
    cwd: dir,
    // DPEK_OPENCODE_VERSION empty: opencode counts as not installed, the real one (210 MB, a log in the real profile) is never started
    env: { DPEK_ADO_PAT: "synthetic-pat", DPEK_HOME: home, DPEK_CONFIG_HOME: mkdtempSync(join(tmpdir(), "dpek-config-")), DPEK_OPENCODE_VERSION: "",
      // the old story template unless a test asks for the nu-straks build-up (on by default for users)
      DPEK_STORY_BUILD_UP: "team" },
    fetch: fetchFn,
    exec: noSignIn,
    // its own file: the default one in the temp folder is shared by every test world of a run
    tokenCache: join(home, "token.json"),
    out: (l) => lines.push(l),
    err: (l) => errs.push(l),
    sleep: async () => {}, // polling loops must not slow the tests
  };
  return { ctx, lines, errs };
}
