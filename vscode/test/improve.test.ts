import { beforeEach, expect, it, vi } from "vitest";

const ui=vi.hoisted(()=>({
  handlers:new Map<string,()=>Promise<void>>(),pick:vi.fn(),input:vi.fn(),confirm:vi.fn(),
  info:vi.fn(),error:vi.fn(),doc:vi.fn(),show:vi.fn()
}));
vi.mock("vscode",()=>({
  commands:{registerCommand:(name:string,handler:()=>Promise<void>)=>ui.handlers.set(name,handler)},
  StatusBarAlignment:{Left:1},
  window:{createStatusBarItem:()=>({show:vi.fn()}),showQuickPick:ui.pick,showInputBox:ui.input,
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
