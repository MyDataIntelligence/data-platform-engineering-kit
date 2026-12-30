import { existsSync, readFileSync } from "node:fs";
import { beforeEach, expect, it, vi } from "vitest";

const ui=vi.hoisted(()=>({
  handlers:new Map<string,()=>Promise<void>>(),pick:vi.fn(),input:vi.fn(),confirm:vi.fn(),
  info:vi.fn(),error:vi.fn(),doc:vi.fn(),show:vi.fn(),panel:vi.fn()
}));
vi.mock("vscode",()=>({
  commands:{registerCommand:(name:string,handler:()=>Promise<void>)=>ui.handlers.set(name,handler)},
  StatusBarAlignment:{Left:1},ViewColumn:{Active:1},
  window:{createWebviewPanel:ui.panel,createStatusBarItem:()=>({show:vi.fn()}),showQuickPick:ui.pick,showInputBox:ui.input,
    showWarningMessage:ui.confirm,showInformationMessage:ui.info,showErrorMessage:ui.error,showTextDocument:ui.show},
  workspace:{openTextDocument:ui.doc}
}));
import { registerAttention } from "../src/attention";

const proposal={id:"ab12345678",title:"Example",state:"open",summary:"3 runs",stories:[42],
  advice:"Check target",evidence:["private run details"]};
const sendText=vi.fn(), run=vi.fn();
beforeEach(()=>{
  vi.resetAllMocks();
  run.mockResolvedValue(JSON.stringify({open:1,items:[proposal]}));
  ui.panel.mockImplementation(() => {
    const listen = vi.fn(), close = vi.fn();
    return { webview: { html: "", onDidReceiveMessage: listen }, onDidDispose: close, dispose: () => close.mock.calls[0][0]() };
  });
  registerAttention({subscriptions:[]} as never,{runnerNow:()=>run,cwdNow:()=>"demo",sendText});
});
const first=(items:unknown[])=>items[0];
it("only reads when opened and keeps evidence in the editor",async()=>{
  expect(run).not.toHaveBeenCalled();
  ui.pick.mockResolvedValueOnce("Verbetervoorstellen").mockImplementationOnce(first).mockResolvedValueOnce("Bekijk onderbouwing");
  await ui.handlers.get("dpek.recall")!();
  expect(run).toHaveBeenCalledWith(["insights","improve","--json"],"demo");
  expect(ui.doc).toHaveBeenCalledWith(expect.objectContaining({content:expect.stringContaining("private run details")}));
  expect(sendText).not.toHaveBeenCalled();
});
it("sends only reviewed text after confirmation, without marking the fix applied",async()=>{
  ui.pick.mockImplementationOnce(first).mockResolvedValueOnce("AI laten implementeren");
  ui.input.mockResolvedValueOnce("Reviewed summary");
  ui.confirm.mockResolvedValueOnce("Naar chat");
  await ui.handlers.get("dpek.improve")!();
  expect(sendText).toHaveBeenCalledTimes(1);
  expect(sendText.mock.calls[0][0]).toContain("Reviewed summary");
  expect(sendText.mock.calls[0][0]).not.toContain("private run details");
  expect(sendText.mock.calls[0][0]).not.toContain("Check target");
  expect(run).toHaveBeenCalledTimes(1);
});
it("cancelling the story preview sends nothing",async()=>{
  ui.pick.mockImplementationOnce(first).mockResolvedValueOnce("Azure DevOps-story voorbereiden");
  ui.input.mockResolvedValueOnce("Story summary");
  ui.confirm.mockResolvedValueOnce(undefined);
  await ui.handlers.get("dpek.improve")!();
  expect(ui.confirm).toHaveBeenCalled();
  expect(sendText).not.toHaveBeenCalled();
});
it("requires confirmation to start a measurement",async()=>{
  ui.pick.mockImplementationOnce(first).mockResolvedValueOnce("Ingevoerd · start effectmeting");
  ui.confirm.mockResolvedValueOnce("Bevestigen");
  await ui.handlers.get("dpek.improve")!();
  expect(run).toHaveBeenLastCalledWith(["insights","improve","--applied",proposal.id,"--json"],"demo");
  expect(sendText).not.toHaveBeenCalled();
});

const panel = () => ui.panel.mock.results.at(-1)!.value;
const html = (): string => panel().webview.html;
const view = (): string => /<script nonce="([a-f0-9]+)">/.exec(html())![1];
const click = (action: string, token = view()) => panel().webview.onDidReceiveMessage.mock.calls[0][0]({ action, view: token });
const failure = { title: "Nog geen oplossing · Missing column", source: "error · 5x · pipeline", count: 5, errorSource: "pipeline", errorId: "ab12345678", resolution: "open", notes: 0, detail: "Local failure details" };
const fixed = { ...failure, title: "Privéoplossing · Missing column", detail: "Local proof from a rerun", notes: 1, resolution: "private" };
const note = { title: "Private fix", source: "private", errorId: failure.errorId, detail: "The linked private note" };
const reply = (...entries: unknown[]) => JSON.stringify({ total: entries.length, entries });
const entry = (items: { entry?: unknown }[]) => items.find(i => i.entry);
it("links a solution to the selected error without exposing it in process arguments or sending it to chat", async () => {
  let temp = "";
  run.mockResolvedValueOnce(reply(failure)).mockImplementationOnce(async (args: string[]) => {
    temp = args[args.indexOf("--solution-file") + 1];
    expect(args).toEqual(["insights", "remember", "--error", failure.errorId, "--solution-file", temp, "--json"]);
    expect(JSON.parse(readFileSync(temp, "utf8"))).toEqual({ cause: "schema missing", fix: "refresh metadata", proof: "rerun 4 passed" });
    return reply({ source: "local", detail: "saved" });
  }).mockResolvedValueOnce(reply(fixed));
  ui.pick.mockResolvedValueOnce("Fouten").mockImplementationOnce(entry);
  ui.input.mockResolvedValueOnce("schema missing").mockResolvedValueOnce("refresh metadata").mockResolvedValueOnce("rerun 4 passed");
  await ui.handlers.get("dpek.recall")!();
  await click("save");
  expect(ui.error).not.toHaveBeenCalled();
  expect(temp).not.toBe("");
  expect(existsSync(temp)).toBe(false);
  expect(ui.pick.mock.calls[1][0][1].detail).toContain("5x · pipeline · Fout ab12345678");
  expect(html()).toContain(fixed.detail);
  expect(ui.doc).not.toHaveBeenCalled();
  expect(sendText).not.toHaveBeenCalled();
});
it("navigates in both directions and rejects another error with a near match", async () => {
  for (const [kind, from, to, action] of [
    ["Fouten", fixed, note, "Gekoppelde privénotities bekijken"],
    ["Oplossingen en privénotities", note, fixed, "Bijbehorende fout bekijken"],
  ] as const) {
    run.mockResolvedValueOnce(reply(from)).mockResolvedValueOnce(reply({ ...to, errorId: "7777777777", detail: "Unrelated" }, to));
    ui.pick.mockResolvedValueOnce(kind).mockImplementationOnce(entry);
    await ui.handlers.get("dpek.recall")!();
    expect(html()).toContain(action);
    await click("related");
    expect(html()).toContain(to.detail);
    expect(html()).not.toContain("Unrelated");
  }
  expect(ui.error).not.toHaveBeenCalled();
  expect(sendText).not.toHaveBeenCalled();
});
it("does not save a solution if the user cancels the retest question", async () => {
  run.mockResolvedValueOnce(reply(failure));
  ui.pick.mockResolvedValueOnce("Fouten").mockImplementationOnce(entry);
  ui.input.mockResolvedValueOnce("cause").mockResolvedValueOnce("change").mockResolvedValueOnce(undefined);
  await ui.handlers.get("dpek.recall")!();
  await click("save");
  expect(run).toHaveBeenCalledTimes(1);
  expect(sendText).not.toHaveBeenCalled();
});
it("cleans up the private file after a CLI failure and never reports a saved solution", async () => {
  let temp = "";
  run.mockResolvedValueOnce(reply(failure)).mockImplementationOnce(async (args: string[]) => {
    temp = args[args.indexOf("--solution-file") + 1];
    throw new Error("storage unavailable");
  });
  ui.pick.mockResolvedValueOnce("Fouten").mockImplementationOnce(entry);
  ui.input.mockResolvedValueOnce("cause").mockResolvedValueOnce("change").mockResolvedValueOnce("passed");
  await ui.handlers.get("dpek.recall")!();
  await click("save");
  expect(temp).not.toBe("");
  expect(existsSync(temp)).toBe(false);
  expect(ui.error).toHaveBeenCalledWith(expect.stringContaining("storage unavailable"));
  expect(ui.info).not.toHaveBeenCalled();
  expect(sendText).not.toHaveBeenCalled();
});
it("only shares the approved summary and supports an older CLI with no link fields", async () => {
  run.mockResolvedValueOnce(reply({ title: "Example", source: "error · new · 5x", detail: "secret log" }));
  ui.pick.mockResolvedValueOnce("Fouten").mockImplementationOnce(entry);
  ui.input.mockResolvedValueOnce("Reviewed summary");
  await ui.handlers.get("dpek.recall")!();
  await click("wiki");
  expect(html()).not.toContain("Privéoplossing vastleggen");
  expect(sendText).toHaveBeenCalledWith(expect.stringContaining("Reviewed summary"));
  expect(sendText.mock.calls[0][0]).not.toContain("secret log");
});
it("treats log text as inert, refuses stale actions and does not create an unsaved file", async () => {
  const log = '<button data-action="save">run</button><img src="https://invalid"><script>publish()</script>';
  run.mockResolvedValueOnce(reply({ ...failure, title: log, detail: log }));
  ui.pick.mockResolvedValueOnce("Fouten").mockImplementationOnce(entry);
  await ui.handlers.get("dpek.recall")!();
  expect(html()).toContain("&lt;button");
  expect(html()).not.toContain(log);
  expect(html()).not.toContain("<img");
  expect(html()).toContain("default-src 'none'");
  expect(ui.panel.mock.calls[0][3]).toMatchObject({ localResourceRoots: [], enableCommandUris: false });
  await click("save", "old-view");
  await click("related");
  panel().dispose();
  await click("save");
  expect(run).toHaveBeenCalledTimes(1);
  expect(ui.doc).not.toHaveBeenCalled();
  expect(ui.input).not.toHaveBeenCalled();
  expect(sendText).not.toHaveBeenCalled();
});
it("navigates from a linked note to the error and back in the same read-only tab", async () => {
  run.mockResolvedValueOnce(reply(note)).mockResolvedValueOnce(reply(fixed)).mockResolvedValueOnce(reply(note));
  ui.pick.mockResolvedValueOnce("Oplossingen en privénotities").mockImplementationOnce(entry);
  await ui.handlers.get("dpek.recall")!();
  const prior = view();
  await click("related");
  expect(html()).toContain(fixed.detail);
  await click("save", prior);
  expect(ui.input).not.toHaveBeenCalled();
  await click("related");
  expect(ui.panel).toHaveBeenCalledTimes(1);
  expect(html()).toContain(note.detail);
  expect(sendText).not.toHaveBeenCalled();
});
it("offers the one exact hit first after searching across pages and keeps the full ID below the title", async () => {
  run.mockResolvedValueOnce(reply(failure, fixed)).mockResolvedValueOnce(reply(fixed));
  ui.pick.mockResolvedValueOnce("Fouten").mockImplementationOnce(first).mockImplementationOnce(first);
  ui.input.mockResolvedValueOnce("rerun 4 passed");
  await ui.handlers.get("dpek.recall")!();
  expect(ui.pick.mock.calls[1][0][0].label).toContain("alle pagina’s");
  expect(ui.pick.mock.calls[1][0][0].detail).toContain("oplossing");
  expect(ui.pick.mock.calls[2][1].title).toContain("1 resultaat · pagina 1");
  expect(ui.pick.mock.calls[2][0][0].detail).toContain(fixed.errorId);
  expect(ui.pick.mock.calls[2][0][0].entry).toEqual(fixed);
  expect(html()).toContain(fixed.detail);
});
it("distinguishes notes about the same error by save time and change, without showing paths in the list", async () => {
  const firstNote = { ...note, detail: "Cause: invalid input\nFix: quote text\nVerified: passed\n\n2026-12-29T10-30-02 · /private/one.md" };
  const secondNote = { ...note, detail: "Fix: change type\n\n2026-12-30T14-15-01 · /private/two.md" };
  run.mockResolvedValueOnce(reply({ ...fixed, notes: 2 })).mockResolvedValueOnce(reply(secondNote, firstNote));
  ui.pick.mockResolvedValueOnce("Fouten").mockImplementationOnce(entry).mockImplementationOnce(first);
  await ui.handlers.get("dpek.recall")!();
  await click("related");
  const rows = ui.pick.mock.calls[2][0];
  expect(rows[0].detail).toContain("2026-12-30 14:15:01 UTC");
  expect(rows[0].detail).toContain("change type");
  expect(rows[1].detail).toContain("quote text");
  expect(rows[0].detail).not.toContain("/private/");
  expect(html()).toContain("Bestand op deze pc");
  expect(html()).toContain("change type");
  expect(sendText).not.toHaveBeenCalled();
});
