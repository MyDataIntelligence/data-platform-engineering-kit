import { existsSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CliError } from "../src/cli";
import { BAR_COMMANDS } from "../src/bar/types";

/**
 * The wiki writes of the bar against a stub CLI: the version the buttons read once says whether --confirmed goes with a
 * write; after an update or downgrade of dpek while the window is open the CLI's own answer decides.
 */
const h = vi.hoisted(() => ({
  version: "0.9.9" as string | undefined,
  calls: [] as string[][],
  answers: [] as ((args: string[]) => string)[],
}));

vi.mock("vscode", () => ({ workspace: { workspaceFolders: [{ uri: { fsPath: "C:/work/orders-api" } }] } }));
vi.mock("../src/bar/runner", () => ({
  cli: async (args: string[]) => {
    h.calls.push(args);
    const next = h.answers.shift();
    return next ? next(args) : '{"ok":true}';
  },
  cliVersion: async () => h.version,
  jsonOf: (out: string) => JSON.parse(out.slice(out.indexOf("{"))),
}));

const { registerWikiCommands } = await import("../src/bar/wikiUi");

const W = { project: "test-project", wiki: "orders.wiki", path: "/Runbooks/Backfill" };
// what dpek 1.0.0 answers on a write without --confirmed (exit 3; the last lines of stderr and stdout)
const ASKS = () => {
  throw new CliError("failed", `After their yes: dpek wiki browse delete --project test-project --wiki orders.wiki --path /Runbooks/Backfill --confirmed Another page: ask for its link {"error":{"kind":"failed","message":"nothing was written: page /Runbooks/Backfill would be deleted"}}`, 3);
};
// what a dpek before 1.0.0 answers on the flag
const UNKNOWN = () => {
  throw new CliError("failed", "dpek: Unknown option '--confirmed'", 1);
};

describe("wiki writes and --confirmed after the CLI changed while the window is open", () => {
  let cmds: Map<string, (...a: any[]) => any>;
  beforeEach(() => {
    Object.assign(h, { version: "0.9.9", calls: [], answers: [] });
    cmds = new Map();
    registerWikiCommands((id, f) => cmds.set(id, f), () => undefined);
  });
  const flags = () => h.calls.map((a) => a.includes("--confirmed"));

  it("updated to 1.0.0: the first try asks for the yes and writes nothing, so the write goes once more with --confirmed; later writes carry it at once", async () => {
    h.answers.push(ASKS);
    expect(await cmds.get(BAR_COMMANDS.wikiDelete)!(W)).toEqual({ ok: true });
    expect(flags()).toEqual([false, true]);
    await cmds.get(BAR_COMMANDS.wikiDelete)!(W);
    expect(flags()).toEqual([false, true, true]);
  });

  it("downgraded below 1.0.0: the flag it does not know goes away", async () => {
    h.version = "1.0.0";
    h.answers.push(UNKNOWN);
    expect(await cmds.get(BAR_COMMANDS.wikiDelete)!(W)).toEqual({ ok: true });
    expect(flags()).toEqual([true, false]);
  });

  it("a publish sent again removes the private files of both tries", async () => {
    h.answers.push((args) => {
      const file = args[args.indexOf("--content-file") + 1];
      expect(existsSync(file)).toBe(true);
      return ASKS();
    });
    let second = "";
    h.answers.push((args) => ((second = args[args.indexOf("--content-file") + 1]), '{"page":{"path":"/Runbooks/Backfill"}}'));
    expect(await cmds.get(BAR_COMMANDS.wikiPublish)!({ ...W, content: "# Backfill\nnew", etag: "1".repeat(40) })).toEqual({ page: { path: "/Runbooks/Backfill" } });
    expect(flags()).toEqual([false, true]);
    const first = h.calls[0][h.calls[0].indexOf("--content-file") + 1];
    expect([existsSync(first), existsSync(second)]).toEqual([false, false]);
  });

  it("any other failure, or exit 3 for something else, is answered as it is: no second try", async () => {
    h.version = "1.0.0";
    h.answers.push(() => {
      throw new CliError("failed", "TF401019: The Git repository with name or identifier orders.wiki does not exist or you do not have permissions", 1);
    });
    expect(await cmds.get(BAR_COMMANDS.wikiDelete)!(W)).toMatchObject({ error: { kind: "failed" } });
    h.version = "0.9.9";
    h.answers.push(() => {
      throw new CliError("failed", "team.yaml has no wiki.project: dpek team set wiki.project <name>", 3);
    });
    expect(await cmds.get(BAR_COMMANDS.wikiDelete)!(W)).toMatchObject({ error: { kind: "failed" } });
    expect(h.calls).toHaveLength(2);
  });
});
