import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { fail, inside } from "./model.js";
import type { Job } from "./pipeline.js";

const computeDigest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const metadata = `import email,sys,zipfile
with zipfile.ZipFile(sys.argv[1]) as z:
    files = z.infolist()
    if sum(f.file_size for f in files)>256*1024*1024 or len(files)>10000: sys.exit(1)
    entries = [f for f in files if f.filename.endswith('.dist-info/METADATA')]
    if len(entries)!=1 or entries[0].file_size>1024*1024 or z.testzip() is not None: sys.exit(1)
    m = email.message_from_bytes(z.read(entries[0]))
    if len(m.get_all('Name',[]))!=1 or len(m.get_all('Version',[]))!=1: sys.exit(1)
    print(m['Name'].lower().replace('_','-'), m['Version'])`;

/** Pin a local Environment input, never represent it as an Azure release artifact. */
export function stageSnapshotWheel(job: Job, environment: string, packageName: string) {
  const source = inside(job.consumer.dir, "utils", `${environment}.Environment`, "Libraries", "CustomLibraries");
  const files = readdirSync(source).filter(name => /\.whl$/i.test(name));
  if (files.length !== 1) fail(`Expected one Environment wheel in CustomLibraries, found ${files.length}`);
  const file = files[0];
  const match = /^([a-zA-Z0-9_]+)-(\d+(?:\.\d+)+)-py3-none-any\.whl$/.exec(file);
  if (!match || match[1].toLowerCase().replaceAll("_", "-") !== packageName) fail(`Expected a pure Python wheel for ${packageName}`);
  const version = match[2];
  const path = inside(source, file);
  if (!statSync(path).isFile() || statSync(path).size > 100 * 1024 * 1024) fail("Invalid Environment wheel size or type");
  const bytes = readFileSync(path);
  const dir = inside(job.dir, "tmp", "fabric-environment-wheel");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = inside(dir, file);
  writeFileSync(target, bytes, { flag: "wx", mode: 0o600 });
  const check = spawnSync("python", ["-I", "-S", "-c", metadata, target], { cwd: dir, encoding: "utf8", timeout: 30000, windowsHide: true });
  if (check.status !== 0 || check.stdout.trim() !== `${packageName} ${version}`) fail("Invalid wheel archive or metadata; check Python and the package version");
  const sha256 = computeDigest(bytes);
  const provenance = JSON.stringify({ schemaVersion: 1, selection: "local-snapshot", snapshot: job.consumer.commit,
    package: { name: packageName, version }, wheel: { file, sha256 } });
  writeFileSync(inside(dir, "deployment-provenance.json"), provenance, { flag: "wx", mode: 0o600 });
  return { dir, file, sha256, version, provenance };
}

export function verifySnapshotWheel(job: Job) {
  const w = job.wheel;
  if (!w || inside(job.dir, "tmp", "fabric-environment-wheel") !== w.dir || readdirSync(w.dir).length !== 2 ||
    readFileSync(inside(w.dir, "deployment-provenance.json"), "utf8") !== w.provenance || computeDigest(readFileSync(inside(w.dir, w.file))) !== w.sha256)
    fail("The pinned local Environment wheel or its provenance changed");
  return w;
}
