import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { tryGit } from "./gitx.js";

/**
 * What `dpek commit` does not take along by itself, although one commit takes every changed and new file: a NEW file named
 * like a local secret (.env, a private key, a credentials file) and the text files the skills have the agent write for an
 * dpek command (add.md, pr.md, replies.yaml, report.md). A file the team tracks commits as ever, and so does a secret the
 * user added on purpose (`git add -f`). With --no-add the caller staged the files by name: text files commit, a secret stops.
 */

/** The `--skip-hooks` id that commits such files all the same (only when the user says so). */
export const SKIP_LEFT_OUT = "left-out";

/** The names the skills, prompts and slash commands give to text for a dpek command (test/commit-left-out.test.ts reads them there). */
const PROSE_NAMES = new Set(["add.md", "bug.md", "c.md", "change.md", "d.md", "f.md", "page.md", "pr.md", "pr-body.md", "q.md", "refined.md", "replies.yaml", "report.md", "s.md", "story.md"]);

/**
 * Text written for a dpek command: one of the skills' names, at the top of the repository or in the folder the command
 * runs in (`here`, relative to the top). The same name deeper in the tree is work.
 * @example isProseForCli("add.md") // true
 * @example isProseForCli("docs/report.md") // false
 */
export function isProseForCli(path: string, here = ""): boolean {
  const at = path.lastIndexOf("/");
  const folder = at < 0 ? "" : path.slice(0, at);
  if (folder && folder !== here) return false;
  const name = path.slice(at + 1).toLowerCase();
  return PROSE_NAMES.has(name) || /^story-\d+\.md$/.test(name);
}

/**
 * A file named like a local secret: an env file (not an example of one), a private key or key store, a credentials file.
 * @example looksLikeSecretFile("app/.env.local") // true
 * @example looksLikeSecretFile(".env.example") // false
 */
export function looksLikeSecretFile(path: string, root?: string): boolean {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  // Terraform: state, plan files and the files it loads on its own (terraform.tfvars, *.auto.tfvars) hold secrets in plain text
  if (isTerraformArtifact(path, root) || isAutoTfvars(path)) return true;
  if (/^\.env(\..+)?$/.test(name) || /\.env$/.test(name)) return !/example|sample|template|dist|default/.test(name);
  return /\.(pem|key|pfx|p12|ppk|jks|keystore|kdbx)$/.test(name) || /^id_(rsa|dsa|ecdsa|ed25519)$/.test(name) || /^(\.netrc|_netrc|\.pypirc|\.git-credentials)$/.test(name) || /^\.?credentials(\.(json|ya?ml|toml|ini|txt|xml))?$/.test(name);
}

/**
 * Terraform's own files that never belong in git: state (and its backups), a saved plan, the provider folder .terraform/ and
 * crash.log. A commit with one of them stops, also a tracked one and also with --skip-hooks left-out: state and plan files
 * hold secrets in plain text. A saved plan has no fixed name (`-out=tfplan`, `plan.out`, `dev.plan`): `tfplan` and `*.tfplan`
 * always count; with the clone's `root`, a plan-like name next to *.tf files counts too, and so does any file that is a zip
 * holding Terraform's tfplan or tfstate entries, whatever its name.
 * @example isTerraformArtifact("infra/terraform.tfstate.backup") // true
 * @example isTerraformArtifact("infra/tfplan") // true
 * @example isTerraformArtifact("infra/.terraform.lock.hcl") // false (the lock file belongs in git)
 */
export function isTerraformArtifact(path: string, root?: string): boolean {
  const p = path.replace(/\\/g, "/");
  const name = p.slice(p.lastIndexOf("/") + 1).toLowerCase();
  if (/\.tfstate(\..*)?$/.test(name) || /\.tfplan$/.test(name) || /^tfplan(\.(out|bin|zip))?$/.test(name) || /(^|\/)\.terraform\//.test(p) || name === "crash.log") return true;
  if (!root) return false;
  const file = resolve(root, p);
  if (PLAN_NAME.test(name) && !TEXT_EXT.test(name) && besideTf(dirname(file))) return true;
  return !TEXT_EXT.test(name) && isTerraformZip(file);
}

/** A name a saved plan gets: plan, plan.out, dev.plan, tfplan-dev, main.plan.bin (a text file such as plan.md is never one). */
const PLAN_NAME = /(^|[._-])(tf)?plan($|[._-])/;
const TEXT_EXT = /\.(md|txt|ya?ml|json|tf|tfvars|hcl|py|ps1|sh|ts|js|sql|csv|html?|rst|adoc|ipynb|toml|ini|cfg|xml)$/;

/** A folder with *.tf files: a plan-like file there is a saved plan. */
function besideTf(dir: string): boolean {
  try {
    return readdirSync(dir).some((f) => /\.tf(\.json)?$/i.test(f));
  } catch {
    return false;
  }
}

/** A zip (a saved Terraform plan is one) whose first bytes name a tfplan or tfstate entry. Only the first 64 KB are read. */
function isTerraformZip(file: string): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(file, "r");
    const buf = Buffer.alloc(65536);
    const n = readSync(fd, buf, 0, buf.length, 0);
    if (n < 4 || buf.readUInt32LE(0) !== 0x04034b50) return false;
    const head = buf.subarray(0, n).toString("latin1");
    return /(^|[\x00/])tf(plan|state)/.test(head);
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * The variable files Terraform loads without being asked: terraform.tfvars and *.auto.tfvars (also .json). A NEW one is left
 * out like a secret; one the team tracks commits as ever (a team keeps non-secret values there on purpose).
 * @example isAutoTfvars("infra/prod.auto.tfvars") // true
 * @example isAutoTfvars("envs/dev.tfvars") // false
 */
export function isAutoTfvars(path: string): boolean {
  const name = path.slice(path.replace(/\\/g, "/").lastIndexOf("/") + 1).toLowerCase();
  return /^terraform\.tfvars(\.json)?$/.test(name) || /\.auto\.tfvars(\.json)?$/.test(name);
}

/** The staged files of a commit that are Terraform state, plan files, .terraform/ or crash.log (a deletion is fine: it takes one out of git). */
export const stagedTerraformArtifacts = (files: { path: string; status: string }[], root?: string): string[] => files.filter((f) => f.status !== "D" && isTerraformArtifact(f.path, root)).map((f) => f.path);

/** The refusal of a commit that holds Terraform state, a plan file, .terraform/ or crash.log: no override, the user unstages them. */
export function terraformArtifactRefusal(files: string[]): string {
  const quoted = files.map((f) => (/\s/.test(f) ? `"${f}"` : f)).join(" ");
  return `not committed: ${files.join(", ")} ${files.length === 1 ? "is" : "are"} Terraform state, a plan file, .terraform/ or crash.log: these hold secrets in plain text and never go into git (no skip for this). Take ${files.length === 1 ? "it" : "them"} out: git rm --cached -- ${quoted} (the file stays on disk), add *.tfstate*, *.tfplan, tfplan, .terraform/ and crash.log to .gitignore, then run the same command again`;
}

export interface LeftOut {
  secrets: string[];
  prose: string[];
  /** git ignores the secrets in this clone from now on (`info/exclude` could be written); text files are only unstaged */
  ignored: boolean;
}

const HEADER = "# dpek commit: new files named like a local secret, left out of a commit; git add -f commits one";

/** The exact path as a line of an ignore file. */
const ignoreLine = (path: string): string => `/${path.replace(/[\\*?[\]]/g, "\\$&").replace(/ $/, "\\ ")}`;

/** Has git ignore these paths in this clone and its worktrees (`info/exclude`, shared). False when the file cannot be written. */
function ignoreHere(root: string, files: string[]): boolean {
  try {
    const rel = tryGit(root, ["rev-parse", "--git-path", "info/exclude"]).out.trim();
    if (!rel) return false;
    const file = resolve(root, rel);
    const text = existsSync(file) ? readFileSync(file, "utf8") : "";
    const have = new Set(text.split(/\r?\n/).map((l) => l.trim()));
    const missing = [HEADER, ...files.map(ignoreLine)].filter((l) => !have.has(l));
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, `${text && !text.endsWith("\n") ? "\n" : ""}${missing.join("\n")}\n`, "utf8");
    return true;
  } catch {
    return false;
  }
}

/** Of these new scratch or private files, which ones would git ignore unless the user force-added them? */
export function forcedAdds(root: string, named: string[]): Set<string> {
  if (!named.length) return new Set();
  return new Set(tryGit(root, ["-c", "core.quotepath=false", "check-ignore", "--no-index", "--", ...named]).out.split("\n").filter(Boolean));
}

/** The new files named like no work (text files only when `prose`), without those git ignores: staged on purpose (`git add -f`). */
function namedLikeNoWork(root: string, added: string[], here: string, prose: boolean): string[] {
  const named = added.filter((f) => looksLikeSecretFile(f, root) || (prose && isProseForCli(f, here)));
  if (!named.length) return [];
  const forced = forcedAdds(root, named);
  return named.filter((f) => !forced.has(f));
}

/**
 * Takes the new files that are no work out of the staged set again (the files themselves are not touched). A secret is also
 * ignored by git here from now on, so a plain `git add` or an editor's "stage all" leaves it alone too; a text file stays
 * visible in `git status` (in this clone's other worktrees it may be work) and the next commit names it again. No git process
 * unless a new file has such a name.
 */
export function leaveOut(root: string, added: string[], here = ""): LeftOut | undefined {
  const out = namedLikeNoWork(root, added, here, true);
  if (!out.length) return undefined;
  const r = tryGit(root, ["rm", "--cached", "-f", "-q", "--", ...out]);
  if (!r.ok) return undefined;
  const secrets = out.filter((f) => looksLikeSecretFile(f, root));
  return { secrets, prose: out.filter((f) => !looksLikeSecretFile(f, root)), ignored: secrets.length > 0 && ignoreHere(root, secrets) };
}

/** --no-add: the new files the caller staged by name that are named like a local secret (and not added with `git add -f`). */
export const stagedSecrets = (root: string, added: string[]): string[] => namedLikeNoWork(root, added, "", false);

/**
 * Is there work for a commit besides the new files dpek commit leaves out? For `dpek commit --push` without a message: it
 * asks for one before anything is staged. One `git status`; a status that fails counts as work.
 */
export function workBesidesLeftOut(root: string, here: string, excludes: string[]): boolean {
  const r = tryGit(root, ["status", "--porcelain", "-z", "--untracked-files=all", "--", ".", ...excludes]);
  if (!r.ok) return true;
  return r.out.split("\0").filter(Boolean).some((e) => !(e.startsWith("?? ") && (looksLikeSecretFile(e.slice(3), root) || isProseForCli(e.slice(3), here))));
}

/** One line for the commit answer: what was left out, why, and the way to commit it all the same (`keep`: the same command with --skip-hooks left-out). */
export function leftOutLine(l: LeftOut, keep: string): string {
  const them = (n: number) => (n === 1 ? "it" : "them");
  const secrets = l.secrets.length
    ? `${l.secrets.join(", ")} (new, and named like a local secret: ${l.ignored ? `git ignores ${them(l.secrets.length)} in this clone from now on (.git/info/exclude); to commit one all the same (only when the user says so): git add -f <file>, then dpek commit again` : `not staged; to commit ${them(l.secrets.length)} all the same (only when the user says so): ${keep}`})`
    : "";
  const prose = l.prose.length ? `${l.prose.join(", ")} (new, and named like text written for a dpek command: not staged, the file${l.prose.length === 1 ? " stays" : "s stay"} here; to commit ${them(l.prose.length)} all the same (only when the user says so): ${keep})` : "";
  return `left out of this commit: ${[secrets, prose].filter(Boolean).join("; ")}`;
}

/** The most file names the commit answer holds. */
const MAX_NAMED = 10;

/**
 * The files of a commit in one line, new ones first and marked, so what came along is seen (build output, a scratch file).
 * @example filesLine(["a.py", "b.md"], ["b.md"], []) // "files (2): b.md (new), a.py"
 */
export function filesLine(paths: string[], added: string[], deleted: string[]): string {
  const isNew = new Set(added);
  const gone = new Set(deleted);
  const ordered = [...paths.filter((p) => isNew.has(p)), ...paths.filter((p) => !isNew.has(p))];
  const rest = ordered.slice(MAX_NAMED);
  const restNew = rest.filter((p) => isNew.has(p)).length;
  const shown = ordered.slice(0, MAX_NAMED).map((p) => `${p}${isNew.has(p) ? " (new)" : gone.has(p) ? " (deleted)" : ""}`);
  return `files (${paths.length}): ${shown.join(", ")}${rest.length ? `, and ${rest.length} more${restNew ? ` (${restNew} new)` : ""}: git show --stat HEAD` : ""}`;
}
