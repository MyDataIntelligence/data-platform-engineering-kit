// The public npm package is immutable. Check visibility of the exact accepted
// version and its bytes, without treating other read errors as a missing release.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, constants, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { PACKAGE } from "./release-local-plan.mjs";

export const REGISTRY = "https://registry.npmjs.org/";
const VERSION = /^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/;
const SHA256 = /^[\da-f]{64}$/;
const INTEGRITY = /^sha512-[A-Za-z0-9+/]{86}==$/;
const win = process.platform === "win32";
const fileArg = path => win ? `"${path}"` : path;
const timeoutFlags = ["--fetch-retries=0", "--fetch-timeout=10000"];
const readFlags = ["--registry", REGISTRY, "--prefer-online", "--offline=false", "--prefer-offline=false", ...timeoutFlags];
const readJson = text => {
  try { return JSON.parse(String(text)); } catch { return undefined; }
};

function npm(args, opts) {
  return spawnSync("npm", args, { encoding: "utf8", shell: win, ...opts });
}

/** Read the existing package inventory. Any error leaves version availability unknown. */
export function packageVersions(cache, run = npm) {
  const result = run(["view", PACKAGE, "versions", "--json", ...readFlags, "--cache", fileArg(cache)], { timeout: 15_000 });
  if (result.status !== 0) throw new Error("the package's current versions could not be read from npm");
  const parsed = readJson(result.stdout);
  const versions = typeof parsed === "string" ? [parsed] : parsed;
  if (!Array.isArray(versions) || !versions.length || !versions.every(v => typeof v === "string" && VERSION.test(v)))
    throw new Error("npm did not return a verifiable package version list");
  return versions;
}

function visibleJson(result, stage) {
  if (result.status === 0) return { data: readJson(result.stdout) };
  // npm's JSON form and the textual code used by some npm versions. Do not retry
  // a generic exit code, an auth error, a timeout or a failed integrity check.
  const code = readJson(result.stdout)?.error?.code ?? readJson(result.stderr)?.error?.code ??
    /^npm (?:ERR!|error) code (\w+)\b/m.exec(String(result.stderr))?.[1];
  if (result.status > 0 && !result.error && (code === "E404" || code === "ETARGET")) return { missing: stage };
  throw new Error(`npm ${stage} read failed${typeof code === "string" && /^E[A-Z0-9]+$/.test(code) ? ` (${code})` : ""}`);
}

/** Retry only when a read says the exact accepted version or tarball is not yet available. */
export async function awaitPublished(probe, { budget = 360_000, interval, now = () => performance.now(), pause = sleep } = {}) {
  const end = now() + budget;
  const timeLeft = () => Math.max(0, Math.floor(end - now()));
  // A tarball can lag its metadata by several minutes. Back off the reads,
  // not the publication. An explicit interval remains fixed.
  let delay = interval ?? 5_000;
  let missing;
  while (timeLeft()) {
    const result = probe(timeLeft);
    if (!result.missing) return result;
    missing = result.missing;
    const left = timeLeft();
    if (left <= delay) break;
    await pause(delay);
    if (interval === undefined) delay = Math.min(delay * 2, 30_000);
  }
  throw new Error(`npm did not serve the accepted release within the retry window${missing ? ` (${missing} missing)` : ""}`);
}

/** Fetch through npm, verify the registry SRI and optionally the tested archive's exact SHA256. */
export function probePublished(version, work, expected, run = npm) {
  if (!VERSION.test(version) || (expected && !SHA256.test(expected))) throw new Error("invalid expected package version or SHA256");
  const filename = `${PACKAGE}-${version}.tgz`;
  const spec = `${PACKAGE}@${version}`;
  const cache = mkdtempSync(join(work, "npm-cache-"));
  const args = [...readFlags, "--cache", fileArg(cache)];
  const issue = (command, timeLeft) => {
    const timeout = Math.min(15_000, timeLeft());
    if (!timeout) throw new Error("npm read exceeded the visibility retry window");
    return run(command, { cwd: work, timeout });
  };
  return timeLeft => {
    const metadata = visibleJson(issue(["view", spec, "version", "dist", "--json", ...args], timeLeft), "metadata");
    if (metadata.missing) return metadata;
    const dist = metadata.data?.dist;
    if (metadata.data?.version !== version || dist?.tarball !== `${REGISTRY}${PACKAGE}/-/${filename}` ||
        !INTEGRITY.test(dist?.integrity ?? "")) throw new Error("npm returned unverified version or tarball metadata");
    // A prior failed fetch must not leave a filename the current attempt can reuse.
    const dest = mkdtempSync(join(work, "npm-pack-"));
    const packed = visibleJson(issue(["pack", spec, "--ignore-scripts", "--json", "--pack-destination", fileArg(dest), ...args], timeLeft), "tarball");
    if (packed.missing) return packed;
    const entry = packed.data?.[0];
    if (!Array.isArray(packed.data) || packed.data.length !== 1 || entry?.filename !== filename ||
        entry.name !== PACKAGE || entry.version !== version) throw new Error("npm pack did not identify the expected tarball");
    const archive = join(dest, filename);
    const bytes = readFileSync(archive);
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (`sha512-${createHash("sha512").update(bytes).digest("base64")}` !== dist.integrity)
      throw new Error("published archive does not match the registry SHA512 integrity");
    if (expected && digest !== expected) throw new Error("published archive differs from the tested SHA256");
    return { archive, filename, digest };
  };
}

async function main() {
  const [command, version, destination, expected, extra] = process.argv.slice(2);
  if (!VERSION.test(version ?? "") || extra !== undefined ||
      (command === "state" ? destination !== undefined : command !== "download" || !destination))
    throw new Error("usage: release-registry.mjs state VERSION | download VERSION DESTINATION [EXPECTED_SHA256]");
  const work = mkdtempSync(join(tmpdir(), "dpek-registry-"));
  try {
    if (command === "state") {
      console.log(packageVersions(work).includes(version) ? "published" : "absent");
      return;
    }
    const result = await awaitPublished(probePublished(version, work, expected));
    const target = resolve(destination);
    mkdirSync(target, { recursive: true });
    copyFileSync(result.archive, join(target, result.filename), constants.COPYFILE_EXCL);
    console.log(`npm serves ${PACKAGE}@${version}; SHA256 ${result.digest}`);
  } finally {
    rmSync(work, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url)
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
