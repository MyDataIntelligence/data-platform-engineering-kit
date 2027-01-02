import { createServer } from "node:net";
import { once } from "node:events";
import { writeSync } from "node:fs";

function hasParent(): boolean {
  try {
    process.kill(process.ppid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

function stopRun(): never {
  writeSync(2, "DPEK: test launcher exited; stopping this Vitest run.\n");
  process.exit(1);
}

// Windows releases the named pipe even on a hard kill. No stale lock file or PID to clean up.
export async function guardTestRun(pipe: string, checkParent = hasParent, stop = stopRun) {
  const server = createServer(socket => socket.destroy());
  try {
    await once(server.listen(pipe), "listening");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
    throw new Error("A DPEK CLI Vitest run is already active in this or another worktree. Wait for it to finish or stop it before retrying.");
  }
  server.unref();
  const timer = setInterval(() => {
    if (!checkParent()) stop();
  }, 15_000).unref();
  return () => {
    clearInterval(timer);
    server.close();
  };
}
