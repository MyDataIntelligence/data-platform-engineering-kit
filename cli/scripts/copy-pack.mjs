// Copies the repository's skills/ and commands/ into cli/pack/ so they ship in the npm tarball.
import { copyFileSync, cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { outDir } from "./out-dir.mjs";

const cli = join(dirname(fileURLToPath(import.meta.url)), "..");
const pack = outDir(cli, "pack");
rmSync(pack, { recursive: true, force: true });
mkdirSync(pack, { recursive: true });
copyFileSync(join(cli, "..", "LICENSE"), join(pack, "LICENSE"));
if (existsSync(join(cli, "..", "CHANGELOG.md"))) copyFileSync(join(cli, "..", "CHANGELOG.md"), join(pack, "CHANGELOG.md"));
// the icon of dpek's toasts (the AppUserModelId's IconUri, lib/toast.ts)
if (existsSync(join(cli, "..", "vscode", "resources", "icon.png"))) copyFileSync(join(cli, "..", "vscode", "resources", "icon.png"), join(pack, "dpek.png"));
for (const name of ["skills", "commands", "agents", "team-pack", "prompts", "plugins", "guidelines", "extras"]) {
  const src = join(cli, "..", name);
  if (!existsSync(src)) throw new Error(`${src} not found: build from a checkout of the data-platform-engineering-kit repository`);
  cpSync(src, join(pack, name), { recursive: true });
}
