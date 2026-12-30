import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error a plain script module without types
import { awaitPublished, packageVersions, probePublished } from "../scripts/release-registry.mjs";

const name = "data-platform-engineering-kit";
const version = "1.4.0";
const filename = `${name}-${version}.tgz`;
const bytes = Buffer.from("the exact archive");
const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const sri = (b: Buffer) => `sha512-${createHash("sha512").update(b).digest("base64")}`;
const dist = { tarball: `https://registry.npmjs.org/${name}/-/${filename}`, integrity: sri(bytes) };
const ok = (payload: unknown) => ({ status: 0, stdout: JSON.stringify(payload), stderr: "" });
const fail = (code: string) => ({ status: 1, stdout: "", stderr: `npm error code ${code}` });
const jsonMissing = { status: 1, stdout: '{"error":{"code":"E404"}}', stderr: "" };
const windowsPath = (value: string) => value.replace(/^"|"$/g, "");
const folders: string[] = [];

afterEach(() => {
  for (const dir of folders.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
});

function fixture(fake: (cmd: string, attempt: number, args: string[]) => object | undefined) {
  const work = mkdtempSync(join(tmpdir(), "dpek-registry-test-"));
  folders.push(work);
  let current = 0;
  let views = 0;
  let packs = 0;
  const calls: string[] = [];
  const timeouts: number[] = [];
  const run = (args: string[], opts: { timeout: number }) => {
    const [cmd] = args;
    calls.push(cmd);
    timeouts.push(opts.timeout);
    const attempt = cmd === "view" ? ++views : ++packs;
    expect(args).toEqual(expect.arrayContaining(["--prefer-online", "--offline=false", "--fetch-retries=0", "--cache"]));
    const override = fake(cmd, attempt, args);
    if (override) return override;
    if (cmd === "view") return ok({ version, dist });
    expect(args).toEqual(expect.arrayContaining(["--ignore-scripts"]));
    const destination = windowsPath(args[args.indexOf("--pack-destination") + 1]);
    writeFileSync(join(destination, filename), bytes);
    return ok([{ filename, name, version }]);
  };
  return {
    calls, timeouts, work, run,
    wait: (digest = sha256(bytes)) => awaitPublished(probePublished(version, work, digest, run), {
      budget: 120, interval: 25, now: () => current, pause: async (delay: number) => { current += delay; },
    }),
  };
}

describe("npm release read-back", () => {
  it("can see a tarball after a four-minute delay with bounded, progressively spaced reads", async () => {
    let elapsed = 0;
    const reads: number[] = [];
    const result = await awaitPublished(() => {
      reads.push(elapsed);
      return elapsed < 269_000 ? { missing: "tarball" } : { digest: sha256(bytes) };
    }, { now: () => elapsed, pause: async (ms: number) => { elapsed += ms; } });
    expect(result).toEqual({ digest: sha256(bytes) });
    expect(reads.slice(0, 5)).toEqual([0, 5_000, 15_000, 35_000, 65_000]);
    expect(reads.length).toBeLessThan(15);
    expect(elapsed).toBeLessThan(300_000);
  });

  it("allows registry metadata to appear after six minutes and the archive to follow later", async () => {
    let elapsed = 0;
    let reads = 0;
    const result = await awaitPublished(() => {
      reads++;
      if (elapsed < 425_000) return { missing: "metadata" };
      return elapsed < 610_000 ? { missing: "tarball" } : { digest: sha256(bytes) };
    }, { now: () => elapsed, pause: async (ms: number) => { elapsed += ms; } });
    expect(result).toEqual({ digest: sha256(bytes) });
    expect(reads).toBeLessThan(25);
    expect(elapsed).toBeLessThan(660_000);
  });

  it("bounds a missing release even when npm keeps returning 404", async () => {
    let elapsed = 0;
    await expect(awaitPublished(() => ({ missing: "metadata" }), {
      now: () => elapsed, pause: async (ms: number) => { elapsed += ms; },
    })).rejects.toThrow("metadata missing");
    expect(elapsed).toBeGreaterThanOrEqual(870_000);
    expect(elapsed).toBeLessThanOrEqual(900_000);
  });

  it("waits for both the version and the tarball without changing the exact version", async () => {
    const t = fixture((cmd, attempt, args) => {
      expect(args[1]).toBe(`${name}@${version}`);
      if (attempt === 1) return cmd === "view" ? jsonMissing : fail("ETARGET");
    });
    await expect(t.wait()).resolves.toMatchObject({ filename, digest: sha256(bytes) });
    expect(t.calls).toEqual(["view", "view", "pack", "view", "pack"]);
    expect(t.timeouts).toEqual([120, 95, 95, 70, 70]);
  });

  it("stops a bounded retry after an accepted version stays unavailable", async () => {
    const t = fixture(() => fail("E404"));
    await expect(t.wait()).rejects.toThrow("retry window (metadata missing)");
    expect(t.calls).toEqual(Array(5).fill("view"));
  });

  it.each(["E401", "E403", "EINTEGRITY", "ETIMEDOUT", "E500"])("does not mistake %s for propagation lag", async code => {
    const t = fixture((cmd) => cmd === "pack" ? fail(code) : undefined);
    await expect(t.wait()).rejects.toThrow(`tarball read failed (${code})`);
    expect(t.calls).toEqual(["view", "pack"]);
  });

  it("does not retry a terminated process with a stale missing-version message", async () => {
    const t = fixture(() => ({ ...fail("E404"), status: null, signal: "SIGTERM" }));
    await expect(t.wait()).rejects.toThrow("metadata read failed");
    expect(t.calls).toEqual(["view"]);
  });

  it("fails immediately on unexpected metadata and on an integrity mismatch", async () => {
    const wrongUrl = fixture(() => ok({ version, dist: { ...dist, tarball: "https://example.invalid/package.tgz" } }));
    await expect(wrongUrl.wait()).rejects.toThrow("unverified version or tarball metadata");
    expect(wrongUrl.calls).toEqual(["view"]);

    const wrongBytes = fixture(cmd => cmd === "view" ? ok({ version, dist: { ...dist, integrity: sri(Buffer.from("different")) } }) : undefined);
    await expect(wrongBytes.wait()).rejects.toThrow("registry SHA512 integrity");
    expect(wrongBytes.calls).toEqual(["view", "pack"]);
  });

  it("rejects a valid registry artifact that differs from the tested bytes", async () => {
    const t = fixture(() => undefined);
    await expect(t.wait("0".repeat(64))).rejects.toThrow("differs from the tested SHA256");
    expect(t.calls).toEqual(["view", "pack"]);
  });

  it.each([[[]], [{}], ["incorrect"], [["1.4.0", null]]])("fails closed on an unverifiable preflight list %j", body => {
    expect(() => packageVersions("synthetic", () => ok(body))).toThrow("verifiable package version list");
  });

  it("requires a successful npm inventory request for absence", () => {
    expect(() => packageVersions("synthetic", () => fail("E404"))).toThrow("could not be read");
    expect(packageVersions("synthetic", () => ok(["1.3.1", "1.4.0"]))).toEqual(["1.3.1", "1.4.0"]);
  });
});
