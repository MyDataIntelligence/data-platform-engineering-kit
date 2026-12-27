import { targetHere } from "./baseBranch.js";
import type { Ctx } from "./context.js";
import type { presentation } from "./personalOutput.js";
import { knownPrTarget } from "./prTarget.js";
import { currentBranch, repoRoot, workItemFromBranch } from "./git.js";
import { hasWorkToCommit, unpushedCount } from "./gitx.js";
import { operationAt, operationNextStep } from "./gitOperation.js";
import { type JournalEntry, readJournal } from "./journal.js";
import { readNotes } from "./notes.js";
import { findSet, reposWithBranch } from "./setInfo.js";
import { isProtected, loadTeam } from "./team.js";

const LABELS = {
  nl: { last: "Vorige keer", plan: "Plan gedaan/rest", done: "gedaan", rest: "rest", next: "Volgende stap", none: "nog niets vastgelegd", note: "Notitie", set: "Set" },
  en: { last: "Last time", plan: "Plan done/left", done: "done", rest: "left", next: "Next step", none: "nothing recorded yet", note: "Note", set: "Set" },
};

/** The flow of a story, in order: a milestone counts as done when the journal of this branch has the matching successful command. */
const MILESTONES: { key: string; nl: string; en: string; match: RegExp; command: string }[] = [
  { key: "start", nl: "story gestart", en: "story started", match: /^dpek (story start|worktree create)/, command: "dpek story start --id N" },
  { key: "tests", nl: "tests (changed)", en: "changed tests run", match: /^dpek test changed/, command: "dpek test changed --run" },
  { key: "commit", nl: "gecommit", en: "committed", match: /^dpek commit/, command: "dpek commit --type <type> --subject \"...\" --push" },
  { key: "pr", nl: "PR aangemaakt", en: "PR created", match: /^dpek pr create/, command: "dpek pr create" },
  { key: "green", nl: "pipeline groen", en: "pipeline green", match: /^dpek pipeline follow/, command: "dpek pipeline follow" },
  { key: "review", nl: "review verwerkt", en: "review processed", match: /^dpek comments reply/, command: "dpek comments get (skill review)" },
];

export function ago(at: string, nowMs: number, nl: boolean): string {
  const min = Math.max(0, Math.round((nowMs - Date.parse(at)) / 60000));
  if (min < 2) return nl ? "zojuist" : "just now";
  if (min < 90) return nl ? `${min} min geleden` : `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 36) return nl ? `${h} uur geleden` : `${h} h ago`;
  const d = Math.round(h / 24);
  return nl ? `${d} dagen geleden` : `${d} days ago`;
}

/** The journal lines of one branch; a story command that names the story counts too. */
export function journalOfBranch(all: JournalEntry[], branch: string, story: number | undefined): JournalEntry[] {
  const mentions = story === undefined ? undefined : new RegExp(`(--id|--story|AB#|story-?)\\s*${story}\\b`);
  // Older versions logged every client callback, including the previous resume output.
  return all.filter((e) => !/^dpek hook(?:\s|$)/.test(e.command) && (e.branch === branch || mentions?.test(e.command)));
}

/**
 * The last step could not push because origin's branch and this checkout went apart: its own next step (journal.ts nextHint)
 * brings them together, where pushing again alone is refused again.
 */
export const pushWayOut = (e: JournalEntry | undefined): string | undefined => (e?.status === "failed" && /^(dpek branch update\b|git (merge|rebase) origin\/)/.test(e.next) ? e.next : undefined);

/** The last step on this branch from the local journal (no git, no network), for dpek status. */
export function lastStep(root: string, branch: string, story: number | undefined): JournalEntry | undefined {
  const steps = journalOfBranch(readJournal(root), branch, story).filter((e) => !/^dpek note /.test(e.command));
  return steps[steps.length - 1];
}

export interface Resume {
  branch: string;
  story?: number;
  /** the branch this one goes to (its pull request's target when it has one) */
  target?: string;
  last?: JournalEntry;
  done: string[];
  rest: string[];
  next: string;
  dirty: boolean;
  unpushed: number;
  note?: string;
  text: string;
}

/** Local only, no network: after a compaction or in a new chat the agent needs this in one fast call. */
export function resume(ctx: Ctx, style?: ReturnType<typeof presentation>): Resume {
  const root = repoRoot(ctx.cwd);
  const team = loadTeam(root);
  const nl = (team.language ?? style?.language ?? "en") === "nl";
  const L = nl ? LABELS.nl : LABELS.en;
  const branch = currentBranch(root);
  const story = workItemFromBranch(branch);
  const nowMs = (ctx.now ?? Date.now)();
  const all = readJournal(root);
  // only this branch: lines of another branch in the same clone (another story, a review) are not "last time" here
  const scope = journalOfBranch(all, branch, story);
  const ok = scope.filter((e) => e.status === "ok");
  const done = MILESTONES.filter((m) => ok.some((e) => m.match.test(e.command) && (m.key !== "green" || /green/.test(e.result)))).map((m) => (nl ? m.nl : m.en));
  const doneKeys = MILESTONES.filter((m) => ok.some((e) => m.match.test(e.command) && (m.key !== "green" || /green/.test(e.result))));
  const rest = MILESTONES.filter((m) => !doneKeys.includes(m)).map((m) => (nl ? m.nl : m.en));
  const dirty = hasWorkToCommit(root);
  const unpushed = unpushedCount(root);
  // a note is shown on its own line; it is not the last step
  const steps = scope.filter((e) => !/^dpek note /.test(e.command));
  const last = steps[steps.length - 1] ?? scope[scope.length - 1];
  const notes = readNotes(root, branch);
  const note = notes[notes.length - 1]?.text.replace(/\s+/g, " ");

  // a merge that stopped on a conflict ends first: dpek commit would not take it
  const operation = operationAt(root);
  let next: string;
  const onProtected = isProtected(team, branch, root);
  if (operation) next = operationNextStep(operation, onProtected);
  else if (onProtected) next = nl ? `je staat op '${branch}': start of kies een story (dpek story start --id N)` : `you are on '${branch}': start or pick a story (dpek story start --id N)`;
  else if (dirty) next = nl ? "er zijn niet-gecommitte wijzigingen: dpek commit --type <type> --subject \"...\" --push" : "there are uncommitted changes: dpek commit --type <type> --subject \"...\" --push";
  // the last push was refused because origin's branch and this checkout went apart: pushing again alone is refused again
  else if (unpushed > 0 && pushWayOut(last)) next = pushWayOut(last)!;
  else if (unpushed > 0) next = nl ? `${unpushed} commit(s) niet gepusht: dpek commit --push` : `${unpushed} unpushed commit(s): dpek commit --push`;
  else if (last?.status === "failed") next = nl ? `de laatste stap mislukte (${last.command}): lees de fout, herstel, draai opnieuw` : `the last step failed (${last.command}): read the error, fix it, run it again`;
  else if (last && /^dpek (commit|pr update)/.test(last.command) && doneKeys.some((m) => m.key === "pr")) next = nl ? "dpek pipeline follow (de PR bestaat al)" : "dpek pipeline follow (the PR exists)";
  else if (last && doneKeys.length < MILESTONES.length && !/story finish/.test(last.command)) next = last.next;
  else next = last?.next ?? (nl ? "dpek status" : "dpek status");

  const lastText = last ? `${last.command} -> ${last.status === "ok" ? "" : nl ? "MISLUKT: " : "FAILED: "}${last.result} (${ago(last.at, nowMs, nl)})` : L.none;
  const set = ctx.allRepos ? undefined : findSet(root);
  // where this branch goes: its open pull request's target as last seen here, else team.yaml, the branch point, staging when
  // origin has it. Said with the branch, so a new chat never works to "main" by habit (local, no call)
  const pr = knownPrTarget(root, branch);
  let target: string | undefined;
  try {
    target = onProtected ? undefined : targetHere(ctx, root, { branch, team }).target;
  } catch {
    target = undefined; // no clear target is no reason to fail a resume
  }
  if (target === branch) target = undefined;
  const parts = [
    `${L.last}: ${lastText}`,
    `Plan ${L.done}: ${done.length ? done.join(", ") : "-"}; ${L.rest}: ${rest.length ? rest.join(", ") : "-"}`,
    `${L.next}: ${next}`,
  ];
  const lines = style?.format ? parts : [parts.join(" · ")];
  const ownNl = style?.language === "nl" && nl;
  const pending = dirty ? (ownNl ? ", lokale wijzigingen" : ", uncommitted") : "";
  const ahead = unpushed ? `, ${unpushed} ${ownNl ? "niet gepusht" : "unpushed"}` : "";
  lines.push(`${style?.format ? "Branch: " : ""}${branch}${story ? ` (story ${story})` : ""}${pending}${ahead}${target ? ` · target: ${target}${pr ? ` (PR !${pr.pr})` : ""}` : ""}`);
  if (note) lines.push(`${L.note}: ${note.slice(0, 200)}`);
  if (set) lines.push(`${L.set}: story-${set.story}: ${reposWithBranch(set)} (--all-repos)`);
  const text = style?.format ? style.summary(lines, nl ? "nl" : "en") : lines.join("\n");
  return { branch, story, ...(target ? { target } : {}), last, done, rest, next, dirty, unpushed, note, text };
}
