// The folder a build script empties and then writes: <name>/ of the package, or with `--out <folder>` a folder inside the
// temp folder (a test builds its own copy while the checkout's build stays in use). Any other folder is refused, because it
// is deleted first; an argument that is not --out is ignored, as before (npm run build -- x hands x to copy-pack.mjs).
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

/** Whether `child` is `parent` itself or a folder inside it. */
const holds = (parent, child) => {
  const r = relative(parent, child);
  return r !== ".." && !r.startsWith(`..${sep}`) && !isAbsolute(r);
};

/**
 * @param {string} cli the package folder (cli/)
 * @param {string} name the folder it writes by default (dist or pack)
 * @param {string[]} [argv] the script's arguments
 * @returns {string}
 */
export function outDir(cli, name, argv = process.argv.slice(2)) {
  const at = argv.indexOf("--out");
  if (at < 0) return join(cli, name);
  const given = argv[at + 1];
  const out = resolve(given ?? "");
  const temp = resolve(tmpdir());
  if (given && !given.startsWith("--") && holds(temp, out) && relative(temp, out) !== "" && !holds(out, cli)) return out;
  throw new Error(`--out ${given ?? "(no folder)"} is refused: it is emptied first, so it must be a folder inside ${temp} that does not hold the package; without --out the build writes ${name}/`);
}
