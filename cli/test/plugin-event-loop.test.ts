import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tmp } from "./helpers.js";

const plugins = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "plugins", "opencode2");
type Plugin = { default: { setup: (ctx: unknown) => Promise<void> } };

/** An event of a shape no handler expects: reading it throws. */
const odd = { get type(): string { throw new Error("an event of an unexpected shape"); }, get data(): unknown { throw new Error("an event of an unexpected shape"); } };

/** The stream of one server: the odd event, then two ordinary ones; `pulled` counts what the plugin took from it. */
function stream() {
  const seen = { pulled: 0 };
  const events = {
    async *[Symbol.asyncIterator]() {
      for (const e of [odd, odd, { type: "dpek.test.noop", data: {} }, { type: "dpek.test.noop", data: {} }]) {
        seen.pulled++;
        yield e;
      }
    },
  };
  return { seen, events };
}

const settle = () => new Promise((r) => setTimeout(r, 50));

describe("one event of an unexpected shape does not end a plugin's event loop", () => {
  // the plugins write their first error per event type to <config home>/plugin-errors.log: a folder of this test
  let was: string | undefined;
  let home = "";
  beforeEach(() => {
    was = process.env.DPEK_CONFIG_HOME;
    process.env.DPEK_CONFIG_HOME = home = tmp();
  });
  afterEach(() => {
    if (was === undefined) delete process.env.DPEK_CONFIG_HOME;
    else process.env.DPEK_CONFIG_HOME = was;
  });
  const noted = () => readFileSync(join(home, "plugin-errors.log"), "utf8").trim().split("\n").map((l) => l.split("\t").slice(1));

  for (const [name, handlers] of [["dpek-agent-status.js", ["dpek-agent-status"]], ["dpek-run-state.js", ["dpek-run-state", "dpek-run-state (tool watch)"]], ["dpek-session-size.js", ["dpek-session-size"]]] as const) {
    it(`${name}: the events after it are still handled, and the first error of that event type is noted once`, async () => {
      const m = (await import(pathToFileURL(join(plugins, name)).href)) as Plugin;
      const s = stream();
      await m.default.setup({ location: { directory: tmp() }, event: { subscribe: () => s.events }, session: {}, app: {} });
      await settle();
      expect(s.seen.pulled).toBe(4);
      expect(noted()).toEqual(handlers.map((h) => [h, "unknown", "an event of an unexpected shape"]));
    });
  }

  it("dpek-idle-chats.js: the events after it are still handled", async () => {
    const was = (globalThis as { __dpekIdleChats?: unknown }).__dpekIdleChats;
    const handled: unknown[] = [];
    // the watcher of the server, without its timers and the dpek it starts
    (globalThis as { __dpekIdleChats?: unknown }).__dpekIdleChats = { seen: () => {}, onEvent: (e: { type: string }) => void handled.push(e.type) };
    try {
      const m = (await import(pathToFileURL(join(plugins, "dpek-idle-chats.js")).href)) as Plugin;
      const s = stream();
      await m.default.setup({ location: { directory: tmp() }, event: { subscribe: () => s.events } });
      await settle();
      expect(handled).toEqual(["dpek.test.noop", "dpek.test.noop"]);
      expect(noted()).toEqual([["dpek-idle-chats", "unknown", "an event of an unexpected shape"]]);
    } finally {
      (globalThis as { __dpekIdleChats?: unknown }).__dpekIdleChats = was;
    }
  });
});
