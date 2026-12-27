// dpek: tells a story run (Run End to End) what opencode itself is doing, so the bar never shows a run as busy when it is
// not. In the run state of the story in this folder (.dpek-run-<id>.json, written by `dpek story progress`):
// - a permission prompt or a question of the agent: waiting (approval or input); the answer clears it;
// - the agent ended its turn without saying so (the session went idle): waiting for input;
// - the session stopped on an error (for example a TLS or network error of the model): error with a short reason.
// The next work clears what it set. Only a run that is running is touched; no process is started, no network is used,
// nothing but that run file is read or written.
import { readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const RUN_FILE = /^\.dpek-run-(\d+|task-[a-z0-9-]+)\.json$/; // a story run or a free task (task-<slug>)

/** Changes every running run file of the folder; `change` returns false to leave a file as it is. */
function update(directory, change) {
  let names = [];
  try {
    names = readdirSync(directory).filter((f) => RUN_FILE.test(f));
  } catch {
    return;
  }
  for (const name of names) {
    const file = join(directory, name);
    try {
      const run = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, "")); // a file saved by an editor may carry a BOM
      if (!run || !run.running) continue;
      if (change(run) === false) continue;
      run.updatedAt = new Date().toISOString();
      run.rev = (Number(run.rev) || 0) + 1;
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(run, null, 2) + "\n", "utf8");
      renameSync(tmp, file);
    } catch {
      // a run file that cannot be read or written is left alone
    }
  }
}

// Request identity is meaningful only for the run's own session; an event envelope's id is not a request id.
const requestId = (value) => typeof value === "string" && /^[A-Za-z0-9_-]{1,160}$/.test(value) ? value : undefined;
const otherSession = (run, sessionID) => run.session && sessionID && run.session !== sessionID;

/** Waiting for the user (approval, input), unless the agent's own plan stop is there. */
const wait = (waitingFor, by, sessionID, id) => (run) => {
  if (run.planFile || otherSession(run, sessionID)) return false;
  const bound = run.session && run.session === sessionID ? id : undefined;
  if (run.waiting && run.waitingFor === waitingFor && run.waitingBy === by && (!bound || run.waitingRequestId === bound)) return false;
  if (run.waitingRequestId && !sessionID && by === "opencode") return false;
  run.waiting = true;
  run.waitingFor = waitingFor;
  run.waitingBy = by;
  if (bound) run.waitingRequestId = bound;
  else delete run.waitingRequestId;
  return true;
};

/** A reply to an older request leaves a newer wait in place; a busy event can resume its own session. */
const resume = (sessionID, waitingFor, id) => (run) => {
  if (otherSession(run, sessionID)) return false;
  if (run.waitingRequestId && (!sessionID || run.session !== sessionID || (waitingFor && id !== run.waitingRequestId))) return false;
  if (waitingFor && run.waiting && run.waitingFor !== waitingFor) return false;
  let changed = false;
  if (run.waiting && run.waitingBy && !run.planFile) {
    delete run.waiting;
    delete run.waitingFor;
    delete run.waitingBy;
    delete run.waitingRequestId;
    changed = true;
  }
  if (run.error) {
    delete run.error;
    changed = true;
  }
  return changed;
};

/** The short reason of an opencode session error: its message, else its name. */
function reasonOf(error) {
  const message = error && ((error.data && error.data.message) || error.message);
  const text = String(message || (error && error.name) || "the agent stopped on an error");
  return text.replace(/\s+/g, " ").trim().slice(0, 200);
}

export const DpekRunState = async ({ directory }) => ({
  event: async ({ event }) => {
    const type = event && event.type;
    const props = (event && event.properties) || {};
    const session = props.sessionID;
    const permissionId = requestId(props.requestID ?? props.permissionID ?? props.id);
    const questionId = requestId(props.requestID ?? props.questionID ?? props.id);
    if (type === "permission.asked") update(directory, wait("approval", "opencode", session, permissionId));
    else if (type === "question.asked") update(directory, wait("input", "opencode", session, questionId));
    else if (type === "permission.replied") update(directory, resume(session, "approval", permissionId));
    else if (type === "question.replied" || type === "question.rejected") update(directory, resume(session, "input", questionId));
    else if (type === "session.error")
      update(directory, (run) => {
        run.error = reasonOf(props.error);
        return true;
      });
    else if (type === "session.idle" || (type === "session.status" && props.status && props.status.type === "idle"))
      // the turn ended while the run still says busy: the agent waits for the user (an error keeps its reason)
      update(directory, (run) => (run.error || run.waiting ? false : wait("input", "idle", session)(run)));
    else if (type === "session.status" && props.status && props.status.type === "busy") update(directory, resume(session));
  },
});
