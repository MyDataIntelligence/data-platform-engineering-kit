import { WaitAgain } from "./errors.js";

/** What a write says when the reader of the pipe is gone (`dpek ... | head`). */
const READER_GONE = new Set(["EPIPE", "EOF", "ERR_STREAM_DESTROYED"]);

/**
 * Lines for stdout or stderr that stop quietly when the reader is gone: `dpek pr list --json | head -c 50` got what it
 * asked for, so the rest is dropped instead of ending in Node's "Unhandled 'error' event ... EPIPE" and exit 1. The command
 * itself runs on to its end and keeps its own exit code: a pr create is never cut off half-way because of a closed pipe.
 */
export function lineWriter(stream: NodeJS.WritableStream): { write: (line: string) => void; gone: () => boolean } {
  let gone = false;
  stream.on("error", (e: NodeJS.ErrnoException) => {
    if (!READER_GONE.has(e.code ?? "")) throw e;
    gone = true;
  });
  return {
    write: (line) => {
      if (!gone) stream.write(`${line}\n`);
    },
    gone: () => gone,
  };
}

/**
 * The sleep between two polls of a wait that only reads (dpek pipeline follow can wait for more than an hour): once a line
 * it wrote found no reader (only a write shows that, so at its next state change) it ends there as "still running" (exit 6).
 */
export const sleepWhileRead =
  (gone: () => boolean) =>
  async (ms: number): Promise<void> => {
    if (gone()) throw new WaitAgain("stopped waiting: the output is no longer read (a closed pipe, for example `| head`); what was waited for goes on: run the same command again without that pipe");
    await new Promise<void>((r) => setTimeout(r, ms));
  };
