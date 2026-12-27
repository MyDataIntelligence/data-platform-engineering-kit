import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { main } from "../src/router.js";
import { setup } from "./storiesWorld.js";

const { sendAnswer } = vi.hoisted(() => ({ sendAnswer: vi.fn() }));
vi.mock("../src/lib/opencodeApi.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/lib/opencodeApi.js")>(),
  answerSession: sendAnswer,
}));

const AC = "Microsoft.VSTS.Common.AcceptanceCriteria";

function world() {
  const t = setup();
  const execute = async (command: string[], code = 0) => {
    t.lines.length = 0;
    t.errs.length = 0;
    expect(await main([...command, "--json"], t.ctx), t.errs.join("\n")).toBe(code);
    return JSON.parse(t.lines.join("\n"));
  };
  return { ...t, execute };
}

describe("criteria and story actions through the CLI router", () => {
  it("reads criteria, compares a local proposal and writes only the selected change at its expected revision", async () => {
    const { items, written, execute } = world();
    const item = items[101];
    item.fields[AC] = "<ol><li>The export has a header.</li><li>The export contains today's orders.</li></ol>";
    expect(await execute(["criteria", "show", "--id", "101"])).toMatchObject({
      rev: 4, criteria: [{ n: 1, text: "The export has a header." }, { n: 2, text: "The export contains today's orders." }],
    });
    const path = await execute(["criteria", "proposal-file", "--id", "101"]);
    expect(path).toMatchObject({ id: 101, proposalFile: expect.stringMatching(/101-criteria\.md$/) });
    expect(existsSync(path.proposalFile)).toBe(false);
    writeFileSync(path.proposalFile, "1. The export has one header row.\n2. The export contains yesterday's orders.\n");
    expect(await execute(["criteria", "proposal", "--id", "101"])).toMatchObject({
      id: 101, rev: 4, rows: [
        { n: 1, proposed: "The export has one header row.", changed: true },
        { n: 2, proposed: "The export contains yesterday's orders.", changed: true },
      ],
    });
    expect(written).toEqual([]);
    const description = item.fields["System.Description"];
    item.rev = 5;
    expect(await execute(["criteria", "apply", "--id", "101", "--rev", "4", "--take", "1"])).toMatchObject({ status: "conflict", rev: 5 });
    expect(written).toEqual([]);
    expect(await execute(["criteria", "apply", "--id", "101", "--rev", "5", "--take", "1"])).toMatchObject({ status: "saved", criteria: 2 });
    expect(written[0].body).toMatchObject([{ op: "test", path: "/rev", value: 5 }, { path: `/fields/${AC}` }]);
    expect(item.fields["System.Description"]).toBe(description);
    expect(await execute(["criteria", "show", "--id", "101"])).toMatchObject({
      criteria: [{ text: "The export has one header row." }, { text: "The export contains today's orders." }],
    });
  });

  it("sets and removes only its own local story-set config, keeping safety denies", async () => {
    const { ctx, execute, calls } = world();
    const folder = ctx.cwd;
    const args = ["story", "yolo", "--folder", folder];
    const file = join(folder, "opencode.json");
    writeFileSync(file, '{"permission":{"edit":"ask"}}');
    expect(await execute([...args, "--on"], 1)).toMatchObject({ error: { message: expect.stringMatching(/leaves it alone/) } });
    expect(readFileSync(file, "utf8")).toBe('{"permission":{"edit":"ask"}}');
    const separateFolder = setup().ctx.cwd;
    const ownArgs = ["story", "yolo", "--folder", separateFolder];
    const state = await execute([...ownArgs, "--on"]);
    expect(state).toMatchObject({ yolo: true, file: join(separateFolder, "opencode.json") });
    expect(JSON.parse(readFileSync(state.file, "utf8")).permission.bash["dpek pr complete*"]).toBe("deny");
    expect(await execute([...ownArgs, "--off"])).toMatchObject({ yolo: false, file: state.file });
    expect(existsSync(state.file)).toBe(false);
    expect(calls).toEqual([]);
  });

  it("answers the session registered for this story and resumes only after a successful answer", async () => {
    const { execute, calls } = world();
    sendAnswer.mockReset();
    const progress = ["story", "progress", "--id", "101"];
    const answer = ["story", "answer", "--id", "101", "--choice", "2"];
    expect(await execute(answer, 1)).toMatchObject({ error: { message: expect.stringMatching(/no session/) } });
    expect(sendAnswer).not.toHaveBeenCalled();
    await execute([...progress, "--step", "1", "--label", "Picking format", "--session", "ses_fixture",
      "--waiting", "input", "--question", "Which export?", "--choices", "Daily|Weekly"]);
    sendAnswer.mockImplementationOnce(() => { throw new Error("Synthetic transport refusal"); });
    expect(await execute(answer, 1)).toMatchObject({ error: { message: "Synthetic transport refusal" } });
    expect(await execute(progress)).toMatchObject({ waiting: true });
    sendAnswer.mockReturnValueOnce({ ok: true, kind: "question", sessionID: "ses_fixture", answer: "Weekly" });
    expect(await execute(answer)).toEqual({ ok: true, kind: "question", sessionID: "ses_fixture", answer: "Weekly", id: 101 });
    expect(sendAnswer).toHaveBeenLastCalledWith("ses_fixture", "Weekly", { choice: 2, story: { kind: "form", question: "Which export?", choices: ["Daily", "Weekly"], beforeSend: expect.any(Function) } });
    expect((await execute(progress)).waiting).toBeFalsy();
    expect(await execute(answer, 1)).toMatchObject({ error: { message: expect.stringMatching(/no open question or plan/) } });
    expect(sendAnswer).toHaveBeenCalledTimes(2);
    expect(calls).toEqual([]);
  });

  it("rejects an explicitly stale request before transport and clears a matched request on resume", async () => {
    const { ctx, execute } = world();
    const { progress } = await import("../src/lib/e2e/run.js");
    const { writeState } = await import("../src/lib/e2e/state.js");
    const waiting = progress(ctx, { id: 101, session: "ses_fixture", waiting: "approval" });
    writeState(waiting.stateFile, { ...waiting, waitingRequestId: "per_new" });
    const answer = ["story", "answer", "--id", "101", "--choice", "2", "--request-id"];
    sendAnswer.mockReset();
    expect(await execute([...answer, "per_old"], 1)).toMatchObject({ error: { message: expect.stringMatching(/question changed/) } });
    expect(sendAnswer).not.toHaveBeenCalled();
    sendAnswer.mockImplementationOnce((sessionID, value, opts) => {
      expect(opts.story.requestId).toBe("per_new");
      opts.story.beforeSend();
      return { ok: true, kind: "permission", sessionID, answer: value };
    });
    expect(await execute([...answer, "per_new"])).toMatchObject({ kind: "permission", answer: "reject" });
    expect(progress(ctx, { id: 101 }).waitingRequestId).toBeUndefined();
  });

  it("allows explicit plan text and keeps a newer wait published during delivery", async () => {
    const { ctx, execute } = world();
    const { progress } = await import("../src/lib/e2e/run.js");
    const text = join(ctx.cwd, "answer.md");
    writeFileSync(text, "Continue with the stated plan.");
    const start = () => execute(["story", "progress", "--id", "101", "--session", "ses_fixture",
      "--waiting", "plan", "--plan-file", join(ctx.cwd, "plan.md")]);
    const answer = ["story", "answer", "--id", "101", "--text-file", text];
    await start();
    sendAnswer.mockReset();
    sendAnswer.mockImplementationOnce((_session, _value, opts) => {
      progress(ctx, { id: 101, session: "ses_new", waiting: "plan", planFile: "new-plan.md" });
      opts.story.beforeSend();
    });
    expect(await execute(answer, 1)).toMatchObject({ error: { message: expect.stringMatching(/changed before/) } });
    await start();
    sendAnswer.mockImplementationOnce((sessionID, value, opts) => {
      expect(opts.story.kind).toBe("chat");
      opts.story.beforeSend();
      progress(ctx, { id: 101, waiting: "input", question: { kind: "question", text: "Which day?" } });
      return { ok: true, kind: "chat", sessionID, answer: value };
    });
    expect(await execute(answer)).toMatchObject({ kind: "chat", answer: "Continue with the stated plan." });
    expect(progress(ctx, { id: 101 })).toMatchObject({ waiting: true, question: { text: "Which day?" } });
  });
});
