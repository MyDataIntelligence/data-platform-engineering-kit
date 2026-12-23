import { createHash, randomUUID } from "node:crypto";
import { closeSync, existsSync, fstatSync, fsyncSync, ftruncateSync, lstatSync, openSync, readFileSync, readSync, renameSync, unlinkSync, writeFileSync, writeSync, type Stats } from "node:fs";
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
function windowsMetadata(source: string, temp: string, script: string, metadata?: string) {
  const system = process.env.SystemRoot || process.env.WINDIR || "C:\\Windows";
  if (!isAbsolute(system)) return refused("Windows system folder is not an absolute path");
  const bin = join(system, "System32", "WindowsPowerShell", "v1.0");
  // Qualify all cmdlets to avoid module discovery in a stripped-down environment. Use only bundled
  // modules for Get-Item and JSON. Do not include an ACL, path, stream name or raw
  // PowerShell error in diagnostics. The failing operation and error class can be reported safely.
  const command = `$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue';
function Step([string]$name) {
  $script:step=$name;
  [Console]::WriteLine('DPEK-STEP '+$name)
}
try {
Step 'start'
${script}
Step 'complete'
} catch {
  [Console]::WriteLine(('DPEK-METADATA {0} {1} {2} {3}' -f $step, $_.CategoryInfo.Category, $_.Exception.GetType().Name, $_.InvocationInfo.ScriptLineNumber));
  exit 7
}`;
  const run = spawnSync(join(bin, "powershell.exe"), ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(command, "utf16le").toString("base64")], {
    encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "pipe"],
    env: { SystemRoot: system, WINDIR: system, PATH: join(system, "System32"), PSModulePath: join(bin, "Modules"),
      SystemDrive: process.env.SystemDrive, ProgramFiles: process.env.ProgramFiles, ProgramData: process.env.ProgramData,
      USERPROFILE: process.env.USERPROFILE, LOCALAPPDATA: process.env.LOCALAPPDATA, APPDATA: process.env.APPDATA,
      TEMP: process.env.TEMP, TMP: process.env.TMP,
      DPEK_TYPO_SOURCE: source, DPEK_TYPO_TEMP: temp, DPEK_TYPO_METADATA: metadata },
  });
  if (run.status === 4 || run.status === 5) return run;
  let last = "startup";
  run.stdout = (run.stdout ?? "").replace(/^DPEK-STEP ([a-z-]+)\r?\n/gm, (_line, name: string) => { last = name; return ""; });
  if (run.status !== 0 || run.stderr?.trim()) {
    const step = /^DPEK-METADATA ([a-z-]+ [a-zA-Z]+ [a-zA-Z0-9]+ [0-9]+)\s*$/m.exec(run.stdout ?? "")?.[1];
    const errorId = /FullyQualifiedErrorId\s*:\s*([A-Za-z][A-Za-z0-9]{0,60})(?=[,\s]|$)/.exec(run.stderr ?? "")?.[1];
    const detail = step ?? errorId ?? (run.error as NodeJS.ErrnoException | undefined)?.code ?? (run.status === 0 ? "unexpected diagnostic" : "PowerShell failed");
    return refused(`Windows file metadata check failed (${last}, ${detail}, exit ${run.status ?? "unknown"})`);
  }
  return run;
}

interface WindowsFileMetadata { acl: string; attributes: number; created: string; streams: string[] }

// Encoded JSON contains metadata only. In particular, stream names retain their Unicode spelling in Windows PowerShell.
const WINDOWS_SNAPSHOT = `
$sections=[System.Security.AccessControl.AccessControlSections]::Access -bor [System.Security.AccessControl.AccessControlSections]::Owner -bor [System.Security.AccessControl.AccessControlSections]::Group;
function Snapshot($path) {
  Step 'attributes'
  $attributes=[int][System.IO.File]::GetAttributes($path);
  # Ordinary attributes that SetFileAttributes can preserve. Never write plaintext for an encrypted file,
  # or silently lose compressed, reparse-point or other unsupported metadata.
  if ($attributes -band (-bnot (2 -bor 4 -bor 32 -bor 128 -bor 256 -bor 8192))) { exit 5 }
  if ($path -ceq $env:DPEK_TYPO_SOURCE) { Step 'source-streams' } else { Step 'sibling-streams' }
  $items=Microsoft.PowerShell.Management\\Get-Item -LiteralPath $path -Force -Stream '*';
  Step 'stream-names'
  $streams=@(foreach ($item in $items) {
    if ($item.Stream -notin @(':$DATA','::$DATA')) { [string]$item.Stream }
  });
  Step 'sort'
  [Array]::Sort($streams,[StringComparer]::Ordinal);
  Step 'permissions'
  [ordered]@{acl=[System.IO.File]::GetAccessControl($path).GetSecurityDescriptorSddlForm($sections); attributes=$attributes; created=[string]([System.IO.File]::GetCreationTimeUtc($path).Ticks); streams=$streams}
}
function Report($value) {
  Step 'encode'
  [Console]::WriteLine([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((Microsoft.PowerShell.Utility\\ConvertTo-Json -InputObject $value -Compress))))
}`;

function decodeWindowsMetadata(text: string): WindowsFileMetadata {
  try {
    const m = JSON.parse(Buffer.from(text.trim(), "base64").toString("utf8")) as WindowsFileMetadata;
    if (typeof m.acl === "string" && Number.isSafeInteger(m.attributes) && typeof m.created === "string" && /^\d+$/.test(m.created)
      && Array.isArray(m.streams) && m.streams.every((name) => typeof name === "string" && !!name && !/[:/\\\0]/.test(name))
      && new Set(m.streams.map((name) => name.toLowerCase())).size === m.streams.length) return m;
  } catch { /* an incomplete metadata read is not proof */ }
  return refused("could not read Windows file metadata");
}

/** The temp is still empty: verify its ACL before writing any contents, including alternate streams. */
function protectWindowsTemp(source: string, temp: string): WindowsFileMetadata {
  const script = `${WINDOWS_SNAPSHOT}
$source=Snapshot $env:DPEK_TYPO_SOURCE;
$targetBefore=Snapshot $env:DPEK_TYPO_TEMP;
$sddl=$source.acl;
# A sibling file normally inherits exactly the same ACL. Re-applying an inherited descriptor can change its inheritance
# flags when Windows canonicalizes the ACL. Only copy the descriptor if needed; still require the original exact ACL.
if ($targetBefore.acl -cne $sddl) {
  Step 'copy-permissions'
  $target=[System.Security.AccessControl.FileSecurity]::new();
  $target.SetSecurityDescriptorSddlForm($sddl,$sections);
  [System.IO.File]::SetAccessControl($env:DPEK_TYPO_TEMP,$target);
  if ([System.IO.File]::GetAccessControl($env:DPEK_TYPO_TEMP).GetSecurityDescriptorSddlForm($sections) -cne $sddl) { exit 4 }
}
if ($targetBefore.streams.Count -ne 0) { exit 4 }
Report $source`;
  const run = windowsMetadata(source, temp, script);
  if (run.status === 4) return refused("the temporary file's Windows access control list differs from the original");
  if (run.status === 5) return refused("Windows file attributes cannot be preserved safely");
  return decodeWindowsMetadata(run.stdout);
}

/** Alternate streams are opened on the already protected sibling, never copied through an API that may change its ACL. */
function streamDigest(source: string, target?: string): string {
  const input = openSync(source, "r");
  try {
    const output = target === undefined ? undefined : openSync(target, "w");
    try {
      const digest = createHash("sha256");
      const buffer = Buffer.allocUnsafe(64 * 1024);
      for (let count = readSync(input, buffer, 0, buffer.length, null); count; count = readSync(input, buffer, 0, buffer.length, null)) {
        digest.update(buffer.subarray(0, count));
        if (output !== undefined) for (let at = 0; at < count;) {
          const written = writeSync(output, buffer, at, count - at);
          if (!written) return refused("could not preserve a Windows alternate data stream");
          at += written;
        }
      }
      if (output !== undefined) fsyncSync(output);
      return digest.digest("hex");
    } finally { if (output !== undefined) closeSync(output); }
  } finally { closeSync(input); }
}

/** Preserve ordinary attributes and creation time, then require exact metadata on both files before the rename.
 * ReplaceFileW merges DACLs, duplicating inherited ACEs as explicit rights. A same-directory rename keeps the sibling's ACL. */
function verifyWindowsMetadata(source: string, temp: string, metadata: WindowsFileMetadata): void {
  const script = `${WINDOWS_SNAPSHOT}
Step 'decode'
$expected=Microsoft.PowerShell.Utility\\ConvertFrom-Json -InputObject ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:DPEK_TYPO_METADATA)));
Step 'restore-attributes'
[System.IO.File]::SetCreationTimeUtc($env:DPEK_TYPO_TEMP,[DateTime]::new([long]$expected.created,[DateTimeKind]::Utc));
[System.IO.File]::SetAttributes($env:DPEK_TYPO_TEMP,[System.IO.FileAttributes]$expected.attributes);
Report (Snapshot $env:DPEK_TYPO_SOURCE);
Report (Snapshot $env:DPEK_TYPO_TEMP)`;
  const run = windowsMetadata(source, temp, script, Buffer.from(JSON.stringify(metadata)).toString("base64"));
  if (run.status !== 0 || run.stderr?.trim()) return refused("could not verify the Windows file metadata");
  const lines = run.stdout.trim().split(/\r?\n/);
  if (lines.length !== 2 || !isDeepStrictEqual(decodeWindowsMetadata(lines[0]), metadata))
    return refused("team.yaml Windows metadata changed since it was read; retry");
  if (!isDeepStrictEqual(decodeWindowsMetadata(lines[1]), metadata))
    return refused("the temporary copy's Windows metadata differs from the original");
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
  let windows: WindowsFileMetadata | undefined;
  const streamHashes = new Map<string, string>();
  let tempIdentity: Stats;
  const sameTemp = () => {
    const st = lstatSync(temp);
    return st.isFile() && !st.isSymbolicLink() && st.nlink === 1 && st.dev === tempIdentity.dev && st.ino === tempIdentity.ino;
  };
  try {
    try {
      tempIdentity = fstatSync(fd);
      if (process.platform === "darwin") copyPosixMetadata(file, temp);
      if (process.platform === "win32") {
        windows = protectWindowsTemp(file, temp);
        if (!sameTemp() || !unchanged()) return refused("team.yaml or its temporary copy changed since it was read; retry");
        try {
          for (const stream of windows.streams) streamHashes.set(stream, streamDigest(`${file}:${stream}`, `${temp}:${stream}`));
        } catch { return refused("could not preserve a Windows alternate data stream"); }
      }
      ftruncateSync(fd, 0);
      writeFileSync(fd, repair.text, "utf8");
      if (process.platform === "linux") copyPosixMetadata(file, temp);
      const st = lstatSync(temp);
      const opened = fstatSync(fd);
      if (!sameTemp() || st.dev !== opened.dev || st.ino !== opened.ino
        || (process.platform !== "win32" && (st.mode !== before.mode || st.uid !== before.uid || st.gid !== before.gid))
        || !readFileSync(temp).equals(Buffer.from(repair.text, "utf8"))) return refused("the temporary copy's content or metadata could not be verified");
      fsyncSync(fd);
    } finally { closeSync(fd); }
    if (windows) {
      verifyWindowsMetadata(file, temp, windows);
      try {
        for (const [stream, hash] of streamHashes) {
          if (streamDigest(`${file}:${stream}`) !== hash || streamDigest(`${temp}:${stream}`) !== hash)
            return refused("a Windows alternate data stream changed since it was read; retry");
        }
      } catch (e) {
        if (e instanceof DpekError) throw e;
        return refused("could not verify a Windows alternate data stream");
      }
      if (!sameTemp() || !readFileSync(temp).equals(Buffer.from(repair.text, "utf8"))) return refused("the temporary copy changed before replacement");
    }
    if (!unchanged()) return refused("team.yaml changed since it was read; retry");
    try { renameSync(temp, file); }
    catch (e) {
      if (windows) throw new DpekError("team.yaml Windows replacement could not be verified; inspect the file before retrying");
      throw e;
    }
    if (windows && !readFileSync(file).equals(Buffer.from(repair.text, "utf8")))
      throw new DpekError("team.yaml replacement could not be verified; inspect the file before retrying");
  } finally {
    try { unlinkSync(temp); } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw new DpekError(`team.yaml repair could not clean up the temporary file ${temp}; inspect before retrying`);
    }
  }
  return { ...result, fixed: true };
}
