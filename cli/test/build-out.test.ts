import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { outDir } from "../scripts/out-dir.mjs";
import { tmp } from "./helpers.js";

const cli = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("the folder a build script empties and writes (scripts/out-dir.mjs)", () => {
  it("is dist/ or pack/ of the package, also with a stray argument; with --out, a folder inside the temp folder", () => {
    expect(outDir(cli, "dist", [])).toBe(join(cli, "dist"));
    expect(outDir(cli, "pack", ["x"])).toBe(join(cli, "pack")); // npm run build -- x
    const mine = join(tmp("dpek-out-"), "dist");
    expect(outDir(cli, "dist", ["--out", mine])).toBe(mine);
  });

  it("refuses any other folder, because it is deleted first: one outside the temp folder, the temp folder, the package or a folder around it", () => {
    const pkg = join(tmp("dpek-pkg-"), "cli"); // a package that lives in the temp folder itself
    const refused = [
      [cli, ["--out", join(cli, "other")]],
      [cli, ["--out", join(cli, "..")]],
      [cli, ["--out", tmpdir()]],
      [cli, ["--out"]],
      [pkg, ["--out", pkg]],
      [pkg, ["--out", dirname(pkg)]],
    ] as const;
    for (const [at, argv] of refused) expect(() => outDir(at, "dist", [...argv]), argv.join(" ")).toThrow(/is refused: it is emptied first/);
  });

  it("stops both scripts before they delete or write anything", () => {
    const outside = join(cli, "node_modules", ".dpek", "build-out-refused");
    for (const script of ["bundle.mjs", "copy-pack.mjs"]) {
      const r = spawnSync(process.execPath, [join(cli, "scripts", script), "--out", outside], { cwd: cli, encoding: "utf8" });
      expect(r.status, script).not.toBe(0);
      expect(r.stderr).toContain("is refused");
      expect(existsSync(outside)).toBe(false);
    }
  });

  it("ships the project's own licence alongside the licences of bundled extras", () => {
    const pack = join(tmp("dpek-out-"), "pack");
    const r = spawnSync(process.execPath, [join(cli, "scripts", "copy-pack.mjs"), "--out", pack], { cwd: cli, encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(join(pack, "LICENSE"), "utf8")).toBe(readFileSync(join(cli, "..", "LICENSE"), "utf8"));
  });
});
