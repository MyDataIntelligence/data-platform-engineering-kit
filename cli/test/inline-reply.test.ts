import { describe, expect, it } from "vitest";
import { main, mergeDashValues } from "../src/router.js";
import { parseInlineReply } from "../src/lib/comments.js";
import { ctxFor, fakeFetch, makeRepo, sh, write, type Route } from "./helpers.js";

describe("parseInlineReply", () => {
  it("<threadId>:<status>:<text>, the text may contain colons; status may be empty", () => {
    expect(parseInlineReply("7:fixed:Aangepast: null-check toegevoegd.")).toEqual({ threadId: 7, text: "Aangepast: null-check toegevoegd.", status: "fixed" });
    expect(parseInlineReply("8::Alleen een antwoord")).toEqual({ threadId: 8, text: "Alleen een antwoord", status: undefined });
    expect(parseInlineReply("9:closed:")).toEqual({ threadId: 9, text: undefined, status: "closed" });
  });
  it("explains a wrong shape or status", () => {
    expect(() => parseInlineReply("fixed:x")).toThrow(/<threadId>:<status>:<text>/);
    expect(() => parseInlineReply("7:resolved:x")).toThrow(/status 'resolved' must be one of fixed\|wontFix\|closed\|active/);
    expect(() => parseInlineReply("7::")).toThrow(/needs text and\/or status/);
    expect(() => parseInlineReply("0:fixed:")).toThrow(/threadId/);
    expect(() => parseInlineReply("9007199254740993::check")).toThrow(/threadId/);
  });
});

describe("mergeDashValues", () => {
  it("joins a value that starts with '- ' (a markdown bullet) to its option; leaves real options alone", () => {
    expect(mergeDashValues(["--section", "Changes", "--append-text", "- a bullet", "--json"])).toEqual(["--section", "Changes", "--append-text=- a bullet", "--json"]);
    expect(mergeDashValues(["--pr", "5", "--json", "--no-notes"])).toEqual(["--pr", "5", "--json", "--no-notes"]);
    expect(mergeDashValues(["--text=- x"])).toEqual(["--text=- x"]);
  });

  it("text that starts with a dash and holds a space is never an option: after a long option its value, else text after --", () => {
    expect(mergeDashValues(["--type", "fix", "--subject", "-dash subject"])).toEqual(["--type", "fix", "--subject=-dash subject"]);
    expect(mergeDashValues(["add", "- a markdown bullet"])).toEqual(["add", "--", "- a markdown bullet"]);
    expect(mergeDashValues(["add", "-x starts with a dash", "and more"])).toEqual(["add", "--", "-x starts with a dash", "and more"]);
    // an option after it stays an option; the text goes after --
    expect(mergeDashValues(["add", "-x weird text", "--json"])).toEqual(["add", "--json", "--", "-x weird text"]);
    expect(mergeDashValues(["add", "--", "-x y", "--json"])).toEqual(["add", "--", "-x y", "--json"]);
    expect(mergeDashValues(["--subject=-a b", "-x"])).toEqual(["--subject=-a b", "-x"]);
    // an option and its value as one word ($o = "--target main" in PowerShell) stays an option: the parser refuses it, never drops it
    expect(mergeDashValues(["create", "--target main"])).toEqual(["create", "--target main"]);
    expect(mergeDashValues(["--pr", "--type", "fix", "--target staging"])).toEqual(["--pr", "--type", "fix", "--target staging"]);
  });

  it("note add, todo add and commit --subject take text that starts with a dash as it is; one word with a dash names the way out", async () => {
    const { dir } = makeRepo();
    sh(dir, ["switch", "-q", "-c", "feature/3-dash"]);
    const run = async (argv: string[]) => {
      const c = ctxFor(dir, fakeFetch([]).fn);
      c.ctx.env.OPENCODE_SESSION_ID = "ses_dash";
      return { code: await main(argv, c.ctx), out: c.lines.join("\n"), err: c.errs.join("\n") };
    };
    for (const text of ["- a markdown bullet", "-x starts with a dash"]) expect((await run(["note", "add", text])).code).toBe(0);
    const notes = (await run(["note", "list"])).out;
    expect(notes).toContain("1. - a markdown bullet");
    expect(notes).toContain("2. -x starts with a dash");
    expect((await run(["todo", "add", "- weird text"])).code).toBe(0);
    write(dir, "d.txt", "d\n");
    expect((await run(["commit", "--type", "fix", "--subject", "-dash subject"])).code).toBe(0);
    expect(sh(dir, ["log", "-1", "--format=%s"])).toContain("-dash subject");
    const one = await run(["note", "add", "-x"]);
    expect(one.code).not.toBe(0);
    expect(one.err).toContain("Unknown option '-x' (text that starts with a dash: put -- before it)");
    // pr create and commit --pr with "--target main" as one word stop before anything is made, and say how to write it
    const sha = sh(dir, ["rev-parse", "HEAD"]);
    write(dir, "e.txt", "e\n");
    for (const argv of [["pr", "create", "--target main"], ["commit", "--pr", "--type", "fix", "--target staging"]]) {
      const r = await run(argv);
      expect(r.code).not.toBe(0);
      const [opt, value] = argv[argv.length - 1].split(" ");
      expect(r.err).toContain(`Unknown option '${opt} ${value}' (an option and its value as one word: give them as two words, or as "${opt}=${value}"; text that starts with a dash: put -- before it)`);
    }
    expect(sh(dir, ["rev-parse", "HEAD"])).toBe(sha);
  });
});

describe("dpek comments reply --reply (live: opencode's agent may not write a file through bash)", () => {
  const PR = "/ferron-org/test-project/_apis/git/repositories/test-repo/pullrequests/42";
  const routes: Route[] = [
    { match: new RegExp(PR + "\\?"), respond: () => ({ body: { pullRequestId: 42, status: "active", sourceRefName: "refs/heads/f", targetRefName: "refs/heads/main" } }) },
    { match: new RegExp(PR + "/threads\\?"), respond: () => ({ body: { value: [7, 9].map((id) => ({ id, status: "active", comments: [{ id: 1, content: "Waarom?", commentType: "text" }] })) } }) },
    { method: "POST", match: new RegExp(PR + "/threads/\\d+/comments\\?"), respond: () => ({ body: { id: 3 } }) },
    { method: "PATCH", match: new RegExp(PR + "/threads/\\d+\\?"), respond: () => ({ body: {} }) },
  ];

  it("posts every --reply with its status in one call, no file", async () => {
    const { fn, calls } = fakeFetch(routes);
    const { ctx, lines } = ctxFor(makeRepo().dir, fn);
    expect(await main(["comments", "reply", "--pr", "42", "--reply", "7:fixed:Aangepast: ë, é", "--reply", "9:wontFix:Bewust zo."], ctx)).toBe(0);
    const posts = calls.filter((c) => c.method === "POST");
    expect(posts.map((p) => p.body.content)).toEqual(["Aangepast: ë, é", "Bewust zo."]);
    expect(calls.filter((c) => c.method === "PATCH").map((p) => p.body.status)).toEqual(["fixed", "wontFix"]);
    expect(lines).toEqual(["!42: 2 replies posted (7=fixed, 9=wontFix)"]);
  });

  it("needs a file or a --reply", async () => {
    const { ctx, errs } = ctxFor(makeRepo().dir, fakeFetch(routes).fn);
    expect(await main(["comments", "reply", "--pr", "42"], ctx)).toBe(1);
    expect(errs.join("\n")).toContain("--replies-file");
  });
});
