// Same lock as cli/src/lib/fileLock.ts. The run state and preferences each have concurrent CLI and plugin writers.
import { closeSync, linkSync, openSync, readFileSync, renameSync, rmSync, statSync, writeSync } from "node:fs";

export const LOCK_STALE_MS = 10_000;
const LOCK_WAIT_MS = 1_000;

function pause(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      // no Atomics.wait here: wait the few milliseconds
    }
  }
}

function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return !!e && e.code === "EPERM";
  }
}

/** The content of a lock whose writer cannot finish any more (process gone, or older than LOCK_STALE_MS), else undefined. */
function staleLock(lock) {
  let text;
  let age;
  try {
    text = readFileSync(lock, "utf8");
    age = Date.now() - statSync(lock).mtimeMs;
  } catch {
    return undefined;
  }
  const [pid, at] = text.trim().split(/\s+/).map(Number);
  const old = age > LOCK_STALE_MS || (Number.isFinite(at) && Date.now() - at > LOCK_STALE_MS);
  if (!text.trim()) return old ? text : undefined;
  return old || !alive(pid) ? text : undefined;
}

function breakStale(lock, seen) {
  const aside = `${lock}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.stale`;
  try {
    renameSync(lock, aside);
  } catch {
    return;
  }
  try {
    if (readFileSync(aside, "utf8") !== seen) {
      try {
        linkSync(aside, lock);
      } catch {
        // a newer writer holds it now
      }
    }
  } finally {
    rmSync(aside, { force: true });
  }
}

/** Windows: a rename onto a file another process reads at that moment fails for a moment (EPERM): try again up to 1 s. */
export function renameInPlace(tmp, file) {
  const deadline = Date.now() + 1_000;
  for (;;) {
    try {
      renameSync(tmp, file);
      return;
    } catch (e) {
      if (e && (e.code === "EPERM" || e.code === "EACCES" || e.code === "EBUSY") && Date.now() < deadline) {
        pause(3 + Math.floor(Math.random() * 10));
        continue;
      }
      rmSync(tmp, { force: true });
      throw e;
    }
  }
}

/** `fn` while holding `<file>.lock`; false when another writer kept it longer than LOCK_WAIT_MS (nothing is written then). */
export function withRunLock(file, fn) {
  const lock = `${file}.lock`;
  const mine = `${process.pid} ${Date.now()} ${Math.random().toString(36).slice(2, 10)}`;
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      const fd = openSync(lock, "wx");
      try {
        writeSync(fd, mine);
      } finally {
        closeSync(fd);
      }
      break;
    } catch (e) {
      // Windows: a lock file that is being removed answers EPERM for a moment; that is busy, like EEXIST
      if (e && (e.code === "EPERM" || e.code === "EACCES")) {
        if (Date.now() > deadline) return false;
        pause(2);
        continue;
      }
      if (!e || e.code !== "EEXIST") return false;
      const seen = staleLock(lock);
      if (seen !== undefined) {
        breakStale(lock, seen);
        continue;
      }
      if (Date.now() > deadline) return false;
      pause(5 + Math.floor(Math.random() * 15));
    }
  }
  try {
    fn();
    return true;
  } finally {
    try {
      if (readFileSync(lock, "utf8") === mine) rmSync(lock, { force: true });
    } catch {
      // gone already
    }
  }
}
