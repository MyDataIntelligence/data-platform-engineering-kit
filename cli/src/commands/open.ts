import { parse } from "../lib/args.js";
import type { Ctx } from "../lib/context.js";
import { addToVscode, openEvent, openInVscode, openManyInVscode } from "../lib/open.js";

/**
 * dpek open --event ID | --last | --url dpek://act?event=ID&do=ACTION&n=CODE [--print]: back to the session a watch event
 * belongs to; --url is the click on a toast (open.ts actOnLink: only with the event's code).
 * dpek open vscode [--folder <dir>]: this chat in a VS Code window on that folder (only when the user asks for it).
 * dpek open vscode --add <dir|project> [--add ...] [--reuse <worktree> | --new]: the folders (or projects by name; in a set: a worktree on its branch) into this chat's window (its Explorer; a set's workspace file keeps them). An idle worktree of the project that is open already is offered first (--reuse switches and attaches it; --new makes a new one).
 * dpek open vscode --folder <a> --folder <b>: one new window with both.
 */
export async function run(argv: string[], ctx: Ctx): Promise<void> {
  if (argv[0] === "vscode") {
    const o = parse(argv.slice(1), { folder: { type: "string", multiple: true }, add: { type: "string", multiple: true }, reuse: { type: "string" }, new: { type: "boolean" } }).values;
    const add = ([] as string[]).concat((o.add as string[] | string | undefined) ?? []);
    const folders = ([] as string[]).concat((o.folder as string[] | string | undefined) ?? []);
    if (add.length) return void ctx.out(addToVscode(ctx, add, undefined, undefined, { reuse: o.reuse as string | undefined, fresh: !!o.new }));
    if (folders.length > 1) return void ctx.out(openManyInVscode(ctx, folders));
    return void ctx.out(openInVscode(ctx, { folder: folders[0] }));
  }
  // the click on a toast: the handler runs `open --url "%1"`. A link that bends that line (a quote, then --last or --event, or a
  // second --url) must not reach the doors without a code: with --url there is exactly one --url and nothing else but --print.
  const urls = argv.filter((a) => a === "--url" || a.startsWith("--url="));
  if (urls.length) {
    const rest = argv.filter((a, i) => !(a === "--url" || a.startsWith("--url=") || (argv[i - 1] === "--url" && i > 0)));
    // a bent line goes to the click path whole: it is no exact act link, so it is refused there and written in the events log
    const bent = urls.length > 1 || rest.some((a) => a !== "--print");
    const i = argv.indexOf("--url");
    const url = bent ? argv.join(" ") : i >= 0 ? (argv[i + 1] ?? "") : urls[0].slice("--url=".length);
    return void ctx.out(await openEvent(ctx, { url, print: rest.includes("--print") }));
  }
  const v = parse(argv, { event: { type: "string" }, last: { type: "boolean" }, url: { type: "string" }, print: { type: "boolean" } }).values;
  ctx.out(await openEvent(ctx, { event: v.event, last: v.last, url: v.url, print: v.print }));
}
