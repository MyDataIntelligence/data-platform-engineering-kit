import { createHash, randomUUID } from "node:crypto";
import { closeSync, existsSync, fstatSync, fsyncSync, ftruncateSync, lstatSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync, type Stats } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { isAlias, isMap, isNode, isPair, isScalar, isSeq, LineCounter, parseDocument, visit, type Scalar, type YAMLMap } from "yaml";
import { DpekError } from "./errors.js";
import { spawnSync } from "./proc.js";
import { TEAM_FILE } from "./team.js";
import { distance, nodeAt, teamSchema, type SchemaNode } from "./teamSchema.js";
import { validateTeamText, type ValidateOpts, type ValidateResult } from "./teamValidate.js";

interface Rename {
  from: string;
  to: string;
  line: number;
  col: number;
}

const refused = (reason: string): never => { throw new DpekError(`team.yaml not fixed: ${reason}; nothing written`); };

/** A single edit (including a case difference), or two adjacent swapped letters. A suggestion alone is not proof. */
function oneTypo(from: string, to: string): boolean {
  if (distance(from, to) <= 1) return true;
  const a = from.toLowerCase(), b = to.toLowerCase();
  if (a.length !== b.length) return false;
  const i = [...a].findIndex((c, at) => c !== b[at]);
  return i >= 0 && a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2);
}

/** Check the newly activated setting's shape, including its known child settings. The ordinary validator then checks the
 * entire document, so a typo repair cannot introduce a second unknown key or wrong value. */
function matchesShape(value: unknown, schema: SchemaNode, allowNull = false): boolean {
  if (allowNull && (value === null || (isScalar(value) && value.value === null))) return true;
  const mapping = (v: unknown): boolean => isMap(v) && v.items.every((p) => {
    if (!isScalar(p.key) || typeof p.key.value !== "string") return false;
    const name = p.key.value;
    const child = schema.children.find((c) => c.key === name) ?? schema.children.find((c) => c.key === "*");
    return !!child && matchesShape(p.value, child, allowNull);
  });
  switch (schema.kind) {
    case "object": return mapping(value);
    case "objectList": return isSeq(value) && value.items.every(mapping);
    case "list": {
      if (!isSeq(value)) return false;
      // Renaming a key must never turn malformed branch patterns into an explicit opt-out. Validating only
      // the container would accept [123], which the consumer filters to an empty list.
      if (allowNull) return true;
      if (["branches.protected", "fabric.neverTouchWorkspaces"].includes(schema.path) && !value.items.length) return false;
      return value.items.every((v) => isScalar(v) && typeof v.value === "string" && v.value.trim().length > 0 && v.value === v.value.trim());
    }
    case "boolean": return isScalar(value) && typeof value.value === "boolean";
    case "integer": return isScalar(value) && Number.isInteger(value.value);
    case "string": return isScalar(value) && (allowNull || typeof value.value === "string");
  }
}

/** Plan exactly one unambiguous schema-key rename. Splice only the key token, preserving all other bytes and YAML style. */
export function repairTeamTypo(text: string, opts: ValidateOpts = {}): { text: string; rename?: Rename; validation: ValidateResult } {
  const initial = validateTeamText(text, opts);
  if (initial.ok) return { text, validation: initial };
  const errors = initial.problems.filter((p) => p.severity === "error");
  const problem = errors[0];
  if (errors.length !== 1 || problem.code !== "unknownKey" || !problem.key || !problem.known)
    return refused("expected exactly one misspelled setting (see dpek team validate)");
  const from = problem.key.split(".").at(-1)!;
  const candidates = problem.known.filter((key) => oneTypo(from, key));
  if (candidates.length !== 1) return refused(`no unique safe rename for "${from}"`);
  const to = candidates[0];

  const lc = new LineCounter();
  const doc = parseDocument(text, { lineCounter: lc, uniqueKeys: true });
  if (doc.errors.length || doc.warnings.length || !isMap(doc.contents)) return refused("the YAML is not a plain mapping");
  const found: { key: Scalar; parent: YAMLMap; value: unknown }[] = [];
  let complex = false;
  visit(doc, (_at, node, path) => {
    if (isAlias(node) || (isNode(node) && (node.tag || ("anchor" in node && node.anchor)))) complex = true;
    if (!isPair(node) || !isScalar(node.key) || node.key.value !== from || !node.key.range) return;
    const at = lc.linePos(node.key.range[0]);
    const parent = path.at(-1);
    if (at.line === problem.line && at.col === problem.col && isMap(parent))
      found.push({ key: node.key, parent, value: node.value });
  });
  if (complex || found.length !== 1) return refused("the key is not a unique plain YAML setting");
  const { key, parent, value } = found[0];
  if (parent.items.some((p) => isScalar(p.key) && p.key.value === to)) return refused(`"${to}" already exists next to "${from}"`);
  const schema = nodeAt(opts.schema ?? teamSchema(), [...problem.key.split(".").slice(0, -1), to]);
  if (!schema || !matchesShape(value, schema)) return refused(`"${from}" does not have the expected shape for "${to}"`);

  const [start, end] = key.range!;
  const token = text.slice(start, end);
  const replacement = token === from ? to : token === `"${from}"` ? `"${to}"` : token === `'${from}'` ? `'${to}'` : undefined;
  if (replacement === undefined) return refused("the key uses an unsupported YAML representation");
  const updated = text.slice(0, start) + replacement + text.slice(end);
  const validation = validateTeamText(updated, opts);
  if (!validation.ok) return refused("the proposed rename still has validation errors");

  // A second parse must be exactly the original document with this key renamed, including every value and list/map shape.
  key.value = to;
  const parsed = parseDocument(updated, { uniqueKeys: true });
  if (parsed.errors.length || parsed.warnings.length || !isDeepStrictEqual(doc.toJS(), parsed.toJS()))
    return refused("the proposed rename would change other settings or the YAML shape");
  if (!matchesShape(parsed.contents, opts.schema ?? teamSchema(), true))
    return refused("another setting has an unexpected YAML shape");
  return { text: updated, rename: { from, to, line: problem.line, col: problem.col }, validation };
}

function localFile(root: string): Stats {
  let path = root;
  const parts = TEAM_FILE.split("/");
  for (const [i, part] of parts.entries()) {
    path = join(path, part);
    let st: Stats;
    try { st = lstatSync(path); } catch { return refused("the current repository has no own team.yaml"); }
    if (st.isSymbolicLink()) return refused("a team.yaml path is a symbolic link");
    if (i === parts.length - 1) {
      if (!st.isFile() || st.nlink !== 1) return refused("team.yaml is not an ordinary, singly linked local file");
      return st;
    }
    if (!st.isDirectory()) return refused("a team.yaml parent is not a directory");
  }
  return refused("no local team.yaml");
}

const sameFile = (a: Stats, b: Stats): boolean =>
  a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mode === b.mode && a.uid === b.uid && a.gid === b.gid && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;

/** Copy permission metadata without opening the changed content to broader access. GNU cp
 * explicitly preserves xattrs and ACLs (through mode); macOS cp -p also preserves ACLs and
 * extended attributes, but copies data, so it must run before the temporary file is edited. */
function copyPosixMetadata(source: string, temp: string): void {
  const linux = process.platform === "linux";
  const command = linux && existsSync("/usr/bin/cp") ? "/usr/bin/cp" : "/bin/cp";
  const attributes = `mode,ownership,xattr${existsSync("/sys/fs/selinux/enforce") ? ",context" : ""}`;
  const args = linux ? ["--attributes-only", `--preserve=${attributes}`, "--no-dereference", "--", source, temp] : ["-pP", source, temp];
  const run = spawnSync(command, args, { encoding: "utf8", timeout: 15_000, env: { PATH: "/usr/bin:/bin", LC_ALL: "C" } });
  if (run.status !== 0 || run.stderr?.trim()) return refused("could not preserve file permissions, ownership and extended metadata");
}

/** Fixed Windows PowerShell code; paths are data in the environment, never interpolated into a script. */
function windowsMetadata(source: string, temp: string, script: string, checksum?: string) {
  const system = process.env.SystemRoot || process.env.WINDIR || "C:\\Windows";
  if (!isAbsolute(system)) return refused("Windows system folder is not an absolute path");
  const bin = join(system, "System32", "WindowsPowerShell", "v1.0");
  return spawnSync(join(bin, "powershell.exe"), ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8", timeout: 20_000,
    env: { SystemRoot: system, WINDIR: system, PATH: join(system, "System32"), DPEK_TYPO_SOURCE: source, DPEK_TYPO_TEMP: temp, DPEK_TYPO_CHECKSUM: checksum },
  });
}

/** The temp is still empty: copy the original discretionary ACL before writing its contents. */
function protectWindowsTemp(source: string, temp: string): void {
  const script = `$ErrorActionPreference='Stop';
$acl=[System.IO.File]::GetAccessControl($env:DPEK_TYPO_SOURCE);
$sections=[System.Security.AccessControl.AccessControlSections]::Access -bor [System.Security.AccessControl.AccessControlSections]::Owner -bor [System.Security.AccessControl.AccessControlSections]::Group;
$sddl=$acl.GetSecurityDescriptorSddlForm($sections);
# A sibling file normally inherits exactly the same ACL. Re-applying an inherited descriptor can change its inheritance
# flags when Windows canonicalizes the ACL. Only copy the descriptor if needed; still require the original exact ACL.
if ([System.IO.File]::GetAccessControl($env:DPEK_TYPO_TEMP).GetSecurityDescriptorSddlForm($sections) -ne $sddl) {
  $target=[System.Security.AccessControl.FileSecurity]::new();
  $target.SetSecurityDescriptorSddlForm($sddl,$sections);
  [System.IO.File]::SetAccessControl($env:DPEK_TYPO_TEMP,$target);
  if ([System.IO.File]::GetAccessControl($env:DPEK_TYPO_TEMP).GetSecurityDescriptorSddlForm($sections) -ne $sddl) { exit 4 }
}`;
  const run = windowsMetadata(source, temp, script);
  if (run.status === 4) return refused("the temporary file's Windows access control list differs from the original");
  if (run.status !== 0 || run.stderr?.trim()) return refused("could not preserve the Windows access control list of the temporary file");
}

/** ReplaceFileW merges the destination's Windows metadata (including ACL and alternate streams).
 * IgnoreMetadataErrors is false. Repeat the original content check immediately before replacement. */
function replaceWindows(source: string, temp: string, bytes: Buffer, updated: string): void {
  const script = `$ErrorActionPreference='Stop';
$source=$env:DPEK_TYPO_SOURCE; $temp=$env:DPEK_TYPO_TEMP;
$attributes=[System.IO.File]::GetAttributes($source);
if ($attributes -band ([System.IO.FileAttributes]::ReparsePoint -bor [System.IO.FileAttributes]::Directory)) { exit 3 };
$sha=[System.Security.Cryptography.SHA256]::Create();
try { $actual=[System.BitConverter]::ToString($sha.ComputeHash([System.IO.File]::ReadAllBytes($source))).Replace('-','').ToLowerInvariant() } finally { $sha.Dispose() };
if ($actual -ne $env:DPEK_TYPO_CHECKSUM) { exit 3 };
[System.IO.File]::Replace($temp,$source,[System.Management.Automation.Language.NullString]::Value,$false)`;
  const run = windowsMetadata(source, temp, script, createHash("sha256").update(bytes).digest("hex"));
  if (run.status === 3) return refused("team.yaml changed since it was read; retry");
  // An interrupted replacement is not proof that no mutation took place. Never retry automatically.
  if (run.status !== 0 || run.stderr?.trim()) throw new DpekError("team.yaml replacement could not be verified while preserving Windows metadata; inspect the file before retrying");
  if (!readFileSync(source).equals(Buffer.from(updated, "utf8"))) throw new DpekError("team.yaml replacement could not be verified; inspect the file before retrying");
}

/** Fix a checked-out repository's own team.yaml only. Never edit a team-repository copy or follow a link. */
export function fixLocalTeamTypo(root: string, cwd: string, explicitFile: string | undefined, dryRun: boolean, opts: ValidateOpts = {}):
  { file: string; rename?: Rename; validation: ValidateResult; fixed: boolean; dryRun: boolean } {
  const file = join(root, TEAM_FILE);
  if (explicitFile && relative(file, resolve(cwd, explicitFile)) !== "") return refused("only this repository's own team.yaml can be fixed");
  const before = localFile(root);
  const bytes = readFileSync(file);
  const text = bytes.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(bytes)) return refused("only UTF-8 YAML can be repaired without changing its encoding");
  const repair = repairTeamTypo(text, opts);
  const result = { file, rename: repair.rename, validation: repair.validation, fixed: false, dryRun };
  if (!repair.rename) return result;
  if (!(before.mode & 0o222)) return refused("team.yaml is read-only");
  if (dryRun) return result;
  const unchanged = () => sameFile(before, localFile(root)) && readFileSync(file).equals(bytes);
  if (!unchanged()) return refused("team.yaml changed since it was read; retry");
  if (!(["linux", "darwin", "win32"] as string[]).includes(process.platform)) return refused("safe metadata-preserving replacement is not available on this platform");
  const temp = `${file}.${randomUUID()}.tmp`;
  const fd = openSync(temp, "wx", 0o600);
  try {
    try {
      if (process.platform === "darwin") copyPosixMetadata(file, temp);
      if (process.platform === "win32") protectWindowsTemp(file, temp);
      ftruncateSync(fd, 0);
      writeFileSync(fd, repair.text, "utf8");
      if (process.platform === "linux") copyPosixMetadata(file, temp);
      const st = lstatSync(temp);
      const opened = fstatSync(fd);
      if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || st.dev !== opened.dev || st.ino !== opened.ino
        || (process.platform !== "win32" && (st.mode !== before.mode || st.uid !== before.uid || st.gid !== before.gid))
        || !readFileSync(temp).equals(Buffer.from(repair.text, "utf8"))) return refused("the temporary copy's content or metadata could not be verified");
      fsyncSync(fd);
    } finally { closeSync(fd); }
    if (!unchanged()) return refused("team.yaml changed since it was read; retry");
    if (process.platform === "win32") replaceWindows(file, temp, bytes, repair.text);
    else renameSync(temp, file);
  } finally {
    try { unlinkSync(temp); } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw new DpekError(`team.yaml repair could not clean up the temporary file ${temp}; inspect before retrying`);
    }
  }
  return { ...result, fixed: true };
}
